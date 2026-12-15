import { ArrayMaxSize, IsArray, IsOptional, IsString, MaxLength } from "class-validator";
import { MayOmit } from "../../common/validation";

export class UpdateMediaDto {
  @MayOmit() @IsString() @MaxLength(300)
  alt?: string;

  @MayOmit() @IsString() @MaxLength(1000)
  caption?: string;

  @IsOptional() @IsString() @MaxLength(100)
  folder?: string | null;

  @MayOmit() @IsArray() @ArrayMaxSize(30) @IsString({ each: true }) @MaxLength(50, { each: true })
  tags?: string[];
}
