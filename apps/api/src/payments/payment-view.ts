import type { Order, PaymentAttempt, PaymentInstructions } from "@repo/db";
import { methodInfo } from "./payment-methods";

/** 給客人看的付款狀態；不含供應商、交易編號或內部原因 */
export type PaymentView = {
  state: "awaiting" | "issued" | "confirming" | "failed" | "expired" | "cancelled" | "paid" | "refunding" | "refunded" | "cod";
  label: string | null;
  /** 仍在期限內的繳費資訊 */
  instructions: PaymentInstructions | null;
};

/** returned：客人已從付款頁返回，但尚未收到付款通知 */
export function paymentView(order: Order, attempts: PaymentAttempt[], returned = false, now = Date.now()): PaymentView {
  const view = (state: PaymentView["state"], label: string | null = null, instructions: PaymentInstructions | null = null) => ({ state, label, instructions });
  const received = attempts.filter((a) => a.status === "paid");
  if (order.paymentType === "CVS_COD") return view(order.status === "cancelled" ? "cancelled" : "cod", "超商貨到付款");

  // 重複付款退掉其中一筆後，訂單仍由另一筆付清
  const kept = received.filter((a) => a.refundedAmount < (a.amount ?? order.totalAmount));
  const settled = (kept.length ? kept : received).find((a) => a.merchantTradeNo === order.merchantTradeNo) ?? kept[0] ?? received[0];
  if (settled || order.isPaid) {
    const label = settled ? methodInfo(settled.method).label : "其他方式";
    if (settled && settled.refundedAmount >= (settled.amount ?? order.totalAmount)) return view("refunded", label);
    return view(order.status === "cancelled" ? "refunding" : "paid", label);
  }
  if (order.status === "cancelled") return view(order.cancelReason === "payment_expired" ? "expired" : "cancelled");

  const latest = attempts.find((a) => a.merchantTradeNo === order.merchantTradeNo);
  if (!latest) return view("awaiting");
  const label = methodInfo(latest.method).label;
  if (order.reviewReason || latest.status === "exception") return view("confirming", label);
  if (latest.status === "failed") return view("failed", label);
  if (latest.payableUntil && latest.instructions) {
    // 期限剛過時可能仍有入帳通知在途中
    return latest.payableUntil.getTime() > now ? view("issued", label, latest.instructions) : view("confirming", label);
  }
  return view(returned && latest.status === "created" ? "confirming" : "awaiting", label);
}
