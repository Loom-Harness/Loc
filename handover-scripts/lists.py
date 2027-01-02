import json,subprocess,glob,os,re
S=os.environ['S'];w=json.load(open('test/_helpers/shard-weights.json'))
sh=lambda c:subprocess.run(c,shell=True,capture_output=True,text=True).stdout.split()
allt=[f for f in sh("git ls-files 'test/*.test.ts'") if not f.startswith('test/fixtures/')]
L=set(f for f in sh("git diff --name-only origin/main HEAD -- '*.test.ts'") if os.path.exists(f))
names=set(os.path.basename(f).split('.')[0] for f in sh("git diff --name-only origin/main HEAD -- '*.ddd'"))
for f in allt:
    t=open(f).read()
    if any(n in t for n in names): L.add(f)
pat=r'''^test/system/.*(census|ratchet|frozen-output-lock|openapi-rules|diagnostic|decision-gates|unfreeze-debt|typing-differential|frontend-contract-layering|doc-fence|rule-flow|emitted-unbound|reserved-type-names|language-version|emission-sink|repeated-clause)
^test/ir/|^test/macro/|^test/language/|^test/api/|^test/tools/|^test/mcp/
^test/generator/(hono|typescript)/|^test/generator/[^/]*$|^test/generator/_walker/(page-emitter|walker-model)-equivalence|^test/generator/pack-chrome|^test/generator/_frontend/frontend-scope
^test/platform/|^test/conformance/(?!corpus-mutation)|^test/behavioral/|^test/e2e/migration-evolution.test|^test/sweeps/|^test/(kit|adapters|util)/'''.split('\n')
for f in allt:
    if any(re.search(p,f) for p in pat): L.add(f)
g=lambda f:w.get(f,5)
light=[f for f in L if g(f)<60];heavy=[f for f in L if g(f)>=60]
for n,l in(('light',light),('heavy',heavy)):
    l.sort(key=lambda f:-g(f));open(f'{S}/{n}.txt','w').write('\n'.join(l)+'\n');print(n,len(l),round(sum(map(g,l))))
for f in heavy:print(round(g(f)),f)
print('ddd',names)
