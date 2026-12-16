import type { NextConfig } from "next";

// Vercel 正式部署缺少金鑰時讓建置失敗；失敗的建置不會上線，原本的網站不受影響
if (process.env.VERCEL_ENV === "production" && !((process.env.SSR_API_KEY?.length ?? 0) >= 32)) {
  throw new Error("SSR_API_KEY 未設定或少於 32 字元：請在 Vercel 的 Production 環境設定，值與 API 相同");
}

const nextConfig: NextConfig = {
  output: "standalone",
  poweredByHeader: false,
  // CSP 需要每次請求的 nonce，由 middleware.ts 設定
  headers: async () => [
    {
      source: "/:path*",
      headers: [
        { key: "Strict-Transport-Security", value: "max-age=63072000" },
        { key: "X-Content-Type-Options", value: "nosniff" },
        { key: "X-Frame-Options", value: "DENY" },
        { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
        { key: "Permissions-Policy", value: "camera=(), microphone=(), geolocation=(), payment=(), usb=()" },
        // 允許 Google 登入與門市地圖的彈出視窗回傳結果
        { key: "Cross-Origin-Opener-Policy", value: "same-origin-allow-popups" },
      ],
    },
    // 個人與後台頁面不收錄，也不可被任何中間層快取
    ...["/admin", "/cart", "/checkout", "/member", "/orders", "/login", "/register", "/forgot-password"].map((path) => ({
      source: `${path}/:rest*`,
      headers: [
        { key: "X-Robots-Tag", value: "noindex" },
        { key: "Cache-Control", value: "private, no-store" },
      ],
    })),
  ],
  images: {
    // 商品圖為 placeholder（picsum），直接載入原圖即可
    unoptimized: true,
    remotePatterns: [
      { protocol: "https", hostname: "picsum.photos" },
      { protocol: "https", hostname: "images.unsplash.com" },
      // Cloudflare R2 公開讀取（r2.dev 開發網址，之後綁自訂網域也可再加）
      { protocol: "https", hostname: "**.r2.dev" },
      { protocol: "https", hostname: "**.r2.cloudflarestorage.com" },
    ],
  },
};

export default nextConfig;
