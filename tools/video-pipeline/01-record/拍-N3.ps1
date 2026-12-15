. 'D:\伴学\tools\video-pipeline\01-record\ctx.ps1'

Init-App | Out-Null
Start-Sleep -Milliseconds 500
Go 60 126 300
Start-Sleep -Milliseconds 500

Start-Rec 'N3-课程资料未覆盖'
Start-Sleep -Milliseconds 2000

Go 1200 950 400
Start-Sleep -Milliseconds 300
TypeText '这节课老师说过他平时用哪个 IDE 写代码吗？' 350
Start-Sleep -Milliseconds 600
Enter

Start-Sleep -Seconds 22
Shot 'n3_a'
Start-Sleep -Milliseconds 2500
Stop-Rec