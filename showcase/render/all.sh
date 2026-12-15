#!/usr/bin/env bash
# 依次渲染剩余模块；单个失败不影响后续
set -u
cd "$(dirname "$0")/.."
FPS="${FPS:-24}"

run() {
  local mod="$1" mode="$2"
  local target="out/${mod}-${mode}.$([ "$mode" = transparent ] && echo webm || echo mp4)"
  if [ -f "$target" ]; then
    echo "skip $target (exists)"
    return
  fi
  echo "=== $(date +%H:%M:%S) render $mod/$mode ==="
  node render/render.mjs --module="$mod" --mode="$mode" --fps="$FPS" --url="http://127.0.0.1:5274/" || echo "FAILED $mod/$mode"
}

run pet full
run hero full
run floats transparent
# run pet transparent  # 按需再生成
echo "=== $(date +%H:%M:%S) all done ==="
