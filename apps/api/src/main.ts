import { resolve } from "path";
import * as dotenv from "dotenv";

// 載入專案根目錄的 .env（dist/main.js → apps/api → apps → 專案根目錄）
dotenv.config({ path: resolve(__dirname, "../../../.env") });

import "reflect-metadata";
import { NestFactory } from "@nestjs/core";
import type { NestExpressApplication } from "@nestjs/platform-express";
import { DocumentBuilder, SwaggerModule } from "@nestjs/swagger";
import { AppModule } from "./app.module";
import { AppLogger } from "./common/app-logger";
import { redact } from "./common/redact";
import { configureApp } from "./app.setup";
import { ConfigError, loadConfig } from "./config/app-config";

async function bootstrap() {
  // 先驗證設定再建立應用程式：不安全的設定直接拒絕啟動
  const { appEnv } = loadConfig();
  const swaggerEnabled = ["development", "test"].includes(appEnv);
  const app = await NestFactory.create<NestExpressApplication>(AppModule, { logger: new AppLogger() });
  const config = configureApp(app);
  for (const warning of config.warnings) console.warn(`⚠️ ${warning}`);

  // 正式站不對外公開完整 API 結構
  if (swaggerEnabled) {
    const document = SwaggerModule.createDocument(
      app,
      new DocumentBuilder()
        .setTitle("南瓜多商鋪 API")
        .setDescription("南瓜多商鋪後端 RESTful API 文件")
        .setVersion("1.0")
        .addBearerAuth()
        .build(),
    );
    SwaggerModule.setup("docs", app, document, { useGlobalPrefix: false });
  }

  app.enableShutdownHooks();
  const port = Number(process.env.PORT) || 4000;
  await app.listen(port);
  console.log(`🎃 南瓜多 API 已啟動：http://localhost:${port}/api/v1`);
  if (swaggerEnabled) console.log(`📖 API 文件（Swagger）：http://localhost:${port}/docs`);
}

bootstrap().catch((err) => {
  console.error(err instanceof ConfigError ? `❌ ${err.message}` : redact(err));
  process.exit(1);
});
