# 墨墨运行时资产（不要随手清理）

`momo-actor.ts` 直接以 `?url` 引用本目录的文件，构建时才决定路径。删任何一个都会在渲染层炸掉或退化。

| 文件 | 谁在用 | 删掉会怎样 |
| --- | --- | --- |
| `MoMo_v2_2mat_sub_mc.glb` | **legacy 模式的唯一模型**，也是带贴图 GLB 加载失败时的兜底 | legacy 桌宠直接白模/空模；v2 的降级链断掉一条。它几何与 v3 基线逐点一致（v4 起手部细分，legacy 会跟着手部略变），也不依赖 KTX2 解码器，**不是历史遗留** |
| `MoMo_v5_2mat_toon.glb` | v5 默认模型（5 个材质名不变；在 v4 几何上把 Body 的 42 处双法线按位置焊接、法线场平滑 8 轮，位置/UV/索引/顶点色逐字节不变；Hand 细分 + Taubin 平滑；仍内嵌 KTX2 副本，解析前会被摘掉） | v5 退回 legacy GLB + 外部 PNG 贴图 |
| `v3/albedo_2k.ktx2` | v3 albedo 主路径（272 KB，ETC1S） | 退到 PNG 兜底，体积多约 560 KB |
| `v3/albedo_2k.png` | albedo 兜底（KTX2 解码失败 / 转码器不可用时） | KTX2 失败就只剩纯程序化着色 |
| `v3/ao_1k.png` | AO（已合成进 albedo，仅无 albedo 时单独使用） | 程序化兜底少一层暗部层次 |
| `face*_nomouth.png` / `mouth_atlas.png` / `face_v2.json` / `mouth.json` | 运行时叠加的眼睛与嘴型 | 五官消失或错位 |
| `faces/` | 表情层源文件 | 表情相关的核对脚本失效 |

- 身体着色档：`momo-actor.ts` 的 `MomoBodyLevel = 'A' | 'B' | 'C'`，**默认 `B`（轻度去杂）**，`?body=a|c` 可切。三档只改四个着色常量（toon 过渡宽度 / 程序化噪声 / 星点亮度 / 手写高光权重），几何、材质槽、UV、锚点、剪影一律不动；A 与 v4 数值完全一致，用作回归基准。
- 调参页切换：`molab.html?avatar=momo&mode=v2&body=a|b|c`（默认 `b`）。
- 基线与回滚：`tag momo-baseline-20261216` + `tools/momo/verify-baseline.py`（对照 zip 与清单校验 SHA256）。
- 换模型 / 换贴图的验收口径见 `docs/momo-v2/review.html`，重跑 `npm run bench:momo` 复核轮廓 IoU 与 legacy 回归。
- `apps/desktop/src/renderer/public/basis/`（basis 转码器）与 `apps/web/public/basis/` 是同一份 JS+WASM，改一处要同步另一处。
