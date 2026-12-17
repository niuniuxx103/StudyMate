"""把网格的 UV 三角形按材质导出为 JSON，供 host 侧做重叠/密度分析与画 UV 布局图。

用法：blender -b --python tools/momo/blender/dump_uv.py -- <in.glb|in.blend> <out.json>
"""

import json
import sys

import bpy

argv = sys.argv[sys.argv.index('--') + 1:] if '--' in sys.argv else []
src, dst = argv[0], argv[1]

bpy.ops.wm.read_factory_settings(use_empty=True)
if src.endswith('.blend'):
    bpy.ops.wm.open_mainfile(filepath=src)
else:
    bpy.ops.import_scene.gltf(filepath=src)

data = {'source': src, 'materials': {}}
for obj in bpy.context.scene.objects:
    if obj.type != 'MESH':
        continue
    me = obj.data
    me.calc_loop_triangles()
    uv = me.uv_layers.active
    for tri in me.loop_triangles:
        mat = me.materials[tri.material_index]
        name = mat.name if mat else f'slot{tri.material_index}'
        rec = data['materials'].setdefault(name, {'triangles': [], 'vertices': 0, 'triangles3d': []})
        uv_tri = []
        for li in tri.loops:
            u, v = uv.data[li].uv
            uv_tri.extend([round(u, 6), round(v, 6)])
        rec['triangles'].append(uv_tri)
    for m in me.materials:
        if m and m.name in data['materials']:
            data['materials'][m.name]['vertices'] += sum(1 for p in me.polygons if me.materials[p.material_index] is m for _ in p.vertices)

with open(dst, 'w', encoding='utf-8') as fh:
    json.dump(data, fh)
print(f'MOMO_UVDUMP {dst} materials={list(data["materials"])} tris={sum(len(v["triangles"]) for v in data["materials"].values())}')
