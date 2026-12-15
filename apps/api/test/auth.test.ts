import { authCodes, getDb, sessions, users } from "@repo/db";
import { eq } from "drizzle-orm";
import { randomUUID } from "crypto";
import * as jwt from "jsonwebtoken";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { ipBucket } from "../src/auth/client-ip";
import { AuthService } from "../src/auth/auth.service";
import { codeFrom, createApp, createUser, PASSWORD, tokenFor, type TestApp } from "./helpers";

let t: TestApp;
beforeAll(async () => void (t = await createApp()));
afterAll(() => t.close());

const mailFor = (to: string) => t.mails.filter((m) => m.to === to);
const wrong = (code: string) => (code === "000000" ? "111111" : "000000");
const NEW = "another-good-phrase-42";

async function requestReset(email: string) {
  await t.call("post", "/auth/forgot-password", { body: { email } }).expect(201);
  await vi.waitFor(() => expect(mailFor(email).length).toBeGreaterThan(0));
  return codeFrom(mailFor(email).at(-1))!;
}
const reset = (email: string, code: string, newPassword = NEW) =>
  t.call("post", "/auth/reset-password", { body: { email, code, newPassword } });

describe("一次性驗證碼", () => {
  it("重設成功、只能使用一次、資料庫不存明文、撤銷所有 Session", async () => {
    const user = await createUser();
    const old = await tokenFor(t, user);
    const code = await requestReset(user.email);
    const row = await getDb().query.authCodes.findFirst({ where: eq(authCodes.email, user.email) });
    expect(JSON.stringify(row)).not.toContain(code);
    await reset(user.email, code).expect(201);
    await reset(user.email, code, "yet-another-phrase-7").expect(400);
    await t.call("get", "/auth/me", { token: old }).expect(401);
    await t.call("post", "/auth/login", { body: { email: user.email, password: NEW } }).expect(201);
    await t.call("post", "/auth/login", { body: { email: user.email, password: PASSWORD } }).expect(401);
  });
  it("錯誤 5 次後，正確的驗證碼也失效（換 IP 無法繞過）", async () => {
    const user = await createUser();
    const code = await requestReset(user.email);
    for (let i = 0; i < 5; i++) await reset(user.email, wrong(code)).expect(400);
    await reset(user.email, code).expect(400);
  });
  it("並行猜測不會超過上限", async () => {
    const user = await createUser();
    const code = await requestReset(user.email);
    await Promise.all(Array.from({ length: 20 }, () => reset(user.email, wrong(code))));
    const row = await getDb().query.authCodes.findFirst({ where: eq(authCodes.email, user.email) });
    expect(row!.attempts).toBe(5);
  });
  it("重寄後舊碼失效", async () => {
    const user = await createUser();
    const first = await requestReset(user.email);
    await t.call("post", "/auth/forgot-password", { body: { email: user.email } }).expect(201);
    await vi.waitFor(() => expect(mailFor(user.email)).toHaveLength(2));
    const second = codeFrom(mailFor(user.email)[1])!;
    if (first !== second) await reset(user.email, first).expect(400);
    await reset(user.email, second).expect(201);
  });
  it("過期與用途不符都無效", async () => {
    const user = await createUser();
    const code = await requestReset(user.email);
    await t.call("post", "/auth/register", { body: { email: user.email, password: NEW, name: "x", code } }).expect(400);
    await getDb().update(authCodes).set({ expiresAt: new Date(Date.now() - 1000) }).where(eq(authCodes.email, user.email));
    await reset(user.email, code).expect(400);
  });
  it("同一帳號每小時最多寄 5 次，不同 IP 也一樣", async () => {
    const email = `limit-${randomUUID()}@example.com`;
    for (let i = 0; i < 5; i++) await t.call("post", "/auth/forgot-password", { body: { email } }).expect(201);
    await t.call("post", "/auth/forgot-password", { body: { email } }).expect(429);
  });
});

describe("不洩漏帳號是否存在", () => {
  it.each(["/auth/forgot-password", "/auth/send-verification"])("%s 對存在與不存在的帳號回應相同", async (path) => {
    const user = await createUser();
    const a = await t.call("post", path, { body: { email: user.email } });
    const b = await t.call("post", path, { body: { email: `none-${randomUUID()}@example.com` } });
    expect([a.status, a.body]).toEqual([b.status, b.body]);
  });
  it("已註冊的信箱申請註冊時，不會收到驗證碼", async () => {
    const user = await createUser();
    await t.call("post", "/auth/send-verification", { body: { email: user.email } }).expect(201);
    await vi.waitFor(() => expect(mailFor(user.email)).toHaveLength(1));
    expect(codeFrom(mailFor(user.email)[0])).toBeUndefined();
  });
  it("登入失敗訊息一致", async () => {
    const user = await createUser();
    const a = await t.call("post", "/auth/login", { body: { email: user.email, password: "wrong-password-1" } });
    const b = await t.call("post", "/auth/login", { body: { email: `n-${randomUUID()}@example.com`, password: "wrong-password-1" } });
    expect([a.status, a.body]).toEqual([b.status, b.body]);
  });
});

describe("註冊與登入", () => {
  const signUp = async (password = PASSWORD, extra = {}) => {
    const email = `new-${randomUUID()}@example.com`;
    await t.call("post", "/auth/send-verification", { body: { email } }).expect(201);
    await vi.waitFor(() => expect(mailFor(email)).toHaveLength(1));
    return t.call("post", "/auth/register", { body: { email, password, name: "新會員", code: codeFrom(mailFor(email)[0]), ...extra } });
  };
  it("註冊後即登入，且無法自行指定角色", async () => {
    const res = await signUp();
    expect(res.status).toBe(201);
    expect(res.body.user.role).toBe("customer");
    expect((await signUp(PASSWORD, { role: "admin" })).status).toBe(400);
    await t.call("get", "/auth/me", { token: res.body.token }).expect(200);
  });
  it("拒絕弱密碼", async () => expect((await signUp("password123")).status).toBe(400));
  it("同一帳號與 IP 失敗 5 次後鎖定，其他 IP 的本人仍可登入", async () => {
    const user = await createUser();
    const ip = "203.0.113.9";
    const fail = () => t.call("post", "/auth/login", { ip, body: { email: user.email, password: "wrong-password-1" } });
    for (let i = 0; i < 5; i++) await fail().expect(401);
    await fail().expect(429);
    await t.call("post", "/auth/login", { body: { email: user.email, password: PASSWORD } }).expect(201);
  });
  it("Google 登入沿用既有帳號；停用帳號無法登入", async () => {
    process.env.GOOGLE_CLIENT_ID = "test-client";
    const user = await createUser();
    const spy = vi.spyOn(t.app.get(AuthService), "verifyGoogleToken");
    spy.mockResolvedValue({ email: user.email.toUpperCase(), email_verified: true, name: "G" } as never);
    const ok = await t.call("post", "/auth/google", { body: { credential: "x" } }).expect(201);
    expect(ok.body.user.id).toBe(user.id);
    await getDb().update(users).set({ disabledAt: new Date() }).where(eq(users.id, user.id));
    await t.call("post", "/auth/google", { body: { credential: "x" } }).expect(401);
    spy.mockResolvedValue({ email: "a@example.com", email_verified: false } as never);
    await t.call("post", "/auth/google", { body: { credential: "x" } }).expect(401);
    spy.mockRestore();
  });
});

describe("Session 撤銷", () => {
  it("登出後 token 立即失效", async () => {
    const token = await tokenFor(t, await createUser());
    await t.call("post", "/auth/logout", { token }).expect(201);
    await t.call("get", "/auth/me", { token }).expect(401);
  });
  it("改密碼保留目前裝置、登出其他裝置", async () => {
    const user = await createUser();
    const [current, other] = [await tokenFor(t, user), await tokenFor(t, user)];
    await t.call("post", "/auth/change-password", { token: current, body: { oldPassword: PASSWORD, newPassword: NEW } }).expect(201);
    await t.call("get", "/auth/me", { token: current }).expect(200);
    await t.call("get", "/auth/me", { token: other }).expect(401);
  });
  it("降權、停用、刪除後立即失效", async () => {
    const root = await tokenFor(t, await createUser({ role: "admin" }));
    const demoted = await createUser({ role: "admin" });
    const a = await tokenFor(t, demoted);
    await t.call("patch", `/admin/users/${demoted.id}/role`, { token: root, body: { role: "customer" } }).expect(200);
    await t.call("get", "/admin/stats", { token: a }).expect(401);

    const disabled = await createUser();
    const b = await tokenFor(t, disabled);
    await t.call("patch", `/admin/users/${disabled.id}/status`, { token: root, body: { disabled: true } }).expect(200);
    await t.call("get", "/auth/me", { token: b }).expect(401);
    await t.call("post", "/auth/login", { body: { email: disabled.email, password: PASSWORD } }).expect(401);

    const deleted = await createUser();
    const c = await tokenFor(t, deleted);
    await t.call("delete", `/admin/users/${deleted.id}`, { token: root }).expect(200);
    await t.call("get", "/auth/me", { token: c }).expect(401);
  });
  it("管理員閒置逾時", async () => {
    const admin = await createUser({ role: "admin" });
    const token = await tokenFor(t, admin);
    await t.call("get", "/admin/stats", { token }).expect(200);
    await getDb().update(sessions).set({ lastUsedAt: new Date(Date.now() - 61 * 60_000) }).where(eq(sessions.userId, admin.id));
    await t.call("get", "/admin/stats", { token }).expect(401);
  });
  it("拒絕舊格式、偽造與 alg=none 的 token；一般會員不可進後台", async () => {
    const user = await createUser({ role: "admin" });
    const payload = { userId: user.id, role: "admin", sid: randomUUID(), sub: user.id, iss: "nanguado-shop-api" };
    const bad = [
      jwt.sign({ userId: user.id, role: "admin" }, process.env.JWT_SECRET!),
      jwt.sign(payload, process.env.JWT_SECRET!),
      jwt.sign(payload, "x".repeat(40)),
      jwt.sign(payload, "", { algorithm: "none" }),
    ];
    for (const token of bad) await t.call("get", "/admin/stats", { token }).expect(401);
    await t.call("get", "/admin/stats", { token: await tokenFor(t, await createUser()) }).expect(403);
  });
});

describe("客戶端 IP", () => {
  it("偽造 X-Forwarded-For 無法繞過頻率限制", async () => {
    const codes: number[] = [];
    for (let i = 0; i < 7; i++) {
      const r = await request(t.server)
        .post("/api/v1/auth/login")
        .set("X-Forwarded-For", `1.2.3.${i}, 198.51.100.7`)
        .send({ email: `x-${randomUUID()}@example.com`, password: "whatever-pass" });
      codes.push(r.status);
    }
    expect(codes.slice(5)).toEqual([429, 429]);
  });
  it("IPv6 以 /64 計算", () => {
    expect(ipBucket("2001:db8:1:2:3:4:5:6")).toBe(ipBucket("2001:db8:1:2::9"));
    expect(ipBucket("2001:db8:1:2::1")).not.toBe(ipBucket("2001:db8:1:3::1"));
    expect(ipBucket("::ffff:1.2.3.4")).toBe("1.2.3.4");
  });
});
