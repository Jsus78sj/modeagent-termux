#!/usr/bin/env python3
"""ModeAgent loopback web client. No external Python dependencies."""
import argparse
import http.client
import ipaddress
import json
import mimetypes
from pathlib import Path
import re
import secrets
import ssl
import threading
import time
from http import HTTPStatus
from http.cookies import SimpleCookie, CookieError
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import parse_qs, quote, urlencode, urljoin, urlsplit

SITE = Path(__file__).resolve().parent / 'site'
LEGACY = 'http://107.172.78.104'
ASSET_HOSTS = frozenset({'files.sarvamusercontent.com'})
ID = r'[A-Za-z0-9_-]{1,128}'
ROUTE = re.compile(rf'/api/conversations/({ID})/(messages|state|files|send|responses/({ID})|download/({ID}))\Z')
RANGE = re.compile(r'bytes=(?:[0-9]{1,18}-[0-9]{0,18}|-[0-9]{1,18})\Z')
STATIC = frozenset({'/', '/index.html', '/app.js', '/app.css', '/app.js.LEGAL.txt',
                    '/samples/modeagent-web-demo.zip', '/samples/demo-checklist.txt',
                    '/manifest.webmanifest', '/sw.js', '/icons/modeagent-192.png',
                    '/icons/modeagent-512.png', '/icons/modeagent-maskable-512.png'})
COOKIE = 'modeagent_local_session'
MAX_BODY = 65536
MAX_JSON = 4 * 1024 * 1024


class Problem(Exception):
    def __init__(self, status, code):
        self.status = status
        self.code = code
        super().__init__(code)


def validate_https_origin(value):
    u = urlsplit(value)
    if u.scheme != 'https' or not u.hostname or u.username is not None or u.password is not None \
            or u.path not in ('', '/') or u.query or u.fragment:
        raise ValueError('Use a verified HTTPS gateway origin, with no path or credentials.')
    if u.hostname == 'localhost' or u.hostname.endswith(('.localhost', '.local')):
        raise ValueError('The upstream must not point back to this phone.')
    try:
        address = ipaddress.ip_address(u.hostname)
    except ValueError:
        address = None
        if not re.fullmatch(r'(?=.{4,253}\Z)[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+', u.hostname):
            raise ValueError('Invalid upstream hostname.')
    if address and not address.is_global:
        raise ValueError('The upstream must be an official public address.')
    try:
        port = u.port
    except ValueError as e:
        raise ValueError('Invalid upstream port.') from e
    if port not in (None, 443):
        raise ValueError('A supported HTTPS gateway must listen on port 443.')
    return 'https://' + u.netloc.lower()


def is_id(value):
    return isinstance(value, str) and bool(re.fullmatch(ID, value))


def file_records(payload, depth=0):
    if depth>3: return []
    if isinstance(payload,list): return payload[:250]
    if isinstance(payload,dict):
        for key in ('files','artifacts','items','results','data'):
            if key in payload:
                rows=file_records(payload[key],depth+1)
                if rows:return rows
    return []


def normalize_file(item):
    if not isinstance(item,dict):return None
    nested=next((item[k] for k in ('artifact','file','data') if isinstance(item.get(k),dict)),{})
    d={**item,**nested}
    aid=next((d[k] for k in ('artifactId','artifact_id','fileId','file_id','aid','id') if is_id(d.get(k))),None)
    if not aid:return None
    name=next((d[k].strip() for k in ('filename','fileName','file_name','name','title')
               if isinstance(d.get(k),str) and d[k].strip()),aid)
    size=next((d[k] for k in ('sizeBytes','size_bytes','byteSize','size') if isinstance(d.get(k),(int,str))),0)
    try:size=max(0,min(int(size),10**15))
    except ValueError:size=0
    links=[d[k] for k in ('download_url','downloadUrl','direct_link','directLink','download_url_full','downloadUrlFull')
           if isinstance(d.get(k),str) and len(d[k])<=4096]
    return {'artifactId':aid,'filename':name[:140],'sizeBytes':size},links


class Gateway:
    def __init__(self, origin, mode):
        self.base = origin
        self.root = urlsplit(origin) if origin else None
        self.mode = mode
        self.tls = ssl.create_default_context()

    def open(self, url, method, payload, credential=None, accept='application/json', range_header=None, if_range=None,
             timeout=30, asset=False):
        u = urlsplit(url)
        same = (u.scheme, u.hostname, u.port) == (self.root.scheme, self.root.hostname, self.root.port)
        if not same and (not asset or u.scheme != 'https' or u.hostname not in ASSET_HOSTS or u.port not in (None,443)):
            raise Problem(502, 'redirect_blocked')
        if not u.hostname or u.username is not None or u.password is not None or u.fragment:
            raise Problem(502, 'bad_upstream_url')
        if u.scheme == 'http' and self.mode not in ('legacy', 'fixture'):
            raise Problem(502, 'https_required')
        if u.scheme not in ('http', 'https'):
            raise Problem(502, 'bad_upstream_url')
        headers = {'Accept': accept, 'Accept-Encoding': 'identity', 'User-Agent': 'ModeAgent-Termux/1.0'}
        if same and credential:
            token, session = credential
            headers['Authorization'] = 'Bearer ' + token
            if session:
                headers['X-Session-Token'] = session
        data = None
        if payload is not None:
            headers['Content-Type'] = 'application/json'
            data = json.dumps(payload, ensure_ascii=False).encode()
        if range_header:
            headers['Range'] = range_header
            if if_range:
                headers['If-Range'] = if_range
        args = (u.hostname, u.port)
        conn = (http.client.HTTPSConnection(*args, timeout=timeout, context=self.tls)
                if u.scheme == 'https' else http.client.HTTPConnection(*args, timeout=timeout))
        path = u.path or '/'
        if u.query:
            path += '?' + u.query
        try:
            conn.request(method, path, body=data, headers=headers)
            return conn, conn.getresponse()
        except BaseException:
            conn.close()
            raise

    def request(self, endpoint, payload, credential=None, sse=False):
        return self.open(self.base + endpoint, 'POST', payload, credential,
                         accept='text/event-stream' if sse else 'application/json', timeout=70 if sse else 30)

    def approved_artifact_link(self, url, cid, aid):
        try:
            u=urlsplit(url)
            if u.username is not None or u.password is not None or u.fragment or not u.hostname:return False
            if (u.scheme,u.hostname,u.port)==(self.root.scheme,self.root.hostname,self.root.port):
                return u.path in (f'/d/{cid}/{aid}',f'/mode/api/files/{cid}/{aid}')
            return u.scheme=='https' and u.hostname in ASSET_HOSTS and u.port in (None,443)
        except ValueError:
            return False

    def download(self, cid, aid, credential, range_header, if_range=None, metadata_link=None):
        url = urljoin(self.base+'/',metadata_link) if metadata_link else f'{self.base}/d/{cid}/{aid}'
        for _ in range(4):
            if not self.approved_artifact_link(url,cid,aid):
                raise Problem(502,'redirect_blocked')
            conn, res = self.open(url, 'GET', None, credential, accept='application/octet-stream',
                                  range_header=range_header, if_range=if_range, timeout=60, asset=True)
            if res.status not in (301, 302, 303, 307, 308):
                return conn, res
            location = res.getheader('Location')
            conn.close()
            if not location:
                raise Problem(502, 'redirect_blocked')
            following = urljoin(url, location)
            if urlsplit(url).scheme == 'https' and urlsplit(following).scheme != 'https':
                raise Problem(502, 'redirect_blocked')
            url = following
        raise Problem(502, 'redirect_blocked')


class Sessions:
    def __init__(self):
        self.lock = threading.Lock()
        self.data = {}

    def make(self, credential):
        sid = secrets.token_urlsafe(32)
        with self.lock:
            now = time.monotonic()
            self.data = {k:v for k,v in self.data.items() if v[0]>now}
            if len(self.data) >= 8:
                self.data.pop(next(iter(self.data)))
            self.data[sid] = (now+14400, credential)
        return sid

    def take(self, sid):
        with self.lock:
            value = self.data.get(sid)
            if value is None:
                return None
            if value[0] <= time.monotonic():
                self.data.pop(sid, None)
                return None
            return value[1]

    def end(self, sid):
        with self.lock:
            self.data.pop(sid, None)


class Server(ThreadingHTTPServer):
    daemon_threads = True
    allow_reuse_address = True

    def __init__(self, port, gateway):
        self.gateway = gateway
        self.sessions = Sessions()
        super().__init__(('127.0.0.1', port), Handler)
        self.origin = f'http://127.0.0.1:{self.server_port}'
        self.authority = f'127.0.0.1:{self.server_port}'


class Handler(BaseHTTPRequestHandler):
    protocol_version = 'HTTP/1.1'
    server_version = 'ModeAgentLocal'
    sys_version = ''

    def setup(self):
        super().setup()
        self.connection.settimeout(15)
        self.started_output = False

    def log_message(self, *unused):
        # Never log passwords, JWTs, prompts, signed URLs, or file names.
        pass

    def out(self, status, kind, body, headers=()):
        self.start(status, kind, (*headers, ('Content-Length', str(len(body)))))
        self.wfile.write(body)

    def start(self, status, kind, headers=()):
        self.started_output = True
        self.close_connection = True
        self.send_response(status)
        self.send_header('Content-Type', kind)
        self.send_header('Cache-Control', 'no-store')
        self.send_header('X-Content-Type-Options', 'nosniff')
        self.send_header('Referrer-Policy', 'no-referrer')
        self.send_header('Content-Security-Policy', "default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; manifest-src 'self'; worker-src 'self'; img-src 'self' data:; frame-ancestors 'none'; form-action 'none'; base-uri 'none'")
        self.send_header('Connection','close')
        for key,value in headers:
            self.send_header(key,value)
        self.end_headers()

    def send_json(self, status, data, headers=()):
        self.out(status, 'application/json; charset=utf-8', json.dumps(data,ensure_ascii=False).encode(), headers)

    def body(self):
        if self.headers.get('Transfer-Encoding') or self.headers.get('Expect'):
            raise Problem(400, 'bad_request')
        if self.headers.get_content_type() != 'application/json':
            raise Problem(415, 'json_required')
        try:
            size = int(self.headers.get('Content-Length','-1'))
            if not 0 <= size <= MAX_BODY:
                raise Problem(413, 'too_large')
            data = json.loads(self.rfile.read(size))
        except (ValueError, UnicodeError):
            raise Problem(400, 'bad_request') from None
        if not isinstance(data,dict):
            raise Problem(400, 'bad_request')
        return data

    def sid(self):
        try:
            c=SimpleCookie(self.headers.get('Cookie',''))
            v=c.get(COOKIE)
            return v.value if v and re.fullmatch(r'[A-Za-z0-9_-]{43}',v.value) else ''
        except CookieError:
            return ''

    def handle_expect_100(self):
        self.send_json(417, {'ok':False,'error':'expectation_failed'})
        return False

    def do_GET(self): self.dispatch()
    def do_POST(self): self.dispatch()

    def dispatch(self):
        try:
            if self.headers.get('Host') != self.server.authority or self.client_address[0] != '127.0.0.1':
                raise Problem(403,'local_only')
            request_origin = self.headers.get('Origin')
            if ((self.command=='POST' and request_origin!=self.server.origin) or
                (request_origin and request_origin!=self.server.origin) or
                self.headers.get('Sec-Fetch-Site')=='cross-site'):
                raise Problem(403,'origin_denied')
            if not self.path.startswith('/') or self.path.startswith('//'):
                raise Problem(400,'bad_request')
            url=urlsplit(self.path)
            path=url.path
            query=parse_qs(url.query, max_num_fields=3) if url.query else {}
            if path in STATIC and self.command=='GET' and not query:
                return self.static_file(path)
            if path=='/api/info' and self.command=='GET':
                return self.send_json(200,{'mode':self.server.gateway.mode,'signedIn':bool(self.server.sessions.take(self.sid()))})
            if self.server.gateway.mode=='demo':
                raise Problem(404,'demo_only')
            if path=='/api/login' and self.command=='POST' and not query:
                return self.login()
            if path=='/api/logout' and self.command=='POST' and not query:
                self.server.sessions.end(self.sid()); return self.send_json(200,{'ok':True},(('Set-Cookie',self.cookie('',0)),))
            cred=self.server.sessions.take(self.sid())
            if not cred:
                raise Problem(401,'signed_out')
            if path=='/api/conversations' and self.command=='GET':
                cursor=query.get('cursor',[''])[0]
                if set(query)-{'cursor'} or len(cursor)>768:
                    raise Problem(400,'bad_request')
                return self.bridge(cred,'GET','/v1/conversations?'+urlencode({'limit':50,**({'cursor':cursor} if cursor else {})}))
            if path=='/api/conversations' and self.command=='POST' and not query:
                title=self.body().get('title')
                if not isinstance(title,str) or not 1<=len(title.strip())<=80:
                    raise Problem(400,'bad_title')
                return self.bridge(cred,'POST','/v1/conversations',{'title':title.strip(),'name':title.strip()})
            route=ROUTE.fullmatch(path)
            if not route:
                raise Problem(404,'unknown_route')
            cid, op, rid, aid=route.groups()
            base=f'/v1/conversations/{cid}'
            if op=='messages' and self.command=='GET' and not query:
                return self.bridge(cred,'GET',base+'/messages?limit=200')
            if op=='state' and self.command=='GET' and not query:
                return self.bridge(cred,'GET',base)
            if rid and self.command=='GET' and not query:
                return self.bridge(cred,'GET',base+'/responses/'+rid)
            if op=='files' and self.command=='GET' and not query:
                return self.json_gateway('/mode/api/files/list',{'conversation_id':cid},cred,files_only=True)
            if aid and self.command=='GET':
                if set(query)-{'name'}:
                    raise Problem(400,'bad_request')
                return self.send_file(cid,aid,query.get('name',[''])[0],cred)
            if op=='send' and self.command=='POST' and not query:
                obj=self.body(); text=obj.get('text'); mid=obj.get('messageId')
                if not is_id(mid) or not isinstance(text,str) or not 1<=len(text.strip())<=16000:
                    raise Problem(400,'bad_prompt')
                wire={'id':cid,'message':{'id':mid,'role':'user','parts':[{'type':'text','text':text}]}}
                return self.bridge(cred,'POST','/v1/responses',wire,sse=True)
            raise Problem(405,'unknown_route')
        except Problem as e:
            if not self.started_output:
                self.send_json(e.status,{'ok':False,'error':e.code})
        except (BrokenPipeError,ConnectionResetError):
            return
        except (OSError,http.client.HTTPException,ValueError,UnicodeError):
            if not self.started_output:
                self.send_json(502,{'ok':False,'error':'gateway_unavailable'})

    def static_file(self,path):
        rel='index.html' if path=='/' else path[1:]
        file=SITE/rel
        if not file.is_file():
            raise Problem(404,'unknown_route')
        kind={'manifest.webmanifest':'application/manifest+json; charset=utf-8',
              'sw.js':'text/javascript; charset=utf-8'}.get(rel) or mimetypes.guess_type(rel)[0] or 'application/octet-stream'
        self.out(200,kind,file.read_bytes())

    @staticmethod
    def cookie(sid,age):
        return f'{COOKIE}={sid}; Path=/; HttpOnly; SameSite=Strict; Max-Age={age}'

    def login(self):
        body=self.body()
        if self.server.gateway.mode=='legacy' and body.get('acknowledgeUnencrypted') is not True:
            raise Problem(400,'warning_required')
        password=body.get('password')
        if not isinstance(password,str) or not 1<=len(password)<=512:
            raise Problem(400,'bad_password')
        conn,res=self.server.gateway.request('/accounts/api/restore',{'password':password})
        try:
            status=res.status
            if status==429:
                raise Problem(429,'rate_limited')
            if not 200<=status<300:
                raise Problem(401,'login_failed') if status in (400,401,403) else Problem(502,'gateway_unavailable')
            reply=self.read_json(res)
        finally:
            conn.close()
        account=reply.get('account')
        if not reply.get('ok') or not isinstance(account,dict):
            raise Problem(401,'login_failed')
        jwt=account.get('jwt'); session=account.get('session_token') or ''
        if not isinstance(jwt,str) or not jwt or len(jwt)>8192 or not isinstance(session,str) or len(session)>8192 \
                or re.search(r'[^\x21-\x7e]',jwt+session):
            raise Problem(502,'gateway_login_shape')
        self.server.sessions.end(self.sid())
        sid=self.server.sessions.make((jwt,session))
        self.send_json(200,{'ok':True},(('Set-Cookie',self.cookie(sid,14400)),))

    @staticmethod
    def read_json(res):
        content=res.read(MAX_JSON+1)
        if len(content)>MAX_JSON:
            raise Problem(502,'gateway_large_response')
        try:
            obj=json.loads(content)
        except (ValueError,UnicodeError):
            raise Problem(502,'gateway_json_invalid') from None
        if not isinstance(obj,dict):
            raise Problem(502,'gateway_json_invalid')
        return obj

    def json_gateway(self,endpoint,body,cred,files_only=False):
        conn,res=self.server.gateway.request(endpoint,body,cred)
        try:
            status=res.status
            if not 200<=status<300:
                return self.http_error(status,res.getheader('Retry-After'))
            reply=self.read_json(res)
            if files_only:
                # Recognize observed list dialects without exposing provider links to the browser.
                rows=filter(None,(normalize_file(row) for row in file_records(reply)))
                reply={'files':[f[0] for f in rows]}
            self.send_json(200,reply)
        finally:
            conn.close()

    def bridge(self,cred,method,path,body=None,sse=False):
        env={'service':'chat','method':method,'path':path}
        if body is not None: env['body']=body
        if not sse:
            return self.json_gateway('/mode/api/call',env,cred)
        env['stream']=True
        conn,res=self.server.gateway.request('/mode/api/call',env,cred,sse=True)
        try:
            if not 200<=res.status<300:
                return self.http_error(res.status,res.getheader('Retry-After'))
            if not (res.getheader('Content-Type') or '').lower().startswith('text/event-stream'):
                raise Problem(502,'gateway_stream_invalid')
            self.start(200,'text/event-stream; charset=utf-8')
            while True:
                block=res.read1(16384)
                if not block: break
                self.wfile.write(block)
                self.wfile.flush()
        finally:
            conn.close()

    def http_error(self,status,retry=None):
        if status not in (400,401,403,404,409,410,413,416,429,503): status=502
        headers=(('Retry-After',retry),) if retry and re.fullmatch(r'[0-9]{1,8}',retry) else ()
        self.send_json(status,{'ok':False,'error':'gateway_http_'+str(status)},headers)

    def send_file(self,cid,aid,name,cred):
        r=self.headers.get('Range')
        if r and not RANGE.fullmatch(r):
            raise Problem(416,'bad_range')
        v=self.headers.get('If-Range') or ''
        if len(v)>250 or any(not 32<=ord(ch)<127 for ch in v):
            raise Problem(400,'bad_range')
        conn=res=None
        fallback_error=None
        gateway=self.server.gateway
        try:
            try:
                conn,res=gateway.download(cid,aid,cred,r,v or None)
                if res.status in (401,403,404,410) or (res.status==200 and not self.file_content(res)):
                    fallback_error=Problem(res.status if res.status!=200 else 502,'file_unavailable')
                    conn.close();conn=res=None
            except Problem as e:
                fallback_error=e
            if res is None:
                conn,res=self.download_from_file_list(cid,aid,cred,r,v or None)
                if res is None: raise fallback_error or Problem(404,'file_unavailable')
            if res.status==416:
                range_value=res.getheader('Content-Range') or ''
                extra=(('Content-Range',range_value),) if re.fullmatch(r'bytes \*/[0-9]{1,18}',range_value) else ()
                return self.send_json(416,{'ok':False,'error':'range_unsatisfied'},extra)
            if res.status not in (200,206):
                return self.http_error(res.status,res.getheader('Retry-After'))
            if res.status==206:
                part=re.fullmatch(r'bytes ([0-9]{1,18})-([0-9]{1,18})/([0-9]{1,18})',res.getheader('Content-Range') or '')
                if not part or not r:
                    raise Problem(502,'gateway_file_invalid')
                begin,end,total=(int(n) for n in part.groups()); length=res.getheader('Content-Length')
                this_range=r[6:].split('-',1)
                if not 0<=begin<=end<total or (length is not None and length!=str(end-begin+1)) \
                    or (this_range[0] and begin!=int(this_range[0])) or (this_range[0] and this_range[1] and end>int(this_range[1])) \
                    or (not this_range[0] and (begin!=max(0,total-int(this_range[1])) or end!=total-1)):
                    raise Problem(502,'gateway_file_invalid')
            if not self.file_content(res):
                raise Problem(502,'gateway_file_invalid')
            name=(name or aid).replace('/','_').replace('\\','_')[:120]
            name=''.join(c for c in name if c.isprintable()) or 'download'
            headers=[('Content-Disposition',"attachment; filename=\"download\"; filename*=UTF-8''"+quote(name,safe=''))]
            for k in ('Content-Length','Content-Range','Accept-Ranges','ETag','Last-Modified'):
                v=res.getheader(k)
                if v and 0<len(v)<=250 and all(32<=ord(c)<127 for c in v): headers.append((k,v))
            self.start(res.status,'application/octet-stream',headers)
            while True:
                chunk=res.read1(65536)
                if not chunk: break
                self.wfile.write(chunk)
        finally:
            if conn is not None:conn.close()

    @staticmethod
    def file_content(res):
        kind=(res.getheader('Content-Type') or '').split(';',1)[0].strip().lower()
        return kind not in ('text/html','application/json','application/problem+json')

    def download_from_file_list(self,cid,aid,cred,byte_range,if_range):
        gateway=self.server.gateway
        conn,res=gateway.request('/mode/api/files/list',{'conversation_id':cid},cred)
        try:
            if not 200<=res.status<300:return None,None
            rows=list(filter(None,(normalize_file(row) for row in file_records(self.read_json(res)))))
        finally:
            conn.close()
        for item,links in rows:
            if item['artifactId']!=aid:continue
            tried=set()
            for link in links:
                candidate=urljoin(gateway.base+'/',link)
                if candidate==f'{gateway.base}/d/{cid}/{aid}' or candidate in tried or not gateway.approved_artifact_link(candidate,cid,aid):continue
                tried.add(candidate)
                try:c,r=gateway.download(cid,aid,cred,byte_range,if_range,link)
                except (Problem,OSError,http.client.HTTPException):
                    if len(tried)>=2:break
                    continue
                if (r.status in (200,206) and self.file_content(r)) or r.status in (416,429):return c,r
                c.close()
                if len(tried)>=2:break
            break
        return None,None


def main():
    parser=argparse.ArgumentParser(description='ModeAgent Web on 127.0.0.1 only')
    option=parser.add_mutually_exclusive_group()
    option.add_argument('--legacy-http', action='store_true',help='Opt in to the one known legacy HTTP gateway; credentials cannot be protected in transit.')
    option.add_argument('--upstream', help='Official, verified HTTPS gateway origin only.')
    parser.add_argument('--port',type=int,default=8765)
    args=parser.parse_args()
    if not 1024<=args.port<=65535:
        parser.error('Choose a port between 1024 and 65535.')
    if args.legacy_http:
        gateway=Gateway(LEGACY,'legacy')
        print('تحذير: كلمة المرور والجلسة والرسائل قد تُقرأ أو تُعدّل بين الجوال والسيرفر القديم. لا تسجّل الدخول إذا كنت لا تقبل هذا الخطر.')
    elif args.upstream:
        try:
            gateway=Gateway(validate_https_origin(args.upstream),'https')
        except ValueError as e:
            parser.error(str(e))
    else:
        gateway=Gateway(None,'demo')
    if not (SITE/'app.js').is_file():
        parser.error('The prebuilt site is missing. Extract the complete ZIP first.')
    with Server(args.port,gateway) as app:
        print(f'افتح في المتصفح: {app.origin}/   |  للإيقاف Ctrl+C',flush=True)
        try: app.serve_forever()
        except KeyboardInterrupt: pass


if __name__=='__main__':
    main()
