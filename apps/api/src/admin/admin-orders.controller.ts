import {
  Body,
  Controller,
  Get,
  Param,
  Patch,
  Post,
  Query,
  UseGuards,
} from "@nestjs/common";
import { ApiBearerAuth, ApiTags } from "@nestjs/swagger";
import { AdminGuard, RequireRecentMfa } from "../auth/admin.guard";
import { CurrentUser } from "../auth/current-user.decorator";
import { IsIn } from "class-validator";
import { ORDER_STATUSES, OrdersService } from "../orders/orders.service";

class SetStatusDto {
  @IsIn(ORDER_STATUSES)
  status!: string;
}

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
    @Body() body: SetStatusDto,
    @CurrentUser() admin: { userId: string },
  ) {
    return this.ordersService.updateStatus(id, body.status, admin.userId);
  }

  /** 超商退回未取貨的貨到付款包裹 */
  @Post(":id/uncollected")
  markUncollected(@Param("id") id: string) {
    return this.ordersService.markUncollected(id);
  }

  @Patch(":id/void-invoice")
  @RequireRecentMfa()
  voidInvoice(@Param("id") id: string) {
    return this.ordersService.voidInvoice(id);
  }
}
