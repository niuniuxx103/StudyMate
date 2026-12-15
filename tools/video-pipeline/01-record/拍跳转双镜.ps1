# 录 S3 跳转双镜：A=应用里点时间码；B=播放器跳到那一秒
$ErrorActionPreference = 'Stop'
$rec = 'D:\伴学\tools\video-pipeline\01-record'
$outDir = 'D:\伴学\release\video\raw\takes'

# A 镜：应用里点时间码
@'
uShot 'hold'
uWait 3000
uMove -x 1284 -y 658 -ms 700
uWait 500
uShot 'click-timecode'
uClick 1284 658
uWait 900
'@ | Set-Content (Join-Path $rec 'plan-S3j.ps1') -Encoding utf8
Push-Location $rec
& '.\拍.ps1' -Name S3j-A-点时间码 -Plan (Join-Path $rec 'plan-S3j.ps1')
Pop-Location

# B 镜：播放器跟着跳过去
Add-Type @"
using System;using System.Text;using System.Runtime.InteropServices;
public class B5 { [DllImport("user32.dll")] public static extern bool SetWindowPos(IntPtr h,IntPtr a,int x,int y,int w,int hh,uint f);
 [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr h,int c); }
"@
$bili = [IntPtr]67744
[void][B5]::ShowWindow($bili, 9)
Start-Sleep -Milliseconds 500
[void][B5]::SetWindowPos($bili, (New-Object IntPtr(-1)), 20, 91, 2440, 1373, 0x40)
Start-Sleep -Milliseconds 1200

$out = Join-Path $outDir 'S3j-B-播放器跳转.mkv'
$ff = (Get-Command ffmpeg).Source
$a = @('-y','-loglevel','warning',
 '-f','gdigrab','-framerate','60','-use_wallclock_as_timestamps','1','-draw_mouse','1',
 '-offset_x','30','-offset_y','143','-video_size','2440x1373','-i','desktop',
 '-t','7','-vf','scale=1920:1080:flags=lanczos,fps=60','-fps_mode','cfr',
 '-c:v','h264_nvenc','-preset','p4','-rc','constqp','-qp','18','-pix_fmt','yuv420p','-g','120','-an',
 '-f','matroska',$out)
& $ff @a
"B 镜 $out $([math]::Round((Get-Item $out).Length/1MB,2))MB"
ffprobe -v error -show_entries format=duration -of default=nw=1:nk=1 $out
