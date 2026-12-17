FROM oven/bun:1-alpine AS base
WORKDIR /app

# Install workspace dependencies
COPY package.json bun.lock ./
COPY apps/api/package.json ./apps/api/
COPY apps/web/package.json ./apps/web/
RUN bun install --frozen-lockfile --filter @gitami/api

# Copy API source
COPY apps/api ./apps/api

WORKDIR /app/apps/api
EXPOSE 5000

CMD ["bun", "src/index.ts"]
