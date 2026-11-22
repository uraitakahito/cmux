set -o pipefail
cd webviews
echo "== FIX: tests"
bun test test/reload-first-frame-folds.test.tsx test/chat-sim.test.ts test/restore-monotonic-trace.test.tsx test/agent-pane-cached-chat-open.test.ts test/agent-pane-new-tab-cached-chat.test.ts 2>&1 | tail -150
rc=$?
echo "== FIX: typecheck"
vp check --no-fmt --no-lint 2>&1 | tail -30
echo "== FIX: fmt"
vp fmt --check src/agent-session/acpmux/App.tsx src/agent-session/acpmux/direct.ts src/agent-session/acpmux/tailCache.ts src/agent-session/acpmux/model.ts src/agent-session/acpmux/sim/scenarios.ts test/chat-sim.test.ts test/reload-first-frame-folds.test.tsx 2>&1 | tail -20
echo "== BASELINE (fix reverted): reload test"
git -C .. apply -R webviews/scratch-remount-fix.patch && bun test test/reload-first-frame-folds.test.tsx 2>&1 | tail -100
exit $rc
