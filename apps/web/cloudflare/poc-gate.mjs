const encoder = new TextEncoder();

async function sha256(text) {
  return new Uint8Array(
    await crypto.subtle.digest("SHA-256", encoder.encode(text)),
  );
}

/** 先雜湊成等長再逐位元比較，避免以回應時間猜出密碼 */
async function safeEqual(a, b) {
  const [x, y] = await Promise.all([sha256(a), sha256(b)]);
  let diff = 0;
  for (let i = 0; i < x.length; i++) diff |= x[i] ^ y[i];
  return diff === 0;
}

/**
 * 驗證 PoC 站的 Basic Auth。通過回傳 null，否則回傳要直接送出的 Response。
 * @param {Request} request
 * @param {string | undefined} credentials "帳號:密碼"；未設定時一律拒絕
 */
export async function checkPocAccess(request, credentials) {
  if (!credentials) {
    return withNoindex(new Response("PoC access is not configured", { status: 503 }));
  }
  const given = request.headers.get("authorization") ?? "";
  if (await safeEqual(given, `Basic ${btoa(credentials)}`)) return null;
  return withNoindex(
    new Response("Authentication required", {
      status: 401,
      headers: { "WWW-Authenticate": 'Basic realm="poc"' },
    }),
  );
}

/** 測試站一律不讓搜尋引擎收錄、不讓任何中間層快取 */
export function withNoindex(res) {
  const out = new Response(res.body, res);
  out.headers.set("X-Robots-Tag", "noindex, nofollow");
  out.headers.set("Cache-Control", "private, no-store");
  return out;
}
