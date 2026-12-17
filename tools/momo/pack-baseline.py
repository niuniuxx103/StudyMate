#!/usr/bin/env python3
"""墨墨 3D 运行时资产基线打包器。

从指定 git ref（默认 tag momo-baseline-20261216）直接读 blob 字节，产出：
  1. momo-runtime-baseline-v<version>.zip —— 与 ref 内容逐字节一致的运行时资源包
  2. momo-runtime-baseline-v<version>.json —— 路径 / 字节数 / SHA256 / git blob 清单
  3. momo-runtime-baseline-v<version>.md   —— Release notes（逐文件列字节数与 SHA256）

zip 使用固定时间戳，同一 ref 重复打包得到同一份文件，便于比对。

用法：
  python3 tools/momo/pack-baseline.py                 # 打包 + 自检
  python3 tools/momo/pack-baseline.py --verify-only   # 只做 zip 与 ref 的一致性自检
"""

import argparse
import hashlib
import json
import os
import subprocess
import sys
import zipfile

ASSET_DIR = 'apps/desktop/resources/brand/momo'
DEFAULT_REF = 'momo-baseline-20261216'
ZIP_TIME = (2026, 12, 16, 0, 0, 0)


def git(*args, binary=False):
    out = subprocess.run(['git', *args], check=True, capture_output=True)
    return out.stdout if binary else out.stdout.decode('utf-8')


def ref_commit(ref):
    return git('rev-parse', f'{ref}^{{commit}}').strip()


def list_assets(ref):
    """返回 [(repo 相对路径, blob sha)]，按路径排序，保证顺序稳定。"""
    rows = []
    for line in git('ls-tree', '-r', ref, '--', ASSET_DIR).splitlines():
        meta, path = line.split('\t', 1)
        mode, otype, sha = meta.split()
        if otype != 'blob':
            raise SystemExit(f'非 blob 对象：{path} ({otype})')
        rows.append((path, sha))
    return sorted(rows)


def blob_bytes(sha):
    return git('cat-file', 'blob', sha, binary=True)


def sha256(data):
    return hashlib.sha256(data).hexdigest()


def build_zip(path, entries):
    with zipfile.ZipFile(path, 'w', compression=zipfile.ZIP_DEFLATED, compresslevel=9) as zf:
        for name, data in entries:
            info = zipfile.ZipInfo(name, date_time=ZIP_TIME)
            info.compress_type = zipfile.ZIP_DEFLATED
            info.external_attr = 0o644 << 16
            info.create_system = 3
            zf.writestr(info, data)


def verify_zip(path, expected):
    """重新打开 zip，逐条比对名称集合与 SHA256；返回 (ok, 明细行)。"""
    lines = []
    ok = True
    with zipfile.ZipFile(path) as zf:
        bad = zf.testzip()
        if bad:
            ok = False
            lines.append(f'  [FAIL] zip 校验损坏：{bad}')
        names = zf.namelist()
        if names != [n for n, _ in expected]:
            ok = False
            lines.append('  [FAIL] zip 条目顺序/集合与 ref 不一致')
        for name, want in expected:
            got = sha256(zf.read(name))
            flag = 'OK  ' if got == want else 'FAIL'
            if got != want:
                ok = False
            lines.append(f'  [{flag}] {name}  {got}')
    return ok, lines


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--ref', default=DEFAULT_REF)
    ap.add_argument('--version', default=None)
    ap.add_argument('--out-dir', default='release')
    ap.add_argument('--docs-dir', default='docs/momo')
    ap.add_argument('--verify-only', action='store_true')
    args = ap.parse_args()

    root = git('rev-parse', '--show-toplevel').strip()
    os.chdir(root)

    commit = ref_commit(args.ref)
    version = args.version or json.load(open('package.json', encoding='utf-8'))['version']
    stem = f'momo-runtime-baseline-v{version}'
    zip_path = os.path.join(args.out_dir, f'{stem}.zip')
    json_path = os.path.join(args.docs_dir, f'{stem}.json')
    md_path = os.path.join(args.docs_dir, f'{stem}.md')

    rows = list_assets(args.ref)
    if not rows:
        raise SystemExit(f'{args.ref} 下没有 {ASSET_DIR} 资源')
    entries = [(path, blob_bytes(sha)) for path, sha in rows]
    expected = [(path, sha256(data)) for path, data in entries]

    if not args.verify_only:
        os.makedirs(args.out_dir, exist_ok=True)
        os.makedirs(args.docs_dir, exist_ok=True)
        build_zip(zip_path, entries)
        files = [
            {
                'path': path,
                'bytes': len(data),
                'sha256': sha,
                'gitBlob': blob,
                'sourceCommit': commit,
            }
            for (path, data), (_, sha), (_, blob) in zip(entries, expected, rows)
        ]
        manifest = {
            'schema': 'momo-runtime-baseline/1',
            'tag': args.ref,
            'refCommit': commit,
            'productVersion': version,
            'assetDir': ASSET_DIR,
            'fileCount': len(files),
            'totalBytes': sum(f['bytes'] for f in files),
            'zip': {
                'name': os.path.basename(zip_path),
                'bytes': os.path.getsize(zip_path),
                'sha256': sha256(open(zip_path, 'rb').read()),
            },
            'files': files,
        }
        with open(json_path, 'w', encoding='utf-8') as fh:
            json.dump(manifest, fh, ensure_ascii=False, indent=1)
            fh.write('\n')

        lines = [
            f'# 墨墨 3D 运行时资产基线 v{version}',
            '',
            f'- tag：`{args.ref}`',
            f'- 源提交：`{commit}`',
            f'- 目录：`{ASSET_DIR}/`',
            f'- 文件数：{manifest["fileCount"]}，合计 {manifest["totalBytes"]} 字节',
            f'- 附件：`{manifest["zip"]["name"]}`（{manifest["zip"]["bytes"]} 字节，SHA256 `{manifest["zip"]["sha256"]}`）',
            '',
            '## 逐文件清单',
            '',
            '| 文件名 | 字节数 | SHA256 |',
            '| --- | ---: | --- |',
        ]
        for f in files:
            lines.append(f'| `{os.path.basename(f["path"])}` | {f["bytes"]} | `{f["sha256"]}` |')
        lines += [
            '',
            '## 用途',
            '',
            '表情叠加层（`momo-actor.ts`）在运行时按 `face_v2.json` 的 eyesNorm / mouthNorm / mouthCenter / mouthSize',
            '把无嘴脸图与 `mouth_atlas.png` 的嘴型格叠到 GLB 上。本包是 v0.6.43 线上运行时资源的冻结副本，',
            '用于 P0/P1 改动前后比对与回滚；解包结构保留仓库相对路径，直接解到仓库根即可还原。',
            '',
            '## 回滚',
            '',
            '```bash',
            f'unzip -o {manifest["zip"]["name"]} -d <仓库根>',
            f'git checkout {args.ref} -- {ASSET_DIR}',
            '```',
            '',
            '两份操作等价：zip 内的字节与 tag 指向的 blob 完全一致（见下方自检输出）。',
            '',
        ]
        with open(md_path, 'w', encoding='utf-8') as fh:
            fh.write('\n'.join(lines))

    ok, detail = verify_zip(zip_path, expected)
    print(f'ref      : {args.ref} -> {commit}')
    print(f'zip      : {zip_path} ({os.path.getsize(zip_path)} 字节)')
    print(f'manifest : {json_path}')
    print(f'notes    : {md_path}')
    print('自检（zip 内条目 vs ref blob）：')
    print('\n'.join(detail))
    print('结论：', 'PASS' if ok else 'FAIL')
    return 0 if ok else 1


if __name__ == '__main__':
    sys.exit(main())
