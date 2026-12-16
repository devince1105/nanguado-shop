import { Inject, Injectable, ServiceUnavailableException } from "@nestjs/common";
import type { Order, OrderItem, PaymentAttempt, PaymentInstructions, PaymentSettlement, SettlementStage } from "@repo/db";
import { RateLimitService, type Limit } from "../auth/rate-limit.service";
import { APP_CONFIG, type AppConfig } from "../config/app-config";
import { buildQuery, checkCode, checkValue, decryptTradeInfo, encryptTradeInfo, safeEqual, tradeSha, type NewebpayKeys } from "./newebpay-crypto";
import { methodInfo, type PaymentMethod } from "./payment-methods";
import { parseAmount, parseTaipeiTime, TradeDeferredError, TradeUnknownError, type CheckoutForm, type PaymentProvider, type RefundOutcome, type TradeResult } from "./payment.types";

type Fields = Record<string, unknown>;
type Reply = { status: string; message: string; result: Fields };

/** 表單 15 分鐘（TradeLimit 上限）+ 時間戳容許誤差 2 分鐘，再加 5 分鐘緩衝 */
const CHECKOUT_LIFETIME_MS = 22 * 60_000;
const DAY_MS = 86_400_000;
/** 確定沒有執行的錯誤碼（手冊第 5 章）；不在清單內的一律視為結果不明，避免重複退款 */
const DEFINITE_FAILURES = new Set(
  ("TRA10001 TRA10003 TRA10008 TRA10009 TRA10012 TRA10013 TRA10018 TRA10021 TRA10026 TRA10027 TRA10028 TRA10029 TRA10031 TRA10032 " +
    "TRA10033 TRA10035 TRA10036 TRA10037 TRA10038 TRA10039 TRA10046 TRA10047 TRA10048 TRA10050 TRA10054 TRA10058 TRA10070 TRA10077 " +
    "TRA10095 TRA10675 TRA10702 TRA11002 TRA20002 TRA20011 TRA20028 TRA40014").split(" "),
);

/** 同一商店已有相同訂單編號：另一個付款頁先送出了，不代表付款失敗 */
const DUPLICATE_ORDER = "MPG03008";
const METHOD_BY_TYPE: Record<string, PaymentMethod> = { CREDIT: "credit", VACC: "atm", CVS: "cvs_code", BARCODE: "barcode", LINEPAY: "linepay" };

const text = (v: unknown) => (v === undefined || v === null ? "" : String(v));
const timestamp = () => String(Math.floor(Date.now() / 1000));
const stage = (v: unknown): SettlementStage | null => ({ "0": "none", "1": "requested", "2": "processing", "3": "done" } as const)[text(v)] ?? null;
const amountOrNull = (v: unknown) => {
  const n = parseAmount(v);
  return Number.isNaN(n) ? null : n;
};

/** JSON 或 String（query string）格式；後者的欄位與 Status 同層 */
export function parseReply(body: string): Reply | null {
  try {
    if (body.trimStart().startsWith("{")) {
      const data = JSON.parse(body) as { Status?: unknown; Message?: unknown; Result?: unknown };
      const result = data.Result && typeof data.Result === "object" && !Array.isArray(data.Result) ? (data.Result as Fields) : {};
      return { status: text(data.Status), message: text(data.Message), result };
    }
  } catch {
    return null;
  }
  const { Status, Message, ...result } = Object.fromEntries(new URLSearchParams(body));
  return Status ? { status: Status, message: text(Message), result } : null;
}

/**
 * 取號結果；CustomerURL 的欄位與查詢回應的 PayInfo 格式不同。
 * 沙箱的 ATM 帳號是含英文字母的假帳號（例：TestAccount12345），正式環境只接受數字。
 */
function parseInstructions(r: Fields, sandbox: boolean): PaymentInstructions | undefined {
  const [date, time] = text(r.ExpireDate).split(" ");
  const expiresAt = parseTaipeiTime(`${date} ${time ?? (text(r.ExpireTime) || "23:59:59")}`);
  if (!expiresAt) return undefined;
  const base = { expiresAt: expiresAt.toISOString() };
  const type = text(r.PaymentType);
  const info = text(r.PayInfo);
  if (type === "VACC") {
    const queried = info.match(/^\((\d{3})\)(\w+)$/);
    const [bankCode, account] = queried ? [queried[1], queried[2]] : [text(r.BankCode), text(r.CodeNo)];
    return /^\d{3}$/.test(bankCode) && (sandbox ? /^[0-9A-Z]{6,30}$/i : /^\d{6,20}$/).test(account) ? { ...base, bankCode, account } : undefined;
  }
  if (type === "CVS") {
    const code = info || text(r.CodeNo);
    return /^[0-9A-Z]{6,30}$/i.test(code) ? { ...base, code } : undefined;
  }
  if (type === "BARCODE") {
    const barcodes = info ? info.split(",") : [r.Barcode_1, r.Barcode_2, r.Barcode_3].map(text);
    return barcodes.length === 3 && barcodes.every((b) => /^[0-9A-Z]{6,30}$/i.test(b)) ? { ...base, barcodes } : undefined;
  }
  return undefined;
}

/** 藍新金流 MPG。規格：官方手冊 NDNF-1.2.6（程式版本 2.3），決策見 docs/adr/0004-newebpay.md */
@Injectable()
export class NewebpayProvider implements PaymentProvider {
  readonly code = "newebpay";
  readonly ack = { ok: "OK", rejected: "REJECTED" };
  readonly checkoutLifetimeMs = CHECKOUT_LIFETIME_MS;

  constructor(
    @Inject(APP_CONFIG) private readonly config: AppConfig,
    private readonly limits: RateLimitService,
  ) {}

  private get cfg() {
    if (!this.config.newebpay.enabled) throw new ServiceUnavailableException("線上付款目前暫停服務");
    return this.config.newebpay;
  }
  get enabled() {
    return this.config.newebpay.enabled;
  }
  get mode() {
    return this.enabled ? this.cfg.mode : null;
  }
  get merchantId() {
    return this.enabled ? this.cfg.merchantId : null;
  }
  get reusesTradeNo() {
    return this.enabled && this.cfg.reuseOrderNo;
  }
  get methods(): PaymentMethod[] {
    return this.enabled ? this.cfg.methods : [];
  }

  buildCheckout(order: Order, items: OrderItem[], attempt: PaymentAttempt): CheckoutForm {
    const cfg = this.cfg;
    const method = methodInfo(attempt.method);
    const api = `${this.config.apiBaseUrl}/api/v1/payments/newebpay`;
    // 付款頁不可比庫存保留時間更晚失效
    const remaining = order.stockHoldExpiresAt ? Math.floor((order.stockHoldExpiresAt.getTime() - Date.now()) / 1000) : 900;
    const itemDesc = items.map((i) => i.productName).join("、").replace(/[\p{Cc}'"<>&\\]/gu, " ").trim();
    const tradeInfo = encryptTradeInfo(
      buildQuery({
        MerchantID: cfg.merchantId,
        RespondType: "JSON",
        TimeStamp: timestamp(),
        Version: "2.3",
        MerchantOrderNo: attempt.merchantTradeNo,
        Amt: String(attempt.amount ?? order.totalAmount),
        ItemDesc: [...(itemDesc || "商品訂單")].slice(0, 50).join(""),
        TradeLimit: String(Math.min(900, Math.max(60, remaining))),
        NotifyURL: `${api}/notify`,
        ReturnURL: `${api}/return`,
        ClientBackURL: `${this.config.webBaseUrl}/orders/${order.id}/success`,
        // 期限以台北時間計，當日 23:59:59 截止
        ...(method.deferred
          ? { CustomerURL: `${api}/customer`, ExpireDate: new Date(Date.now() + 8 * 3600_000 + cfg.expireDays * DAY_MS).toISOString().slice(0, 10).replaceAll("-", "") }
          : {}),
        // 只開客人選擇的一種；全部不帶時藍新會改用商店後台設定
        [method.mpg]: "1",
      }),
      cfg,
    );
    return {
      provider: this.code,
      action: `${cfg.baseUrl}/MPG/mpg_gateway`,
      params: { MerchantID: cfg.merchantId, TradeInfo: tradeInfo, TradeSha: tradeSha(tradeInfo, cfg), Version: "2.3" },
    };
  }

  /** NotifyURL / ReturnURL / CustomerURL 共用相同的加密格式 */
  parseCallback(payload: Record<string, unknown>): TradeResult | null {
    if (!this.enabled) return null;
    const cfg = this.cfg;
    const { TradeInfo: info, TradeSha: sha } = payload ?? {};
    if (typeof info !== "string" || !/^(?:[0-9a-f]{32})+$/i.test(info) || !safeEqual(sha, tradeSha(info, cfg))) return null;
    let reply: Reply | null;
    try {
      reply = parseReply(decryptTradeInfo(info, cfg));
    } catch {
      return null;
    }
    if (!reply?.result.MerchantOrderNo) return null;
    const r = reply.result;
    const ok = reply.status === "SUCCESS";
    // 取號完成也會回 SUCCESS，但沒有付款時間，不可視為已付款
    const paid = ok && Boolean(r.PayTime) && !text(r.PayTime).startsWith("0000");
    return {
      merchantId: text(r.MerchantID),
      merchantTradeNo: text(r.MerchantOrderNo),
      amount: parseAmount(r.Amt),
      currency: "TWD",
      state: ok ? (paid ? "paid" : "pending") : reply.status === DUPLICATE_ORDER ? "pending" : "failed",
      duplicateOrderNo: reply.status === DUPLICATE_ORDER || undefined,
      simulated: reply.message.includes("模擬"),
      providerTradeNo: text(r.TradeNo) || undefined,
      paymentType: text(r.PaymentType).slice(0, 50) || undefined,
      method: METHOD_BY_TYPE[text(r.PaymentType)],
      paidAt: paid ? parseTaipeiTime(r.PayTime) : undefined,
      instructions: ok && !paid ? parseInstructions(r, cfg.mode === "sandbox") : undefined,
      code: reply.status.slice(0, 20),
    };
  }

  private async post(path: string, body: Record<string, string>): Promise<Reply> {
    const res = await fetch(`${this.cfg.baseUrl}${path}`, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: buildQuery(body),
      signal: AbortSignal.timeout(15_000),
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const reply = parseReply(await res.text());
    if (!reply) throw new Error("回應格式不正確");
    return reply;
  }

  // ---------- 查詢 ----------

  /** 查無交易過多會鎖住整間商店的查詢 4 小時，因此自行設定較低的上限 */
  private get missBudget(): Limit {
    return { name: "newebpay-miss", subject: this.cfg.merchantId, max: 10, windowSec: 3600 };
  }
  private get queryLock(): Limit {
    return { name: "newebpay-lock", subject: this.cfg.merchantId, max: 1, windowSec: 4 * 3600 };
  }

  /** 供後台與警示使用的查詢狀態 */
  async queryHealth() {
    if (!this.enabled) return null;
    const [lock, unknown] = await Promise.all([this.limits.peek(this.queryLock), this.limits.peek(this.missBudget)]);
    const { max } = this.missBudget;
    return { lockedUntil: lock?.resetAt.toISOString() ?? null, unknownUsed: Math.min(unknown?.count ?? 0, max), unknownMax: max, unknownResetAt: unknown?.resetAt.toISOString() ?? null };
  }

  async queryTrade(attempt: PaymentAttempt): Promise<TradeResult> {
    const cfg = this.cfg;
    const known = Boolean(attempt.providerTradeNo || attempt.instructions || ["paid", "exception"].includes(attempt.status));
    try {
      await this.limits.assertAvailable(this.queryLock);
      // 確定存在的交易不受查無額度限制，退款與入帳查詢不會被其他客人的棄單影響
      // 送出前先占用額度：多個執行個體同時查詢也不會超過上限
      if (!known) await this.limits.consume(this.missBudget);
    } catch {
      throw new TradeDeferredError("藍新查詢次數已達上限，稍後再試");
    }
    const trade = { MerchantID: cfg.merchantId, MerchantOrderNo: attempt.merchantTradeNo, Amt: String(attempt.amount) };
    let reply: Reply;
    try {
      reply = await this.post("/API/QueryTradeInfo", { ...trade, Version: "1.3", RespondType: "JSON", TimeStamp: timestamp(), CheckValue: checkValue(trade, cfg) });
    } catch (err) {
      throw new TradeUnknownError(`藍新查詢失敗：${(err as Error).message}`);
    }
    if (reply.status === "TRA10021") {
      if (known) await this.limits.consume(this.missBudget).catch(() => undefined);
      return { merchantId: cfg.merchantId, merchantTradeNo: attempt.merchantTradeNo, amount: 0, currency: "TWD", state: "not_found", simulated: false, code: reply.status };
    }
    if (reply.status === "TRA10071") await this.limits.consume(this.queryLock).catch(() => undefined);
    if (reply.status !== "SUCCESS") throw new TradeUnknownError(`藍新查詢回應 ${reply.status.slice(0, 20)}`);

    const r = reply.result;
    if (!this.signed(r, cfg)) throw new TradeUnknownError("藍新查詢回應驗證失敗");
    // 付款中、待銀行確認：不可視為未付款
    if (text(r.OrderStatus) === "9") throw new TradeUnknownError("藍新回報付款待銀行確認");
    const states: Record<string, TradeResult["state"]> = { "0": "pending", "1": "paid", "2": "failed", "3": "failed", "6": "refunded" };
    const status = text(r.TradeStatus);
    const state = states[status];
    if (!state) throw new TradeUnknownError(`藍新回傳未知狀態 ${status.slice(0, 20)}`);
    const instructions = state === "pending" ? parseInstructions(r, cfg.mode === "sandbox") : undefined;
    // 已取號但內容無法解讀：帳號可能仍可繳費，不可視為未付款
    if (state === "pending" && methodInfo(METHOD_BY_TYPE[text(r.PaymentType)] ?? attempt.method).deferred && !instructions && (text(r.PayInfo) || /^[1-9]/.test(text(r.ExpireDate)))) {
      throw new TradeUnknownError("藍新繳費資訊格式不符");
    }
    return {
      merchantId: text(r.MerchantID),
      merchantTradeNo: text(r.MerchantOrderNo),
      amount: parseAmount(r.Amt),
      currency: "TWD",
      state,
      simulated: false,
      providerTradeNo: text(r.TradeNo) || undefined,
      paymentType: text(r.PaymentType).slice(0, 50) || undefined,
      method: METHOD_BY_TYPE[text(r.PaymentType)],
      paidAt: state === "paid" ? parseTaipeiTime(r.PayTime) : undefined,
      instructions,
      settlement: ["paid", "refunded"].includes(state) || status === "3" ? this.settlement(r, status) : undefined,
      code: status,
    };
  }

  private signed(r: Fields, keys: NewebpayKeys) {
    return safeEqual(r.CheckCode, checkCode({ Amt: text(r.Amt), MerchantID: text(r.MerchantID), MerchantOrderNo: text(r.MerchantOrderNo), TradeNo: text(r.TradeNo) }, keys));
  }

  private settlement(r: Fields, tradeStatus: string): PaymentSettlement {
    const fund = text(r.FundTime).slice(0, 10);
    return {
      voided: tradeStatus === "3",
      capture: stage(r.CloseStatus),
      capturedAmount: amountOrNull(r.CloseAmt),
      refund: stage(r.BackStatus),
      refundable: amountOrNull(r.BackBalance),
      fundDate: /^[1-9]\d{3}-\d{2}-\d{2}$/.test(fund) ? fund : null,
      checkedAt: new Date().toISOString(),
    };
  }

  // ---------- 退款 ----------

  /**
   * 信用卡退款。先查詢請款狀態再決定動作；每一步只送一次，
   * 沒有明確結果時回傳 unknown，由管理員查證，不自動重送。
   */
  async refund(attempt: PaymentAttempt, amount: number): Promise<RefundOutcome> {
    if (!this.cfg.refundApi || !methodInfo(attempt.method).cardRefund || attempt.status !== "paid") return { state: "manual_required" };
    let trade: TradeResult;
    try {
      trade = await this.queryTrade(attempt);
    } catch {
      return { state: "failed", note: "無法確認請款狀態，尚未送出退款，請稍後再試" };
    }
    const full = amount === attempt.amount;
    const capture = trade.settlement?.capture;
    if (!["paid", "refunded"].includes(trade.state) || !capture) return { state: "failed", note: "藍新交易狀態不可退款，尚未送出，請至藍新後台確認" };

    if (capture === "processing" || capture === "done") {
      return this.act("/API/CreditCard/Close", attempt, amount, { Version: "1.1", CloseType: "2" }, "submitted");
    }
    if (trade.state !== "paid") return { state: "failed", note: "藍新顯示此交易已退款，尚未送出" };
    if (!full) return { state: "failed", note: "藍新尚未完成請款，部分退款請於今晚 9 點請款後再辦理" };
    if (capture === "requested") {
      const cancelled = await this.act("/API/CreditCard/Close", attempt, amount, { Version: "1.1", CloseType: "1", Cancel: "1" }, "succeeded");
      if (cancelled.state !== "succeeded") return cancelled;
      const voided = await this.act("/API/CreditCard/Cancel", attempt, amount, { Version: "1.0" }, "succeeded");
      // 請款已取消但授權仍在：不可當作未處理，否則可能漏收或重複操作
      return voided.state === "failed" ? { state: "unknown", note: `已取消請款，但取消授權未完成（${voided.note}），請至藍新後台確認` } : voided;
    }
    return this.act("/API/CreditCard/Cancel", attempt, amount, { Version: "1.0" }, "succeeded");
  }

  /** 全額請款；僅在藍新顯示「未請款」時送出 */
  async capture(attempt: PaymentAttempt): Promise<RefundOutcome> {
    if (!this.cfg.refundApi || !methodInfo(attempt.method).cardRefund || attempt.status !== "paid") return { state: "manual_required" };
    const trade = await this.queryTrade(attempt).catch(() => null);
    if (!trade) return { state: "failed", note: "無法確認請款狀態，尚未送出請款，請稍後再試" };
    if (trade.state !== "paid" || trade.settlement?.capture !== "none") return { state: "failed", note: "藍新顯示此交易不需請款，尚未送出" };
    return this.act("/API/CreditCard/Close", attempt, attempt.amount!, { Version: "1.1", CloseType: "1" }, "submitted");
  }

  private async act(path: string, attempt: PaymentAttempt, amount: number, extra: Record<string, string>, accepted: "succeeded" | "submitted"): Promise<RefundOutcome> {
    const cfg = this.cfg;
    // 取消授權的兩種編號只能擇一；請退款則兩種皆為必填欄位
    const byTradeNo = Boolean(attempt.providerTradeNo) && !path.endsWith("/Cancel");
    const data = encryptTradeInfo(
      buildQuery({
        RespondType: "JSON",
        Amt: String(amount),
        MerchantOrderNo: attempt.merchantTradeNo,
        ...(byTradeNo ? { TradeNo: attempt.providerTradeNo! } : {}),
        IndexType: byTradeNo ? "2" : "1",
        TimeStamp: timestamp(),
        ...extra,
      }),
      cfg,
    );
    let reply: Reply;
    try {
      reply = await this.post(path, { MerchantID_: cfg.merchantId, PostData_: data });
    } catch (err) {
      return { state: "unknown", note: `連線結果不明（${(err as Error).name}）` };
    }
    const { status, result } = reply;
    const providerRef = text(result.TradeNo).slice(0, 64) || undefined;
    if (status === "SUCCESS") {
      return result.MerchantOrderNo === attempt.merchantTradeNo ? { state: accepted, providerRef } : { state: "unknown", note: "藍新回應的訂單編號不符" };
    }
    // 取消授權由銀行批次處理
    if (status === "TRA20001") return { state: "submitted", providerRef, note: "銀行批次處理中" };
    const code = /^[A-Z0-9]{1,12}$/.test(status) ? status : "未知代碼";
    return { state: DEFINITE_FAILURES.has(status) ? "failed" : "unknown", note: `藍新回應 ${code}` };
  }
}
