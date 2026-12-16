import { NextResponse, type NextRequest } from "next/server";
import { API_URL } from "@/lib/api";
import { buildCsp } from "@/lib/csp";

export function middleware(request: NextRequest) {
  const nonce = btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(16))));
  const csp = buildCsp(nonce, API_URL, process.env.NODE_ENV === "development");
  // Next.js 從請求標頭讀取 nonce，套用到自己產生的腳本
  const headers = new Headers(request.headers);
  headers.set("Content-Security-Policy", csp);
  const response = NextResponse.next({ request: { headers } });
  response.headers.set("Content-Security-Policy", csp);
  if (process.env.SITE_ENV === "staging") response.headers.set("X-Robots-Tag", "noindex, nofollow");
  return response;
}

export const config = {
  matcher: [{ source: "/((?!_next/static|_next/image|favicon.ico).*)" }],
};
