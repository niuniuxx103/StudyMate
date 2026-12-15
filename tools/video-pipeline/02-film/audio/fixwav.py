import struct, sys, os

def fix(path):
    b = open(path, 'rb').read()
    assert b[:4] == b'RIFF' and b[8:12] == b'WAVE', path
    o = 12
    chunks = []
    while o + 8 <= len(b):
        cid = b[o:o+4]
        size = struct.unpack('<I', b[o+4:o+8])[0]
        body = b[o+8:o+8+size]
        if len(body) < size:
            body = body + b'\x00' * (size - len(body))
        chunks.append((cid, body))
        o += 8 + size + (size & 1)
    keep = [(c, d) for c, d in chunks if c in (b'fmt ', b'data')]
    out = bytearray(b'WAVE')
    for c, d in keep:
        out += c + struct.pack('<I', len(d)) + d
        if len(d) & 1:
            out += b'\x00'
    res = b'RIFF' + struct.pack('<I', len(out)) + bytes(out)
    dst = path.replace('.wav', '_fix.wav')
    open(dst, 'wb').write(res)
    print(dst, len(res), [c.decode() for c, _ in keep])

for p in sys.argv[1:]:
    fix(p)
