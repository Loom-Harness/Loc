import json,collections
C=json.load(open('C.json')); K={n:k.split()[0] for k,v in C.items() for n in v}
F=[7427,4522,5323,7703,5950,7437,5931,5231, 7430,7431,7432,7438,6965,4744, 6416,5048,7782, 6692,7045,7442,6618, 7434,5747,4008,7436,7435,7444, 7441,4713,7473,5541,3530,4321, 6568,7236, 6736,7702,7582,4684,4226]
K.update({5931:'B',6568:'R1',7236:'R1',7702:'E',7582:'R1',4684:'T',4226:'T'})
closes={6692,7045,7435,7444,7702,7434,4008}
print(len(F)); tot=collections.Counter(K[n] for n in F); op=collections.Counter(K[n] for n in F if n not in closes); print({k:(tot[k],op[k]) for k in tot}, sum(op.values()))
