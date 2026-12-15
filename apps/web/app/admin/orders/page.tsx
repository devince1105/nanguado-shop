"use client";

import React, { useCallback, useEffect, useState } from "react";
import { useAuthStore } from "@/lib/store/auth";
import { useToastStore } from "@/lib/store/toast";
import { formatPrice, API_URL } from "@/lib/api";
import { getAdminOrders, markOrderUncollected, updateOrderStatus } from "@/lib/admin-api";
import { CANCEL_REASONS, type Order } from "@/lib/types";
import { OrderPayments } from "@/components/admin/OrderPayments";

const STATUS_LABELS: Record<string, { text: string; className: string }> = {
  pending: { text: "待付款", className: "bg-amber-50 text-amber-700 border-amber-100" },
  paid: { text: "已付款", className: "bg-green-50 text-green-700 border-green-100" },
  shipped: { text: "已出貨", className: "bg-blue-50 text-blue-700 border-blue-100" },
  completed: { text: "已完成", className: "bg-neutral-50 text-neutral-700 border-neutral-100" },
  cancelled: { text: "已取消", className: "bg-red-50 text-red-700 border-red-100" },
};

const STATUS_TABS = [
  { value: "", label: "全部" },
  { value: "pending", label: "待付款" },
  { value: "paid", label: "已付款" },
  { value: "shipped", label: "已出貨" },
  { value: "completed", label: "已完成" },
  { value: "cancelled", label: "已取消" },
];

export default function AdminOrdersPage() {
  const token = useAuthStore((s) => s.token);
  const showToast = useToastStore((s) => s.show);

  const [orders, setOrders] = useState<Order[]>([]);
  const [loading, setLoading] = useState(true);
  const [status, setStatus] = useState("");
  const [page, setPage] = useState(1);
  const [totalPages, setTotalPages] = useState(1);
  const [total, setTotal] = useState(0);
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const [updatingId, setUpdatingId] = useState<string | null>(null);

  const fetchOrders = useCallback(async () => {
    if (!token) return;
    setLoading(true);
    try {
      const data = await getAdminOrders(token, {
        status: status || undefined,
        page,
        limit: 10,
      });
      setOrders(data.items);
      setTotalPages(data.pagination.totalPages);
      setTotal(data.pagination.total);
    } catch (err) {
      showToast(err instanceof Error ? err.message : "載入訂單失敗", "error");
    } finally {
      setLoading(false);
    }
  }, [token, status, page, showToast]);

  useEffect(() => {
    fetchOrders();
  }, [fetchOrders]);

  const handleUpdateStatus = async (order: Order, newStatus: string) => {
    if (!token || newStatus === order.status) return;
    setUpdatingId(order.id);
    try {
      await updateOrderStatus(token, order.id, newStatus);
      showToast(
        `訂單 ${order.merchantTradeNo} 已更新為「${STATUS_LABELS[newStatus]?.text ?? newStatus}」`,
        "success",
      );
      await fetchOrders();
    } catch (err) {
      showToast(err instanceof Error ? err.message : "更新失敗", "error");
    } finally {
      setUpdatingId(null);
    }
  };

  const handleUncollected = async (order: Order) => {
    if (!token || !window.confirm(`確認包裹已由超商退回？\n訂單 ${order.merchantTradeNo} 會取消並計入該會員的未取貨次數。商品驗貨後請自行調整庫存。`)) return;
    setUpdatingId(order.id);
    try {
      await markOrderUncollected(token, order.id);
      showToast("已標記為未取貨", "success");
      await fetchOrders();
    } catch (err) {
      showToast(err instanceof Error ? err.message : "更新失敗", "error");
    } finally {
      setUpdatingId(null);
    }
  };

  return (
    <div className="p-6 lg:p-8">
      <div>
        <h1 className="text-xl font-bold text-neutral-900">訂單管理</h1>
        <p className="mt-1 text-sm text-neutral-500">共 {total} 筆訂單</p>
      </div>

      {/* 狀態篩選 */}
      <div className="mt-6 flex flex-wrap gap-2">
        {STATUS_TABS.map((tab) => (
          <button
            key={tab.value}
            onClick={() => {
              setStatus(tab.value);
              setPage(1);
            }}
            className={`rounded-full px-4 py-1.5 text-sm font-medium transition-colors ${
              status === tab.value
                ? "bg-pumpkin-600 text-white"
                : "border border-neutral-200 bg-white text-neutral-600 hover:bg-neutral-100"
            }`}
          >
            {tab.label}
          </button>
        ))}
      </div>

      {/* 訂單表格 */}
      <div className="mt-6 overflow-x-auto rounded-2xl border border-neutral-200 bg-white shadow-sm">
        <table className="w-full min-w-[860px] text-sm">
          <thead>
            <tr className="border-b border-neutral-100 bg-neutral-50/60 text-left text-xs font-semibold uppercase tracking-wider text-neutral-400">
              <th className="px-4 py-3">訂單編號</th>
              <th className="px-4 py-3">日期</th>
              <th className="px-4 py-3">收件人</th>
              <th className="px-4 py-3 text-right">金額</th>
              <th className="px-4 py-3 text-center">付款</th>
              <th className="px-4 py-3 text-center">狀態</th>
              <th className="px-4 py-3 text-right">操作</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-neutral-50">
            {loading ? (
              <tr>
                <td colSpan={7} className="px-4 py-12 text-center text-neutral-400">
                  載入中…
                </td>
              </tr>
            ) : orders.length === 0 ? (
              <tr>
                <td colSpan={7} className="px-4 py-12 text-center text-neutral-400">
                  沒有符合條件的訂單
                </td>
              </tr>
            ) : (
              orders.map((order) => {
                const statusInfo = STATUS_LABELS[order.status] ?? {
                  text: order.status,
                  className: "bg-neutral-50 text-neutral-700 border-neutral-100",
                };
                const isExpanded = expandedId === order.id;
                const isUpdating = updatingId === order.id;

                return (
                  <React.Fragment key={order.id}>
                    <tr
                      className="cursor-pointer hover:bg-neutral-50/50"
                      onClick={() =>
                        setExpandedId(isExpanded ? null : order.id)
                      }
                    >
                      <td className="px-4 py-3 font-mono font-semibold text-neutral-900">
                        {order.merchantTradeNo}
                      </td>
                      <td className="px-4 py-3 text-neutral-600">
                        {new Date(order.createdAt).toLocaleDateString("zh-TW")}
                      </td>
                      <td className="px-4 py-3 text-neutral-600">
                        {order.recipientName}
                      </td>
                      <td className="px-4 py-3 text-right font-medium text-neutral-900">
                        {formatPrice(order.totalAmount)}
                      </td>
                      <td className="px-4 py-3 text-center">
                        <span
                          className={`inline-flex items-center rounded-full border px-2.5 py-0.5 text-xs font-semibold ${
                            order.isPaid
                              ? "bg-green-50 text-green-700 border-green-100"
                              : "bg-red-50 text-red-700 border-red-100"
                          }`}
                        >
                          {order.isPaid ? "已付款" : "未付款"}
                        </span>
                      </td>
                      <td className="px-4 py-3 text-center">
                        <span
                          className={`inline-flex items-center rounded-full border px-2.5 py-0.5 text-xs font-semibold ${statusInfo.className}`}
                        >
                          {statusInfo.text}
                        </span>
                        {order.cancelReason && CANCEL_REASONS[order.cancelReason] && (
                          <p className="mt-1 text-xs text-neutral-500">{CANCEL_REASONS[order.cancelReason]}</p>
                        )}
                        {order.reviewReason && (
                          <p className="mt-1 text-xs font-bold text-red-600">⚠️ 待處理</p>
                        )}
                      </td>
                      <td
                        className="px-4 py-3 text-right"
                        onClick={(e) => e.stopPropagation()}
                      >
                        <div className="inline-flex items-center gap-2">
                          {order.status === "paid" && (
                            <button
                              disabled={isUpdating}
                              onClick={() =>
                                handleUpdateStatus(order, "shipped")
                              }
                              className="rounded-lg bg-blue-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-blue-700 disabled:opacity-60 transition-colors"
                            >
                              {isUpdating ? "更新中…" : "標記出貨"}
                            </button>
                          )}
                          {order.status === "shipped" && order.paymentType === "CVS_COD" && (
                            <button
                              disabled={isUpdating}
                              onClick={() => handleUncollected(order)}
                              className="rounded-lg border border-red-200 px-3 py-1.5 text-xs font-semibold text-red-600 hover:bg-red-50 disabled:opacity-60 transition-colors"
                            >
                              未取貨
                            </button>
                          )}
                          <select
                            value={order.status}
                            disabled={isUpdating}
                            onChange={(e) =>
                              handleUpdateStatus(order, e.target.value)
                            }
                            className="rounded-lg border border-neutral-200 bg-white px-2 py-1.5 text-xs text-neutral-700 focus:border-pumpkin-400 focus:outline-none disabled:opacity-60"
                          >
                            {STATUS_TABS.filter((t) => t.value).map((t) => (
                              <option key={t.value} value={t.value}>
                                {t.label}
                              </option>
                            ))}
                          </select>
                        </div>
                      </td>
                    </tr>

                    {isExpanded && (
                      <tr className="bg-neutral-50/40">
                        <td colSpan={7} className="px-6 py-4">
                          <OrderPayments order={order} token={token} onChanged={fetchOrders} />
                          <div className="grid gap-6 sm:grid-cols-3">
                            <div>
                              <h4 className="text-xs font-bold uppercase tracking-wider text-neutral-400">
                                訂購商品
                              </h4>
                              <ul className="mt-2 space-y-1.5">
                                {order.items.map((item) => (
                                  <li
                                    key={item.id}
                                    className="flex justify-between gap-4 text-sm"
                                  >
                                    <span className="text-neutral-700 truncate">
                                      {item.productName}
                                      {item.selectedVariant &&
                                        ` (${Object.entries(item.selectedVariant)
                                          .map(([k, v]) => `${k}:${v}`)
                                          .join(", ")})`}{" "}
                                      × {item.quantity}
                                    </span>
                                    <span className="shrink-0 font-medium text-neutral-900">
                                      {formatPrice(
                                        item.unitPrice * item.quantity,
                                      )}
                                    </span>
                                  </li>
                                ))}
                              </ul>
                              <div className="mt-3 border-t border-neutral-200 pt-2 text-sm text-neutral-600 space-y-1">
                                <p>商品小計：{formatPrice(order.subtotal)}</p>
                                <p>運費：{formatPrice(order.shippingFee)}</p>
                                <p className="font-bold text-pumpkin-600">
                                  總額：{formatPrice(order.totalAmount)}
                                </p>
                              </div>
                            </div>
                            <div>
                              <h4 className="text-xs font-bold uppercase tracking-wider text-neutral-400">
                                收件資訊
                              </h4>
                              <div className="mt-2 space-y-1 text-sm text-neutral-700">
                                <p>姓名：{order.recipientName}</p>
                                <p>電話：{order.recipientPhone}</p>
                                <p>Email：{order.recipientEmail}</p>
                                {order.shippingType === "cvs" ? (
                                  <div className="mt-2 rounded-lg border border-pumpkin-200 bg-pumpkin-50/20 p-3 max-w-sm">
                                    <div className="flex items-center gap-2 mb-1.5">
                                      <span className="inline-flex items-center rounded-full bg-pumpkin-100 px-2.5 py-0.5 text-xs font-semibold text-pumpkin-800">
                                        超商取貨 ({order.cvsSubType === "UNIMARTC2C" ? "7-11" : order.cvsSubType === "FAMIC2C" ? "全家" : "萊爾富"})
                                      </span>
                                    </div>
                                    <p className="font-semibold text-neutral-800">門市名稱：{order.cvsStoreName}</p>
                                    <div className="flex items-center gap-2">
                                      <p className="font-semibold text-neutral-800">門市代號：{order.cvsStoreId}</p>
                                      <button
                                        type="button"
                                        onClick={() => {
                                          if (order.cvsStoreId) {
                                            navigator.clipboard.writeText(order.cvsStoreId);
                                            showToast("已複製門市代號！", "success");
                                          }
                                        }}
                                        className="text-xs font-bold text-pumpkin-600 hover:text-pumpkin-700 underline cursor-pointer"
                                      >
                                        複製
                                      </button>
                                    </div>
                                    <p className="text-xs text-neutral-500 mt-1">門市地址：{order.cvsStoreAddress}</p>
                                    {order.logisticsNo && (
                                      <div className="mt-2.5 pt-2 border-t border-pumpkin-200/30 space-y-1">
                                        <div className="flex items-center gap-2">
                                          <p className="font-semibold text-neutral-800">
                                            寄件編號：<span className="font-mono text-pumpkin-700 font-bold">{order.logisticsNo}</span>
                                          </p>
                                          <button
                                            type="button"
                                            onClick={() => {
                                              if (order.logisticsNo) {
                                                navigator.clipboard.writeText(order.logisticsNo);
                                                showToast("已複製寄件編號！", "success");
                                              }
                                            }}
                                            className="text-xs font-bold text-pumpkin-600 hover:text-pumpkin-700 underline cursor-pointer"
                                          >
                                            複製
                                          </button>
                                        </div>
                                        {order.logisticsStatus && (
                                          <p className="text-xs text-neutral-500 font-medium">
                                            物流狀態：{order.logisticsStatus}
                                          </p>
                                        )}
                                        {order.logisticsValidationNo && (
                                          <div className="flex items-center gap-2">
                                            <p className="text-xs font-semibold text-amber-700">
                                              7-11 驗證碼：<span className="font-mono font-bold">{order.logisticsValidationNo}</span>
                                            </p>
                                            <button
                                              type="button"
                                              onClick={() => {
                                                if (order.logisticsValidationNo) {
                                                  navigator.clipboard.writeText(order.logisticsValidationNo);
                                                  showToast("已複製驗證碼！", "success");
                                                }
                                              }}
                                              className="text-xs font-bold text-pumpkin-600 hover:text-pumpkin-700 underline cursor-pointer"
                                            >
                                              複製
                                            </button>
                                          </div>
                                        )}
                                      </div>
                                    )}
                                  </div>
                                ) : (
                                  <p>地址：{order.recipientAddress}</p>
                                )}
                                {order.paymentType && (
                                  <p className="text-neutral-400">
                                    付款方式：{order.paymentType}
                                  </p>
                                )}
                              </div>
                            </div>
                            <div>
                              <h4 className="text-xs font-bold uppercase tracking-wider text-neutral-400">
                                發票資訊
                              </h4>
                              <div className="mt-2 space-y-2.5 text-sm text-neutral-700">
                                <div>
                                  <p>
                                    發票類型：
                                    <span className="font-semibold text-neutral-900">
                                      {order.invoiceType === "individual"
                                        ? "個人雲端"
                                        : order.invoiceType === "carrier"
                                          ? "載具發票"
                                          : order.invoiceType === "company"
                                            ? "公司三聯"
                                            : "捐贈發票"}
                                    </span>
                                  </p>
                                </div>
                                {order.invoiceType === "carrier" && (
                                  <p className="text-xs text-neutral-500 bg-neutral-100/60 rounded px-2 py-1 inline-block">
                                    載具：{order.carrierType === "member" ? "會員載具" : order.carrierType === "mobile" ? `手機條碼 (${order.carrierNum})` : `自然人憑證 (${order.carrierNum})`}
                                  </p>
                                )}
                                {order.invoiceType === "company" && (
                                  <div className="text-xs text-neutral-600 space-y-0.5 bg-neutral-100/60 rounded p-2">
                                    <p>公司統編：<b>{order.companyTaxId}</b></p>
                                    <p>公司抬頭：{order.companyTitle}</p>
                                  </div>
                                )}
                                {order.invoiceType === "donate" && (
                                  <p className="text-xs text-neutral-500 bg-neutral-100/60 rounded px-2 py-1 inline-block">
                                    愛心碼：{order.donationCode}
                                  </p>
                                )}

                                <div className="border-t border-neutral-200/60 pt-2 space-y-1.5">
                                  <div className="flex items-center gap-1.5">
                                    <span className="text-xs text-neutral-400">發票狀態：</span>
                                    {order.invoiceStatus === "unissued" ? (
                                      <span className="inline-flex rounded-full bg-neutral-100 px-2 py-0.5 text-xs font-medium text-neutral-800">
                                        未開立
                                      </span>
                                    ) : order.invoiceStatus === "issued" ? (
                                      <span className="inline-flex rounded-full bg-green-100 px-2 py-0.5 text-xs font-medium text-green-800">
                                        已開立
                                      </span>
                                    ) : order.invoiceStatus === "voided" ? (
                                      <span className="inline-flex rounded-full bg-red-100 px-2 py-0.5 text-xs font-medium text-red-800">
                                        已作廢
                                      </span>
                                    ) : (
                                      <span className="inline-flex rounded-full bg-amber-100 px-2 py-0.5 text-xs font-medium text-amber-800">
                                        開立失敗
                                      </span>
                                    )}
                                  </div>
                                  {order.invoiceNo && (
                                    <div className="flex items-center gap-2">
                                      <p className="font-bold text-pumpkin-600">發票號碼：{order.invoiceNo}</p>
                                      <button
                                        type="button"
                                        onClick={() => {
                                          navigator.clipboard.writeText(order.invoiceNo!);
                                          showToast("已複製發票號碼！", "success");
                                        }}
                                        className="text-xs font-bold text-pumpkin-600 hover:text-pumpkin-700 underline cursor-pointer"
                                      >
                                        複製
                                      </button>
                                    </div>
                                  )}
                                  {order.invoiceStatus === "issued" && order.invoiceNo && (
                                    <button
                                      type="button"
                                      onClick={async () => {
                                        if (confirm(`確定要作廢發票 ${order.invoiceNo} 嗎？`)) {
                                          try {
                                            const res = await fetch(`${API_URL}/api/v1/admin/orders/${order.id}/void-invoice`, {
                                              method: "PATCH",
                                              headers: {
                                                Authorization: `Bearer ${token}`,
                                              },
                                            });
                                            if (!res.ok) {
                                              const body = await res.json().catch(() => null);
                                              throw new Error(body?.message || "作廢請求失敗");
                                            }
                                            showToast("電子發票已成功作廢！", "success");
                                            // 重新加載訂單
                                            window.location.reload();
                                          } catch (err) {
                                            showToast(err instanceof Error ? err.message : "作廢失敗", "error");
                                          }
                                        }
                                      }}
                                      className="mt-1 w-full rounded-md border border-red-200 bg-white hover:bg-red-50 text-red-600 px-2.5 py-1.5 text-xs font-semibold shadow-sm transition-all text-center cursor-pointer"
                                    >
                                      🚫 作廢此張發票
                                    </button>
                                  )}
                                </div>
                              </div>
                            </div>
                          </div>
                        </td>
                      </tr>
                    )}
                  </React.Fragment>
                );
              })
            )}
          </tbody>
        </table>
      </div>

      {/* 分頁 */}
      {totalPages > 1 && (
        <div className="mt-4 flex items-center justify-end gap-2 text-sm">
          <button
            disabled={page <= 1}
            onClick={() => setPage((p) => p - 1)}
            className="rounded-lg border border-neutral-200 bg-white px-3 py-1.5 disabled:opacity-40 hover:bg-neutral-100 transition-colors"
          >
            上一頁
          </button>
          <span className="text-neutral-500">
            {page} / {totalPages}
          </span>
          <button
            disabled={page >= totalPages}
            onClick={() => setPage((p) => p + 1)}
            className="rounded-lg border border-neutral-200 bg-white px-3 py-1.5 disabled:opacity-40 hover:bg-neutral-100 transition-colors"
          >
            下一頁
          </button>
        </div>
      )}
    </div>
  );
}
