import type { Metadata } from "next";
import "./globals.css";
import { MfaDialog } from "@/components/admin/MfaDialog";
import { Toaster } from "@/components/ui/Toaster";
import { getSettings } from "@/lib/api";
import { SITE_URL } from "@/lib/site";

export async function generateMetadata(): Promise<Metadata> {
  const s = await getSettings();
  return {
    metadataBase: new URL(SITE_URL),
    title: {
      default: `${s.shopName}｜${s.shopTagline}`,
      template: `%s｜${s.shopName}`,
    },
    description: s.shopDescription,
  };
}

export default function RootLayout({
  children,
}: Readonly<{ children: React.ReactNode }>) {
  return (
    <html lang="zh-Hant-TW" suppressHydrationWarning>
      <body className="flex min-h-screen flex-col">
        {process.env.SITE_ENV === "staging" && (
          <p role="status" className="bg-amber-400 px-4 py-1.5 text-center text-sm font-semibold text-neutral-900">
            測試環境：不會真實扣款或出貨，請勿輸入真實卡號
          </p>
        )}
        {children}
        <MfaDialog />
        <Toaster />
      </body>
    </html>
  );
}
