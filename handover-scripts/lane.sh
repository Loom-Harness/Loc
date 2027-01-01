S=/tmp/claude-0/s/979106897455/scratchpad
for n in "$@"; do echo "== $n start $(date +%T)"; $S/h/run.sh $n 2 $S/$n.txt; echo "== $n end $(date +%T)"; done
