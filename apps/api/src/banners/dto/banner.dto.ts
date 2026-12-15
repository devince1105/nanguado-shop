import { IsBoolean, IsInt, IsOptional, IsString, Max, MaxLength, Min } from "class-validator";
import { IsSafeLink, MayOmit } from "../../common/validation";

export class BannerDto {
  @MayOmit() @IsSafeLink()
  imageUrl?: string;

  @MayOmit() @IsString() @MaxLength(200)
  title?: string;

  @IsOptional() @IsString() @MaxLength(500)
  subtitle?: string | null;

  @IsOptional() @IsSafeLink(false, 500)
  linkUrl?: string | null;

  @IsOptional() @IsString() @MaxLength(100)
  linkLabel?: string | null;

  @MayOmit() @IsInt() @Min(0) @Max(100_000)
  sortOrder?: number;

  @MayOmit() @IsBoolean()
  isActive?: boolean;
}
