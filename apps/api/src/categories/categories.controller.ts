import { Controller, Get } from "@nestjs/common";
import { ApiTags } from "@nestjs/swagger";
import { StorefrontRead } from "../auth/ip-throttler.guard";
import { CategoriesService } from "./categories.service";

@ApiTags("Categories")
@Controller("categories")
export class CategoriesController {
  constructor(private readonly categoriesService: CategoriesService) {}

  @StorefrontRead()
  @Get()
  list() {
    return this.categoriesService.list();
  }
}
