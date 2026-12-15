import {
  Body,
  Controller,
  Delete,
  Get,
  Param,
  ParseUUIDPipe,
  Patch,
  Query,
  UseGuards,
} from "@nestjs/common";
import { ApiBearerAuth, ApiTags } from "@nestjs/swagger";
import { AdminGuard } from "../auth/admin.guard";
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
  constructor(private readonly adminUsersService: AdminUsersService) {}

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
  updateRole(
    @Param("id") id: string,
    @Body() body: SetRoleDto,
    @CurrentUser() operator: { userId: string },
  ) {
    return this.adminUsersService.updateRole(id, body.role, operator.userId);
  }

  @Patch(":id/status")
  setDisabled(
    @Param("id", ParseUUIDPipe) id: string,
    @Body() body: SetDisabledDto,
    @CurrentUser() operator: { userId: string },
  ) {
    return this.adminUsersService.setDisabled(id, body.disabled, operator.userId);
  }

  @Delete(":id")
  remove(
    @Param("id") id: string,
    @CurrentUser() operator: { userId: string },
  ) {
    return this.adminUsersService.remove(id, operator.userId);
  }
}
