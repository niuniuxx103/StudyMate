#!/usr/bin/env python3
"""墨墨 v5 身体法线修正：位置焊接 + 法线场平滑（只改 NORMAL，不动位置/UV/索引）。

背景：v4 只对「面积占比极小的少数派法线簇」做了归一，Body 里仍有 42 个位置
保留着夹角 >20° 的双法线（其中 24 个 >90°）。这些位置在 toon 分档下表现为
腹部一块亮楔形和沿三角边的色阶跳变。

做法：
  1. weld_dominant_normals：每个位置只留一个主表面法线（面积占优簇）；
  2. smooth_normal_field：在位置焊接后的邻接图上做 8 轮法线扩散，压掉低模大面
     之间的一阶折线，让 toon 分档等值线不再沿三角边折断；
  3. 位置、索引、UV、顶点色、材质槽一个字节都不改 → 剪影 IoU 恒为 1。

用法：
  python3 tools/momo/fix-normals-v5.py \
      --glb-in apps/desktop/resources/brand/momo/MoMo_v4_2mat_toon.glb \
      --glb-out apps/desktop/resources/brand/momo/MoMo_v5_2mat_toon.glb \
      --report work/momo-body/geometry-v5.json
"""

import argparse
import hashlib
import importlib.util
import json
import os

import numpy as np

HERE = os.path.dirname(os.path.abspath(__file__))


def load_helpers():
    spec = importlib.util.spec_from_file_location('fixgeom', os.path.join(HERE, 'fix-geometry.py'))
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


def split_stats(P, N):
    """同一位置上多个法线的最大夹角分布。"""
    key = np.round(P, 5)
    uniq, inv = np.unique(key, axis=0, return_inverse=True)
    out = []
    for g in range(len(uniq)):
        idx = np.where(inv == g)[0]
        if len(idx) < 2:
            continue
        ns = N[idx] / np.maximum(np.linalg.norm(N[idx], axis=1, keepdims=True), 1e-12)
        out.append(float(np.degrees(np.arccos(np.clip(ns @ ns.T, -1, 1))).max()))
    out = np.array(out) if out else np.zeros(1)
    return {
        'dupPositions': int(len(out)),
        'over1deg': int((out > 1).sum()),
        'over20deg': int((out > 20).sum()),
        'over90deg': int((out > 90).sum()),
        'maxDeg': round(float(out.max()), 2),
    }


def field_roughness(P, N, I):
    """法线场粗糙度：每个位置的法线与「面积加权主法线」的夹角，以及二阶差分的均方根。"""
    key = np.round(P, 5)
    uniq, inv = np.unique(key, axis=0, return_inverse=True)
    T = P[I]
    fn = np.cross(T[:, 1] - T[:, 0], T[:, 2] - T[:, 0])
    area = np.linalg.norm(fn, axis=1) / 2
    fn = fn / np.maximum(np.linalg.norm(fn, axis=1, keepdims=True), 1e-12)
    acc = np.zeros((len(uniq), 3))
    for t, tri in enumerate(I):
        for v in tri:
            acc[inv[v]] += fn[t] * area[t]
    acc /= np.maximum(np.linalg.norm(acc, axis=1, keepdims=True), 1e-12)
    n = np.zeros((len(uniq), 3))
    for v in range(len(P)):
        n[inv[v]] += N[v]
    n /= np.maximum(np.linalg.norm(n, axis=1, keepdims=True), 1e-12)
    ang = np.degrees(np.arccos(np.clip((n * acc).sum(1), -1, 1)))
    # 邻接二阶差分：法线场在网格上的高频能量
    adj = [set() for _ in range(len(uniq))]
    for tri in I:
        ids = [int(inv[v]) for v in tri]
        for a, b in ((ids[0], ids[1]), (ids[1], ids[2]), (ids[2], ids[0])):
            adj[a].add(b)
            adj[b].add(a)
    lap = []
    for i, nb in enumerate(adj):
        if len(nb) < 3:
            continue
        avg = n[list(nb)].mean(0)
        avg /= max(np.linalg.norm(avg), 1e-12)
        lap.append(1 - float(np.clip(n[i] @ avg, -1, 1)))
    lap = np.array(lap)
    return {
        'vsFaceDegMean': round(float(ang.mean()), 2),
        'vsFaceDegP95': round(float(np.percentile(ang, 95)), 2),
        'normalLaplacianMean': round(float(lap.mean()), 6),
        'normalLaplacianP99': round(float(np.percentile(lap, 99)), 6),
    }


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--glb-in', required=True)
    ap.add_argument('--glb-out', required=True)
    ap.add_argument('--report', required=True)
    ap.add_argument('--smooth-iterations', type=int, default=8)
    ap.add_argument('--smooth-factor', type=float, default=0.55)
    args = ap.parse_args()

    g = load_helpers()
    js, bin_ = g.load_glb(args.glb_in)
    pr = js['meshes'][0]['primitives'][0]
    P = g.accessor_array(js, bin_, pr['attributes']['POSITION']).astype(np.float64)
    N0 = g.accessor_array(js, bin_, pr['attributes']['NORMAL']).astype(np.float64)
    I = g.accessor_array(js, bin_, pr['indices']).astype(np.int64).reshape(-1, 3)

    before_split = split_stats(P, N0)
    before_field = field_roughness(P, N0, I)

    N1 = g.weld_dominant_normals(P, I)
    N1 = g.smooth_normal_field(P, I, N1, iterations=args.smooth_iterations, factor=args.smooth_factor)

    after_split = split_stats(P, N1)
    after_field = field_roughness(P, N1, I)

    nacc = js['accessors'][pr['attributes']['NORMAL']]
    nbv = js['bufferViews'][nacc['bufferView']]
    noff = nbv.get('byteOffset', 0) + nacc.get('byteOffset', 0)
    buf = N1.astype('<f4').tobytes()
    arr = np.frombuffer(bin_, dtype=np.uint8).copy()
    arr[noff:noff + len(buf)] = np.frombuffer(buf, dtype=np.uint8)
    bin_ = bytes(arr)

    out_bytes = g.write_glb(args.glb_out, js, bin_)
    js2, _ = g.load_glb(args.glb_out)
    rep = {
        'input': args.glb_in,
        'output': args.glb_out,
        'outputBytes': out_bytes,
        'outputSha256': hashlib.sha256(open(args.glb_out, 'rb').read()).hexdigest(),
        'materials': [m.get('name') for m in js2['materials']],
        'meshCount': len(js2['meshes']),
        'primitiveCount': len(js2['meshes'][0]['primitives']),
        'triangles': int(len(I)),
        'vertices': int(len(P)),
        'positionsTouched': False,
        'splitBefore': before_split,
        'splitAfter': after_split,
        'fieldBefore': before_field,
        'fieldAfter': after_field,
        'smoothIterations': args.smooth_iterations,
        'smoothFactor': args.smooth_factor,
    }
    json.dump(rep, open(args.report, 'w', encoding='utf-8'), ensure_ascii=False, indent=2)
    print(json.dumps({k: rep[k] for k in ('outputBytes', 'triangles', 'splitBefore', 'splitAfter')}, ensure_ascii=False))
    print('field', json.dumps({'before': before_field, 'after': after_field}, ensure_ascii=False))


if __name__ == '__main__':
    main()
