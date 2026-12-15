import { Inject, Injectable } from "@nestjs/common";
import { APP_CONFIG, type AppConfig } from "../config/app-config";
import { EcpayProvider } from "./ecpay.provider";
import { NewebpayProvider } from "./newebpay.provider";
import type { PaymentProvider } from "./payment.types";

@Injectable()
export class PaymentRouter {
  private readonly providers: Map<string, PaymentProvider>;

  constructor(
    @Inject(APP_CONFIG) private readonly config: AppConfig,
    ecpay: EcpayProvider,
    newebpay: NewebpayProvider,
  ) {
    this.providers = new Map<string, PaymentProvider>([ecpay, newebpay].map((p) => [p.code, p]));
  }

  /** 新交易使用的供應商；不可用時不會自動換另一家 */
  forNewPayment(): PaymentProvider {
    return this.providers.get(this.config.paymentProvider)!;
  }

  /** 既有交易一律使用當初的供應商 */
  byCode(code: string): PaymentProvider | undefined {
    return this.providers.get(code);
  }
}
