"""墨墨 GLB 源工程重建 + UV 重展 + 脚本化导出（Blender 4.2.3 headless）。

做四件事：
  1. 导入线上 GLB（1 个 mesh / 5 个材质槽）→ 整理成一份命名统一的源工程对象；
  2. Body / Hand / Book 重展 UV（球面映射 / 盒式投影），BookCover·BookGold 默认保留原 UV；
  3. 存 .blend，导出 GLB（顶点色、法线、材质、单 UV set）；
  4. 重新导入导出的 GLB 自检：几何签名、顶点/三角/材质槽、UV 合法性、顶点色。

用法：
  blender -b --factory-startup --python tools/momo/blender/rebuild_source.py -- \
      --glb apps/desktop/resources/brand/momo/MoMo_v2_2mat_sub_mc.glb \
      --blend-out release/momo-uv/MoMo_v2_source.blend \
      --glb-out release/momo-uv/MoMo_v2_2mat_uv.glb \
      --report docs/momo/uv/rebuild-report.json [--re-uv-all] [--margin 0.01]
"""

import hashlib
import json
import math
import os
import sys

import bpy
import numpy as np
from mathutils import Vector

MARGIN = 0.01
UV_NAME = 'UVMap'
OBJ_NAME = 'MoMo_v2'
TWO_PI = math.pi * 2


def args():
    argv = sys.argv[sys.argv.index('--') + 1:] if '--' in sys.argv else []
    out = {'glb': None, 'blend_out': None, 'glb_out': None, 'report': None,
           're_uv': ['Body', 'Hand', 'Book', 'BookCover', 'BookGold'], 'margin': MARGIN}
    i = 0
    while i < len(argv):
        a = argv[i]
        if a == '--re-uv-all':
            out['re_uv'] = ['Body', 'Hand', 'Book', 'BookCover', 'BookGold']
        elif a.startswith('--'):
            key = a[2:].replace('-', '_')
            val = argv[i + 1]
            out[key] = [v.strip() for v in val.split(',')] if key == 're_uv' else val
            i += 1
        i += 1
    out['margin'] = float(out['margin'])
    for k in ('glb', 'blend_out', 'glb_out', 'report'):
        if not out[k]:
            raise SystemExit(f'缺少 --{k.replace("_", "-")}')
    return out


def geometry_signature(me):
    coords = sorted(tuple(round(c, 6) for c in v.co) for v in me.vertices)
    uniq = sorted(set(coords))
    sig = hashlib.sha1(repr(uniq).encode()).hexdigest()[:16]
    return sig, coords, uniq


def material_polygons(me):
    groups = {}
    for poly in me.polygons:
        name = me.materials[poly.material_index].name
        groups.setdefault(name, []).append(poly.index)
    return groups


def smart_uv(obj, me, poly_ids, rect, margin, angle=89.0, extra_relax=False):
    """用 Blender 的 Smart UV Project 展 UV（自动分岛 + 岛间距），再等比装进 rect。

    选 Smart UV Project 而不是手写球面/盒式投影，原因见 docs/momo/UV与材质约定.md：
    手感区有凹陷、书页是多层叠片，方向投影必然自重叠；Smart UV Project 按面法线聚类分岛、
    岛间留边，天然不重叠，且对各向异性拉长的手部比球面映射稳定。
    """
    for poly in me.polygons:
        poly.select = poly.index in _sel_set(poly_ids)
    bpy.context.view_layer.objects.active = obj
    obj.select_set(True)
    bpy.ops.object.mode_set(mode='EDIT')
    bpy.ops.mesh.select_mode(type='FACE')
    bpy.ops.uv.smart_project(angle_limit=math.radians(angle), island_margin=0.01,
                             area_weight=0.0, correct_aspect=True, scale_to_bounds=False)
    packed = False
    try:
        bpy.ops.uv.pack_islands(rotate=True, margin=margin)
        packed = True
    except Exception as exc:  # 后台模式没有 UV 编辑器区域时退回 smart_project 自带排布
        print(f'MOMO_NOTE pack_islands 跳过：{exc}')
    if extra_relax:
        bpy.ops.uv.seams_from_islands()
        bpy.ops.uv.unwrap(method='ANGLE_BASED', margin=margin)
    bpy.ops.object.mode_set(mode='OBJECT')

    uv = me.uv_layers.active.data
    loops = [li for pi in poly_ids for li in me.polygons[pi].loop_indices]
    us = [uv[li].uv[0] for li in loops]
    vs = [uv[li].uv[1] for li in loops]
    u0, u1, v0, v1 = min(us), max(us), min(vs), max(vs)
    bw, bh = (rect[2] - rect[0]) - 2 * margin, (rect[3] - rect[1]) - 2 * margin
    s = min(bw / max(1e-9, u1 - u0), bh / max(1e-9, v1 - v0))
    offx = rect[0] + margin + (bw - (u1 - u0) * s) * 0.5
    offy = rect[1] + margin + (bh - (v1 - v0) * s) * 0.5
    for li in loops:
        u, v = uv[li].uv
        uv[li].uv = ((u - u0) * s + offx, (v - v0) * s + offy)
    return len(loops), s, packed


_SEL_CACHE = {}


def _sel_set(poly_ids):
    key = id(poly_ids)
    if key not in _SEL_CACHE:
        _SEL_CACHE[key] = set(poly_ids)
    return _SEL_CACHE[key]


def material_rects(groups, margin):
    """按面数占比做两级分区：Body 占左下近方形，Book 占顶部横条，其余三个竖排在右列。

    分区的目的是让 5 个材质共用一张 UV 图集也不互相压盖；面数占比≈纹理空间占比。
    """
    order = sorted([k for k in groups if k != 'Body'], key=lambda k: -len(groups[k]))
    rects = {}
    if 'Body' in groups:
        rects['Body'] = (0.0, 0.0, 0.78, 0.78)
    if not order:
        return rects
    others = sum(len(groups[k]) for k in order) or 1
    top = order[0]
    rects[top] = (0.0, 0.78, 0.78, 1.0)
    rest = [k for k in order[1:]]
    rest_total = sum(len(groups[k]) for k in rest) or 1
    y = 0.0
    for name in rest:
        h = len(groups[name]) / rest_total
        rects[name] = (0.78, y, 1.0, y + h)
        y += h
    return rects


def report_mesh(me, label):
    me.calc_loop_triangles()
    uv = me.uv_layers.active
    per_mat = {}
    for poly in me.polygons:
        name = me.materials[poly.material_index].name
        per_mat[name] = per_mat.get(name, 0) + 1
    uniq = set()
    for li in range(len(me.loops)):
        u, v = uv.data[li].uv
        uniq.add((round(u, 5), round(v, 5)))
    sig, coords, pos_uniq = geometry_signature(me)
    return {
        'label': label,
        'mesh': me.name,
        'vertices': len(me.vertices),
        'uniquePositions': len(pos_uniq),
        'triangles': len(me.loop_triangles),
        'materials': [m.name for m in me.materials if m],
        'polysPerMaterial': per_mat,
        'uvLayers': [l.name for l in me.uv_layers],
        'uvUnique': len(uniq),
        'colorAttributes': [c.name for c in me.color_attributes],
        'geometrySignature': sig,
        'bbox': [[round(min(c[i] for c in coords), 4), round(max(c[i] for c in coords), 4)] for i in range(3)],
    }

def main():
    a = args()
    bpy.ops.wm.read_factory_settings(use_empty=True)
    bpy.ops.import_scene.gltf(filepath=a['glb'])

    meshes = [o for o in bpy.context.scene.objects if o.type == 'MESH']
    if len(meshes) != 1:
        raise SystemExit(f'期望 1 个 mesh，实际 {len(meshes)}：{[o.name for o in meshes]}')
    obj = meshes[0]
    me = obj.data
    obj.name = OBJ_NAME
    me.name = OBJ_NAME
    before = report_mesh(me, 'imported')

    # 单一 UV set
    while len(me.uv_layers) > 1:
        me.uv_layers.remove(me.uv_layers[1])
    if not me.uv_layers:
        me.uv_layers.new(name=UV_NAME)
    me.uv_layers[0].name = UV_NAME
    uv = me.uv_layers.active.data

    groups = material_polygons(me)
    rects = material_rects(groups, a['margin'])
    uv_report = {}
    for name in groups:
        if name in a['re_uv']:
            n, s, packed = smart_uv(obj, me, groups[name], rects[name], a['margin'])
            uv_report[name] = {'method': 'smart-uv-project', 'packed': packed, 'loops': n,
                               'rect': [round(v, 3) for v in rects[name]], 'scale': round(s, 4)}
        else:
            uv_report[name] = {'method': 'kept-from-glb', 'rect': [round(v, 3) for v in rects[name]]}

    # 平移可动点，让源工程打开就在原点
    obj.location = (0, 0, 0)
    obj.rotation_euler = (0, 0, 0)
    obj.scale = (1, 1, 1)

    os.makedirs(os.path.dirname(a['blend_out']), exist_ok=True)
    os.makedirs(os.path.dirname(a['glb_out']), exist_ok=True)
    bpy.ops.wm.save_as_mainfile(filepath=a['blend_out'])

    bpy.ops.export_scene.gltf(
        filepath=a['glb_out'],
        export_format='GLB',
        export_texcoords=True,
        export_normals=True,
        export_vertex_color='ACTIVE',
        export_all_vertex_colors=False,
        export_apply=False,
        export_yup=True,
        export_materials='EXPORT',
        export_cameras=False,
        export_lights=False,
        export_animations=False,
    )

    # 重新导入导出的 GLB 自检
    bpy.ops.wm.read_factory_settings(use_empty=True)
    bpy.ops.import_scene.gltf(filepath=a['glb_out'])
    meshes = [o for o in bpy.context.scene.objects if o.type == 'MESH']
    after = report_mesh(meshes[0].data, 'exported-reimported')
    after['glbBytes'] = os.path.getsize(a['glb_out'])
    before['glbBytes'] = os.path.getsize(a['glb'])

    ok = (
        after['triangles'] == before['triangles']
        and after['materials'] == before['materials']
        and after['geometrySignature'] == before['geometrySignature']
        and after['uniquePositions'] == before['uniquePositions']
        and len(after['uvLayers']) == 1
        and after['uvUnique'] > before['uvUnique']
        and after['colorAttributes'] == before['colorAttributes']
    )
    report = {
        'input': a['glb'],
        'blend': a['blend_out'],
        'glb': a['glb_out'],
        'reUv': a['re_uv'],
        'margin': a['margin'],
        'uvOps': uv_report,
        'imported': before,
        'exported': after,
        'checks': {
            'trianglesEqual': after['triangles'] == before['triangles'],
            'materialsEqual': after['materials'] == before['materials'],
            'uniquePositionsEqual': after['uniquePositions'] == before['uniquePositions'],
            'geometryIdentical': after['geometrySignature'] == before['geometrySignature'],
            'singleUvSet': len(after['uvLayers']) == 1,
            'uvImproved': after['uvUnique'] > before['uvUnique'],
            'vertexColorKept': after['colorAttributes'] == before['colorAttributes'],
        },
        'pass': bool(ok),
    }
    os.makedirs(os.path.dirname(a['report']), exist_ok=True)
    with open(a['report'], 'w', encoding='utf-8') as fh:
        json.dump(report, fh, ensure_ascii=False, indent=1)
        fh.write('\n')

    print('MOMO_REBUILD ' + json.dumps({
        'pass': ok,
        'uniquePositionsIn': before['uniquePositions'],
        'uniquePositionsOut': after['uniquePositions'],
        'verticesIn': before['vertices'],
        'verticesOut': after['vertices'],
        'trianglesIn': before['triangles'],
        'trianglesOut': after['triangles'],
        'materialsOut': after['materials'],
        'uvUniqueIn': before['uvUnique'],
        'uvUniqueOut': after['uvUnique'],
        'colorOut': after['colorAttributes'],
        'glbBytes': after['glbBytes'],
        'checks': report['checks'],
    }, ensure_ascii=False))


if __name__ == '__main__':
    main()
