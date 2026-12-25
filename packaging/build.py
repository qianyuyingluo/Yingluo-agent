"""Run from the repository root after npm ci. Requires Windows x64, Edge and Python requests."""
from pathlib import Path
import base64, hashlib, json, os, shutil, subprocess, tempfile, zipfile
import requests

root=Path(__file__).resolve().parents[1]
os.chdir(root)
release=root/'release'
release.mkdir(exist_ok=True)
work=Path(tempfile.mkdtemp(prefix='setup-',dir=release))
payload=work/'payload'
payload.mkdir()
version=json.loads(Path('package.json').read_text())['version']
def run(*cmd):
    subprocess.run(cmd,check=True)
def download(url):
    response=requests.get(url,timeout=90)
    response.raise_for_status()
    return response.content

nsis=release/'nsis.7z'
if not nsis.exists():
    nsis.write_bytes(download('https://github.com/electron-userland/electron-builder-binaries/releases/download/nsis-3.0.4.1/nsis-3.0.4.1.7z'))
if base64.b64encode(hashlib.sha512(nsis.read_bytes()).digest()).decode()!='VKMiizYdmNdJOWpRGz4trl4lD++BvYP2irAXpMilheUP0pc93iKlWAoP843Vlraj8YG19CVn0j+dCo/hURz9+Q==':
    raise ValueError('Unexpected NSIS archive')
compiler=work/'nsis'
compiler.mkdir()
run('tar','-xf',nsis,'-C',compiler)
node='node-v24.21.0-win-x64'
base='https://nodejs.org/dist/v24.21.0/'
archive=release/(node+'.zip')
if not archive.exists():
    archive.write_bytes(download(base+archive.name))
checksum=hashlib.sha256(archive.read_bytes()).hexdigest()
if checksum+'  '+archive.name not in download(base+'SHASUMS256.txt').decode().splitlines():
    raise ValueError('Unexpected Node archive')
with zipfile.ZipFile(archive) as z:
    for name in ['node.exe','LICENSE']:
        (payload/name).write_bytes(z.read(node+'/'+name))

sdk=release/'WebView2.nupkg'
if not sdk.exists():
    sdk.write_bytes(download('https://api.nuget.org/v3-flatcontainer/microsoft.web.webview2/1.0.4402.50/microsoft.web.webview2.1.0.4402.50.nupkg'))
if hashlib.sha256(sdk.read_bytes()).hexdigest()!='ce932a5fc2e49a050839434eec3d31f8ff0b7cb8e2ffcc79cb541b256f4b1f2b':
    raise ValueError('Unexpected WebView2 SDK')
libs=['Microsoft.Web.WebView2.'+kind+'.dll' for kind in ['Core','WinForms']]
with zipfile.ZipFile(sdk) as z:
    for name in libs:
        (payload/name).write_bytes(z.read('lib/net462/'+name))
    (payload/'WebView2Loader.dll').write_bytes(z.read('runtimes/win-x64/native/WebView2Loader.dll'))
    (payload/'WebView2-LICENSE.txt').write_bytes(z.read('LICENSE.txt'))
run('node','packaging/icon.mjs',work/'app.ico')
csc=Path(os.environ['WINDIR'])/'Microsoft.NET/Framework64/v4.0.30319/csc.exe'
run(csc,'/nologo','/target:winexe','/platform:x64','/codepage:65001','/optimize+','/win32icon:'+str(work/'app.ico'),'/out:'+str(payload/'Yingluo Agent.exe'),*['/reference:'+str(payload/lib) for lib in libs],root/'packaging'/'Desktop.cs')
run('npm.cmd','run','build')
for name in ['server/ProjectPicker.cs','dist/index.html','dist/logo.svg','shared/endpoint.mjs','shared/context.mjs','README.md']:
    (payload/name).parent.mkdir(parents=True,exist_ok=True)
    shutil.copyfile(name,payload/name)
for folder,patterns in [('dist/assets',['*.js','*.css']),('server',['*.mjs'])]:
    (payload/folder).mkdir(parents=True,exist_ok=True)
    for pattern in patterns:
        for file in Path(folder).glob(pattern):
            shutil.copyfile(file,payload/file)
for name in ['diff','undici','ignore','gpt-tokenizer']:
    location=Path('node_modules')/name
    excluded = ['docs','scripts','types','*.map']
    if name == 'gpt-tokenizer':
        excluded.extend(['cjs','dist','src','data','*.d.ts','*.md','fixtures'])
    shutil.copytree(location,payload/location,ignore=shutil.ignore_patterns(*excluded))
with (payload/'ThirdPartyNotices.txt').open('w',encoding='utf8') as out:
    for name,meta in json.loads(Path('package-lock.json').read_text())['packages'].items():
        if name and not meta.get('dev') and Path(name).is_dir():
            print(name,meta.get('version'),meta.get('license'),file=out)
            for file in Path(name).glob('LICENSE*'):
                if file.is_file():
                    print(file.read_text(encoding='utf8',errors='replace'),file=out)
subprocess.run([payload/'node.exe', '--input-type=module', '-e',
    "import './server/api.mjs';import {openArchive} from './server/archive.mjs';openArchive(':memory:').close()"],
    check=True, cwd=payload)
files=[p.relative_to(payload) for p in payload.rglob('*') if p.is_file()]
if any(p.name.lower()=='apikey.txt' or p.name.startswith('.env') or p.suffix in ['.pem','.key','.log'] for p in files):
    raise ValueError('Sensitive file in staging area')
dirs=sorted({p.parent for p in files}|{parent for p in files for parent in p.parents if parent!=Path('.')},key=lambda p:-len(p.parts))
with (work/'remove.nsh').open('w',encoding='utf-8-sig') as out:
    for path in files:
        print('Delete "$INSTDIR\\'+str(path)+'"',file=out)
    for path in dirs:
        if path!=Path('.'):
            print('RMDir "$INSTDIR\\'+str(path)+'"',file=out)
script=Path('packaging/installer.nsi').read_text(encoding='utf8').replace('@VER@',version)
(work/'setup.nsi').write_text(script,encoding='utf-8-sig')
print('Staging:',work,flush=True)
run(compiler/'makensis.exe','/V2',work/'setup.nsi')
exe=release/('Yingluo-Agent-Desktop-Setup-'+version+'-x64.exe')
digest=hashlib.sha256(exe.read_bytes()).hexdigest()
manifest=release/'SHA256SUMS.txt'
previous=manifest.read_text(encoding='ascii').splitlines() if manifest.exists() else []
entries=[line for line in previous if not line.endswith('  '+exe.name)]
manifest.write_text('\n'.join([*entries,digest+'  '+exe.name])+'\n',encoding='ascii')
print(exe,exe.stat().st_size,digest)
portable=release/('Yingluo-Agent-Desktop-Portable-'+version+'-x64.zip')
with zipfile.ZipFile(portable,'w',compression=zipfile.ZIP_DEFLATED) as out:
    for file in files:
        out.write(payload/file,'Yingluo Agent Desktop/'+file.as_posix())
with zipfile.ZipFile(portable) as check:
    if check.testzip() is not None:
        raise ValueError('Portable archive verification failed')
digest=hashlib.sha256(portable.read_bytes()).hexdigest()
entries=[line for line in manifest.read_text(encoding='ascii').splitlines() if not line.endswith('  '+portable.name)]
manifest.write_text('\n'.join([*entries,digest+'  '+portable.name])+'\n',encoding='ascii')
print(portable,portable.stat().st_size,digest)
