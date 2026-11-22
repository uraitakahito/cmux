// scratch: replays Leo's real log around "Still running; nothing new." and reports when its footer appears.
import { expect, test } from "bun:test";
import { JSDOM } from "jsdom";
import fs from "node:fs";
import type { EventRecord } from "./direct";

const dom = new JSDOM("<!doctype html>", { url: "http://localhost/" });
(globalThis as any).window = dom.window;
(globalThis as any).document = dom.window.document;

const DIR = process.env.LOG_DIR!;
const FROM = Number(process.env.FROM ?? 5108900);
const SPLIT = Number(process.env.SPLIT ?? 5110300);
const TO = Number(process.env.TO ?? 5111500);
const STATUS = process.env.STATUS ?? "idle";
const tick = () => new Promise((resolve) => setTimeout(resolve, 0));

test("replay", async () => {
  const all: EventRecord[] = [];
  for (const file of ["000767.ndjson", "000768.ndjson"])
    for (const line of fs.readFileSync(`${DIR}/${file}`, "utf8").split("\n"))
      if (line) {
        const e = JSON.parse(line);
        if (e.seq >= FROM && e.seq <= TO) all.push(e);
      }
  const { AcpmuxDirectClient } = await import("./direct");
  const { MockAcpmuxSocket, mockHost } = await import("./mock");
  const { turnView } = await import("./conversation/turns");
  let target = "";
  let socket: any;
  const sessionId = all[0]!.sessionId;
  class Chat extends MockAcpmuxSocket {
    constructor() {
      super(() => Promise.resolve());
      socket = this;
      const self = this as any;
      const answer = self.answer.bind(this);
      self.answer = async (method: string, params: any) => {
        if (method === "_acpmux/attach") {
          const result = (await answer(method, params)) as Record<string, unknown>;
          target = params.sessionId;
          const events = all.filter((e) => e.seq < SPLIT).map((e) => ({ ...e, sessionId: target }));
          return { ...result, events, hasMore: false, lastSeq: events.at(-1)!.seq, turnOpener: null };
        }
        if (method === "_acpmux/events") return { events: [], hasMore: false, lastSeq: SPLIT - 1 };
        return answer(method, params);
      };
    }
  }
  const frames: (() => void)[] = [];
  AcpmuxDirectClient.scheduleFrame = (run) => void frames.push(run);
  const flush = () => {
    for (const run of frames.splice(0)) run();
  };
  let snapshot: any = { rows: [] };
  await AcpmuxDirectClient.connect(mockHost, (next) => (snapshot = next), undefined, () => new Chat() as any);
  for (let i = 0; i < 200 && !target; i++) await tick();
  for (let i = 0; i < 20; i++) await tick();
  flush();
  let last = "";
  for (const e of all.filter((e) => e.seq >= SPLIT)) {
    socket.deliver({ jsonrpc: "2.0", method: "_acpmux/event", params: { ...e, sessionId: target } });
    if (STATUS === "running-bg" && e.kind === "background_turn")
      socket.deliver({
        jsonrpc: "2.0",
        method: "_acpmux/session_changed",
        params: { sessionId: target, kind: "status", session: { sessionId: target, status: (e.msg as any).state === "started" ? "running" : "idle" } },
      });
    await tick();
    flush();
    const rows = turnView(snapshot.rows, new Set(), { now: e.at, working: snapshot.isWorking, agentFamily: "claude" });
    const reply = rows.findIndex((r: any) => r.kind === "assistant" && r.text?.includes("Still running; nothing new"));
    const footer = rows.find((r: any) => r.kind === "turnSummary" && r.text?.includes("Still running; nothing new"));
    const prevFooter = undefined as any;
    const state = JSON.stringify({
      working: snapshot.isWorking,
      reply: reply >= 0,
      footer: footer && { id: footer.id, seq: footer.seq, work: !!footer.turnWork?.length, answerId: !!footer.answerId },
      prev: prevFooter && { id: prevFooter.id, seq: prevFooter.seq, work: !!prevFooter.turnWork?.length },
      tail: rows.slice(-6).map((r: any) => `${r.kind}:${String(r.id).slice(0, 26)}${r.kind === "turnSummary" ? `[seq=${r.seq},work=${r.turnWork?.length ?? 0},txt=${(r.text ?? "").slice(0, 8)}]` : ""}`),
    });
    if (state !== last) console.log(e.seq, e.at, e.kind, state);
    last = state;
  }
  expect(true).toBe(true);
}, 300_000);
