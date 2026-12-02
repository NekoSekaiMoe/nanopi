/**
 * What Codex's "Exploring" cell does, split across Pi's two render planes.
 *
 * Codex groups read/list/search work into one cell that appears in the
 * transcript where the work started and keeps growing until the model stops
 * exploring:
 *
 *   • Exploring
 *     └ Read AGENTS.md, BUILDING.md
 *       Search spawnJob in packages/coding-agent/src
 *
 * Pi draws in-flight calls below the editor: the "• Exploring" header and its
 * action rows sit there until the turn stops exploring, then collapse.
 * pi-subagent-mini publishes running jobs on the shared subagent channel so a
 * live subagent keeps the group open.
 *
 * Finished calls get no second, delayed row. `tool_result` used to append a
 * `pi-ui-exploring` custom message with `deliverAs: "nextTurn"`; those rows
 * landed after the user's next prompt and before the agent answered, reading
 * as part of the new message. Inline tool rows drawn at call time (see
 * tools.ts) are now the only transcript record. `exploringHistoryRenderer`
 * stays registered so sessions that already persisted such a message still
 * render it flat rather than as a `[pi-ui-exploring]` panel.
 */

import type { MessageRenderer, ModuleApi, ModuleUIContext, Theme, ThemeColor } from "@nanopi/pi-coding-agent";
import type { Component, TUI } from "@nanopi/pi-tui";
import { Text, truncateToWidth } from "@nanopi/pi-tui";
import { SUBAGENT_CHANNEL } from "../../shared-channels.ts";
import type { ExploreCall } from "./tools.ts";

/** Session message pi-subagent-mini appends for a subagent report. */
const SUBAGENT_COMPLETE_TYPE = "subagent-complete";
/** Legacy history-row message; kept so persisted rows from older sessions still render flat. */
export const EXPLORING_MESSAGE_TYPE = "pi-ui-exploring";

const ANSI_PATTERN = /\x1b\[[0-?]*[ -/]*[@-~]/g;
// Braille spinner frames (U+2800–28FF) plus the static status marks used by
// pi-subagent-mini's `●` header or a job row's own glyph.
const ROW_GLYPH = /^([⠀-⣿●○◦✓✔✗✕■])(?:\s+|$)/u;
// "4 subagents running", "sa-5 · 28s · <scope>".
const RUNNING_HEADER = /^\d+\s+subagents?\s+running$/i;
const JOB_ROW = /^(sa-\d+)\s*·\s*(\d+)s\s*·\s*(.*)$/;

function stripAnsi(text: string): string {
  return text.replace(ANSI_PATTERN, "");
}

/** The "• Exploring" header: the one row history and the live block share. */
export function exploringHeader(theme: Theme, active: boolean): string {
  const dot = theme.fg((active ? "accent" : "dim") as ThemeColor, "•");
  return `${dot} ${theme.bold(theme.fg("toolTitle", active ? "Exploring" : "Explored"))}`;
}

/** Consecutive Read targets share a row (`a, b, c`), as Codex does. */
function groupExploredCalls(calls: readonly ExploreCall[]): ExploreCall[] {
  const grouped: ExploreCall[] = [];
  for (const call of calls) {
    const previous = grouped[grouped.length - 1];
    if (previous && previous.action === "Read" && call.action === "Read") {
      previous.detail = `${previous.detail}, ${call.detail}`;
    } else {
      grouped.push({ ...call });
    }
  }
  return grouped;
}

/** One action row: the first hangs off the header, the rest line up under it. */
function actionRow(call: ExploreCall, first: boolean, theme: Theme, width: number): string {
  const branch = theme.fg("dim", first ? "  └ " : "    ");
  const body = `${theme.fg("accent", call.action)}${call.detail ? ` ${theme.fg("toolOutput", call.detail)}` : ""}`;
  return truncateToWidth(`${branch}${body}`, Math.max(1, width), "…");
}

/** The live block: header plus the actions gathered so far. */
export function exploringRows(calls: readonly ExploreCall[], theme: Theme, width: number): string[] {
  if (calls.length === 0) return [];
  const rows = [truncateToWidth(exploringHeader(theme, true), Math.max(1, width), "…")];
  for (const [index, call] of groupExploredCalls(calls).entries()) {
    rows.push(actionRow(call, index === 0, theme, width));
  }
  return rows;
}

/**
 * Chat renderer for rows left by older sessions, which persisted
 * `pi-ui-exploring` messages before the replay was removed. Without it those
 * rows fall back to CustomMessageComponent's default panel — a
 * `[pi-ui-exploring]` label in a tinted box — which breaks the row shape every
 * other tool call uses. New sessions never produce this message type.
 */
export const exploringHistoryRenderer: MessageRenderer = (message, options) => {
  const content = typeof message.content === "string"
    ? message.content
    : message.content
        .filter((part): part is { type: "text"; text: string } => part.type === "text" && typeof part.text === "string")
        .map((part) => part.text)
        .join("\n");
  return new Text(content, options.outputPad, 0);
};

/** Job lines pi-subagent-mini writes: one row per running job. */
function subagentCalls(lines: readonly string[], theme: Theme): ExploreCall[] {
  const calls: ExploreCall[] = [];
  for (const raw of lines) {
    // pi-tui's Text pads every row to full width and adds a 1-cell margin.
    const plain = stripAnsi(raw).trimEnd().replace(/^ /, "").trim();
    if (!plain) continue;
    const body = plain.replace(ROW_GLYPH, "").trim();
    if (RUNNING_HEADER.test(body)) continue;
    const job = JOB_ROW.exec(body.startsWith("└") ? body.slice(1).trim() : body);
    calls.push(
      job
        ? { action: "Search", detail: `${job[3]!.trim()} ${theme.fg("dim", `· ${job[1]} ${job[2]}s`)}` }
        : { action: "Search", detail: body },
    );
  }
  return calls;
}

// ---------------------------------------------------------------------------
// Live block under the editor
// ---------------------------------------------------------------------------

type WidgetComponent = Component & { dispose?(): void };

/** Per-TUI live block: the actions gathered for the current turn. */
interface LiveBlock {
  calls: ExploreCall[];
  collapsed: boolean;
}

const liveBlocks = new WeakMap<object, LiveBlock>();
/** Every TUI that has rendered the block, so a settle can reach all of them. */
const knownTuis = new Set<object>();
/** Lines each TUI last painted for the block; the truncation length on settle. */
const renderedBlocks = new WeakMap<object, { lines: number }>();

function liveBlockFor(tui: object): LiveBlock {
  let block = liveBlocks.get(tui);
  if (!block) {
    block = { calls: [], collapsed: false };
    liveBlocks.set(tui, block);
    knownTuis.add(tui);
  }
  return block;
}

function liveComponent(tui: TUI, theme: Theme): WidgetComponent {
  return {
    invalidate(): void {},
    render(width: number): string[] {
      const block = liveBlocks.get(tui);
      if (!block || block.collapsed) return [];
      // The line count is the rewind length a settle needs; the rows are
      // pre-coloured, so fold them against the width the container hands over.
      const rows = exploringRows(block.calls, theme, width);
      renderedBlocks.set(tui, { lines: rows.length });
      return rows;
    },
  };
}

/**
 * Take the live block off the screen. The live region is the block plus the
 * widget container's leading spacer, so the rewind length is the one measured
 * while painting, not a guess added onto a counter this module cannot see.
 */
export function collapseExploringBlock(): void {
  for (const tui of knownTuis) {
    liveBlockFor(tui).collapsed = true;
    const rendered = renderedBlocks.get(tui);
    if (!rendered || rendered.lines <= 0) continue;
    try {
      (tui as { terminal?: { write?: (data: string) => void } }).terminal?.write?.(`\x1b[${rendered.lines}A`);
      (tui as { requestRender?: () => void }).requestRender?.();
      rendered.lines = 0;
    } catch {
      // The next full repaint drops the block anyway.
    }
  }
}

const skinnedContexts = new WeakSet<object>();

/**
 * Own the subagent channel: pi-subagent-mini's running jobs become rows of the
 * live block, and their disappearance settles it.
 */
export function skinSubagentWidget(ui: ModuleUIContext): void {
  if (skinnedContexts.has(ui)) return;
  skinnedContexts.add(ui);
  ui.channel(SUBAGENT_CHANNEL).transform((content) => {
    if (content.rows.length === 0) {
      collapseExploringBlock();
      return undefined;
    }
    return {
      component: (tui: TUI, theme: Theme) => {
        const block = liveBlockFor(tui);
        block.calls = subagentCalls(content.rows, theme);
        block.collapsed = false;
        return liveComponent(tui, theme);
      },
    };
  });
}

/**
 * Settle the live block when the turn stops exploring: a finished turn drops
 * the rows under the editor, and a subagent report settles the block on its
 * own turn. No `tool_result` replay is registered — see the module header for
 * why the delayed history rows were removed.
 */
export function installExploringBlock(pi: ModuleApi): void {
  pi.on("agent_settled", () => {
    collapseExploringBlock();
  });

  // A subagent report is a steering custom message; agent_end is the hook that
  // sees it, and the report's own turn settles the block.
  pi.on("agent_end", (event) => {
    if (event.messages.some(isSubagentReport)) collapseExploringBlock();
  });
}

/** A steering notification carrying a subagent report. */
function isSubagentReport(message: unknown): boolean {
  if (!message || typeof message !== "object") return false;
  return (message as { customType?: unknown }).customType === SUBAGENT_COMPLETE_TYPE;
}
