import { Module } from "@nestjs/common";
import { OrdersController } from "./orders.controller";
import { OrderExpiryService } from "./order-expiry.service";
import { OrdersService } from "./orders.service";
import { CartModule } from "../cart/cart.module";
import { PaymentsModule } from "../payments/payments.module";
import { AuthModule } from "../auth/auth.module";

@Module({
  imports: [CartModule, PaymentsModule, AuthModule],
  controllers: [OrdersController],
  providers: [OrdersService, OrderExpiryService],
  exports: [OrdersService],
})
export class OrdersModule {}
