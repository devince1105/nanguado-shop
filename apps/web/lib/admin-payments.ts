import type { PaymentSettlement } from "./types";

export const PROVIDER: Record<string, string> = { ecpay: "綠界", newebpay: "藍新", cod: "貨到付款" };
export const ATTEMPT: Record<string, string> = { created: "未付款", failed: "失敗", expired: "未付款（已失效）", paid: "已收款", exception: "異常" };
const STAGE = { none: "未", requested: "待送銀行", processing: "處理中", done: "完成" } as const;

/** 請款狀態；收款後仍需請款，款項才會撥付 */
export function captureText(s: PaymentSettlement | null): string {
  if (!s) return "尚無資料";
  if (s.voided) return "已取消授權";
  return s.capture ? (s.capture === "none" ? "未請款" : `請款${STAGE[s.capture]}`) : "不需請款";
}
/** 只有預計日期，實際撥款須以金流商後台與銀行帳戶為準 */
export function fundText(s: PaymentSettlement | null): string {
  if (!s || s.voided) return "—";
  return s.fundDate ? `預計 ${s.fundDate}` : "尚未排定";
}
