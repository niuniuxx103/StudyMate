"""把 KTX2 albedo 注入 P1 的 GLB，产出 toon GLB（几何一个字节都不碰）。

做法：只改 JSON chunk 与 BIN 尾部
  * 新增 images / samplers / textures（KHR_texture_basisu 指向 KTX2 码流）
  * 5 个材质都挂同一张图集贴图（5 个槽共用 2K 图集），baseColorFactor 归一到 [1,1,1,1]
  * 原有 accessors / bufferViews / primitives / nodes 一字不动，几何字节偏移保持不变
  * 新增的 KTX2 bufferView 追加在 BIN 末尾

自检（脚本内）：
  * 每个 primitive 的 POSITION / NORMAL / TEXCOORD_0 / COLOR_0 / indices 原始字节逐一比对
  * 材质名与槽序、mesh/node 数量、三角数
  * glb 总大小与贴图体积

用法：
  python3 tools/momo/bake/pack-glb-ktx2.py --glb release/momo-uv/MoMo_v2_2mat_uv.glb \
      --ktx2 release/momo-toon/textures/albedo_2k.ktx2 \
      --out release/momo-toon/MoMo_v2_2mat_toon.glb \
      --report docs/momo/toon/toon-glb-report.json
"""

import argparse
import hashlib
import json
import os
import struct

MAGIC = 0x46546C67
JSON_CHUNK = 0x4E4F534A
BIN_CHUNK = 0x004E4942

ATTRS = ('POSITION', 'NORMAL', 'TEXCOORD_0', 'COLOR_0')


def read_glb(path):
    raw = open(path, 'rb').read()
    magic, ver, total = struct.unpack('<III', raw[:12])
    if magic != MAGIC or ver != 2:
        raise SystemExit(f'{path} 不是 glTF 2.0 二进制')
    off, js, binc = 12, None, b''
    while off < total:
        clen, ctype = struct.unpack('<II', raw[off:off + 8])
        data = raw[off + 8:off + 8 + clen]
        if ctype == JSON_CHUNK:
            js = json.loads(data.decode('utf-8'))
        elif ctype == BIN_CHUNK:
            binc = data
        off += 8 + clen
    return js, binc, total


def write_glb(path, js, binc):
    jb = json.dumps(js, ensure_ascii=False, separators=(',', ':')).encode('utf-8')
    jb += b' ' * ((4 - len(jb) % 4) % 4)
    bb = binc + b'\x00' * ((4 - len(binc) % 4) % 4)
    total = 12 + 8 + len(jb) + 8 + len(bb)
    out = bytearray()
    out += struct.pack('<III', MAGIC, 2, total)
    out += struct.pack('<II', len(jb), JSON_CHUNK) + jb
    out += struct.pack('<II', len(bb), BIN_CHUNK) + bb
    open(path, 'wb').write(bytes(out))


def accessor_bytes(js, binc, idx):
    acc = js['accessors'][idx]
    bv = js['bufferViews'][acc['bufferView']]
    start = bv.get('byteOffset', 0) + acc.get('byteOffset', 0)
    comp = {5120: 1, 5121: 1, 5122: 2, 5123: 2, 5125: 4, 5126: 4}[acc['componentType']]
    n = {'SCALAR': 1, 'VEC2': 2, 'VEC3': 3, 'VEC4': 4}[acc['type']]
    stride = bv.get('byteStride') or comp * n
    out = bytearray()
    for i in range(acc['count']):
        s = start + i * stride
        out += binc[s:s + comp * n]
    return bytes(out), acc['count'], list(acc['min']) if 'min' in acc else None


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--glb', required=True)
    ap.add_argument('--ktx2', required=True)
    ap.add_argument('--out', required=True)
    ap.add_argument('--report', required=True)
    a = ap.parse_args()

    js, binc, in_total = read_glb(a.glb)
    ktx2 = open(a.ktx2, 'rb').read()
    if ktx2[:12] != b'\xabKTX 20\xbb\r\n\x1a\n':
        raise SystemExit('KTX2 头不对')

    before = {'materials': json.loads(json.dumps(js['materials'])),
              'primitives': [dict(p) for p in js['meshes'][0]['primitives']],
              'nodes': len(js['nodes']), 'meshes': len(js['meshes'])}

    # 追加 KTX2 到 BIN 末尾（4 字节对齐）
    pad = (4 - len(binc) % 4) % 4
    binc2 = binc + b'\x00' * pad
    bv_index = len(js['bufferViews'])
    js['bufferViews'].append({'buffer': 0, 'byteOffset': len(binc2), 'byteLength': len(ktx2)})
    binc2 += ktx2
    js['buffers'][0]['byteLength'] = len(binc2)

    js['images'] = [{'name': 'momo_albedo_2k', 'mimeType': 'image/ktx2', 'bufferView': bv_index}]
    js['samplers'] = [{'magFilter': 9729, 'minFilter': 9987, 'wrapS': 10497, 'wrapT': 10497}]
    js['textures'] = [{'sampler': 0, 'source': 0,
                       'extensions': {'KHR_texture_basisu': {'source': 0}}}]
    ext_used = set(js.get('extensionsUsed') or [])
    ext_used.add('KHR_texture_basisu')
    js['extensionsUsed'] = sorted(ext_used)

    for m in js['materials']:
        pbr = m.setdefault('pbrMetallicRoughness', {})
        pbr['baseColorFactor'] = [1.0, 1.0, 1.0, 1.0]
        pbr['baseColorTexture'] = {'index': 0, 'texCoord': 0}

    write_glb(a.out, js, binc2)

    # ---- 自检：几何字节逐 primitive 比对
    js2, binc2_out, out_total = read_glb(a.out)
    per_prim = []
    for i, p in enumerate(before['primitives']):
        p2 = js2['meshes'][0]['primitives'][i]
        same = {}
        for name in ATTRS:
            if name in p['attributes']:
                b1, c1, _ = accessor_bytes(js, binc, p['attributes'][name])
                b2, c2, _ = accessor_bytes(js2, binc2_out, p2['attributes'][name])
                same[name] = {'same': b1 == b2, 'count': c1,
                              'sha256': hashlib.sha256(b1).hexdigest()[:16]}
        if 'indices' in p:
            b1, c1, _ = accessor_bytes(js, binc, p['indices'])
            b2, c2, _ = accessor_bytes(js2, binc2_out, p2['indices'])
            same['INDICES'] = {'same': b1 == b2, 'count': c1,
                               'sha256': hashlib.sha256(b1).hexdigest()[:16]}
        per_prim.append({'material': js['materials'][p['material']]['name'],
                         'materialSlot': p.get('material'),
                         'attributes': same})

    geom_ok = all(v['same'] for pp in per_prim for v in pp['attributes'].values())
    names_ok = [m['name'] for m in js['materials']] == [m['name'] for m in js2['materials']]
    report = {
        'input': {'path': a.glb, 'bytes': in_total,
                  'sha256': hashlib.sha256(open(a.glb, 'rb').read()).hexdigest()},
        'ktx2': {'path': a.ktx2, 'bytes': len(ktx2),
                 'sha256': hashlib.sha256(ktx2).hexdigest()},
        'output': {'path': a.out, 'bytes': out_total,
                   'sha256': hashlib.sha256(open(a.out, 'rb').read()).hexdigest()},
        'materials': {
            'before': [{'name': m['name'], 'baseColorFactor': m.get('pbrMetallicRoughness', {}).get('baseColorFactor'),
                        'hasTexture': 'baseColorTexture' in m.get('pbrMetallicRoughness', {})}
                       for m in before['materials']],
            'after': [{'name': m['name'], 'baseColorFactor': m['pbrMetallicRoughness']['baseColorFactor'],
                       'texture': m['pbrMetallicRoughness']['baseColorTexture']['index']}
                      for m in js['materials']],
            'namesUnchanged': names_ok,
        },
        'textures': {'images': js['images'], 'samplers': js['samplers'],
                     'extensionsUsed': js['extensionsUsed']},
        'geometry': {'perPrimitive': per_prim, 'identical': bool(geom_ok),
                     'nodesBefore': before['nodes'], 'nodesAfter': len(js2['nodes']),
                     'meshesBefore': before['meshes'], 'meshesAfter': len(js2['meshes']),
                     'primitivesBefore': len(before['primitives']),
                     'primitivesAfter': len(js2['meshes'][0]['primitives'])},
        'sizeBudget': {'glbBytes': out_total, 'glbMB': round(out_total / 1048576, 3),
                       'under3MB': out_total <= 3 * 1024 * 1024},
        'pass': bool(geom_ok and names_ok and out_total <= 3 * 1024 * 1024),
    }
    os.makedirs(os.path.dirname(a.report), exist_ok=True)
    with open(a.report, 'w', encoding='utf-8') as fh:
        json.dump(report, fh, ensure_ascii=False, indent=1)
        fh.write('\n')
    print('MOMO_PACK ' + json.dumps({
        'pass': report['pass'], 'glbBytes': out_total, 'ktx2Bytes': len(ktx2),
        'geometryIdentical': geom_ok, 'materials': [m['name'] for m in js['materials']],
        'primitives': len(js2['meshes'][0]['primitives']),
        'sha256': report['output']['sha256'],
    }))


if __name__ == '__main__':
    main()
