. 'D:\伴学\tools\video-pipeline\01-record\ctx.ps1'

Hover 1400 950 400
Start-Sleep -Milliseconds 500

Start-Rec 'N5-半张废图扔掉'
Start-Sleep -Milliseconds 1800

Hover 1020 833 350
Start-Sleep -Milliseconds 600
Go 1020 833 250
Start-Sleep -Milliseconds 1800

Hover 600 950 300
Stop-Rec
Shot 'n5'