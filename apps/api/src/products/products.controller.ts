import { Controller, Get, Param, Query } from "@nestjs/common";
import { ApiTags } from "@nestjs/swagger";
import { StorefrontRead } from "../auth/ip-throttler.guard";
import {
  ProductsService,
  type ListProductsQuery,
} from "./products.service";

@ApiTags("Products")
@Controller("products")
export class ProductsController {
  constructor(private readonly productsService: ProductsService) {}

  @StorefrontRead()
  @Get()
  list(
    @Query("category") category?: string,
    @Query("search") search?: string,
    @Query("sort") sort?: ListProductsQuery["sort"],
    @Query("page") page?: string,
    @Query("limit") limit?: string,
  ) {
    return this.productsService.list({
      category,
      search,
      sort,
      page: page ? Number(page) : undefined,
      limit: limit ? Number(limit) : undefined,
    });
  }

  @StorefrontRead()
  @Get(":slug")
  getBySlug(@Param("slug") slug: string) {
    return this.productsService.getBySlug(slug);
  }
}
