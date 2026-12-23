import re,sys
H=re.compile(r'<<<<<<< [^\n]*\n(.*?)\|\|\|\|\|\|\| [^\n]*\n(.*?)=======\n(.*?)>>>>>>> [^\n]*\n',re.S)
def res(f,fns):
    s=open(f).read(); i=[0]
    def r(m):
        fn=fns[i[0]] if isinstance(fns,list) else fns; i[0]+=1
        return fn(m[1],m[2],m[3])
    s=H.sub(r,s); open(f,'w').write(s); print(f,i[0], '<<<<<<<' in s)
ours=lambda o,b,t:o
theirs=lambda o,b,t:t
