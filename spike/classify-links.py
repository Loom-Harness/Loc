# Classify every string `to: "…"` link in shipped .ddd: external / fragment / resolves to
# exactly one page route in the same file (mechanical) / dynamic (string concat) / unresolved.
import re, glob, collections, json
files=[f for d in ("examples","web/src/examples","journey") for f in glob.glob(d+"/**/*.ddd",recursive=True)]
out=collections.Counter(); rows=[]
for f in files:
    s=open(f).read()
    routes=collections.Counter(re.findall(r'route:\s*"([^"]*)"',s))
    for m in re.finditer(r'(\w+)\s*\{[^{}]*?\bto:\s*"([^"]*)"(\s*\+)?',s):
        prim,url,concat=m.group(1),m.group(2),m.group(3)
        line=s.count("\n",0,m.start())+1
        if url.startswith(("http://","https://")): k="external (stays string)"
        elif url.startswith("#"): k="fragment (stays string)"
        elif concat: k="dynamic concat -> Area.Page(arg)"
        elif routes[url]==1: k="resolves to one page (mechanical)"
        elif routes[url]>1: k="ambiguous route"
        else: k="no page with that route"
        out[(prim,k)]+=1; rows.append((f,line,prim,url,k))
for (p,k),n in sorted(out.items()): print(f"{n:4} {p:8} {k}")
json.dump(rows,open("spike/out/links.json","w"),indent=1)
for r in rows:
    if r[4] in ("no page with that route","ambiguous route"): print("  ",r)
