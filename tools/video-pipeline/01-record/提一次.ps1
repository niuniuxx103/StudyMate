. 'D:\伴学\tools\video-pipeline\01-record\ctx.ps1'
Init-App | Out-Null
Start-Sleep -Milliseconds 600

# 进对话页（导航 对话 126）
Go 60 126 300
Start-Sleep -Milliseconds 800

# 点输入框并输入问题
Go 1100 890 400
Start-Sleep -Milliseconds 400
TypeText '这一页为什么用双向广搜，而不是单向 BFS？' 400
Start-Sleep -Milliseconds 300
Enter

# 等答案生成（模型 + 流式）
Start-Sleep -Seconds 22
Shot 'ans1'