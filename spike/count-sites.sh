#!/usr/bin/env bash
# Count the source sites window 2 rewrites, per tree. READ-only grep over .ddd files.
cd "$(dirname "$0")/.."
count() { # $1 label $2 regex $3.. dirs
  local label="$1" re="$2"; shift 2
  local n; n=$(grep -rhE --include=*.ddd "$re" "$@" 2>/dev/null | grep -vE '^\s*//' | wc -l)
  printf '%-34s %4s\n' "$label" "$n"
}
for set in "shipped:examples web/src/examples journey" "tests:test" "docs:docs"; do
  name=${set%%:*}; dirs=${set#*:}
  echo "## $name ($dirs)"
  count 'layout X { (decl)'            '^\s*layout [A-Za-z_]+ *\{' $dirs
  count 'layout: X (page/ui prop)'      '\blayout: *[A-Za-z_]+' $dirs
  count '  of which layout: none/default' '\blayout: *(none|default)\b' $dirs
  count 'menu { (ui block)'             '^\s*menu *\{ *$|^\s*menu *\{ *section +"' $dirs
  count 'menu { section: (page meta)'   'menu *\{ *(section|label|order|hidden) *:' $dirs
  count 'to: "…" (string link)'         '\bto: *"' $dirs
  count '  of which external http(s)'   '\bto: *"https?:' $dirs
  count 'navigate("…") (string)'        'navigate\( *"' $dirs
  count 'navigate(Page) (bare ref)'     'navigate\( *[A-Z][A-Za-z_]*' $dirs
  count 'link "x" -> "url" (menu ext)'  '\blink +"[^"]*" *->' $dirs
done
