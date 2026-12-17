# 墨墨 3D 运行时资产基线 v0.6.43

- tag：`momo-baseline-20261216`
- 源提交：`9484af309e0635a7ad03ecd617372cdf2ad80ff9`
- 目录：`apps/desktop/resources/brand/momo/`
- 文件数：13，合计 900586 字节
- 附件：`momo-runtime-baseline-v0.6.43.zip`（661432 字节，SHA256 `207ef258078408a2624a6a0a6b0594c17f1fb9514d1a227e95dd2c706891d1c8`）

## 逐文件清单

| 文件名 | 字节数 | SHA256 |
| --- | ---: | --- |
| `MoMo_v2_2mat_sub_mc.glb` | 334412 | `6181eae7a95d5136ae082fcd01704d8622b9e6c646c16f0894502c83714c101a` |
| `avatar-q-256.png` | 47268 | `3efcdd7e758946dc99346b11f5dcefcb04e59d120476fa38ba418141e2920189` |
| `avatar-q-512.png` | 157091 | `0dce9db0de290894d550bb2b8fabc8029a79bfb654c37693d0589dacf696a63a` |
| `face3_nomouth.png` | 31110 | `07224310f85ca0293087cac17ed7d00bd8693a11516950fc5a55d87073e9a327` |
| `face4_nomouth.png` | 25807 | `6e518896c9ee42e6dd403ef9285e2bdc97832e7f8bedfdbe1d9042f551f246f6` |
| `face5_nomouth.png` | 30487 | `2433dea563667590349a74d2a7c925658ea1561edfeb60535e576f27bb31ef0d` |
| `face6_nomouth.png` | 4206 | `509967c204fbc907cad303bbde4325a3a48fdc0913124e01e9879dccc0b6530e` |
| `face7_nomouth.png` | 26998 | `83744061649f2d183ba9ee32feae1c20c250e27013111e028281b6b08033b31b` |
| `face8_nomouth.png` | 21559 | `ffa96716251b41cdc8cf912f5bd10b06f798adf5a38fe0499e004b8cf5ed4e26` |
| `face9_nomouth.png` | 7480 | `bd5af9316f5be5ffe207cc2055e529b79fa2213ea22fca0559a258dbb4600361` |
| `face_v2.json` | 7957 | `9ff93b0f706b5f37b4f38a41a829976453ca6ff92e97e40cc60ed5b5aefb55d9` |
| `mouth.json` | 689 | `bb61e37d324368b704a52079ecc2beeae2303639068f92acaeeaa2d7d679e12c` |
| `mouth_atlas.png` | 205522 | `dd879b394fdd0fe15bb85b5298d02b4b94378a2e91d1af0851726923df5c4106` |

## 用途

表情叠加层（`momo-actor.ts`）在运行时按 `face_v2.json` 的 eyesNorm / mouthNorm / mouthCenter / mouthSize
把无嘴脸图与 `mouth_atlas.png` 的嘴型格叠到 GLB 上。本包是 v0.6.43 线上运行时资源的冻结副本，
用于 P0/P1 改动前后比对与回滚；解包结构保留仓库相对路径，直接解到仓库根即可还原。

## 回滚

```bash
unzip -o momo-runtime-baseline-v0.6.43.zip -d <仓库根>
git checkout momo-baseline-20261216 -- apps/desktop/resources/brand/momo
```

两份操作等价：zip 内的字节与 tag 指向的 blob 完全一致（见下方自检输出）。
