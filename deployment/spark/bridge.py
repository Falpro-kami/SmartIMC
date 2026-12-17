"""Private single-printer bridge. Never sends data to CUPS before explicit submit."""
import asyncio
import base64
import hashlib
import hmac
import json
import os
from pathlib import Path
import re
import shutil
import subprocess
import tempfile
import time
from aiohttp import web

QUEUE = 'HP_Laser_MFP_323sdn_1B_A0_1A'
DEVICE = 'ipp://192.168.2.109:631/ipp/print'
UUID = 'urn:uuid:16a65700-007c-1000-bb49-f8edfc1ba01a'
KEY = (Path(os.environ['CREDENTIALS_DIRECTORY']) / 'print.key').read_bytes().strip()
assert len(KEY) == 64
FORMATS = ('pdf', 'doc', 'docx', 'ppt', 'pptx', 'xls', 'xlsx', 'png', 'jpeg', 'jpg')
SIDES = ('one-sided', 'two-sided-long-edge', 'two-sided-short-edge')
jobs = {}
seen = {}
submit_lock = asyncio.Lock()
status_lock = asyncio.Lock()
render_slots = asyncio.Semaphore(2)
cached = (0, {})


class Problem(Exception):
    pass


def need(valid, message='文件已失效，请重新选择。'):
    if not valid:
        raise Problem(message)


def run(*args, timeout=6, cwd=None):
    return subprocess.run(args, cwd=cwd, check=True, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL,
                          timeout=timeout, env={'PATH': '/usr/bin:/bin', 'LC_ALL': 'C', 'HOME': str(cwd or '/tmp')}).stdout.decode(errors='replace')


def monitor():
    try:
        raw = run('ipptool', '-T', '4', '-tv', DEVICE, 'get-printer-attributes.test')
        attrs = dict(re.findall(r'^\s*([a-z-]+) \([^)]*\) = (.*)$', raw, re.M))
        need(attrs.get('printer-uuid') == UUID, '设备身份不匹配，请联系管理员。')
        state = attrs.get('printer-state', 'unknown')
        reasons = [r for r in attrs.get('printer-state-reasons', '').split(',') if r and r != 'none']
        toner = int(attrs.get('marker-levels', '-1').split(',')[0])
        queue = run('lpstat', '-p', QUEUE, '-a', QUEUE, timeout=3)
        count = max(int(attrs.get('queued-job-count', '0')), len(run('lpstat', '-o', QUEUE, timeout=3).splitlines()))
        accepting = attrs.get('printer-is-accepting-jobs') == 'true' and QUEUE+' accepting requests' in queue
        paper = 'iso_a4_' in attrs.get('media-ready', '')
        idle = (state == 'idle' and ' is idle.' in queue and not count and accepting and paper and toner != 0
                and not any(re.search('empty|jam|open|missing|paused|offline|error|needed|failure|full', r) for r in reasons))
        return dict(state=state, ready=idle, reasons=reasons, toner=toner, count=count,
                    accepting=accepting, paper=paper, busy='now printing' in queue)
    except (OSError, subprocess.SubprocessError, ValueError):
        return dict(state='offline', ready=False)


async def status(force=False):
    global cached
    async with status_lock:
        if force or time.monotonic()-cached[0] > 3:
            value = await asyncio.to_thread(monitor)
            cached = (time.monotonic(), value)
        return cached[1]


def convert(folder):
    try:
        out = run('/usr/bin/python3', '-I', '-B', '/opt/imc-print/convert.py', cwd=folder, timeout=32)
        return int(out.strip())
    except (OSError, subprocess.SubprocessError, ValueError):
        raise Problem('无法转换文件。请检查文件是否加密或损坏，或另存为 PDF 后重试。')


def dispose(job):
    if job.get('folder'):
        shutil.rmtree(job.pop('folder'), ignore_errors=True)


async def cleanup(app):
    async def sweep():
        while True:
            await asyncio.sleep(30)
            now = time.time()
            for key, job in list(jobs.items()):
                if job['until'] < now and job['phase'] not in ('converting', 'sending'):
                    dispose(jobs.pop(key))
            for key, expiry in list(seen.items()):
                if expiry < now:
                    seen.pop(key)
    task = asyncio.create_task(sweep())
    yield
    task.cancel()
    await asyncio.gather(task, return_exceptions=True)
    for job in jobs.values():
        dispose(job)


async def handle(e):
    global cached
    op = e['op']
    if op == 'status':
        return dict(device=await status())
    owner, token = e['owner'], e['job']
    need(re.fullmatch('[a-f0-9]{64}', owner) and re.fullmatch('[a-f0-9]{32}', token))
    now = time.time()
    if op == 'start':
        need(e['ext'] in FORMATS and 0 < e['size'] <= 20*1024*1024, '文件格式或大小不支持。')
        need((await status())['ready'], '打印机暂不可用，请在空闲时重试。')
        active = [j for j in jobs.values() if j.get('folder')]
        need(len(active) < 12 and sum(j['owner'] == owner for j in active) < 3, '待处理文件过多，请稍后再试。')
        need(token not in jobs)
        folder = Path(tempfile.mkdtemp())
        jobs[token] = dict(folder=folder, owner=owner, until=now+900, size=e['size'],
                           path=folder/('document.'+e['ext']), phase='upload', offset=0)
        return dict(job=token)
    job = jobs.get(token)
    need(job and job['owner'] == owner and job['until'] >= now)
    if op == 'cancel':
        if job['phase'] in ('upload', 'prepared'):
            dispose(jobs.pop(token))
        return {}
    if op == 'chunk':
        need(job['phase'] == 'upload')
        data = base64.b64decode(e['bytes'], validate=True)
        offset = e['offset']
        need(0 <= offset <= job['offset'] and len(data) == min(262144, job['size']-offset) and data)
        if offset == job['offset']:
            with job['path'].open('ab') as stream:
                stream.write(data)
            job['offset'] += len(data)
        else:
            with job['path'].open('rb') as stream:
                stream.seek(offset)
                need(stream.read(len(data)) == data)
        return dict(offset=job['offset'])
    if op == 'prepare':
        if job['phase'] == 'prepared':
            return dict(pages=job['pages'])
        need(job['phase'] == 'upload' and job['offset'] == job['size'])
        job['phase'] = 'converting'
        try:
            pages = await asyncio.to_thread(convert, job['folder'])
            need(0 < pages <= 200, '单个文件最多支持 200 页，请拆分后再打印。')
            job.update(pages=pages, phase='prepared', until=time.time()+900)
            return dict(pages=pages)
        except BaseException:
            dispose(jobs.pop(token))
            raise
    if op == 'preview':
        page = e.get('page')
        need(job['phase'] == 'prepared' and job.get('folder'))
        need(type(page) is int and 1 <= page <= job['pages'], '页码超出范围。')
        async with render_slots:
            folder = job.get('folder')
            need(folder and job['phase'] == 'prepared' and job['until'] > time.time())
            try:
                image = await asyncio.to_thread(run, '/usr/bin/python3', '-I', '-B',
                    '/opt/imc-print/convert.py', str(page), cwd=folder, timeout=12)
            except (OSError, subprocess.SubprocessError):
                raise Problem('此页预览失败，请重试。')
            need(job.get('folder') == folder and job['phase'] == 'prepared' and job['until'] > time.time())
            return dict(page=page, image=image.strip())
    if op == 'result':
        return dict(phase=job['phase'], receipt=job.get('receipt', ''))
    need(op == 'submit' and e['sides'] in SIDES and 1 <= e['copies'] <= 10)
    async with submit_lock:
        if job['phase'] == 'accepted':
            return dict(phase='accepted', receipt=job['receipt'])
        need(job['phase'] == 'prepared' and job.get('folder'))
        need((await status(True))['ready'], '打印机不再空闲，请稍后再确认。')
        need(job['phase'] == 'prepared' and job.get('folder') and job['until'] > time.time())
        job['phase'] = 'sending'
        try:
            result = await asyncio.to_thread(run, 'lp', '-d', QUEUE, '-t', 'IMC-'+token[:8],
                '-n', str(e['copies']), '-o', 'sides='+e['sides'], '-o', 'media=A4',
                '-o', 'fit-to-page', str(job['folder']/'document.pdf'), timeout=10)
            match = re.search(re.escape(QUEUE)+r'-(\d+)', result)
            job.update(phase='accepted', receipt=match.group(1) if match else token[:8])
            return dict(phase='accepted', receipt=job['receipt'])
        except (OSError, subprocess.SubprocessError):
            job['phase'] = 'unknown'
            raise Problem('未能确认队列结果，请先检查打印机，避免重复打印。')
        finally:
            cached = (0, {})
            dispose(job)


async def route(request):
    raw = await request.read()
    signature = hmac.new(KEY, raw, hashlib.sha256).hexdigest()
    if not hmac.compare_digest(signature, request.headers.get('X-IMC-Signature', '')):
        raise web.HTTPUnauthorized()
    try:
        e = json.loads(raw)
        now = time.time()
        need(abs(e['time']/1000-now) < 90 and signature not in seen, '请求已失效。')
        seen[signature] = now+185
        return web.json_response(dict(ok=True, **await handle(e)))
    except Problem as error:
        return web.json_response(dict(ok=False, message=str(error)))
    except (KeyError, TypeError, ValueError, OSError):
        return web.json_response(dict(ok=False, message='请检查文件和打印设置。'))


if __name__ == '__main__':
    app = web.Application(client_max_size=384*1024)
    app.cleanup_ctx.append(cleanup)
    app.router.add_post('/imc-print', route)
    web.run_app(app, host='127.0.0.1', port=11436, access_log=None, print=None)

