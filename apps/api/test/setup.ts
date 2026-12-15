import "reflect-metadata";

process.env.NODE_ENV = "test";
process.env.DATABASE_URL = process.env.TEST_DATABASE_URL ?? "postgresql://postgres@127.0.0.1:55432/shop_test";
process.env.JWT_SECRET = "test-only-0123456789-abcdefghijklmnopqrstuv";
process.env.API_BASE_URL = "http://localhost:4000";
process.env.WEB_BASE_URL = "http://localhost:3000";
for (const key of Object.keys(process.env)) {
  if (/^(ECPAY|NEWEBPAY|PAYUNI|SMTP|RESEND|R2)_/.test(key) || key === "INVOICE_ENABLED") delete process.env[key];
}
// 測試以此標頭模擬不同客戶端 IP
process.env.CLIENT_IP_HEADER = "x-test-ip";

// 一般測試不受下單次數限制；限制本身由 inventory.test.ts 驗證
process.env.ORDER_MAX_PER_HOUR = "1000";
process.env.COD_MAX_OPEN_ORDERS = "1000";
// 既有測試涵蓋「付款後才扣庫存」的流程；保留庫存與貨到付款規則由 business-rules.test.ts 驗證
process.env.STOCK_HOLD_MINUTES = "0";
process.env.COD_MAX_AMOUNT = "900000";
