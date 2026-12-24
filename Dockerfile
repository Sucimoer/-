FROM node:22-bookworm-slim

RUN apt-get update \
 && apt-get install -y --no-install-recommends ffmpeg ca-certificates curl xz-utils \
 && rm -rf /var/lib/apt/lists/*

RUN set -eux; \
    for u in \
      "https://github.com/yt-dlp/yt-dlp/releases/latest/download/yt-dlp" \
      "https://ghproxy.net/https://github.com/yt-dlp/yt-dlp/releases/latest/download/yt-dlp" ; do \
      if curl -fsSL --retry 3 --connect-timeout 25 -o /usr/local/bin/yt-dlp "$u"; then \
        chmod +x /usr/local/bin/yt-dlp && break; \
      fi; \
    done; \
    yt-dlp --version

WORKDIR /app

COPY package*.json ./
RUN npm install --omit=dev --ignore-scripts || true

COPY . .
RUN node build.js || true

ENV NODE_ENV=production
ENV PORT=10000
EXPOSE 10000

HEALTHCHECK --interval=30s --timeout=5s --start-period=20s \
  CMD node -e "fetch('http://127.0.0.1:'+(process.env.PORT||10000)+'/healthz').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"

CMD ["node", "server.js"]
