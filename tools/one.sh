S=/tmp/claude-0/s/635865847283/scratchpad; f=$1; n=$(basename $f .ddd)
rm -rf $S/one/$n.a $S/one/$n.b
(cd /home/user/Loc && node bin/cli.js generate system $f -o $S/one/$n.a > $S/one/$n.log 2>&1) & [ -d $S/one/$n.b ] || (cd $S/base && node bin/cli.js generate system $f -o $S/one/$n.b > $S/one/$n.blog 2>&1) & wait
diff -r $S/one/$n.b $S/one/$n.a
