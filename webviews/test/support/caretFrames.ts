// The caret as each painted frame showed it, from an edit's input to its settled place.
//
// Leo, 2026-11-22: "when im pasting attachments or whatever, there's a breif moment where i see the
// caret at the beginning of the composer after the preview for the attachment has already shown up,
// and then it doesn't follow as fast, it follows with a delay. we can't have that."
//
// Every frame after the input, read after that frame painted (paintedFrames.ts), records two things:
// - `shown`: the caret the person sees. On a line that holds an attachment the field draws its own
//   bar (composer/inlineCaret.ts) and the native caret is clear, so that bar; elsewhere the native
//   caret, which the engine paints at the selection.
// - `truth`: where the selection is in that frame's layout, the collapsed range's own box.
// A frame whose shown caret is not at its truth (more than `CARET_SLOP_PX` off, or none while the
// field has focus) is a frame the caret was out of place in. The input-to-caret time is from the
// input to the first frame from which the shown caret stays at its final place.
import type { Page } from "playwright";
import { installPaintedFrames } from "./paintedFrames";

export type CaretBox = { x: number; top: number; bottom: number };
/** `chips`: the attachments' widths in the text, summed (how far they push what comes after them). */
export type CaretFrame = { at: number; focused: boolean; shown: CaretBox | null; truth: CaretBox | null; chips: number };
export type CaretTrace = { inputAt: number; frames: CaretFrame[]; final: CaretFrame };

/** How far apart, in CSS px, two carets may be and still be the same place (a 2px bar centered on
 *  the point, an engine's caret on whole pixels). */
export const CARET_SLOP_PX = 1.5;
/** One frame at 60 Hz. */
export const FRAME_MS = 1000 / 60;

declare global {
  interface Window {
    cmuxCaretTrace?: {
      start(field: string): void;
      /** Marks the input now (an event the test dispatches itself). */
      input(): void;
      stop(): CaretTrace;
      read(field: string): CaretFrame;
    };
  }
}

/** The page side; runs in the page, so it closes over nothing. */
function defineCaretTrace() {
  if (window.cmuxCaretTrace) return;
  const box = (rect: { left: number; top: number; bottom: number; width?: number }, centered = false) => ({
    x: centered ? rect.left + (rect.width ?? 0) / 2 : rect.left,
    top: rect.top,
    bottom: rect.bottom,
  });
  /** The collapsed selection's own box: its range's last rect, else the place a caret in an empty
   *  line or beside an element stands (the child after it, or the line's content start). */
  const truthOf = (editor: Element): CaretBox | null => {
    const selection = document.getSelection();
    if (!selection?.rangeCount || !selection.isCollapsed || !editor.contains(selection.anchorNode)) return null;
    const range = selection.getRangeAt(0);
    const rects = range.getClientRects();
    const last = rects[rects.length - 1];
    if (last && last.bottom > last.top) return box(last);
    const node = selection.anchorNode!;
    const offset = selection.anchorOffset;
    if (node.nodeType === Node.ELEMENT_NODE) {
      const element = node as Element;
      const after = element.childNodes[offset];
      const before = element.childNodes[offset - 1];
      const rectOf = (child: ChildNode | undefined) => {
        if (!child) return undefined;
        if (child.nodeType === Node.ELEMENT_NODE) return (child as Element).getBoundingClientRect();
        const around = document.createRange();
        around.selectNodeContents(child);
        return around.getBoundingClientRect();
      };
      const next = rectOf(after);
      if (next && next.height > 0 && !(after instanceof HTMLBRElement)) return box(next);
      const previous = rectOf(before);
      if (previous && previous.height > 0 && !(before instanceof HTMLBRElement))
        return { x: previous.right, top: previous.top, bottom: previous.bottom };
      const line = element.getBoundingClientRect();
      const style = getComputedStyle(element);
      const height = parseFloat(style.lineHeight) || parseFloat(style.fontSize) * 1.2;
      return { x: line.left + parseFloat(style.paddingLeft || "0"), top: line.top, bottom: line.top + height };
    }
    return null;
  };
  const read = (field: string): CaretFrame => {
    const editor = document.querySelector(field);
    const at = performance.now();
    if (!editor) return { at, focused: false, shown: null, truth: null, chips: 0 };
    let chips = 0;
    for (const chip of editor.querySelectorAll("[data-inline-attachment]")) chips += chip.getBoundingClientRect().width;
    const focused = editor === document.activeElement || editor.contains(document.activeElement);
    const truth = truthOf(editor);
    const anchor = document.getSelection()?.anchorNode;
    const anchorElement = anchor && (anchor.nodeType === Node.ELEMENT_NODE ? (anchor as Element) : anchor.parentElement);
    const drawnLine = Boolean(anchorElement?.closest(".acpmux-md-caret-line"));
    let shown: CaretBox | null = truth;
    if (drawnLine) {
      const bar = (editor.closest(".acpmux-md-field") ?? editor.parentElement)?.querySelector<HTMLElement>(
        ".acpmux-md-caret",
      );
      shown = bar && !bar.hidden && getComputedStyle(bar).display !== "none" ? box(bar.getBoundingClientRect(), true) : null;
    }
    return { at, focused, shown: focused ? shown : null, truth, chips: Math.round(chips) };
  };
  let frames: CaretFrame[] = [];
  let inputAt = 0;
  let stop: (() => void) | undefined;
  let current = "";
  const mark = (event: Event) => {
    if (!inputAt) inputAt = event.timeStamp || performance.now();
  };
  const kinds = ["keydown", "beforeinput", "paste", "drop", "compositionstart", "mousedown"];
  window.cmuxCaretTrace = {
    start(field) {
      stop?.();
      current = field;
      frames = [];
      inputAt = 0;
      for (const kind of kinds) addEventListener(kind, mark, { capture: true });
      stop = window.cmuxAfterPaint((frame) => {
        if (!inputAt) return;
        frames.push({ ...read(current), at: frame });
      });
    },
    input() {
      if (!inputAt) inputAt = performance.now();
    },
    stop() {
      stop?.();
      stop = undefined;
      for (const kind of kinds) removeEventListener(kind, mark, { capture: true });
      return { inputAt, frames, final: read(current) };
    },
    read,
  };
}

export async function installCaretTrace(page: Page) {
  await installPaintedFrames(page);
  await page.addInitScript(defineCaretTrace);
  await page.evaluate(defineCaretTrace);
}

const near = (a: CaretBox | null, b: CaretBox | null) =>
  a !== null && b !== null && Math.abs(a.x - b.x) <= CARET_SLOP_PX && Math.abs((a.top + a.bottom) / 2 - (b.top + b.bottom) / 2) <= Math.max(CARET_SLOP_PX, (b.bottom - b.top) / 2);

export type CaretVerdict = {
  /** Frames whose shown caret was not where that frame's selection was. */
  wrongFrames: { at: number; afterInputMs: number; shown: CaretBox | null; truth: CaretBox | null }[];
  /** From the input to the first frame from which the shown caret stays at its final place. */
  inputToCaretMs: number | null;
  /** Frames after the input before the caret settled. */
  framesToSettle: number;
  /** From the input to the first frame from which the attachments in the text keep their final
   *  width: the caret can be at its final place no sooner. Null with none. */
  inputToChipsMs: number | null;
};

/** What a trace says: the frames the caret was out of place in, and its input-to-caret time. */
export function judgeCaret(trace: CaretTrace): CaretVerdict {
  const { inputAt, frames, final } = trace;
  const after = frames.filter((frame) => frame.at >= inputAt - FRAME_MS);
  const wrongFrames = after
    .filter((frame) => frame.focused && !near(frame.shown, frame.truth))
    .map((frame) => ({ at: frame.at, afterInputMs: frame.at - inputAt, shown: frame.shown, truth: frame.truth }));
  const target = final.shown ?? final.truth;
  let settled = after.length;
  for (let index = after.length - 1; index >= 0; index--) {
    if (!near(after[index]!.shown, target)) break;
    settled = index;
  }
  const settledFrame = after[settled];
  let chipsAt: number | null = null;
  if (final.chips > 0) {
    let index = after.length;
    while (index > 0 && Math.abs(after[index - 1]!.chips - final.chips) <= 1) index--;
    chipsAt = after[index] ? Math.max(0, after[index]!.at - inputAt) : null;
  }
  return {
    wrongFrames,
    inputToCaretMs: settledFrame ? Math.max(0, settledFrame.at - inputAt) : null,
    framesToSettle: settled,
    inputToChipsMs: chipsAt,
  };
}
