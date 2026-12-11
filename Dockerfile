FROM mwader/static-ffmpeg:8.1.1 AS media

FROM node:22-bookworm-slim AS build
WORKDIR /app

COPY package.json package-lock.json ./
RUN npm ci --include=dev --omit=optional --ignore-scripts --no-audit --no-fund

COPY nest-cli.json tsconfig.json ./
COPY src ./src
RUN npm run build \
    && npm prune --omit=dev --omit=optional --ignore-scripts --no-audit --no-fund

FROM node:22-bookworm-slim
WORKDIR /app

RUN mkdir -p /app/data /app/logs \
    && chown node:node /app/data /app/logs

ENV NODE_ENV=production \
    HOST=127.0.0.1 \
    PORT=3000 \
    LOG_DIR=/app/logs \
    WORKBENCH_DATA_FILE=/app/data/prompt-workbench.json \
    VIDEO_FFMPEG_PATH=/usr/local/bin/ffmpeg \
    VIDEO_FFPROBE_PATH=/usr/local/bin/ffprobe

COPY --from=media /ffmpeg /ffprobe /usr/local/bin/
COPY --from=build /app/package.json ./
COPY --from=build /app/node_modules ./node_modules
COPY --from=build /app/dist ./dist

USER node
CMD ["node", "dist/main.js"]
