import {
  Body,
  Controller,
  Get,
  Param,
  Patch,
  UseGuards,
} from "@nestjs/common";
import { ApiBearerAuth, ApiTags } from "@nestjs/swagger";
import { AdminGuard } from "../auth/admin.guard";
import { IsString, MaxLength } from "class-validator";
import { MayOmit } from "../common/validation";
import { PagesService } from "./pages.service";

class UpdatePageDto {
  @MayOmit() @IsString() @MaxLength(200)
  title?: string;

  @MayOmit() @IsString() @MaxLength(50_000)
  content?: string;
}

@ApiTags("Admin - Pages")
@ApiBearerAuth()
@Controller("admin/pages")
@UseGuards(AdminGuard)
export class AdminPagesController {
  constructor(private readonly pagesService: PagesService) {}

  @Get()
  list() {
    return this.pagesService.adminList();
  }

  @Patch(":slug")
  update(
    @Param("slug") slug: string,
    @Body() dto: UpdatePageDto,
  ) {
    return this.pagesService.update(slug, dto);
  }
}
