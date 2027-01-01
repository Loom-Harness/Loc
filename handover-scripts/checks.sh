#!/bin/bash
# checks.sh <sha>: counts + non-passing
for p in 1 2 3 4; do gh api "repos/loom-harness/loc/commits/$1/check-runs?per_page=100&page=$p" --jq '.check_runs[]|[.status,.conclusion,.name,.id,.started_at,.completed_at]|@tsv'; done > /tmp/claude-0/s/400924061999/scratchpad/checks.tsv
cut -f1,2 /tmp/claude-0/s/400924061999/scratchpad/checks.tsv | sort | uniq -c
grep -v -P '\t(success|skipped|neutral)\t' /tmp/claude-0/s/400924061999/scratchpad/checks.tsv | cut -f1-5
