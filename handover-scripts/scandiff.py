# scandiff.py <old dir> <new dir>: models whose errors differ between two scans.
# Each dir holds models-sel.json and s0..s2.json of `scan.mjs`.
import json,sys
def load(d):
    m=json.load(open(d+'/models-sel.json'));r={}
    for k in range(3):
        for at,i,c in json.load(open(f'{d}/s{k}.json')): r[m[i]['text']]=(at,sorted(c))
    return r
a,b=map(load,sys.argv[1:3])
print(len(a),len(b),'same text',len(a.keys()&b.keys()))
for t in b:
    if t not in a: print('NEW',b[t])
    elif a[t][1]!=b[t][1]: print('DIFF',b[t][0],a[t][1],b[t][1])
