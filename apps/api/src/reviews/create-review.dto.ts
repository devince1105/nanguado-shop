import { Transform } from "class-transformer";
import { IsInt, IsNotEmpty, IsString, Max, MaxLength, Min } from "class-validator";

export class CreateReviewDto {
  @IsInt({ message: "評分必須為 1 至 5 的整數" }) @Min(1) @Max(5)
  rating!: number;

  @Transform(({ value }) => (typeof value === "string" ? value.trim() : value))
  @IsString() @IsNotEmpty({ message: "評價內容不可為空" }) @MaxLength(1000, { message: "評價內容請控制在 1000 字以內" })
  content!: string;
}
