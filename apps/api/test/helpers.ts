import { Test } from "@nestjs/testing";
import type { NestExpressApplication } from "@nestjs/platform-express";
import { closeDb, getDb, products, users, type User } from "@repo/db";
import { EcpayService } from "@repo/ecpay";
import * as bcrypt from "bcryptjs";
import { randomInt, randomUUID } from "crypto";
import request from "supertest";
import { AppModule } from "../src/app.module";
import { configureApp } from "../src/app.setup";
import { SessionService } from "../src/auth/session.service";
import { MailService } from "../src/mail/mail.service";

export type Mail = { to: string; subject: string; html: string };

export async function createApp() {
  const mails: Mail[] = [];
  const module = await Test.createTestingModule({ imports: [AppModule] })
    .overrideProvider(MailService)
    .useValue({ sendMail: async (m: Mail) => (mails.push(m), { sent: true }) })
    .compile();
  const app = module.createNestApplication<NestExpressApplication>({ logger: false });
  configureApp(app);
  await app.init();
  const server = app.getHttpServer();

  /** 預設每個請求使用不同 IP，避免 IP 限制干擾；需要時可指定 */
  const call = (method: "get" | "post" | "patch" | "delete", path: string, opts: { token?: string; ip?: string; body?: object } = {}) => {
    let r = request(server)[method](`/api/v1${path}`).set("x-test-ip", opts.ip ?? randomIp());
    if (opts.token) r = r.set("Authorization", `Bearer ${opts.token}`);
    return opts.body ? r.send(opts.body) : r;
  };
  const close = async () => {
    await app.close();
    await closeDb();
  };
  return { app, server, mails, call, close };
}
export type TestApp = Awaited<ReturnType<typeof createApp>>;

export const randomIp = () => `10.${randomInt(256)}.${randomInt(256)}.${randomInt(1, 255)}`;
export const PASSWORD = "correct-horse-battery-9";
const hash = bcrypt.hashSync(PASSWORD, 4);

export async function createUser(over: Partial<typeof users.$inferInsert> = {}): Promise<User> {
  const [user] = await getDb()
    .insert(users)
    .values({ email: `u-${randomUUID()}@example.com`, passwordHash: hash, name: "測試會員", isEmailVerified: true, ...over })
    .returning();
  return user;
}
export async function tokenFor(t: TestApp, user: User) {
  // 管理員預設已通過兩步驟驗證；驗證流程本身由 admin-security.test.ts 測試
  return t.app.get(SessionService).create(user, undefined, user.role === "admin" ? new Date() : undefined);
}
export const codeFrom = (mail?: Mail) => mail?.html.match(/>(\d{6})</)?.[1];

export async function createProduct(over: Partial<typeof products.$inferInsert> = {}) {
  const [p] = await getDb()
    .insert(products)
    .values({ name: "測試商品", slug: `p-${randomUUID()}`, price: 1000, stock: 10, ...over })
    .returning();
  return p;
}
export const recipient = {
  recipientName: "王小明",
  recipientPhone: "0912345678",
  recipientEmail: "buyer@example.com",
  recipientAddress: "台北市測試路 1 號",
};
export const store = { shippingType: "cvs", cvsStoreId: "131386", cvsStoreName: "測試門市", cvsStoreAddress: "台北市門市路 2 號", cvsSubType: "UNIMARTC2C" };

/** 以公開測試商店金鑰產生綠界格式的通知 */
const ecpayKeys = { payment: ["5294y06JbISpM5x9", "v77hoKGq4kWxNNIS", "sha256"], logistics: ["XBERn1YOvpM9nfZc", "h1ONHk4P4yqbl5LK", "md5"] } as const;
export function signEcpay(kind: keyof typeof ecpayKeys, params: Record<string, string>) {
  const [hashKey, hashIV, algo] = ecpayKeys[kind];
  return { ...params, CheckMacValue: new EcpayService({ hashKey, hashIV }).generateCheckMacValue(params, algo) };
}
export const paidCallback = (no: string, amount: number, over: Record<string, string> = {}) =>
  signEcpay("payment", {
    MerchantID: "2000132",
    MerchantTradeNo: no,
    RtnCode: "1",
    RtnMsg: "交易成功",
    TradeNo: `T${randomInt(1e9)}${randomInt(1e9)}`.slice(0, 20),
    TradeAmt: String(amount),
    PaymentDate: "2026/12/15 10:00:00",
    PaymentType: "Credit_CreditCard",
    SimulatePaid: "0",
    ...over,
  });
