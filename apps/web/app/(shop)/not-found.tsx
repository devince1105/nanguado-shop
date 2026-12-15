import Link from "next/link";

export default function ShopNotFound() {
  return (
    <div className="mx-auto max-w-md px-4 py-24 text-center">
      <h1 className="text-xl font-bold text-neutral-900">找不到這個頁面</h1>
      <p className="mt-2 text-sm text-neutral-500">
        商品可能已下架，或網址有誤。
      </p>
      <Link
        href="/products"
        className="mt-6 inline-block rounded-full bg-pumpkin-500 px-6 py-2.5 text-sm font-bold text-white transition-colors hover:bg-pumpkin-600"
      >
        看看其他商品
      </Link>
    </div>
  );
}
