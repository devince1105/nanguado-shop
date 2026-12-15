/** 正式網址；測試站也指向正式站，避免搜尋引擎收錄重複內容 */
export const SITE_URL = (process.env.NEXT_PUBLIC_SITE_URL ?? "https://shop.nanguado.com").replace(/\/$/, "");

/** 排序不另成一頁；分頁各自為正式網址 */
export function listingCanonical(path: string, page?: string) {
  return Number(page) > 1 ? `${path}?page=${Number(page)}` : path;
}
