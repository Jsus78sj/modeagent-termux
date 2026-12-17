"""A local fake gateway. All tokens, data and passwords here are synthetic."""
import importlib.util
import json
from pathlib import Path
import sys
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import threading
import time

ROOT = Path(__file__).resolve().parents[1]
SPEC=importlib.util.spec_from_file_location('modeagent',ROOT/'modeagent.py')
ma=importlib.util.module_from_spec(SPEC);SPEC.loader.exec_module(ma)
MOCK_TOKEN='token-mock-not-secret'; MOCK_SESSION='session-mock-not-secret'; MOCK_LOGIN='fixture-access-only'
FILE=(ROOT/'site/samples/modeagent-web-demo.zip').read_bytes()
NAMES='\n**الملفات:**\n- M3UPlayer.apk\n- M3UPlayer-source.zip'
EXPECTED='وصل هذا الجزء من الرد قبل انقطاع البث. استُعيد نفس الرد من السيرفر التجريبي.'
class Mock(BaseHTTPRequestHandler):
    def log_message(self,*unused): pass
    def output(self,d,n=200):
        b=json.dumps(d,ensure_ascii=False).encode(); self.send_response(n); self.send_header('Content-Type','application/json');self.send_header('Content-Length',str(len(b))); self.end_headers(); self.wfile.write(b)
    def incoming(self): return json.loads(self.rfile.read(int(self.headers.get('Content-Length',0))))
    def auth(self): return self.headers.get('Authorization')=='Bearer '+MOCK_TOKEN and self.headers.get('X-Session-Token')==MOCK_SESSION
    def do_POST(self):
        b=self.incoming(); s=self.server
        if self.path=='/accounts/api/restore':
            s.logins+=1
            if b!={'password':MOCK_LOGIN}: return self.output({'ok':False},401)
            return self.output({'ok':True,'account':{'user':'Demo','jwt':MOCK_TOKEN,'session_token':MOCK_SESSION,'password':'never forward me'}})
        if not self.auth(): return self.output({'ok':False},403)
        if self.path=='/mode/api/files/list':
            if b.get('conversation_id') not in ('testchat','newchat'): return self.output({},404)
            s.file_checks+=1
            if s.artifact_scenario:
                if s.file_checks<3:return self.output({'data':{'files':[]}})
                return self.output({'data':{'artifacts':{'items':[{'artifact':{'artifact_id':'source-zip','fileName':'M3UPlayer-source.zip','size_bytes':len(FILE),'downloadUrl':'https://private.invalid/never-forward','directLink':'/mode/api/files/testchat/source-zip'}}]}}})
            return self.output({'data':{'files':[{'artifactId':'artifact','sizeBytes':len(FILE),'filename':'demo.zip','download_url':'https://private.invalid/never-forward'}]}})
        if self.path!='/mode/api/call' or b.get('service')!='chat': return self.output({},404)
        m=b['method']; p=b['path']
        if m=='GET' and p.startswith('/v1/conversations?'):
            return self.output({'data':{'data':[{'id':'testchat','title':'محادثة الاختبار المحلي'}],'hasMore':False}})
        if m=='POST' and p=='/v1/conversations':
            return self.output({'data':{'id':'newchat'}})
        if m=='GET' and '/messages' in p:
            history=[{'id':'old-user','role':'user','parts':[{'type':'text','text':'مثال سابق'}]}]
            if s.artifact_scenario:history.append({'id':'old-assistant','role':'assistant','parts':[{'type':'data-file-shared','data':{'artifactId':'artifact','filename':'history.zip','sizeBytes':len(FILE)}}]})
            return self.output({'data':{'data':history}})
        if m=='GET' and (p.endswith('/testchat') or p.endswith('/newchat')):
            return self.output({'data':{'activeResponseId':'resp-demo'}})
        if m=='GET' and p.endswith('/responses/resp-demo'):
            s.status_checks+=1
            running=s.status_checks==1
            parts=[{'type':'text','text':EXPECTED.split(' استُعيد')[0] if running else EXPECTED}]
            return self.output({'data':{'id':'resp-demo','inputMessageId':s.wire,'status':'in_progress' if running else 'completed','output':[{'id':'assistant-demo','role':'assistant','parts':parts}]}})
        if m=='POST' and p=='/v1/responses' and b.get('stream') is True:
            if b['body']['id'] not in ('testchat','newchat') or b['body']['message']['role']!='user': return self.output({},400)
            s.sends+=1; s.wire=b['body']['message']['id']; s.prompts.append(b['body']['message']['parts'][0]['text'])
            self.send_response(200);self.send_header('Content-Type','text/event-stream');self.end_headers()
            def ev(d):
                self.wfile.write(('data: '+json.dumps(d,ensure_ascii=False)+'\r\n\r\n').encode());self.wfile.flush()
            ev({'type':'start','responseId':'resp-demo','messageId':'assistant-demo'}); time.sleep(.12)
            if s.artifact_scenario:
                ev({'type':'data-file-shared','data':{'artifactId':'artifact','filename':'stream.zip','sizeBytes':len(FILE)}})
                ev({'type':'text-delta','delta':NAMES});self.wfile.write(b'data: [DONE]\n\n');self.wfile.flush();return
            ev({'type':'text-delta','delta':EXPECTED.split(' استُعيد')[0]}); time.sleep(.15)
            # Intentional EOF without [DONE]. Recovery must not POST a second prompt.
            return
        return self.output({},404)
    def do_GET(self):
        if not self.auth():return self.output({},401)
        if self.path.endswith('/bad-redirect'):
            self.send_response(302);self.send_header('Location','https://unexpected.invalid/path');self.end_headers();return
        if self.path.endswith('/html'):
            self.send_response(200);self.send_header('Content-Type','text/html');self.end_headers(); self.wfile.write(b'<html>fake error</html>');return
        if self.path not in ('/d/testchat/artifact','/d/newchat/artifact','/mode/api/files/testchat/source-zip'):return self.output({},404)
        chunk=self.headers.get('Range'); start=0
        self.server.last_if_range=self.headers.get('If-Range')
        if chunk:
            start=int(chunk.removeprefix('bytes=').split('-')[0]);
            if start>=len(FILE):
                self.send_response(416);self.send_header('Content-Range',f'bytes */{len(FILE)}');self.end_headers();return
        self.send_response(206 if chunk else 200);self.send_header('Content-Type','application/zip');self.send_header('Accept-Ranges','bytes');self.send_header('ETag','"sample-strong"');self.send_header('Content-Length',str(len(FILE)-start));
        if chunk:self.send_header('Content-Range',f'bytes {start}-{len(FILE)-1}/{len(FILE)}')
        self.end_headers();self.wfile.write(FILE[start:]);


def start(artifact_scenario=False):
    upstream=ThreadingHTTPServer(('127.0.0.1',0),Mock)
    upstream.artifact_scenario=artifact_scenario;upstream.file_checks=0
    upstream.logins=upstream.sends=upstream.status_checks=0;upstream.wire=None;upstream.prompts=[]
    threading.Thread(target=upstream.serve_forever,daemon=True).start()
    app=ma.Server(0,ma.Gateway(f'http://127.0.0.1:{upstream.server_port}','fixture'))
    threading.Thread(target=app.serve_forever,daemon=True).start()
    return app,upstream


if __name__=='__main__':
    app,upstream=start('--artifacts' in sys.argv)
    print(app.origin,flush=True)
    try:
        while sys.stdin.readline():pass
    finally:
        app.shutdown();upstream.shutdown()
