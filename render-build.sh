#!/usr/bin/env bash
# ============================================================
# Render 构建脚本：把 yt-dlp 装进实例，让线上也能下载 / 在线点播
#
# 用法：Render 面板 → 服务 Settings → Build Command 改成
#         bash render-build.sh
#       Start Command 一般保持 node server.js
#
# 两个坑都踩过了：
#  1) 必须下 yt-dlp_linux（ELF 独立可执行）。不带后缀的 yt-dlp 是
#     python 脚本包，Node 镜像没有 python3，下下来跑不起来。
#  2) 装到 engine/ 而不是 bin/。bin/ 在 .gitignore 里，发布打包时
#     有概率被跳过，结果就是「构建日志里装好了，运行时说找不到」。
# ============================================================
set -uo pipefail

ENGDIR="engine"

echo "==> [1/3] 生成预压缩资源"
node build.js || echo "!! build.js 失败，继续（不压缩也能跑）"

mkdir -p bin "$ENGDIR"

echo "==> [2/3] 准备 yt-dlp（Linux 独立版，不依赖 python）"
if ./"$ENGDIR"/yt-dlp --version >/dev/null 2>&1; then
  echo "   已存在: $(./"$ENGDIR"/yt-dlp --version)"
else
  rm -f "$ENGDIR"/yt-dlp
  URLS=(
    "https://github.com/yt-dlp/yt-dlp/releases/latest/download/yt-dlp_linux"
    "https://ghproxy.net/https://github.com/yt-dlp/yt-dlp/releases/latest/download/yt-dlp_linux"
    "https://gh-proxy.com/https://github.com/yt-dlp/yt-dlp/releases/latest/download/yt-dlp_linux"
  )
  OK=0
  for u in "${URLS[@]}"; do
    echo "   下载: $u"
    rm -f "$ENGDIR"/yt-dlp
    if curl -fL --retry 2 --retry-delay 2 --connect-timeout 25 --max-time 900 -o "$ENGDIR"/yt-dlp "$u"; then
      MAGIC=$(head -c 4 "$ENGDIR"/yt-dlp | od -An -tx1 | tr -d ' \n')
      if [ "$MAGIC" = "7f454c46" ]; then
        chmod +x "$ENGDIR"/yt-dlp
        if ./"$ENGDIR"/yt-dlp --version >/dev/null 2>&1; then
          echo "   OK: $(./"$ENGDIR"/yt-dlp --version)"
          OK=1
          break
        fi
        echo "   是 ELF 但跑不起来（可能缺依赖），换源"
      else
        echo "   下到的不是可执行文件（$MAGIC），丢弃换源"
      fi
    fi
  done

  # 退路：独立版全挂但机器上恰好有 python3，就用 python 脚本版
  if [ "$OK" = "0" ] && command -v python3 >/dev/null 2>&1; then
    echo "   退路：检测到 python3，改用脚本版"
    for u in "${URLS[@]/yt-dlp_linux/yt-dlp}"; do
      rm -f "$ENGDIR"/yt-dlp
      if curl -fL --retry 2 --connect-timeout 25 --max-time 600 -o "$ENGDIR"/yt-dlp "$u"; then
        chmod +x "$ENGDIR"/yt-dlp
        if ./"$ENGDIR"/yt-dlp --version >/dev/null 2>&1; then
          echo "   OK: $(./"$ENGDIR"/yt-dlp --version)"
          OK=1
          break
        fi
      fi
    done
  fi

  if [ "$OK" = "1" ]; then
    echo "YTDLP_OK" > "$ENGDIR"/.ytdlp-status
  else
    echo "YTDLP_MISSING" > "$ENGDIR"/.ytdlp-status
    echo "!! yt-dlp 没装成功：三个下载源都不通或被拦，线上「链接下载/点播」会提示不可用"
  fi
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
    echo "   下载: $u"
    if curl -fL --retry 2 --retry-delay 2 --connect-timeout 25 --max-time 900 -o /tmp/ff.tar.xz "$u"; then
      rm -rf /tmp/ffx && mkdir -p /tmp/ffx
      if tar -xJf /tmp/ff.tar.xz -C /tmp/ffx 2>/dev/null; then
        FF_BIN=$(find /tmp/ffx -type f -name ffmpeg 2>/dev/null | head -n1)
        FP_BIN=$(find /tmp/ffx -type f -name ffprobe 2>/dev/null | head -n1)
        if [ -n "${FF_BIN:-}" ]; then
          cp "$FF_BIN" "$ENGDIR"/ffmpeg && chmod +x "$ENGDIR"/ffmpeg
          if [ -n "${FP_BIN:-}" ]; then cp "$FP_BIN" "$ENGDIR"/ffprobe && chmod +x "$ENGDIR"/ffprobe; fi
          echo "   OK: $(./"$ENGDIR"/ffmpeg -version 2>/dev/null | head -n1)"
          echo "   注意：ffmpeg 落在 ./$ENGDIR，Start Command 要写成"
          echo "         PATH=\$PATH:./$ENGDIR node server.js"
          FF_OK=1
          break
        fi
      fi
    fi
  done
  [ "$FF_OK" = "1" ] || echo "!! ffmpeg 没装成功，B 站这类分离音轨的站点会没声音"
fi

echo "==> 收尾"
ls -lh "$ENGDIR" 2>/dev/null || true
if [ -x "$ENGDIR"/yt-dlp ]; then
  echo "引擎自检: $(./"$ENGDIR"/yt-dlp --version 2>&1 | head -n1)"
else
  echo "引擎自检: 没有可执行的 $ENGDIR/yt-dlp"
fi
echo "构建完成"