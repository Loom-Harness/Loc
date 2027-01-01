S=/tmp/claude-0/s/218241973012/scratchpad; cd /home/user/Loc
lane(){ for t in $@; do npm run -s $t > $S/q-${t//:/_}.log 2>&1; echo "$t exit $? $(grep -aE 'Tests  ' $S/q-${t//:/_}.log | tail -1)"; done; }
lane test:tenancy test:tenancy-hierarchy test:tenancy-hierarchy-mikroorm test:tenancy-org-context test:api-call &
lane test:channels test:channels-mikroorm test:channels-rabbit test:channels-kafka test:channels-auth test:channels-tenant &
wait
