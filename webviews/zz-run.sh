#!/usr/bin/env bash
# Runs each related test file alone (a file's failure never hides another's) and lists the failing ones.
cd "$(dirname "$0")"
fails=0
while read -r f; do
  [ -f "$f" ] || { echo "MISSING $f"; continue; }
  if ! timeout 600 bun test "$f" > /tmp/zz.out 2>&1; then
    echo "FAILFILE $f"; grep -E "^\(fail\)" /tmp/zz.out | head -8 | sed 's/^/  /'; fails=$((fails+1))
  fi
done < zz-related.txt
echo "FAILFILES $fails"
exit 0
