import * as crypto from "crypto";

export interface EcpayConfig {
  hashKey: string;
  hashIV: string;
}

/**
 * 綠界科技 CheckMacValue 簽章工具（自 nanguado-studio 已驗證版本複製）。
 * 金鑰一律由呼叫端明確提供，不內建任何預設值（避免正式環境誤用公開測試金鑰）。
 */
export class EcpayService {
  private readonly hashKey: string;
  private readonly hashIV: string;

  constructor(config: EcpayConfig) {
    if (!config?.hashKey || !config?.hashIV) {
      throw new Error("EcpayService 缺少 hashKey / hashIV");
    }
    this.hashKey = config.hashKey;
    this.hashIV = config.hashIV;
  }

  /**
   * 依綠界規範產生 CheckMacValue：
   * 參數 A-Z 排序 → HashKey/HashIV 前後包夾 → URL encode（.NET 風格）→ SHA256 大寫。
   */
  generateCheckMacValue(params: Record<string, any>, hashType: "sha256" | "md5" = "sha256"): string {
    const sortedKeys = Object.keys(params)
      .filter((key) => key !== "CheckMacValue")
      .sort((a, b) => a.localeCompare(b));

    const paramString = sortedKeys
      .map((key) => `${key}=${params[key]}`)
      .join("&");

    const rawString = `HashKey=${this.hashKey}&${paramString}&HashIV=${this.hashIV}`;

    const urlEncodedString = encodeURIComponent(rawString)
      .toLowerCase()
      .replace(/%2d/g, "-")
      .replace(/%5f/g, "_")
      .replace(/%2e/g, ".")
      .replace(/%21/g, "!")
      .replace(/%2a/g, "*")
      .replace(/%28/g, "(")
      .replace(/%29/g, ")")
      .replace(/%20/g, "+"); // 綠界規定空白須編碼為 +

    return crypto
      .createHash(hashType)
      .update(urlEncodedString)
      .digest("hex")
      .toUpperCase();
  }

  /** 反向驗證綠界回傳資料的 CheckMacValue 是否正確 */
  verifyCheckMacValue(
    payload: Record<string, unknown>,
    hashType: "sha256" | "md5" = "sha256",
  ): boolean {
    const received = payload?.CheckMacValue;
    if (typeof received !== "string" || !received) return false;
    // 綠界欄位皆為純字串；巢狀物件 / 陣列（重複參數）一律視為不可信
    if (Object.values(payload).some((v) => typeof v !== "string")) return false;
    const expected = Buffer.from(this.generateCheckMacValue(payload, hashType));
    const actual = Buffer.from(received.toUpperCase());
    return expected.length === actual.length && crypto.timingSafeEqual(expected, actual);
  }

  /**
   * AES-128-CBC 加密 (PKCS7 padding)
   */
  encryptAES(plainText: string): string {
    const cipher = crypto.createCipheriv("aes-128-cbc", this.hashKey, this.hashIV);
    let encrypted = cipher.update(plainText, "utf8", "base64");
    encrypted += cipher.final("base64");
    return encrypted;
  }

  /**
   * AES-128-CBC 解密 (PKCS7 padding)
   */
  decryptAES(encryptedBase64: string): string {
    const decipher = crypto.createDecipheriv("aes-128-cbc", this.hashKey, this.hashIV);
    let decrypted = decipher.update(encryptedBase64, "base64", "utf8");
    decrypted += decipher.final("utf8");
    return decrypted;
  }
}
