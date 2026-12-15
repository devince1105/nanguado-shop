import { Module } from "@nestjs/common";
import { EcpayController } from "../ecpay/ecpay.controller";
import { EcpayInvoiceService } from "../ecpay/ecpay-invoice.service";
import { EcpayLogisticsService } from "../ecpay/ecpay-logistics.service";
import { LogisticsStatusService } from "../ecpay/logistics-status.service";
import { InventoryService } from "../inventory/inventory.service";
import { EcpayProvider } from "./ecpay.provider";
import { NewebpayProvider } from "./newebpay.provider";
import { OrderJobsService } from "./order-jobs.service";
import { PaymentRouter } from "./payment-router";
import { PaymentTransactionService } from "./payment-transaction.service";
import { PaymentAlertService } from "./payment-alert.service";
import { PaymentReportService } from "./payment-report.service";
import { AdminPaymentsController, PaymentsController } from "./payments.controller";
import { RefundService } from "./refund.service";

@Module({
  controllers: [EcpayController, PaymentsController, AdminPaymentsController],
  providers: [
    EcpayProvider,
    NewebpayProvider,
    PaymentRouter,
    PaymentTransactionService,
    RefundService,
    PaymentReportService,
    PaymentAlertService,
    OrderJobsService,
    InventoryService,
    EcpayInvoiceService,
    EcpayLogisticsService,
    LogisticsStatusService,
  ],
  exports: [PaymentTransactionService, OrderJobsService, InventoryService, EcpayInvoiceService, EcpayLogisticsService],
})
export class PaymentsModule {}
