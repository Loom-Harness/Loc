import re,sys,os
root=sys.argv[1]; V=set()
for r,_,fs in os.walk(root):
    if '/build' in r: continue
    for f in fs:
        if not f.endswith('.java'): continue
        p=os.path.join(r,f); rel=os.path.relpath(p,root); s=open(p).read()
        pk=re.search(r'^package ([\w.]+);',s,re.M)[1]
        imps=re.findall(r'^import (?:static )?([\w.]+);',s,re.M)
        m=re.match(r'com\.loom\.api\.(products|orders|customers)\.(\w+)',pk)
        if not m: continue
        c,layer=m[1],m[2]
        for i in imps:
            mm=re.match(r'com\.loom\.api\.(products|orders|customers)\.(\w+)',i)
            if mm and mm[1]!=c and mm[2]!='published': V.add(('519',rel,i))
            if layer=='domain':
                if mm and mm[1]==c and mm[2] in('db','http','handlers'): V.add(('526',rel,i))
                if i.startswith('com.loom.api.platform') : V.add(('526',rel,i))
                if i.startswith(('org.springframework.web','org.springframework.data','org.springframework.stereotype','org.springframework.http')): V.add(('526-fw',rel,i))
            if layer=='handlers' and mm and mm[1]==c and mm[2]=='db': V.add(('app->db',rel,i))
            if layer=='published' and mm and mm[2]!='published': V.add(('pub',rel,i))
for v in sorted(V): print(*v,sep=' | ')
print('TOTAL',len(V))
