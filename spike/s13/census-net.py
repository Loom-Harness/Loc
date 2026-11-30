import re,sys,os,collections
root=sys.argv[1]
CT=["Products","Orders","Customers"]
def strip(c): return re.sub(r'//[^\n]*|/\*.*?\*/|@"(?:[^"]|"")*"|"(?:\\.|[^"\\\n])*"',' ',c,flags=re.S)
files=[]
for r,_,fs in os.walk(root):
    if '/obj' in r or '/bin' in r or '/Tests' in r: continue
    for f in fs:
        if f.endswith('.cs'): files.append(os.path.join(r,f))
viol=[]
for f in files:
    s=strip(open(f,encoding='utf-8').read())
    ns=(re.search(r'^namespace ([\w.]+)',s,re.M) or [0,''])[1]
    rel=os.path.relpath(f,root)
    m=re.match(r'Api\.(Products|Orders|Customers)\.(\w+)',ns)
    # all referenced Api.* namespaces: usings + qualified
    refs=set(re.findall(r'^using (?:global::)?(Api(?:\.\w+)+);',s,re.M))|set(re.findall(r'\bApi\.(?:Products|Orders|Customers)\.\w+',s))
    ext=set(re.findall(r'^using (Microsoft\.EntityFrameworkCore[\w.]*|Microsoft\.AspNetCore[\w.]*|Ardalis[\w.]*|Mediator|FluentValidation[\w.]*);',s,re.M))
    if m:
        c,layer=m[1],m[2]
        for r in refs:
            mm=re.match(r'Api\.(Products|Orders|Customers)\.(\w+)',r)
            if mm and mm[1]!=c and mm[2]!='Published': viol.append(('519',rel,f'{r} (cross-context, not Published)'))
            if mm and mm[1]==c and layer=='Domain' and mm[2] in('Db','Http','Handlers'): viol.append(('526',rel,f'domain imports {r}'))
            if layer=='Domain' and r.startswith('Api.Platform'): viol.append(('526',rel,f'domain imports {r}'))
        if layer=='Domain':
            for e in ext:
                if e.startswith(('Microsoft','Mediator')): viol.append(('526',rel,f'domain uses framework {e}'))
        if layer=='Published':
            for r in refs:
                mm=re.match(r'Api\.(Products|Orders|Customers)\.(\w+)',r)
                if mm and mm[2]!='Published': viol.append(('526+',rel,f'published imports {r}'))
for k in sorted(set(viol)): print(*k, sep=' | ')
print('TOTAL',len(set(viol)))
