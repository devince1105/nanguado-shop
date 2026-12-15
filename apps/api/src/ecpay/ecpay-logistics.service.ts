import { BadRequestException, Inject, Injectable, ServiceUnavailableException } from "@nestjs/common";
import { APP_CONFIG, type AppConfig } from "../config/app-config";
import { EcpayService } from "@repo/ecpay";
import type { Order, OrderItem } from "@repo/db";
import { customerFor } from "./sandbox-data";
import { formatTradeDate } from "./trade-date";

export const CVS_SUB_TYPES = ["UNIMARTC2C", "FAMIC2C", "HILIFEC2C"];
export type LogisticsOrder = { logisticsId: string; logisticsNo: string; logisticsValidationNo: string };

/** 綠界明確拒絕建單（確定沒有建立），可安全取消訂單；其他錯誤一律視為結果不明 */
export class LogisticsRejectedError extends BadRequestException {}


@Injectable()
export class EcpayLogisticsService {
  constructor(@Inject(APP_CONFIG) private readonly config: AppConfig) {}

  private get service() {
    const cfg = this.config.ecpay.logistics;
    if (!cfg.enabled) throw new ServiceUnavailableException("超商取貨目前暫停服務");
    return { ...cfg, ecpay: new EcpayService(cfg) };
  }
  get enabled() {
    return this.config.ecpay.logistics.enabled;
  }

  /** 前台開啟超商電子地圖所需的表單；端點與商店代號依環境決定，不寫死在前端 */
  buildStoreMapForm(subType: string, isCollection: boolean) {
    const { merchantId, baseUrl } = this.service;
    return {
      action: `${baseUrl}/Express/map`,
      params: {
        MerchantID: merchantId,
        LogisticsType: "CVS",
        LogisticsSubType: subType,
        IsCollection: isCollection ? "Y" : "N",
        ServerReplyURL: `${this.config.apiBaseUrl}/api/v1/ecpay/logistics-map-callback`,
        ExtraData: "",
      },
    };
  }

  async createLogisticsOrder(
    order: Order,
    items: OrderItem[],
    isCollection: "Y" | "N",
  ): Promise<LogisticsOrder> {
    const { merchantId, baseUrl, ecpay, mode } = this.service;
    const customer = customerFor(mode, order);
    const action = `${baseUrl}/Express/Create`;
    const apiBase = this.config.apiBaseUrl;
    // 寄件人資料屬個資，由環境變數提供，不寫在公開程式碼
    const senderName = process.env.LOGISTICS_SENDER_NAME?.trim();
    const senderPhone = process.env.LOGISTICS_SENDER_PHONE?.trim();
    if (!senderName || !senderPhone) {
      throw new ServiceUnavailableException("超商取貨目前暫停服務");
    }

    const params: Record<string, string> = {
      MerchantID: merchantId,
      MerchantTradeNo: order.merchantTradeNo,
      MerchantTradeDate: formatTradeDate(new Date()),
      LogisticsType: "CVS",
      LogisticsSubType: order.cvsSubType || "UNIMARTC2C",
      GoodsAmount: String(order.totalAmount),
      // 綠界必填：商品名稱。綠界禁用 ^'`!@#%&*+\"<>｜_[] 等符號，
      // 僅保留中英數與空白，多品項以空白分隔，截到 50 字內
      GoodsName:
        items
          .map((it) => it.productName)
          .join(" ")
          .replace(/[^一-龥A-Za-z0-9 ]/g, " ")
          .replace(/\s+/g, " ")
          .trim()
          .slice(0, 50) || "商品",
      CollectionAmount: isCollection === "Y" ? String(order.totalAmount) : "0",
      IsCollection: isCollection,
      SenderName: senderName,
      SenderCellPhone: senderPhone,
      ReceiverName: customer.recipientName.trim().slice(0, 10),
      ReceiverCellPhone: customer.recipientPhone.trim(),
      ReceiverEmail: customer.recipientEmail.trim(),
      ReceiverStoreID: order.cvsStoreId || "",
      ServerReplyURL: `${apiBase}/api/v1/ecpay/logistics-status`,
    };

    // 綠界物流建單 CheckMacValue 使用 MD5 簽章
    params.CheckMacValue = ecpay.generateCheckMacValue(params, "md5");

    const response = await fetch(action, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams(params).toString(),
      signal: AbortSignal.timeout(15_000),
    });

    if (!response.ok) {
      throw new Error(`綠界物流伺服器 HTTP 錯誤：${response.status}`);
    }

    const text = await response.text();

    const parts = text.split("|");
    const status = parts[0];
    if (status !== "1") {
      if (status !== "0") throw new Error("綠界物流回應格式不符");
      throw new LogisticsRejectedError(`超商物流建單失敗：${(parts[1] || "未知錯誤").slice(0, 100)}`);
    }

    // 成功回傳格式：1|AllPayLogisticsID=234567&CVSPaymentNo=F12345678901&CVSValidationNo=ABCDE...
    const queryStr = parts[1] || "";
    const resParams = new URLSearchParams(queryStr);
    const logisticsId = resParams.get("AllPayLogisticsID") || "";
    const logisticsNo = resParams.get("CVSPaymentNo") || "";
    // 7-ELEVEN C2C 出貨驗證碼（全家/萊爾富為空字串）
    const logisticsValidationNo = resParams.get("CVSValidationNo") || "";

    if (!logisticsId || !logisticsNo) {
      throw new Error(`綠界物流回傳資料解析失敗，缺少關鍵欄位`);
    }

    return { logisticsId, logisticsNo, logisticsValidationNo };
  }

  /**
   * 以訂單編號查詢是否已建單（QueryLogisticsTradeInfo V5，developers.ecpay.com.tw/?p=7418）。
   * 查無資料回傳 null；回應無法驗證時丟錯，避免誤判後重複建單。
   */
  async findByOrder(order: Pick<Order, "merchantTradeNo">): Promise<LogisticsOrder | null> {
    const { merchantId, baseUrl, ecpay } = this.service;
    const params: Record<string, string> = {
      MerchantID: merchantId,
      MerchantTradeNo: order.merchantTradeNo,
      TimeStamp: String(Math.floor(Date.now() / 1000)),
    };
    params.CheckMacValue = ecpay.generateCheckMacValue(params, "md5");
    const res = await fetch(`${baseUrl}/Helper/QueryLogisticsTradeInfo/V5`, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams(params).toString(),
      signal: AbortSignal.timeout(15_000),
    });
    if (!res.ok) throw new Error(`綠界物流查詢 HTTP ${res.status}`);
    const body = await res.text();
    if (body.startsWith("0|")) return null;
    const p = Object.fromEntries(new URLSearchParams(body.replace(/^1\|/, "")));
    if (!ecpay.verifyCheckMacValue(p, "md5")) throw new Error("綠界物流查詢回應驗簽失敗");
    if (!p.AllPayLogisticsID) return null;
    return { logisticsId: p.AllPayLogisticsID, logisticsNo: p.CVSPaymentNo ?? "", logisticsValidationNo: p.CVSValidationNo ?? "" };
  }

  /** 驗證綠界物流 Webhook 的 CheckMacValue（使用 MD5 簽章） */
  verifyCallback(payload: Record<string, any>): boolean {
    return this.enabled && this.service.ecpay.verifyCheckMacValue(payload, "md5");
  }
}
