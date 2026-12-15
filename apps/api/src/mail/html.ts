const MAP: Record<string, string> = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" };
/** 信件模板中的所有動態內容都必須經過跳脫 */
export const escapeHtml = (value: unknown) => String(value ?? "").replace(/[&<>"']/g, (c) => MAP[c]);
