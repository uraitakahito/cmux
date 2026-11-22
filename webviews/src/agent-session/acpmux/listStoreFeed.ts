// The session list's indexes (the hover cards' and the sub-session cards' stores) are background work:
// they read every listed chat, and the list changes whenever any agent on the Mac does something. Leo,
// 2026-11-22: "i think visually there's sometimes still more to be desired maybe esp at heavy load. aka
// right now for some reason. all things slow down, and i think the interactive/visible parts of cmux are
// not prioritized enough, potentially." On his Mac at load 95 (about 3,000 listed chats, agents busy), a
// shown chat page's renderer spent a third of its JavaScript time rebuilding these indexes in layout
// effects, which run before the frame paints, so the focused chat's frames waited on chats nobody looked
// at (frame interval p95 75 ms, 52 frames over 50 ms in 10 s).
//
// So the first list a store gets goes in at once (the cards' first frame has it), and every later one
// goes to the page's idle lane (schedule/lanes.ts): after input and frame work, coalesced to the newest
// list, never while the page is hidden. A list that waited `STALE_MS` while the page is shown goes in
// then anyway, so a card's state is never more than that behind under a stream that keeps the frame
// lane busy.
import { useLayoutEffect, useRef } from "react";
import { pageLanes, type Lanes } from "./schedule";
import type { AcpmuxSessionEntry } from "./sessionList";

/// How long a shown page's index may lag the list it was given, at most.
export const STALE_MS = 750;

type ListStore = { set(sessions: readonly AcpmuxSessionEntry[]): void };

let nextKey = 0;

/// A feed of one store: `give(list)` hands it a list, at once the first time, then on the idle lane.
export function listStoreFeed(
  store: ListStore,
  lanes: () => Lanes = pageLanes,
  timers: { set(cb: () => void, ms: number): unknown; clear(id: unknown): void } = {
    set: (cb, ms) => setTimeout(cb, ms),
    clear: (id) => clearTimeout(id as ReturnType<typeof setTimeout>),
  },
) {
  const key = `list-store-${(nextKey += 1)}`;
  let fed = false;
  let stale: unknown;
  const run = (sessions: readonly AcpmuxSessionEntry[]) => () => {
    if (stale !== undefined) timers.clear(stale);
    stale = undefined;
    store.set(sessions);
  };
  return {
    give(sessions: readonly AcpmuxSessionEntry[]): void {
      if (!fed) {
        // Until a store has a list, its cards draw nothing: the first one is on the frame.
        if (sessions.length > 0) fed = true;
        store.set(sessions);
        return;
      }
      const lane = lanes();
      lane.idle(key, run(sessions));
      // Hidden, the lane holds it until the page shows; shown, it waits at most STALE_MS.
      stale ??= timers.set(() => {
        stale = undefined;
        if (globalThis.document?.visibilityState !== "hidden") lane.flush(key);
      }, STALE_MS);
    },
    dispose(): void {
      if (stale !== undefined) timers.clear(stale);
      stale = undefined;
    },
  };
}

/// Feeds `store` each `sessions` the page renders, off the frame path after the first (``listStoreFeed``).
export function useListStoreFeed(store: ListStore, sessions: readonly AcpmuxSessionEntry[]): void {
  const feed = useRef<ReturnType<typeof listStoreFeed> | null>(null);
  feed.current ??= listStoreFeed(store);
  useLayoutEffect(() => {
    feed.current!.give(sessions);
  }, [sessions]);
  useLayoutEffect(() => () => feed.current?.dispose(), []);
}
