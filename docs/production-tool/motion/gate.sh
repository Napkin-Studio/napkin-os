#!/bin/bash
# The motion gate: unit, browser (determinism, checks, good cards, shapes, fuzz), compose. ./gate.sh <label> [fuzz]
# RT=1 ./gate.sh <label> also runs every red-team row (needs footage/: see README) and records the verdict counts.
cd "$(dirname "$0")"; mkdir -p out; L=out/gate-$1.log; : > $L
node test/unit.mjs 2>&1 | tail -3 >> $L
node test/browser.cjs ${2:-300} 2>&1 | grep -E "FAIL|CRASH|HANG|PAGEERROR|fuzz|browser" >> $L
node test/compose.cjs 2>&1 | grep -E "^FAIL|\{\"compose" >> $L
[ "$RT" = 1 ] && (cd redteam && node run.cjs . 2>&1 | grep -oE '\.\.\. [A-Z_]+' | sort | uniq -c | sed 's/^/redteam /') >> $L
sha256sum engine/*.js tools/*.cjs | sha256sum | cut -c1-16 | sed 's/^/engine+tools hash /' >> $L
echo GATE-DONE >> $L
