import { Inject, Injectable, Logger } from "@nestjs/common";
import { APP_CONFIG, type AppConfig } from "../config/app-config";
import { EcpayService } from "@repo/ecpay";
import { customerFor } from "./sandbox-data";
import type { Order, OrderItem } from "@repo/db";

export interface EcpaysInvoiceResult {
  success: boolean;
  invoiceNo?: string;
  invoiceDate?: string;
  rtnCode: number;
  message: string;
  voided?: boolean;
}

@Injectable()
export class EcpayInvoiceService {
  private readonly logger = new Logger(EcpayInvoiceService.name);

  constructor(@Inject(APP_CONFIG) private readonly config: AppConfig) {}

  get enabled() {
    return this.config.ecpay.invoice.enabled;
  }

  /**
   * 呼叫綠界 API 開立電子發票 (新版 JSON + AES-128-CBC 協定)
   */
  async issueInvoice(order: Order, items: OrderItem[]): Promise<EcpaysInvoiceResult> {
    const cfg = this.config.ecpay.invoice;
    if (!cfg.enabled) return { success: false, rtnCode: 0, message: "電子發票未啟用" };
    const { merchantId } = cfg;
    const customer = customerFor(cfg.mode, order);

    // 格式化品項明細 (新版 JSON 規格：Items 為物件陣列)
    const invoiceItems: any[] = [];
    let subtotal = 0;

    for (const item of items) {
      invoiceItems.push({
        ItemName: item.productName,
        ItemCount: item.quantity,
        ItemWord: "件",
        ItemPrice: item.unitPrice,
        ItemAmount: item.unitPrice * item.quantity,
        ItemTaxType: "1", // 應稅
      });
      subtotal += item.unitPrice * item.quantity;
    }

    // 加上運費品項
    const shippingFee = order.totalAmount - subtotal;
    if (shippingFee > 0) {
      invoiceItems.push({
        ItemName: "運費",
        ItemCount: 1,
        ItemWord: "趟",
        ItemPrice: shippingFee,
        ItemAmount: shippingFee,
        ItemTaxType: "1", // 應稅
      });
    }

    // 準備加密的 Data 業務參數
    const dataPayload: Record<string, any> = {
      MerchantID: merchantId,
      RelateNumber: order.merchantTradeNo,
      CustomerName: customer.recipientName,
      CustomerAddr: customer.recipientAddress,
      CustomerPhone: customer.recipientPhone,
      CustomerEmail: customer.recipientEmail,
      ClearanceMark: "0",
      TaxType: "1",
      SalesAmount: order.totalAmount,
      InvType: "07",
      vat: "1",
      Items: invoiceItems,
    };

    // 依發票開立選項設定對應屬性
    if (order.invoiceType === "company") {
      dataPayload.CustomerIdentifier = order.companyTaxId || "";
      dataPayload.CustomerName = order.companyTitle || customer.recipientName;
      dataPayload.Print = "1"; // 統編發票必須列印
      dataPayload.Donation = "0";
    } else if (order.invoiceType === "donate") {
      dataPayload.Print = "0";
      dataPayload.Donation = "1";
      dataPayload.LoveCode = order.donationCode || "";
    } else if (order.invoiceType === "carrier") {
      dataPayload.Print = "0";
      dataPayload.Donation = "0";
      if (order.carrierType === "mobile") {
        dataPayload.CarrierType = "3"; // 手機條碼 (修正為 3)
        dataPayload.CarrierNum = customer.carrierNum || "";
      } else if (order.carrierType === "natural") {
        dataPayload.CarrierType = "2"; // 自然人憑證 (修正為 2)
        dataPayload.CarrierNum = customer.carrierNum || "";
      } else {
        // carrier 但未指定子類型 → 退回綠界載具（不印、寄 email）
        dataPayload.CarrierType = "1";
      }
    } else {
      // 個人雲端發票（預設）：綠界載具，不印紙本、寄 email 通知
      // 注意：Print=0 時，載具/捐贈必須擇一，不可留空 CarrierType，否則綠界退件
      dataPayload.Print = "0";
      dataPayload.Donation = "0";
      dataPayload.CarrierType = "1";
    }

    const result = await this.call("Issue", dataPayload);
    if (result.rtnCode !== 1 || !result.data?.InvoiceNo) return { success: false, rtnCode: result.rtnCode, message: result.message };
    return { success: true, invoiceNo: String(result.data.InvoiceNo), invoiceDate: String(result.data.InvoiceDate ?? ""), rtnCode: 1, message: result.message };
  }

  /**
   * 以訂單編號查詢是否已開立（GetIssue，developers.ecpay.com.tw/?p=7923）。
   * 查無資料回傳 null；通訊異常則丟錯，不可當作「沒開過」而重開。
   */
  async findByOrder(order: Pick<Order, "merchantTradeNo">): Promise<EcpaysInvoiceResult | null> {
    const cfg = this.config.ecpay.invoice;
    if (!cfg.enabled) return null;
    const result = await this.call("GetIssue", { MerchantID: cfg.merchantId, RelateNumber: order.merchantTradeNo });
    if (!result.data) throw new Error("發票查詢結果不明");
    const number = result.data.IIS_Number;
    if (result.rtnCode !== 1 || !number) return null;
    return { success: true, invoiceNo: String(number), invoiceDate: String(result.data.IIS_Create_Date ?? ""), rtnCode: 1, message: "", voided: String(result.data.IIS_Invalid_Status) === "1" };
  }

  /**
   * 呼叫綠界 API 作廢電子發票 (新版 JSON + AES-128-CBC 協定)
   */
  async voidInvoice(invoiceNo: string, invoiceDate: string, reason = "交易取消退貨"): Promise<EcpaysInvoiceResult> {
    const cfg = this.config.ecpay.invoice;
    if (!cfg.enabled) return { success: false, rtnCode: 0, message: "電子發票未啟用" };
    const { merchantId } = cfg;

    // Data 內層參數 (InvoiceDate 需格式化為 YYYY-MM-DD)
    const dataPayload = {
      MerchantID: merchantId,
      InvoiceNo: invoiceNo,
      InvoiceDate: invoiceDate.slice(0, 10),
      Reason: reason,
    };

    const result = await this.call("Invalid", dataPayload);
    return { success: result.rtnCode === 1, rtnCode: result.rtnCode, message: result.message };
  }

  /** JSON → URLEncode → AES-128-CBC → Base64；log 只記錄結果代碼，不含內容 */
  private async call(
    operation: "Issue" | "Invalid" | "GetIssue",
    payload: Record<string, unknown>,
  ): Promise<{ rtnCode: number; message: string; data?: Record<string, unknown> }> {
    const cfg = this.config.ecpay.invoice;
    if (!cfg.enabled) return { rtnCode: 0, message: "電子發票未啟用" };
    const ecpay = new EcpayService(cfg);
    try {
      const response = await fetch(`${cfg.baseUrl}/B2CInvoice/${operation}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          MerchantID: cfg.merchantId,
          RqHeader: { Timestamp: Math.floor(Date.now() / 1000) },
          Data: ecpay.encryptAES(encodeURIComponent(JSON.stringify(payload))),
        }),
        signal: AbortSignal.timeout(15_000),
      });
      if (!response.ok) {
        this.logger.error(`發票 ${operation} HTTP ${response.status}`);
        return { rtnCode: response.status, message: "綠界通訊異常" };
      }
      const envelope = (await response.json()) as { Data?: string; TransCode?: number; TransMsg?: string };
      if (!envelope.Data) return { rtnCode: envelope.TransCode ?? -1, message: envelope.TransMsg ?? "回傳格式不符" };
      const data = JSON.parse(decodeURIComponent(ecpay.decryptAES(envelope.Data).replace(/\+/g, "%20"))) as Record<string, unknown>;
      const rtnCode = Number(data.RtnCode ?? 0);
      this.logger.log(`發票 ${operation} 結果代碼 ${rtnCode}`);
      return { rtnCode, message: String(data.RtnMsg ?? "").slice(0, 200), data };
    } catch (err) {
      this.logger.error(`發票 ${operation} 例外：${(err as Error).name}`);
      return { rtnCode: -1, message: "綠界通訊異常" };
    }
  }
}
