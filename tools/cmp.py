import json,sys,glob,os,difflib,collections
S='/tmp/claude-0/s/198317749339/scratchpad'
def load(n):
    d={}
    for f in glob.glob(f'{S}/snap-{n}-*.json'): d.update(json.load(open(f))['cells'])
    return d
an,bn=sys.argv[1:3]; a=load(an); b=load(bn)
groups=collections.defaultdict(list); n=0
for k in sorted(set(b) if len(b)<len(a) else set(a)|set(b)):
    x,y=a.get(k),b.get(k)
    if x==y: continue
    n+=1
    if not x or not y or x['status']!='ok' or y['status']!='ok':
        groups['STATUS '+json.dumps([v and {q:w for q,w in v.items() if q!='files'} for v in(x,y)])[:500]].append(k); continue
    for p in sorted(set(x['files'])|set(y['files'])):
        h,g=x['files'].get(p),y['files'].get(p)
        if h==g: continue
        try: A=open(f'{S}/{an}/{h}').read().split('\n'); B=open(f'{S}/{bn}/{g}').read().split('\n'); t='\n'.join(l for l in difflib.unified_diff(A,B,lineterm='',n=0) if l[:3] not in('---','+++') and l[:2]!='@@')
        except OSError: t='?'
        groups[t].append(k+' '+p)
print(len(a),len(b),'cells; ok',sum(v['status']=='ok' for v in a.values()),'differing',n,'distinct diffs',len(groups))
for t,ks in sorted(groups.items(),key=lambda i:-len(i[1]))[:int(sys.argv[3]) if len(sys.argv)>3 else 25]: print(f'== {len(ks)}x {ks[0]}\n{t[:700]}')
