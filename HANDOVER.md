# BUGLIST hand-over: serious open bugs until v1

State: 27 Dec about 22:30 UTC, main 385be40738 (V12 and train 10 landed and behaviour-checked).
Full list history: BUGLIST.md on claude/buglist. What counts as serious: HANDOVER-BUG9.md on claude/bug9-handover.
Holders are the last known ones; large sessions are being ended, so re-check claims before relying on them.

## Train R or after it (PR #8959 open; claude/train-arch-r)
In R: 8905, 8865, 8733, 8783 (FIX1).
After R: 8866 claude/8866-rule-closure@98f37d5018 (FIX1; ARCHB4 wrote it).

## V13 (FIX3; claude/train-v13 pushed, no PR yet)
In the branch: 8879, 8848, 8797, 8811, 8821, 4707.
Meant for V13, not in it yet: 8750 claude/page1-public-pages (PAGE1).

## Train 11 (FIX2, on top of train 10; not pushed)
- claude/bugx-group12@edf1909cec (ARCH1): 8852 8920 8921 8922 8931 8933 8939; with claude/bugx-group11: 8891 8894 8895 8898
- claude/bug9-group9@41277f88f5: 8773 8774 8815 8830 8831 8835 8841
- claude/8937-state-now@ad30023d03 (UI1): 8816, and 8937 8944 8945
- claude/5750-await-writes@5a5d9a51d6, inside ARCH1's write-draft: 8712 8728 8770; claude/write-draft: 8908
- TOOL1: 8863, 8869, 8899, 8901 (branches claude/tool1-*-<issue>); 8956 claude/tool1-playground-e2e@f72915ff05
- claude/bug15-db-connections: 8914 8915
- 8900 claude/8900-cron-never-fires; 8793 claude/8793-port-args; 8345 (partial) claude/8345-broker-dead-letters-evt2
- 8554 PR #8559; 5966 claude/5966-cron-node@bedc3d6dc8; 8834 claude/8834-parked-operator-job (EVT2)

## Fix pushed, in no train yet (FIX2 to place; 12 or later)
- claude/web1-record-paged-read@a4a71f8b64: 8884 8886 8907 8909 8925
- claude/lang1-derived-follow@8529caed94: 8942 8616 (handed to FIX2)
- 8963 claude/tool1-send-keeps-omitted-8963; 8965 claude/tool1-test-mikroorm-8965 (handed to a train)
- 8762 claude/tool1-conform-narrowed-8762; 8902 claude/tool1-masked-write-button-8902
- 8916 claude/tool1-optional-part-union-8916; 8065 claude/tool1-event-dispatcher-name-8065
- 8713 claude/8713-criterion-names (ARCHA2): merge main after train R lands, then give FIX2 the head
- 8927 claude/bug15-cache@45cc735ce1; 8926 same work (BUG15)
- BUG15: 8928 8930 8940 claude/bug15-broker@5af66fcfaf; 8948 claude/8948-unrouted-event
- 8943 claude/workflow-start-once@8bca40dcf6
- 8862 claude/8862-one-copy-per-row; 8870 claude/8870-widened-read-order (BUG15, to ARCHC)
- 8893 claude/leak1-8893-list-claim-paths (LEAK1)
- 8919 claude/8919-delivery-retries (waits for #8825); 8878 claude/8825-reference-columns (with #8825)
- 8966 claude/lang1-base-parts@4f0efc9bee (LANG1)
- 8300 only failing tests on claude/8300-relay-lanes-tests (waits for #8825)
- 8982 being fixed with #8918 on claude/8918-lineage-reads

## Claimed, no commit seen
- WEB1: 8670 8935 8936 (claude/web1-component-record, not pushed); 8974 (claude/web1-screen-texts)
- LANG1: 8976 (claude/lang1-foreign-home, with #8924)
- BUG15: 8954 (claude/8954-two-brokers)

## Nobody has it, or sent to a session that never claimed it
- 8981 a declared field rename silently ignored (unheld)
- 8979 one version conflict parks the whole timer batch (unheld; not labelled bug, decide whether it counts)
- 8967 8968 8969 8977 (sent to TOOL1, no claim)
- 8929 (EVT2's, no claim); 8906 (ARCH1's, to be built in write-draft, no commit)

## Small v1 items the owner named
8955 (BUG15), 8953 (WEB1), 8760 (TOOL1), 8972 (waits for the owner).

## Also open, not serious
8755 8941 8767 8765 8949 (WEB1), 8842 (TOOL1: stale texts), 8828 8701 (fixed, with FIX2).

## Owner's rules in force
Write less; a session reports once, at hand-over to a train. Assign only serious bugs and the four items above
until the design work is on main. No further bugs to ARCHB9, ARCHB10, ARCHA2, ARCH2.
Waiting for design work, not to be assigned: 8431 3754 8656 8676 8667.

## Still to do
- After train R lands: tell ARCHA2 (#8713).
- After each train lands: check every fix it names by behaviour; close or reopen with evidence.
