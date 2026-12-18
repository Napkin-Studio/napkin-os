#!/bin/bash
# Regression gate: fuzzer, then rounds 4, 3, 2, 1 (one at a time, so timing rows aren't disturbed)
S=/tmp/claude-0/s/526803119763/scratchpad; L=$S/gate-$1.log; : > $L
mkdir -p $S/fuzz/fail-$1
( cd $S/fuzz && FAILDIR=fail-$1 node fuzz.cjs 1 1000 > gate-$1.f.log 2>&1; FAILDIR=fail-$1 node fuzz.cjs 1 150 --big > gate-$1.fb.log 2>&1 )
echo "fuzz:     $(grep '"done"' $S/fuzz/gate-$1.f.log)" >> $L
echo "fuzz big: $(grep '"done"' $S/fuzz/gate-$1.fb.log)" >> $L
( cd $S/r9fix/r8 && RT_URL='http://127.0.0.1:8765/engine/run.html?w=1600&h=900' timeout 3000 node run.cjs > run.$1.log 2>&1; node score.cjs > score.$1.log 2>&1 )
echo "round8:   $(grep -E '^\{"pass"' $S/r9fix/r8/score.$1.log | head -1)" >> $L; grep -E "^fail " $S/r9fix/r8/score.$1.log >> $L
( cd $S/r8fix/r7c8 && SET_BASE=http://127.0.0.1:8765 timeout 2400 node run.cjs > run.$1.log 2>&1; SET_BASE=http://127.0.0.1:8765 timeout 1800 node run.cjs timing > runT.$1.log 2>&1; node score.cjs > score.$1.log 2>&1 )
echo "round7:   $(grep -E '^\{' $S/r8fix/r7c8/score.$1.log | tail -1)" >> $L; grep -E "  fail  " $S/r8fix/r7c8/score.$1.log >> $L
( cd $S/r7fix/r6 && timeout 2400 node run.cjs > run.$1.log 2>&1; node score.cjs > score.$1.log 2>&1 )
echo "round6:   $(tail -2 $S/r7fix/r6/score.$1.log | head -1)" >> $L; grep -E "  fail  " $S/r7fix/r6/score.$1.log >> $L
( cd $S/r6fix/r5 && rm -f results.json diag.json && timeout 2400 node run.cjs > run.$1.log 2>&1; timeout 900 node diag.cjs > diag.$1.log 2>&1; node score.cjs > score.$1.log 2>&1 )
echo "round5:   pass $(grep -cE '^[0-9.]+ +\S+ +PASS' $S/r6fix/r5/score.$1.log) fail $(grep -cE '^[0-9.]+ +\S+ +FAIL' $S/r6fix/r5/score.$1.log) disputed $(grep -cE '^[0-9.]+ +\S+ +DISPUTED' $S/r6fix/r5/score.$1.log)" >> $L; grep -E '^[0-9.]+ +\S+ +FAIL' $S/r6fix/r5/score.$1.log >> $L
( cd $S/r5fix/r4 && timeout 1800 node run.cjs > run.$1.log 2>&1; node score.cjs > score.$1.log 2>&1 )
echo "round4:   $(grep '"PASS"' $S/r5fix/r4/score.$1.log | head -1)" >> $L; grep -E "  FAIL " $S/r5fix/r4/score.$1.log >> $L
( cd $S/r4fix/r3 && timeout 1800 node run.cjs > run.$1.log 2>&1; node score.cjs > score.$1.log 2>&1 )
echo "round3:   $(tail -1 $S/r4fix/r3/score.$1.log)" >> $L; grep -E " FAIL " $S/r4fix/r3/score.$1.log >> $L
( cd $S/redteam2/rescore && timeout 1800 node run.cjs > run.$1.log 2>&1 )
echo "round2:   pass $(grep -cE '^\S+\s+pass' $S/redteam2/rescore/run.$1.log)" >> $L; grep -E '^\S+\s+(fail|error)' $S/redteam2/rescore/run.$1.log >> $L
( cd $S/redteam/rescore && timeout 2400 node run.cjs > run.$1.log 2>&1 )
echo "round1:" >> $L; grep -E "^S[0-9]+ " $S/redteam/rescore/run.$1.log | sed -E 's/\} \{.*/}/' >> $L; grep FAIL $S/redteam/rescore/run.$1.log >> $L
echo GATE-DONE >> $L
