#!/usr/bin/env python3
"""B · 夜航墨星 重建流水线入口。

用法
  python3 run.py --pack <v2.3包> --out <共享盘 B-layers-final> \
                 --repo-assets <渲染层资源下 momo/feynman> --work <构建临时目录> --deliver <验收图目录>

所有路径均可覆盖；不传则用默认值。产物：
  <out>/expr、expr-0.5x、layers、layers-0.5x、layers.json、INTEGRATION.md、README.md、SHA256SUMS.txt
  <repo-assets>/layers、expr（0.5×，入库）
  <deliver>/B_v33-*.webp（验收图）
"""
import argparse, json, os, shutil
import numpy as np
import kit, steps

DEF_PACK = '/trae/shared/agv2_32fdf4ea3f6ff9c0bdd0cd8c1cd6b76444924c89/B-layers-v23'
DEF_OUT = '/trae/shared/agv2_32fdf4ea3f6ff9c0bdd0cd8c1cd6b76444924c89/B-layers-final'
DEF_REPO = 'apps/desktop/src/renderer/src/assets/momo/feynman'
DEF_WORK = '/tmp/feynman-build'
DEF_DELIVER = 'deliver'

HEAD_SCALE = (1.06, 0.94)
PIVOT = (820.0, 1239.0)
NECK_FEATHER = 70
SKIN_REGIONS = [
    ('A', 'ellipse', (728, 968, 115, 70), 5),
    ('B', 'ellipse', (1040, 950, 45, 32), 5),
]
MOUTH_STATES = {'calm', 'think'}


def p(*a):
    print(*a, flush=True)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--pack', default=DEF_PACK)
    ap.add_argument('--out', default=DEF_OUT)
    ap.add_argument('--repo-assets', default=DEF_REPO)
    ap.add_argument('--work', default=DEF_WORK)
    ap.add_argument('--deliver', default=DEF_DELIVER)
    ap.add_argument('--only', default='', help='只跑到某一步：base/headc/frames/halfx')
    a = ap.parse_args()

    B = a.work
    for d in ('base', 'headc', 'frames', 'expr', 'expr05', 'layers', 'layers05'):
        os.makedirs(os.path.join(B, d), exist_ok=True)

    p('== 1 base：14 层统一到 1×')
    rows = steps.build_base(os.path.join(a.pack, 'layers'),
                            os.path.join(a.pack, 'layers-0.5x'),
                            os.path.join(B, 'base'))
    layers = {n: kit.load(os.path.join(B, 'base', n + '.png')) for n, _ in rows}
    if a.only == 'base':
        return

    p('== 2 headc：头型 C（下颌 %s 固定，×%.2f / ×%.2f）' % (PIVOT, *HEAD_SCALE))
    hm = steps.headc(layers, HEAD_SCALE[0], HEAD_SCALE[1], PIVOT)
    layers.update(hm)
    layers['head_base'] = steps.neck_feather(layers['head_base'], NECK_FEATHER)
    for n, im in layers.items():
        kit.save(im, os.path.join(B, 'headc', n + '.png'))
    if a.only == 'headc':
        return

    p('== 3 frames：五帧合成 + 质感三项')
    fx, fy = HEAD_SCALE
    sk = []
    for name, kind, par, mr in SKIN_REGIONS:
        cx, cy = steps.new_anchor((par[0], par[1]), PIVOT, fx, fy)
        sk.append((name, kind, (cx, cy, par[2] * fx, par[3] * fy), mr))
    ax = (steps.new_anchor((736, 870), PIVOT, fx, fy)[0] + steps.new_anchor((1072, 898), PIVOT, fx, fy)[0]) / 2
    line_roi = (455, 635, 1290, 1320)
    mouth_roi = (857, 1108, 1006, 1193)

    info = {}
    for st in steps.STATES:
        name = st[0]
        f = steps.compose(layers, st)
        f = steps.edge_rebuild(f)
        f, g = steps.skin_fix(f, sk)
        f = steps.hair_lines(f, roi=line_roi)
        if name in MOUTH_STATES:
            f = steps.mouth_line(f, roi=mouth_roi)
        kit.save(f, os.path.join(B, 'expr', 'expr_%s.png' % name))
        kit.save(f, os.path.join(B, 'frames', 'q_%s.png' % name))
        info[name] = g
        p('   %-9s done' % name)
    if a.only == 'frames':
        return

    p('== 4 halfx：0.5× 生产包')
    for st in steps.STATES:
        n = st[0]
        im = kit.load(os.path.join(B, 'expr', 'expr_%s.png' % n))
        kit.save(kit.resize(im, (820, 1024)), os.path.join(B, 'expr05', 'expr_%s.png' % n))
    for n in steps.Z:
        im = kit.load(os.path.join(B, 'headc', n + '.png'))
        kit.save(kit.resize(im, (820, 1024)), os.path.join(B, 'layers05', n + '.png'))
    if a.only == 'halfx':
        return

    p('== 5 发布')
    os.makedirs(a.out, exist_ok=True)
    for sub in ('expr', 'expr-0.5x', 'layers', 'layers-0.5x'):
        os.makedirs(os.path.join(a.out, sub), exist_ok=True)
    for st in steps.STATES:
        n = st[0]
        shutil.copy(os.path.join(B, 'expr', 'expr_%s.png' % n), os.path.join(a.out, 'expr'))
        shutil.copy(os.path.join(B, 'expr05', 'expr_%s.png' % n), os.path.join(a.out, 'expr-0.5x'))
    for n in steps.Z:
        shutil.copy(os.path.join(B, 'headc', n + '.png'), os.path.join(a.out, 'layers'))
        shutil.copy(os.path.join(B, 'layers05', n + '.png'), os.path.join(a.out, 'layers-0.5x'))
    os.makedirs(os.path.join(a.repo_assets, 'layers'), exist_ok=True)
    os.makedirs(os.path.join(a.repo_assets, 'expr'), exist_ok=True)
    for st in steps.STATES:
        n = st[0]
        shutil.copy(os.path.join(B, 'expr05', 'expr_%s.png' % n), os.path.join(a.repo_assets, 'expr'))
    for n in steps.Z:
        shutil.copy(os.path.join(B, 'layers05', n + '.png'), os.path.join(a.repo_assets, 'layers'))
    json.dump({'head_scale': {'fx': fx, 'fy': fy, 'pivot': list(PIVOT)},
               'grain': info}, open(os.path.join(B, 'build-info.json'), 'w'),
              indent=1, ensure_ascii=False)
    p('   发布到', a.out)


if __name__ == '__main__':
    main()
