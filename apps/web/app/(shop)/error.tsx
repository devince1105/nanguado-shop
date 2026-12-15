"use client";

/** 商店頁面載入失敗（例如 API 暫時無法連線）；與「查無商品」分開顯示 */
export default function ShopError() {
  return (
    <div className="mx-auto max-w-md px-4 py-24 text-center">
      <h1 className="text-xl font-bold text-neutral-900">頁面暫時無法載入</h1>
      <p className="mt-2 text-sm text-neutral-500">
        目前連線較忙碌，請稍後再試一次。
      </p>
      <button
        type="button"
        onClick={() => window.location.reload()}
        className="mt-6 rounded-full bg-pumpkin-500 px-6 py-2.5 text-sm font-bold text-white transition-colors hover:bg-pumpkin-600"
      >
        重新載入
      </button>
    </div>
  );
}
