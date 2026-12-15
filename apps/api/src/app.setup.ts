import { ValidationPipe } from "@nestjs/common";
import type { NestExpressApplication } from "@nestjs/platform-express";
import helmet from "helmet";
import { requestIdMiddleware } from "./common/app-logger";
import { APP_CONFIG, type AppConfig } from "./config/app-config";

/** 正式啟動與整合測試共用同一份設定，確保測到的就是上線的行為 */
export function configureApp(app: NestExpressApplication): AppConfig {
  const config = app.get<AppConfig>(APP_CONFIG);

  // 本服務只回 JSON（門市回傳頁另有自己的 CSP）；允許前台跨網域讀取
  app.use(
    helmet({
      // Swagger 只在開發 / 測試開放，其介面需要載入自身資源
      contentSecurityPolicy: ["development"].includes(config.appEnv)
        ? false
        : { directives: { defaultSrc: ["'none'"], frameAncestors: ["'none'"] }, useDefaults: false },
      crossOriginResourcePolicy: { policy: "cross-origin" },
      // 門市選擇視窗需要 window.opener
      crossOriginOpenerPolicy: { policy: "unsafe-none" },
    }),
  );
  app.use(requestIdMiddleware);
  // 只信任最外層 1 層代理附加的 X-Forwarded-For
  app.set("trust proxy", 1);
  app.useBodyParser("json", { limit: "256kb" });
  app.useBodyParser("urlencoded", { limit: "64kb", extended: true, parameterLimit: 200 });
  app.setGlobalPrefix("api/v1");
  app.useGlobalPipes(new ValidationPipe({ whitelist: true, forbidNonWhitelisted: true, transform: true }));
  app.enableCors({
    origin: config.webOrigins,
    // 以 Authorization 標頭認證，不使用 cookie
    credentials: false,
    exposedHeaders: ["X-Request-Id"],
  });
  return config;
}
