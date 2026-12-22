import json,collections
P={int(k):v for k,v in json.load(open('pop.json')).items()}
C={
'R1 access rule missed on a path':[4522,6284,6416,6738,7427,4687,6736,6751,6948,7700,7718,7729,7782,7841],
'R2 other shared step missed on a path':[4095,5988,6144,7035,7440,7533,7780],
'U used but not declared to match':[4008,5231,5746,5747,5780,6304,7434,7435,7436,7437,7438,7444,7736,7771,7783,7785,7791,7799,7836],
'N names collide':[5323,5950,6618,6692,7045,7442,7703,4658,6256,6755,7446,7730,7773,7774,7796,7817],
'D accepted combination nobody rendered':[3530,3536,4016,5541,5748,5779,7432,7441,7473,7570,3529,3991,5972,6163,6276,6299,7602,7727,7772,7784,7794,7802,7837],
'B check skips a body kind, or an unresolved name passes':[4713,3384,4565,4739,4744,6202,6204,6965,7183,7428,7553,7719,7744,7775,7795],
'S argument or clause silently dropped':[5048,7426,3778,4094,5120,7439,7726,7776],
'T one fact derived twice':[4321,6133,3621,5144,5692,5778,6818,6819,7034,7242,7748],
'E event delivery and atomicity':[5322,5776,3740,5712,7000,7731,7764,7831,7834,7835],
'O1 one-off in generated apps':[4292,4609,5753,6257,7068,7430,7431,3731,5051,5208,5767,5803,5963,5971,5987,6459,7429,7754,7765,7792,7850,7851,7852,7853,7854],
'O2 toolchain, editor, CI, grammar, docs':[3537,3549,3553,4409,4423,5821,5822,5959,6012,6537,7501,7541,7641,7721,7756,7761,7762,7781,7813,7838,7847]}
al={i['number']:i for f in('closed.json','open.json') for i in json.load(open(f))}
new=[n for n,i in al.items() if not i.get('pull_request') and i['created_at']>='2026-12-21' and not ({'gap','debt','frozen-target','quality-delta'}&{l['name'] for l in i['labels']})]
newP1={7731,7736,7771,7772,7782,7783,7784,7785,7791,7792,7794,7796,7799,7817,7831,7834,7835,7836,7837,7841,7850,7852,7854,7727,7726,7795,7744,7774,7773,7718,7851}
allc=[n for v in C.values() for n in v]; want=set(P)|set(new)
print('pop',len(want),'classified',len(allc),'dups',[n for n,c in collections.Counter(allc).items() if c>1],'missing',sorted(want-set(allc)),'extra',sorted(set(allc)-want))
tot=collections.Counter()
for k,v in C.items():
    sev=collections.Counter((P[n]['p'] if n in P else ('new~P1' if n in newP1 else 'new~P2')) for n in v); tot.update(sev)
    print(k,len(v),dict(sev))
print(dict(tot)); json.dump(C,open('C.json','w'))
