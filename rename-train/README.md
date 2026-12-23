Not for merging: the scripts that rebuild the rename train (#7277) on another base.

    bash replay.sh <old-base> <old-tip> <new-base> <branch>   # both codemods + the hand edits, three-way
    bash finish.sh                                            # regenerate, format, re-mint the locks, check

Current pair: old base 7797bdb5a2a8ac8ab21b1a9f2ffd108af849b437, old tip = head of claude/ren1-rename-train. After a replay, the new base and tip are the pair.
