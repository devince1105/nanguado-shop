import {
  BadRequestException,
  Body,
  Controller,
  Delete,
  Get,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Query,
  UseGuards,
} from "@nestjs/common";
import { ApiBearerAuth, ApiTags } from "@nestjs/swagger";
import { AdminGuard, RequireRecentMfa } from "../auth/admin.guard";
import { MfaService } from "../auth/mfa.service";
import { CurrentUser } from "../auth/current-user.decorator";
import { IsBoolean, IsIn } from "class-validator";
import { AdminUsersService } from "./admin-users.service";

class SetRoleDto {
  @IsIn(["customer", "admin"])
  role!: string;
}

class SetDisabledDto {
  @IsBoolean()
  disabled!: boolean;
}

@ApiTags("Admin - Users")
@ApiBearerAuth()
@Controller("admin/users")
@UseGuards(AdminGuard)
export class AdminUsersController {
  constructor(
    private readonly adminUsersService: AdminUsersService,
    private readonly mfa: MfaService,
  ) {}

  @Get()
  list(
    @Query("search") search?: string,
    @Query("page") page?: string,
    @Query("limit") limit?: string,
  ) {
    return this.adminUsersService.list({
      search,
      page: page ? Number(page) : undefined,
      limit: limit ? Number(limit) : undefined,
    });
  }

  @Get(":id/orders")
  listOrders(@Param("id") id: string) {
    return this.adminUsersService.listOrders(id);
  }

  @Patch(":id/role")
  @RequireRecentMfa()
  updateRole(
    @Param("id") id: string,
    @Body() body: SetRoleDto,
    @CurrentUser() operator: { userId: string },
  ) {
    return this.adminUsersService.updateRole(id, body.role, operator.userId);
  }

  @Patch(":id/status")
  @RequireRecentMfa()
  setDisabled(
    @Param("id", ParseUUIDPipe) id: string,
    @Body() body: SetDisabledDto,
    @CurrentUser() operator: { userId: string },
  ) {
    return this.adminUsersService.setDisabled(id, body.disabled, operator.userId);
  }

  /** 協助遺失手機與復原碼的其他管理員 */
  @Post(":id/reset-mfa")
  @RequireRecentMfa()
  resetMfa(@Param("id", ParseUUIDPipe) id: string, @CurrentUser() operator: { userId: string }) {
    if (id === operator.userId) throw new BadRequestException("請改用「帳號設定」更換自己的驗證器");
    return this.mfa.reset(id);
  }

  /** 解除貨到付款限制；未取貨次數重新起算 */
  @Post(":id/cod-reset")
  @RequireRecentMfa()
  resetCod(@Param("id", ParseUUIDPipe) id: string) {
    return this.adminUsersService.resetCod(id);
  }

  @Delete(":id")
  @RequireRecentMfa()
  remove(
    @Param("id") id: string,
    @CurrentUser() operator: { userId: string },
  ) {
    return this.adminUsersService.remove(id, operator.userId);
  }
}
