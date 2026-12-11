"""Build an installable archive from plugin sources, excluding local papers and editor state."""
import json
from pathlib import Path
from zipfile import ZIP_DEFLATED, ZipFile, ZipInfo

ROOT = Path(__file__).resolve().parents[1]
SOURCES = (
    'LICENSE', 'README.md', 'docs/guide.md', 'docs/demo.svg', '.agents/plugins/marketplace.json',
    '.claude-plugin/*.json', '.codex-plugin/plugin.json', 'hosts/*/hooks.json',
    'hosts/*.py', 'hosts/*/*.py', 'skills/open/SKILL.md', 'core/*.py', 'core/editor.html',
    'core/tex.gitattributes', 'core/static/*.js', 'core/static/*.css',
    'google-docs/*.js', 'google-docs/*.html', 'google-docs/*.json', 'google-docs/*.sh',
    'example/main.tex', 'example/refs.bib', 'example/sections/intro.tex',
    'example/sections/method.tex', 'example/sections/results.tex',
)


def build():
    versions = {json.loads((ROOT / folder / 'plugin.json').read_text())['version']
                for folder in ('.claude-plugin', '.codex-plugin')}
    if len(versions) != 1:
        raise ValueError('Set the same release version in both plugin manifests.')
    archive = ROOT / 'dist' / f'pairpage-{versions.pop()}.zip'
    files = []
    for pattern in SOURCES:
        matches = sorted(ROOT.glob(pattern))
        if not matches:
            raise FileNotFoundError(pattern)
        files.extend(matches)
    archive.parent.mkdir(exist_ok=True)
    with ZipFile(archive, 'w') as package:
        for file in files:
            entry = ZipInfo('pairpage/' + file.relative_to(ROOT).as_posix())
            entry.external_attr = 0o100644 << 16
            package.writestr(entry, file.read_bytes(), compress_type=ZIP_DEFLATED)
    return archive


if __name__ == '__main__':
    print(build())
