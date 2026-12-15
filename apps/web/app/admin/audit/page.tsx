"use client";

import { useEffect, useState } from "react";
import { getAuditLogs, type AuditLog } from "@/lib/admin-api";
import { useAuthStore } from "@/lib/store/auth";

const ACTIONS: Record<string, string> = {
  "auth.login": "登入（密碼或 Google）",
  "auth.mfa": "兩步驟驗證",
  "auth.mfa_enabled": "設定驗證器",
  "auth.password_change": "變更密碼",
  "auth.password_reset": "以信箱重設密碼",
  "cli.mfa_reset": "主機指令：重設兩步驟驗證",
  "cli.mfa_code": "主機指令：取得設定驗證碼",
  "POST /products": "新增商品",
  "PATCH /products/:id": "修改商品",
  "DELETE /products/:id": "刪除商品",
  "PATCH /orders/:id/status": "變更訂單狀態",
  "PATCH /orders/:id/void-invoice": "作廢發票",
  "POST /orders/:id/refunds": "申請退款",
  "POST /refunds/:id/resolve": "確認退款結果",
  "POST /refunds/:id/sync": "查詢退款進度",
  "POST /payments/:attemptId/capture": "信用卡請款",
  "POST /payments/:attemptId/reconcile": "查詢付款結果",
  "POST /orders/:id/review/resolve": "結案人工處理",
  "POST /users/:id/cod-reset": "解除貨到付款限制",
  "POST /orders/:id/uncollected": "標記未取貨",
  "PATCH /users/:id/role": "變更會員角色",
  "PATCH /users/:id/status": "停用或恢復會員",
  "POST /users/:id/reset-mfa": "重設管理員兩步驟驗證",
  "DELETE /users/:id": "刪除會員",
  "PATCH /settings": "修改商店設定",
};
const RESULTS = { success: "成功", failed: "失敗", started: "未確認完成" } as const;
const show = (v: unknown) => (v === null ? "無" : typeof v === "object" ? JSON.stringify(v) : String(v));

function Changes({ changes }: { changes: AuditLog["changes"] }) {
  const { fields, ...rest } = changes ?? {};
  const entries = Object.entries(rest);
  if (!entries.length) return <>{Array.isArray(fields) && fields.length ? `欄位：${fields.join("、")}` : "—"}</>;
  return (
    <>
      {entries.map(([key, value]) => (
        <div key={key} className="break-all">
          {key}：{Array.isArray(value) ? `${show(value[0])} → ${show(value[1])}` : show(value)}
        </div>
      ))}
    </>
  );
}

export default function AuditPage() {
  const token = useAuthStore((s) => s.token);
  const [page, setPage] = useState(1);
  const [data, setData] = useState<{ items: AuditLog[]; pagination: { totalPages: number } } | null>(null);
  const [error, setError] = useState("");

  useEffect(() => {
    if (!token) return;
    getAuditLogs(token, page).then(setData, (err) => setError((err as Error).message));
  }, [token, page]);

  return (
    <div className="space-y-6 p-6 lg:p-8">
      <div>
        <h1 className="text-xl font-bold text-neutral-900">操作紀錄</h1>
        <p className="mt-1 text-sm text-neutral-500">管理員的登入與所有變更操作。若有不認得的紀錄，請立即變更密碼。</p>
      </div>
      {error && <p role="alert" className="text-sm text-red-600">{error}</p>}
      <div className="overflow-x-auto rounded-2xl border border-neutral-200 bg-white">
        <table className="w-full text-left text-sm">
          <thead className="bg-neutral-50 text-xs text-neutral-500">
            <tr>{["時間", "操作者", "操作", "結果", "對象", "變更", "IP"].map((h) => <th key={h} className="whitespace-nowrap px-4 py-3 font-medium">{h}</th>)}</tr>
          </thead>
          <tbody className="divide-y divide-neutral-100">
            {data?.items.map((log) => (
              <tr key={log.id} className="align-top text-neutral-700">
                <td className="whitespace-nowrap px-4 py-3">{new Date(log.createdAt).toLocaleString("zh-TW")}</td>
                <td className="px-4 py-3">{log.actorEmail ?? log.actorId ?? "系統"}</td>
                <td className="px-4 py-3">{ACTIONS[log.action] ?? log.action}</td>
                <td className={`whitespace-nowrap px-4 py-3 ${log.result === "success" ? "" : "font-bold text-red-600"}`}>{RESULTS[log.result]}</td>
                <td className="px-4 py-3 font-mono text-xs">{log.targetId ?? "—"}</td>
                <td className="min-w-48 px-4 py-3 text-xs"><Changes changes={log.changes} /></td>
                <td className="px-4 py-3 font-mono text-xs">{log.ip ?? "—"}</td>
              </tr>
            ))}
          </tbody>
        </table>
        {data && !data.items.length && <p className="p-6 text-center text-sm text-neutral-500">尚無紀錄</p>}
      </div>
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
