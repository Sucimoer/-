#!/usr/bin/env bash
# ============================================================
# Render 构建脚本：把 yt-dlp 装进实例，让线上也能下载 / 在线点播
#
# 用法：Render 面板 → 服务 Settings → Build Command 改成
#         bash render-build.sh
#       Start Command 一般保持 node server.js 不用改
#
# 说明：实测你的 Render 实例自带 ffmpeg，只缺 yt-dlp，所以这里优先
#      只补 yt-dlp；ffmpeg 万一没有才现场下载静态版。
#      任何一步失败都不会让构建挂掉（站点照常能开，只是没有下载功能）。
# ============================================================
set -uo pipefail

echo "==> [1/3] 生成预压缩资源"
node build.js || echo "!! build.js 失败，继续（不压缩也能跑）"

mkdir -p bin

echo "==> [2/3] 准备 yt-dlp"
if ./bin/yt-dlp --version >/dev/null 2>&1; then
  echo "   已存在: $(./bin/yt-dlp --version)"
else
  YTDLP_URLS=(
    "https://github.com/yt-dlp/yt-dlp/releases/latest/download/yt-dlp"
    "https://ghproxy.net/https://github.com/yt-dlp/yt-dlp/releases/latest/download/yt-dlp"
    "https://gh-proxy.com/https://github.com/yt-dlp/yt-dlp/releases/latest/download/yt-dlp"
  )
  YTDLP_OK=0
  for u in "${YTDLP_URLS[@]}"; do
    echo "   尝试: $u"
    if curl -fsSL --retry 3 --retry-delay 2 --connect-timeout 25 -o bin/yt-dlp "$u"; then
      chmod +x bin/yt-dlp
      if ./bin/yt-dlp --version >/dev/null 2>&1; then
        echo "   OK: $(./bin/yt-dlp --version)"
        YTDLP_OK=1
        break
      fi
    fi
    echo "   这个源不行，换下一个"
  done
  [ "$YTDLP_OK" = "1" ] || echo "!! yt-dlp 没装成功，线上「链接下载/点播」会显示不可用"
fi

echo "==> [3/3] 检查 ffmpeg"
if command -v ffmpeg >/dev/null 2>&1; then
  echo "   系统已自带: $(ffmpeg -version 2>/dev/null | head -n1)"
else
  FF_URLS=(
    "https://johnvansickle.com/ffmpeg/releases/ffmpeg-release-amd64-static.tar.xz"
    "https://github.com/BtbN/FFmpeg-Builds/releases/latest/download/ffmpeg-master-latest-linux64-gpl.tar.xz"
  )
  FF_OK=0
  for u in "${FF_URLS[@]}"; do
    echo "   尝试: $u"
    if curl -fsSL --retry 2 --retry-delay 2 --connect-timeout 25 -o /tmp/ff.tar.xz "$u"; then
      rm -rf /tmp/ffx && mkdir -p /tmp/ffx
      if tar -xJf /tmp/ff.tar.xz -C /tmp/ffx 2>/dev/null; then
        FF_BIN=$(find /tmp/ffx -type f -name ffmpeg 2>/dev/null | head -n1)
        FP_BIN=$(find /tmp/ffx -type f -name ffprobe 2>/dev/null | head -n1)
        if [ -n "${FF_BIN:-}" ]; then
          cp "$FF_BIN" bin/ffmpeg && chmod +x bin/ffmpeg
          if [ -n "${FP_BIN:-}" ]; then cp "$FP_BIN" bin/ffprobe && chmod +x bin/ffprobe; fi
          echo "   OK: $(./bin/ffmpeg -version 2>/dev/null | head -n1)"
          echo "   注意：ffmpeg 落在 ./bin，Start Command 要写成"
          echo "         PATH=\$PATH:./bin node server.js"
          FF_OK=1
          break
        fi
      fi
    fi
    echo "   这个源不行，换下一个"
  done
  [ "$FF_OK" = "1" ] || echo "!! ffmpeg 没装成功，B 站这类分离音轨的站点会没声音"
fi

echo "==> 收尾"
ls -lh bin 2>/dev/null || true
echo "构建完成"