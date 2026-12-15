"use client";

import { useState } from "react";
import { verifyMfa } from "@/lib/mfa";

/** 輸入驗證器 App 的驗證碼，或改用復原碼 */
export function MfaForm({ onVerified, onCancel }: { onVerified: () => void; onCancel?: () => void }) {
  const [code, setCode] = useState("");
  const [recovery, setRecovery] = useState(false);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError("");
    try {
      await verifyMfa(code);
      onVerified();
    } catch (err) {
      setError((err as Error).message);
      setCode("");
    } finally {
      setBusy(false);
    }
  }

  return (
    <form onSubmit={submit} className="space-y-4">
      <label className="block text-sm text-neutral-600">
        {recovery ? "輸入一組復原碼（每組只能使用一次）" : "輸入驗證器 App 顯示的 6 位數驗證碼"}
        <input
          autoFocus
          required
          value={code}
          onChange={(e) => setCode(e.target.value)}
          inputMode={recovery ? "text" : "numeric"}
          autoComplete="one-time-code"
          maxLength={recovery ? 30 : 7}
          className="mt-2 w-full rounded-lg border border-neutral-300 px-3.5 py-2 text-center font-mono text-lg tracking-widest text-neutral-900 focus:border-pumpkin-500 focus:outline-none"
        />
      </label>
      {error && <p role="alert" className="text-sm text-red-600">{error}</p>}
      <div className="flex gap-2">
        {onCancel && (
          <button type="button" onClick={onCancel} className="flex-1 rounded-lg border border-neutral-300 py-2.5 text-sm font-medium text-neutral-600 hover:bg-neutral-50">
            取消
          </button>
        )}
        <button disabled={busy} className="flex-1 rounded-lg bg-pumpkin-600 py-2.5 text-sm font-bold text-white hover:bg-pumpkin-700 disabled:opacity-50">
          {busy ? "驗證中…" : "驗證"}
        </button>
      </div>
      <button type="button" onClick={() => { setRecovery(!recovery); setCode(""); setError(""); }} className="text-xs text-neutral-500 underline">
        {recovery ? "改用驗證器 App" : "手機不在身邊？改用復原碼"}
      </button>
    </form>
  );
}
