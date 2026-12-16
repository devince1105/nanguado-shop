import { type ExecutionContext, Inject, Injectable, SetMetadata } from "@nestjs/common";
import { Reflector } from "@nestjs/core";
import { InjectThrottlerOptions, InjectThrottlerStorage, ThrottlerGuard, type ThrottlerModuleOptions, type ThrottlerRequest, type ThrottlerStorage } from "@nestjs/throttler";
import { createHash, timingSafeEqual } from "crypto";
import type { Request, Response } from "express";
import { APP_CONFIG, type AppConfig } from "../config/app-config";
import { ipBucket, resolveClientIp } from "./client-ip";

const STOREFRONT_READ = "storefrontRead";
/** 標記前台伺服器產生頁面所需的公開資料端點；只有這些端點可使用較高額度 */
export const StorefrontRead = () => SetMetadata(STOREFRONT_READ, true);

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
  /** 只適用於標記過的公開端點；登入、訂單、金流與後台一律照原限制 */
  private isStorefront(context: ExecutionContext): boolean {
    if (!this.reflector.get<boolean>(STOREFRONT_READ, context.getHandler())) return false;
    const req = context.switchToHttp().getRequest<Request>();
    const sent = req.headers["x-ssr-key"];
    if (typeof sent !== "string" || req.method !== "GET" || req.headers.authorization) return false;
    const hash = digest(sent);
    return this.config.ssrApiKeys.map((key) => timingSafeEqual(hash, digest(key))).includes(true);
  }
  protected async handleRequest(props: ThrottlerRequest): Promise<boolean> {
    if (!this.isStorefront(props.context)) return super.handleRequest(props);
    // 讓前台能發現金鑰失效；只有送出正確金鑰者看得到
    props.context.switchToHttp().getResponse<Response>().setHeader("x-ssr-key", "accepted");
    return super.handleRequest({ ...props, limit: props.limit * SSR_LIMIT_FACTOR, getTracker: async () => "storefront" });
  }
  protected async getTracker(req: Record<string, any>): Promise<string> {
    return ipBucket(resolveClientIp(req as Request, this.config.clientIpHeader));
  }
}
