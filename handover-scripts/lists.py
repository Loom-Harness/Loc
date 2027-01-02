import json,subprocess,os,re
S=os.environ['S'];w=json.load(open('test/_helpers/shard-weights.json'));g=lambda f:w.get(f,5)
sh=lambda c:subprocess.run(c,shell=True,capture_output=True,text=True).stdout.split()
fast=set(f for f in sh("npx vitest list --filesOnly --json 2>/dev/null | node -e 'let s=\"\";process.stdin.on(\"data\",d=>s+=d).on(\"end\",()=>{for(const f of JSON.parse(s.slice(s.indexOf(\"[\"))))console.log(f.file.replace(process.cwd()+\"/\",\"\"))})'"))
print('fast files',len(fast),round(sum(map(g,fast))))
fast={f for f in fast if f.startswith('test/') and not f.endswith('rule-flow.test.ts')}
chg=set(f for f in sh("git diff --name-only origin/main HEAD -- '*.test.ts'") if os.path.exists(f))&fast
first={f for f in fast if f in chg or re.search(r'census|ratchet|frozen-output-lock|^test/system/|^test/conformance/(?!corpus-mutation)|^test/language/lsp/|_walker/(page-emitter|walker-model)|pack-chrome|frontend-scope-equivalence',f)}
rest=fast-first
for n,l in (('first',first),('rest',rest)):
    l=sorted(l,key=lambda f:-g(f))
    for k in (0,1):
        part=[f for i,f in enumerate(l) if (i%4 in (0,3))==(k==0)]
        open(f'{S}/{n}{"AB"[k]}.txt','w').write('\n'.join(part)+'\n');print(n,k,len(part),round(sum(map(g,part))))
