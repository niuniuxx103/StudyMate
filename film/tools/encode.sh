#!/bin/bash
# 把分段的帧序列编码成碎段 → 无损拼接 → 混入程序化配乐
# 用法: bash tools/encode.sh main out/framesA out/framesB out/framesC
set -e
cd "$(dirname "$0")/.."
MODE=${1:-main}
shift
LIST=$(mktemp)
i=0
for d in "$@"; do
  i=$((i+1))
  n=$(ls "$d" | wc -l)
  echo "→ 段 $i: $d ($n 帧)"
  ffmpeg -v error -y -framerate 60 -i "$d/%05d.jpg" \
    -c:v libx264 -preset slow -crf 17 -pix_fmt yuv420p -profile:v high -level 4.2 \
    -x264-params "keyint=120:min-keyint=60:ref=4" \
    "out/seg-$MODE-$i.mp4"
  echo "file '$PWD/out/seg-$MODE-$i.mp4'" >> "$LIST"
done

ffmpeg -v error -y -f concat -safe 0 -i "$LIST" -c copy "out/video-$MODE.mp4"

if [ "$MODE" = "main" ]; then AUDIO=out/audio-main.wav; else AUDIO=out/audio-short.wav; fi

ffmpeg -v error -y -i "out/video-$MODE.mp4" -i "$AUDIO" \
  -filter_complex "[1:a]acompressor=threshold=0.05:ratio=3.2:attack=6:release=260:makeup=2.2,loudnorm=I=-16:TP=-1.5:LRA=10,aresample=48000[a]" \
  -map 0:v -map "[a]" -c:v copy -c:a aac -b:a 192k -ar 48000 -shortest \
  "out/StudyMate-$MODE-1080p.mp4"

rm -f "$LIST"
ffprobe -v error -show_entries format=duration,size -show_entries stream=codec_name,width,height,r_frame_rate \
  -of default=nw=1 "out/StudyMate-$MODE-1080p.mp4"
