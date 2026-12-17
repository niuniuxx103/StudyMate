"""按材质槽统计 UV 使用情况：唯一 UV 点、包围盒、面积占用，用来定位「没展 UV」的槽。

用法：blender -b --python tools/momo/blender/uv_stats.py -- <file.glb>
"""

import json
import sys

import bpy

argv = sys.argv[sys.argv.index('--') + 1:] if '--' in sys.argv else []
path = argv[0]

bpy.ops.wm.read_factory_settings(use_empty=True)
bpy.ops.import_scene.gltf(filepath=path)

out = []
for obj in bpy.context.scene.objects:
    if obj.type != 'MESH':
        continue
    me = obj.data
    uv = me.uv_layers.active
    per_mat = {}
    for poly in me.polygons:
        mi = poly.material_index
        name = me.materials[mi].name if mi < len(me.materials) and me.materials[mi] else f'slot{mi}'
        rec = per_mat.setdefault(name, {'polys': 0, 'verts': set(), 'uv': set(), 'area3d': 0.0, 'areaUV': 0.0})
        rec['polys'] += 1
        rec['area3d'] += poly.area
        for vi in poly.vertices:
            rec['verts'].add(vi)
        for li in poly.loop_indices:
            rec['uv'].add((round(uv.data[li].uv[0], 5), round(uv.data[li].uv[1], 5)))
        # UV 面积（扇形拆分）
        loops = list(poly.loop_indices)
        for i in range(1, len(loops) - 1):
            a, b, c = (uv.data[loops[0]].uv, uv.data[loops[i]].uv, uv.data[loops[i + 1]].uv)
            rec['areaUV'] += abs((b[0] - a[0]) * (c[1] - a[1]) - (c[0] - a[0]) * (b[1] - a[1])) * 0.5
    stats = {}
    for name, rec in per_mat.items():
        us = [u for u, v in rec['uv']]
        vs = [v for u, v in rec['uv']]
        stats[name] = {
            'polys': rec['polys'],
            'verts': len(rec['verts']),
            'uvUnique': len(rec['uv']),
            'uvBounds': [round(min(us), 4), round(min(vs), 4), round(max(us), 4), round(max(vs), 4)],
            'uvArea': round(rec['areaUV'], 5),
            'meshArea': round(rec['area3d'], 5),
            'uvDensity': round(rec['areaUV'] / rec['area3d'], 5) if rec['area3d'] else None,
        }
    out.append({'object': obj.name, 'materials': stats})

print('MOMO_UVSTATS ' + json.dumps(out, ensure_ascii=False))
