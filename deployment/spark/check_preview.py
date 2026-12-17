"""Offline preview checks. No device access or spool submission."""
import asyncio
import base64
import importlib.util
import os
from pathlib import Path
import tempfile
import subprocess
import sys


def fixture(folder):
    # Generate two PDF pages with different text and orientation.
    parts = [
        '<< /Type /Catalog /Pages 2 0 R >>',
        '<< /Type /Pages /Count 2 /Kids [3 0 R 4 0 R] >>',
    ]
    for i, box in enumerate(['595 842', '842 595']):
        parts.append(f'<< /Type /Page /Parent 2 0 R /MediaBox [0 0 {box}] /Contents {5+i} 0 R /Resources << /Font << /F1 7 0 R >> >> >>')
    for label in ['Portrait 1', 'Landscape 2']:
        line = f'BT /F1 36 Tf 80 380 Td ({label}) Tj ET\n'
        parts.append(f'<< /Length {len(line)} >>\nstream\n{line}endstream')
    parts.append('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>')
    data = '%PDF-1.4\n'
    offsets = []
    for i, part in enumerate(parts):
        offsets.append(len(data))
        data += f'{i+1} 0 obj\n{part}\nendobj\n'
    start = len(data)
    data += 'xref\n0 8\n0000000000 65535 f \n'
    data += ''.join(f'{value:010d} 00000 n \n' for value in offsets)
    data += f'trailer\n<< /Size 8 /Root 1 0 R >>\nstartxref\n{start}\n%%EOF\n'
    (folder/'document.pdf').write_bytes(data.encode('ascii'))


async def check(root, folder):
    (folder/'print.key').write_bytes(b'x'*64)
    os.environ['CREDENTIALS_DIRECTORY'] = str(folder)
    spec = importlib.util.spec_from_file_location('bridge', root/'bridge.py')
    bridge = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(bridge)
    fixture(folder)
    def isolated(*cmd, **options):
        assert cmd[0] == '/usr/bin/python3' and cmd[3] == '/opt/imc-print/convert.py'
        return subprocess.check_output([*cmd[:3], str(root/'convert.py'), *cmd[4:]], **options).decode()
    bridge.run = isolated
    assert bridge.convert(folder) == 2
    request = dict(op='preview', job='1'*32, owner='2'*64)
    bridge.jobs[request['job']] = dict(phase='prepared', owner=request['owner'], folder=folder,
                                       pages=2, until=bridge.time.time()+600)
    images = []
    for page in (1, 2):
        result = await bridge.handle(dict(request, page=page))
        image = base64.b64decode(result['image'], validate=True)
        assert image.startswith(b'\xff\xd8\xff') and len(image) <= 285000 and result['page'] == page
        images.append(image)
    assert images[0] != images[1]
    for bad in [dict(page=0), dict(page=3), dict(page=True), dict(page=1, owner='3'*64)]:
        try:
            await bridge.handle({**request, **bad})
        except bridge.Problem:
            continue
        raise AssertionError('Invalid preview accepted')
    assert not list(folder.glob('*.jpg'))
    print('OK: isolated PDF conversion, two distinct page previews, bounds, ownership')


if __name__ == '__main__':
    with tempfile.TemporaryDirectory() as directory:
        asyncio.run(check(Path(__file__).resolve().parent, Path(directory)))
