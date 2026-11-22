import { expect, test } from "bun:test";
import type { Lanes } from "./schedule";
import { listStoreFeed } from "./listStoreFeed";
import type { AcpmuxSessionEntry } from "./sessionList";

/// A lane that holds idle work until the test runs it, and timers the test fires.
function fakes() {
  const idle = new Map<string, () => void>();
  const lanes = {
    idle: (key: string, fn: () => void) => void idle.set(key, fn),
    flush: (key?: string) => {
      for (const [k, fn] of [...idle]) {
        if (key !== undefined && k !== key) continue;
        idle.delete(k);
        fn();
      }
    },
  } as unknown as Lanes;
  const timers: (() => void)[] = [];
  return {
    idle,
    lanes: () => lanes,
    timers: { set: (cb: () => void) => timers.push(cb), clear: () => undefined },
    fire: () => timers.splice(0).forEach((cb) => cb()),
  };
}

const list = (...ids: string[]) => ids.map((sessionId) => ({ sessionId }) as AcpmuxSessionEntry);

test("the first list goes in at once, later ones on the idle lane, coalesced to the newest", () => {
  const given: string[][] = [];
  const store = { set: (sessions: readonly AcpmuxSessionEntry[]) => void given.push(sessions.map((s) => s.sessionId)) };
  const f = fakes();
  const feed = listStoreFeed(store, f.lanes, f.timers);
  feed.give(list("a"));
  expect(given).toEqual([["a"]]);
  feed.give(list("a", "b"));
  feed.give(list("a", "b", "c"));
  // Nothing on the frame path: both wait in the idle lane under one key.
  expect(given).toEqual([["a"]]);
  expect(f.idle.size).toBe(1);
  f.lanes().flush();
  expect(given).toEqual([["a"], ["a", "b", "c"]]);
});

test("an empty first list leaves the next one on the frame too", () => {
  const given: number[] = [];
  const f = fakes();
  const feed = listStoreFeed({ set: (s) => void given.push(s.length) }, f.lanes, f.timers);
  feed.give([]);
  feed.give(list("a"));
  expect(given).toEqual([0, 1]);
  expect(f.idle.size).toBe(0);
});

test("a list the idle lane has not run within STALE_MS goes in then", () => {
  const given: number[] = [];
  const f = fakes();
  const feed = listStoreFeed({ set: (s) => void given.push(s.length) }, f.lanes, f.timers);
  feed.give(list("a"));
  feed.give(list("a", "b"));
  f.fire();
  expect(given).toEqual([1, 2]);
  expect(f.idle.size).toBe(0);
});
