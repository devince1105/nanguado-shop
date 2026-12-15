import { API_URL } from "./api";
import { requestMfa } from "./mfa";
import { useAuthStore } from "./store/auth";
import type {
  AdminUser,
  AdminUserListResponse,
  Category,
  Order,
  OrderListResponse,
  Product,
  ProductListResponse,
  ProductVariant,
  AdminStatsResponse,
  AdminEnvironmentResponse,
  Media,
  MediaListResponse,
  MediaMeta,
  Page,
  SiteSettings,
  Banner,
  PaymentSettlement,
} from "./types";

/** 後台 API 皆需 Bearer token（role=admin） */
async function adminFetch<T>(
  path: string,
  token: string,
  init?: RequestInit,
): Promise<T> {
  const res = await fetch(`${API_URL}/api/v1/admin${path}`, {
    cache: "no-store",
    ...init,
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${token}`,
      ...init?.headers,
    },
  });
  if (!res.ok) {
    const body = await res.json().catch(() => null);
    // 伺服器在執行前就拒絕，因此驗證後重送不會重複執行
    if (res.status === 403 && body?.code === "MFA_RECENT_REQUIRED" && (await requestMfa())) {
      return adminFetch<T>(path, useAuthStore.getState().token ?? token, init);
    }
    throw new Error(body?.message ?? `API 請求失敗（${res.status}）`);
  }
  return res.json();
}

// ---------- 商品 ----------

export type AdminProductQuery = {
  search?: string;
  categoryId?: string;
  page?: number;
  limit?: number;
};

export type ProductFormDto = {
  name: string;
  slug: string;
  description?: string | null;
  price: number;
  compareAtPrice?: number | null;
  categoryId?: string | null;
  images?: string[];
  variants?: ProductVariant[];
  variantStock?: Record<string, number>;
  stock?: number;
  isActive?: boolean;
};

export function getAdminProducts(token: string, query: AdminProductQuery = {}) {
  const params = new URLSearchParams();
  if (query.search) params.set("search", query.search);
  if (query.categoryId) params.set("categoryId", query.categoryId);
  if (query.page) params.set("page", String(query.page));
  if (query.limit) params.set("limit", String(query.limit));
  const qs = params.toString();
  return adminFetch<ProductListResponse>(
    `/products${qs ? `?${qs}` : ""}`,
    token,
  );
}

export function createProduct(token: string, dto: ProductFormDto) {
  return adminFetch<Product>("/products", token, {
    method: "POST",
    body: JSON.stringify(dto),
  });
}

export function updateProduct(
  token: string,
  id: string,
  dto: Partial<ProductFormDto> & { expectedUpdatedAt?: string },
) {
  return adminFetch<Product>(`/products/${id}`, token, {
    method: "PATCH",
    body: JSON.stringify(dto),
  });
}

export function deleteProduct(token: string, id: string) {
  return adminFetch<{ success: boolean }>(`/products/${id}`, token, {
    method: "DELETE",
  });
}

export type CategoryFormDto = {
  name: string;
  slug: string;
  description?: string | null;
  imageUrl?: string | null;
  icon?: string | null;
  bgColor?: string | null;
  isActive?: boolean;
  sortOrder?: number;
};

export function getAdminCategories(token: string) {
  return adminFetch<Category[]>("/categories", token);
}

export function createCategory(token: string, dto: CategoryFormDto) {
  return adminFetch<Category>("/categories", token, {
    method: "POST",
    body: JSON.stringify(dto),
  });
}

export function updateCategory(
  token: string,
  id: string,
  dto: Partial<CategoryFormDto>,
) {
  return adminFetch<Category>(`/categories/${id}`, token, {
    method: "PATCH",
    body: JSON.stringify(dto),
  });
}

export function deleteCategory(token: string, id: string) {
  return adminFetch<{ success: boolean }>(`/categories/${id}`, token, {
    method: "DELETE",
  });
}

// ---------- 訂單 ----------

export type AdminOrderQuery = {
  status?: string;
  page?: number;
  limit?: number;
};

export function getAdminOrders(token: string, query: AdminOrderQuery = {}) {
  const params = new URLSearchParams();
  if (query.status) params.set("status", query.status);
  if (query.page) params.set("page", String(query.page));
  if (query.limit) params.set("limit", String(query.limit));
  const qs = params.toString();
  return adminFetch<OrderListResponse>(`/orders${qs ? `?${qs}` : ""}`, token);
}

export function updateOrderStatus(token: string, id: string, status: string) {
  return adminFetch<Order>(`/orders/${id}/status`, token, {
    method: "PATCH",
    body: JSON.stringify({ status }),
  });
}

export function markOrderUncollected(token: string, id: string) {
  return adminFetch<Order>(`/orders/${id}/uncollected`, token, { method: "POST" });
}

// ---------- 會員 ----------

export type AdminUserQuery = {
  search?: string;
  page?: number;
  limit?: number;
};

export function getAdminUsers(token: string, query: AdminUserQuery = {}) {
  const params = new URLSearchParams();
  if (query.search) params.set("search", query.search);
  if (query.page) params.set("page", String(query.page));
  if (query.limit) params.set("limit", String(query.limit));
  const qs = params.toString();
  return adminFetch<AdminUserListResponse>(`/users${qs ? `?${qs}` : ""}`, token);
}

export function getAdminUserOrders(token: string, userId: string) {
  return adminFetch<Order[]>(`/users/${userId}/orders`, token);
}

export function updateUserRole(token: string, userId: string, role: string) {
  return adminFetch<Pick<AdminUser, "id" | "email" | "name" | "role">>(
    `/users/${userId}/role`,
    token,
    {
      method: "PATCH",
      body: JSON.stringify({ role }),
    },
  );
}

export function deleteAdminUser(token: string, userId: string) {
  return adminFetch<{ success: boolean }>(`/users/${userId}`, token, {
    method: "DELETE",
  });
}

// ---------- 統計數據 ----------

export function getAdminStats(token: string) {
  return adminFetch<AdminStatsResponse>("/stats", token);
}

// ---------- 環境標示（唯讀）----------

export function getAdminEnvironment(token: string) {
  return adminFetch<AdminEnvironmentResponse>("/environment", token);
}

// ---------- 內容頁面 ----------

export function getAdminPages(token: string) {
  return adminFetch<Page[]>("/pages", token);
}

export function updatePage(
  token: string,
  slug: string,
  dto: { title?: string; content?: string },
) {
  return adminFetch<Page>(`/pages/${slug}`, token, {
    method: "PATCH",
    body: JSON.stringify(dto),
  });
}

// ---------- 商店設定（白牌）----------

export function getAdminSettings(token: string) {
  return adminFetch<SiteSettings>("/settings", token);
}

// ---------- 首頁輪播橫幅 ----------

export type BannerFormDto = {
  imageUrl?: string;
  title?: string;
  subtitle?: string | null;
  linkUrl?: string | null;
  linkLabel?: string | null;
  sortOrder?: number;
  isActive?: boolean;
};

export function getAdminBanners(token: string) {
  return adminFetch<Banner[]>("/banners", token);
}

export function createBanner(token: string, dto: BannerFormDto) {
  return adminFetch<Banner>("/banners", token, {
    method: "POST",
    body: JSON.stringify(dto),
  });
}

export function updateBanner(token: string, id: string, dto: BannerFormDto) {
  return adminFetch<Banner>(`/banners/${id}`, token, {
    method: "PATCH",
    body: JSON.stringify(dto),
  });
}

export function deleteBanner(token: string, id: string) {
  return adminFetch<{ success: boolean }>(`/banners/${id}`, token, {
    method: "DELETE",
  });
}

export function updateSettings(token: string, dto: Partial<SiteSettings>) {
  return adminFetch<SiteSettings>("/settings", token, {
    method: "PATCH",
    body: JSON.stringify(dto),
  });
}

// ---------- 媒體庫（Cloudflare R2）----------

/** 上傳圖片到 R2 + 建立媒體記錄，回傳 Media。用 multipart，不套用 JSON header */
export async function uploadMedia(
  token: string,
  file: File,
  folder?: string | null,
): Promise<Media> {
  const fd = new FormData();
  fd.append("file", file);
  if (folder) fd.append("folder", folder);
  const res = await fetch(`${API_URL}/api/v1/admin/media`, {
    method: "POST",
    headers: { Authorization: `Bearer ${token}` },
    body: fd,
  });
  if (!res.ok) {
    const body = await res.json().catch(() => null);
    throw new Error(body?.message ?? `圖片上傳失敗（${res.status}）`);
  }
  return res.json();
}

export type MediaQuery = {
  page?: number;
  limit?: number;
  search?: string;
  folder?: string;
  tag?: string;
};

export function getMediaList(token: string, query: MediaQuery = {}) {
  const params = new URLSearchParams();
  if (query.page) params.set("page", String(query.page));
  if (query.limit) params.set("limit", String(query.limit));
  if (query.search) params.set("search", query.search);
  if (query.folder) params.set("folder", query.folder);
  if (query.tag) params.set("tag", query.tag);
  const qs = params.toString();
  return adminFetch<MediaListResponse>(`/media${qs ? `?${qs}` : ""}`, token);
}

export function getMediaMeta(token: string) {
  return adminFetch<MediaMeta>("/media/meta", token);
}

export function updateMedia(
  token: string,
  id: string,
  dto: { alt?: string; caption?: string; folder?: string | null; tags?: string[] },
) {
  return adminFetch<Media>(`/media/${id}`, token, {
    method: "PATCH",
    body: JSON.stringify(dto),
  });
}

export function deleteMedia(token: string, id: string) {
  return adminFetch<{ success: boolean }>(`/media/${id}`, token, {
    method: "DELETE",
  });
}

// ---------- 帳號安全 ----------

export function changeAdminPassword(token: string, body: { oldPassword: string; newPassword: string }): Promise<unknown> {
  return fetch(`${API_URL}/api/v1/auth/change-password`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${token}`,
    },
    body: JSON.stringify(body),
  }).then(async (res) => {
    if (!res.ok) {
      const errBody = await res.json().catch(() => null);
      if (res.status === 403 && errBody?.code === "MFA_RECENT_REQUIRED" && (await requestMfa())) {
        return changeAdminPassword(useAuthStore.getState().token ?? token, body);
      }
      throw new Error(errBody?.message ?? "變更密碼失敗");
    }
    return res.json();
  });
}

// ---------- 操作紀錄與管理員安全 ----------

export type AuditLog = {
  id: number;
  createdAt: string;
  actorId: string | null;
  actorEmail: string | null;
  action: string;
  targetId: string | null;
  result: "started" | "success" | "failed";
  changes: Record<string, unknown> | null;
  ip: string | null;
};

export function getAuditLogs(token: string, page: number) {
  return adminFetch<{ items: AuditLog[]; pagination: { totalPages: number } }>(`/audit-logs?page=${page}`, token);
}

export function resetUserMfa(token: string, userId: string) {
  return adminFetch<{ success: boolean }>(`/users/${userId}/reset-mfa`, token, { method: "POST" });
}

export function resetUserCod(token: string, userId: string) {
  return adminFetch<{ id: string }>(`/users/${userId}/cod-reset`, token, { method: "POST" });
}

// ---------- 付款、退款與後續作業 ----------

export type OrderPaymentDetail = {
  events: { id: string; outcome: string; summary: { tradeNo?: string } | null }[];
  attempts: {
    id: string;
    provider: string;
    mode: string | null;
    merchantTradeNo: string;
    providerTradeNo: string | null;
    amount: number | null;
    refundedAmount: number;
    status: "created" | "failed" | "expired" | "paid" | "exception";
    settlement: PaymentSettlement | null;
  }[];
  refunds: {
    id: string;
    amount: number;
    status: "processing" | "submitted" | "succeeded" | "failed" | "unknown" | "manual_required";
    reason: string | null;
    note: string | null;
  }[];
  jobs: { id: string; type: string; status: string; attempts: number; lastError: string | null }[];
};

export const getOrderPayments = (token: string, orderId: string) =>
  adminFetch<OrderPaymentDetail>(`/orders/${orderId}/payments`, token);

const post = <T>(path: string, token: string, body: object = {}) =>
  adminFetch<T>(path, token, { method: "POST", body: JSON.stringify(body) });

export const reconcilePayment = (token: string, attemptId: string) =>
  post<{ outcome: string }>(`/payments/${attemptId}/reconcile`, token);
export const requestRefund = (
  token: string,
  orderId: string,
  body: { attemptId: string; amount: number; reason?: string; idempotencyKey: string },
) => post<OrderPaymentDetail["refunds"][number]>(`/orders/${orderId}/refunds`, token, body);
export const resolveRefund = (token: string, refundId: string, succeeded: boolean) =>
  post(`/refunds/${refundId}/resolve`, token, { succeeded });
export const syncRefund = (token: string, refundId: string) => post(`/refunds/${refundId}/sync`, token);
export const capturePayment = (token: string, attemptId: string) => post<{ state: string; note?: string }>(`/payments/${attemptId}/capture`, token);

export type PaymentRow = OrderPaymentDetail["attempts"][number] & {
  orderId: string;
  methodLabel: string;
  paidAt: string | null;
  createdAt: string;
  orderStatus: string;
  reviewReason: string | null;
  refundOpen: boolean;
  mismatch: boolean;
};
export type PaymentSummary = {
  month: string;
  attention: number;
  /** 藍新查詢額度；未啟用藍新時為 null */
  query: { lockedUntil: string | null; unknownUsed: number; unknownMax: number; unknownResetAt: string | null } | null;
  providers: { provider: string; mode: string | null; count: number; received: number; refunded: number; awaitingCapture: number; fundDue: number; fundUnknown: number }[];
};
export const getPayments = (token: string, view: string, page: number) =>
  adminFetch<{ items: PaymentRow[]; pagination: { totalPages: number } }>(`/payments?view=${view}&page=${page}`, token);
export const getPaymentSummary = (token: string, month: string) => adminFetch<PaymentSummary>(`/payments/summary?month=${month}`, token);
export const resolveReview = (token: string, orderId: string) => post(`/orders/${orderId}/review/resolve`, token);
export const retryJob = (token: string, jobId: string) => post(`/jobs/${jobId}/retry`, token);
