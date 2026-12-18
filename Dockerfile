FROM node:22-bookworm-slim AS base

WORKDIR /app

# Build dependencies for native addons (better-sqlite3)
RUN apt-get update && apt-get install -y --no-install-recommends \
    python3 \
    make \
    g++ \
    curl \
    && rm -rf /var/lib/apt/lists/*

COPY package.json package-lock.json* ./
RUN npm ci --legacy-peer-deps

COPY . .

RUN npm run build

ENV NODE_ENV=production
ENV PORT=3000
ENV DATA_DIR=/app/data
ENV DATABASE_PATH=/app/data/wa-connect.db
ENV SESSIONS_DIR=/app/data/sessions
ENV MEDIA_DIR=/app/data/media
ENV BACKUPS_DIR=/app/data/backups

RUN mkdir -p /app/data/sessions /app/data/media /app/data/backups

VOLUME ["/app/data"]
EXPOSE 3000

HEALTHCHECK --interval=30s --timeout=5s --start-period=15s --retries=3 \
  CMD curl -fsS http://localhost:3000/api/health || exit 1

CMD ["npx", "tsx", "server.ts"]
