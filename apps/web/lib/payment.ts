import type { PaymentForm, PaymentMethodOption, PaymentState } from "./types";

/** 將付款表單以隱藏 form POST 到金流商的付款頁 */
export function submitPaymentForm(payment: PaymentForm) {
  const form = document.createElement("form");
  form.method = "POST";
  form.action = payment.action;
  form.style.display = "none";
  for (const [name, value] of Object.entries(payment.params)) {
    const input = document.createElement("input");
    input.type = "hidden";
    input.name = name;
    input.value = String(value);
    form.appendChild(input);
  }
  document.body.appendChild(form);
  form.submit();
}

export type PaymentOptions = { onlinePayment: boolean; methods?: PaymentMethodOption[]; storePickup: boolean; codMaxAmount?: number };

const CARD: PaymentMethodOption = { id: "credit_card", label: "信用卡", min: 1, max: null, deferred: false };

/** API 尚未提供 methods 時（前後端部署時間差）只顯示信用卡 */
export const onlineMethods = (o: PaymentOptions): PaymentMethodOption[] => (o.onlinePayment ? (o.methods ?? [CARD]) : []);

export const fitsAmount = (m: PaymentMethodOption, amount: number) => amount >= m.min && (m.max === null || amount <= m.max);

export const PAYMENT_STATES: Record<PaymentState, { title: string; text: string; tone: "ok" | "wait" | "bad"; badge: string }> = {
  paid: { title: "付款成功！", text: "感謝您的購買，我們將盡快為您出貨。", tone: "ok", badge: "已付款" },
  cod: { title: "訂單已成立", text: "包裹送達門市後，請於櫃檯取貨付款。", tone: "ok", badge: "取貨付款" },
  issued: { title: "請完成繳費", text: "請於期限內依下列資訊繳費，入帳後會自動更新訂單並寄信通知您。", tone: "wait", badge: "待繳費" },
  awaiting: { title: "訂單尚未付款", text: "訂單已成立，完成付款後將盡快為您出貨。", tone: "wait", badge: "待付款" },
  confirming: { title: "付款結果確認中", text: "正在向金流商確認結果，請勿重複付款。若已完成付款，狀態會自動更新。", tone: "wait", badge: "確認中" },
  failed: { title: "付款未完成", text: "這次付款沒有成功，並未收取款項。您可以重新付款。", tone: "bad", badge: "付款失敗" },
  expired: { title: "付款期限已過", text: "訂單已自動取消，如仍需要商品請重新下單。", tone: "bad", badge: "逾期未付" },
  cancelled: { title: "訂單已取消", text: "此訂單已取消，不需付款。", tone: "bad", badge: "已取消" },
  refunding: { title: "退款處理中", text: "訂單已取消，我們正在處理退款。", tone: "wait", badge: "退款處理中" },
  refunded: { title: "已退款", text: "款項已退回，實際入帳時間依銀行作業為準。", tone: "ok", badge: "已退款" },
};

export const formatDeadline = (iso: string) =>
  new Date(iso).toLocaleString("zh-TW", { timeZone: "Asia/Taipei", month: "long", day: "numeric", weekday: "short", hour: "2-digit", minute: "2-digit", hour12: false });
