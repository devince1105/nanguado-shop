import { createHmac, timingSafeEqual } from "crypto";

const ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
const PERIOD = 30;

export function base32(buf: Buffer): string {
  let bits = "";
  for (const byte of buf) bits += byte.toString(2).padStart(8, "0");
  return (bits.match(/.{1,5}/g) ?? []).map((b) => ALPHABET[parseInt(b.padEnd(5, "0"), 2)]).join("");
}

/** RFC 4226 / 6238：SHA-1、6 位數、30 秒，與常見驗證器 App 相容 */
export function totp(secret: Buffer, step: number): string {
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(step));
  const mac = createHmac("sha1", secret).update(counter).digest();
  const offset = mac[19] & 15;
  return ((mac.readUInt32BE(offset) & 0x7fffffff) % 1_000_000).toString().padStart(6, "0");
}

export const currentStep = (now = Date.now()) => Math.floor(now / 1000 / PERIOD);

/** 回傳符合的時間區段（容許前後各 30 秒誤差），不符則 null */
export function matchStep(secret: Buffer, code: string, now = Date.now()): number | null {
  const step = currentStep(now);
  for (const s of [step, step - 1, step + 1]) {
    if (timingSafeEqual(Buffer.from(totp(secret, s)), Buffer.from(code))) return s;
  }
  return null;
}
