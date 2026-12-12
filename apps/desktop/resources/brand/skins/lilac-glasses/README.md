# 伪 3D 桌宠资源说明

由 `tools/make-pet3d.py` 生成，源图 `apps\desktop\resources\brand\skins\lilac-glasses\source.jpg`，SHA256 `6a416d126bdf7ac45688735e110f353e4fad72eebcf3e4a9ea4fb0549a4b9f11`。
底色 `#EFF0FF`；抠像只做确定性解混（去色溢出 + 收缩 1px + 羽化），没有生成式补图。

## 图层（从后到前）

| 图层 | 内容 | 视差深度 | 用途 |
| --- | --- | --- | --- |
| shadow | 接触投影 | 0 | 压在桌面上的阴影，单独一层方便随窗口移动 |
| glow | 白色柔光 | 0.35 | 低频，呼吸时轻微放大 |
| dots | 白色点阵 | 0.8 | 可作为粒子层漂浮 |
| strokes | 薄荷绿弧线/短线 | 0.8 | 与点阵反向轻微漂移 |
| stars | 黄芯绿边星星 | 1.0 | 独立漂浮/闪烁 |
| extrude | 本体底部厚度挤出 | 0.35 | 制造离开桌面的厚度，随本体轻微位移 |
| body | 本体（含内阴影、轮廓光、体积投影） | 0.45 | 主体 |
| glint | 眼镜红框上左高光 | 1.5 | 微视差，制造镜片厚度 |

## 应用资源

本次未配置 `app_out`，只输出样张与 layers/。

## 动画参数

- 呼吸：`scale 1.0 → 1.006`，`translateY -0.5px`，
  `3200ms ease-in-out` 无限循环，`transform-origin: 50% 78%`。
- 鼠标视差：以宠物中心为原点，归一化鼠标位移 `nx, ny ∈ [-1,1]`，
  `translate = -nx * 2.4px * depth`（背景层反向），本体与眼镜高光取正深度。
  上限 2.4px，平滑 140ms，避免抖动。
- `prefers-reduced-motion` 下关闭呼吸与视差。

## 换角色步骤

1. 把新图放到 `apps/desktop/resources/brand/`，复制 `tools/pet3d-frog.json` 改为新配置。
2. 必调参数：`source`、`bg`（`auto` 或显式 `#RRGGBB`）、`body_seed`（角色本体中心）、
   `solid_threshold`（前景/底色分离）、`body_min_area`（排除装饰大色块）、
   `decor_threshold`、`white_floor`（白噪底）、`glow_sigma` / `glow_blur2`（柔光尺度）、
   `dots_radius`（点阵结构元半径）。
3. 跑脚本，先看 `_debug/body-alpha.png` 与 `_debug/decor-flat.png`：
   - 本体蒙版有缺口 → 调小 `solid_threshold` 或移动 `body_seed`；
   - 装饰被吃进本体 → 调大 `body_min_area` / `solid_threshold`；
   - 点阵被当成柔光 → 调大 `dots_radius` 或 `white_min_alpha`。
4. 看 `cutout-check-*.png`（深/浅分屏）确认没有底色边；有边则调大 `shrink_px`。
5. 看 `compare-120*.png` 挑强度；五官/线条被调色影响时降低 `protect_dark` 权重
   （`grade()` 内 `smoothstep(lum, 0.10, 0.34)`）。
6. 人工确认：装饰是否齐全、眼镜/五官是否变形、缩到 32px 是否还认得出、透明底是否有白边。
