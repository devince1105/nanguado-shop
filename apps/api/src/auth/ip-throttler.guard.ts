import { Inject, Injectable } from "@nestjs/common";
import { Reflector } from "@nestjs/core";
import { InjectThrottlerOptions, InjectThrottlerStorage, ThrottlerGuard, type ThrottlerModuleOptions, type ThrottlerStorage } from "@nestjs/throttler";
import type { Request } from "express";
import { APP_CONFIG, type AppConfig } from "../config/app-config";
import { ipBucket, resolveClientIp } from "./client-ip";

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
  protected async getTracker(req: Record<string, any>): Promise<string> {
    return ipBucket(resolveClientIp(req as Request, this.config.clientIpHeader));
  }
}
