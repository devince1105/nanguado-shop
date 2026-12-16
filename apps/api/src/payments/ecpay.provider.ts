import { Inject, Injectable, ServiceUnavailableException } from "@nestjs/common";
import type { Order, OrderItem, PaymentAttempt } from "@repo/db";
import { EcpayService } from "@repo/ecpay";
import { APP_CONFIG, type AppConfig } from "../config/app-config";
import { formatTradeDate } from "../ecpay/trade-date";
import type { PaymentMethod } from "./payment-methods";
import { parseAmount, parseTaipeiTime, TradeUnknownError, type CheckoutForm, type PaymentProvider, type RefundOutcome, type TradeResult } from "./payment.types";

/** 綠界全方位金流。規格：developers.ecpay.com.tw/2878（付款通知）、/2890（查詢訂單） */
@Injectable()
export class EcpayProvider implements PaymentProvider {
  readonly code = "ecpay";
  readonly ack = { ok: "1|OK", rejected: "0|Rejected" };
  readonly checkoutLifetimeMs = null;
  readonly reusesTradeNo = false;

  constructor(@Inject(APP_CONFIG) private readonly config: AppConfig) {}

  private get cfg() {
    const cfg = this.config.ecpay.payment;
    if (!cfg.enabled) throw new ServiceUnavailableException("線上付款目前暫停服務");
    return cfg;
  }
  get enabled() {
    return this.config.ecpay.payment.enabled;
  }
  get methods(): PaymentMethod[] {
    return this.enabled ? ["credit"] : [];
  }
  get mode() {
    return this.enabled ? this.cfg.mode : null;
  }
  get merchantId() {
    return this.enabled ? this.cfg.merchantId : null;
  }

  buildCheckout(order: Order, items: OrderItem[], attempt: PaymentAttempt): CheckoutForm {
    const cfg = this.cfg;
    const params: Record<string, string> = {
      MerchantID: cfg.merchantId,
      MerchantTradeNo: attempt.merchantTradeNo,
      MerchantTradeDate: formatTradeDate(new Date()),
      PaymentType: "aio",
      TotalAmount: String(attempt.amount ?? order.totalAmount),
      TradeDesc: "NanguadoShop Online Order",
      // 以 # 分隔多項商品，綠界上限 400 字
      ItemName: items.map((i) => `${i.productName.replace(/#/g, " ")} x ${i.quantity}`).join("#").slice(0, 400),
      ReturnURL: `${this.config.apiBaseUrl}/api/v1/ecpay/callback`,
      ClientBackURL: `${this.config.webBaseUrl}/orders/${order.id}/success`,
      ChoosePayment: "Credit",
      EncryptType: "1",
    };
    params.CheckMacValue = new EcpayService(cfg).generateCheckMacValue(params);
    return { provider: this.code, action: `${cfg.baseUrl}/Cashier/AioCheckOut/V5`, params };
  }

  parseCallback(payload: Record<string, unknown>): TradeResult | null {
    if (!this.enabled || !new EcpayService(this.cfg).verifyCheckMacValue(payload)) return null;
    const p = payload as Record<string, string>;
    return {
      merchantId: p.MerchantID ?? "",
      merchantTradeNo: p.MerchantTradeNo ?? "",
      amount: parseAmount(p.TradeAmt),
      currency: "TWD",
      // 10300066：結果待確認，不可出貨也不可視為失敗
      state: p.RtnCode === "1" ? "paid" : p.RtnCode === "10300066" ? "pending" : "failed",
      simulated: p.SimulatePaid !== undefined && p.SimulatePaid !== "0",
      providerTradeNo: p.TradeNo || undefined,
      paymentType: p.PaymentType || undefined,
      paidAt: parseTaipeiTime(p.PaymentDate),
      code: (p.RtnCode ?? "").slice(0, 20),
    };
  }

  async queryTrade(attempt: PaymentAttempt): Promise<TradeResult> {
    const cfg = this.cfg;
    const ecpay = new EcpayService(cfg);
    const params: Record<string, string> = {
      MerchantID: cfg.merchantId,
      MerchantTradeNo: attempt.merchantTradeNo,
      TimeStamp: String(Math.floor(Date.now() / 1000)),
    };
    params.CheckMacValue = ecpay.generateCheckMacValue(params);

    let p: Record<string, string>;
    try {
      const res = await fetch(`${cfg.baseUrl}/Cashier/QueryTradeInfo/V5`, {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams(params).toString(),
        signal: AbortSignal.timeout(15_000),
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      p = Object.fromEntries(new URLSearchParams(await res.text()));
    } catch (err) {
      throw new TradeUnknownError(`綠界查詢失敗：${(err as Error).message}`);
    }
    if (!ecpay.verifyCheckMacValue(p)) throw new TradeUnknownError("綠界查詢回應驗簽失敗");

    const states: Record<string, TradeResult["state"]> = {
      "0": "pending",
      "1": "paid",
      "10200095": "failed", // 交易未成立
      "10200047": "not_found", // 查無交易（以沙箱實測取得）
    };
    const state = states[p.TradeStatus];
    if (!state) throw new TradeUnknownError(`綠界回傳未知狀態 ${p.TradeStatus?.slice(0, 20)}`);
    return {
      merchantId: p.MerchantID ?? "",
      merchantTradeNo: p.MerchantTradeNo ?? "",
      amount: parseAmount(p.TradeAmt),
      currency: "TWD",
      state,
      simulated: false,
      providerTradeNo: p.TradeNo || undefined,
      paymentType: p.PaymentType || undefined,
      paidAt: parseTaipeiTime(p.PaymentDate),
      code: p.TradeStatus,
    };
  }

  /**
   * 信用卡退刷需依關帳狀態選擇不同動作（developers.ecpay.com.tw/2885），
   * 且尚無可驗收的測試環境，因此先由管理員於綠界後台退款，再回系統登錄。
   */
  async refund(): Promise<RefundOutcome> {
    return { state: "manual_required" };
  }
}
