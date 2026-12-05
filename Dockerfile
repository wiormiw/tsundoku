# The API, its fold engine and yt-dlp. Build: docker build -t tsundoku .

FROM mcr.microsoft.com/dotnet/sdk:11.0 AS engine
RUN apt-get update && apt-get install -y --no-install-recommends clang zlib1g-dev
WORKDIR /src
COPY engine .
RUN dotnet publish src/Tsundoku.Engine.Native -c Release -o /out
# For plan drafts made from a video.
RUN curl -fsSL -o /out/yt-dlp https://github.com/yt-dlp/yt-dlp/releases/download/2026.11.23/yt-dlp_linux \
	&& echo "249ddb058234276bc449b9cd9492aad9f133bda5923c61a9e39983ae114ef17d  /out/yt-dlp" | sha256sum -c && chmod 755 /out/yt-dlp

FROM oven/bun:1.4.5-slim AS deps
WORKDIR /app
COPY package.json bun.lock ./
COPY apps/api/package.json apps/api/
COPY packages/contracts/package.json packages/contracts/
COPY packages/db/package.json packages/db/
COPY packages/lib/package.json packages/lib/
RUN bun install --frozen-lockfile --production

FROM oven/bun:1.4.5-slim
WORKDIR /app
COPY --from=deps /app .
COPY apps apps
COPY packages packages
COPY --from=engine /out/libTsundokuEngine.so engine/artifacts/native/
COPY --from=engine /out/yt-dlp /usr/local/bin/
ENV NODE_ENV=production
USER bun
EXPOSE 4600
CMD ["bun", "apps/api/src/main.ts"]
