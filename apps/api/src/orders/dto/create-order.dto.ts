import type { SelectedVariant } from "@repo/db";
import { Transform, Type } from "class-transformer";
import { ArrayMaxSize, IsArray, IsEmail, IsIn, IsInt, IsNotEmpty, IsOptional, IsString, IsUUID, Matches, Max, MaxLength, Min, ValidateNested } from "class-validator";
import { CVS_SUB_TYPES } from "../../ecpay/ecpay-logistics.service";
import { PAYMENT_METHOD_IDS, type PaymentMethod } from "../../payments/payment-methods";
import { IsRecord, isShortText } from "../../common/validation";

const Trim = () => Transform(({ value }) => (typeof value === "string" ? value.trim() : value));
/** 空字串視同未填；與所選方式無關的欄位（例如切換發票類型後殘留的統編）直接捨棄，不驗證也不儲存 */
const OnlyWhen = (applies: (o: CreateOrderDto) => boolean) =>
  Transform(({ value, obj }) => {
    const text = typeof value === "string" ? value.trim() : value;
    return text === "" || !applies(obj) ? undefined : text;
  });
const isCvs = (o: CreateOrderDto) => o.shippingType === "cvs";
const isCarrier = (o: CreateOrderDto) => o.invoiceType === "carrier";
const isCompany = (o: CreateOrderDto) => o.invoiceType === "company";
const isDonation = (o: CreateOrderDto) => o.invoiceType === "donate";

export class OrderItemDto {
  @IsUUID()
  productId!: string;

  @IsInt() @Min(1) @Max(999)
  quantity!: number;

  @IsOptional() @IsRecord(isShortText, 10)
  selectedVariant?: SelectedVariant | null;
}

export class CreateOrderDto {
  /** 提供 sessionId 時，從購物車取得下單商品 */
  @IsOptional() @IsString() @MaxLength(64)
  sessionId?: string;

  /** 或直接指定商品（直接購買） */
  @IsOptional() @IsArray() @ArrayMaxSize(100) @ValidateNested({ each: true }) @Type(() => OrderItemDto)
  items?: OrderItemDto[];

  @Trim() @IsString() @IsNotEmpty({ message: "請填寫收件人姓名" }) @MaxLength(50)
  recipientName!: string;

  @Trim() @Matches(/^09\d{8}$/, { message: "請輸入 09 開頭的 10 碼手機號碼" })
  recipientPhone!: string;

  @Trim() @IsEmail({}, { message: "電子郵件格式不正確" }) @MaxLength(255)
  recipientEmail!: string;

  @OnlyWhen((o) => !isCvs(o)) @IsOptional() @IsString() @MaxLength(300)
  recipientAddress?: string;

  @IsOptional() @IsIn(["home", "cvs"])
  shippingType?: "home" | "cvs";

  @OnlyWhen(isCvs) @IsOptional() @Matches(/^[A-Za-z0-9]{1,20}$/)
  cvsStoreId?: string;

  @OnlyWhen(isCvs) @IsOptional() @IsString() @MaxLength(100)
  cvsStoreName?: string;

  @OnlyWhen(isCvs) @IsOptional() @IsString() @MaxLength(200)
  cvsStoreAddress?: string;

  @OnlyWhen(isCvs) @IsOptional() @IsIn(CVS_SUB_TYPES)
  cvsSubType?: string;

  @IsOptional() @IsIn(["individual", "carrier", "company", "donate"])
  invoiceType?: "individual" | "carrier" | "company" | "donate";

  @OnlyWhen(isCarrier) @IsOptional() @IsIn(["member", "mobile", "natural"])
  carrierType?: "member" | "mobile" | "natural";

  @OnlyWhen(isCarrier) @IsOptional() @IsString() @MaxLength(50)
  carrierNum?: string;

  @OnlyWhen(isCompany) @IsOptional() @Matches(/^\d{8}$/, { message: "統一編號格式不正確" })
  companyTaxId?: string;

  @OnlyWhen(isCompany) @IsOptional() @IsString() @MaxLength(100)
  companyTitle?: string;

  @OnlyWhen(isDonation) @IsOptional() @Matches(/^\d{3,7}$/, { message: "愛心碼格式不正確" })
  donationCode?: string;

  /** credit_card 為舊版前端使用的信用卡代號；cvs_cod 為超商貨到付款 */
  @IsOptional() @IsIn([...PAYMENT_METHOD_IDS, "credit_card", "cvs_cod"])
  paymentMethod?: PaymentMethod | "credit_card" | "cvs_cod";
}

export class RepayDto {
  @IsOptional() @IsIn(PAYMENT_METHOD_IDS)
  paymentMethod?: PaymentMethod;
}
