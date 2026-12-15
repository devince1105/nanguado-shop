/** 曾公開或極常見的密碼（比對時不分大小寫並忽略符號） */
const COMMON = [
  "password", "passw0rd", "12345678", "123456789", "1234567890", "qwerty", "qwertyuiop",
  "admin@12345", "admin12345", "administrator", "iloveyou", "letmein", "welcome", "abc12345",
  "nanguado", "pumpkin", "11111111", "00000000", "password123", "password1234",
];

function normalized(password: string) {
  return password.toLowerCase().replace(/[^a-z0-9@]/g, "");
}

/** 一般會員：至少 10 字元、上限 72 bytes（bcrypt 截斷點）、非常見密碼、不含自己的 email 帳號 */
export function passwordProblem(password: string, email?: string, min = 10): string | null {
  if (password.length < min) return `長度至少 ${min} 個字元`;
  if (Buffer.byteLength(password, "utf8") > 72) return "長度不可超過 72 bytes";
  if (new Set(password).size < 5) return "字元重複性過高";
  const n = normalized(password);
  if (COMMON.includes(n)) return "過於常見或曾外洩";
  const local = email?.split("@")[0]?.toLowerCase();
  if (local && local.length >= 4 && password.toLowerCase().includes(local)) return "不可包含電子郵件帳號";
  return null;
}

/** 管理員：至少 14 字元 */
export function adminPasswordProblem(password: string, email?: string): string | null {
  return passwordProblem(password, email, 14);
}
