# The browser cases.  Only these eight *-ui.mjs start anything by themselves; the others are probes
# run-ui.mjs calls, and `node <probe>.mjs` exits 0 without a check.
S=/tmp/claude-0/s/602186342341/scratchpad; cd ${B:-/home/user/b19}/test/behavioral
one(){ timeout 900 node $1.mjs > $S/ui-$1.log 2>&1; echo "$1 exit $?"; }
node run-ui.mjs > $S/ui-run-ui.log 2>&1; echo "run-ui exit $?"; grep -aE "✗|passed, |ERROR" $S/ui-run-ui.log | cut -c1-300
for c in can-ui dropdown-ui form-access-ui i18n-ui membership-form-ui paged-ui route-read-ui visitor-checkout-ui; do one $c; done
