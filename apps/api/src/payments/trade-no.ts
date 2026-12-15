import { randomInt } from "crypto";

/** 商店訂單編號：NGD + 13 位時間戳 + 4 位安全亂數（共 20 字元，各家金流皆可用；唯一性由資料庫保證） */
export const generateMerchantTradeNo = () => `NGD${Date.now()}${randomInt(10_000).toString().padStart(4, "0")}`;
