/** 結帳時表單會送往的合作商頁面；新增金流商時在此加入 */
const PAYMENT_HOSTS = [
  "https://payment.ecpay.com.tw",
  "https://payment-stage.ecpay.com.tw",
  "https://logistics.ecpay.com.tw",
  "https://logistics-stage.ecpay.com.tw",
  "https://ccore.newebpay.com",
  "https://core.newebpay.com",
];
const GOOGLE = "https://accounts.google.com/gsi/";

/**
 * 內容安全政策。腳本只信任帶有本次請求 nonce 者（及其載入的腳本），不允許 inline 或 eval。
 * 樣式保留 unsafe-inline：React 的 style 屬性與 Google 登入按鈕需要。
 */
export function buildCsp(nonce: string, apiUrl: string, dev = false): string {
  const api = new URL(apiUrl).origin;
  const directives: Record<string, string[]> = {
    "default-src": ["'self'"],
    "script-src": ["'self'", `'nonce-${nonce}'`, "'strict-dynamic'", ...(dev ? ["'unsafe-eval'"] : [])],
    "style-src": ["'self'", "'unsafe-inline'", `${GOOGLE}style`],
    // 商品圖可由後台填入任意 https 網址
    "img-src": ["'self'", "data:", "blob:", "https:"],
    "font-src": ["'self'"],
    "connect-src": ["'self'", api, GOOGLE, ...(dev ? ["ws:"] : [])],
    "frame-src": [GOOGLE],
    "form-action": ["'self'", ...PAYMENT_HOSTS],
    "frame-ancestors": ["'none'"],
    "base-uri": ["'none'"],
    "object-src": ["'none'"],
  };
  return Object.entries(directives).map(([k, v]) => `${k} ${v.join(" ")}`).join("; ");
}
