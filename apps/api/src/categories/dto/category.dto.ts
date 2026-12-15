import { PartialType } from "@nestjs/swagger";
import { IsBoolean, IsInt, IsNotEmpty, IsOptional, IsString, Max, MaxLength, Min } from "class-validator";
import { IsSafeLink, IsSlug, MayOmit } from "../../common/validation";

export class CategoryDto {
  @IsString() @IsNotEmpty() @MaxLength(120)
  name!: string;

  @IsString() @IsSlug(120)
  slug!: string;

  @IsOptional() @IsString() @MaxLength(2000)
  description?: string | null;

  @IsOptional() @IsSafeLink()
  imageUrl?: string | null;

  @IsOptional() @IsString() @MaxLength(50)
  icon?: string | null;

  @IsOptional() @IsString() @MaxLength(50)
  bgColor?: string | null;

  @MayOmit() @IsBoolean()
  isActive?: boolean;

  @MayOmit() @IsInt() @Min(0) @Max(100_000)
  sortOrder?: number;
}
export class UpdateCategoryDto extends PartialType(CategoryDto, { skipNullProperties: false }) {}
