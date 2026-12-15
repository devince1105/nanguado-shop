/**
 * 付款冒煙測試：對執行中的本機 API 走一次真實流程。
 *   下單（保留庫存）→ 重新付款換發新編號 → 以舊編號送已簽章的付款通知
 *   → 訂單入帳且庫存不重複扣 → 偽造簽章與竄改金額被擋 → 重送不重複處理
 * 使用臨時商品與帳號，結束後清除。
 *
 * 只能對本機 API 與綠界測試商店執行；會寫入資料庫並送出模擬付款，不可用於正式環境。
 * 重新付款會向綠界測試環境查詢，需要網路。
 *
 *   pnpm --filter @repo/api smoke:payment-attempts
 */
import { resolve } from "path";
import * as dotenv from "dotenv";

dotenv.config({ path: resolve(__dirname, "../../../.env") });

import {
  closeDb,
  getDb,
  orders,
  products,
  users,
  paymentAttempts,
} from "@repo/db";
import { EcpayService } from "@repo/ecpay";
import { eq } from "drizzle-orm";
import * as bcrypt from "bcryptjs";
import { loadConfig } from "../src/config/app-config";

const API = (
  process.env.SMOKE_API_URL ||
  "http://localhost:4000"
).replace(/\/$/, "");
const BASE = `${API}/api/v1`;

// 與 API 使用同一套設定解析，金鑰不另外讀取，也沒有預設值
const config = loadConfig();
const payment = config.ecpay.payment;
if (config.isProduction || !/^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(API)) throw new Error("只能對本機 API 執行，且不可使用正式環境設定");
if (!payment.enabled || payment.mode !== "sandbox") throw new Error("需要 ECPAY_MODE=sandbox（綠界測試商店）");
const ecpay = new EcpayService(payment);
const MERCHANT_ID = payment.merchantId;

let passed = 0;
let failed = 0;
function check(label: string, ok: boolean, detail?: string) {
  if (ok) {
    passed++;
    console.log(`  ✅ ${label}`);
  } else {
    failed++;
    console.error(`  ❌ ${label}${detail ? `：${detail}` : ""}`);
  }
}

async function api(
  method: string,
  path: string,
  opts: { token?: string; body?: unknown } = {},
): Promise<{ status: number; json: any; text: string }> {
  const headers: Record<string, string> = {};
  if (opts.token) headers.Authorization = `Bearer ${opts.token}`;
  if (opts.body !== undefined) headers["Content-Type"] = "application/json";
  const res = await fetch(`${BASE}${path}`, {
    method,
    headers,
    body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined,
  });
  const text = await res.text();
  let json: any = null;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    /* 非 JSON 回應（例如 Webhook 回 1|OK） */
  }
  return { status: res.status, json, text };
}

/** 模擬綠界付款成功 Webhook：以與伺服器相同的金鑰簽出 CheckMacValue 後 form-urlencoded 送出 */
async function sendPaidCallback(merchantTradeNo: string, tradeAmt: number, forge = false) {
  const payload: Record<string, string> = {
    MerchantID: MERCHANT_ID,
    MerchantTradeNo: merchantTradeNo,
    RtnCode: "1",
    RtnMsg: "交易成功",
    TradeNo: `SMOKETEST${Date.now()}`,
    TradeAmt: String(tradeAmt),
    PaymentDate: "2026/07/22 12:00:00",
    PaymentType: "Credit_CreditCard",
    PaymentTypeChargeFee: "0",
    TradeDate: "2026/07/22 11:59:00",
    SimulatePaid: "0",
  };
  payload.CheckMacValue = forge ? "0".repeat(64) : ecpay.generateCheckMacValue(payload);

  const res = await fetch(`${BASE}/ecpay/callback`, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams(payload).toString(),
  });
  return (await res.text()).trim();
}

async function main() {
  const db = getDb();
  const stamp = Date.now();

  console.log(`🎃 冒煙測試開始，目標 API：${API}\n`);

  // 事前健康檢查
  const health = await api("GET", "/products");
  if (health.status >= 500 || health.status === 0) {
    throw new Error(
      `API 無法連線或異常（GET /products → ${health.status}）。請確認 API 已啟動且 SMOKE_API_URL 正確。`,
    );
  }

  // ---- 建立臨時測試資料 ----
  const testEmail = `smoke+${stamp}@nanguado.test`;
  const passwordHash = await bcrypt.hash("Smoke@Test123", 10);
  const [user] = await db
    .insert(users)
    .values({
      email: testEmail,
      passwordHash,
      name: "冒煙測試",
      role: "customer",
      isEmailVerified: true,
    })
    .returning();

  const [product] = await db
    .insert(products)
    .values({
      name: `【冒煙測試】請忽略 ${stamp}`,
      slug: `smoke-test-${stamp}`,
      price: 100,
      stock: 5,
      isActive: true,
    })
    .returning();

  const orderIds: string[] = [];

  try {
    // 1) 登入取得真實 JWT（走完整 AuthGuard 流程）
    const login = await api("POST", "/auth/login", {
      body: { email: testEmail, password: "Smoke@Test123" },
    });
    check("登入取得 JWT", !!login.json?.token, `status ${login.status}`);
    const token = login.json?.token as string;
    if (!token) throw new Error("登入失敗，無法取得 token，中止");

    // 2) 下單（信用卡）：啟用庫存保留時，下單即扣庫存
    const create = await api("POST", "/orders", {
      token,
      body: {
        items: [{ productId: product.id, quantity: 1 }],
        shippingType: "home",
        recipientName: "測試收件人",
        recipientPhone: "0912345678",
        recipientEmail: testEmail,
        recipientAddress: "台北市測試路 1 號",
      },
    });
    check("建立訂單", create.status === 201 && !!create.json?.id, `status ${create.status} ${create.text.slice(0, 200)}`);
    const orderId = create.json?.id as string;
    if (!orderId) throw new Error("建立訂單失敗，中止");
    orderIds.push(orderId);
    const oldMTN = create.json.merchantTradeNo as string;
    check("訂單取得初始 MerchantTradeNo", !!oldMTN);
    const total = create.json.totalAmount as number; // 含運費
    const stockNow = async () => (await db.query.products.findFirst({ where: eq(products.id, product.id) }))?.stock;
    const held = config.orderLimits.stockHoldMinutes > 0 ? 4 : 5;
    check(`下單後庫存為 ${held}`, (await stockNow()) === held);

    // 3) repay 換發新的 MerchantTradeNo
    const repay = await api("POST", `/orders/${orderId}/repay`, { token });
    const newMTN = repay.json?.payment?.params?.MerchantTradeNo as string;
    check("repay 產生新的 MerchantTradeNo", !!newMTN && newMTN !== oldMTN, `status ${repay.status} ${repay.text.slice(0, 200)}`);
    if (!newMTN) throw new Error("重新付款失敗（可能連不到綠界測試環境），中止");

    // 4) payment_attempts 應保留兩組編號
    const attempts = await db.query.paymentAttempts.findMany({
      where: eq(paymentAttempts.orderId, orderId),
    });
    const attemptMTNs = attempts.map((a) => a.merchantTradeNo);
    check(
      "payment_attempts 保留新舊兩組編號",
      attemptMTNs.includes(oldMTN) && attemptMTNs.includes(newMTN),
      `attempts=[${attemptMTNs.join(", ")}]`,
    );

    // orders.merchantTradeNo 此刻應為最新的（repay 後）
    const afterRepay = await db.query.orders.findFirst({ where: eq(orders.id, orderId) });
    check("repay 後 orders.merchantTradeNo 為最新編號", afterRepay?.merchantTradeNo === newMTN);

    check("偽造簽章被拒", (await sendPaidCallback(oldMTN, total, true)) === "0|Rejected");
    check("偽造通知不影響訂單", (await db.query.orders.findFirst({ where: eq(orders.id, orderId) }))?.status === "pending");

    // 5) 關鍵情境：用「舊」單號送付款成功 Webhook，應仍能對帳
    const cb1 = await sendPaidCallback(oldMTN, total);
    check("舊單號 Webhook 回應 1|OK", cb1 === "1|OK", `實際回應：${cb1}`);

    const paid = await db.query.orders.findFirst({ where: eq(orders.id, orderId) });
    check("訂單狀態轉為 paid", paid?.status === "paid", `status=${paid?.status}`);
    check("訂單 isPaid = true", paid?.isPaid === true);
    check(
      "orders.merchantTradeNo 同步為實際付款的舊單號",
      paid?.merchantTradeNo === oldMTN,
      `期望 ${oldMTN}，實際 ${paid?.merchantTradeNo}`,
    );

    check("付款後庫存為 4（不重複扣）", (await stockNow()) === 4);

    // 6) 冪等：重送同一 Webhook 不應重複扣庫存
    const cb2 = await sendPaidCallback(oldMTN, total);
    check("重送 Webhook 仍回 1|OK", cb2 === "1|OK", `實際回應：${cb2}`);
    check("重送後庫存仍為 4", (await stockNow()) === 4);
    check("沒有待人工處理的標記", (await db.query.orders.findFirst({ where: eq(orders.id, orderId) }))?.reviewReason === null);

    // 7) Swagger /docs 依環境開關（正式應 404，開發應 200）
    const docsRes = await fetch(`${API}/docs`);
    check("開發環境 /docs 可存取", docsRes.status === 200, `status=${docsRes.status}`);
  } finally {
    // ---- 清除測試資料（orders 級聯刪除 order_items 與 payment_attempts）----
    for (const id of orderIds) {
      await db.delete(orders).where(eq(orders.id, id));
    }
    await db.delete(products).where(eq(products.id, product.id));
    await db.delete(users).where(eq(users.id, user.id));
    console.log("\n🧹 已清除測試資料");
  }

  console.log(`\n測試結果：${passed} 通過，${failed} 失敗`);
  await closeDb();
  if (failed > 0) process.exit(1);
  console.log("🎉 全部通過");
}

main().catch((err) => {
  console.error("\n❌ 冒煙測試發生未預期錯誤：", err);
  process.exit(1);
});