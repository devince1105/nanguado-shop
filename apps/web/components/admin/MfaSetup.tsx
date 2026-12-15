"use client";

import { useState } from "react";
import { encode } from "uqr";
import { confirmMfaSetup, sendMfaSetupCode, startMfaSetup } from "@/lib/mfa";
import { useAuthStore } from "@/lib/store/auth";

function QrCode({ text }: { text: string }) {
  const { data, size } = encode(text, { border: 2 });
  const path = data.flatMap((row, y) => row.map((on, x) => (on ? `M${x} ${y}h1v1h-1z` : ""))).join("");
  return (
    <svg viewBox={`0 0 ${size} ${size}`} role="img" aria-label="驗證器設定 QR Code" className="mx-auto w-52 bg-white" shapeRendering="crispEdges">
      <path d={path} fill="#000" />
    </svg>
  );
}

type Step = { name: "start" } | { name: "email" } | { name: "scan"; secret: string; uri: string } | { name: "done"; token: string; codes: string[] };

/** 設定或更換驗證器：信箱驗證碼 → 掃描 → 確認 → 保存復原碼 */
export function MfaSetup({ onDone }: { onDone: () => void }) {
  const setToken = useAuthStore((s) => s.setToken);
  const [step, setStep] = useState<Step>({ name: "start" });
  const [code, setCode] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  async function run(action: () => Promise<Step>) {
    setBusy(true);
    setError("");
    try {
      setStep(await action());
      setCode("");
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  const button = "w-full rounded-lg bg-pumpkin-600 py-2.5 text-sm font-bold text-white hover:bg-pumpkin-700 disabled:opacity-50";
  const message = error && <p role="alert" className="text-sm text-red-600">{error}</p>;

  if (step.name === "start") {
    return (
      <div className="space-y-4">
        <p className="text-sm text-neutral-600">請先在手機安裝驗證器 App（例如 Google Authenticator 或 1Password）。我們會寄一組驗證碼到您的信箱，以確認是您本人。</p>
        {message}
        <button disabled={busy} className={button} onClick={() => run(async () => (await sendMfaSetupCode(), { name: "email" }))}>
          {busy ? "寄送中…" : "寄送信箱驗證碼"}
        </button>
        <button type="button" onClick={() => { setStep({ name: "email" }); setError(""); }} className="text-xs text-neutral-500 underline">已有驗證碼，直接輸入</button>
      </div>
    );
  }

  if (step.name === "done") {
    return (
      <div className="space-y-4">
        <p className="text-sm font-bold text-neutral-900">設定完成，請立即保存復原碼</p>
        <p className="text-sm text-neutral-600">手機遺失時可用來登入，每組只能使用一次。離開此畫面後不會再顯示。</p>
        <pre className="select-all rounded-lg bg-neutral-100 p-4 text-center font-mono text-sm leading-7 text-neutral-900">{step.codes.join("\n")}</pre>
        <button className={button} onClick={() => { setToken(step.token); onDone(); }}>我已保存，繼續</button>
      </div>
    );
  }

  return (
    <form
      className="space-y-4"
      onSubmit={(e) => {
        e.preventDefault();
        void run(async () => {
          if (step.name === "email") return { name: "scan", ...(await startMfaSetup(code)) };
          const { token, recoveryCodes } = await confirmMfaSetup(code);
          return { name: "done", token, codes: recoveryCodes };
        });
      }}
    >
      {step.name === "scan" && (
        <>
          <p className="text-sm text-neutral-600">以驗證器 App 掃描，或手動輸入下方金鑰。</p>
          <QrCode text={step.uri} />
          <p className="select-all break-all text-center font-mono text-xs text-neutral-500">{step.secret}</p>
        </>
      )}
      <label className="block text-sm text-neutral-600">
        {step.name === "email" ? "輸入 6 位數設定驗證碼" : "輸入驗證器 App 顯示的 6 位數驗證碼"}
        <input
          key={step.name}
          autoFocus
          required
          pattern="\d{6}"
          maxLength={6}
          inputMode="numeric"
          autoComplete="one-time-code"
          value={code}
          onChange={(e) => setCode(e.target.value)}
          className="mt-2 w-full rounded-lg border border-neutral-300 px-3.5 py-2 text-center font-mono text-lg tracking-widest text-neutral-900 focus:border-pumpkin-500 focus:outline-none"
        />
      </label>
      {message}
      <button disabled={busy} className={button}>{busy ? "確認中…" : "下一步"}</button>
    </form>
  );
}
