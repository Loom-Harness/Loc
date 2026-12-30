# $1 name, $2 sed expr on file-link.ddd ; generates and typechecks
S=/tmp/claude-0/s/197961816360/scratchpad; cd /home/user/wt-file
d=$S/v/$1; rm -rf $d; mkdir -p $d; sed "$2" test/behavioral/file-link.ddd > $d/m.ddd
node bin/cli.js generate system $d/m.ddd -o $d/o >$d/log 2>&1 || { echo "GEN FAIL $1"; grep error $d/log | head -5; exit; }
ln -s /home/user/wt-file/test/behavioral/node_modules $d/o/d/node_modules
cd $d/o/d; /home/user/Loc/node_modules/.bin/tsc --noEmit -p . > $d/tsc.log 2>&1; echo "$1: $(grep -c 'error TS' $d/tsc.log)"; grep 'error TS' $d/tsc.log | grep -v "'pg'\|jose\|tsup\|vitest\|drizzle-kit\|TS7006\|TS18046\|/me/memberships" | cut -c1-260 | head -8
