# PR：墨墨 3D 资产 P0 表情链路 + P1 源工程重建

分支：`feat/momo-assets-p0p1` ← `main`（基线 `9484af3` / v0.6.43）
标签：`momo-baseline-20261216`（annotated，已本地创建）

## 改了什么

### 备份（tag + Release 附件 + 清单 + 回滚验证）

- 打 annotated tag `momo-baseline-20261216`（「墨墨 3D 运行时资产基线，v0.6.43」）。
- 新增 `tools/momo/pack-baseline.py`：从 tag 读 blob 字节，产出确定性 zip（固定时间戳）＋ JSON/MD 清单（路径/字节/SHA256/git blob）。
- 新增 `tools/momo/verify-baseline.py`：把 zip 当外部下载物重新解包，逐文件三重比对（zip / 清单 / tag blob），并在临时克隆里演示 `git checkout <tag> -- <资产目录>` 逐字节还原。
- 产物：`release/momo-runtime-baseline-v0.6.43.zip`（661,432 B，SHA256 `207ef258…`，13 个文件 / 900,586 B）、`docs/momo/momo-runtime-baseline-v0.6.43.{json,md}`。

### P0 表情链路

- `tools/momo/faces/compose-mouths.py`：按 `mouth.json` + `face_v2.json` 的运行时规则把嘴型合成到无嘴层，产出 `apps/desktop/resources/brand/momo/faces/v2/face3..9.png` 作为设计对照源，并输出逐张合成误差。
- `tools/momo/faces/ab-face6-face8.py`：face6/face8 线上版 vs 源集包内版取证 —— **alpha 通道完全一致、RGB 只差墨色归一化**，结论「以线上版为准」，不改文件。
- `tools/momo/faces/verify-faces.py`：7 张无嘴脸层对 `face_v2.json` 的坐标校验（画布、左右眼框 vs eyesAlpha/eyesNorm/eyesInk、墨色归一化、`src`/`srcNoMouth` 路径可解析）。
- `face_v2.json`：只改链接 —— `srcNoMouth` 从死链 `faces/v2/faceN_nomouth.png` 改为实际文件 `faceN_nomouth.png`；`src` 指向本次补齐的对照源。**坐标基准（eyesNorm / eyesAlpha / eyesInk / mouthNorm / mouthCenter / mouthSize / midNorm / sepNorm / w / h）一个字节没动。**
- 报告：`docs/momo/faces-v2-compose-report.json`、`docs/momo/face6-face8-decision.json`、`docs/momo/faces-verify-report.json`；对比图在 `docs/momo/preview/`。

### P1 源工程重建

- `tools/momo/blender/{inspect_glb,uv_stats,dump_uv,rebuild_source,compare_glb}.py` + `tools/momo/uv/analyze-uv.py`：导入 → 统一命名（`MoMo_v2`）→ 5 个槽重展 UV（smart project + 分区图集）→ 存 .blend → 导出 GLB → 重导入自检。
- 自检全绿：三角 7,294 不变、材质槽 5 个顺序命名不变、唯一位置 3,669 前后一致（逐点最大偏差 0.0）、单 UV set、顶点色 `Color` 保留；UV 重叠 0–1.29%，越界 0，零面积 0。
- 交付物（不入库，走 Release / 本地）：`release/momo-uv/MoMo_v2_source.blend`、`release/momo-uv/MoMo_v2_2mat_uv.glb`（411,420 B，SHA256 `f5abeec6…`）。
- 约定文档：`docs/momo/UV与材质约定.md`。

## 没做什么（等评审）

- **没有替换线上资源**：`MoMo_v2_2mat_sub_mc.glb`、7 张脸图都还是基线字节。换 GLB 是评审后一行 `cp`。
- **没有改 `eyesAlpha`**：实测 face6/7/8/9 与眼位差 7–30px，建议值已写进 `faces-verify-report.json`，但改它会动 gold/ring 观感，按纪律留给评审。

## 需要 Reviewer 重点看

1. `face_v2.json` 只改 7 行路径，坐标零改动（`git diff` 即可确认）。
2. P0 的两条审计结论被实测推翻：face3/4/5 并未缺失（且与 eyesAlpha 偏差 ≤0.7px）、p3/gen 眼笔触其实是 6/7/8 的源；包里 face9 与线上逐字节相同。详见交付说明第 2.1 节。
3. 候选 GLB 顶点数 6,476 → 8,226 是 UV 接缝分裂（位置集合不变），不是几何变更。

## 自测

```
npm run typecheck   ✅
npm run build:web   ✅
npm run build       ✅
npm run check:web   ✅ 全部通过
python3 tools/momo/verify-baseline.py   ✅ PASS
python3 tools/momo/faces/verify-faces.py ✅ FAIL 0（4 条 WARN 为 eyesAlpha 偏差，见上）
blender -b --python tools/momo/blender/rebuild_source.py …  ✅ pass:true
```

---

## P2（分支 `feat/momo-toon-texture`，基于本分支）

* 顶点色（`vSeam`/`vShadow` 遮罩）→ 2K albedo，按 5 个材质槽分区烘进同一张 UV 图集；
  分材质平均 ΔE00 = 0.293 / 0.518 / 0 / 0 / 0，全部 ≤ 2，热力图 `docs/momo/preview/toon-texture-board.png`。
* 手绘细节四层（腮红 / 布面褶皱 / 书脊中缝阴影 / 金环金属渐变），分层 PNG 源可单独调。
* 1K AO（Cycles）抬底后压进 albedo 暗部，AO 原图单独交付。
* `MoMo_v2_2mat_toon.glb`：565,912 B，5 槽同名同序、UV 与顶点逐点不变
  （`compare_glb.py` maxDeviation 0.0；逐 primitive 属性原始字节 all same）。
* **需要前端配合**：`momo-actor.ts` 目前用自定义 shader / 重建材质，贴图不会自动生效；
  KTX2 还需要 `KTX2Loader` + basis transcoder。接入点见 `docs/momo/贴图烘焙-说明.md` 第 7 节。
* 线上资源仍未替换。
