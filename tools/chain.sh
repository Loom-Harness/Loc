S=/tmp/claude-0/s/635865847283/scratchpad
until grep -q "^done" $S/u-u1.txt; do sleep 15; done
cd $S/work; npm run test:compile-sweep > $S/sweep.log 2>&1; echo "sweep $? $(date +%T)" > $S/chain.txt
cd test/behavioral; node run-ui.mjs > $S/ui.log 2>&1; echo "ui $? $(date +%T)" >> $S/chain.txt
