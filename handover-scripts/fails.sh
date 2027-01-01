#!/bin/bash
# fails.sh <job id>: failing tests of a CI job with their messages
S=/tmp/claude-0/s/400924061999/scratchpad
gh api repos/loom-harness/loc/actions/jobs/$1/logs 2>/dev/null | sed 's/\x1b\[[0-9;]*m//g; s/^[0-9T:.Z-]* //' > $S/job-$1.txt
grep -a -n "^ FAIL\|Test Files\|Unhandled\|Worker exited" $S/job-$1.txt | cut -c1-300
n=$(grep -a -n "^ FAIL" $S/job-$1.txt | head -1 | cut -d: -f1); [ -n "$n" ] && sed -n "$n,$((n+${2:-40}))p" $S/job-$1.txt | cut -c1-600
