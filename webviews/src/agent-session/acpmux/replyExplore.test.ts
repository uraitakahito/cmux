/// <reference types="bun" />
// Exploration (not committed): which delivery or refold path draws one reply's text twice.
import { afterAll, afterEach, expect, test } from "bun:test";
import { connectClient, FakeDaemon, VirtualClock } from "../../../bench/stateGrowth";
import type { EventRecord } from "./direct";
import windowRecords from "./zzExploreWindow.json";

const S = "0190a000-0000-7000-8000-00000000d0b1";
let clock: VirtualClock | undefined;
const scope = globalThis as any;
const hadWindow = "window" in scope;
afterEach(() => {
  clock?.uninstall();
  clock = undefined;
});
afterAll(() => {
  if (!hadWindow) delete scope.window;
});

const win = (windowRecords as EventRecord[]).map((e) => ({ ...e, sessionId: S }));
const SEG = "-.1a202220cf4.2";
const isReply = (e: EventRecord) => JSON.stringify(e.msg).includes(SEG);
const reply = win.filter(isReply);
const text = reply.map((e) => (e.msg as any).params.update.content.text).join("");
const paras = text.split("\n\n").filter((p) => p.length >= 40);

function prefix(): EventRecord[] {
  const base = win[0]!.seq - 20;
  const at = win[0]!.at - 1000;
  const mk = (i: number, dir: string, kind: string, msg: any) => ({ sessionId: S, seq: base + i, at: at + i, dir, kind, msg }) as EventRecord;
  return [
    mk(1, "mux", "user_message", { text: "Watch the lanes.", promptId: "p1", turnId: "t1" }),
    mk(2, "mux", "turn_started", { turnId: "t1", promptId: "p1" }),
    mk(3, "in", "agent_message_chunk", { jsonrpc: "2.0", method: "session/update", params: { sessionId: S, update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "Watching." }, messageId: "msg_first" } } }),
    mk(4, "mux", "turn_end", { turnId: "t1" }),
    mk(5, "mux", "turn_result", { status: "completed", promptId: "p1", turnId: "t1" }),
  ];
}
function suffix(n: number): EventRecord[] {
  const last = win.at(-1)!;
  return Array.from({ length: n }, (_, i) => ({
    sessionId: S, seq: last.seq + 1 + i, at: last.at + 10 * (i + 1), dir: "in", kind: "agent_thought_chunk",
    msg: { jsonrpc: "2.0", method: "session/update", params: { _meta: { acpmux: { subagent: `${S}/toolu_x${i % 5}` } }, sessionId: `${S}/toolu_x${i % 5}`, update: { sessionUpdate: "agent_thought_chunk", content: { type: "text", text: `t${i}` } } } },
  }) as EventRecord);
}

const bad: string[] = [];
function check(name: string, rows: readonly any[]) {
  const assistants = rows.filter((r) => r.kind === "assistant" && paras.some((p) => (r.text ?? "").includes(p.slice(0, 30))));
  const copies = paras.map((p) => rows.reduce((n, r) => n + ((r.text ?? "").split(p).length - 1), 0));
  const line = `${name}: rows=${assistants.length} ids=${assistants.map((r) => r.id).join(",")} copies=${copies.join("/")}`;
  if (assistants.length !== 1 || copies.some((c) => c !== 1)) bad.push(line);
  return line;
}

async function open(history: EventRecord[]) {
  clock = new VirtualClock().install();
  scope.window ??= globalThis;
  const daemon = new FakeDaemon();
  daemon.add({ sessionId: S, status: "running", updatedAt: 1 }, history);
  const run = await connectClient(daemon, S, clock);
  return { daemon, ...run };
}
async function done(r: { client: any }) {
  r.client.close();
  await clock!.advance(10);
  clock!.uninstall();
  clock = undefined;
}

test("explore real-shaped window", async () => {
  const head = prefix();
  const replyFrom = win.findIndex(isReply);
  const replyTo = win.findLastIndex(isReply);
  const points = [];
  for (let i = replyFrom - 1; i <= replyTo + 2; i += 3) points.push(i);
  for (const tailLen of [0, 380]) {
    const tail = suffix(tailLen);
    const all = [...head, ...win, ...tail];
    // live in order
    {
      const r = await open(head.slice());
      r.daemon.push([...win, ...tail]);
      await clock!.advance(3000);
      check(`live/t${tailLen}`, r.rows());
      await done(r);
    }
    // reopen (attach newest page), then scroll up
    {
      const r = await open(all.slice());
      await clock!.advance(3000);
      check(`open/t${tailLen}`, r.rows());
      r.client.setFollowing(false);
      for (let i = 0; i < 5; i++) {
        await r.client.loadOlder(undefined, false, true).catch(() => undefined);
        await clock!.advance(500);
      }
      check(`open+older/t${tailLen}`, r.rows());
      await done(r);
    }
    for (const x of points) {
      const cut = head.length + x + 1;
      // open at x, rest live
      {
        const r = await open(all.slice(0, cut));
        await clock!.advance(1000);
        r.daemon.push(all.slice(cut));
        await clock!.advance(3000);
        check(`openAt${x}+live/t${tailLen}`, r.rows());
        r.client.setFollowing(false);
        for (let i = 0; i < 4; i++) {
          await r.client.loadOlder(undefined, false, true).catch(() => undefined);
          await clock!.advance(500);
        }
        check(`openAt${x}+live+older/t${tailLen}`, r.rows());
        await done(r);
      }
      // reconnect at x
      {
        const r = await open(head.slice());
        r.daemon.push(all.slice(head.length, cut));
        await clock!.advance(500);
        r.daemon.drop();
        r.daemon.push(all.slice(cut, cut + 25), false);
        await clock!.advance(30_000);
        r.daemon.push(all.slice(cut + 25));
        await clock!.advance(3000);
        check(`reconnectAt${x}/t${tailLen}`, r.rows());
        await done(r);
      }
      // lag at x
      {
        const r = await open(head.slice());
        r.daemon.push(all.slice(head.length, cut));
        r.daemon.push(all.slice(cut, cut + 25), false);
        (r.daemon as any).send("_acpmux/lagged", { dropped: 25, sessionIds: [S] });
        await clock!.advance(500);
        r.daemon.push(all.slice(cut + 25));
        await clock!.advance(3000);
        check(`lagAt${x}/t${tailLen}`, r.rows());
        await done(r);
      }
      // the record at x again, late
      {
        const r = await open(head.slice());
        const rest = all.slice(head.length);
        const late = all[cut - 1]!;
        for (const e of rest) r.daemon.push([e], e !== late);
        await clock!.advance(300);
        r.daemon.deliver(late);
        await clock!.advance(3000);
        check(`lateAt${x}/t${tailLen}`, r.rows());
        await done(r);
      }
    }
  }
  console.log(`EXPLORE-BAD ${bad.length}`);
  for (const line of bad.slice(0, 60)) console.log(`EXPLORE ${line}`);
  expect(true).toBe(true);
}, 900_000);
