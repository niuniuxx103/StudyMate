# 墨墨运行时资产（不要随手清理）

`momo-actor.ts` 直接以 `?url` 引用本目录的文件，构建时才决定路径。删任何一个都会在渲染层炸掉或退化。

| 文件 | 谁在用 | 删掉会怎样 |
| --- | --- | --- |
| `MoMo_v2_2mat_sub_mc.glb` | **legacy 模式的唯一模型**，也是带贴图 GLB 加载失败时的兜底 | legacy 桌宠直接白模/空模；v2 的降级链断掉一条。它几何与 v3 基线逐点一致（v4 起手部细分，legacy 会跟着手部略变），也不依赖 KTX2 解码器，**不是历史遗留** |
| `MoMo_v4_2mat_toon.glb` | v4 默认模型（5 个材质名不变；Body 删 3 个零面积 + 9 个反向碎面并修法线，Hand 细分 + Taubin 平滑 + 平滑法线场；仍内嵌 KTX2 副本，解析前会被摘掉） | v4 退回 legacy GLB + 外部 PNG 贴图 |
| `v3/albedo_2k.ktx2` | v3 albedo 主路径（272 KB，ETC1S） | 退到 PNG 兜底，体积多约 560 KB |
| `v3/albedo_2k.png` | albedo 兜底（KTX2 解码失败 / 转码器不可用时） | KTX2 失败就只剩纯程序化着色 |
| `v3/ao_1k.png` | AO（已合成进 albedo，仅无 albedo 时单独使用） | 程序化兜底少一层暗部层次 |
| `face*_nomouth.png` / `mouth_atlas.png` / `face_v2.json` / `mouth.json` | 运行时叠加的眼睛与嘴型 | 五官消失或错位 |
| `faces/v4/b/`、`faces/v4/c/` | 眼睛增强贴图 B/C 两档（各 7 张，与同名 `face*_nomouth.png` 同尺寸同命名；由 `tools/momo/eye-enhance.py` 在原图 RGB 上增量生成，**alpha 与原图逐字节相同**）。默认渲染用 B，A 档直接用根目录原图 | 眼睛退回原版（等于 A 档），且 `setEyeLevel('B'/'C')` 会拿不到贴图 |
| `faces/v5/d/`、`faces/v5/e/` | 眼睛材质重绘 D/E 两档（各 7 张，同名同尺寸；由 `tools/momo/eye-remat.py` 生成：保留 alpha / 剪影 / 睫毛笔触 / 瞳孔位置，只在眼内腔重画虹膜、瞳孔、高光、眼睑投影与睫毛根 AO。**alpha 与原图逐字节相同**）。**已否决**：写实虹膜让墨墨掉进恐怖谷，资产留作对照，不再默认 | 只影响 `?eye=d|e` 对照，主路径不受影响 |
| `faces/` | 表情层源文件 | 表情相关的核对脚本失效 |

- 眼睛档位：`momo-actor.ts` 的 `MomoEyeLevel = 'A' | 'B' | 'C' | 'D' | 'E' | 'F' | 'G' | 'H'`，默认 `G`。A~E 只换脸层贴图；**F/G/H 是可爱档，共用 A 的原图贴图**，贴图零改动（alpha 逐字节相同、剪影 IoU=1、睫毛与瞳孔不动），只在着色器里按眼框归一化坐标叠加：瞳孔下半透光、旁边一颗小高光、上眼睑投影、睫毛根加深、卧蚕微光、湿润光晕，并把金色提饱满一档。弯眼笑（6/9）、困倦半闭（7）、星星眼（8）不参与叠加（`uCuteOn=0`），与 A 逐像素一致。
- D/E 的材质画在贴图里，着色器按 `uEyeMat=0` 退火（不再叠固定金虹膜），只用 `uEyeLift` 给暖色像素补一点自发光——这条路径保留但不默认。
- 调参页切换：`molab.html?avatar=momo&mode=v2&eye=a|b|c|d|e|f|g|h`（默认 g）。
- 降级模型 `MoMo_v4_lite_hand1.glb`（手部只细分 1 级，580 三角）不入库，按需从 v3 源 GLB（Release `assets-v1`）用 `tools/momo/fix-geometry.py --hand-levels 1` 生成，SHA256 见 `docs/momo-v4/SHA256SUMS`。

- 基线与回滚：`tag momo-baseline-20261216` + `tools/momo/verify-baseline.py`（对照 zip 与清单校验 SHA256）。
- 换模型 / 换贴图的验收口径见 `docs/momo-v2/review.html`，重跑 `npm run bench:momo` 复核轮廓 IoU 与 legacy 回归。
- `apps/desktop/src/renderer/public/basis/`（basis 转码器）与 `apps/web/public/basis/` 是同一份 JS+WASM，改一处要同步另一处。
