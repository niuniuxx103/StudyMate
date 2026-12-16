# 墨墨 GLB · UV 与材质约定

适用：`MoMo_v2_2mat_sub_mc.glb` 及其源工程（`release/momo-uv/MoMo_v2_source.blend`）。
本文是「源工程 → 导出 GLB → 渲染层」之间必须守住的约定，改模前先看完。

## 1. 对象与材质

* 一个 mesh 对象，命名 `MoMo_v2`，网格同名，单位变换（loc 0 / rot 0 / scale 1），无父子层级、无修改器。
* 5 个材质槽，**顺序与命名固定**，`momo-actor.ts` 按材质名分支：

| 槽 | 用途 | 运行时处理 |
| --- | --- | --- |
| `Body` | 身体（球体主体） | `bodyMaterial()` 程序化墨色着色 + 逐顶点形变 |
| `Hand` | 手（贴在身体侧面） | 同上，`isHand` 分支用另一套配色/边缘处理 |
| `Book` | 笔记本页芯 | 普通 PBR，运行时重新定色（纸色） |
| `BookCover` | 封面 | 普通 PBR，运行时重新定色 |
| `BookGold` | 封面金环 | 普通 PBR，`metalness=1` |

改材质名的后果是渲染层直接走错分支（`BookInk` 是历史遗留分支，本模型没有这个槽，不要新增）。

## 2. UV

* **单一 UV set，名字 `UVMap`**，不得新增第二套（glTF 也只导出第一套）。
* 5 个材质共用一张 UV 图集空间，但**各自占一个矩形分区，互不压盖**（矩形按面数占比分）：

| 槽 | 分区 rect（u0, v0, u1, v1） | 说明 |
| --- | --- | --- |
| `Body` | 0.000, 0.000, 0.780, 0.780 | 左下近方形；球体分岛后铺进去 |
| `Book` | 0.000, 0.780, 0.780, 1.000 | 顶部横条；多层叠页各自成岛 |
| `BookCover` | 0.780, 0.000, 1.000, 0.538 | 右列上段 |
| `BookGold` | 0.780, 0.538, 1.000, 0.894 | 右列中段；细长环带，岛窄长是正常的 |
| `Hand` | 0.780, 0.894, 1.000, 1.000 | 右列下段，面积最小 |

* 岛间距（island margin）0.01，导出后 UV 必须 **0–1 内、无越界**。
* 展法：Blender `UV > Smart UV Project`（`angle_limit=89°`、`island_margin=0.01`、`correct_aspect=True`），
  再按上表等比装进分区。理由：手部有凹陷、书页是多层叠片，方向投影（球面/盒式）必然自重叠；
  Smart UV Project 先按法线聚类分岛再排布，实测把重叠从 21% / 71% 压到 0.02% 以内。
* 当前体检值（`tools/momo/uv/analyze-uv.py`，1024² 栅格）：Body 重叠 0.02%、Hand 1.29%（岛边界接触像素）、
  其余三个槽 0；零面积三角 0；越界 0。
* 贴图规划：线上 `MoMo_v2_2mat_sub_mc.glb` **没有任何贴图**，颜色 100% 由着色器按位置/顶点色算。
  P2 已按这张分区图集烘出一张 2048×2048 albedo（5 槽共用、KTX2 ETC1S），见
  `docs/momo/贴图烘焙-说明.md`；UV 不需要重排，也不要给单个材质单独再出一张图。

## 3. 顶点色

* 一个颜色属性 `Color`（glTF `COLOR_0`），承载两个通道，着色器里读作：
  * `color.r` → `vSeam`（身体与手的接缝遮罩，0=接缝，1=远离接缝）；
  * `color.g` → `vShadow`（接触阴影强度）。
* 导出必须带顶点色：`export_vertex_color='ACTIVE'`，否则 `bodyMaterial` 的接缝/阴影整套失效。
* 改模时**不要动顶点色数值**，它和形变权重、手部贴边是一起调出来的。

## 4. 坐标与朝向

* Blender 里 Z 轴向上，导出 `export_yup=True`（glTF 标准 Y-up）。渲染层不再做旋转补偿。
* 整模高度 1.0（bbox z 0.0002–1.0001），`momo-actor.ts` 里 `bodyGroup.position.y = -0.5` 把它落到球心原点，
  `BALL_PX = 117` 决定 1 世界单位 = 117 CSS px。改高度会连带改脸层贴合，别动。
* 脸层与嘴不在模型里，是渲染层用 `face_v2.json` 的 `eyesNorm / mouthCenter` 贴上去的，
  所以**改身体几何后要重跑一次脸层贴合检查**（`tools/momo/faces/verify-faces.py` 只管 2D 坐标，3D 贴合得看 `seamDebug()` 或抓帧）。

## 5. 导出（脚本化，别手点）

```bash
blender -b --factory-startup --python tools/momo/blender/rebuild_source.py -- \
  --glb apps/desktop/resources/brand/momo/MoMo_v2_2mat_sub_mc.glb \
  --blend-out release/momo-uv/MoMo_v2_source.blend \
  --glb-out   release/momo-uv/MoMo_v2_2mat_uv.glb \
  --report    docs/momo/uv/rebuild-report.json
```

导出参数（写死在脚本里，改之前先想清楚）：`GLB`、`export_texcoords/normals=True`、`export_vertex_color='ACTIVE'`、
`export_apply=False`、`export_yup=True`、关相机/灯/动画/骨骼。

脚本自带 7 项 checks，任一不过就 `pass:false`：

```
trianglesEqual / materialsEqual / uniquePositionsEqual / geometryIdentical
singleUvSet / uvImproved / vertexColorKept
```

复核 UV 质量：

```bash
blender -b --factory-startup --python tools/momo/blender/dump_uv.py -- release/momo-uv/MoMo_v2_2mat_uv.glb release/momo-uv/rebuilt-uv.json
python3 tools/momo/uv/analyze-uv.py release/momo-uv/rebuilt-uv.json --report docs/momo/uv/rebuilt-report.json --board docs/momo/preview/uv-rebuilt.png
```

## 6. 版本对应

| 资产 | 版本 | 备注 |
| --- | --- | --- |
| `MoMo_v2_2mat_sub_mc.glb`（线上） | v0.6.43 基线 | 334,412 B，meshopt 压缩，SHA256 `6181eae7…`，对应 tag `momo-baseline-20261216` |
| `MoMo_v2_2mat_uv.glb`（候选） | P1 重建 | 411,420 B，未压缩，SHA256 `f5abeec6…`，等评审后才替换 |
| `MoMo_v2_2mat_toon.glb`（P2 候选） | P1 + 2K toon 贴图 | 565,912 B，KTX2 ETC1S，SHA256 `39d57fa3…`，几何与 UV 与上一行逐字节一致 |
| `MoMo_v2_source.blend`（源工程） | 同上 | 1.37 MB，不入库 |

同一条分支上不要再出现第二个「同名不同版」的 GLB；要并存就靠目录（`release/momo-uv/`）与 SHA256 区分。
