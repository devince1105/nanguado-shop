import { ConsoleLogger } from "@nestjs/common";
import { AsyncLocalStorage } from "async_hooks";
import { randomUUID } from "crypto";
import type { NextFunction, Request, Response } from "express";
import { redact } from "./redact";

const requestId = new AsyncLocalStorage<string>();

export const currentRequestId = () => requestId.getStore();

/** 為每個請求產生編號並回傳給用戶端；不採用外部傳入的值，避免偽造 log */
export function requestIdMiddleware(_req: Request, res: Response, next: NextFunction) {
  const id = randomUUID();
  res.setHeader("X-Request-Id", id);
  requestId.run(id, next);
}

/** 全站唯一的 logger：輸出前統一遮罩，並附上請求編號 */
export class AppLogger extends ConsoleLogger {
  private clean(message: unknown, rest: unknown[]): [unknown, ...unknown[]] {
    const id = requestId.getStore();
    const safe = redact(message);
    return [id && typeof safe === "string" ? `[${id}] ${safe}` : safe, ...rest.map((r) => redact(r))];
  }
  override log(message: unknown, ...rest: unknown[]) {
    super.log(...this.clean(message, rest));
  }
  override error(message: unknown, ...rest: unknown[]) {
    super.error(...this.clean(message, rest));
  }
  override warn(message: unknown, ...rest: unknown[]) {
    super.warn(...this.clean(message, rest));
  }
  override debug(message: unknown, ...rest: unknown[]) {
    super.debug(...this.clean(message, rest));
  }
  override verbose(message: unknown, ...rest: unknown[]) {
    super.verbose(...this.clean(message, rest));
  }
  override fatal(message: unknown, ...rest: unknown[]) {
    super.fatal(...this.clean(message, rest));
  }
}
