"use client";

import { useCallback, useEffect, useState } from "react";
import { getMfaStatus, type MfaStatus } from "@/lib/mfa";
import { useAuthStore } from "@/lib/store/auth";
import { MfaForm } from "./MfaForm";
import { MfaSetup } from "./MfaSetup";

/** 後台入口：通過兩步驟驗證後才顯示內容（實際權限由 API 強制執行） */
export function MfaGate({ children }: { children: React.ReactNode }) {
  const logout = useAuthStore((s) => s.logout);
  const [status, setStatus] = useState<MfaStatus | null>(null);
  const [error, setError] = useState("");

  const load = useCallback(() => {
    setError("");
    getMfaStatus().then(setStatus, (err) => setError((err as Error).message));
  }, []);
  useEffect(load, [load]);

  if (status?.verified) return <>{children}</>;
  return (
    <div className="flex flex-1 items-center justify-center bg-neutral-50 px-4 py-16">
      <div className="w-full max-w-sm rounded-2xl border border-neutral-200 bg-white p-6 shadow-sm">
        <h1 className="mb-4 text-lg font-bold text-neutral-900">{status && !status.enabled ? "設定兩步驟驗證" : "兩步驟驗證"}</h1>
        {error ? (
          <div className="space-y-4">
            <p role="alert" className="text-sm text-red-600">{error}</p>
            <button onClick={load} className="text-sm text-pumpkin-600 underline">重試</button>
          </div>
        ) : !status ? (
          <p className="text-sm text-neutral-500">載入中…</p>
        ) : status.enabled ? (
          <MfaForm onVerified={load} />
        ) : (
          <MfaSetup onDone={load} />
        )}
        <button onClick={logout} className="mt-6 text-xs text-neutral-500 underline">登出</button>
      </div>
    </div>
  );
}
