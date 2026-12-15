"use client";

import Image from "next/image";
import Link from "next/link";
import { useParams } from "next/navigation";
import { useCallback, useEffect, useState } from "react";
import { PaymentPanel } from "@/components/PaymentPanel";
import { API_URL, formatPrice } from "@/lib/api";
import { useAuthStore } from "@/lib/store/auth";
import type { Order } from "@/lib/types";

const STATUS_LABELS: Record<string, string> = {
  pending: "待付款",
  paid: "已付款",
  shipped: "已出貨",
  completed: "已完成",
  cancelled: "已取消",
};

export default function OrderSuccessPage() {
  const params = useParams();
  const id = params.id as string;
  const token = useAuthStore((s) => s.token);
  const initAuth = useAuthStore((s) => s.initAuth);

  const [authChecked, setAuthChecked] = useState(false);
  const [order, setOrder] = useState<Order | null>(null);
  const [loading, setLoading] = useState(true);

  // 先還原登入狀態（付款導回後 token 仍在 localStorage）
  useEffect(() => {
    initAuth().finally(() => setAuthChecked(true));
  }, [initAuth]);

  // 帶 token 查訂單；後端只回傳屬於本人的訂單。refresh 會請後端向金流商確認結果
  const load = useCallback(
    async (refresh = false) => {
      if (!token) return;
      try {
        const res = await fetch(`${API_URL}/api/v1/orders/${id}${refresh ? "/payment/refresh" : ""}`, {
          method: refresh ? "POST" : "GET",
          headers: { Authorization: `Bearer ${token}` },
          cache: "no-store",
        });
        if (res.ok) setOrder(await res.json());
      } catch {
        // 略過；下方以 order === null 呈現
      }
    },
    [id, token],
  );
  useEffect(() => {
    if (authChecked) void load().finally(() => setLoading(false));
  }, [authChecked, load]);

  // 付款通知通常在數秒內送達；等待期間自動更新，第 4 次起請後端主動查詢
  const state = order?.paymentInfo?.state;
  useEffect(() => {
    if (state !== "awaiting" && state !== "confirming" && state !== "issued") return;
    let count = 0;
    const timer = setInterval(() => {
      if (document.hidden) return;
      count += 1;
      if (count > 20) return clearInterval(timer);
      void load(state === "confirming" && count % 4 === 0);
    }, state === "issued" ? 30_000 : 3_000);
    return () => clearInterval(timer);
  }, [state, load]);

  if (loading) {
    return (
      <div className="mx-auto max-w-2xl px-4 py-20 text-center text-sm text-neutral-500">
        載入中…
      </div>
    );
  }

  if (!order) {
    return (
      <div className="mx-auto max-w-2xl px-4 py-20 text-center">
        <p className="text-neutral-600">
          找不到這筆訂單，或您沒有權限查看。
        </p>
        <div className="mt-6 flex justify-center gap-3">
          <Link
            href="/member/orders"
            className="rounded-full bg-pumpkin-600 px-6 py-2.5 text-sm font-bold text-white hover:bg-pumpkin-700"
          >
            查看我的訂單
          </Link>
          <Link
            href="/login?redirect=/member/orders"
            className="rounded-full border border-neutral-200 px-6 py-2.5 text-sm font-medium text-neutral-700 hover:bg-neutral-50"
          >
            登入
          </Link>
        </div>
      </div>
    );
  }

  return (
    <div className="mx-auto max-w-2xl px-4 py-12 sm:px-6">
      <PaymentPanel order={order} token={token!} onRefresh={() => load(true)} />

      {/* 訂單資訊 */}
      <div className="mt-8 rounded-2xl border border-neutral-100 p-6">
        <div className="grid gap-3 text-sm sm:grid-cols-2">
          <div>
            <p className="text-neutral-400">訂單編號</p>
            <p className="mt-0.5 font-mono font-medium text-neutral-900">
              {order.merchantTradeNo}
            </p>
          </div>
          <div>
            <p className="text-neutral-400">訂單狀態</p>
            <p className="mt-0.5 font-medium text-neutral-900">
              {STATUS_LABELS[order.status] ?? order.status}
              {order.paymentInfo?.label && (
                <span className="ml-2 text-xs text-neutral-400">（{order.paymentInfo.label}）</span>
              )}
            </p>
          </div>
          <div>
            <p className="text-neutral-400">收件人</p>
            <p className="mt-0.5 font-medium text-neutral-900">
              {order.recipientName}・{order.recipientPhone}
            </p>
          </div>
          <div>
            <p className="text-neutral-400">收件地址</p>
            <p className="mt-0.5 font-medium text-neutral-900">
              {order.recipientAddress}
            </p>
          </div>
        </div>

        <ul className="mt-6 space-y-3 border-t border-neutral-100 pt-5">
          {order.items.map((item) => (
            <li key={item.id} className="flex items-center gap-3">
              <div className="relative h-14 w-14 shrink-0 overflow-hidden rounded-lg bg-neutral-100">
                {item.productImage && (
                  <Image
                    src={item.productImage}
                    alt={item.productName}
                    fill
                    sizes="56px"
                    className="object-cover"
                  />
                )}
              </div>
              <div className="min-w-0 flex-1">
                <p className="truncate text-sm text-neutral-900">
                  {item.productName}
                </p>
                <p className="text-xs text-neutral-400">
                  {item.selectedVariant &&
                    `${Object.values(item.selectedVariant).join("・")}・`}
                  x{item.quantity}
                </p>
              </div>
              <span className="text-sm font-medium">
                {formatPrice(item.unitPrice * item.quantity)}
              </span>
            </li>
          ))}
        </ul>

        <div className="mt-5 space-y-1.5 border-t border-neutral-100 pt-4 text-sm">
          <div className="flex justify-between text-neutral-600">
            <span>商品總計</span>
            <span>{formatPrice(order.subtotal)}</span>
          </div>
          <div className="flex justify-between text-neutral-600">
            <span>運費</span>
            <span>
              {order.shippingFee === 0 ? "免運費" : formatPrice(order.shippingFee)}
            </span>
          </div>
          <div className="flex justify-between pt-2 text-base font-bold">
            <span>應付金額</span>
            <span className="text-pumpkin-700">
              {formatPrice(order.totalAmount)}
            </span>
          </div>
        </div>
      </div>

      <div className="mt-8 text-center">
        <Link
          href="/products"
          className="inline-block rounded-full bg-pumpkin-600 px-10 py-3 text-sm font-bold text-white transition-colors hover:bg-pumpkin-700"
        >
          繼續購物
        </Link>
      </div>
    </div>
  );
}
