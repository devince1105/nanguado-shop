import {
  Body,
  Controller,
  Get,
  Param,
  Patch,
  Query,
  UseGuards,
} from "@nestjs/common";
import { ApiBearerAuth, ApiTags } from "@nestjs/swagger";
import { AdminGuard } from "../auth/admin.guard";
import { CurrentUser } from "../auth/current-user.decorator";
import { OrdersService } from "../orders/orders.service";

@ApiTags("Admin - Orders")
@ApiBearerAuth()
@Controller("admin/orders")
@UseGuards(AdminGuard)
export class AdminOrdersController {
  constructor(private readonly ordersService: OrdersService) {}

  @Get()
  list(
    @Query("status") status?: string,
    @Query("page") page?: string,
    @Query("limit") limit?: string,
  ) {
    return this.ordersService.adminList({
      status,
      page: page ? Number(page) : undefined,
      limit: limit ? Number(limit) : undefined,
    });
  }

  @Patch(":id/status")
  updateStatus(
    @Param("id") id: string,
    @Body() body: { status: string },
    @CurrentUser() admin: { userId: string },
  ) {
    return this.ordersService.updateStatus(id, body?.status, admin.userId);
  }

  @Patch(":id/void-invoice")
  voidInvoice(@Param("id") id: string) {
    return this.ordersService.voidInvoice(id);
  }
}
