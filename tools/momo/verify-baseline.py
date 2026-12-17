#!/usr/bin/env python3
"""墨墨运行时资产基线回滚验证。

三件事：
  1. 把 zip 当成外部下载物，重新解压到临时目录，逐文件比对 SHA256（对清单、对 tag blob、对工作区文件）。
  2. 在临时克隆里模拟误改，执行 `git checkout <tag> -- <资产目录>`，确认能逐字节还原。
  3. 打印逐文件结果，PASS/FAIL 决定退出码。

用法：python3 tools/momo/verify-baseline.py [--tag momo-baseline-20261216] [--zip release/xxx.zip]
"""

import argparse
import hashlib
import json
import os
import shutil
import subprocess
import sys
import tempfile
import zipfile

ASSET_DIR = 'apps/desktop/resources/brand/momo'


def run(cmd, cwd=None, check=True):
    p = subprocess.run(cmd, cwd=cwd, capture_output=True)
    if check and p.returncode != 0:
        raise SystemExit(f'命令失败：{" ".join(cmd)}\n{p.stderr.decode("utf-8", "replace")}')
    return p


def git(*args, cwd=None, binary=False):
    out = run(['git', *args], cwd=cwd).stdout
    return out if binary else out.decode('utf-8')


def sha256_bytes(data):
    return hashlib.sha256(data).hexdigest()


def sha256_file(path):
    with open(path, 'rb') as fh:
        return sha256_bytes(fh.read())


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--tag', default='momo-baseline-20261216')
    ap.add_argument('--zip', default=None)
    ap.add_argument('--manifest', default=None)
    args = ap.parse_args()

    root = git('rev-parse', '--show-toplevel').strip()
    os.chdir(root)
    version = json.load(open('package.json', encoding='utf-8'))['version']
    stem = f'momo-runtime-baseline-v{version}'
    zip_path = args.zip or os.path.join('release', f'{stem}.zip')
    manifest_path = args.manifest or os.path.join('docs/momo', f'{stem}.json')
    if not os.path.exists(zip_path):
        raise SystemExit(f'找不到 zip：{zip_path}，先跑 tools/momo/pack-baseline.py')
    manifest = json.load(open(manifest_path, encoding='utf-8'))
    ok = True

    print(f'== 1. 解包校验：{zip_path} ==')
    work = tempfile.mkdtemp(prefix='momo-baseline-unzip-')
    try:
        with zipfile.ZipFile(zip_path) as zf:
            bad = zf.testzip()
            if bad:
                ok = False
                print(f'  [FAIL] 压缩包损坏：{bad}')
            names = [n for n in zf.namelist() if not n.endswith('/')]
            if len(names) != manifest['fileCount']:
                ok = False
                print(f'  [FAIL] 条目数 {len(names)} != 清单 {manifest["fileCount"]}')
            zf.extractall(work)
        print(f'  解压目录：{work}（{len(names)} 个文件）')

        tag_blobs = {}
        for line in git('ls-tree', '-r', args.tag, '--', ASSET_DIR).splitlines():
            meta, path = line.split('\t', 1)
            tag_blobs[path] = meta.split()[2]

        print('  逐文件比对（zip 解包 / 清单 / tag blob / 工作区）：')
        drift = []
        for item in manifest['files']:
            rel = item['path']
            on_disk = os.path.join(work, rel)
            problems = []
            if not os.path.exists(on_disk):
                problems.append('zip 内缺失')
            else:
                h_zip = sha256_file(on_disk)
                if h_zip != item['sha256']:
                    problems.append('zip SHA256 与清单不符')
                tag_blob = git('cat-file', 'blob', tag_blobs[rel], binary=True)
                if sha256_bytes(tag_blob) != h_zip:
                    problems.append('tag blob 与 zip 不符')
                # 工作区允许领先于 tag（例如 P0 改了脸图/JSON），只记录不判失败
                if os.path.exists(rel) and sha256_file(rel) != h_zip:
                    drift.append(rel)
            if problems:
                ok = False
                print(f'    [FAIL] {rel}: {"；".join(problems)}')
            else:
                print(f'    [OK  ] {os.path.basename(rel)}  {item["sha256"][:16]}…  {item["bytes"]} B')
        if drift:
            print(f'  注：工作区有 {len(drift)} 个文件已领先基线 tag（zip 本身仍与 tag 一致）：'
                  + ', '.join(os.path.basename(p) for p in drift))
    finally:
        shutil.rmtree(work, ignore_errors=True)

    print(f'\n== 2. 回滚演练：git checkout {args.tag} -- {ASSET_DIR} ==')
    clone = tempfile.mkdtemp(prefix='momo-baseline-clone-')
    try:
        run(['git', 'clone', '-q', '--shared', '--branch', 'main', root, clone])
        run(['git', 'checkout', '-q', args.tag, '--', ASSET_DIR], cwd=clone)
        # 模拟被改坏的线上资源：把三张脸图写成垃圾字节
        want = {item['path']: item['sha256'] for item in manifest['files']}
        victims = [f'{ASSET_DIR}/face6_nomouth.png', f'{ASSET_DIR}/face8_nomouth.png', f'{ASSET_DIR}/face_v2.json']
        for v in victims:
            with open(os.path.join(clone, v), 'wb') as fh:
                fh.write(b'corrupted-by-rollback-test')
        broken = {v: sha256_file(os.path.join(clone, v)) for v in victims}
        run(['git', 'checkout', '--', ASSET_DIR], cwd=clone)
        print(f'  克隆：{clone}')
        print(f'  被破坏样本：{len(victims)} 个文件（写入 corrupted-by-rollback-test）')
        for item in manifest['files']:
            p = os.path.join(clone, item['path'])
            got = sha256_file(p) if os.path.exists(p) else 'missing'
            if got != item['sha256']:
                ok = False
                print(f'    [FAIL] 还原后 {os.path.basename(item["path"])} = {got}')
        restored = all(sha256_file(os.path.join(clone, v)) == want[v] for v in victims)
        if not restored:
            ok = False
        print(f'  被破坏的 {len(victims)} 个文件：{"均已逐字节还原" if restored else "未还原"}')
        status = git('status', '--porcelain', '--', ASSET_DIR, cwd=clone).strip()
        if status:
            ok = False
            print(f'    [FAIL] 还原后工作区仍不干净：\n{status}')
        else:
            print('  git status：资产目录干净（与 tag 完全一致）')
        print(f'  示例：face6_nomouth.png {broken[victims[0]][:16]}… -> {sha256_file(os.path.join(clone, victims[0]))[:16]}…')
    finally:
        shutil.rmtree(clone, ignore_errors=True)

    print('\n结论：', 'PASS 基线可回滚，zip 与 tag 内容一致' if ok else 'FAIL 见上方明细')
    return 0 if ok else 1


if __name__ == '__main__':
    sys.exit(main())
