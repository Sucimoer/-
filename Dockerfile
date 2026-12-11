# 澪鸢 · 备用部署方式：Docker
# 用法（Render）：新建 Web Service → Environment 选 Docker → 指向本仓库根目录
# 本地验证： docker build -t lingyuan . && docker run --rm -p 8123:8123 lingyuan
FROM node:22-bookworm-slim

# ffmpeg / ffprobe：合并画面与音轨、转码都要用
RUN apt-get update \
 && apt-get install -y --no-install-recommends ffmpeg ca-certificates curl xz-utils \
 && rm -rf /var/lib/apt/lists/*

# yt-dlp 官方 Linux 单文件版（PyInstaller 打包，不依赖系统 Python）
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

# 先装依赖（本项目零依赖，只是保留标准流程；postinstall 需要源码，所以加 --ignore-scripts）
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