set -o pipefail
cd webviews
M=src/agent-session/acpmux/model.ts
dump() { bun scripts/chat-sim.ts received-sent-as-activity --trace /tmp/rs.jsonl | head -3; bun -e 'for (const l of require("fs").readFileSync("/tmp/rs.jsonl","utf8").split("\n").filter(Boolean)) { const s=JSON.parse(l); const m=(s.rows||[]).filter(r=>r.message); if (m.length) console.log("ST02", s.step, s.label.slice(0,30), JSON.stringify(m.map(r=>[r.id,r.message,r.gap,r.toolGap]))) }'; }
cp $M /tmp/model.fixed.ts
sed -i 's/prev.foldOpen !== true \&\& //' $M
echo "=== BEFORE"; dump
cp /tmp/model.fixed.ts $M
echo "=== AFTER"; dump
echo "=== TESTS"
bun test test/received-sent-activity-gap.test.ts test/chat-sim.test.ts test/agent-pane-background-turns.test.ts test/transcript-spacing-kinds.test.ts 2>&1 | grep -E "^\(fail\)|pass$|fail$|^ *[0-9]+ (pass|fail)|error:" 
echo "=== TYPECHECK"
bun run typecheck 2>&1 | grep -E "acpmux/sim|received-sent|model.ts|error" | head -20; echo typecheck-exit=$?
