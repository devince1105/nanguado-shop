import { Controller, Get, Inject, Req, UseGuards } from "@nestjs/common";
import { ApiBearerAuth, ApiTags } from "@nestjs/swagger";
import { getDb } from "@repo/db";
import { sql } from "drizzle-orm";
import type { Request } from "express";
import { AdminGuard } from "../auth/admin.guard";
import { resolveClientIp } from "../auth/client-ip";
import { APP_CONFIG, type AppConfig } from "../config/app-config";

/**
 * 正式庫（Neon main 分支）的 endpoint 識別碼。
 * 與 packages/db/src/seed.ts 的 PROD_DB_ENDPOINTS 保持一致。
 */
const PROD_DB_ENDPOINTS = ["ep-noisy-hall-aobrkw7a"];

@ApiTags("Admin - Environment")
@ApiBearerAuth()
@Controller("admin/environment")
@UseGuards(AdminGuard)
export class AdminEnvironmentController {
  constructor(@Inject(APP_CONFIG) private readonly config: AppConfig) {}

  /** 唯讀：回報後端目前連線的資料庫屬於正式或開發環境（不含任何帳密） */
  @Get()
  async getEnvironment(@Req() req: Request) {
    const url = process.env.DATABASE_URL ?? "";
    const isProd = PROD_DB_ENDPOINTS.some((ep) => url.includes(ep));

    // 取出 endpoint 主機片段供辨識（例：ep-young-queen-aofw6v4f），去掉帳密與 -pooler 後綴
    const host = url.match(/@([^./:]+)/)?.[1] ?? null;
    const endpoint = host ? host.replace(/-pooler$/, "") : null;

    // 完成或取消超過保存天數、仍保有收件資料的訂單數。只供評估，系統不會更動這些訂單
    const { orderPiiDays } = this.config.retention;
    const { rows } = await getDb().execute(sql`
      SELECT count(*)::int AS due FROM orders
      WHERE status IN ('completed', 'cancelled') AND coalesce(completed_at, updated_at AT TIME ZONE 'UTC') < now() - make_interval(days => ${orderPiiDays})`);

    return {
      orderPiiReview: { afterDays: orderPiiDays, orders: rows[0].due },
      environment: isProd ? "production" : "development",
      endpoint,
      appEnv: this.config.appEnv,
      /** 供 owner 核對頻率限制看到的是否為自己的真實 IP */
      clientIp: resolveClientIp(req, this.config.clientIpHeader),
      /** 上線前核對用；不含商店代號與金鑰 */
      payment: {
        provider: this.config.paymentProvider,
        newebpay: this.config.newebpay.enabled
          ? { enabled: true, mode: this.config.newebpay.mode, methods: this.config.newebpay.methods, refundApi: this.config.newebpay.refundApi }
          : { enabled: false, reason: this.config.newebpay.reason },
      },
      services: Object.fromEntries(
        Object.entries(this.config.ecpay).map(([kind, s]) => [
          kind,
          s.enabled ? { enabled: true, mode: s.mode } : { enabled: false, reason: s.reason },
        ]),
      ),
    };
  }
}
