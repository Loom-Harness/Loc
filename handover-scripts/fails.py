import json,sys
n=int(sys.argv[2]) if len(sys.argv)>2 else 1800
for f in json.load(open(sys.argv[1]))['testResults']:
    for a in f['assertionResults']:
        if a['status']=='failed':
            m=a['failureMessages'][0]
            m='\n'.join(l for l in m.split('\n') if 'node_modules' not in l)
            print('##',f['name'].split('/t19/')[-1],'|',a['fullName'][:120]);print(m[:n]);print()
