import { Body, Controller, Get, Patch, UseGuards } from "@nestjs/common";
import { ApiBearerAuth, ApiTags } from "@nestjs/swagger";
import { StorefrontRead } from "../auth/ip-throttler.guard";
import { AdminGuard } from "../auth/admin.guard";
import { IsString, MaxLength } from "class-validator";
import { MayOmit } from "../common/validation";
import { SettingsService } from "./settings.service";

class UpdateSettingsDto {
  @MayOmit() @IsString() @MaxLength(100)
  shopName?: string;

  @MayOmit() @IsString() @MaxLength(200)
  shopTagline?: string;

  @MayOmit() @IsString() @MaxLength(16)
  shopEmoji?: string;

  @MayOmit() @IsString() @MaxLength(1000)
  shopDescription?: string;
}

@ApiTags("Settings")
@Controller("settings")
export class SettingsController {
  constructor(private readonly settingsService: SettingsService) {}

  /** 公開：前台讀取店名 / 標語等設定 */
  @StorefrontRead()
  @Get()
  getPublic() {
    return this.settingsService.getAll();
  }
}

@ApiTags("Admin - Settings")
@ApiBearerAuth()
@Controller("admin/settings")
@UseGuards(AdminGuard)
export class AdminSettingsController {
  constructor(private readonly settingsService: SettingsService) {}

  @Get()
  get() {
    return this.settingsService.getAll();
  }

  @Patch()
  update(@Body() dto: UpdateSettingsDto) {
    return this.settingsService.update(dto);
  }
}
