import sys,subprocess,os
base=open('spike/d1/base.ddd').read()
TWIN='''      aggregate DeadLetter with tenantOwned {
        type: string
        payload: json
        attempts: int
        error: string
        deadAt: datetime
        operation retry() { }
        operation discard() { }
      }
      repository DeadLetters for DeadLetter { }
'''
V={
 'v1-read-gate': ('policy { read DeadLetter requires currentUser.permissions.contains(permissions.opsRead) }',None,None),
 'v2-write-row': ('policy { allow write on DeadLetter as d where currentUser.permissions.contains(permissions.opsRetry) }',None,None),
 'v2b-write-level': ('policy { allow write local on DeadLetter when currentUser.permissions.contains(permissions.opsRetry) }',None,None),
 'v3-deny': ('policy { deny on DeadLetter }',None,None),
 'v4-handler-read': ('''queryHandler StuckDeliveries(): DeadLetter paged {
        let r = DeadLetters.all()
        return r
      }''','route GET "/ops/dead-letters" -> Orders.StuckDeliveries',None),
 'v5-handler-op': ('''command RetryDelivery { letterId: DeadLetter id }
      commandHandler RetryDelivery(cmd: RetryDelivery) {
        requires currentUser.permissions.contains(permissions.opsRetry)
        let d = DeadLetters.get(cmd.letterId)
        d.retry()
      }''','route POST "/ops/dead-letters/retry" -> Orders.RetryDelivery',None),
 'v6-page': ('',None,'''    page DeadLetters {
      route: "/ops/dead-letters"
      body: QueryView {
        of: C.DeadLetter.all,
        data: rows => Table { rows: rows,
          Column { "Type", d => d.type },
          Column { "Error", d => d.error }
        }
      }
    }
'''),
 'v7-author-decl': ('aggregate DeadLetter { note: string }',None,None),
 'v8-event-field': ('event Retried { letter: DeadLetter id }',None,None),
}
out=[]
for name,(extra,route,page) in V.items():
  for twin in (False,True):
    if twin and name.startswith('v7'): continue
    s=base.replace('//EXTRA\n',(TWIN if twin else '')+'      '+extra+'\n')
    if route: s=s.replace('//ROUTE\n','    '+route+'\n')
    if page: s=s.replace('    page Trail {',page+'    page Trail {')
    fn=f'spike/d1/variants/{name}{"-twin" if twin else ""}.ddd'
    open(fn,'w').write(s)
    r=subprocess.run(['node','bin/cli.js','parse',fn],capture_output=True,text=True,cwd='/home/user/Loc')
    lines=[l for l in (r.stdout+r.stderr).splitlines() if 'dev-login-only' not in l]
    out.append(f'### {os.path.basename(fn)} exit={r.returncode}\n'+'\n'.join(l[:260] for l in lines))
print('\n'.join(out))
