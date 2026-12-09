FROM node:22-slim AS build

WORKDIR /app

COPY package.json package-lock.json ./
COPY apps/server/package.json apps/server/package.json
COPY apps/web/package.json apps/web/package.json
COPY packages/db/package.json packages/db/package.json
COPY packages/shared/package.json packages/shared/package.json
RUN npm ci --no-audit --no-fund

COPY tsconfig.base.json ./
COPY packages ./packages
COPY apps ./apps
COPY providers ./providers
RUN npm run build

FROM node:22-slim AS runtime

ENV NODE_ENV=production \
    HOST=0.0.0.0 \
    PORT=35110 \
    WEB_DIST=/app/apps/web/dist \
    AUTO_MIGRATE=true \
    SEED_DEMO_DATA=true \
    NODE_OPTIONS=--max-old-space-size=1024

WORKDIR /app

COPY package.json package-lock.json ./
COPY apps/server/package.json apps/server/package.json
COPY apps/web/package.json apps/web/package.json
COPY packages/db/package.json packages/db/package.json
COPY packages/shared/package.json packages/shared/package.json
RUN npm ci --omit=dev --no-audit --no-fund

# Promptfoo 子进程评测依赖（PROMPTFOO_BIN 默认 promptfoo）；providers 由 Promptfoo 以 file://providers/* 加载
RUN npm install --no-save --omit=dev --global promptfoo@latest

COPY --from=build /app/apps/server/dist ./apps/server/dist
COPY --from=build /app/apps/web/dist ./apps/web/dist
COPY --from=build /app/packages/db/dist ./packages/db/dist
COPY --from=build /app/packages/db/migrations ./packages/db/migrations
COPY --from=build /app/packages/db/seeds ./packages/db/seeds
COPY --from=build /app/packages/shared/dist ./packages/shared/dist
COPY --from=build /app/providers ./providers

USER node

EXPOSE 35110

HEALTHCHECK --interval=30s --timeout=5s --start-period=15s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:' + (process.env.PORT || 35110) + '/api/health').then((r) => process.exit(r.ok ? 0 : 1)).catch(() => process.exit(1))"

CMD ["node", "apps/server/dist/index.js"]
