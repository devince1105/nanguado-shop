import type { Order } from "@repo/db";
import type { ServiceMode } from "../config/app-config";

/**
 * 測試環境不可送出真實客人資料：綠界公開測試商店的後台任何人都能登入查看。
 * 沙箱模式一律以假資料取代；門市、金額、統編等非個資欄位維持原值以便測試。
 */
export function customerFor(mode: ServiceMode, order: Order) {
  if (mode === "production") {
    const { recipientName, recipientPhone, recipientEmail, recipientAddress, carrierNum } = order;
    return { recipientName, recipientPhone, recipientEmail, recipientAddress, carrierNum };
  }
  return {
    recipientName: "測試收件人",
    recipientPhone: "0900000000",
    recipientEmail: "test@example.com",
    recipientAddress: "測試地址",
    carrierNum: order.carrierNum && (order.carrierType === "natural" ? "AB12345678901234" : "/TEST123"),
  };
}
