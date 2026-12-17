"""Run from tests: python test_proxy.py. No production network is used."""
import http.client
import json
from fixture_gateway import start,ma,FILE,MOCK_LOGIN,MOCK_SESSION,MOCK_TOKEN


def req(app,method,path,payload=None,*,cookie=None,origin=None,host=None,extra=None):
    h={'Host':host or app.authority,'Origin':origin or app.origin}
    if cookie: h['Cookie']=cookie
    if extra: h.update(extra)
    if payload is not None:
        h['Content-Type']='application/json';payload=json.dumps(payload).encode()
    c=http.client.HTTPConnection('127.0.0.1',app.server_port,timeout=6)
    try:
        c.request(method,path,body=payload,headers=h);r=c.getresponse()
        return r.status,{k.lower():v for k,v in r.getheaders()},r.read()
    finally:c.close()


def main():
    app,gw=start()
    try:
        assert app.server_address[0]=='127.0.0.1'
        assert req(app,'GET','/api/info',host='evil.invalid')[0]==403
        assert req(app,'POST','/api/login',{'password':MOCK_LOGIN},origin='https://evil.invalid')[0]==403
        assert req(app,'GET','/api/info',extra={'Sec-Fetch-Site':'cross-site'})[0]==403
        assert req(app,'GET','/api/conversations')[0]==401 and gw.logins==0
        print('PASS loopback, foreign Host/origin and cross-site rejection, auth required')
        original=app.gateway.mode
        app.gateway.mode='legacy'
        assert req(app,'POST','/api/login',{'password':MOCK_LOGIN})[0]==400 and gw.logins==0
        app.gateway.mode=original
        assert req(app,'POST','/api/login',{'password':'not-real'})[0]==401
        status,headers,b=req(app,'POST','/api/login',{'password':MOCK_LOGIN})
        assert status==200 and b==b'{"ok": true}' and MOCK_TOKEN.encode() not in b and MOCK_SESSION.encode() not in b
        assert 'HttpOnly' in headers['set-cookie'] and 'SameSite=Strict' in headers['set-cookie']
        cookie=headers['set-cookie'].split(';')[0];kw={'cookie':cookie}
        print('PASS explicit legacy acknowledgement, login, local opaque cookie; no gateway auth leaks into response')
        assert req(app,'POST','/api/conversations/url',{'method':'GET','path':'https://bad.invalid/'},**kw)[0]==404
        assert req(app,'GET','/api/conversations/%2e%2e/messages',**kw)[0]==404
        assert req(app,'GET','/api/conversations',**kw)[0]==200
        assert json.loads(req(app,'POST','/api/conversations',{'title':'Test'},**kw)[2])['data']['id']=='newchat'
        assert b'old-user' in req(app,'GET','/api/conversations/testchat/messages',**kw)[2]
        assert b'activeResponseId' in req(app,'GET','/api/conversations/testchat/state',**kw)[2]
        print('PASS fixed routes only, list/create/history/active-state contract')
        status,h,b=req(app,'POST','/api/conversations/testchat/send',{'text':'synthetic','messageId':'wire-demo'},**kw)
        assert status==200 and h['content-type'].startswith('text/event-stream') and b'resp-demo' in b and b'text-delta' in b and b'[DONE]' not in b
        status,h,b=req(app,'GET','/api/conversations/testchat/responses/resp-demo',**kw)
        assert status==200 and b'wire-demo' in b and gw.sends==1
        print('PASS SSE start/delta passthrough, broken stream, read-only status with exact wire ID')
        status,h,b=req(app,'GET','/api/conversations/testchat/files',**kw)
        assert status==200 and b'demo.zip' in b and b'private.invalid' not in b
        assert req(app,'GET','/api/conversations/testchat/download/artifact?name=demo.zip',**kw)[2]==FILE
        status,h,b=req(app,'GET','/api/conversations/testchat/download/artifact?name=demo.zip',**kw,extra={'Range':'bytes=15-','If-Range':'"sample-strong"'})
        assert status==206 and h['etag']=='"sample-strong"' and h['content-range'].startswith('bytes 15-') and b==FILE[15:] and gw.last_if_range=='"sample-strong"'
        status,h,b=req(app,'GET','/api/conversations/testchat/download/artifact',**kw,extra={'Range':'bytes=999999-'})
        assert status==416 and h['content-range']==f'bytes */{len(FILE)}'
        assert req(app,'GET','/api/conversations/testchat/download/artifact',**kw,extra={'Range':'bytes=0-2,5-10'})[0]==416
        assert req(app,'GET','/api/conversations/testchat/download/html',**kw)[0]==502
        assert req(app,'GET','/api/conversations/testchat/download/bad-redirect',**kw)[0]==502
        print('PASS sanitized listing, full bytes, 206 resume headers, 416 handling, reject HTML/error and unapproved redirects')
        gw.artifact_scenario=True; gw.file_checks=0
        for _ in range(2):
            assert json.loads(req(app,'GET','/api/conversations/testchat/files',**kw)[2])=={'files':[]}
        status,h,b=req(app,'GET','/api/conversations/testchat/files',**kw)
        assert status==200 and json.loads(b)=={'files':[{'artifactId':'source-zip','filename':'M3UPlayer-source.zip','sizeBytes':len(FILE)}]}
        assert b'private.invalid' not in b and b'directLink' not in b
        status,h,b=req(app,'GET','/api/conversations/testchat/download/source-zip',**kw,extra={'Range':'bytes=15-'})
        assert status==206 and b==FILE[15:]
        assert req(app,'GET','/api/conversations/testchat/download/M3UPlayer.apk',**kw)[0]==404
        assert not app.gateway.approved_artifact_link(app.gateway.base+'/mode/api/files/newchat/source-zip','testchat','source-zip')
        print('PASS delayed nested file listing, sanitized metadata, exact-ID download fallback and range, unconfirmed name stays unavailable')
        assert req(app,'POST','/api/logout',{},**kw)[0]==200
        assert req(app,'GET','/api/conversations',**kw)[0]==401
        for v in ('http://example.com','https://127.0.0.1/','https://example.com:3128','https://foo@example.com','https://example.com/api?q=1'):
            try:ma.validate_https_origin(v)
            except ValueError:continue
            raise AssertionError('unsafe origin accepted')
        assert ma.validate_https_origin('https://example.com')=='https://example.com'
        print('PASS logout invalidates local session; custom upstream requires a verified HTTPS-shaped origin')
        with ma.Server(0,ma.Gateway(None,'demo')) as demo:
            import threading
            threading.Thread(target=demo.serve_forever,daemon=True).start()
            try:
                assert json.loads(req(demo,'GET','/api/info')[2])['mode']=='demo'
                assert req(demo,'POST','/api/login',{'password':MOCK_LOGIN})[0]==404
                status,h,body=req(demo,'GET','/manifest.webmanifest')
                manifest=json.loads(body)
                assert status==200 and h['content-type'].startswith('application/manifest+json')
                assert (manifest['start_url'],manifest['scope'],manifest['display'],manifest['lang'],manifest['dir'])==('/','/','standalone','ar','rtl')
                for icon in manifest['icons']:
                    n=int(icon['sizes'].split('x')[0]); status,h,body=req(demo,'GET',icon['src'])
                    assert status==200 and h['content-type']=='image/png' and body.startswith(b'\x89PNG\r\n\x1a\n')
                    assert tuple(int.from_bytes(body[i:i+4],'big') for i in (16,20))==(n,n)
                assert {i['purpose'] for i in manifest['icons']}=={'any','maskable'}
                status,h,body=req(demo,'GET','/sw.js')
                assert status==200 and h['content-type'].startswith('text/javascript') and b"credentials:'omit'" in body
                assert "manifest-src 'self'; worker-src 'self'" in h['content-security-policy']
                assert req(demo,'GET','/sw.js',host='evil.invalid')[0]==403
                assert req(demo,'GET','/not-static')[0]==404
                print('PASS loopback-only manifest, standalone RTL, launcher icon geometry and service-worker routes')
                print('PASS default demo refuses any sign-in attempt')
            finally:demo.shutdown()
    finally:
        app.shutdown();gw.shutdown();app.server_close();gw.server_close()

if __name__=='__main__':main()
