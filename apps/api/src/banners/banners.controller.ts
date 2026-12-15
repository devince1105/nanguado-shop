import {
  Body,
  Controller,
  Delete,
  Get,
  Param,
  Patch,
  Post,
  UseGuards,
} from "@nestjs/common";
import { ApiBearerAuth, ApiTags } from "@nestjs/swagger";
import { StorefrontRead } from "../auth/ip-throttler.guard";
import { AdminGuard } from "../auth/admin.guard";
import { BannersService } from "./banners.service";
import { BannerDto } from "./dto/banner.dto";

@ApiTags("Banners")
@Controller("banners")
export class BannersController {
  constructor(private readonly bannersService: BannersService) {}

  /** 公開：前台首頁輪播 */
  @StorefrontRead()
  @Get()
  list() {
    return this.bannersService.listActive();
  }
}

@ApiTags("Admin - Banners")
@ApiBearerAuth()
@Controller("admin/banners")
@UseGuards(AdminGuard)
export class AdminBannersController {
  constructor(private readonly bannersService: BannersService) {}

  @Get()
  list() {
    return this.bannersService.listAll();
  }

  @Post()
  create(@Body() dto: BannerDto) {
    return this.bannersService.create(dto);
  }

  @Patch(":id")
  update(@Param("id") id: string, @Body() dto: BannerDto) {
    return this.bannersService.update(id, dto);
  }

  @Delete(":id")
  remove(@Param("id") id: string) {
    return this.bannersService.remove(id);
  }
}
