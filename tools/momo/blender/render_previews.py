"""同机位渲染墨墨 GLB 预览（Blender + Cycles CPU）。

用途：给「旧（P1 无贴图）/ 新（P2 烘焙 albedo）」出同一机位、同一灯光的对比图，
并把同一张渲染缩到 256px / 117px（`BALL_PX` 实际界面尺寸），验证「256px 看不出的细节不要做」。

Blender 里 glTF 的 +Z（角色正面）落在 -Y，所以相机放在 -Y 一侧。

用法：
  blender -b --factory-startup --python tools/momo/blender/render_previews.py -- \
      --glb <in.glb> --out <out.png> [--tex <albedo.png>] [--res 640] [--samples 48] [--view front|three-quarter]
"""

import math
import sys

import bpy
from mathutils import Vector

argv = sys.argv[sys.argv.index('--') + 1:] if '--' in sys.argv else []
opt = {'glb': None, 'out': None, 'tex': None, 'res': '640', 'samples': '48', 'view': 'three-quarter'}
i = 0
while i < len(argv):
    k = argv[i].lstrip('-').replace('-', '_')
    if k in opt:
        opt[k] = argv[i + 1]
        i += 1
    i += 1
if not opt['glb'] or not opt['out']:
    raise SystemExit('需要 --glb 与 --out')
res = int(opt['res'])
samples = int(opt['samples'])

bpy.ops.wm.read_factory_settings(use_empty=True)
bpy.ops.import_scene.gltf(filepath=opt['glb'])
scene = bpy.context.scene
meshes = [o for o in scene.objects if o.type == 'MESH']
if not meshes:
    raise SystemExit('没有导入到 mesh')

# ---- 贴图替换：把 albedo 灌进每个材质的 Base Color（UV 不动，只换贴图）
if opt['tex']:
    img = bpy.data.images.load(opt['tex'])
    img.colorspace_settings.name = 'sRGB'
    for obj in meshes:
        for mat in obj.data.materials:
            if not mat or not mat.use_nodes:
                continue
            nt = mat.node_tree
            bsdf = next((n for n in nt.nodes if n.type == 'BSDF_PRINCIPLED'), None)
            if bsdf is None:
                continue
            tex = nt.nodes.new('ShaderNodeTexImage')
            tex.image = img
            tex.interpolation = 'Linear'
            tex.extension = 'EXTEND'
            tex.location = (-600, 300)
            nt.links.new(tex.outputs['Color'], bsdf.inputs['Base Color'])
            bsdf.inputs['Base Color'].default_value = (1, 1, 1, 1)
            if 'Metallic' in bsdf.inputs:
                # 金环保留金属感，其余按 GLB 原值
                pass

# ---- 世界：浅灰背景 + 微弱环境光，让墨色剪影可读
world = bpy.data.worlds.new('W')
scene.world = world
world.use_nodes = True
bg = world.node_tree.nodes['Background']
bg.inputs['Color'].default_value = (0.16, 0.18, 0.20, 1.0)
bg.inputs['Strength'].default_value = 0.6

# ---- 三点光（世界单位 1.0 m，功率按此配）
def area(name, loc, energy, size, color=(1, 1, 1)):
    d = bpy.data.lights.new(name, 'AREA')
    d.energy = energy
    d.size = size
    d.color = color
    o = bpy.data.objects.new(name, d)
    scene.collection.objects.link(o)
    o.location = loc
    dirv = Vector((0.0, 0.0, 0.5)) - Vector(loc)
    o.rotation_euler = dirv.to_track_quat('-Z', 'Y').to_euler()
    return o

area('Key', (-1.6, -2.2, 2.2), 55, 2.2, (1.0, 0.97, 0.92))
area('Fill', (2.2, -1.6, 0.7), 14, 2.6, (0.80, 0.90, 1.0))
area('Rim', (0.8, 2.4, 1.7), 38, 1.8, (0.72, 0.90, 1.0))

# ---- 相机
if opt['view'] == 'front':
    loc = (0.02, -3.4, 0.52)
else:
    loc = (1.35, -3.05, 0.78)
cam_data = bpy.data.cameras.new('Cam')
cam_data.lens = 85
cam = bpy.data.objects.new('Cam', cam_data)
scene.collection.objects.link(cam)
cam.location = loc
target = Vector((0.02, 0.0, 0.50))
cam.rotation_euler = (target - Vector(loc)).to_track_quat('-Z', 'Y').to_euler()
scene.camera = cam

scene.render.engine = 'CYCLES'
scene.cycles.device = 'CPU'
scene.cycles.samples = samples
scene.cycles.use_denoising = True
scene.render.resolution_x = res
scene.render.resolution_y = res
scene.render.film_transparent = False
scene.render.image_settings.file_format = 'PNG'
scene.render.filepath = opt['out']
scene.view_settings.view_transform = 'Filmic'
scene.view_settings.look = 'None'
scene.view_settings.exposure = 0.2
bpy.ops.render.render(write_still=True)
print(f'MOMO_RENDER out={opt["out"]} res={res} tex={opt["tex"]}')
