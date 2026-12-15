import type { SelectedVariant } from "@repo/db";
import { IsInt, IsOptional, IsString, IsUUID, Matches, Max, MaxLength, Min } from "class-validator";
import { IsRecord, isShortText } from "../../common/validation";

export class AddCartItemDto {
  @IsString() @Matches(/^[\w-]{8,64}$/)
  sessionId!: string;

  @IsUUID()
  productId!: string;

  @IsOptional() @IsInt() @Min(1) @Max(999)
  quantity?: number;

  @IsOptional() @IsRecord(isShortText, 10)
  selectedVariant?: SelectedVariant | null;
}

export class UpdateCartItemDto {
  @IsInt() @Min(1) @Max(999)
  quantity!: number;

  /** 訪客以此證明購物車擁有權 */
  @IsOptional() @IsString() @MaxLength(64)
  sessionId?: string;
}
