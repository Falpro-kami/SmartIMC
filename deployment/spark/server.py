"""Single-model inference gateway. Only the explicitly listed paths reach Ollama."""
import asyncio
import hashlib
import hmac
import json
import math
import os
import re
from pathlib import Path
import time
from collections import deque
import aiohttp
from aiohttp import web

MODEL = 'qwen3:8b'
ROOT = Path(__file__).resolve().parent
BASE = 'http://127.0.0.1:11434'
SECRETS = json.loads((Path(os.environ['CREDENTIALS_DIRECTORY']) / 'access.json').read_text())
TOKENS = {SECRETS['chat'], SECRETS['api']}
assert len(TOKENS) == 2 and all(len(t) == 64 for t in TOKENS)
STATIC = {'/':'index.html', '/app.js':'app.js', '/style.css':'style.css', '/mark.svg':'mark.svg'}
CONTROL = asyncio.Semaphore(2)
RECENT = deque()
BAD = deque()

def fail(code, detail, kind='invalid_request_error'):
    return web.json_response({'error':{'message':detail, 'type':kind, 'code':code}},status=code)

def secure_headers(response):
    response.headers.update({
        'Cache-Control':'private, no-store, no-transform',
        'X-Content-Type-Options':'nosniff','X-Frame-Options':'DENY',
        'Content-Security-Policy':"default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self'; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
        'Referrer-Policy':'no-referrer','X-Accel-Buffering':'no',
        'Permissions-Policy':'camera=(), microphone=(), geolocation=()'})

async def on_prepare(req, res):
    secure_headers(res)

def limit(q, count, period):
    now=time.monotonic()
    while q and q[0] < now-period:
        q.popleft()
    if len(q)>=count:
        return True
    q.append(now)
    return False

async def print_proxy(req):
    sig = req.headers.get('X-IMC-Signature', '')
    if not re.fullmatch('[0-9a-f]{64}', sig):
        raise web.HTTPUnauthorized()
    data = await req.clone(client_max_size=384*1024).read()
    async with req.app[HTTP].post('http://127.0.0.1:11436/imc-print', data=data,
            headers={'X-IMC-Signature':sig}, allow_redirects=False,
            timeout=aiohttp.ClientTimeout(total=46)) as result:
        if result.status != 200:
            return fail(result.status, '请求未通过验证')
        return web.Response(body=await result.read(), content_type='application/json')

@web.middleware
async def guard(req, handler):
    if req.path == '/imc-print' and req.method == 'POST':
        return await handler(req)
    if req.path in STATIC and req.method in ('GET','HEAD'):
        return await handler(req)
    if req.method not in ('POST','GET','HEAD'):
        return fail(405, 'Method not allowed')
    auth=req.headers.get('Authorization','')
    digest=hashlib.sha256(auth[7:].encode()).hexdigest() if auth.startswith('Bearer ') else '-'
    valid=sum(hmac.compare_digest(digest,t) for t in TOKENS)
    if not valid:
        if limit(BAD, 30, 60):
            return fail(429,'请稍后重试')
        return fail(401,'访问密钥无效','authentication_error')
    if req.headers.get('Sec-Fetch-Site')=='cross-site':
        return fail(403,'跨站调用已关闭')
    try:
        return await handler(req)
    except web.HTTPRequestEntityTooLarge:
        return fail(413,'请求过大，请精简上下文')
    except (aiohttp.ClientError,asyncio.TimeoutError):
        return fail(503,'Ollama 服务未就绪，请稍后重试','server_error')
    except (ValueError,TypeError,OverflowError):
        return fail(400,'请求参数不正确，请检查消息格式和模型名称')

async def assets(req):
    path=ROOT/'public'/STATIC[req.path]
    ty={'.js':'text/javascript','.svg':'image/svg+xml','.html':'text/html','.css':'text/css'}[path.suffix]
    return web.Response(body=path.read_bytes(),content_type=ty,charset='utf-8')

async def models(req):
    async with req.app[HTTP].get(BASE+'/api/tags',timeout=aiohttp.ClientTimeout(total=5)) as res:
        res.raise_for_status()
        available=[m for m in (await res.json())['models'] if m['name']==MODEL]
    if req.path=='/api/tags':
        return web.json_response({'models':available})
    return web.json_response({'object':'list','data':[{'id':MODEL,'object':'model','created':0,'owned_by':'local'} for m in available]})

def number(value,lo,hi):
    if type(value) not in (int,float) or not math.isfinite(value) or not lo<=value<=hi:
        raise ValueError
    return value

def chat_tools(items, calls=False):
    # Forward function metadata only. The caller executes its own tools.
    if not isinstance(items, list) or len(items)>12:
        raise ValueError
    result=[]
    for item in items:
        if not isinstance(item, dict) or item.get('type','function')!='function':
            raise ValueError
        fn=item.get('function')
        if not isinstance(fn,dict) or not isinstance(fn.get('name'),str) or not re.fullmatch(r'[a-zA-Z0-9_-]{1,64}',fn['name']):
            raise ValueError
        key='arguments' if calls else 'parameters'
        if not isinstance(fn.get(key),dict):
            raise ValueError
        clean={'name':fn['name'],key:fn[key]}
        if not calls:
            if not isinstance(fn.get('description',''),str):
                raise ValueError
            clean['description']=fn.get('description','')[:2000]
        result.append({'type':'function','function':clean})
    return result

def request_body(raw, path):
    if not isinstance(raw,dict) or raw.get('model',MODEL)!=MODEL:
        raise ValueError
    compat=path.startswith('/v1/')
    stream=raw.get('stream',not compat)
    if type(stream)!=bool:
        raise ValueError
    out={'model':MODEL,'stream':stream}
    if path=='/api/generate':
        rawmsgs=[{'role':'user','content':raw.get('prompt')}]
        if raw.get('system'):
            rawmsgs.insert(0,{'role':'system','content':raw['system']})
    else:
        rawmsgs=raw.get('messages')
    if not isinstance(rawmsgs,list) or not 1<=len(rawmsgs)<=64:
        raise ValueError
    native_chat=path=='/api/chat'
    if native_chat and raw.get('tools'):
        out['tools']=chat_tools(raw['tools'])
    msgs=[]
    for msg in rawmsgs:
        if not isinstance(msg,dict) or not isinstance(msg.get('content'),str):
            raise ValueError
        if msg.get('role') not in ('system','user','assistant') and not (native_chat and msg.get('role')=='tool'):
            raise ValueError
        clean={'role':msg['role'],'content':msg['content']}
        if native_chat and msg['role']=='assistant' and msg.get('tool_calls'):
            clean['tool_calls']=chat_tools(msg['tool_calls'],calls=True)
        msgs.append(clean)
    if not msgs[-1]['content'].strip() or sum(len(x['content']) for x in msgs)>24000:
        raise ValueError
    if path=='/api/generate':
        out['prompt']=msgs[-1]['content']
        if len(msgs)>1:
            out['system']=msgs[0]['content']
    else:
        out['messages']=msgs
    if compat:
        out['max_tokens']=int(number(raw.get('max_completion_tokens',raw.get('max_tokens',4096)),1,4096))
        out['temperature']=number(raw.get('temperature',0.7),0,2)
        if 'top_p' in raw:
            out['top_p']=number(raw['top_p'],0,1)
        if raw.get('reasoning_effort') in ['none','low','medium','high']:
            out['reasoning_effort']=raw['reasoning_effort']
        if raw.get('response_format')=={'type':'json_object'}:
            out['response_format']={'type':'json_object'}
    else:
        options=raw.get('options',{})
        if not isinstance(options,dict) or type(raw.get('think',False))!=bool:
            raise ValueError
        out.update(keep_alive='15m',think=raw.get('think',False),
                   options={'num_ctx':16384, 'temperature':number(options.get('temperature',0.7),0,2),
                            'num_predict':int(number(options.get('num_predict',4096),1,4096))})
        if raw.get('format')=='json':
            out['format']='json'
    return out

async def generate(req):
    if req.content_type!='application/json' or req.headers.get('Content-Encoding','identity').lower()!='identity':
        return fail(415,'请使用 application/json')
    raw=await asyncio.wait_for(req.json(),10)
    body=request_body(raw,req.path)
    if CONTROL.locked() or limit(RECENT,35,60):
        return fail(429,'模型繁忙，请稍后再试','rate_limit_error')
    async with CONTROL:
        async with req.app[HTTP].post(BASE+req.path,json=body,allow_redirects=False) as upstream:
            if upstream.status!=200:
                return fail(503 if upstream.status>=500 or upstream.status==404 else 400,
                            '本地模型未就绪或不支持该请求，请检查模型状态及参数')
            if not body['stream']:
                return web.Response(body=await upstream.read(),content_type='application/json')
            stream=web.StreamResponse()
            stream.content_type='text/event-stream' if req.path.startswith('/v1/') else 'application/x-ndjson'
            await stream.prepare(req)
            try:
                async for piece in upstream.content.iter_any():
                    await stream.write(piece)
                await stream.write_eof()
            except (ConnectionError,aiohttp.ClientError,asyncio.TimeoutError):
                stream.force_close()
            return stream

HTTP=web.AppKey('http',aiohttp.ClientSession)
async def lifespan(app):
    timeout=aiohttp.ClientTimeout(total=360,sock_connect=5,sock_read=150)
    async with aiohttp.ClientSession(timeout=timeout,trust_env=False) as http:
        app[HTTP]=http
        yield

app=web.Application(middlewares=[guard],client_max_size=128*1024)
app.cleanup_ctx.append(lifespan)
app.router.add_post('/imc-print', print_proxy)
app.on_response_prepare.append(on_prepare)
for route in STATIC:
    app.router.add_get(route,assets)
for route in ('/v1/models','/api/tags'):
    app.router.add_get(route,models)
for route in ('/api/generate','/api/chat','/v1/chat/completions'):
    app.router.add_post(route,generate)
if __name__=='__main__':
    web.run_app(app,host='127.0.0.1',port=11435,access_log=None,handler_cancellation=True,print=None)
