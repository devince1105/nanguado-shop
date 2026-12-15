/** 綠界日期格式：yyyy/MM/dd HH:mm:ss（台北時間，無日光節約） */
export function formatTradeDate(date: Date): string {
  return new Date(date.getTime() + 8 * 3_600_000).toISOString().slice(0, 19).replace("T", " ").replace(/-/g, "/");
}
