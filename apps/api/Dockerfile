FROM node:22-alpine AS base
ENV PNPM_HOME="/pnpm"
ENV PATH="$PNPM_HOME:$PATH"
RUN corepack enable

# 1. Prune Stage
FROM base AS builder
RUN apk add --no-cache libc6-compat
WORKDIR /app
RUN npm install -g turbo@2.11.14
COPY . .
# Prune workspace for the NestJS API application
RUN turbo prune @repo/api --docker

# 2. Dependencies & Build Stage
FROM base AS installer
RUN apk add --no-cache libc6-compat
WORKDIR /app

# Install all dependencies (including devDependencies for building)
COPY --from=builder /app/out/json/ .
RUN pnpm install --frozen-lockfile

# Copy source code and build
COPY --from=builder /app/out/full/ .
COPY --from=builder /app/tsconfig.json ./tsconfig.json
RUN pnpm run build --filter=@repo/api

# 只保留正式環境套件。不可用 pnpm prune：在 monorepo 會連子專案的套件一併移除，導致無法啟動
RUN find . -name node_modules -type d -prune -exec rm -rf {} + && CI=true pnpm install --prod --frozen-lockfile

# 3. Production Runner Stage
FROM base AS runner
WORKDIR /app
ENV NODE_ENV=production

# Copy the pruned workspace directly to keep symlinks intact
COPY --from=installer /app .

# 以映像內建的非 root 使用者執行；程式檔案屬於 root，執行期不可修改
USER node

EXPOSE 4000
ENV PORT=4000

# Start NestJS application
CMD ["node", "apps/api/dist/main.js"]
