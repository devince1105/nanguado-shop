/** 登入後的導向目標只允許站內路徑；其他一律回首頁（防止 open redirect） */
export function safeRedirect(target: string | null | undefined): string {
  if (!target?.startsWith("/")) return "/";
  try {
    const base = "https://internal.invalid";
    const url = new URL(target, base);
    const path = url.pathname + url.search + url.hash;
    // 正規化後仍可能變成 //host（例如 /.//host）
    return url.origin === base && !path.startsWith("//") ? path : "/";
  } catch {
    return "/";
  }
}
