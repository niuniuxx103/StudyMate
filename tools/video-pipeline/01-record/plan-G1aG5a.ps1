# G1a + G5a：资料页滚动 → 停在未生成行 → 点生成资料 → 等产出
Wait 2200
Hover 640 470 600                            # 停在 063 行（笔记未生成）
Wait 1200
WheelN 3                                     # 慢滚一屏（镜1）
Wait 2800
Hover 700 620 500
WheelN 1
Wait 2500
WheelN -4                                    # 滚回顶部
Wait 2600
Hover 900 425 600                            # 063 行
Wait 1200
Go 1653 425                                  # 生成资料
Wait 4000
Hover 1000 300 300                           # 鼠标移开，留进度环
Wait 16000
Hover 1740 1050 400
Wait 2200
