. 'D:\伴学\tools\video-pipeline\01-record\ctx.ps1'
Init-App | Out-Null
Start-Sleep -Milliseconds 500

# 光标先停在空白处，避免起录第一帧就是 I 型光标
[void][CX]::SetCursorPos((SX 500), (SY 300))
Start-Sleep -Milliseconds 400

Start-Rec 'N1-点时间码'

# 起手静止
Start-Sleep -Milliseconds 1600

# 光标移到 chip「53:48」上，悬停
Hover 793 613 700
Start-Sleep -Milliseconds 1400

# 单击（这一下会 openExternal 打开浏览器并置前）
Go 793 613 120
Start-Sleep -Milliseconds 1400

# 让浏览器把加载过程走完（这段后期剪掉）
Start-Sleep -Milliseconds 6500

# 切回应用，答案还在
Focus-App | Out-Null
Start-Sleep -Milliseconds 600
[void][CX]::SetCursorPos((SX 500), (SY 300))
Start-Sleep -Milliseconds 2000

Stop-Rec
Shot 'n1'