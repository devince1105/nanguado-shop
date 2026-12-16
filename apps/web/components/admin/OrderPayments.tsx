"use client";

import { useCallback, useEffect, useState } from "react";
import {
  getOrderPayments,
  reconcilePayment,
  requestRefund,
  resolveRefund,
  resolveReview,
  retryJob,
  syncRefund,
  type OrderPaymentDetail,
} from "@/lib/admin-api";
import { ATTEMPT, captureText, fundText, PROVIDER } from "@/lib/admin-payments";
import { formatPrice } from "@/lib/api";
import { useToastStore } from "@/lib/store/toast";
import type { Order } from "@/lib/types";

const REVIEW: Record<string, string> = {
  amount_mismatch: "付款金額與訂單不符，請至金流商後台核對",
  oversold: "已付款但庫存不足，請補貨或退款；物流需人工處理",
  duplicate_payment: "同一訂單重複付款，請退款",
  second_charge: "同一組訂單編號收到兩筆款項，請至金流商後台依下方交易序號退款，勿使用本頁退款",
  payment_unknown: "逾期但無法確認是否已付款，請至金流後台查詢",
  paid_after_cancel: "訂單取消後才收到付款，請退款",
  unexpected_payment: "訂單狀態與付款不符，請人工核對",
  refund_required: "已付款訂單遭取消，請退款",
  cod_collected_after_cancel: "已取消的貨到付款訂單仍被取件付款",
  job_failed: "發票、物流或通知作業失敗，請於下方重試",
};
const REFUND: Record<string, string> = {
  processing: "處理中",
  submitted: "已受理，等待銀行完成",
  succeeded: "已退款",
  failed: "失敗",
  unknown: "結果不明，請至金流商後台確認",
  manual_required: "請至金流商後台退款後登錄結果",
};
const JOB: Record<string, string> = { invoice: "發票", logistics: "物流", paid_email: "通知信" };
const button = "rounded-md border border-neutral-300 bg-white px-2 py-1 text-xs font-semibold text-neutral-700 hover:bg-neutral-100 disabled:opacity-50";

export function OrderPayments({ order, token, onChanged }: { order: Order; token: string | null; onChanged: () => void }) {
  const showToast = useToastStore((s) => s.show);
  const [detail, setDetail] = useState<OrderPaymentDetail | null>(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    if (token) setDetail(await getOrderPayments(token, order.id).catch(() => null));
  }, [token, order.id]);
  useEffect(() => void load(), [load]);

  async function run<T>(action: (token: string) => Promise<T>, done: string | ((result: T) => [string, "success" | "error"])) {
    if (!token || busy) return;
    setBusy(true);
    try {
      const result = await action(token);
      if (typeof done === "string") showToast(done, "success");
      else showToast(...done(result));
      await load();
      onChanged();
    } catch (err) {
      showToast(err instanceof Error ? err.message : "操作失敗", "error");
    } finally {
      setBusy(false);
    }
  }

  function refund(attempt: OrderPaymentDetail["attempts"][number]) {
    const max = (attempt.amount ?? 0) - attempt.refundedAmount;
    const amount = Number(prompt(`退款金額（最多 ${max}）`, String(max)));
    if (!Number.isInteger(amount) || amount < 1) return;
    if (!confirm(`確定要對付款 ${attempt.merchantTradeNo} 申請退款 NT$${amount}？`)) return;
    const idempotencyKey = crypto.randomUUID();
    void run((t) => requestRefund(t, order.id, { attemptId: attempt.id, amount, idempotencyKey }), (r) =>
      r.status === "failed" ? [r.note ?? "退款沒有成功", "error"] : [`退款：${REFUND[r.status]}`, "success"],
    );
  }

  return (
    <div className="mb-5 space-y-3 text-sm">
      {order.reviewReason && (
        <div className="flex items-center justify-between gap-4 rounded-lg border border-red-200 bg-red-50 px-4 py-3 text-red-800">
          <p className="font-semibold">⚠️ {REVIEW[order.reviewReason] ?? order.reviewReason}</p>
          <button
            disabled={busy}
            className={button}
            onClick={() => confirm("確定已處理完成？") && run((t) => resolveReview(t, order.id), "已結案")}
          >
            標記已處理
          </button>
        </div>
      )}
      {detail && (
        <div>
          <h4 className="text-xs font-bold tracking-wider text-neutral-400">付款紀錄</h4>
          {detail.events.filter((e) => e.outcome === "second_charge").map((e) => (
            <p key={e.id} className="mt-2 text-red-800">多收的款項，交易序號：{String(e.summary?.tradeNo ?? "—")}</p>
          ))}
          <ul className="mt-2 space-y-1.5">
            {detail.attempts.map((a) => (
              <li key={a.id} className="flex flex-wrap items-center gap-2 text-neutral-700">
                <span className="font-mono text-xs">{a.merchantTradeNo}</span>
                <span>
                  {PROVIDER[a.provider] ?? a.provider}
                  {a.mode === "sandbox" && "（測試）"}・{a.provider === "cod" ? "取貨付款" : ATTEMPT[a.status]}・{formatPrice(a.amount ?? 0)}
                  {a.refundedAmount > 0 && `・已退 ${formatPrice(a.refundedAmount)}`}
                  {a.status === "paid" && a.settlement && `・${captureText(a.settlement)}・撥款 ${fundText(a.settlement)}`}
                </span>
                {a.providerTradeNo && <span className="font-mono text-xs text-neutral-500">金流序號 {a.providerTradeNo}</span>}
                {a.provider !== "cod" && (
                  <button disabled={busy} className={button} onClick={() => run((t) => reconcilePayment(t, a.id), "查詢完成")}>
                    查詢付款結果
                  </button>
                )}
                {["paid", "exception"].includes(a.status) && a.refundedAmount < (a.amount ?? 0) && (
                  <button disabled={busy} className={button} onClick={() => refund(a)}>
                    退款
                  </button>
                )}
              </li>
            ))}
            {detail.refunds.map((r) => (
              <li key={r.id} className="flex flex-wrap items-center gap-2 text-neutral-700">
                <span>
                  退款 {formatPrice(r.amount)}・{REFUND[r.status]}
                  {r.note && `（${r.note}）`}
                </span>
                {["submitted", "unknown"].includes(r.status) && (
                  <button disabled={busy} className={button} onClick={() => run((t) => syncRefund(t, r.id), "已查詢退款進度")}>
                    查詢進度
                  </button>
                )}
                {["submitted", "unknown", "manual_required"].includes(r.status) && (
                  <>
                    <button disabled={busy} className={button} onClick={() => confirm("已在金流商後台確認退款成功？") && run((t) => resolveRefund(t, r.id, true), "已登錄退款")}>
                      登錄成功
                    </button>
                    <button disabled={busy} className={button} onClick={() => confirm("確認這筆退款沒有成功？") && run((t) => resolveRefund(t, r.id, false), "已登錄失敗")}>
                      登錄失敗
                    </button>
                  </>
                )}
              </li>
            ))}
            {detail.jobs
              .filter((j) => j.status !== "done")
              .map((j) => (
                <li key={j.id} className="flex flex-wrap items-center gap-2 text-neutral-700">
                  <span>
                    {JOB[j.type] ?? j.type}作業：{j.status === "failed" ? "失敗" : "處理中"}
                    {j.lastError && `（${j.lastError}）`}
                  </span>
                  {j.status === "failed" && (
                    <button disabled={busy} className={button} onClick={() => run((t) => retryJob(t, j.id), "已重新排入")}>
                      重試
                    </button>
                  )}
                </li>
              ))}
          </ul>
        </div>
      )}
    </div>
  );
}
