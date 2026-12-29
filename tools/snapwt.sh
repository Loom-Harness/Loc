#!/bin/bash
# the working tree's files and build, copied into the proof worktree
W=/tmp/claude-0/s/635865847283/scratchpad/work; cd /home/user/Loc
[ -d $W ] || { git worktree add -q --detach $W HEAD; ln -s /home/user/Loc/node_modules $W/node_modules; }
(git diff --name-only --diff-filter=d HEAD; git ls-files -o --exclude-standard) | tar cf - -T - | tar xf - -C $W
git diff --name-only --diff-filter=D HEAD | (cd $W; xargs -r rm -f)
rm -rf $W/out; cp -r out $W/out
