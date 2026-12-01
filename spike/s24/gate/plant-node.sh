#!/usr/bin/env bash
# Plant one defect into the generated node control, boot it, run the gate, restore.
#   plant-node.sh <gen/d dir> <defect: floor|requires|invariant>
set -u
D="$1"; DEF="$2"; HERE="$(cd "$(dirname "$0")" && pwd)"
case "$DEF" in
  floor)     F=db/read-scopes.ts;        SED='19s/drops(use, "tenantOwned") ? undefined : eq(schema.invoices.tenantId, requireCurrentUser().operatingOrg)/undefined/' ;;
  requires)  F=http/invoice.routes.ts;   SED='s/if (!(currentUser.role === "agent")) throw new ForbiddenError/if (false) throw new ForbiddenError/' ;;
  invariant) F="http/invoice.routes.ts domain/invoice.ts"; SED='s/data.amountDue >= 0/true/g; s/if (!(this._amountDue >= 0)) throw/if (false) throw/' ;;
esac
for f in $F; do cp "$D/$f" "$D/$f.orig"; sed -i "$SED" "$D/$f"; cmp -s "$D/$f" "$D/$f.orig" && echo "PLANT DID NOT APPLY to $f"; done
fuser -k 4100/tcp >/dev/null 2>&1; sleep 1
cd "$D" && { env DATABASE_URL=postgres://postgres:pg@localhost:55432/nodectl PORT=4100 DEV_AUTH=1 SECURE_TRANSPORT=false TEST_RESET=1 TEST_RESET_TOKEN=s24tok nohup npx tsx index.ts > /tmp/claude-0/node.log 2>&1 < /dev/null & disown; }; cd - >/dev/null
for i in $(seq 1 40); do curl -sf localhost:4100/ready >/dev/null && break; sleep 1; done
echo "######## node + planted: $DEF"
BASE=http://localhost:4100 RESET_TOKEN=s24tok "$HERE/run-gate.sh"
for f in $F; do cp "$D/$f.orig" "$D/$f"; rm "$D/$f.orig"; done
