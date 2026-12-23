import subprocess,json
f='test/system/frozen-emitters.ledger.json'
g=lambda n:json.loads(subprocess.check_output(['git','show',f':{n}:{f}']))
b,o,t=g(1),g(2),g(3)
json.dump(t+[e for e in o if e not in b and e not in t],open(f,'w'),indent=2,ensure_ascii=False); open(f,'a').write('\n')
