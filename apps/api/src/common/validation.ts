import { applyDecorators } from "@nestjs/common";
import { Matches, MaxLength, ValidateBy, ValidateIf } from "class-validator";

/** 可省略但不可為 null（IsOptional 會放行 null，寫入 NOT NULL 欄位時造成 500） */
export const MayOmit = () => ValidateIf((_, value) => value !== undefined);

/** 站內路徑或 https 網址；排除 javascript:、//evil.com、反斜線與控制字元 */
export function isSafeLink(value: unknown): boolean {
  if (typeof value !== "string" || [...value].some((c) => c === "\\" || c <= " ")) return false;
  if (value.startsWith("/")) return !value.startsWith("//");
  try {
    const url = new URL(value);
    return url.protocol === "https:" && !url.username && !url.password;
  } catch {
    return false;
  }
}
export const IsSafeLink = (each = false, max = 1000) =>
  applyDecorators(
    ValidateBy(
      { name: "isSafeLink", validator: { validate: isSafeLink, defaultMessage: () => "網址必須是 https 或站內路徑" } },
      { each },
    ),
    MaxLength(max, { each }),
  );

export const IsSlug = (max: number) =>
  applyDecorators(MaxLength(max), Matches(/^[^\s/?#&%\\<>"']+$/, { message: "slug 不可包含空白或特殊符號" }));

/** 物件：鍵為短字串、值通過檢查、數量有限 */
export const IsRecord = (check: (value: unknown) => boolean, maxKeys: number) =>
  ValidateBy({
    name: "isRecord",
    validator: {
      validate: (v) =>
        typeof v === "object" && v !== null && !Array.isArray(v) &&
        Object.keys(v).length <= maxKeys &&
        Object.entries(v).every(([k, x]) => k.length <= 200 && k !== "__proto__" && check(x)),
      defaultMessage: () => "格式不正確",
    },
  });
export const isShortText = (v: unknown) => typeof v === "string" && v.length <= 100;
export const isStock = (v: unknown) => Number.isInteger(v) && (v as number) >= 0 && (v as number) <= 1_000_000;

/** 分頁參數：不合法的值回到預設，避免 NaN 進入 SQL */
export function paging(page: unknown, limit: unknown, defaultLimit: number, maxLimit: number) {
  const int = (v: unknown, fallback: number, max: number) => {
    const n = Math.trunc(Number(v));
    return Number.isFinite(n) && n >= 1 ? Math.min(n, max) : fallback;
  };
  return { page: int(page, 1, 10_000), limit: int(limit, defaultLimit, maxLimit) };
}

/** ILIKE 關鍵字：限制長度並跳脫萬用字元 */
export function likePattern(search: unknown): string | null {
  const text = typeof search === "string" ? search.trim().slice(0, 100) : "";
  return text ? `%${text.replace(/[\\%_]/g, "\\$&")}%` : null;
}
