import { IsEmail, IsNotEmpty, IsOptional, IsString, MaxLength, Matches } from "class-validator";

export class RegisterDto {
  @IsEmail({}, { message: "請輸入有效的電子郵件" })
  @IsNotEmpty({ message: "電子郵件不可為空" })
  @MaxLength(255)
  email!: string;

  @IsString({ message: "密碼必須為字串" })
  @IsNotEmpty({ message: "密碼不可為空" })
  @MaxLength(128)
  password!: string;

  @IsString({ message: "姓名必須為字串" })
  @IsNotEmpty({ message: "姓名不可為空" })
  @MaxLength(120)
  name!: string;

  @IsString({ message: "驗證碼必須為字串" })
  @IsNotEmpty({ message: "請輸入驗證碼" })
  @Matches(/^\d{6}$/, { message: "驗證碼為 6 位數字" })
  code!: string;

  @IsString({ message: "電話必須為字串" })
  @IsOptional()
  @MaxLength(30)
  phone?: string;

  @IsString({ message: "地址必須為字串" })
  @IsOptional()
  @MaxLength(300)
  address?: string;

  @IsString({ message: "sessionId 必須為字串" })
  @IsOptional()
  @MaxLength(64)
  sessionId?: string;
}
