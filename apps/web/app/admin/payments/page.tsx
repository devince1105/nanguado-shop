"use client";

import { useCallback, useEffect, useState } from "react";
import { capturePayment, getPayments, getPaymentSummary, reconcilePayment, type PaymentRow, type PaymentSummary } from "@/lib/admin-api";
import { ATTEMPT, captureText, fundText, PROVIDER } from "@/lib/admin-payments";
import { formatPrice } from "@/lib/api";
import { useAuthStore } from "@/lib/store/auth";
import { useToastStore } from "@/lib/store/toast";

const VIEWS = [
  ["attention", "待處理"],
  ["paid", "已收款"],
  ["capture", "請款中"],
  ["refund", "退款"],
  ["unpaid", "未付款"],
  ["all", "全部"],
] as const;
const ORDER: Record<string, string> = { pending: "待付款", paid: "待出貨", shipped: "已出貨", completed: "已完成", cancelled: "已取消" };
const button = "rounded-md border border-neutral-300 bg-white px-2 py-1 text-xs font-semibold text-neutral-700 hover:bg-neutral-100 disabled:opacity-50";
const thisMonth = () => new Date(Date.now() + 8 * 3600_000).toISOString().slice(0, 7);

export default function PaymentsPage() {
  const token = useAuthStore((s) => s.token);
  const showToast = useToastStore((s) => s.show);
  const [view, setView] = useState<string>("paid");
  const [page, setPage] = useState(1);
  const [month, setMonth] = useState(thisMonth);
  const [data, setData] = useState<{ items: PaymentRow[]; pagination: { totalPages: number } } | null>(null);
  const [summary, setSummary] = useState<PaymentSummary | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    if (!token) return;
    try {
      const [rows, total] = await Promise.all([getPayments(token, view, page), month ? getPaymentSummary(token, month) : null]);
      setData(rows);
      if (total) setSummary(total);
      setError("");
    } catch (err) {
      setError((err as Error).message);
    }
  }, [token, view, page, month]);
  useEffect(() => void load(), [load]);

  async function run(action: (token: string) => Promise<string>) {
    if (!token || busy) return;
    setBusy(true);
    try {
      showToast(await action(token));
      await load();
    } catch (err) {
      showToast(err instanceof Error ? err.message : "操作失敗", "error");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="space-y-6 p-6 lg:p-8">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <h1 className="text-xl font-bold text-neutral-900">付款對帳</h1>
          <p className="mt-1 text-sm text-neutral-500">收款、請款、撥款與退款分開顯示。撥款日為金流商提供的預計日期，請以銀行入帳為準。</p>
        </div>
        <label className="text-sm text-neutral-600">
          月份
          <input type="month" value={month} onChange={(e) => setMonth(e.target.value)} className="ml-2 rounded-lg border border-neutral-200 bg-white px-3 py-1.5" />
        </label>
      </div>
      {error && <p role="alert" className="text-sm text-red-600">{error}</p>}

      {summary?.query?.lockedUntil ? (
        <p role="alert" className="rounded-lg border border-red-200 bg-red-50 px-4 py-3 text-sm font-semibold text-red-800">
          藍新已暫停本店的查詢功能，約 {new Date(summary.query.lockedUntil).toLocaleString("zh-TW")} 恢復。期間仍可收到付款通知，但無法自動補查付款與退款。
        </p>
      ) : summary?.query && summary.query.unknownUsed >= summary.query.unknownMax ? (
        <p role="status" className="rounded-lg border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-900">
          未完成付款的訂單較多，查詢已排隊，庫存可能較晚釋出。已收款的查詢與退款不受影響。
        </p>
      ) : null}

      {summary && (
        <div className="overflow-x-auto rounded-2xl border border-neutral-200 bg-white">
          <table className="w-full text-right text-sm">
            <caption className="sr-only">{summary.month} 收款彙總</caption>
            <thead className="bg-neutral-50 text-xs text-neutral-500">
              <tr>{["金流商", "筆數", "收款", "已退款", "尚未完成請款", "預計撥款日已到", "無撥款資料"].map((h, i) => <th key={h} className={`whitespace-nowrap px-4 py-3 font-medium ${i ? "" : "text-left"}`}>{h}</th>)}</tr>
            </thead>
            <tbody className="divide-y divide-neutral-100 text-neutral-700">
              {summary.providers.map((p) => (
                <tr key={`${p.provider}-${p.mode}`}>
                  <td className="whitespace-nowrap px-4 py-3 text-left font-medium">{PROVIDER[p.provider] ?? p.provider}{p.mode === "sandbox" && "（測試）"}</td>
                  <td className="px-4 py-3">{p.count}</td>
                  {[p.received, p.refunded, p.awaitingCapture, p.fundDue, p.fundUnknown].map((n, i) => <td key={i} className="whitespace-nowrap px-4 py-3">{formatPrice(n)}</td>)}
                </tr>
              ))}
            </tbody>
          </table>
          {!summary.providers.length && <p className="p-6 text-center text-sm text-neutral-500">這個月沒有收款</p>}
        </div>
      )}

      <div className="flex flex-wrap gap-2" role="group" aria-label="篩選">
        {VIEWS.map(([id, label]) => (
          <button key={id} aria-pressed={view === id} onClick={() => { setView(id); setPage(1); }} className={`rounded-full border px-4 py-1.5 text-sm font-medium ${view === id ? "border-pumpkin-600 bg-pumpkin-600 text-white" : "border-neutral-200 bg-white text-neutral-600 hover:bg-neutral-50"}`}>
            {label}{id === "attention" && summary ? `（${summary.attention}）` : ""}
          </button>
        ))}
      </div>

      <div className="overflow-x-auto rounded-2xl border border-neutral-200 bg-white">
        <table className="w-full text-left text-sm">
          <thead className="bg-neutral-50 text-xs text-neutral-500">
            <tr>{["建立 / 付款時間", "商店訂單編號", "金流商 / 交易序號", "收款", "請款", "撥款", "退款", "訂單", ""].map((h, i) => <th key={i} className="whitespace-nowrap px-4 py-3 font-medium">{h}</th>)}</tr>
          </thead>
          <tbody className="divide-y divide-neutral-100">
            {data?.items.map((r) => (
              <tr key={r.id} className="align-top text-neutral-700">
                <td className="whitespace-nowrap px-4 py-3 text-xs">{new Date(r.createdAt).toLocaleString("zh-TW")}{r.paidAt && <><br />{new Date(r.paidAt).toLocaleString("zh-TW")}</>}</td>
                <td className="px-4 py-3 font-mono text-xs">{r.merchantTradeNo}</td>
                <td className="whitespace-nowrap px-4 py-3">{PROVIDER[r.provider] ?? r.provider}{r.mode === "sandbox" && "（測試）"}・{r.methodLabel}<br /><span className="font-mono text-xs text-neutral-500">{r.providerTradeNo ?? "—"}</span></td>
                <td className="whitespace-nowrap px-4 py-3">{ATTEMPT[r.status]}<br />{formatPrice(r.amount ?? 0)}</td>
                <td className="whitespace-nowrap px-4 py-3">{r.status === "paid" ? captureText(r.settlement) : "—"}</td>
                <td className="whitespace-nowrap px-4 py-3">{r.status === "paid" ? fundText(r.settlement) : "—"}</td>
                <td className="whitespace-nowrap px-4 py-3">
                  {r.refundedAmount ? formatPrice(r.refundedAmount) : "—"}
                  {r.refundOpen && <p className="text-xs text-amber-700">退款未完成</p>}
                  {r.mismatch && <p className="text-xs font-bold text-red-600">與金流商紀錄不符</p>}
                </td>
                <td className="whitespace-nowrap px-4 py-3">{ORDER[r.orderStatus] ?? r.orderStatus}{r.reviewReason && <p className="text-xs font-bold text-red-600">需人工處理</p>}</td>
                <td className="space-x-2 whitespace-nowrap px-4 py-3">
                  <button disabled={busy} className={button} onClick={() => run((t) => reconcilePayment(t, r.id).then(() => "已更新"))}>查詢</button>
                  {r.status === "paid" && r.settlement?.capture === "none" && !r.settlement.voided && (
                    <button disabled={busy} className={button} onClick={() => confirm(`確定要請款 ${formatPrice(r.amount ?? 0)}？`) && run((t) => capturePayment(t, r.id).then((c) => (c.state === "submitted" ? "已送出請款" : (c.note ?? "請至金流商後台請款"))))}>請款</button>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        {data && !data.items.length && <p className="p-6 text-center text-sm text-neutral-500">沒有符合的紀錄</p>}
      </div>
      <p className="text-xs text-neutral-500">退款與結案請至「訂單管理」開啟該筆訂單。</p>
      {data && data.pagination.totalPages > 1 && (
        <div className="flex items-center justify-center gap-4 text-sm">
          <button disabled={page <= 1} onClick={() => setPage(page - 1)} className="disabled:opacity-40">上一頁</button>
          <span>{page} / {data.pagination.totalPages}</span>
          <button disabled={page >= data.pagination.totalPages} onClick={() => setPage(page + 1)} className="disabled:opacity-40">下一頁</button>
        </div>
      )}
    </div>
  );
}
