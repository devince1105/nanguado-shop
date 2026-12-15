import {
  Body,
  Controller,
  Delete,
  Get,
  Param,
  Patch,
  Post,
  Query,
  Req,
} from "@nestjs/common";
import { ApiTags } from "@nestjs/swagger";
import { CartService, type AddCartItemDto } from "./cart.service";
import { SessionService } from "../auth/session.service";

@ApiTags("Cart")
@Controller("cart")
export class CartController {
  constructor(
    private readonly cartService: CartService,
    private readonly sessions: SessionService,
  ) {}

  /** 登入可選：憑證無效視同訪客 */
  private async userId(req: any): Promise<string | undefined> {
    return (await this.sessions.resolve(req.headers.authorization))?.userId;
  }

  @Get()
  async getCart(@Query("sessionId") sessionId: string, @Req() req: any) {
    const userId = await this.userId(req);
    return this.cartService.getCart(sessionId, userId);
  }

  @Post("items")
  async addItem(@Body() dto: AddCartItemDto, @Req() req: any) {
    const userId = await this.userId(req);
    return this.cartService.addItem({ ...dto, userId });
  }

  @Patch("items/:id")
  updateItem(@Param("id") id: string, @Body() body: { quantity: number }) {
    return this.cartService.updateItem(id, body?.quantity);
  }

  @Delete("items/:id")
  removeItem(@Param("id") id: string) {
    return this.cartService.removeItem(id);
  }
}
