// 假 API：依網址回傳指定狀態，並記錄收到的前台金鑰
import { createServer } from "http";
const seen = { server: [], browser: [], other: [] };
const json = (res, status, body, headers = {}) => res.writeHead(status, { "content-type": "application/json", ...headers }).end(JSON.stringify(body));
createServer((req, res) => {
  if (req.url === "/seen") return json(res, 200, seen);
  seen[req.headers.origin ? "browser" : "server"].push(req.headers["x-ssr-key"] ?? null);
  const status = Number(req.url.match(/(?:s-|category=s-)(\d{3})/)?.[1] ?? 0);
  if (status === 302) return json(res, 302, {}, { location: "http://127.0.0.1:4001/steal" });
  if (status) return json(res, status, { message: "stub" });
  if (req.url.endsWith("/categories")) return json(res, 200, [429, 503].map((s) => ({ id: s, slug: `s-${s}`, name: "分類", productCount: 1 })));
  if (req.url.includes("category=")) return json(res, 200, { items: [], pagination: { page: 1, limit: 12, total: 0, totalPages: 0 } });
  if (req.url.endsWith("/settings")) return json(res, 200, { shopName: "測試", shopTagline: "t", shopEmoji: "x", shopDescription: "d" });
  return json(res, 503, { message: "stub" });
}).listen(4000);
createServer((req, res) => {
  seen.other.push(req.headers["x-ssr-key"] ?? null);
  json(res, 200, { name: "轉址後的內容" });
}).listen(4001);
