"""对比两个 GLB 的几何一致性：唯一顶点位置集合、包围盒、逐点最大偏差。

用法：blender -b --python tools/momo/blender/compare_glb.py -- a.glb b.glb
"""

import json
import sys

import bpy
import numpy as np

argv = sys.argv[sys.argv.index('--') + 1:] if '--' in sys.argv else []


def load(path):
    bpy.ops.wm.read_factory_settings(use_empty=True)
    bpy.ops.import_scene.gltf(filepath=path)
    pts = []
    tris = 0
    mats = []
    for o in bpy.context.scene.objects:
        if o.type != 'MESH':
            continue
        me = o.data
        me.calc_loop_triangles()
        tris += len(me.loop_triangles)
        for v in me.vertices:
            pts.append(tuple(round(c, 6) for c in v.co))
        mats += [m.name for m in me.materials if m]
    arr = np.array(pts)
    uniq = np.unique(np.round(arr, 6), axis=0)
    return {'count': len(arr), 'unique': len(uniq), 'tris': tris, 'materials': mats,
            'bbox': [arr.min(axis=0).round(5).tolist(), arr.max(axis=0).round(5).tolist()]}, uniq


a, ua = load(argv[0])
b, ub = load(argv[1])
same_len = len(ua) == len(ub)
dev = float(np.abs(np.sort(ua, axis=0) - np.sort(ub, axis=0)).max()) if same_len else None
print('MOMO_CMP ' + json.dumps({'a': a, 'b': b, 'uniqueEqual': same_len, 'maxDeviation': dev}, ensure_ascii=False))
