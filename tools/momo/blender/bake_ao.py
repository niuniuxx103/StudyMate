"""用 Cycles 在 P1 源工程上烘 1K 环境光遮蔽（AO），输出灰度 PNG。

为什么用 Cycles 而不是自搓采样：AO 需要真实遮挡关系，UV 空间栅格化拿不到「别的岛挡住我」这件事；
Cycles 的 AO pass 直接对几何求交，且后台模式可跑，1K/16 采样在本模型上十几秒。

用法：
  blender -b --factory-startup --python tools/momo/blender/bake_ao.py -- \
      release/momo-uv/MoMo_v2_source.blend release/momo-toon/textures/ao_1k.png [--size 1024] [--dist 0.22]
"""

import sys

import bpy

argv = sys.argv[sys.argv.index('--') + 1:] if '--' in sys.argv else []
blend, out = argv[0], argv[1]
size = 1024
dist = 0.22
i = 2
while i < len(argv):
    if argv[i] == '--size':
        size = int(argv[i + 1])
        i += 1
    elif argv[i] == '--dist':
        dist = float(argv[i + 1])
        i += 1
    i += 1

bpy.ops.wm.open_mainfile(filepath=blend)
scene = bpy.context.scene

meshes = [o for o in scene.objects if o.type == 'MESH']
if len(meshes) != 1:
    raise SystemExit(f'期望 1 个 mesh，实际 {[o.name for o in meshes]}')
obj = meshes[0]
me = obj.data

img = bpy.data.images.new('MOMO_AO', width=size, height=size, alpha=False, float_buffer=False)
img.colorspace_settings.name = 'Non-Color'

# 每个材质都挂同一个 AO 目标图，再设为激活节点；5 个槽共用一张图集
for mat in me.materials:
    if not mat or not mat.use_nodes:
        raise SystemExit(f'材质 {mat.name if mat else None} 没有节点树')
    nt = mat.node_tree
    node = nt.nodes.new('ShaderNodeTexImage')
    node.image = img
    node.name = 'MOMO_AO_TARGET'
    node.location = (-800, 400)
    for n in nt.nodes:
        n.select = False
    node.select = True
    nt.nodes.active = node

scene.render.engine = 'CYCLES'
scene.cycles.device = 'CPU'
scene.cycles.samples = 16
scene.cycles.use_denoising = False
if scene.world is None:
    scene.world = bpy.data.worlds.new('W')
scene.world.light_settings.distance = dist

bpy.context.view_layer.objects.active = obj
obj.select_set(True)
bpy.ops.object.bake(type='AO', margin=max(8, size // 128), use_clear=True, target='IMAGE_TEXTURES')

img.filepath_raw = out
img.file_format = 'PNG'
img.save()
print(f'MOMO_AO size={size} dist={dist} out={out}')
