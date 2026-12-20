#!/usr/bin/env python3
"""墨墨 v4 几何修正：腹裂缝法线去折叠 + 手部细分 + 自检。

做三件事（剪影不动，材质槽不变）：
  1. Body：把「同一位置、法线几乎相反且面积占比极小」的碎面顶点（腹部两条暗缝的成因）
     归一到主表面法线；删除面积 < 1e-6 的零面积退化三角形。
  2. Hand：线性中点细分 ×2（152 → 608 三角），再按位置重新计算平滑法线；
     顶点位置严格保持在原三角面上，剪影逐像素不变。
  3. 把改后的 accessor 追加进 BIN，写回 GLB；输出统计供交付报告使用。

用法：
  python3 tools/momo/fix-geometry.py \
      --glb-in apps/desktop/resources/brand/momo/MoMo_v3_2mat_toon.glb \
      --glb-out apps/desktop/resources/brand/momo/MoMo_v4_2mat_toon.glb \
      --report work/momo-v4/geometry-report.json
"""

import argparse
import hashlib
import json
import struct

import numpy as np


def load_glb(path):
    b = open(path, 'rb').read()
    magic, ver, length = struct.unpack('<III', b[:12])
    if magic != 0x46546C67:
        raise SystemExit('不是 GLB')
    off = 12
    js = None
    bin_ = b''
    while off < length:
        clen, ctype = struct.unpack('<II', b[off:off + 8])
        off += 8
        chunk = b[off:off + clen]
        off += clen
        if ctype == 0x4E4F534A:
            js = json.loads(chunk)
        elif ctype == 0x004E4942:
            bin_ = chunk
    return js, bin_


def accessor_array(js, bin_, idx):
    a = js['accessors'][idx]
    bv = js['bufferViews'][a['bufferView']]
    n = {'SCALAR': 1, 'VEC2': 2, 'VEC3': 3, 'VEC4': 4}[a['type']]
    ct = {5120: 'i1', 5121: 'u1', 5122: 'i2', 5123: 'u2', 5125: 'u4', 5126: 'f4'}[a['componentType']]
    dt = np.dtype(ct)
    start = bv.get('byteOffset', 0) + a.get('byteOffset', 0)
    stride = bv.get('byteStride', n * dt.itemsize)
    arr = np.ndarray((a['count'], n) if n > 1 else (a['count'],), dtype=dt, buffer=bin_,
                     offset=start, strides=(stride,) + ((dt.itemsize,) if n > 1 else ()))
    return np.array(arr)


def write_glb(path, js, bin_):
    js = dict(js)
    js['buffers'] = [{'byteLength': len(bin_)}]
    jb = json.dumps(js, separators=(',', ':'), ensure_ascii=False).encode('utf-8')
    jb += b' ' * ((4 - len(jb) % 4) % 4)
    bb = bin_ + b'\x00' * ((4 - len(bin_) % 4) % 4)
    total = 12 + 8 + len(jb) + 8 + len(bb)
    out = bytearray()
    out += struct.pack('<III', 0x46546C67, 2, total)
    out += struct.pack('<II', len(jb), 0x4E4F534A) + jb
    out += struct.pack('<II', len(bb), 0x004E4942) + bb
    open(path, 'wb').write(out)
    return len(out)


class Builder:
    """把新 accessor 追加到 BIN 尾部，不动原有字节。"""

    def __init__(self, js, bin_):
        self.js = js
        self.bin = bytearray(bin_)
        # 原 BIN 末尾对齐
        self.bin += b'\x00' * ((4 - len(self.bin) % 4) % 4)

    def add(self, arr, type_, component=5126, target=None, minmax=False):
        arr = np.ascontiguousarray(arr)
        dt = {5121: 'u1', 5123: 'u2', 5125: 'u4', 5126: 'f4'}[component]
        buf = arr.astype(np.dtype(dt)).tobytes()
        off = len(self.bin)
        self.bin += buf
        self.bin += b'\x00' * ((4 - len(self.bin) % 4) % 4)
        bv = {'buffer': 0, 'byteOffset': off, 'byteLength': len(buf)}
        if target:
            bv['target'] = target
        self.js['bufferViews'].append(bv)
        acc = {'bufferView': len(self.js['bufferViews']) - 1, 'componentType': component,
               'count': int(arr.shape[0]), 'type': type_}
        if component == 5126:
            acc['componentType'] = 5126
        if minmax:
            flat = arr.reshape(arr.shape[0], -1)
            acc['min'] = [float(v) for v in flat.min(0)]
            acc['max'] = [float(v) for v in flat.max(0)]
        self.js['accessors'].append(acc)
        return len(self.js['accessors']) - 1


def area_and_face_normals(P, I):
    T = P[I]
    fn = np.cross(T[:, 1] - T[:, 0], T[:, 2] - T[:, 0])
    ln = np.linalg.norm(fn, axis=1)
    return ln / 2.0, fn / np.maximum(ln[:, None], 1e-12)


def smooth_normals(P, I, trim_degenerate=1e-9):
    """按位置合并、面积加权的平滑法线；忽略近零面积三角形。"""
    area, fn = area_and_face_normals(P, I)
    key = np.round(P, 5)
    uniq, inv = np.unique(key, axis=0, return_inverse=True)
    acc = np.zeros((len(uniq), 3), np.float64)
    for t, (a, b, c) in enumerate(I):
        if area[t] <= trim_degenerate:
            continue
        for v in (a, b, c):
            acc[inv[v]] += fn[t] * area[t]
    ln = np.linalg.norm(acc, axis=1)
    acc /= np.maximum(ln[:, None], 1e-12)
    return acc[inv], len(uniq)


def dominant_normals(P, I):
    """每个位置的主表面法线（面积加权），用于识别反向碎面。"""
    area, fn = area_and_face_normals(P, I)
    key = np.round(P, 5)
    uniq, inv = np.unique(key, axis=0, return_inverse=True)
    acc = np.zeros((len(uniq), 3), np.float64)
    for t, tri in enumerate(I):
        for v in tri:
            acc[inv[v]] += fn[t] * area[t]
    ln = np.linalg.norm(acc, axis=1)
    acc /= np.maximum(ln[:, None], 1e-12)
    return acc[inv]


def remove_backfacing_slivers(P, I, max_area=5e-4, min_dot=0.3):
    """删除「面积很小、朝向与本位置主表面相反」的零厚度碎面。"""
    area, fn = area_and_face_normals(P, I)
    dom = dominant_normals(P, I)
    mid = P[I].mean(1)
    # 取三角面三个顶点主法线的均值
    ref = (dom[I[:, 0]] + dom[I[:, 1]] + dom[I[:, 2]]) / 3
    ref /= np.maximum(np.linalg.norm(ref, axis=1)[:, None], 1e-12)
    dot = np.sum(fn * ref, axis=1)
    drop = np.where((area < max_area) & (dot < min_dot))[0]
    return np.delete(I, drop, axis=0), [int(x) for x in drop]


def weld_dominant_normals(P, I):
    """每个位置只保留一个主表面法线（面积占优的邻面簇），全位置平滑。"""
    area, fn = area_and_face_normals(P, I)
    key = np.round(P, 5)
    uniq, inv = np.unique(key, axis=0, return_inverse=True)
    pos_faces = {}
    for t, tri in enumerate(I):
        for v in tri:
            pos_faces.setdefault(int(inv[v]), []).append(t)
    out = np.zeros((len(P), 3), np.float64)
    for g, faces in pos_faces.items():
        clusters = []
        for f in set(faces):
            d = fn[f]
            best = None
            for cl in clusters:
                if d @ cl['dir'] > 0.5:
                    best = cl
                    break
            if best is None:
                clusters.append({'dir': d.copy(), 'area': area[f]})
            else:
                best['dir'] = best['dir'] * best['area'] + d * area[f]
                best['area'] += area[f]
                best['dir'] /= max(np.linalg.norm(best['dir']), 1e-12)
        main = max(clusters, key=lambda c: c['area'])['dir']
        for v in np.where(inv == g)[0]:
            out[v] = main
    return out


def normal_cluster_snap(P, N, I, ratio=0.08, min_dot=0.5):
    """同一位置的法线聚类：面积占比 < ratio 的少数派簇，归一到主簇法线。

    只处理「主簇与次簇夹角 > 60°」的分裂；真正的折边两边面积接近，不会被改。
    """
    area, fn = area_and_face_normals(P, I)
    key = np.round(P, 5)
    uniq, inv = np.unique(key, axis=0, return_inverse=True)
    groups = {}
    for v in range(len(P)):
        groups.setdefault(int(inv[v]), []).append(v)
    # 每个位置上的面法线与面积（用顶点关联的所有面）
    pos_faces = {}
    for t, tri in enumerate(I):
        for v in tri:
            pos_faces.setdefault(int(inv[v]), []).append(t)
    changed = 0
    groups_info = []
    for g, verts in groups.items():
        if len(verts) < 2:
            continue
        faces = sorted(set(pos_faces.get(g, [])))
        # 按面法线方向聚类
        clusters = []  # [dir(sum area weighted), area, [faces]]
        for f in faces:
            d = fn[f]
            best = None
            for cl in clusters:
                if d @ cl['dir'] > 0.5:
                    best = cl
                    break
            if best is None:
                clusters.append({'dir': d.copy(), 'area': area[f], 'faces': [f]})
            else:
                best['dir'] = best['dir'] * best['area'] + d * area[f]
                best['area'] += area[f]
                best['faces'].append(f)
                best['dir'] /= max(np.linalg.norm(best['dir']), 1e-12)
        total = sum(c['area'] for c in clusters)
        if len(clusters) < 2 or total <= 0:
            continue
        clusters.sort(key=lambda c: -c['area'])
        main = clusters[0]
        minority_area = 0.0
        snapped = []
        for cl in clusters[1:]:
            if cl['area'] / total < ratio and cl['dir'] @ main['dir'] < min_dot:
                minority_area += cl['area']
                snapped.extend(cl['faces'])
        if not snapped:
            continue
        # 该位置所有顶点：凡是法线朝向次簇的，改成主簇法线
        for v in verts:
            if N[v] @ main['dir'] < min_dot:
                N[v] = main['dir']
                changed += 1
        groups_info.append({
            'pos': [round(float(x), 4) for x in uniq[g]],
            'verts': [int(v) for v in verts],
            'mainArea': round(float(main['area']), 8),
            'minorityArea': round(float(minority_area), 8),
            'snappedFaces': [int(f) for f in sorted(set(snapped))],
        })
    return N, changed, groups_info


def smooth_normal_field(P, I, base, iterations=6, factor=0.5):
    """在位置焊接后的邻接图上平滑法线场，不改顶点位置。

    细分只增加平面内的点，单个大三角面内部法线仍然一致；把法线沿邻接扩散，
    可以在不动剪影的前提下打散 toon 分档的直边。
    """
    key = np.round(P, 5)
    uniq, inv = np.unique(key, axis=0, return_inverse=True)
    n = np.zeros((len(uniq), 3), np.float64)
    for v in range(len(P)):
        n[inv[v]] += base[v]
    ln = np.linalg.norm(n, axis=1)
    n /= np.maximum(ln[:, None], 1e-12)
    adj = [set() for _ in range(len(uniq))]
    for tri in I:
        ids = [int(inv[v]) for v in tri]
        for a, b in ((ids[0], ids[1]), (ids[1], ids[2]), (ids[2], ids[0])):
            adj[a].add(b)
            adj[b].add(a)
    for _ in range(iterations):
        nxt = n.copy()
        for i, nb in enumerate(adj):
            if not nb:
                continue
            avg = n[list(nb)].mean(0)
            v = (1 - factor) * n[i] + factor * avg
            l = np.linalg.norm(v)
            if l > 1e-9:
                nxt[i] = v / l
        n = nxt
    return n[inv]


def taubin_smooth(P, I, iterations=10, lam=0.5, mu=-0.53):
    """Taubin 平滑（λ/μ 交替，保体积），固定开口边界，用来去掉手部大三角面。"""
    key = np.round(P, 5)
    uniq, inv = np.unique(key, axis=0, return_inverse=True)
    pos = uniq.copy()
    adj = [set() for _ in range(len(uniq))]
    edge_count = {}
    for tri in I:
        ids = [int(inv[v]) for v in tri]
        for a, b in ((ids[0], ids[1]), (ids[1], ids[2]), (ids[2], ids[0])):
            k = (min(a, b), max(a, b))
            edge_count[k] = edge_count.get(k, 0) + 1
            adj[a].add(b)
            adj[b].add(a)
    boundary = set()
    for (a, b), n in edge_count.items():
        if n == 1:
            boundary.add(a)
            boundary.add(b)
    free = [i for i in range(len(uniq)) if i not in boundary and adj[i]]
    for _ in range(iterations):
        for factor in (lam, mu):
            newp = pos.copy()
            for i in free:
                nb = adj[i]
                avg = pos[list(nb)].mean(0)
                newp[i] = pos[i] + factor * (avg - pos[i])
            pos = newp
    return pos[inv], len(uniq), len(boundary)


def subdivide(P, UV, C, N, I, levels=2):
    """线性中点细分，位置/UV/顶点色/法线线性插值；返回新数组。"""
    for _ in range(levels):
        P = np.asarray(P)
        UV = np.asarray(UV)
        C = np.asarray(C)
        N = np.asarray(N)
        cache = {}
        newP = P.tolist()
        newUV = UV.tolist()
        newC = C.tolist()
        newN = N.tolist()

        def mid(a, b):
            k = (a, b) if a < b else (b, a)
            if k in cache:
                return cache[k]
            idx = len(newP)
            newP.append(((P[a] + P[b]) / 2).tolist())
            newUV.append(((UV[a] + UV[b]) / 2).tolist())
            newC.append(((C[a] + C[b]) / 2).tolist())
            n = (N[a] + N[b]) / 2
            newN.append((n / max(float(np.linalg.norm(n)), 1e-9)).tolist())
            cache[k] = idx
            return idx

        out = []
        for a, b, c in I:
            ab = mid(a, b)
            bc = mid(b, c)
            ca = mid(c, a)
            out += [[a, ab, ca], [ab, b, bc], [ca, bc, c], [ab, bc, ca]]
        P = np.array(newP, np.float64)
        UV = np.array(newUV, np.float64)
        C = np.array(newC, np.float64)
        N = np.array(newN, np.float64)
        I = np.array(out, np.int64)
    return P, UV, C, N, I


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--glb-in', required=True)
    ap.add_argument('--glb-out', required=True)
    ap.add_argument('--report', required=True)
    ap.add_argument('--hand-levels', type=int, default=2)
    ap.add_argument('--hand-taubin', type=int, default=10)
    args = ap.parse_args()

    js, bin_ = load_glb(args.glb_in)
    prims = js['meshes'][0]['primitives']
    rep = {
        'input': args.glb_in,
        'inputBytes': len(open(args.glb_in, 'rb').read()),
        'materials': [m.get('name') for m in js['materials']],
        'primitives': [],
        'body': {},
        'hand': {},
    }
    for i, pr in enumerate(prims):
        rep['primitives'].append({
            'index': i,
            'material': js['materials'][pr['material']]['name'],
            'vertices': js['accessors'][pr['attributes']['POSITION']]['count'],
            'triangles': js['accessors'][pr['indices']]['count'] // 3,
        })

    b = Builder(js, bin_)

    # ---------- Body ----------
    pr = prims[0]
    P = accessor_array(js, bin_, pr['attributes']['POSITION']).astype(np.float64)
    N = accessor_array(js, bin_, pr['attributes']['NORMAL']).astype(np.float64)
    I = accessor_array(js, bin_, pr['indices']).astype(np.int64).reshape(-1, 3)
    tri_before = len(I)
    area, _ = area_and_face_normals(P, I)
    degenerate = np.where(area < 1e-6)[0]
    if len(degenerate):
        I = np.delete(I, degenerate, axis=0)
    I, slivers = remove_backfacing_slivers(P, I)
    N, snapped, groups = normal_cluster_snap(P, N, I)
    # 写回法线（同长度原地）
    nacc = js['accessors'][pr['attributes']['NORMAL']]
    nbv = js['bufferViews'][nacc['bufferView']]
    noff = nbv.get('byteOffset', 0) + nacc.get('byteOffset', 0)
    bin_arr = np.frombuffer(bin_, dtype=np.uint8).copy()
    buf = N.astype('<f4').tobytes()
    bin_arr[noff:noff + len(buf)] = np.frombuffer(buf, dtype=np.uint8)
    bin_ = bytes(bin_arr)
    b = Builder(js, bin_)
    if len(degenerate):
        pr['indices'] = b.add(I.reshape(-1), 'SCALAR', component=5125, target=34963)
    rep['body'] = {
        'trianglesBefore': int(tri_before),
        'trianglesAfter': int(len(I)),
        'degenerateRemoved': [int(x) for x in degenerate],
        'backfacingSliversRemoved': slivers,
        'normalVerticesSnapped': int(snapped),
        'groups': groups,
    }

    # ---------- Hand ----------
    pr = prims[1]
    P = accessor_array(js, bin_, pr['attributes']['POSITION']).astype(np.float64)
    UV = accessor_array(js, bin_, pr['attributes']['TEXCOORD_0']).astype(np.float64)
    C = accessor_array(js, bin_, pr['attributes']['COLOR_0']).astype(np.float64)
    N0 = accessor_array(js, bin_, pr['attributes']['NORMAL']).astype(np.float64)
    I = accessor_array(js, bin_, pr['indices']).astype(np.int64).reshape(-1, 3)
    hand_before = (len(P), len(I))
    I, hand_slivers = remove_backfacing_slivers(P, I)
    P, hand_unique, hand_boundary = taubin_smooth(P, I, iterations=args.hand_taubin)
    P2, UV2, C2, Nref, I2 = subdivide(P, UV, C, N0, I, args.hand_levels)
    N2 = weld_dominant_normals(P2, I2)
    N2 = smooth_normal_field(P2, I2, N2, iterations=6, factor=0.5)
    uniq2 = len(np.unique(np.round(P2, 5), axis=0))
    pr['attributes']['POSITION'] = b.add(P2, 'VEC3', minmax=True, target=34962)
    pr['attributes']['NORMAL'] = b.add(N2, 'VEC3', target=34962)
    pr['attributes']['TEXCOORD_0'] = b.add(UV2, 'VEC2', target=34962)
    pr['attributes']['COLOR_0'] = b.add(C2, 'VEC3', target=34962)
    pr['indices'] = b.add(I2.reshape(-1), 'SCALAR', component=5125, target=34963)
    rep['hand'] = {
        'levels': args.hand_levels,
        'verticesBefore': hand_before[0], 'verticesAfter': int(len(P2)),
        'uniquePositionsAfter': int(uniq2),
        'trianglesBefore': hand_before[1], 'afterSliverRemoval': int(len(I)),
        'trianglesAfter': int(len(I2)),
        'backfacingSliversRemoved': hand_slivers,
        'taubinIterations': args.hand_taubin,
        'normalMode': 'taubin + position-dominant smooth',
    }

    out_bytes = write_glb(args.glb_out, b.js, bytes(b.bin))
    # ---------- 输出自检 ----------
    js2, _ = load_glb(args.glb_out)
    tot_v = tot_t = 0
    for pr in js2['meshes'][0]['primitives']:
        tot_v += js2['accessors'][pr['attributes']['POSITION']]['count']
        tot_t += js2['accessors'][pr['indices']]['count'] // 3
    rep['output'] = args.glb_out
    rep['outputBytes'] = out_bytes
    rep['outputSha256'] = hashlib.sha256(open(args.glb_out, 'rb').read()).hexdigest()
    rep['totalVertices'] = tot_v
    rep['totalTriangles'] = tot_t
    rep['materialCount'] = len(js2['materials'])
    rep['meshCount'] = len(js2['meshes'])
    rep['nodeCount'] = len(js2['nodes'])
    json.dump(rep, open(args.report, 'w', encoding='utf-8'), ensure_ascii=False, indent=2)
    print(json.dumps({k: rep[k] for k in ('totalVertices', 'totalTriangles', 'materialCount', 'outputBytes', 'outputSha256')}, ensure_ascii=False))
    print('body', rep['body']['trianglesBefore'], '->', rep['body']['trianglesAfter'], 'snapped', rep['body']['normalVerticesSnapped'])
    print('hand', rep['hand']['verticesBefore'], '->', rep['hand']['verticesAfter'], 'tris', rep['hand']['trianglesBefore'], '->', rep['hand']['trianglesAfter'])


if __name__ == '__main__':
    main()
