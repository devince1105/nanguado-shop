import { Test } from "@nestjs/testing";
import type { NestExpressApplication } from "@nestjs/platform-express";
import { closeDb, getDb, users, type User } from "@repo/db";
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
  return t.app.get(SessionService).create(user);
}
export const codeFrom = (mail?: Mail) => mail?.html.match(/>(\d{6})</)?.[1];
