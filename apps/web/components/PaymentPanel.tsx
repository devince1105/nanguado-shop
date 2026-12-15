"use client";

import { useEffect, useState } from "react";
import { API_URL, formatPrice } from "@/lib/api";
import { fitsAmount, formatDeadline, onlineMethods, PAYMENT_STATES, submitPaymentForm, type PaymentOptions } from "@/lib/payment";
import { useToastStore } from "@/lib/store/toast";
import type { Order, PaymentInstructions } from "@/lib/types";

const TONES = {
  ok: { box: "bg-green-100 text-green-600", path: "m4.5 12.75 6 6 9-13.5" },
  wait: { box: "bg-amber-100 text-amber-600", path: "M12 6v6l4 2" },
  bad: { box: "bg-red-100 text-red-600", path: "M6 18 18 6M6 6l12 12" },
};

function CopyRow({ label, value }: { label: string; value: string }) {
  const showToast = useToastStore((s) => s.show);
  const copy = () =>
    navigator.clipboard.writeText(value).then(
      () => showToast(`已複製${label}`),
      () => showToast("無法複製，請長按選取", "error"),
    );
  return (
    <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1 py-2.5">
      <dt className="text-sm text-neutral-500">{label}</dt>
      <dd className="flex min-w-0 items-center gap-3">
        <span className="break-all font-mono text-base font-bold text-neutral-900">{value}</span>
        <button type="button" onClick={copy} aria-label={`複製${label}`} className="shrink-0 rounded-full border border-neutral-200 px-3 py-1.5 text-xs font-medium text-neutral-600 hover:bg-neutral-50">
          複製
        </button>
      </dd>
    </div>
  );
}

function Instructions({ info, amount }: { info: PaymentInstructions; amount: number }) {
  return (
    <section aria-label="繳費資訊" className="mt-8 rounded-2xl border border-amber-200 bg-amber-50/40 p-5 sm:p-6">
      <dl className="divide-y divide-amber-100">
        {info.bankCode && <CopyRow label="銀行代碼" value={info.bankCode} />}
        {info.account && <CopyRow label="繳費帳號" value={info.account} />}
        {info.code && <CopyRow label="繳費代碼" value={info.code} />}
        {info.barcodes?.map((code, i) => <CopyRow key={code} label={`條碼 ${i + 1}`} value={code} />)}
        <div className="flex justify-between gap-4 py-2.5">
          <dt className="text-sm text-neutral-500">繳費金額</dt>
          <dd className="text-base font-bold text-pumpkin-700">{formatPrice(amount)}</dd>
        </div>
        <div className="flex justify-between gap-4 py-2.5">
          <dt className="text-sm text-neutral-500">繳費期限</dt>
          <dd className="text-right text-sm font-bold text-neutral-900">{formatDeadline(info.expiresAt)}</dd>
        </div>
      </dl>
      <p className="mt-3 text-xs leading-relaxed text-neutral-500">金額須完全相符；每組帳號或代碼限繳一次，逾期後請勿繳費。</p>
    </section>
  );
}

/** 重新付款；可改用其他已開放的付款方式 */
function Repay({ order, token }: { order: Order; token: string }) {
  const showToast = useToastStore((s) => s.show);
  const [options, setOptions] = useState<PaymentOptions>({ onlinePayment: true, storePickup: true });
  const [picked, setPicked] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    fetch(`${API_URL}/api/v1/payments/options`)
      .then((res) => (res.ok ? res.json() : null))
      .then((body) => body && setOptions(body))
      .catch(() => undefined);
  }, []);

  const methods = onlineMethods(options).filter((m) => fitsAmount(m, order.totalAmount));
  const method = methods.find((m) => m.id === picked) ?? methods[0];
  if (!method) return null;

  const pay = async () => {
    setBusy(true);
    try {
      const res = await fetch(`${API_URL}/api/v1/orders/${order.id}/repay`, {
        method: "POST",
        headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
        body: JSON.stringify(method.id === "credit_card" ? {} : { paymentMethod: method.id }),
      });
      const body = await res.json().catch(() => null);
      if (!res.ok || !body?.payment) throw new Error(body?.message ?? "重新付款失敗");
      submitPaymentForm(body.payment);
    } catch (err) {
      showToast(err instanceof Error ? err.message : "重新付款失敗", "error");
      setBusy(false);
    }
  };

  return (
    <div className="mx-auto mt-6 max-w-sm">
      {methods.length > 1 && (
        <fieldset className="mb-4 space-y-2">
          <legend className="mb-2 text-sm font-medium text-neutral-700">付款方式</legend>
          {methods.map((m) => (
            <label key={m.id} className="flex cursor-pointer items-center gap-3 rounded-xl border border-neutral-200 px-4 py-3 text-sm has-[:checked]:border-pumpkin-600 has-[:checked]:bg-pumpkin-50/50">
              <input type="radio" name="repayMethod" checked={m.id === method.id} onChange={() => setPicked(m.id)} className="h-4 w-4 accent-pumpkin-600" />
              {m.label}
            </label>
          ))}
        </fieldset>
      )}
      <button type="button" onClick={pay} disabled={busy} className="w-full rounded-full bg-pumpkin-600 px-8 py-3 text-sm font-bold text-white hover:bg-pumpkin-700 disabled:opacity-60">
        {busy ? "處理中…" : "前往付款"}
      </button>
      {order.stockHoldExpiresAt && <p className="mt-2 text-center text-xs text-neutral-500">請於 {formatDeadline(order.stockHoldExpiresAt)} 前完成付款</p>}
    </div>
  );
}

export function PaymentPanel({ order, token, onRefresh }: { order: Order; token: string; onRefresh: () => Promise<void> }) {
  const [busy, setBusy] = useState(false);
  const info = order.paymentInfo;
  const state = PAYMENT_STATES[info?.state ?? (order.isPaid ? "paid" : "awaiting")];
  const tone = TONES[state.tone];
  return (
    <div>
      <div className="text-center" role="status">
        <div className={`mx-auto flex h-20 w-20 items-center justify-center rounded-full ${tone.box}`}>
          <svg aria-hidden className="h-10 w-10" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2.5}>
            <path strokeLinecap="round" strokeLinejoin="round" d={tone.path} />
          </svg>
        </div>
        <h1 className="mt-5 text-2xl font-bold text-neutral-900">{state.title}</h1>
        <p className="mx-auto mt-2 max-w-md text-sm text-neutral-500">{state.text}</p>
      </div>
      {info?.state === "issued" && info.instructions && <Instructions info={info.instructions} amount={order.totalAmount} />}
      {order.canRepay && <Repay order={order} token={token} />}
      {(info?.state === "issued" || info?.state === "confirming") && (
        <div className="mt-4 text-center">
          <button
            type="button"
            disabled={busy}
            onClick={() => {
              setBusy(true);
              void onRefresh().finally(() => setBusy(false));
            }}
            className="rounded-full border border-neutral-200 px-5 py-2 text-sm font-medium text-neutral-700 hover:bg-neutral-50 disabled:opacity-60"
          >
            {busy ? "查詢中…" : "更新付款狀態"}
          </button>
        </div>
      )}
    </div>
  );
}
