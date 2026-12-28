"""清掉不用了的测试数据和编译缓存。只认 <工作区>/target 和 <工作区>/.runtime/<任务>/data 两类目录。
clean_runtime.py list            列出现在该清的
clean_runtime.py go [秒]         清，最多做这么多秒，没清完下次接着清
clean_runtime.py selftest        在假目录上试：链接只拆不跟，不该碰的不碰
该清的：任务已经合入（dag 里 done）或者 24 小时没有动过；正在做的任务、T-304、T-305 和正在用的工作区不碰。"""
import json,os,re,stat,sys,time,tempfile,subprocess
from concurrent.futures import ProcessPoolExecutor,as_completed
HERE=os.path.dirname(os.path.abspath(__file__)); REPO=os.path.dirname(HERE)
ROOT=os.path.dirname(REPO).replace('\\','/')
KEEP_WS={'t-304','t-305'}   # T-304 存着唯一一份模型答案，T-305 还没做完
KEEP_TASK={'T-304','T-305'}; IDLE=24*3600
def long(p): return p if p.startswith('\\\\?\\') else '\\\\?\\'+os.path.abspath(p)
def linked(st): return bool(getattr(st,'st_file_attributes',0)&0x400)
def drop(p):
    """删一个东西。返回 (删掉的字节, 删不掉的)。链接只拆链接本身。"""
    size=0; bad=[]
    try: st=os.lstat(p)
    except FileNotFoundError: return 0,[]
    def tried(f):
        try: f(p)
        except FileNotFoundError: pass
        except PermissionError:
            try: os.chmod(p,stat.S_IWRITE); f(p)
            except OSError as e: bad.append(f'{p}: {e.strerror}')
        except OSError as e: bad.append(f'{p}: {e.strerror}')
    if linked(st):
        tried(os.rmdir if os.path.isdir(p) or st.st_file_attributes&0x10 else os.unlink); return 0,bad
    if stat.S_ISDIR(st.st_mode):
        try: kids=[e.path for e in os.scandir(p)]
        except OSError as e: return 0,[f'{p}: {e.strerror}']
        for k in kids:
            a,b=drop(k); size+=a; bad+=b
        if not bad: tried(os.rmdir)
        return size,bad
    tried(os.unlink); return (0 if bad else st.st_size),bad
def many(paths,end):
    size=0;bad=[];n=0
    for p in paths:
        if time.time()>end: break
        a,b=drop(p); size+=a; bad+=b; n+=1
    return size,bad,n
def active():
    """正在用的工作区：分支是正在做的任务，或者有没提交的改动，或者游离着。"""
    dag=json.load(open(f'{REPO}/tasks/dag.json',encoding='utf-8'))
    st={t['id']:t['status'] for t in dag['tasks']}; ws={os.path.basename(REPO)}
    for w in os.listdir(ROOT):
        if not os.path.exists(f'{ROOT}/{w}/.git'): continue
        g=lambda *a: subprocess.run(['git','-C',f'{ROOT}/{w}',*a],capture_output=True,text=True).stdout.strip()
        b=g('branch','--show-current'); t=b.split('/')[-1]
        if not b or st.get(t) not in('done','blocked') and re.fullmatch(r'T-\d{3}',t) or g('status','--porcelain'): ws.add(w)
    return st,ws
def newest(p):
    """目录自己的时间就够：里面每建一个、删一个测试目录它都会变。逐个数十万个太慢。"""
    try: return os.lstat(p).st_mtime
    except OSError: return time.time()
def empty(p):
    with os.scandir(p) as it: return next(it,None) is None
def due():
    st,ws=active(); now=time.time(); out=[]
    for w in sorted(os.listdir(ROOT)):
        if w in KEEP_WS or not os.path.exists(f'{ROOT}/{w}/tasks/dag.json'): continue
        t=f'{ROOT}/{w}/target'
        if w not in ws and os.path.isdir(t): out.append(t)
        r=f'{ROOT}/{w}/.runtime'
        if not os.path.isdir(r): continue
        for task in sorted(os.listdir(r)):
            d=f'{r}/{task}/data'
            if task in KEEP_TASK or not os.path.isdir(d) or empty(d): continue
            if st.get(task)=='done' and now-newest(d)>3600 or st.get(task) not in('in_progress',) and now-newest(d)>12*3600 or now-newest(d)>IDLE: out.append(d)
    ok=re.compile(re.escape(ROOT)+r'/[^/]+/(target|\.runtime/[^/]+/data)')
    assert all(ok.fullmatch(p) for p in out); assert not any(linked(os.lstat(p)) for p in out)
    return out
def go(limit,workers=10):
    end=time.time()+limit; t0=time.time(); todo=due(); size=0; bad=[]; n=0
    with ProcessPoolExecutor(workers) as x:
        jobs={}
        for p in todo:
            base=long(p); kids=[f'{base}\\{k}' for k in os.listdir(p)]
            if p.endswith('/target'):   # 缓存里就几个大目录，往下拆两层才分得开
                for _ in range(2): kids=[c for k in kids for c in ([f'{k}\\{q}' for q in os.listdir(k)] if os.path.isdir(k) and not linked(os.lstat(k)) and os.listdir(k) else [k])]
            for i in range(0,len(kids),64): jobs[x.submit(many,kids[i:i+64],end)]=p
        last=time.time()
        for j in as_completed(jobs):
            a,b,c=j.result(); size+=a; bad+=b; n+=c
            if time.time()-last>60: last=time.time(); print(f'{time.strftime("%H:%M:%S")} 已删 {size/1e9:.1f} GB，{n} 项，删不掉 {len(bad)}',flush=True)
    if time.time()<end:
        for p in todo:
            if p.endswith('/target'): a,b=drop(long(p)); size+=a; bad+=b
    left=[p for p in todo if os.path.isdir(p) and not empty(p)]
    print(f'完：{size/1e9:.1f} GB，{n} 项，{time.time()-t0:.0f} 秒；还没空的目录 {len(left)} 个：{[p.replace(ROOT+"/","") for p in left]}；删不掉 {len(bad)}：{[b.replace(ROOT,"") for b in bad[:5]]}')
def selftest():
    with tempfile.TemporaryDirectory(dir=os.makedirs(f'{REPO}/.runtime',exist_ok=True) or f'{REPO}/.runtime') as d:
        d=d.replace('\\','/'); os.makedirs(f'{d}/out/deep'); open(f'{d}/out/deep/keep.txt','w').write('x'); os.makedirs(f'{d}/data/1-0/a'); open(f'{d}/data/1-0/a/ro.txt','w').write('y'*10); os.chmod(f'{d}/data/1-0/a/ro.txt',stat.S_IREAD)
        subprocess.run(['cmd','/c','mklink','/J',f'{d}/data/1-0/store'.replace('/','\\'),f'{d}/out'.replace('/','\\')],check=True,capture_output=True)
        subprocess.run(['cmd','/c','mklink','/J',f'{d}/data/1-1'.replace('/','\\'),f'{d}/out'.replace('/','\\')],check=True,capture_output=True)
        a,b=drop(long(f'{d}/data')); assert (a,b)==(10,[]),(a,b); assert not os.path.exists(f'{d}/data'); assert open(f'{d}/out/deep/keep.txt').read()=='x'
    print('自测通过：链接只拆不跟，外面的文件还在')
if __name__=='__main__':
    m=sys.argv[1]
    if m=='selftest': selftest()
    elif m=='list':
        for p in due(): print(p.replace(ROOT+'/',''))
    elif m=='go': go(int(sys.argv[2]) if len(sys.argv)>2 else 3000)
