import { inspect } from "util";

const SENSITIVE_KEY = /pass|token|secret|credential|hash_?(key|iv)|api_?key|ssr|authorization|cookie|^code$|otp|e?mail|phone|addr|recipient|receiver|sender|carrier|^name$/i;

const PATTERNS: [RegExp, string][] = [
  // SQL 錯誤會附上完整參數（可能含姓名、地址、密碼雜湊）
  [/\bparams: [\s\S]*?(?=\n\s+at |$)/g, "params: [redacted]"],
  [/:\/\/[^\s/@]+@/g, "://[redacted]@"],
  [/\bBearer\s+\S+/gi, "Bearer [redacted]"],
  [/\beyJ[\w-]{5,}\.[\w-]+\.[\w-]*/g, "[jwt]"],
  [/\bre_\w{10,}/g, "[key]"],
  [/[\w.+-]+@[\w-]+(?:\.[\w-]+)*\.[A-Za-z]{2,}\b/g, "[email]"],
  [/(?<!\d)(?:\+?886-?|0)9\d{2}-?\d{3}-?\d{3}(?!\d)/g, "[phone]"],
];

export function redactText(text: string): string {
  return PATTERNS.reduce((s, [pattern, to]) => s.replace(pattern, to), text).slice(0, 10_000);
}

/** 移除個資與憑證後才可寫入 log；各處不必（也不應）自行處理 */
export function redact(value: unknown, depth = 0): unknown {
  if (typeof value === "string") return redactText(value);
  if (value instanceof Error) {
    // 只取訊息與堆疊：錯誤物件的其他屬性可能帶有完整請求或資料列
    const cause = value.cause instanceof Error ? `\n原因：${value.cause.stack ?? value.cause.message}` : "";
    return redactText((value.stack ?? `${value.name}: ${value.message}`) + cause);
  }
  if (typeof value !== "object" || value === null) return value;
  if (depth > 3) return "[…]";
  if (Array.isArray(value)) return value.slice(0, 20).map((v) => redact(v, depth + 1));
  if (Object.getPrototypeOf(value) !== Object.prototype) return redactText(inspect(value, { depth: 1 }));
  return Object.fromEntries(
    Object.entries(value).map(([k, v]) => [k, SENSITIVE_KEY.test(k) ? "[redacted]" : redact(v, depth + 1)]),
  );
}
