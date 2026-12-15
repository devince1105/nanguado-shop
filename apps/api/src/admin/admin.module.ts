import { Module } from "@nestjs/common";
import { ProductsModule } from "../products/products.module";
import { CategoriesModule } from "../categories/categories.module";
import { OrdersModule } from "../orders/orders.module";
import { AdminProductsController } from "./admin-products.controller";
import { AdminCategoriesController } from "./admin-categories.controller";
import { AdminOrdersController } from "./admin-orders.controller";
import { AdminUsersController } from "./admin-users.controller";
import { AdminUsersService } from "./admin-users.service";
import { AdminStatsController } from "./admin-stats.controller";
import { AdminEnvironmentController } from "./admin-environment.controller";
import { AdminAuditController } from "./admin-audit.controller";
import { AuthModule } from "../auth/auth.module";

@Module({
  imports: [AuthModule, ProductsModule, CategoriesModule, OrdersModule],
  controllers: [
    AdminProductsController,
    AdminCategoriesController,
    AdminOrdersController,
    AdminUsersController,
    AdminStatsController,
    AdminEnvironmentController,
    AdminAuditController,
  ],
  providers: [AdminUsersService],
})
export class AdminModule {}

