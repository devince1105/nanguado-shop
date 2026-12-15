import { Module } from "@nestjs/common";
import { APP_GUARD, APP_INTERCEPTOR } from "@nestjs/core";
import { ThrottlerModule } from "@nestjs/throttler";
import { ProductsModule } from "./products/products.module";
import { CategoriesModule } from "./categories/categories.module";
import { CartModule } from "./cart/cart.module";
import { OrdersModule } from "./orders/orders.module";
import { AuthModule } from "./auth/auth.module";
import { AdminModule } from "./admin/admin.module";
import { ReviewsModule } from "./reviews/reviews.module";
import { MediaModule } from "./media/media.module";
import { PagesModule } from "./pages/pages.module";
import { SettingsModule } from "./settings/settings.module";
import { BannersModule } from "./banners/banners.module";
import { MailModule } from "./mail/mail.module";
import { AuthCoreModule } from "./auth/auth-core.module";
import { AuditInterceptor } from "./auth/audit.interceptor";
import { IpThrottlerGuard } from "./auth/ip-throttler.guard";
import { PaymentsModule } from "./payments/payments.module";
import { AppConfigModule } from "./config/config.module";

@Module({
  imports: [
    AppConfigModule,
    AuthCoreModule,
    ThrottlerModule.forRoot({
      throttlers: [
        {
          name: "default",
          ttl: 60000,
          // 前台 SSR 由少數 Vercel 出口 IP 代訪客讀取公開資料，過低會讓商品頁空白；敏感端點另有更嚴格限制
          limit: 300,
        },
      ],
      errorMessage: "嘗試次數過多，請稍後再試",
    }),
    ProductsModule,
    CategoriesModule,
    CartModule,
    OrdersModule,
    PaymentsModule,
    AuthModule,
    AdminModule,
    ReviewsModule,
    MediaModule,
    PagesModule,
    SettingsModule,
    BannersModule,
    MailModule,
  ],
  providers: [
    { provide: APP_INTERCEPTOR, useClass: AuditInterceptor },
    {
      provide: APP_GUARD,
      useClass: IpThrottlerGuard,
    },
  ],
})
export class AppModule {}
