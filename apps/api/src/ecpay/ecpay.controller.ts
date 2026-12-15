import { BadRequestException, Body, Controller, Get, Header, HttpCode, Inject, Post, Query, Res } from "@nestjs/common";
import { ApiTags } from "@nestjs/swagger";
import { SkipThrottle } from "@nestjs/throttler";
import { randomBytes } from "crypto";
import type { Response } from "express";
import { APP_CONFIG, type AppConfig } from "../config/app-config";
import { PaymentTransactionService } from "../payments/payment-transaction.service";
import { CVS_SUB_TYPES, EcpayLogisticsService } from "./ecpay-logistics.service";
import { LogisticsStatusService } from "./logistics-status.service";
import { storeSelectedPage } from "./store-selected-page";

@ApiTags("ECPay Webhooks")
@SkipThrottle()
@Controller("ecpay")
export class EcpayController {
  constructor(
    @Inject(APP_CONFIG) private readonly config: AppConfig,
    private readonly payments: PaymentTransactionService,
    private readonly logistics: EcpayLogisticsService,
    private readonly logisticsStatusService: LogisticsStatusService,
  ) {}

  /** 付款結果通知（ReturnURL）。綠界規定成功必須回覆 1|OK */
  @Post("callback")
  @HttpCode(200)
  @Header("Content-Type", "text/plain")
  callback(@Body() payload: Record<string, unknown>): Promise<string> {
    return this.payments.handleCallback("ecpay", payload);
  }

  @Post("logistics-status")
  @HttpCode(200)
  @Header("Content-Type", "text/plain")
  logisticsStatus(@Body() payload: Record<string, unknown>): Promise<string> {
    return this.logisticsStatusService.handle(payload);
  }

  /** 開啟超商電子地圖所需的表單 */
  @Get("store-map-form")
  storeMapForm(@Query("subType") subType: string, @Query("cod") cod?: string) {
    if (!CVS_SUB_TYPES.includes(subType)) throw new BadRequestException("不支援的超商");
    return this.logistics.buildStoreMapForm(subType, cod === "1");
  }

  /** 選完門市後由瀏覽器 POST 回來，以 postMessage 把門市資料交給結帳頁 */
  @Post("logistics-map-callback")
  @HttpCode(200)
  logisticsMapCallback(@Body() payload: Record<string, unknown>, @Res() res: Response) {
    const nonce = randomBytes(16).toString("base64");
    res
      .set("Content-Type", "text/html; charset=utf-8")
      .set(
        "Content-Security-Policy",
        `default-src 'none'; script-src 'nonce-${nonce}'; style-src 'nonce-${nonce}'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'`,
      )
      .send(storeSelectedPage(payload ?? {}, this.config.webBaseUrl, nonce));
  }
}
