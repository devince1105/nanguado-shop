import type { Order, OrderItem } from "@repo/db";
import { escapeHtml as e } from "../mail/html";

const money = (n: number) => `NT$${n.toLocaleString("zh-TW")}`;

/** 付款成功通知信 */
export function paidEmail(order: Order, items: OrderItem[]) {
  const cell = "padding:8px 0;border-bottom:1px solid #f0f0f0;";
  const rows = items
    .map((it) => {
      const variant = it.selectedVariant
        ? `<span style="color:#999;font-size:12px;"> (${e(Object.values(it.selectedVariant).join(" / "))})</span>`
        : "";
      return `<tr><td style="${cell}">${e(it.productName)}${variant} × ${it.quantity}</td>
        <td style="${cell}text-align:right;">${money(it.unitPrice * it.quantity)}</td></tr>`;
    })
    .join("");
  return {
    to: order.recipientEmail,
    subject: `【付款成功】訂單 ${order.merchantTradeNo} 確認通知`,
    html: `
      <div style="font-family:sans-serif;padding:20px;max-width:600px;border:1px solid #eee;border-radius:8px;">
        <h2 style="color:#ea580c;border-bottom:2px solid #ea580c;padding-bottom:10px;">🎃 付款成功，訂單確認中</h2>
        <p>親愛的 ${e(order.recipientName)}，感謝您的訂購！我們已收到您的付款，將盡快為您出貨。</p>
        <p style="color:#666;font-size:14px;">訂單編號：<b>${e(order.merchantTradeNo)}</b></p>
        <table style="width:100%;border-collapse:collapse;margin:16px 0;font-size:14px;">${rows}
          <tr><td style="padding:12px 0;font-weight:bold;">訂單總金額</td>
          <td style="padding:12px 0;text-align:right;font-weight:bold;color:#c2410c;">${money(order.totalAmount)}</td></tr>
        </table>
        <p style="color:#666;font-size:14px;">寄送地址：${e(order.recipientAddress)}</p>
        ${order.invoiceNo ? `<p style="color:#666;font-size:14px;">電子發票號碼：<b style="color:#ea580c;">${e(order.invoiceNo)}</b></p>` : ""}
        <hr style="border:0;border-top:1px solid #eee;margin:20px 0;" />
        <p style="color:#999;font-size:12px;text-align:center;">南瓜多 本舖 團隊 敬上</p>
      </div>`,
  };
}
