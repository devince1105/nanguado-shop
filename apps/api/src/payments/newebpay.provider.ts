import { Inject, Injectable, ServiceUnavailableException } from "@nestjs/common";
import type { Order, OrderItem, PaymentAttempt } from "@repo/db";
import { APP_CONFIG, type AppConfig } from "../config/app-config";
import { buildQuery, checkCode, checkValue, decryptTradeInfo, encryptTradeInfo, safeEqual, tradeSha } from "./newebpay-crypto";
import { parseAmount, parseTaipeiTime, TradeUnknownError, type CheckoutForm, type PaymentProvider, type RefundOutcome, type TradeResult } from "./payment.types";

/**
 * 藍新金流 MPG（僅 sandbox / mock）。
 * 官方手冊尚未取得，欄位依藍新官方 WooCommerce 外掛與公開測試向量實作，
 * 啟用前必須以官方手冊與沙箱逐項驗收，見 docs/newebpay-integration-plan.md。
 */
@Injectable()
export class NewebpayProvider implements PaymentProvider {
  readonly code = "newebpay";
  readonly ack = { ok: "OK", rejected: "REJECTED" };

  constructor(@Inject(APP_CONFIG) private readonly config: AppConfig) {}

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

  buildCheckout(order: Order, items: OrderItem[], attempt: PaymentAttempt): CheckoutForm {
    const cfg = this.cfg;
    const tradeInfo = encryptTradeInfo(
      buildQuery({
        MerchantID: cfg.merchantId,
        RespondType: "JSON",
        TimeStamp: String(Math.floor(Date.now() / 1000)),
        Version: "2.3",
        MerchantOrderNo: attempt.merchantTradeNo,
        Amt: String(attempt.amount ?? order.totalAmount),
        ItemDesc: items.map((i) => i.productName).join("、").slice(0, 50),
        NotifyURL: `${this.config.apiBaseUrl}/api/v1/payments/newebpay/notify`,
        ClientBackURL: `${this.config.webBaseUrl}/orders/${order.id}/success`,
        CREDIT: "1",
      }),
      cfg,
    );
    return {
      provider: this.code,
      action: `${cfg.baseUrl}/MPG/mpg_gateway`,
      params: { MerchantID: cfg.merchantId, TradeInfo: tradeInfo, TradeSha: tradeSha(tradeInfo, cfg), Version: "2.3" },
    };
  }

  parseCallback(payload: Record<string, unknown>): TradeResult | null {
    if (!this.enabled) return null;
    const cfg = this.cfg;
    const { TradeInfo: info, TradeSha: sha } = payload ?? {};
    if (typeof info !== "string" || !/^[0-9a-f]+$/i.test(info) || !safeEqual(sha, tradeSha(info, cfg))) return null;
    let data: { Status?: string; Message?: string; Result?: Record<string, unknown> };
    try {
      data = JSON.parse(decryptTradeInfo(info, cfg));
    } catch {
      return null;
    }
    const r = data?.Result;
    if (!r || typeof r !== "object") return null;
    return {
      merchantId: String(r.MerchantID ?? ""),
      merchantTradeNo: String(r.MerchantOrderNo ?? ""),
      amount: parseAmount(r.Amt),
      currency: "TWD",
      // 取號完成（ATM / 超商代碼）也會回 SUCCESS，但沒有 PayTime，不可視為已付款
      state: data.Status !== "SUCCESS" ? "failed" : r.PayTime ? "paid" : "pending",
      simulated: typeof data.Message === "string" && data.Message.includes("模擬"),
      providerTradeNo: r.TradeNo ? String(r.TradeNo) : undefined,
      paymentType: r.PaymentType ? String(r.PaymentType).slice(0, 50) : undefined,
      paidAt: parseTaipeiTime(r.PayTime),
      code: String(data.Status ?? "").slice(0, 20),
    };
  }

  async queryTrade(attempt: PaymentAttempt): Promise<TradeResult> {
    const cfg = this.cfg;
    const trade = { MerchantID: cfg.merchantId, MerchantOrderNo: attempt.merchantTradeNo, Amt: String(attempt.amount) };
    let data: { Status?: string; Result?: Record<string, unknown> };
    try {
      const res = await fetch(`${cfg.baseUrl}/API/QueryTradeInfo`, {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
        body: buildQuery({
          ...trade,
          Version: "1.3",
          RespondType: "JSON",
          TimeStamp: String(Math.floor(Date.now() / 1000)),
          CheckValue: checkValue(trade, cfg),
        }),
        signal: AbortSignal.timeout(15_000),
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      data = (await res.json()) as typeof data;
    } catch (err) {
      throw new TradeUnknownError(`藍新查詢失敗：${(err as Error).message}`);
    }
    const r = data.Result;
    // 查無交易的錯誤碼待官方手冊確認；在此之前一律視為結果不明
    if (data.Status !== "SUCCESS" || !r) throw new TradeUnknownError(`藍新查詢回應 ${String(data.Status).slice(0, 20)}`);
    const signed = { Amt: String(r.Amt), MerchantID: String(r.MerchantID), MerchantOrderNo: String(r.MerchantOrderNo), TradeNo: String(r.TradeNo) };
    if (!safeEqual(r.CheckCode, checkCode(signed, cfg))) throw new TradeUnknownError("藍新查詢回應驗證失敗");
    const states: Record<string, TradeResult["state"]> = { "0": "pending", "1": "paid", "2": "failed", "3": "failed" };
    const state = states[String(r.TradeStatus)];
    if (!state) throw new TradeUnknownError(`藍新回傳未知狀態 ${String(r.TradeStatus).slice(0, 20)}`);
    return {
      merchantId: signed.MerchantID,
      merchantTradeNo: signed.MerchantOrderNo,
      amount: parseAmount(r.Amt),
      currency: "TWD",
      state,
      simulated: false,
      providerTradeNo: signed.TradeNo,
      paymentType: r.PaymentType ? String(r.PaymentType).slice(0, 50) : undefined,
      paidAt: parseTaipeiTime(r.PayTime),
      code: String(r.TradeStatus),
    };
  }

  /** 退款 API 需以官方手冊與沙箱驗收後才啟用 */
  async refund(): Promise<RefundOutcome> {
    return { state: "manual_required" };
  }
}
