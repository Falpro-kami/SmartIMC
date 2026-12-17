"""Run document parsers with a private working directory and Landlock restrictions."""
import ctypes
import os
from pathlib import Path
import re
import resource
import subprocess
import sys

def restrict():
    # Linux arm64, Landlock ABI 4+. Fail closed on kernels without TCP rules.
    libc = ctypes.CDLL(None, use_errno=True)
    def checked(value):
        if value < 0:
            raise OSError(ctypes.get_errno(), 'Landlock')
        return value
    checked(libc.prctl(38, 1, 0, 0, 0))
    rights = (1 << 15)-1
    attr = (ctypes.c_uint64 * 2)(rights, 3)
    rules = checked(libc.syscall(444, ctypes.byref(attr), 16, 0))
    for name in ['/usr', '/etc/fonts', '/etc/libreoffice', '/etc/ld.so.cache', '/etc/localtime',
                 '/tmp', '/etc/papersize', '/var/cache/fontconfig', '/dev/null', '/dev/urandom', '/proc/self', '.']:
        if not os.path.exists(name):
            continue
        # LibreOffice creates and unlinks an IPC socket under systemd PrivateTmp.
        mask = (1 << 9 | 1 << 5) if name == '/tmp' else rights if name == '.' else 13 if os.path.isdir(name) else 6 if name == '/dev/null' else 4
        fd = os.open(name, os.O_PATH)
        path = (ctypes.c_uint64 * 2)(mask, fd)
        checked(libc.syscall(445, rules, 1, ctypes.byref(path), 0))
        os.close(fd)
    checked(libc.syscall(446, rules, 0))
    os.close(rules)
    resource.setrlimit(resource.RLIMIT_FSIZE, (128 << 20, 128 << 20))
    resource.setrlimit(resource.RLIMIT_CPU, (24, 25))


def convert():
    restrict()
    folder = Path.cwd()
    os.environ.update(HOME=str(folder), TMPDIR=str(folder), SAL_USE_VCLPLUGIN='svp')
    doc, = folder.glob('document.*')
    pdf = folder/'document.pdf'
    if doc.suffix in ('.png', '.jpg', '.jpeg'):
        from PIL import Image, ImageOps
        with Image.open(doc, formats=['JPEG','PNG']) as src:
            if src.width*src.height > 45000000:
                raise ValueError()
            image = ImageOps.exif_transpose(src).convert('RGBA')
            image.thumbnail((2360, 3388))
            page = Image.new('RGB', (2480, 3508), 'white')
            page.paste(image, ((2480-image.width)//2, (3508-image.height)//2), image)
            page.save(pdf, resolution=300)
    elif doc != pdf:
        subprocess.run(['soffice', '-env:UserInstallation='+(folder/'profile').as_uri(),
            '--headless', '--norestore', '--convert-to', 'pdf', '--outdir', str(folder), str(doc)],
            stdout=subprocess.DEVNULL, check=True, timeout=24)
    if not pdf.is_file() or pdf.is_symlink() or pdf.stat().st_size > 128*1024**2:
        raise ValueError()
    info = subprocess.check_output(['pdfinfo', str(pdf)], timeout=4).decode(errors='replace')
    if not re.search(r'^Encrypted:\s+no', info, re.M):
        raise ValueError()
    print(int(re.search(r'^Pages:\s+(\d+)', info, re.M)[1]))


if __name__ == '__main__':
    convert()

