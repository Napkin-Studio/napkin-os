#!/bin/bash
# The motion gate: unit, browser (determinism, checks, good cards, shapes, fuzz), compose. ./gate.sh <label>
cd "$(dirname "$0")"; L=out/gate-$1.log; : > $L
node test/unit.mjs 2>&1 | tail -3 >> $L
node test/browser.cjs ${2:-300} 2>&1 | grep -E "FAIL|CRASH|HANG|PAGEERROR|fuzz|browser" >> $L
node test/compose.cjs 2>&1 | grep -E "^FAIL|\{\"compose" >> $L
sha256sum engine/*.js tools/*.cjs | sha256sum | cut -c1-16 | sed 's/^/engine+tools hash /' >> $L
echo GATE-DONE >> $L
