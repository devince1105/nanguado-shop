import {
  Body,
  Controller,
  Get,
  HttpCode,
  Param,
  Post,
  UseGuards,
} from "@nestjs/common";
import { ApiBearerAuth, ApiTags } from "@nestjs/swagger";
import { CreateOrderDto, RepayDto } from "./dto/create-order.dto";
import { OrdersService } from "./orders.service";
import { AuthGuard } from "../auth/auth.guard";
import { CurrentUser } from "../auth/current-user.decorator";

@ApiTags("Orders")
@ApiBearerAuth()
@Controller("orders")
export class OrdersController {
  constructor(private readonly ordersService: OrdersService) {}

  // 下單必須登入（一般會員或 Google 皆可）：訂單一律歸戶，不再收訪客單
  @Post()
  @UseGuards(AuthGuard)
  create(@Body() dto: CreateOrderDto, @CurrentUser() user: { userId: string }) {
    return this.ordersService.create({ ...dto, userId: user.userId });
  }

  @Get()
  @UseGuards(AuthGuard)
  getByUser(@CurrentUser() user: { userId: string }) {
    return this.ordersService.getByUserId(user.userId);
  }

  // 需登入，且只能查自己的訂單（防止靠 id 存取他人訂單/個資的 IDOR）
  @Get(":id")
  @UseGuards(AuthGuard)
  getById(
    @Param("id") id: string,
    @CurrentUser() user: { userId: string },
  ) {
    return this.ordersService.getForCustomer(id, user.userId);
  }

  /** 向金流商查詢最新付款狀態後回傳訂單 */
  @Post(":id/payment/refresh")
  @HttpCode(200)
  @UseGuards(AuthGuard)
  refreshPayment(@Param("id") id: string, @CurrentUser() user: { userId: string }) {
    return this.ordersService.refreshPayment(id, user.userId);
  }

  @Post(":id/repay")
  @UseGuards(AuthGuard)
  repay(@Param("id") id: string, @Body() dto: RepayDto, @CurrentUser() user: { userId: string }) {
    return this.ordersService.repay(id, user.userId, dto?.paymentMethod);
  }
}
