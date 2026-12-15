import { PartialType } from "@nestjs/swagger";
import type { ProductVariant } from "@repo/db";
import { Type } from "class-transformer";
import { ArrayMaxSize, ArrayMinSize, IsArray, IsBoolean, IsInt, IsISO8601, IsNotEmpty, IsOptional, IsString, IsUUID, Max, MaxLength, Min, ValidateIf, ValidateNested } from "class-validator";
import { IsRecord, IsSafeLink, IsSlug, isStock, MayOmit } from "../../common/validation";

class VariantDto implements ProductVariant {
  @IsString() @IsNotEmpty() @MaxLength(50)
  name!: string;

  @IsArray() @ArrayMinSize(1) @ArrayMaxSize(50) @IsString({ each: true }) @MaxLength(50, { each: true })
  options!: string[];
}

export class CreateProductDto {
  @IsString() @IsNotEmpty() @MaxLength(200)
  name!: string;

  @IsString() @IsSlug(200)
  slug!: string;

  @IsOptional() @IsString() @MaxLength(20_000)
  description?: string | null;

  @IsInt() @Min(0) @Max(10_000_000)
  price!: number;

  @IsOptional() @IsInt() @Min(0) @Max(10_000_000)
  compareAtPrice?: number | null;

  @IsOptional() @IsUUID()
  categoryId?: string | null;

  @MayOmit() @IsArray() @ArrayMaxSize(30) @IsSafeLink(true)
  images?: string[];

  @MayOmit() @IsArray() @ArrayMaxSize(10) @ValidateNested({ each: true }) @Type(() => VariantDto)
  variants?: VariantDto[];

  @MayOmit() @IsRecord(isStock, 500)
  variantStock?: Record<string, number>;

  @MayOmit() @IsInt() @Min(0) @Max(1_000_000)
  stock?: number;

  @MayOmit() @IsBoolean()
  isActive?: boolean;
}
export class UpdateProductDto extends PartialType(CreateProductDto, { skipNullProperties: false }) {
  /** 調整庫存時帶入開啟編輯時的版本；期間若有異動則拒絕，避免蓋掉新訂單的扣減 */
  @ValidateIf((o: UpdateProductDto) => o.expectedUpdatedAt !== undefined || o.stock !== undefined || o.variantStock !== undefined || o.variants !== undefined)
  @IsISO8601({}, { message: "調整庫存需提供 expectedUpdatedAt" })
  expectedUpdatedAt?: string;
}
