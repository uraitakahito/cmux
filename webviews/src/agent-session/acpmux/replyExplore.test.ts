/// <reference types="bun" />
// Exploration: which delivery or refold path draws one reply's text twice. Prints, does not assert.
import { afterEach, beforeAll, expect, test } from "bun:test";
import { connectClient, FakeDaemon, VirtualClock } from "../../../bench/stateGrowth";
import type { EventRecord } from "./direct";
import { buildReplyChat, REPLY_MESSAGE, REPLY_PARAGRAPHS, REPLY_SESSION } from "./replyReplay.fixture";

let clock: VirtualClock;
beforeAll(() => {
  (globalThis as any).window ??= globalThis;
});
afterEach(() => clock?.uninstall());

function report(name: string, rows: readonly any[]) {
  const assistants = rows.filter((row) => row.kind === "assistant" && /Copy\/Fork|cause was|measured it/.test(row.text ?? ""));
  const copies = REPLY_PARAGRAPHS.map((p) => rows.reduce((n, row) => n + ((row.text ?? "").split(p).length - 1), 0));
  console.log(`EXPLORE ${name}: rows=${assistants.length} ids=${assistants.map((r) => r.id).join(",")} copies=${copies.join("/")}`);
  return { rows: assistants.length, copies };
}

async function open(history: EventRecord[]) {
  clock = new VirtualClock().install();
  const daemon = new FakeDaemon();
  daemon.add({ sessionId: REPLY_SESSION, status: "running", updatedAt: 1 }, history);
  const run = await connectClient(daemon, REPLY_SESSION, clock);
  return { daemon, ...run };
}

const send = (daemon: FakeDaemon, method: string, params: unknown) => (daemon as any).send(method, params);

test("explore", async () => {
  const out: Record<string, unknown> = {};
  for (const filler of [40, 4500, 6000]) {
    const chat = buildReplyChat({ filler });
    const live = chat.events.slice(chat.firstLive);
    const head = chat.events.slice(0, chat.firstLive);
    const mid = chat.events.findIndex((e) => e.seq === chat.secondParagraphSeq);
    const tag = (s: string) => `${s}/filler${filler}`;

    // baseline: live, in order
    {
      const r = await open(head.slice());
      r.daemon.push(live);
      await clock.advance(2000);
      out[tag("live")] = report(tag("live"), r.rows());
      r.client.close();
      clock.uninstall();
    }
    // every chunk twice
    {
      const r = await open(head.slice());
      for (const e of live) {
        r.daemon.push([e]);
        if (e.kind === "agent_message_chunk") r.daemon.deliver(e);
      }
      await clock.advance(2000);
      out[tag("twice")] = report(tag("twice"), r.rows());
      r.client.close();
      clock.uninstall();
    }
    // twice, the duplicate after the turn ended
    {
      const r = await open(head.slice());
      r.daemon.push(live);
      await clock.advance(200);
      for (const e of live) if (e.kind === "agent_message_chunk" && e.seq >= chat.secondParagraphSeq) r.daemon.deliver(e);
      await clock.advance(2000);
      out[tag("twiceLate")] = report(tag("twiceLate"), r.rows());
      r.client.close();
      clock.uninstall();
    }
    // a late chunk
    {
      const r = await open(head.slice());
      const late = live.find((e) => e.seq === chat.secondParagraphSeq)!;
      for (const e of live) r.daemon.push([e], e !== late);
      await clock.advance(200);
      r.daemon.deliver(late);
      await clock.advance(2000);
      out[tag("late")] = report(tag("late"), r.rows());
      r.client.close();
      clock.uninstall();
    }
    // lag: lost after the second paragraph's start, then lagged
    {
      const r = await open(head.slice());
      const cut = mid - chat.firstLive;
      r.daemon.push(live.slice(0, cut));
      r.daemon.push(live.slice(cut, cut + 30), false);
      send(r.daemon, "_acpmux/lagged", { dropped: 30, sessionIds: [REPLY_SESSION] });
      await clock.advance(500);
      r.daemon.push(live.slice(cut + 30));
      await clock.advance(2000);
      out[tag("lag")] = report(tag("lag"), r.rows());
      r.client.close();
      clock.uninstall();
    }
    // lag notice when nothing was lost (cursor inside the reply)
    {
      const r = await open(head.slice());
      const cut = mid - chat.firstLive;
      r.daemon.push(live.slice(0, cut + 3));
      send(r.daemon, "_acpmux/lagged", { dropped: 1, sessionIds: [REPLY_SESSION] });
      r.daemon.push(live.slice(cut + 3, cut + 10));
      await clock.advance(500);
      r.daemon.push(live.slice(cut + 10));
      await clock.advance(2000);
      out[tag("lagNoLoss")] = report(tag("lagNoLoss"), r.rows());
      r.client.close();
      clock.uninstall();
    }
    // reconnect mid reply
    {
      const r = await open(head.slice());
      const cut = mid - chat.firstLive;
      r.daemon.push(live.slice(0, cut));
      r.daemon.drop();
      r.daemon.push(live.slice(cut, cut + 30), false);
      await clock.advance(30_000);
      r.daemon.push(live.slice(cut + 30));
      await clock.advance(2000);
      out[tag("reconnect")] = report(tag("reconnect"), r.rows());
      r.client.close();
      clock.uninstall();
    }
    // reopen: attach reads the whole stored chat
    {
      const r = await open(chat.events.slice());
      await clock.advance(2000);
      out[tag("open")] = report(tag("open"), r.rows());
      // scroll up: older pages
      for (let i = 0; i < 6; i++) {
        await r.client.loadOlder().catch(() => undefined);
        await clock.advance(500);
      }
      out[tag("openOlder")] = report(tag("openOlder"), r.rows());
      r.client.close();
      clock.uninstall();
    }
    // not following, then a late chunk (held > 5000 refuses the shed)
    {
      const r = await open(head.slice());
      r.client.setFollowing(false);
      const cut = mid - chat.firstLive;
      const late = live[cut + 2]!;
      for (const e of live) r.daemon.push([e], e !== late);
      await clock.advance(200);
      r.daemon.deliver(late);
      await clock.advance(2000);
      out[tag("notFollowingLate")] = report(tag("notFollowingLate"), r.rows());
      r.client.setFollowing(true);
      await clock.advance(2000);
      out[tag("notFollowingLate+follow")] = report(tag("notFollowingLate+follow"), r.rows());
      for (let i = 0; i < 6; i++) {
        await r.client.loadOlder().catch(() => undefined);
        await clock.advance(500);
      }
      out[tag("notFollowingLate+older")] = report(tag("notFollowingLate+older"), r.rows());
      r.client.close();
      clock.uninstall();
    }
    // following, shed during the reply, then scroll up
    {
      const r = await open(head.slice());
      for (const e of live) r.daemon.push([e]);
      await clock.advance(2000);
      out[tag("shed")] = report(tag("shed"), r.rows());
      for (let i = 0; i < 6; i++) {
        await r.client.loadOlder().catch(() => undefined);
        await clock.advance(500);
      }
      out[tag("shed+older")] = report(tag("shed+older"), r.rows());
      r.client.close();
      clock.uninstall();
    }
  }
  console.log(JSON.stringify(out));
  expect(true).toBe(true);
}, 600_000);
