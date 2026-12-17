"""Blender 后台自检：解析 GLB / .blend，报告对象、网格、材质槽、UV、顶点与三角数。

用法（headless）：
  blender -b --python tools/momo/blender/inspect_glb.py -- <file.glb|file.blend>
"""

import json
import sys

import bpy

argv = sys.argv[sys.argv.index('--') + 1:] if '--' in sys.argv else []
path = argv[0]

bpy.ops.wm.read_factory_settings(use_empty=True)
if path.endswith('.blend'):
    bpy.ops.wm.open_mainfile(filepath=path)
else:
    bpy.ops.import_scene.gltf(filepath=path)

report = {'file': path, 'blender': bpy.app.version_string, 'objects': [], 'totals': {}}
tot_vert = tot_tri = 0
materials = []

for obj in bpy.context.scene.objects:
    if obj.type != 'MESH':
        report['objects'].append({'name': obj.name, 'type': obj.type})
        continue
    me = obj.data
    me.calc_loop_triangles()
    uv_layers = [uv.name for uv in me.uv_layers]
    stats = {
        'name': obj.name,
        'mesh': me.name,
        'vertices': len(me.vertices),
        'triangles': len(me.loop_triangles),
        'polygons': len(me.polygons),
        'materials': [m.name if m else None for m in me.materials],
        'uvLayers': uv_layers,
        'colorAttributes': [c.name for c in me.color_attributes],
        'modifiers': [m.type for m in obj.modifiers],
        'parent': obj.parent.name if obj.parent else None,
        'matrixWorldIsIdentity': all(abs(v) < 1e-6 for v in (obj.matrix_world.to_translation()[:] + obj.matrix_world.to_scale()[:])) or None,
        'scale': [round(v, 4) for v in obj.scale],
        'location': [round(v, 4) for v in obj.location],
    }
    if uv_layers:
        uv = me.uv_layers.active
        coords = set()
        for li in range(len(me.loops)):
            u, v = uv.data[li].uv
            coords.add((round(u, 5), round(v, 5)))
        stats['uvUniqueCoords'] = len(coords)
        us = [c[0] for c in coords]
        vs = [c[1] for c in coords]
        stats['uvBounds'] = [round(min(us), 4), round(min(vs), 4), round(max(us), 4), round(max(vs), 4)]
    tot_vert += len(me.vertices)
    tot_tri += len(me.loop_triangles)
    for m in me.materials:
        if m and m.name not in materials:
            materials.append(m.name)
    report['objects'].append(stats)

report['totals'] = {'vertices': tot_vert, 'triangles': tot_tri, 'materials': materials, 'materialCount': len(materials)}
print('MOMO_REPORT ' + json.dumps(report, ensure_ascii=False))
