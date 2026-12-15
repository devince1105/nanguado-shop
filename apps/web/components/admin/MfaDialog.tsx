"use client";

import { useMfaPrompt } from "@/lib/mfa";
import { MfaForm } from "./MfaForm";

/** 敏感操作的重新驗證視窗；通過後原操作會自動繼續 */
export function MfaDialog() {
  const settle = useMfaPrompt((s) => s.settle);
  if (!settle) return null;
  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="mfa-title"
      onKeyDown={(e) => e.key === "Escape" && settle(false)}
      className="fixed inset-0 z-[100] flex items-center justify-center bg-black/50 p-4"
    >
      <div className="w-full max-w-sm rounded-2xl bg-white p-6 shadow-xl">
        <h2 id="mfa-title" className="mb-4 text-base font-bold text-neutral-900">請再次驗證身分</h2>
        <MfaForm onVerified={() => settle(true)} onCancel={() => settle(false)} />
      </div>
    </div>
  );
}
