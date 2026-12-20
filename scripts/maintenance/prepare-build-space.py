#!/usr/bin/env python3
"""Adapt a freshly generated incremental release before signing tools.sha256."""
import hashlib
import json
from source_parity import manifest as git_manifest
from pathlib import Path
import re
import subprocess
import sys


def configure(directory):
    directory = Path(directory).resolve()
    if any((directory / f).exists() for f in ('post-release.txt', 'build.log', 'rollout.exit')):
        raise ValueError('refusing to edit a historical release')
    manifest = directory / 'tools.sha256'
    subprocess.run(['shasum', '-a', '256', '--quiet', '-c', manifest.name], cwd=directory, check=True)
    files = [line.split('  ', 1)[1] for line in manifest.read_text().splitlines()]
    scripts = ('prepare.sh', 'build.sh', 'maintenance/hook.sh', 'post.sh', 'validate.py')
    if not set(scripts).issubset(files):
        raise ValueError('missing release scripts')
    prepare, build, hook, post, validation = [(directory / f).read_text() for f in scripts]
    head = re.search(r'''^HEAD\s*=\s*['"]([0-9a-f]{40})['"]$''', validation, re.M)
    if not head:
        raise ValueError('missing pinned Git commit in validate.py')
    name = re.search(r'^r=\$PWD/releases/([a-z0-9-]+)$', prepare, re.M)[1]
    prev = re.search(r'^prev=\$PWD/releases/([a-z0-9-]+)$', prepare, re.M)[1]
    base = '/data/norivideo/build-work/nori-' + name
    tool = '/usr/local/sbin/norivideo-build-space'
    if 'base=/var/tmp/nori-' + name + '\n' in prepare:
        prepare = prepare.replace('base=/var/tmp/nori-' + name + '\n', 'base=' + base + '\nmountpoint -q /data\n')
        prepare = prepare.replace(f'prior=/var/tmp/nori-{prev}/app\n', f'prior=$({tool} prior {prev})\n')
        build = build.replace(f'build=/var/tmp/nori-{name}/app\n', f'build={base}/app\n')
    if tool not in hook:
        hook += f'\nif [[ $1 == success || $1 == finish ]]; then\n  {tool} accept {name}\nfi\n'
    parity = 'python3 -B maintenance/source_parity.py maintenance/source-parity.json'
    if parity not in post.splitlines():
        post += '\n' + parity + '\n'
    source = Path(__file__).resolve().parent
    expected = git_manifest(source.parents[1], head[1], name)
    for script, expected_line in [(prepare, 'base=' + base), (prepare, 'mountpoint -q /data'),
                             (prepare, f'prior=$({tool} prior {prev})'), (build, f'build={base}/app'),
                             (hook, f'  {tool} accept {name}'), (post, parity)]:
        if expected_line not in script.splitlines() or '/var/tmp/nori-' in script:
            raise ValueError('unrecognized release script')
        subprocess.run(['bash', '-n'], input=script, text=True, check=True)
    for f, text in zip(scripts[:4], [prepare, build, hook, post]):
        (directory / f).write_text(text)
    for path, data in [('maintenance/source_parity.py', (source / 'source_parity.py').read_bytes()),
                       ('maintenance/source-parity.json', json.dumps(expected, sort_keys=True).encode())]:
        (directory / path).write_bytes(data)
        if path not in files:
            files.append(path)
    manifest.write_text(''.join(hashlib.sha256((directory / f).read_bytes()).hexdigest() + '  ' + f + '\n' for f in files))


if __name__ == '__main__':
    configure(sys.argv[1])
