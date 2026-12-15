import { isIP, isIPv6 } from "net";
import type { Request } from "express";

/**
 * 取得客戶端 IP。
 * - 設定 CLIENT_IP_HEADER 時採用該標頭（必須是由最外層代理「覆寫」的標頭，例如 Cloudflare 的 cf-connecting-ip）。
 * - 否則採用 Express 依 trust proxy 計算的 req.ip。
 * 一律不直接信任使用者可自行附加的 X-Forwarded-For。
 */
export function resolveClientIp(req: Request, header: string | null): string {
  if (header) {
    const value = req.headers[header];
    if (typeof value === "string" && isIP(value.trim())) return value.trim();
  }
  return req.ip ?? "unknown";
}

/** 頻率限制用：IPv6 以 /64 為單位，避免同一用戶輪換位址繞過 */
export function ipBucket(ip: string): string {
  const v4 = ip.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/i);
  if (v4) return v4[1];
  if (!isIPv6(ip)) return ip;
  const [head, tail = ""] = ip.split("%")[0].split("::");
  const left = head ? head.split(":") : [];
  const right = tail ? tail.split(":") : [];
  const full = ip.includes("::")
    ? [...left, ...Array(Math.max(0, 8 - left.length - right.length)).fill("0"), ...right]
    : left;
  return `${full.slice(0, 4).map((h) => parseInt(h || "0", 16).toString(16)).join(":")}::/64`;
}
