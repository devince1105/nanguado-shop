import type {
  Banner,
  Category,
  Page,
  Product,
  ProductListResponse,
  SiteSettings,
} from "./types";

const DEFAULT_SETTINGS: SiteSettings = {
  shopName: "南瓜多 Shop",
  shopTagline: "原創設計商店，把喜歡的穿在身上。",
  shopEmoji: "🎃",
  shopDescription:
    "南瓜多 Shop — 原創 T 恤、帽子配件與文創小物，把喜歡的穿在身上。",
};

export const API_URL =
  process.env.NEXT_PUBLIC_API_URL ?? "http://localhost:4000";

export class ApiError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
  }
}

/** 確定查無資料；限流（429）或 API 故障不算，否則商品會被誤報為不存在 */
export function isNotFound(err: unknown) {
  return err instanceof ApiError && (err.status === 404 || err.status === 400);
}

let lastWarning = 0;
/** 金鑰失效時網站仍可瀏覽，但會改用較低的額度；每分鐘最多記錄一次，避免洗版 */
function warnKey(reason: string) {
  if (Date.now() - lastWarning < 60_000) return;
  lastWarning = Date.now();
  console.error(`SSR_API_KEY ${reason}：商品讀取改用一般額度，流量高時頁面會載入失敗`);
}

/** 僅伺服器端有值：非 NEXT_PUBLIC_ 變數不會打包進瀏覽器 */
function serverHeaders(): Record<string, string> {
  const key = typeof window === "undefined" ? process.env.SSR_API_KEY : undefined;
  // 未加密的連線不送金鑰（本機除外）
  const safe = /^(https:\/\/|http:\/\/(localhost|127\.0\.0\.1)(:|\/|$))/.test(API_URL);
  if (!key && typeof window === "undefined" && process.env.NODE_ENV === "production") warnKey("未設定");
  return key && safe ? { "x-ssr-key": key } : {};
}

async function apiFetch<T>(path: string, init?: RequestInit): Promise<T> {
  const ssrHeaders = serverHeaders();
  const res = await fetch(`${API_URL}/api/v1${path}`, {
    cache: "no-store",
    // 不跟隨轉址，避免金鑰被送到其他網域
    redirect: "manual",
    ...init,
    headers: { ...ssrHeaders, ...init?.headers },
  });
  if (ssrHeaders["x-ssr-key"] && res.headers.get("x-ssr-key") !== "accepted") warnKey("未被 API 接受（兩邊的值不同，或 API 未設定）");
  if (!res.ok) {
    const body = await res.json().catch(() => null);
    throw new ApiError(body?.message ?? `API 請求失敗（${res.status}）`, res.status);
  }
  return res.json();
}

export type ProductQuery = {
  category?: string;
  sort?: string;
  page?: number;
  limit?: number;
};

/** 失敗時拋出錯誤，由呼叫端決定隱藏區塊或顯示錯誤頁 */
export function getProducts(
  query: ProductQuery = {},
): Promise<ProductListResponse> {
  const params = new URLSearchParams();
  if (query.category) params.set("category", query.category);
  if (query.sort) params.set("sort", query.sort);
  if (query.page) params.set("page", String(query.page));
  if (query.limit) params.set("limit", String(query.limit));
  const qs = params.toString();
  return apiFetch<ProductListResponse>(`/products${qs ? `?${qs}` : ""}`);
}

export function getProduct(slug: string) {
  return apiFetch<Product>(`/products/${slug}`);
}

export function getCategories(): Promise<Category[]> {
  return apiFetch<Category[]>("/categories");
}

export function getPage(slug: string) {
  return apiFetch<Page>(`/pages/${slug}`);
}

/** 取得首頁輪播橫幅；失敗回空陣列 */
export async function getBanners(): Promise<Banner[]> {
  try {
    return await apiFetch<Banner[]>("/banners");
  } catch {
    return [];
  }
}

/** 取得網站設定；失敗時回預設值（避免整頁掛掉） */
export async function getSettings(): Promise<SiteSettings> {
  try {
    return await apiFetch<SiteSettings>("/settings");
  } catch {
    return DEFAULT_SETTINGS;
  }
}

/** 價格顯示：NT$1,280 */
export function formatPrice(price: number) {
  return `NT$${price.toLocaleString("zh-TW")}`;
}
