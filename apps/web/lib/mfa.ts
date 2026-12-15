import { create } from "zustand";
import { API_URL } from "./api";
import { useAuthStore } from "./store/auth";

export type MfaStatus = { enabled: boolean; verified: boolean; recoveryCodesLeft: number | null };

async function call<T>(path: string, body?: object): Promise<T> {
  const res = await fetch(`${API_URL}/api/v1/auth/mfa${path}`, {
    method: body ? "POST" : "GET",
    cache: "no-store",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${useAuthStore.getState().token}` },
    body: body && JSON.stringify(body),
  });
  const data = await res.json().catch(() => null);
  if (res.status === 403 && data?.code === "MFA_RECENT_REQUIRED" && (await requestMfa())) return call<T>(path, body);
  if (!res.ok) throw new Error(data?.message ?? "驗證失敗，請稍後再試");
  return data;
}

export const getMfaStatus = () => call<MfaStatus>("");
export const sendMfaSetupCode = () => call<{ success: boolean }>("/setup-code", {});
export const startMfaSetup = (code: string) => call<{ secret: string; uri: string }>("/setup", { code });
/** 呼叫端須先顯示復原碼，再以 setToken 換上新的 token */
export const confirmMfaSetup = (code: string) => call<{ token: string; recoveryCodes: string[] }>("/confirm", { code });

export async function verifyMfa(code: string) {
  const { token } = await call<{ token: string | null }>("/verify", { code });
  if (token) useAuthStore.getState().setToken(token);
}

/** 敏感操作需要重新驗證時，由 MfaDialog 顯示輸入視窗；取消則回傳 false */
export const useMfaPrompt = create<{ settle: ((ok: boolean) => void) | null }>(() => ({ settle: null }));

let pending: Promise<boolean> | null = null;
export function requestMfa(): Promise<boolean> {
  pending ??= new Promise<boolean>((resolve) => {
    useMfaPrompt.setState({
      settle: (ok) => {
        pending = null;
        useMfaPrompt.setState({ settle: null });
        resolve(ok);
      },
    });
  });
  return pending;
}
