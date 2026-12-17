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


def preview(page):
    # Render the exact PDF that will be given to CUPS, with the same isolation
    # as the original conversion. No preview file survives this process.
    restrict()
    import base64
    from io import BytesIO
    from PIL import Image
    if not 1 <= page <= 200:
        raise ValueError()
    pixels = subprocess.check_output(['pdftoppm', '-f', str(page), '-l', str(page),
        '-singlefile', '-scale-to', '1584', '-gray', 'document.pdf'], timeout=9)
    with Image.open(BytesIO(pixels)) as source:
        sheet = (1584, 1120) if source.width > source.height else (1120, 1584)
        canvas = Image.new('L', sheet, 255)
        source.thumbnail(sheet)
        canvas.paste(source, ((sheet[0]-source.width)//2, (sheet[1]-source.height)//2))
    # Keep even full-page scans within the cloud response budget.
    for quality in (88, 70, 50, 35):
        out = BytesIO()
        canvas.save(out, 'JPEG', quality=quality, optimize=True)
        if out.tell() <= 285000:
            print(base64.b64encode(out.getvalue()).decode('ascii'))
            return
        canvas.thumbnail((int(canvas.width*.84), int(canvas.height*.84)))
    raise ValueError()


if __name__ == '__main__':
    if len(sys.argv) == 1:
        convert()
    else:
        preview(int(sys.argv[1]))

