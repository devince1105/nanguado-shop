import { adminAuditLog, adminMfa, getDb, sessions, type User } from "@repo/db";
import { desc, eq } from "drizzle-orm";
import { randomUUID } from "crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { MfaService } from "../src/auth/mfa.service";
import { SessionService } from "../src/auth/session.service";
import { currentStep, matchStep, totp } from "../src/auth/totp";
import { createApp, createProduct, createUser, PASSWORD, tokenFor, type TestApp } from "./helpers";

let t: TestApp;
beforeAll(async () => void (t = await createApp()));
afterAll(() => t.close());

const ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
const decode = (s: string) => {
  const bits = [...s].map((c) => ALPHABET.indexOf(c).toString(2).padStart(5, "0")).join("");
  return Buffer.from((bits.match(/.{8}/g) ?? []).map((b) => parseInt(b, 2)));
};
const login = async (u: User) => (await t.call("post", "/auth/login", { body: { email: u.email, password: PASSWORD } }).expect(201)).body.token as string;
const mfa = (path: string, token: string, code?: string) => t.call("post", `/auth/mfa/${path}`, { token, body: code === undefined ? {} : { code } });
const mailCode = (u: User) => t.mails.filter((m) => m.to === u.email).at(-1)?.html.match(/>(\d{6})</)?.[1] ?? "";
/** 讓下一組驗證碼可用：同一時間區段的驗證碼只能使用一次 */
const rewind = (u: User) => getDb().update(adminMfa).set({ lastStep: 0 }).where(eq(adminMfa.userId, u.id));
const age = (u: User) => getDb().update(sessions).set({ mfaAt: new Date(Date.now() - 16 * 60_000) }).where(eq(sessions.userId, u.id));
const lastLog = async (targetId: string) => (await getDb().select().from(adminAuditLog).where(eq(adminAuditLog.targetId, targetId)).orderBy(desc(adminAuditLog.id)).limit(1))[0];

async function enrolled() {
  const user = await createUser({ role: "admin" });
  const first = await login(user);
  await mfa("setup-code", first).expect(200);
  const { secret, uri } = (await mfa("setup", first, mailCode(user)).expect(200)).body;
  const key = decode(secret);
  const { token, recoveryCodes } = (await mfa("confirm", first, totp(key, currentStep())).expect(200)).body;
  return { user, first, key, uri, token: token as string, recoveryCodes: recoveryCodes as string[] };
}

it("TOTP 符合 RFC 6238 官方測試值", () => {
  const key = Buffer.from("12345678901234567890");
  for (const [time, code] of [[59, "287082"], [1111111109, "081804"], [1234567890, "005924"], [20000000000, "353130"]] as const) {
    expect(totp(key, currentStep(time * 1000))).toBe(code);
  }
  expect(matchStep(key, "287082", 89_000)).toBe(1);
  expect(matchStep(key, "287082", 120_000)).toBeNull();
});

describe("兩步驟驗證", () => {
  it("只有密碼不能使用後台；設定需要信箱驗證碼", async () => {
    const user = await createUser({ role: "admin" });
    const token = await login(user);
    const res = await t.call("get", "/admin/stats", { token }).expect(403);
    expect(res.body.code).toBe("MFA_REQUIRED");
    await mfa("setup", token, "000000").expect(400);
    await mfa("verify", token, "000000").expect(400);
  });
  it("一般會員不能使用", async () => {
    await mfa("setup-code", await login(await createUser())).expect(403);
  });
  it("完成設定後換發 Session，其他 Session 失效，金鑰加密保存", async () => {
    const e = await enrolled();
    expect(e.uri).toContain("otpauth://totp/");
    expect(e.recoveryCodes).toHaveLength(10);
    await t.call("get", "/admin/stats", { token: e.token }).expect(200);
    await t.call("get", "/auth/me", { token: e.first }).expect(401);
    const row = (await getDb().query.adminMfa.findFirst({ where: eq(adminMfa.userId, e.user.id) }))!;
    expect(Buffer.from(row.secret!, "base64").includes(e.key)).toBe(false);
    expect(JSON.stringify(row)).not.toContain(e.recoveryCodes[0].replaceAll("-", ""));
  });
  it("驗證碼只能用一次，即使同時送出；通過後舊 token 失效", async () => {
    const e = await enrolled();
    const token = await login(e.user);
    const code = totp(e.key, currentStep());
    await mfa("verify", token, code).expect(400); // 設定時已用過
    await rewind(e.user);
    const results = await Promise.all([mfa("verify", token, code), mfa("verify", token, code)]);
    expect(results.map((r) => r.status).sort()).toEqual([200, 400]);
    await t.call("get", "/admin/stats", { token: results.find((r) => r.status === 200)!.body.token }).expect(200);
    await t.call("get", "/auth/me", { token }).expect(401);
  });
  it("連續猜錯會被鎖定，並行也一樣", async () => {
    const e = await enrolled();
    const token = await login(e.user);
    const res = await Promise.all(Array.from({ length: 12 }, () => mfa("verify", token, "AAAA")));
    expect(res.filter((r) => r.status === 400)).toHaveLength(5);
    await rewind(e.user);
    await mfa("verify", token, totp(e.key, currentStep())).expect(429);
  });
  it("復原碼可用一次；JWT_SECRET 更換導致金鑰無法解密時仍可登入並重新設定", async () => {
    const e = await enrolled();
    await getDb().update(adminMfa).set({ secret: Buffer.alloc(48).toString("base64") }).where(eq(adminMfa.userId, e.user.id));
    const token = await login(e.user);
    await mfa("verify", token, totp(e.key, currentStep())).expect(400);
    const ok = await mfa("verify", token, e.recoveryCodes[0].toLowerCase()).expect(200);
    await mfa("verify", await login(e.user), e.recoveryCodes[0]).expect(400);
    await mfa("setup-code", ok.body.token).expect(200);
    expect((await t.call("get", "/auth/mfa", { token: ok.body.token })).body).toEqual({ enabled: true, verified: true, recoveryCodesLeft: 9 });
  });
  it("已啟用時，只有密碼不能更換驗證器或變更密碼", async () => {
    const e = await enrolled();
    const token = await login(e.user);
    await mfa("setup-code", token).expect(403);
    const res = await t.call("post", "/auth/change-password", { token, body: { oldPassword: PASSWORD, newPassword: "another-long-passphrase-42" } }).expect(403);
    expect(res.body.code).toBe("MFA_RECENT_REQUIRED");
  });
  it("其他管理員可協助重設，不可重設自己", async () => {
    const [a, b] = [await enrolled(), await enrolled()];
    await t.call("post", `/admin/users/${a.user.id}/reset-mfa`, { token: a.token }).expect(400);
    await t.call("post", `/admin/users/${a.user.id}/reset-mfa`, { token: b.token }).expect(201);
    await t.call("get", "/auth/me", { token: a.token }).expect(401);
    expect(await t.app.get(MfaService).enabled(a.user.id)).toBe(false);
  });
});

it("敏感操作需要 15 分鐘內驗證過，重新驗證後沿用同一 Session", async () => {
  const e = await enrolled();
  const id = randomUUID();
  await age(e.user);
  for (const [method, path, body] of [
    ["patch", `/admin/users/${id}/role`, { role: "admin" }],
    ["patch", `/admin/users/${id}/status`, { disabled: true }],
    ["delete", `/admin/users/${id}`, {}],
    ["post", `/admin/users/${id}/reset-mfa`, {}],
    ["post", `/admin/orders/${id}/refunds`, {}],
    ["post", `/admin/refunds/${id}/resolve`, {}],
    ["patch", `/admin/orders/${id}/void-invoice`, {}],
  ] as const) {
    const res = await t.call(method, path, { token: e.token, body });
    expect([res.status, res.body.code], path).toEqual([403, "MFA_RECENT_REQUIRED"]);
  }
  await t.call("get", "/admin/stats", { token: e.token }).expect(200);
  await rewind(e.user);
  expect((await mfa("verify", e.token, totp(e.key, currentStep())).expect(200)).body.token).toBeNull();
  await t.call("delete", `/admin/users/${id}`, { token: e.token }).expect(404);
});

describe("操作紀錄", () => {
  it("記錄價格與庫存的前後差異，以及操作者與結果", async () => {
    const admin = await createUser({ role: "admin" });
    const token = await tokenFor(t, admin);
    const p = await createProduct({ price: 100, stock: 5 });
    await t.call("patch", `/admin/products/${p.id}`, { token, ip: "10.9.8.7", body: { price: 80 } }).expect(200);
    expect(await lastLog(p.id)).toMatchObject({ actorId: admin.id, action: "PATCH /products/:id", result: "success", ip: "10.9.8.7", changes: { fields: ["price"], price: [100, 80] } });
    await t.call("patch", `/admin/products/${p.id}`, { token, body: { price: -1 } }).expect(400);
    expect((await lastLog(p.id)).result).toBe("failed");
    const created = await t.call("post", "/admin/products", { token, body: { name: "新", slug: `n-${randomUUID()}`, price: 10, stock: 1 } }).expect(201);
    expect(await lastLog(created.body.id)).toMatchObject({ action: "POST /products", changes: { price: [null, 10] } });
  });
  it("記錄角色變更，刪除帳號後紀錄仍在，且不含個資", async () => {
    const token = await tokenFor(t, await createUser({ role: "admin" }));
    const target = await createUser({ phone: "0987654321" });
    await t.call("patch", `/admin/users/${target.id}/role`, { token, body: { role: "admin" } }).expect(200);
    expect((await lastLog(target.id)).changes).toMatchObject({ role: ["customer", "admin"] });
    await t.call("delete", `/admin/users/${target.id}`, { token }).expect(200);
    const log = await lastLog(target.id);
    expect(log).toMatchObject({ action: "DELETE /users/:id", result: "success" });
    expect(JSON.stringify(log)).not.toMatch(/0987654321|example\.com/);
  });
  it("紀錄寫入失敗時不執行操作", async () => {
    const token = await tokenFor(t, await createUser({ role: "admin" }));
    const p = await createProduct({ price: 100 });
    const db = getDb();
    await db.execute("ALTER TABLE admin_audit_log RENAME TO admin_audit_log_off");
    try {
      await t.call("patch", `/admin/products/${p.id}`, { token, body: { price: 1 } }).expect(500);
    } finally {
      await db.execute("ALTER TABLE admin_audit_log_off RENAME TO admin_audit_log");
    }
    expect((await db.query.products.findFirst({ where: (x, { eq }) => eq(x.id, p.id) }))?.price).toBe(100);
  });
  it("記錄管理員登入成功與失敗，可由後台查詢；不記錄一般會員", async () => {
    const [admin, member] = [await createUser({ role: "admin" }), await createUser()];
    for (const u of [admin, member]) await t.call("post", "/auth/login", { body: { email: u.email, password: "wrong-password-123" } }).expect(401);
    await login(admin);
    const find = async () => {
      const { items } = (await t.call("get", "/admin/audit-logs?limit=100", { token: await t.app.get(SessionService).create(admin, undefined, new Date()) }).expect(200)).body;
      return items as { actorId: string; action: string; result: string }[];
    };
    await expect.poll(async () => (await find()).filter((i) => i.actorId === admin.id).map((i) => `${i.action} ${i.result}`).sort()).toEqual(["auth.login failed", "auth.login success"]);
    expect((await find()).some((i) => i.actorId === member.id)).toBe(false);
  });
});
