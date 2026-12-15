import { Inject, Injectable } from "@nestjs/common";
import { Reflector } from "@nestjs/core";
import { InjectThrottlerOptions, InjectThrottlerStorage, ThrottlerGuard, type ThrottlerModuleOptions, type ThrottlerRequest, type ThrottlerStorage } from "@nestjs/throttler";
import { createHash, timingSafeEqual } from "crypto";
import type { Request } from "express";
import { APP_CONFIG, type AppConfig } from "../config/app-config";
import { ipBucket, resolveClientIp } from "./client-ip";

/** 前台伺服器代所有訪客讀取資料，來源 IP 很少，需要較高額度 */
const SSR_LIMIT_FACTOR = 20;
const digest = (value: string) => createHash("sha256").update(value).digest();

@Injectable()
export class IpThrottlerGuard extends ThrottlerGuard {
  constructor(
    @InjectThrottlerOptions() options: ThrottlerModuleOptions,
    @InjectThrottlerStorage() storage: ThrottlerStorage,
    @Inject(Reflector) reflector: Reflector,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
  ) {
    super(options, storage, reflector);
  }
  /** 只適用於不帶登入資訊的 GET；登入、驗證碼等端點一律照原限制 */
  private isStorefront(req: Request): boolean {
    const sent = req.headers["x-ssr-key"];
    const expected = this.config.ssrApiKey;
    if (!expected || typeof sent !== "string" || req.method !== "GET" || req.headers.authorization) return false;
    return timingSafeEqual(digest(sent), digest(expected));
  }
  protected async handleRequest(props: ThrottlerRequest): Promise<boolean> {
    const storefront = this.isStorefront(props.context.switchToHttp().getRequest<Request>());
    return super.handleRequest(storefront ? { ...props, limit: props.limit * SSR_LIMIT_FACTOR } : props);
  }
  protected async getTracker(req: Record<string, any>): Promise<string> {
    if (this.isStorefront(req as Request)) return "storefront";
    return ipBucket(resolveClientIp(req as Request, this.config.clientIpHeader));
  }
}
