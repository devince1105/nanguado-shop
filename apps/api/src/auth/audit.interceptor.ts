import { type CallHandler, type ExecutionContext, Inject, Injectable, type NestInterceptor } from "@nestjs/common";
import { getDb, orders, paymentAttempts, products, refunds, users } from "@repo/db";
import { eq } from "drizzle-orm";
import { from, lastValueFrom, type Observable } from "rxjs";
import { APP_CONFIG, type AppConfig } from "../config/app-config";
import { AuditService } from "./audit.service";
import { resolveClientIp } from "./client-ip";

type Row = Record<string, unknown>;

/** 各類資料要記錄前後差異的欄位；只列業務欄位，不含客人個資 */
const SNAPSHOT: Partial<Record<string, (id: string) => Promise<Row | undefined>>> = {
  products: (id) =>
    getDb().query.products.findFirst({
      where: eq(products.id, id),
      columns: { name: true, price: true, compareAtPrice: true, stock: true, variantStock: true, isActive: true },
    }),
  orders: (id) =>
    getDb().query.orders.findFirst({ where: eq(orders.id, id), columns: { status: true, isPaid: true, invoiceStatus: true, reviewReason: true, cancelReason: true } }),
  refunds: (id) => getDb().query.refunds.findFirst({ where: eq(refunds.id, id), columns: { amount: true, status: true } }),
  payments: (id) => getDb().query.paymentAttempts.findFirst({ where: eq(paymentAttempts.id, id), columns: { amount: true, status: true, refundedAmount: true } }),
  users: (id) => getDb().query.users.findFirst({ where: eq(users.id, id), columns: { role: true, disabledAt: true, codResetAt: true } }),
};

function diff(before: Row | undefined, after: Row | undefined) {
  const changed: Record<string, [unknown, unknown]> = {};
  for (const key of new Set([...Object.keys(before ?? {}), ...Object.keys(after ?? {})])) {
    const [a, b] = [before?.[key] ?? null, after?.[key] ?? null];
    if (JSON.stringify(a) !== JSON.stringify(b)) changed[key] = [a, b];
  }
  return changed;
}

/**
 * 所有經過 AdminGuard 的變更操作自動留下紀錄，新增路由不需另外處理。
 * 先寫入「開始」再執行：紀錄寫不進去時，操作不會執行。
 */
@Injectable()
export class AuditInterceptor implements NestInterceptor {
  constructor(
    private readonly audit: AuditService,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
  ) {}

  intercept(context: ExecutionContext, next: CallHandler): Observable<unknown> {
    const req = context.switchToHttp().getRequest();
    if (!req.isAdminRequest || req.method === "GET") return next.handle();
    return from(this.run(req, next));
  }

  private async run(req: any, next: CallHandler) {
    const path = String(req.route.path).replace("/api/v1/admin", "");
    const snapshot = SNAPSHOT[path.split("/")[1]];
    const id: string | undefined = Object.values(req.params as Record<string, string>)[0];
    const read = async (target?: string) => (snapshot && target ? snapshot(target) : undefined);

    const before = await read(id);
    // 只記錄送出了哪些欄位，不記錄內容
    const fields = Object.keys(req.body ?? {}).slice(0, 30).map((k) => k.slice(0, 40));
    const logId = await this.audit.record({
      actorId: req.user.userId,
      action: `${req.method} ${path}`,
      targetId: id,
      result: "started",
      changes: { fields },
      ip: resolveClientIp(req, this.config.clientIpHeader),
    });
    try {
      const result = await lastValueFrom(next.handle(), { defaultValue: undefined });
      const targetId = id ?? (result as { id?: string } | undefined)?.id;
      const after = await read(targetId).catch(() => undefined);
      const amount = path.endsWith("/refunds") && Number.isInteger(req.body?.amount) ? { refundAmount: req.body.amount } : {};
      await this.audit.finish(logId, { result: "success", targetId, changes: { fields, ...diff(before, after), ...amount } });
      return result;
    } catch (err) {
      await this.audit.finish(logId, { result: "failed", targetId: id, changes: { fields } });
      throw err;
    }
  }
}
