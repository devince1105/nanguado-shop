import { createCipheriv, createDecipheriv, createHash, timingSafeEqual } from "node:crypto";

/**
 * 藍新加解密。只用 node:crypto 與全域 Buffer，不依賴 NestJS，
 * 在 Node.js 與 Cloudflare workerd（nodejs_compat）結果相同。
 */
export type NewebpayKeys = { hashKey: string; hashIV: string };

const sha256 = (text: string) => createHash("sha256").update(text).digest("hex").toUpperCase();

/** PHP http_build_query 相容的編碼（空白為 +） */
export const buildQuery = (params: Record<string, string>) => new URLSearchParams(params).toString();

/** 4.1.1 加密；取消授權與請退款的 PostData_ 使用相同方式 */
export function encryptTradeInfo(query: string, { hashKey, hashIV }: NewebpayKeys): string {
  const cipher = createCipheriv("aes-256-cbc", hashKey, hashIV);
  return cipher.update(query, "utf8", "hex") + cipher.final("hex");
}

export const tradeSha = (tradeInfo: string, { hashKey, hashIV }: NewebpayKeys) =>
  sha256(`HashKey=${hashKey}&${tradeInfo}&HashIV=${hashIV}`);

export function safeEqual(a: unknown, b: string): boolean {
  if (typeof a !== "string") return false;
  const [x, y] = [Buffer.from(a.toUpperCase()), Buffer.from(b)];
  return x.length === y.length && timingSafeEqual(x, y);
}

/** 必須先以 TradeSha 驗證再解密。補位可能以 16 或 32 位元組為單位，故自行移除 */
export function decryptTradeInfo(tradeInfo: string, { hashKey, hashIV }: NewebpayKeys): string {
  const decipher = createDecipheriv("aes-256-cbc", hashKey, hashIV).setAutoPadding(false);
  const raw = Buffer.concat([decipher.update(tradeInfo, "hex"), decipher.final()]);
  const pad = raw.at(-1) ?? 0;
  if (pad < 1 || pad > 32 || pad > raw.length || !raw.subarray(-pad).every((b) => b === pad)) {
    throw new Error("TradeInfo 補位不正確");
  }
  return raw.subarray(0, -pad).toString("utf8");
}

type Trade = { Amt: string | number; MerchantID: string; MerchantOrderNo: string };
/** 查詢請求用 */
export const checkValue = (t: Trade, k: NewebpayKeys) =>
  sha256(`IV=${k.hashIV}&Amt=${t.Amt}&MerchantID=${t.MerchantID}&MerchantOrderNo=${t.MerchantOrderNo}&Key=${k.hashKey}`);
/** 查詢回應用 */
export const checkCode = (t: Trade & { TradeNo: string }, k: NewebpayKeys) =>
  sha256(
    `HashIV=${k.hashIV}&Amt=${t.Amt}&MerchantID=${t.MerchantID}&MerchantOrderNo=${t.MerchantOrderNo}&TradeNo=${t.TradeNo}&HashKey=${k.hashKey}`,
  );
