"""把 P1 源工程的三角形属性导出成 npz，供 host 侧 numpy 做 UV 空间烘焙。

导出内容（每个三角形 3 个角，均为「对象空间 / glTF 空间」两套坐标）：
  tri_uv   (T,3,2)   UV
  tri_pos  (T,3,3)   顶点位置（Blender 对象空间，Z-up）
  tri_posg (T,3,3)   顶点位置（glTF 空间，Y-up，= (x, z, -y)），用于对齐 momo-actor.ts 的 shader
  tri_nrm  (T,3,3)   角法线（Blender）
  tri_nrmg (T,3,3)   角法线（glTF）
  tri_col  (T,3,4)   顶点色 COLOR_0
  tri_mat  (T,)      材质槽序号（0..4，与 GLB 的 material 索引一致）
  mat_names         材质名列表（按槽序）
  bbox / bbox_g     包围盒

用法：
  blender -b --factory-startup --python tools/momo/blender/dump_bake_inputs.py -- \
      <in.glb|in.blend> <out.npz>
"""

import sys

import bpy
import numpy as np

argv = sys.argv[sys.argv.index('--') + 1:] if '--' in sys.argv else []
src, dst = argv[0], argv[1]

bpy.ops.wm.read_factory_settings(use_empty=True)
if src.endswith('.blend'):
    bpy.ops.wm.open_mainfile(filepath=src)
else:
    bpy.ops.import_scene.gltf(filepath=src)

meshes = [o for o in bpy.context.scene.objects if o.type == 'MESH']
if len(meshes) != 1:
    raise SystemExit(f'期望 1 个 mesh，实际 {[o.name for o in meshes]}')
obj = meshes[0]
me = obj.data
me.calc_loop_triangles()

mat_names = [m.name if m else f'slot{i}' for i, m in enumerate(me.materials)]
uv_layer = me.uv_layers.active.data

col_pt = col_lp = None
if me.color_attributes:
    attr = me.color_attributes[0]
    if attr.domain == 'POINT':
        col_pt = np.zeros((len(me.vertices), 4), dtype=np.float32)
        for i, d in enumerate(attr.data):
            col_pt[i] = tuple(d.color)
    else:  # glTF 导入后是 CORNER 域
        col_lp = np.zeros((len(me.loops), 4), dtype=np.float32)
        for i, d in enumerate(attr.data):
            col_lp[i] = tuple(d.color)

T = len(me.loop_triangles)
tri_uv = np.zeros((T, 3, 2), np.float32)
tri_pos = np.zeros((T, 3, 3), np.float32)
tri_nrm = np.zeros((T, 3, 3), np.float32)
tri_col = np.ones((T, 3, 4), np.float32)
tri_mat = np.zeros((T,), np.int32)

for i, tri in enumerate(me.loop_triangles):
    tri_mat[i] = tri.material_index
    for j in range(3):
        li = tri.loops[j]
        vi = tri.vertices[j]
        u, v = uv_layer[li].uv
        tri_uv[i, j] = (u, v)
        tri_pos[i, j] = me.vertices[vi].co
        tri_nrm[i, j] = me.loops[li].normal
        if col_lp is not None:
            tri_col[i, j] = col_lp[li]
        elif col_pt is not None:
            tri_col[i, j] = col_pt[vi]

# Blender Z-up -> glTF Y-up
tri_posg = tri_pos[:, :, [0, 2, 1]].copy()
tri_posg[:, :, 2] *= -1
tri_nrmg = tri_nrm[:, :, [0, 2, 1]].copy()
tri_nrmg[:, :, 2] *= -1

np.savez_compressed(
    dst,
    tri_uv=tri_uv, tri_pos=tri_pos, tri_posg=tri_posg,
    tri_nrm=tri_nrm, tri_nrmg=tri_nrmg,
    tri_col=tri_col, tri_mat=tri_mat,
    mat_names=np.array(mat_names),
    bbox=np.array([[tri_pos[:, :, k].min(), tri_pos[:, :, k].max()] for k in range(3)], np.float32),
    bbox_g=np.array([[tri_posg[:, :, k].min(), tri_posg[:, :, k].max()] for k in range(3)], np.float32),
)

per_mat = {n: int((tri_mat == i).sum()) for i, n in enumerate(mat_names)}
print('MOMO_BAKE_DUMP ' + str({
    'src': src, 'dst': dst, 'triangles': int(T), 'materials': mat_names,
    'trisPerMaterial': per_mat,
    'uvRange': [float(tri_uv[:, :, 0].min()), float(tri_uv[:, :, 0].max()),
                float(tri_uv[:, :, 1].min()), float(tri_uv[:, :, 1].max())],
    'bboxGltf': np.round(np.array([[tri_posg[:, :, k].min(), tri_posg[:, :, k].max()] for k in range(3)]), 4).tolist(),
}))
