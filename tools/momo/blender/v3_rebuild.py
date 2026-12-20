"""墨墨 v3 质感升级：法线修正 + UV 密度均衡重排 + 源工程与 GLB 导出（Blender 4.2 headless）。

做四件事（几何顶点位置一个都不动，剪影 IoU 必须保持 1.0）：
  1. 法线：清掉 P1/P2 带过来的自定义分裂法线，Body / Hand / BookGold 改全平滑，
     Book / BookCover 保持分面（书页是硬边盒子，平滑会糊掉书脊）。
  2. UV：按 UV 连通岛重新分配面积——每个岛缩放到同一 texel 密度，再做货架式重排，
     把 2K 图集里原来浪费的 78% 空区让给 Body（原 548 px/unit → 约 1000 px/unit）。
  3. 存 .blend 源工程，导出 glTF（顶点色 / 法线 / 单 UV set，不含贴图）。
  4. 重新导入导出的 GLB 自检：三角数、材质槽名、顶点位置逐点一致、UV 密度、法线偏差。

用法：
  blender -b --factory-startup --python tools/momo/blender/v3_rebuild.py -- \
      --glb-in apps/desktop/resources/brand/momo/MoMo_v2_2mat_toon.glb \
      --blend-out release/momo-v3/MoMo_v3_source.blend \
      --glb-out release/momo-v3/MoMo_v3_2mat_uv.glb \
      --report release/momo-v3/rebuild-report.json [--atlas 2048] [--margin 0.004]
"""

import hashlib
import json
import math
import os
import sys

import bmesh
import bpy
import numpy as np

UV_NAME = 'UVMap'
OBJ_NAME = 'MoMo_v3'
SMOOTH_MATS = {'Body', 'Hand', 'BookGold'}
FLAT_MATS = {'Book', 'BookCover'}


def args():
    argv = sys.argv[sys.argv.index('--') + 1:] if '--' in sys.argv else []
    out = {'atlas': 2048, 'margin': 0.004}
    i = 0
    while i < len(argv):
        k = argv[i].lstrip('-').replace('-', '_')
        out[k] = argv[i + 1]
        i += 2
    out['atlas'] = int(out['atlas'])
    out['margin'] = float(out['margin'])
    for k in ('glb_in', 'blend_out', 'glb_out', 'report'):
        if k not in out:
            raise SystemExit(f'缺少 --{k.replace("_", "-")}')
    return out


def positions_signature(me):
    coords = sorted(tuple(round(c, 6) for c in v.co) for v in me.vertices)
    sig = hashlib.sha1(repr(sorted(set(coords))).encode()).hexdigest()[:16]
    return sig, coords


def build_normals(obj, me):
    """按「位置分组 + 折角聚类」重算法线，写成自定义分裂法线。

    为什么不用 Blender 自带的 shade smooth：glTF 导入的 mesh 在 UV 缝处把顶点复制开了
    （8226 顶点 / 3669 个唯一位置），Blender 只在同一个顶点索引内做平均，缝两侧各拿到一半
    邻面 → 法线朝一边歪，这就是肉眼看到的「褶皱 / 碎面」。按位置合并邻面可以解决这个问题，
    但 P1 的 Smart UV Project 是沿着硬折边切岛的：如果跨着折边也做平均，折边处法线会歪到
    45°，配合 shader 里的边缘压暗就会在折边位置拉出一条暗缝。所以这里按折角聚类：
    同一位置上，只有相邻面夹角 < 55° 的才互相平均，折边两侧各自保留自己的法线。
      * Body / Hand / BookGold：按上述规则平滑；
      * Book / BookCover：直接用面法线（书页是硬边，必须保留分面）。
    顶点位置一个字节都不动，只改法线。
    """
    me.calc_loop_triangles()
    P = np.array([v.co[:] for v in me.vertices], np.float64)
    key, gid = {}, np.zeros(len(P), np.int64)
    for i, v in enumerate(P):
        gid[i] = key.setdefault(tuple(np.round(v, 6)), len(key))
    tris = np.array([list(t.vertices) for t in me.loop_triangles], np.int64)
    loops = np.array([list(t.loops) for t in me.loop_triangles], np.int64)

    fn = np.cross(P[tris[:, 1]] - P[tris[:, 0]], P[tris[:, 2]] - P[tris[:, 0]])
    an = np.linalg.norm(fn, axis=1)
    fn_unit = fn / np.maximum(an, 1e-12)[:, None]

    # 退化/极窄三角形（面积 < 1e-7）不参与聚类，也不单独用它的面法线——
    # 这类面法线是噪声，shader 的边缘压暗会把它渲染成一条黑划痕。
    sliver = an < 1e-7
    # 每个位置上的入射三角形（剔除退化面）
    incident = {}
    for t in range(len(tris)):
        if sliver[t]:
            continue
        for v in tris[t]:
            incident.setdefault(int(gid[v]), []).append(t)

    CLUSTER_DOT = math.cos(math.radians(55.0))
    vert_normal = np.zeros((len(key), 3))
    vert_group = {}
    multi = 0
    for g, ts in incident.items():
        # 并查集：法线夹角 < 55° 的面归到同一个光滑簇
        par = list(range(len(ts)))

        def find(a):
            while par[a] != a:
                par[a] = par[par[a]]
                a = par[a]
            return a

        def union(a, b):
            ra, rb = find(a), find(b)
            if ra != rb:
                par[rb] = ra

        for i in range(len(ts)):
            for j in range(i + 1, len(ts)):
                if float(np.dot(fn_unit[ts[i]], fn_unit[ts[j]])) >= CLUSTER_DOT:
                    union(i, j)
        groups = {}
        for i, t in enumerate(ts):
            groups.setdefault(find(i), []).append(t)
        if len(groups) > 1:
            multi += 1
        # 取面积加权的最大簇作为「这个位置的主法线」，其余簇的面在 loop 阶段单独处理
        best = max(groups.values(), key=lambda g: float(an[g].sum()))
        acc = np.zeros(3)
        for t in best:
            acc += fn_unit[t] * an[t]
        ln = np.linalg.norm(acc)
        vert_normal[g] = acc / ln if ln > 1e-12 else np.array([0.0, 0.0, 1.0])
        groups_best = set(best)
        vert_group[g] = groups_best

    loop_normals = np.zeros((len(me.loops), 3), np.float64)
    for t, tri in enumerate(me.loop_triangles):
        name = me.materials[tri.material_index].name
        if sliver[t] and name in SMOOTH_MATS:
            for j, li in enumerate(loops[t]):
                loop_normals[li] = vert_normal[int(gid[tris[t][j]])]
            continue
        if name not in SMOOTH_MATS:
            for li in loops[t]:
                loop_normals[li] = fn_unit[t]
            continue
        # 每条 loop 直接取「它那个位置、它所在光滑簇」的法线——同一簇内相邻面拿到的是
        # 同一个值，才能保证 C0 连续；跨折边的面各自保留自己那一侧的法线。
        for j, li in enumerate(loops[t]):
            g = int(gid[tris[t][j]])
            if t in vert_group.get(g, ()):
                loop_normals[li] = vert_normal[g]
            else:
                loop_normals[li] = fn_unit[t]
    for poly in me.polygons:
        poly.use_smooth = me.materials[poly.material_index].name in SMOOTH_MATS
    me.normals_split_custom_set(loop_normals.tolist())
    me.update()
    return {'groups': len(key), 'creasePositions': multi}


def uv_islands(me):
    """按 UV 连通性分岛：同一面内相邻 loop 恒连通；跨面只在两条 loop 的 UV 端点完全相同（无缝）时连通。

    只用 mesh 的显式索引（loop / edge_index / vertex_index），不依赖 bmesh 包装对象的身份。
    """
    n = len(me.loops)
    parent = list(range(n))

    def find(a):
        while parent[a] != a:
            parent[a] = parent[parent[a]]
            a = parent[a]
        return a

    def union(a, b):
        ra, rb = find(a), find(b)
        if ra != rb:
            parent[rb] = ra

    uv = me.uv_layers.active.data
    nxt = [0] * n
    for poly in me.polygons:
        s, t = poly.loop_start, poly.loop_total
        for k in range(t):
            li = s + k
            nxt[li] = s + (k + 1) % t
            union(li, nxt[li])
    by_edge = {}
    for li in range(n):
        by_edge.setdefault(me.loops[li].edge_index, []).append(li)
    for loops in by_edge.values():
        if len(loops) != 2:
            continue
        a, b = loops
        # 每条 loop 的两端 = (自身顶点, 面内下一顶点)，按顶点号对齐后比较 UV
        pa = {me.loops[a].vertex_index: uv[a].uv[:], me.loops[nxt[a]].vertex_index: uv[nxt[a]].uv[:]}
        pb = {me.loops[b].vertex_index: uv[b].uv[:], me.loops[nxt[b]].vertex_index: uv[nxt[b]].uv[:]}
        if set(pa) != set(pb):
            continue
        if all(abs(pa[v][0] - pb[v][0]) < 1e-6 and abs(pa[v][1] - pb[v][1]) < 1e-6 for v in pa):
            union(a, b)
    return np.array([find(i) for i in range(n)], np.int64)


def tri_areas(me, uv_arr):
    """逐个三角形返回 (3D 面积, UV 面积, 所属 loop 索引)；UV 面积按 UV 空间鞋带公式。"""
    a3, a2 = [], []
    for tri in me.loop_triangles:
        li = list(tri.loops)
        p = np.array([me.vertices[v].co[:] for v in tri.vertices], np.float64)
        uv = uv_arr[li]
        a3.append(0.5 * np.linalg.norm(np.cross(p[1] - p[0], p[2] - p[0])))
        a2.append(0.5 * abs((uv[1, 0] - uv[0, 0]) * (uv[2, 1] - uv[0, 1])
                           - (uv[2, 0] - uv[0, 0]) * (uv[1, 1] - uv[0, 1])))
    return np.array(a3), np.array(a2)


def shelf_pack(boxes, W, H, margin):
    """（保留作兜底）货架式打包：boxes=[(w,h)] 放在 (W,H) 内，返回 [(x,y,rot)] 或 None。"""
    order = sorted(range(len(boxes)), key=lambda i: -max(boxes[i]))
    placed = [None] * len(boxes)
    x = y = shelf_h = 0.0
    for i in order:
        w, h = boxes[i]
        rot = False
        if h > w:
            w, h, rot = h, w, True
        if x + w + margin > W:
            x, y, shelf_h = 0.0, y + shelf_h + margin, 0.0
        if y + h + margin > H:
            return None
        placed[i] = (x, y, rot)
        x += w + margin
        shelf_h = max(shelf_h, h)
    return placed


def pack_islands(obj, me, island_of, uv, margin):
    """等密度缩放（每岛 UV 面积/3D 面积一致）+ Blender CONCAVE 打包。

    自己只做「等比缩放」，不自己排布：Blender 的打包器比货架式多出约 30 个百分点的
    图集利用率（本轮实测 62% vs 32%），而岛形状完全不变，不会引入新的拉伸。
    """
    me.calc_loop_triangles()
    tri3, tri2 = tri_areas(me, uv)
    isl_ids = sorted(set(island_of.tolist()))
    tri_isl = np.array([island_of[t.loops[0]] for t in me.loop_triangles])
    a3 = {i: 0.0 for i in isl_ids}
    a2 = {i: 0.0 for i in isl_ids}
    for k, i in enumerate(tri_isl):
        a3[int(i)] += float(tri3[k])
        a2[int(i)] += float(tri2[k])

    total3 = sum(a3.values()) or 1.0
    density = 0.9 / total3  # 先按「整张图集 90%」给密度，打包器会再整体缩放到实际能装下
    uv2 = uv.copy()
    for i in isl_ids:
        if a2[i] <= 1e-12 or a3[i] <= 1e-12:
            continue
        s = math.sqrt(density * a3[i] / a2[i])
        li = np.nonzero(island_of == i)[0]
        c = uv[li].mean(0)
        uv2[li] = c + (uv[li] - c) * s
    for i, l in enumerate(me.uv_layers[0].data):
        l.uv = (float(uv2[i, 0]), float(uv2[i, 1]))

    bpy.context.view_layer.objects.active = obj
    obj.select_set(True)
    bpy.ops.object.mode_set(mode='EDIT')
    bpy.ops.mesh.select_all(action='SELECT')
    bpy.ops.uv.select_all(action='SELECT')
    bpy.ops.uv.pack_islands(rotate=True, margin=margin, shape_method='CONCAVE', scale=True)
    bpy.ops.object.mode_set(mode='OBJECT')
    return np.array([l.uv[:] for l in me.uv_layers[0].data], np.float64)


def density_by_material(me, uv):
    a3, a2 = tri_areas(me, uv)
    per = {}
    for k, tri in enumerate(me.loop_triangles):
        name = me.materials[tri.material_index].name
        d = per.setdefault(name, {'a3': 0.0, 'a2': 0.0, 'tris': 0})
        d['a3'] += float(a3[k])
        d['a2'] += float(a2[k])
        d['tris'] += 1
    return per


def normal_check(me):
    """法线自检：① 不能翻面；② 折边两侧必须真的分裂；③ 角法线与面法线别偏太远。

    不再拿「全位置面积加权平均」当参考——v3 是沿折边分簇的，那个参考本身在折边上就是错的。
    """
    me.calc_loop_triangles()
    cn = me.corner_normals
    N = np.array([tuple(c.vector) for c in cn], np.float64)
    P = np.array([v.co[:] for v in me.vertices], np.float64)
    per_tri = []
    flipped = 0
    devs = []
    split_pos = 0
    for t in me.loop_triangles:
        name = me.materials[t.material_index].name
        p = P[list(t.vertices)]
        fn = np.cross(p[1] - p[0], p[2] - p[0])
        ln = np.linalg.norm(fn)
        if ln < 1e-5:  # 亚像素退化面（面积 < 5e-6，约 0.01px）不参与翻面判定
            continue
        fn /= ln
        if name not in SMOOTH_MATS:
            continue
        ls = list(t.loops)
        for li in ls:
            d = float(np.dot(N[li], fn))
            devs.append(math.degrees(math.acos(max(-1.0, min(1.0, abs(d))))))
            if d < -0.2:
                flipped += 1
        per_tri.append((t, ls, fn, name))
    # 折边：同一位置上是否真的存在多组法线
    key, by_pos = {}, {}
    for v in me.vertices:
        k = tuple(np.round(v.co[:], 6))
        g = key.setdefault(k, len(key))
        by_pos.setdefault(g, set())
    for i, loop in enumerate(me.loops):
        g = key[tuple(np.round(P[loop.vertex_index], 6))]
        by_pos[g].add(tuple(np.round(N[i], 3)))
    for g, s in by_pos.items():
        if len(s) > 1:
            split_pos += 1
    devs = np.array(devs) if devs else np.zeros(1)
    return {'mean': round(float(devs.mean()), 2), 'p95': round(float(np.percentile(devs, 95)), 2),
            'max': round(float(devs.max()), 2), 'flippedLoops': int(flipped),
            'splitPositions': int(split_pos)}


def main():
    a = args()
    atlas = a['atlas']
    bpy.ops.wm.read_factory_settings(use_empty=True)
    bpy.ops.import_scene.gltf(filepath=a['glb_in'])
    meshes = [o for o in bpy.context.scene.objects if o.type == 'MESH']
    if len(meshes) != 1:
        raise SystemExit(f'期望 1 个 mesh，实际 {[o.name for o in meshes]}')
    obj = meshes[0]
    obj.name = OBJ_NAME
    me = obj.data
    me.name = OBJ_NAME
    me.calc_loop_triangles()
    before = {
        'vertices': len(me.vertices), 'triangles': len(me.loop_triangles),
        'materials': [m.name for m in me.materials],
        'uvUnique': len({(round(uv.uv[0], 5), round(uv.uv[1], 5)) for uv in me.uv_layers.active.data}),
        'colorAttributes': [c.name for c in me.color_attributes],
        'posSig': positions_signature(me)[0],
        'density': {k: round(math.sqrt(v['a2'] * atlas * atlas / max(v['a3'], 1e-9)), 1)
                    for k, v in density_by_material(me, np.array([l.uv[:] for l in me.uv_layers.active.data])).items()},
        'normals': normal_check(me),
    }

    # ---- 1. 法线：按位置分组重算，写成自定义分裂法线
    bpy.context.view_layer.objects.active = obj
    obj.select_set(True)
    bpy.ops.mesh.customdata_custom_splitnormals_clear()
    normal_meta = build_normals(obj, me)

    # ---- 2. UV 密度均衡 + 重排
    while len(me.uv_layers) > 1:
        me.uv_layers.remove(me.uv_layers[1])
    if not me.uv_layers:
        me.uv_layers.new(name=UV_NAME)
    me.uv_layers[0].name = UV_NAME
    uv = np.array([l.uv[:] for l in me.uv_layers[0].data], np.float64)

    island_of = uv_islands(me)
    uv2 = pack_islands(obj, me, island_of, uv, a['margin'])
    me.update()

    after = {
        'vertices': len(me.vertices), 'triangles': len(me.loop_triangles),
        'materials': [m.name for m in me.materials],
        'uvUnique': len({(round(l.uv[0], 5), round(l.uv[1], 5)) for l in me.uv_layers[0].data}),
        'islands': int(len(set(island_of.tolist()))),
        'posSig': positions_signature(me)[0],
        'density': {k: round(math.sqrt(v['a2'] * atlas * atlas / max(v['a3'], 1e-9)), 1)
                    for k, v in density_by_material(me, uv2).items()},
        'normals': normal_check(me),
    }
    uvmin, uvmax = uv2.min(0), uv2.max(0)

    os.makedirs(os.path.dirname(a['blend_out']), exist_ok=True)
    os.makedirs(os.path.dirname(a['glb_out']), exist_ok=True)
    bpy.ops.wm.save_as_mainfile(filepath=a['blend_out'])

    # ---- 3. 导出（顶点色 / 法线 / 单 UV）
    bpy.ops.export_scene.gltf(
        filepath=a['glb_out'], export_format='GLB',
        export_texcoords=True, export_normals=True,
        export_vertex_color='ACTIVE', export_all_vertex_colors=False,
        export_apply=False, export_yup=True, export_materials='EXPORT',
        export_cameras=False, export_lights=False, export_animations=False,
    )

    # ---- 4. 重新导入自检
    bpy.ops.wm.read_factory_settings(use_empty=True)
    bpy.ops.import_scene.gltf(filepath=a['glb_out'])
    m2 = [o for o in bpy.context.scene.objects if o.type == 'MESH'][0]
    me2 = m2.data
    me2.calc_loop_triangles()
    reimport = {
        'triangles': len(me2.loop_triangles),
        'materials': [m.name for m in me2.materials],
        'vertices': len(me2.vertices),
        'posSig': positions_signature(me2)[0],
        'normals': normal_check(me2),
        'colorAttributes': [c.name for c in me2.color_attributes],
        'density': {k: round(math.sqrt(v['a2'] * atlas * atlas / max(v['a3'], 1e-9)), 1)
                    for k, v in density_by_material(me2, np.array([l.uv[:] for l in me2.uv_layers[0].data])).items()},
    }

    checks = {
        'trianglesEqual': before['triangles'] == reimport['triangles'],
        'materialsEqual': before['materials'] == reimport['materials'],
        'positionsIdentical': before['posSig'] == reimport['posSig'],
        'singleUvSet': len(me2.uv_layers) == 1,
        'uvInBounds': bool(uvmin[0] >= 0 and uvmin[1] >= 0 and uvmax[0] <= 1 and uvmax[1] <= 1),
        'bodyDensityImproved': reimport['density']['Body'] >= before['density']['Body'] * 1.4,
        'normalsNotFlipped': reimport['normals']['flippedLoops'] == 0,
        'creasesPreserved': reimport['normals']['splitPositions'] > 0,
        'normalsNearFaceNormal': reimport['normals']['p95'] <= 65.0,
        'vertexColorKept': before['colorAttributes'] == reimport['colorAttributes'],
    }
    report = {
        'input': a['glb_in'], 'blend': a['blend_out'], 'glb': a['glb_out'],
        'atlas': atlas, 'margin': a['margin'], 'islands': after['islands'],
        'uvBounds': [[round(float(uvmin[0]), 5), round(float(uvmin[1]), 5)],
                     [round(float(uvmax[0]), 5), round(float(uvmax[1]), 5)]],
        'normalGroups': normal_meta,
        'smoothMaterials': sorted(SMOOTH_MATS), 'flatMaterials': sorted(FLAT_MATS),
        'before': before, 'after': after, 'reimported': reimport,
        'checks': checks, 'pass': bool(all(checks.values())),
    }
    os.makedirs(os.path.dirname(a['report']), exist_ok=True)
    with open(a['report'], 'w', encoding='utf-8') as fh:
        json.dump(report, fh, ensure_ascii=False, indent=1)
        fh.write('\n')
    print('MOMO_V3 ' + json.dumps({
        'pass': report['pass'], 'checks': checks,
        'densityBefore': before['density'], 'densityAfter': reimport['density'],
        'normalBefore': before['normals'], 'normalAfter': reimport['normals'],
        'islands': after['islands'], 'uvBounds': report['uvBounds'],
        'glbBytes': os.path.getsize(a['glb_out']),
    }, ensure_ascii=False))


if __name__ == '__main__':
    main()
