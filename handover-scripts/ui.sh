cd /home/user/b19/test/behavioral
one(){ timeout 600 node $1.mjs > /tmp/claude-0/s/602186342341/scratchpad/ui-$1.log 2>&1; echo "$1 exit $?"; }; export -f one
ls *-ui.mjs | sed 's/.mjs//' | grep -v -E "^run-heex-ui$|^run-ui$" | xargs -P 3 -I{} bash -c 'one {}'
node run-ui.mjs > /tmp/claude-0/s/602186342341/scratchpad/ui-run-ui.log 2>&1; echo "run-ui exit $?"
