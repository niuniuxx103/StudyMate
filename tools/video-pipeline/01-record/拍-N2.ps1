. 'D:\伴学\tools\video-pipeline\01-record\ctx.ps1'

# 光标挪到右上角，别入画
[void][CX]::SetCursorPos(2500, 120)
Start-Sleep -Milliseconds 900

Start-Rec 'N2-播放器停在538'
Start-Sleep -Milliseconds 5200
Stop-Rec
Shot 'n2'