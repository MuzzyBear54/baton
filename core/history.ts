// Unified session History log (SQLite `history` table + atomic `HISTORY.md` on disk).
// Summarizes sessions incrementally once they go quiet (or on demand via "Update History" / before Suggestions), always using the same
// chosen Claude model (Haiku or Sonnet) on the soonest-expiring Claude subscription. The account of an institution takes part only if the owner
// has allowed that (policy.ts, `unasked`). Never records private sessions or pictures.
import { existsSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { byExpiry, outlook, tierModel, type Outlook } from "./advice.ts";
import { ASKS_FIELD, ASKS_RULES, readAsks, same } from "./asks.ts";
import { LARGE, life, thousands } from "./cache.ts";
import { account, accounts, prefs } from "./config.ts";
import { db, kv } from "./db.ts";
import { changed, framed } from "./digest.ts";
import * as hub from "./hub.ts";
import { ideaOf } from "./ideas.ts";
import * as names from "./names.ts";
import { KEEPING, NAMING, readName } from "./naming.ts";
import { NoAnswer, once } from "./oneshot.ts";
import { folderVerdict, isMetered, missing, unasked } from "./policy.ts";
import { quotaOf, quotas, reserved } from "./quota.ts";
import * as relay from "./relay.ts";
import { holding as sleepHolding } from "./sleep.ts";
import { isSpent } from "./spare.ts";
import type { Account, HistoryAsk, HistoryEntry, HistoryState, HistoryStatus, Item, ModelInfo, Session } from "./types.ts";
import { DATA, HOME, QUIET, clip, ensureDir, log, now, oneLine, rid, tilde } from "./util.ts";
import { bare } from "./wording.ts";

export const HISTORY_FILE = join(DATA, "HISTORY.md");
const OWN = /^(The usage limit has reset\. Continue where you stopped\.|\/compact\b)/;
const VALID_STATUS = new Set<HistoryStatus>([
  "done",
  "open-next-steps",
  "waiting-on-user",
  "paused-or-interrupted",
  "superseded",
  "idea-started",
  "idea-unstarted",
  "one-off",
]);
const MAX_DIGEST = 28_000;
const TICK_MS = Math.max(500, Number(process.env.BATON_HISTORY_TICK) || 120_000);
const fault = (why: string) => Object.assign(new Error(why), { expected: true });

export const HISTORY_SYSTEM = `You write one concise, factually grounded History entry for a Baton AI agent session.
A downstream system reads ONLY these History entries to browse past work and suggest what the user should resume or start next.

Return ONLY a single JSON object (no markdown fences, no commentary) with this schema:
{
  "title": "Concise descriptive title (max 90 chars)",
  "status": "done | open-next-steps | waiting-on-user | paused-or-interrupted | superseded | idea-started | idea-unstarted | one-off",
  "done": "1-3 crisp sentences naming concrete findings, decisions, commits/versions, or key files/artifacts.",
  "open": "Exact stopping point: unresolved items, deferred follow-ups, pending user decisions, running timers/jobs, blockers, or 'Cleanly completed; no open threads.'",
  ${ASKS_FIELD},
  "commits": ["optional short git hashes mentioned, e.g. 6f325a7"],
  "resolves": ["optional UIDs from RELATED OPEN ENTRIES whose open thread this session clearly completed"],
  "name": "only if a CURRENT NAME is given: \"\" to keep it, otherwise a new one"
}

Status rules:
- "done": cleanly completed; no meaningful follow-up left open.
- "open-next-steps": main goal done or partial, with concrete unfinished work, deferred items, or productive next steps.
- "waiting-on-user": ended asking the user a question, awaiting approval/choice, or handing the user a manual action.
- "paused-or-interrupted": cut off by limit, error, compaction, or user interrupt mid-work without finishing.
- "superseded": handed off, merged, checkpoint-continued, or replaced by a newer session (ONLY if no newer substantive work happened after the handoff).
- "idea-started": an Ideas chat whose idea was turned into a project or marked started/done.
- "idea-unstarted": an Ideas chat still open and not yet turned into a project.
- "one-off": brief lookup, single-turn Q&A, or throwaway test.

Strict rules:
- Write ONLY facts present in the digest. Never invent commits, paths, or open threads.
- If an EXISTING HISTORY ENTRY is provided with NEW ACTIVITY, preserve earlier completed milestones while updating the entry and stopping point with the new activity.
- In "resolves", include ONLY exact UIDs listed under RELATED OPEN ENTRIES that this session genuinely completed.

${ASKS_RULES}

"name" is what the session is called in the person's list. It is not the title of the entry.
${KEEPING}
${NAMING}`;

// ---------------------------------------------------------------- personal Claude model picker (shared with suggest.ts)
const resting = new Map<string, number>();

export function noteLimit(accountId: string, until?: number | null) {
  resting.set(accountId, Math.min(until || now() + 15 * 60_000, now() + 6 * 3600_000));
}

const outlookOf = (a: Account, model: string, q = quotaOf(a.id)): Outlook =>
  a.signedOut || !q
    ? { state: a.signedOut ? "out" : "unknown", week: null, five: null }
    : outlook(q, model, reserved(a.id, model).length ? prefs.reserve[a.id] : undefined);

const MODEL_NAMES: Record<"haiku" | "sonnet" | "opus", string> = {
  haiku: "Haiku",
  sonnet: "Sonnet",
  opus: "Opus",
};

function resolveClaudeModel(a: Account, id: "haiku" | "sonnet" | "opus"): ModelInfo {
  const models = hub.capsOf(a.id)?.models || [];
  const exact =
    models.find((m) => m.id === id) || models.find((m) => !m.metered && new RegExp(`(^|[^a-z])${id}([^a-z]|$)`, "i").test(m.id));
  if (exact) return exact;
  return { id, name: MODEL_NAMES[id], efforts: ["low", "medium", "high"] };
}

/**
 * Picks the soonest-expiring personal subscription that Baton may choose by itself (Claude only by default; Codex or a pinned account
 * when enabled under Settings › Tools; Claude Work only if allowed under Settings › Safety).
 */
export function pickPersonalClaude(
  modelId: "haiku" | "sonnet" | "opus",
  tried = new Set<string>(),
): { account: Account; model: ModelInfo } | { why: string } {
  const bg = prefs.background;
  const other = !!bg?.other;
  const known = quotas();
  const resolveModel = (a: Account): { model?: ModelInfo; why?: string } => {
    const models = hub.capsOf(a.id)?.models || [];
    if (other && bg?.account === a.id && bg.model) {
      if (a.provider === "claude" && bg.model === "default") return { why: "Choose a model by its name" };
      const exact = models.find((m) => m.id === bg.model);
      if (exact) return { model: exact };
      return models.length ? { why: `${a.label} does not offer ${bg.model}` } : { model: { id: bg.model, name: bg.model } };
    }
    if (a.provider === "claude") return { model: resolveClaudeModel(a, modelId) };
    const m = tierModel(models, modelId);
    return m ? { model: m } : { why: `${a.label} has not said which models it has` };
  };
  const checkCandidate = (x: { a: Account; m: ModelInfo } & Outlook): string | undefined => {
    if (missing(x.a, x.m.id)) return missing(x.a, x.m.id)!;
    if (x.m.metered || isMetered(x.a, x.m.id)) return `${x.m.name} bills per token`;
    if (x.state === "out") return `${x.a.label} is signed out`;
    if (x.state === "spent") return `${x.a.label} is at its limit`;
    if (x.state === "kept") return `${x.a.label} is down to its reserve`;
    if ((resting.get(x.a.id) || 0) > now()) return `${x.a.label} is cooling down after a limit`;
  };
  if (other && bg?.account) {
    const a = account(bg.account);
    if (!a) return { why: "The agent chosen for background tasks no longer exists" };
    if (tried.has(a.id)) return { why: `${a.label} could not answer` };
    if (!["claude", "codex"].includes(a.provider)) return { why: `${a.label} cannot be used for background tasks` };
    if (!a.enabled || !a.installed) return { why: `${a.label} is not available` };
    if (a.group !== "personal" || !unasked(a)) return { why: `${a.label} is not chosen by itself (Settings › Safety)` };
    const res = resolveModel(a);
    if (!res.model) return { why: res.why || `${a.label} has not said which models it has` };
    const o = outlookOf(
      a,
      res.model.id,
      known.find((q) => q.account === a.id),
    );
    const why = checkCandidate({ a, m: res.model, ...o });
    return why ? { why } : { account: a, model: res.model };
  }
  const pool = accounts.filter(
    (a) =>
      (a.provider === "claude" || (other && a.provider === "codex")) &&
      a.group === "personal" &&
      unasked(a) &&
      a.enabled &&
      a.installed &&
      !tried.has(a.id),
  );
  if (!pool.length) {
    return {
      why: other
        ? tried.size
          ? "No other personal background agent is available"
          : "No personal background agent is enabled"
        : tried.size
          ? "No other personal Claude subscription (Claude 1 / Claude 2) is available"
          : "No personal Claude subscription (Claude 1 / Claude 2) is enabled",
    };
  }
  let lastWhy = other ? "No eligible agent can run right now" : "No personal Claude subscription can run right now";
  const candidates = pool.flatMap((a) => {
    const res = resolveModel(a);
    if (!res.model) {
      lastWhy = res.why || `${a.label} has not said which models it has`;
      return [];
    }
    const o = outlookOf(
      a,
      res.model.id,
      known.find((q) => q.account === a.id),
    );
    return [{ a, m: res.model, account: a.id, verdict: "ok" as const, ...o }];
  });
  const ok = candidates.filter((x) => {
    const why = checkCandidate(x);
    if (why) lastWhy = why;
    return !why;
  });
  ok.sort((x, y) => Number(y.a.provider === "claude") - Number(x.a.provider === "claude") || byExpiry(x, y));
  return ok[0] ? { account: ok[0].a, model: ok[0].m } : { why: lastWhy };
}

// ---------------------------------------------------------------- eligibility & canonical project
/** Finds the nearest parent folder containing `.git` (stopping at HOME or filesystem root). Pure existsSync, no subprocess. */
export function gitRoot(p: string): string {
  if (!p || !p.startsWith("/")) return "";
  let cur = p;
  for (let i = 0; i < 12; i++) {
    if (existsSync(join(cur, ".git"))) return cur;
    const parent = dirname(cur);
    if (parent === cur || cur === HOME) break;
    cur = parent;
  }
  return "";
}

/**
 * Infers the canonical project folder from files actually edited in the session (when a clear majority sits in one git repo),
 * avoiding the stale-CWD bug where sessions launched from another folder edited a different repo.
 */
export function canonicalProject(s: Pick<Session, "cwd" | "project" | "place" | "idea">, items: Item[]): string {
  if (s.place || s.idea) return s.project || s.cwd || "";
  const counts = new Map<string, number>();
  let total = 0;
  for (const [fp] of changed(items)) {
    if (fp.startsWith("/tmp/") || fp.startsWith("/private/tmp/") || fp.startsWith(DATA)) continue;
    const root = gitRoot(dirname(fp));
    if (!root) continue;
    counts.set(root, (counts.get(root) || 0) + 1);
    total++;
  }
  if (total > 0) {
    const [topRoot, topCount] = [...counts.entries()].sort((a, b) => b[1] - a[1])[0];
    if (topCount >= 2 || topCount * 2 >= total) return topRoot;
  }
  return gitRoot(s.cwd) || s.project || s.cwd || "";
}

/** True if this session should be ignored as noise, private, or helper-folded. */
export function isSkippedSession(s: Session): boolean {
  if (s.private || hub.isPrivate(s.uid)) return true;
  if (s.lead) return true; // team helpers are folded into their lead entry
  if (s.origin === "automated") return true;
  const cwd = s.cwd || "";
  if (cwd.startsWith("/tmp/") || cwd.startsWith("/private/tmp/") || cwd === QUIET) return true;
  return false;
}

// ---------------------------------------------------------------- store (SQLite `history` table)
const emptyChecked = new Map<string, number>(); // uid -> session.updated when verified to have 0 messages

function parseRow(r: any): HistoryEntry {
  const d = JSON.parse(r.data);
  return {
    ...d,
    uid: r.uid,
    updated: r.updated,
    summarizedAt: r.summarizedAt,
    itemsCount: r.itemsCount || 0,
    status: r.status as HistoryStatus,
    project: r.project,
    title: r.title,
  };
}

export function getEntry(uid: string): HistoryEntry | null {
  const r = db.query("SELECT * FROM history WHERE uid=?").get(uid) as any;
  return r ? parseRow(r) : null;
}

export function allEntries(): HistoryEntry[] {
  return (db.query("SELECT * FROM history ORDER BY updated DESC").all() as any[]).map(parseRow);
}

/** Counts the changes, for those who keep something made of the entries. */ export let changes = 0;
export function saveEntry(e: HistoryEntry) {
  changes++;
  const { uid, updated, summarizedAt, itemsCount, status, project, title, ...rest } = e;
  db.query(
    "INSERT INTO history(uid,updated,summarizedAt,itemsCount,status,project,title,data) VALUES(?,?,?,?,?,?,?,?) " +
      "ON CONFLICT(uid) DO UPDATE SET updated=excluded.updated,summarizedAt=excluded.summarizedAt,itemsCount=excluded.itemsCount," +
      "status=excluded.status,project=excluded.project,title=excluded.title,data=excluded.data",
  ).run(uid, updated, summarizedAt, itemsCount, status, project, title, JSON.stringify(rest));
}

export function deleteEntry(uid: string) {
  changes++;
  db.query("DELETE FROM history WHERE uid=?").run(uid);
}

// ---------------------------------------------------------------- unified HISTORY.md rendering
const fmtDate = (ms: number) => {
  if (!ms) return "";
  const d = new Date(ms);
  const p = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
};

const SETTLED = new Set<HistoryStatus>(["done", "superseded", "one-off"]);
/** "max": about how many characters it may have. The oldest entries get one line each then, so that none is missing. */
export function renderHistoryMd(entries = allEntries(), scopeDays?: number, max = Infinity): string {
  const cutoff = scopeDays ? now() - scopeDays * 86400_000 : 0;
  const shown = cutoff ? entries.filter((e) => e.updated >= cutoff) : entries;
  const resolvedBy = new Map<string, string[]>();
  for (const e of entries) {
    for (const r of e.resolves || []) {
      const l = resolvedBy.get(r) || [];
      if (!l.includes(e.uid)) l.push(e.uid);
      resolvedBy.set(r, l);
    }
  }

  const lines: string[] = [
    "# Baton Session History",
    "",
    `- **Updated**: ${fmtDate(now())}`,
    `- **Entries**: ${shown.length}${cutoff ? ` (of ${entries.length} total, last ${scopeDays}d)` : ""}`,
    "",
    "---",
    "",
  ];

  const included = new Set(shown.map((e) => e.uid));

  const full = (e: HistoryEntry): string => {
    const lines: string[] = [];
    lines.push(`### ${fmtDate(e.created)} – ${fmtDate(e.updated)} | ${e.title}`);
    const ctx = e.ctxUsed ? ` · ~${Math.round(e.ctxUsed / 1000)}k ctx` : "";
    const resTag = resolvedBy.has(e.uid) ? ` *(resolved by ${resolvedBy.get(e.uid)!.join(", ")})*` : "";
    lines.push(
      `- **ID**: \`${e.uid}\` | **Project**: \`${tilde(e.project || e.cwd)}\` | **Account/Model**: \`${e.account} / ${e.model || "default"}\` | **Status**: \`${e.status}\`${resTag} | **Size**: \`${e.turns}t${ctx}\``,
    );
    const metaParts: string[] = [];
    if (e.flags?.length) metaParts.push(...e.flags);
    if (e.links?.length) metaParts.push(...e.links);
    if (e.helpers?.length) metaParts.push(`helpers: ${e.helpers.join("; ")}`);
    if (e.commits?.length) metaParts.push(`commits: ${e.commits.join(", ")}`);
    if (e.resolves?.length) metaParts.push(`resolves: ${e.resolves.join(", ")}`);
    if (metaParts.length) lines.push(`- **Flags/Links**: ${metaParts.join(" · ")}`);
    lines.push(`- **What was done**: ${e.done}`);
    lines.push(`- **Where it left off / Open threads**: ${e.open}`);
    lines.push("");
    return lines.join("\n");
  };
  const short = (e: HistoryEntry) => {
    const by = resolvedBy.get(e.uid);
    return `- \`${e.uid}\` | ${fmtDate(e.updated).slice(0, 10)} | \`${tilde(e.project || e.cwd)}\` | ${e.status}${by ? ` (resolved by ${by.join(", ")})` : ""} | ${oneLine(e.title, 80)}${by || SETTLED.has(e.status) ? "" : ` | open: ${oneLine(e.open, 200)}`}`;
  };
  // 1-line stubs for any referenced sessions that were filtered out (e.g., 0-turn branches) so no dangling links exist. Each one belongs to the
  // newest entry that names it, and goes with it.
  const named = new Set<string>();
  const stubsOf = (e: HistoryEntry) =>
    (e.links || []).flatMap((lk) => {
      const uid = /→\s*([a-z0-9-]+:[a-zA-Z0-9_-]+)/.exec(lk)?.[1];
      if (!uid || included.has(uid) || named.has(uid)) return [];
      named.add(uid);
      const s = hub.view(uid);
      if (!s || s.private) return [];
      return `- \`${uid}\` (${s.title}, ${fmtDate(s.updated)}): ${s.turns === 0 ? "0-turn empty stub/branch" : s.lead ? `team helper for ${s.lead}` : "outside scope"}`;
    });
  const size = (l: string[]) => l.reduce((n, x) => n + x.length + 1, 0);
  const blocks = shown.map((e) => ({ text: full(e), stubs: stubsOf(e) }));
  let left = max - size(lines) - blocks.reduce((n, b) => n + size([b.text, ...b.stubs]), 0),
    cut = shown.length;
  const brief: string[] = [];
  while (left < 0 && cut > 0) {
    const line = short(shown[--cut]);
    left += size([blocks[cut].text, ...blocks[cut].stubs]) - line.length - 1;
    brief.unshift(line);
  }
  // Only what is far too much even so loses its oldest lines.
  while (left < 0 && brief.length) left += brief.pop()!.length + 1;
  const stubs = blocks.slice(0, cut).flatMap((b) => b.stubs);
  lines.push(...blocks.slice(0, cut).map((b) => b.text));
  if (brief.length) lines.push("## Older sessions, in short", ...brief, "");

  if (stubs.length) {
    lines.push("---", "", "## Referenced Stubs / Outside Scope", ...stubs, "");
  }

  return lines.join("\n");
}

/** Atomically replaces `~/Library/Application Support/Baton/HISTORY.md` (temp file + renameSync). */
export function writeHistoryFile(entries = allEntries()) {
  ensureDir(DATA);
  const tmp = join(DATA, `.HISTORY.${rid(6)}.tmp`);
  writeFileSync(tmp, renderHistoryMd(entries), { mode: 0o600 });
  renameSync(tmp, HISTORY_FILE);
}

/** What the owner has ticked off or put away of a session. todo.ts knows. */
let settledOf: (uid: string) => { text: string; at: number; done: boolean }[] = () => [];
export const setSettled = (f: typeof settledOf) => {
  settledOf = f;
};

// ---------------------------------------------------------------- digest formatting (pure, never includes pictures)
function linkLines(s: Session): string[] {
  const out: string[] = [];
  const allLinks = relay.links();
  for (const l of allLinks) {
    if (l.from === s.uid) {
      const other = hub.view(l.to);
      if (other?.private) continue;
      // Only treat outgoing handoff as superseded if user didn't return later.
      const returnedAfter = l.kind === "handoff" && s.updated > l.at + 60_000;
      out.push(`out:${l.kind} → ${l.to} (${other?.title?.slice(0, 50) || l.to})${returnedAfter ? " [returned after handoff]" : ""}`);
    } else if (l.to === s.uid) {
      const other = hub.view(l.from);
      if (other?.private) continue;
      out.push(`in:${l.kind} → ${l.from} (${other?.title?.slice(0, 50) || l.from})`);
    }
  }
  return out;
}

function helperLines(s: Session): string[] {
  return hub
    .all()
    .filter((x) => !x.private && x.lead === s.uid)
    .map((h) => `${h.nick || "helper"}(${h.account}/${h.model || "default"}): ${h.title}`);
}

function flagLines(s: Session): string[] {
  const f: string[] = [];
  if (s.idea) {
    const idObj = ideaOf(s.idea);
    const hasProject = hub.all().some((x) => !x.private && (x.from === s.idea || x.ideas?.includes(s.idea!)));
    f.push(`IDEA-CHAT (id=${s.idea}, stage=${idObj?.stage || "unknown"}, hasProject=${hasProject})`);
  }
  if (s.from) f.push(`FROM-IDEA:${(s.ideas || [s.from]).join(",")}`);
  if (s.pinned) f.push("PINNED");
  if (s.archived) f.push("ARCHIVED");
  if (s.readOnly) f.push("READ-ONLY");
  if (s.next) f.push(`SUPERSEDED-BY:${s.next}`);
  if (s.place) f.push(`REMOTE:${s.place}`);
  return f;
}

export function buildSessionDigest(
  s: Session,
  items: Item[],
  project: string,
  prev: HistoryEntry | null,
  relatedOpen: HistoryEntry[],
): { text: string; links: string[]; helpers: string[]; flags: string[]; hasContent: boolean } {
  const links = linkLines(s);
  const helpers = helperLines(s);
  const flags = flagLines(s);

  const isIncremental = !!prev && items.length > prev.itemsCount && prev.itemsCount > 0;
  const slice = isIncremental ? items.slice(prev!.itemsCount) : items;

  const users = slice.filter((x): x is Extract<Item, { k: "user" }> => x.k === "user" && !!x.text.trim() && !OWN.test(x.text.trim()));
  const texts = slice.filter((x): x is Extract<Item, { k: "text" }> => x.k === "text" && !!x.text.trim());
  const allUsers = items.filter((x): x is Extract<Item, { k: "user" }> => x.k === "user" && !!x.text.trim() && !OWN.test(x.text.trim()));
  const allTexts = items.filter((x): x is Extract<Item, { k: "text" }> => x.k === "text" && !!x.text.trim());
  if (!allUsers.length && !allTexts.length) return { text: "", links, helpers, flags, hasContent: false };

  const files = [...changed(slice)].slice(0, 20).map(([p, [a, d]]) => `${tilde(p)} (+${a}/-${d})`);
  const notes = slice.filter(
    (x): x is Extract<Item, { k: "note" }> => x.k === "note" && (x.level !== "info" || x.text === "Earlier conversation summarized"),
  );
  const lastItems = items.slice(-4).map((x) => (x.k === "tool" ? `tool:${x.name}(${x.status})` : x.k));
  const hasCheckpoint = allUsers.some((u) => u.text.includes("<conversation-checkpoint>"));

  const head: string[] = [
    `HISTORY ENTRY REQUEST`,
    `SESSION UID: ${s.uid}`,
    `TITLE: ${s.title}`,
    ...[names.current(s)].filter((x) => !!x).map(String),
    `ACCOUNT / MODEL: ${s.account} / ${s.model || "default"} (origin: ${s.origin || "external"})`,
    `CANONICAL PROJECT: ${tilde(project)} (session cwd: ${tilde(s.cwd)})`,
    `DATES: ${fmtDate(s.created)} → ${fmtDate(s.updated)}`,
    `LIVE STATE: ${s.status}${s.statusText ? ` (${s.statusText})` : ""} | TURNS: ${allUsers.length} | CTX: ${s.ctxUsed || 0}`,
  ];
  if (flags.length) head.push(`FLAGS: ${flags.join(", ")}`);
  if (links.length) head.push(`LINKS: ${links.join("; ")}`);
  if (helpers.length) head.push(`HELPERS SPAWNED: ${helpers.join("; ")}`);
  if (hasCheckpoint) head.push(`NOTE: Contains <conversation-checkpoint> continuation marker.`);
  if (s.timers?.length) head.push(`LIVE TIMERS: ${s.timers.map((t) => `${fmtDate(t.at)}: ${oneLine(t.text, 80)}`).join("; ")}`);
  if (lastItems.length) head.push(`ENDED WITH: ${lastItems.join(", ")}`);
  if (files.length) head.push(`FILES CHANGED: ${files.join(", ")}`);

  if (relatedOpen.length) {
    head.push("\n--- RELATED OPEN ENTRIES IN SAME PROJECT (for `resolves` only if clearly completed) ---");
    for (const r of relatedOpen.slice(0, 8)) {
      head.push(`- ${r.uid} (${r.title}, ${r.status}): ${oneLine(r.open, 140)}`);
    }
  }

  const settled = settledOf(s.uid).slice(-8);
  if (isIncremental && prev) {
    head.push("\n--- EXISTING HISTORY ENTRY (preserve earlier milestones, update with new activity below) ---");
    head.push(`Title: ${prev.title}`);
    head.push(`Status: ${prev.status}`);
    head.push(`What was done: ${prev.done}`);
    head.push(`Where it left off: ${prev.open}`);
    if (prev.commits?.length) head.push(`Commits: ${prev.commits.join(", ")}`);
    const waits = (prev.asks || []).filter((a) => !settled.some((x) => same(x.text, a.do)));
    if (waits.length)
      head.push("WAITING ON THE USER SO FAR:", ...waits.map((a) => `- ${a.do}${a.due ? ` (due ${a.due.replace("T", " ")})` : ""}`));
  }
  if (settled.length)
    head.push("\n--- SETTLED BY THE USER ---", ...settled.map((x) => `- ${x.text} (${x.done ? "done" : "not wanted"}, ${fmtDate(x.at)})`));

  const body: string[] = [isIncremental ? "\n--- NEW USER PROMPTS ---" : "\n--- USER PROMPTS ---"];
  const pickUsers = users.length <= 6 ? users : [...users.slice(0, 2), ...users.slice(-4)];
  for (let i = 0; i < pickUsers.length; i++) {
    const u = pickUsers[i];
    const clean = bare(framed(u.text)).trim();
    body.push(`[U ${fmtDate(u.ts)}] ${clip(clean, i === 0 || i === pickUsers.length - 1 ? 1000 : 450)}`);
  }
  if (notes.length) {
    body.push("\n--- NOTABLE EVENTS / COMPACTIONS ---");
    for (const n of notes.slice(-3)) body.push(`[${n.level}] ${oneLine(n.text, 120)}${n.body ? `: ${clip(n.body, 700)}` : ""}`);
  }
  body.push(isIncremental ? "\n--- NEW ASSISTANT MESSAGES ---" : "\n--- FINAL ASSISTANT MESSAGES ---");
  const tailTexts = texts.slice(-2);
  for (let i = 0; i < tailTexts.length; i++) {
    const t = tailTexts[i];
    body.push(`[A ${fmtDate(t.ts)}] ${clip(t.text, i === tailTexts.length - 1 ? 2600 : 900)}`);
  }

  const prefix = head.join("\n") + "\n";
  let rest = body.join("\n");
  const room = Math.max(4000, MAX_DIGEST - prefix.length);
  if (rest.length > room) rest = `${rest.slice(0, Math.floor(room * 0.35))}\n[... omitted ...]\n${rest.slice(-Math.floor(room * 0.6))}`;
  return { text: prefix + rest, links, helpers, flags, hasContent: true };
}

function extractJson(raw: string): any {
  const s = raw.trim();
  const fenced = /```(?:json)?\s*([\s\S]*?)```/i.exec(s);
  const candidate = fenced ? fenced[1].trim() : s;
  const a = candidate.indexOf("{"),
    z = candidate.lastIndexOf("}");
  if (a < 0 || z <= a) throw new Error("Expected a JSON object");
  return JSON.parse(candidate.slice(a, z + 1));
}

export function parseEntryResponse(
  raw: string,
  allowedResolves: Set<string>,
  /** What the model was given: a deadline has to stand in it. */ source = "",
): {
  title: string;
  status: HistoryStatus;
  done: string;
  open: string;
  commits: string[];
  resolves: string[];
  asks: HistoryAsk[];
  name: string;
} {
  const o = extractJson(raw);
  if (!o || typeof o !== "object" || Array.isArray(o)) throw new Error("Response must be a JSON object");
  const title = oneLine(String(o.title || ""), 110);
  const status = String(o.status || "").trim() as HistoryStatus;
  const done = String(o.done || "").trim();
  const open = String(o.open || "").trim();
  if (!title) throw new Error("Missing 'title'");
  if (!VALID_STATUS.has(status)) throw new Error(`Invalid 'status': ${status}`);
  if (!done) throw new Error("Missing 'done'");
  if (!open) throw new Error("Missing 'open'");
  const commits = Array.isArray(o.commits)
    ? o.commits
        .map((x: unknown) => oneLine(String(x), 24))
        .filter(Boolean)
        .slice(0, 8)
    : [];
  const resolves: string[] = Array.isArray(o.resolves)
    ? [...new Set<string>((o.resolves as unknown[]).map((x) => String(x).trim()).filter((x) => allowedResolves.has(x)))]
    : [];
  const asks = status === "superseded" ? [] : readAsks(o.asks, source, now());
  return { title, status, done: clip(done, 900), open: clip(open, 700), commits, resolves, asks, name: readName(o.name) };
}

// ---------------------------------------------------------------- summarizing one session
export async function summarizeSession(uid: string, force = false): Promise<HistoryEntry | null> {
  const s = hub.view(uid);
  if (!s || isSkippedSession(s)) return null;
  const prev = getEntry(uid);
  if (!force && prev && prev.updated >= s.updated) return prev;
  if (!force && emptyChecked.get(uid) === s.updated) return null;

  const tr = await hub.transcript(uid, true);
  const items = tr.items;
  // If only non-conversational items arrived since the last summary (e.g., a compact boundary from warm compaction),
  // advance the watermark without spending a model call.
  if (!force && prev && prev.itemsCount > 0 && items.length >= prev.itemsCount) {
    const added = items.slice(prev.itemsCount);
    const hasNewTurn = added.some(
      (x) => (x.k === "user" && !!x.text.trim() && !OWN.test(x.text.trim())) || (x.k === "text" && !!x.text.trim()),
    );
    if (!hasNewTurn) {
      const updatedEntry: HistoryEntry = { ...prev, updated: s.updated, itemsCount: items.length, ctxUsed: s.ctxUsed || 0 };
      saveEntry(updatedEntry);
      writeHistoryFile();
      return updatedEntry;
    }
  }
  const project = canonicalProject(s, items);
  const relatedOpen = allEntries().filter(
    (e) =>
      e.uid !== uid &&
      e.project === project &&
      (e.status === "open-next-steps" || e.status === "waiting-on-user" || e.status === "paused-or-interrupted"),
  );
  const digest = buildSessionDigest(s, items, project, prev, relatedOpen);
  if (!digest.hasContent) {
    emptyChecked.set(uid, s.updated);
    return null;
  }

  const allowedResolves = new Set(relatedOpen.map((e) => e.uid));
  const modelPref = prefs.history?.sweepModel || "sonnet";
  const tried = new Set<string>();
  let lastErr = "No personal Claude subscription available for History";

  for (;;) {
    const picked = pickPersonalClaude(modelPref, tried);
    if ("why" in picked) throw fault(tried.size ? lastErr : picked.why);
    const { account: a, model: m } = picked;
    tried.add(a.id);
    try {
      const parsed = await once(
        {
          account: a,
          model: m.id,
          effort:
            modelPref === "haiku" ? (m.efforts?.includes("low") ? "low" : undefined) : m.efforts?.includes("medium") ? "medium" : undefined,
          system: HISTORY_SYSTEM,
          text: digest.text,
        },
        (ans) => parseEntryResponse(ans, allowedResolves, digest.text),
      );

      const mergedCommits = [...new Set([...(prev?.commits || []), ...parsed.commits])].slice(0, 12);
      const mergedResolves = [...new Set([...(prev?.resolves || []), ...parsed.resolves])];
      const entry: HistoryEntry = {
        uid: s.uid,
        title: parsed.title || s.title,
        account: s.account,
        model: s.model || "",
        project,
        cwd: s.cwd,
        created: s.created,
        updated: s.updated,
        summarizedAt: now(),
        itemsCount: items.length,
        turns: items.filter((x) => x.k === "user" && !!x.text.trim() && !OWN.test(x.text.trim())).length,
        ctxUsed: s.ctxUsed || 0,
        status: parsed.status,
        pinned: s.pinned,
        archived: s.archived,
        idea: s.idea,
        flags: digest.flags,
        links: digest.links,
        helpers: digest.helpers,
        commits: mergedCommits,
        resolves: mergedResolves,
        done: parsed.done,
        open: parsed.open,
        asks: parsed.asks,
        by: `${m.name} · ${a.label}`,
      };
      saveEntry(entry);
      writeHistoryFile();
      names.take(s.uid, parsed.name); // the entry knows its session by the id, so another name changes nothing in it
      await maybeCompactWarm(s.uid);
      return entry;
    } catch (e) {
      if (e instanceof NoAnswer) {
        lastErr = `${a.label}: ${e.message}`;
        if (e.why === "closing" || e.why === "network") throw e;
        if (e.why === "limit") noteLimit(a.id, e.until);
        log("history fallback", a.id, e.why, e.message);
        continue;
      }
      lastErr = `${a.label}: ${(e as Error).message || "History update failed"}`;
      log("history", a.id, e as Error);
      continue;
    }
  }
}

/**
 * When a History write finishes while a ≥ 200k session is still idle and its prompt cache is still warm,
 * compact it right away while compaction is cheap (never cold, never during sleep prep, never over a live timer or limit).
 */
export async function maybeCompactWarm(uid: string): Promise<boolean> {
  if (!prefs.shrink || sleepHolding()) return false;
  const s = hub.view(uid),
    t = now();
  if (!s || s.private || s.readOnly || s.status !== "idle") return false;
  if (s.ctxUsed < LARGE || !s.warm || s.warm <= t) return false;
  if (s.statusText === "Usage limit reached" || isSpent(s.account, s.model)) return false;
  if (s.timers?.some((x) => x.at < s.warm!)) return false;
  if (!hub.hasDriver(uid)) return false;
  try {
    return await hub.shrink(
      uid,
      `History updated while warm, so this conversation is summarized while that is cheap: ${thousands(s.ctxUsed)} tokens.`,
    );
  } catch (e) {
    log("history compact", uid, e as Error);
    return false;
  }
}

// ---------------------------------------------------------------- batch sweep, quiet auto-update, catch-up
let running = false;
let stopWanted = false;
let runMode: "auto" | "manual" | "catchup" | undefined;
let progressDone = 0;
let progressTotal = 0;
let currentTitle: string | undefined;
let lastErr: string | undefined;
let activeJob: Promise<HistoryState> | null = null;
let ticker: Timer | null = null;

function staleCandidates(opts: { onlySince?: number; requireQuietMs?: number; allowActive?: boolean; limit?: number } = {}): Session[] {
  const existing = new Map(allEntries().map((e) => [e.uid, e]));
  const t = now();
  const out: Session[] = [];
  for (const s of hub.all()) {
    if (isSkippedSession(s)) continue;
    if (emptyChecked.get(s.uid) === s.updated) continue;
    if (opts.onlySince && s.updated < opts.onlySince) continue;
    const isActive = s.status === "working" || s.status === "waiting" || s.status === "starting";
    if (isActive && !opts.allowActive) continue;
    if (opts.requireQuietMs) {
      // For idle warm ≥ 200k sessions with a 1-hour cache, trigger slightly before cache expiry (~15% left, ~51 min idle)
      // so the History write finishes and compacts the session while its cache is still warm.
      const warmSoon =
        prefs.shrink &&
        s.ctxUsed >= LARGE &&
        !!s.warm &&
        s.warm > t &&
        (hub.ttlOf(s.uid) ?? 0) >= 3600_000 &&
        s.warm - t <= life() * 0.15 &&
        t - s.updated >= Math.min(opts.requireQuietMs, life() * 0.5);
      if (t - s.updated < opts.requireQuietMs && !warmSoon) continue;
    }
    const prev = existing.get(s.uid);
    if (prev && prev.updated >= s.updated) continue;
    // Skip obvious 0-turn non-ACP sessions unless they might have items on disk (ACP has turns=0 until opened)
    const a = account(s.account);
    if (s.turns === 0 && a?.history !== "acp" && !s.idea) continue;
    out.push(s);
  }
  out.sort((a, b) => b.updated - a.updated);
  return opts.limit ? out.slice(0, opts.limit) : out;
}

export function state(): HistoryState {
  const entries = allEntries();
  const lastAt = entries.reduce((m, e) => Math.max(m, e.summarizedAt), 0) || undefined;
  return {
    running,
    mode: running ? runMode : undefined,
    done: progressDone,
    total: progressTotal,
    current: running ? currentTitle : undefined,
    count: entries.length,
    stale: staleCandidates().length,
    lastAt,
    error: lastErr,
    path: existsSync(HISTORY_FILE) ? HISTORY_FILE : undefined,
  };
}

const emitState = () => hub.emit({ t: "history", state: state() });

export function stopUpdate(): HistoryState {
  if (running) stopWanted = true;
  return state();
}

export async function updateHistory(
  opts: { mode?: "auto" | "manual" | "catchup"; onlySince?: number; requireQuietMs?: number; allowActive?: boolean; limit?: number } = {},
): Promise<HistoryState> {
  if (activeJob) return activeJob;
  const list = staleCandidates(opts);
  if (!list.length && !names.unnamed()) {
    lastErr = undefined;
    if (!existsSync(HISTORY_FILE) && allEntries().length) writeHistoryFile();
    emitState();
    return state();
  }

  // Verify at least one personal Claude account is available before entering busy state.
  const probe = pickPersonalClaude(prefs.history?.sweepModel || "sonnet");
  if ("why" in probe) {
    lastErr = probe.why;
    emitState();
    if (opts.mode === "manual") throw fault(probe.why);
    return state();
  }

  running = true;
  stopWanted = false;
  runMode = opts.mode || "manual";
  progressDone = 0;
  progressTotal = list.length;
  currentTitle = list[0]?.title;
  lastErr = undefined;
  emitState();

  const job = (async (): Promise<HistoryState> => {
    try {
      for (const s of list) {
        if (stopWanted) break;
        if (runMode === "auto" && sleepHolding()) break;
        currentTitle = s.title;
        emitState();
        try {
          await summarizeSession(s.uid, false);
        } catch (e) {
          const msg = (e as Error).message || "History update failed";
          lastErr = msg;
          log("history sweep", s.uid, msg);
          // Stop sweeping if no personal Claude subscription has capacity left, Claude is unreachable, or Baton is closing.
          if (e instanceof NoAnswer && (e.why === "closing" || e.why === "limit" || e.why === "network")) break;
          if (/No (other )?personal Claude|at its limit|reserve|cooling down|signed out/i.test(msg)) break;
        }
        progressDone++;
        emitState();
      }
      if (allEntries().length) writeHistoryFile();
      // Before suggestions the owner is waiting, so the names of past sessions come another time.
      if (runMode !== "catchup" && !lastErr)
        await names.catchUp((left) => {
          if (stopWanted || (runMode === "auto" && sleepHolding())) return false;
          currentTitle = `names of ${left} past session${left === 1 ? "" : "s"}`;
          emitState();
          return true;
        });
    } catch (e) {
      log("history names", e as Error);
    } finally {
      running = false;
      stopWanted = false;
      runMode = undefined;
      currentTitle = undefined;
      activeJob = null;
      emitState();
    }
    return state();
  })();

  activeJob = job;
  return job;
}

/** Catches up any recent or active sessions not yet recorded before running Suggestions. */
export async function catchUpForSuggestions(scope: "all" | "30d" | "7d"): Promise<HistoryState> {
  const days = scope === "7d" ? 7 : scope === "30d" ? 30 : 7;
  const watermark = Number(kv.get("historyWatermark")) || 0;
  const since = Math.min(now() - days * 86400_000, watermark || now() - 7 * 86400_000);
  // If History is completely empty, catch up recent 7d (up to 15 sessions) so Suggestions has immediate signal without a huge wait;
  // otherwise catch up everything stale since the watermark (or last 48h), including still-running sessions.
  const hasEntries = allEntries().length > 0;
  return updateHistory({
    mode: "catchup",
    onlySince: hasEntries ? Math.min(since, now() - 48 * 3600_000) : now() - 7 * 86400_000,
    allowActive: true,
    limit: hasEntries ? 20 : 15,
  });
}

export async function refreshOne(uid: string): Promise<HistoryEntry | null> {
  const s = hub.view(uid);
  if (!s) throw fault("This session no longer exists");
  if (isSkippedSession(s)) throw fault("This session is excluded from History");
  const e = await summarizeSession(uid, true);
  emitState();
  return e;
}

/** Auto-update check: summarizes idle sessions updated since `historyWatermark` once quiet for `quietMin`. */
export async function tickQuiet(): Promise<void> {
  if (running || !prefs.history?.auto || sleepHolding()) return;
  const watermark = Number(kv.get("historyWatermark")) || 0;
  if (!watermark) return;
  const quietMs = Math.max(1, prefs.history.quietMin ?? 60) * 60_000;
  const due = staleCandidates({ onlySince: watermark, requireQuietMs: quietMs, allowActive: false, limit: 3 });
  if (!due.length) return;
  await updateHistory({ mode: "auto", onlySince: watermark, requireQuietMs: quietMs, allowActive: false, limit: 3 });
}

// ---------------------------------------------------------------- agent MCP read-only query
/**
 * Read-only query over History for agents via Baton's MCP door.
 * While the owner keeps an account apart, it only sees entries of its own or from approved work folders, and never receives the path to the
 * unified `HISTORY.md`. Otherwise every account sees all of them.
 */
export function queryForAgent(
  callerAccountId: string,
  opts: { query?: string; project?: string; status?: string; days?: number; limit?: number; uid?: string },
): string {
  const caller = account(callerAccountId);
  const institutional = caller?.group === "institutional";
  const allowed = (e: HistoryEntry) => {
    if (!institutional) return true;
    if (e.account === callerAccountId) return true;
    const from = account(e.account);
    if (from?.group === "personal") return false;
    return !!caller && folderVerdict(caller, e.project || e.cwd) === "ok";
  };

  if (opts.uid) {
    const e = getEntry(String(opts.uid));
    if (!e || !allowed(e)) return `No accessible History entry found for ${opts.uid}.`;
    return [
      `### ${fmtDate(e.created)} – ${fmtDate(e.updated)} | ${e.title}`,
      `- ID: ${e.uid} | Project: ${tilde(e.project || e.cwd)} | Account/Model: ${e.account} / ${e.model || "default"} | Status: ${e.status}`,
      ...(e.links?.length ? [`- Links: ${e.links.join("; ")}`] : []),
      ...(e.commits?.length ? [`- Commits: ${e.commits.join(", ")}`] : []),
      `- What was done: ${e.done}`,
      `- Where it left off: ${e.open}`,
    ].join("\n");
  }

  let list = allEntries().filter(allowed);
  if (opts.days && opts.days > 0) {
    const cutoff = now() - opts.days * 86400_000;
    list = list.filter((e) => e.updated >= cutoff);
  }
  if (opts.status) {
    const st = opts.status.toLowerCase();
    list = list.filter((e) =>
      st === "open"
        ? ["open-next-steps", "waiting-on-user", "paused-or-interrupted", "idea-unstarted"].includes(e.status)
        : e.status === st,
    );
  }
  if (opts.project) {
    const p = opts.project.toLowerCase();
    list = list.filter((e) => e.project.toLowerCase().includes(p) || e.cwd.toLowerCase().includes(p));
  }
  if (opts.query) {
    const words = opts.query.toLowerCase().split(/\s+/).filter(Boolean);
    list = list.filter((e) => {
      const hay =
        `${e.title} ${hub.view(e.uid)?.title || ""} ${e.project} ${e.done} ${e.open} ${(e.commits || []).join(" ")}`.toLowerCase();
      return words.every((w) => hay.includes(w));
    });
  }
  const lim = Math.max(1, Math.min(40, Number(opts.limit) || 15));
  const shown = list.slice(0, lim);
  if (!shown.length) return "No matching session History entries found.";

  const out: string[] = [
    `Found ${list.length} matching History ${list.length === 1 ? "entry" : "entries"}${list.length > lim ? ` (showing newest ${lim})` : ""}${!institutional && existsSync(HISTORY_FILE) ? ` · Full file: ${HISTORY_FILE}` : ""}:`,
    "",
  ];
  for (const e of shown) {
    out.push(
      `### ${fmtDate(e.created)} – ${fmtDate(e.updated)} | ${e.title}`,
      `- ID: \`${e.uid}\` | Project: \`${tilde(e.project || e.cwd)}\` | Status: \`${e.status}\`${e.commits?.length ? ` | Commits: ${e.commits.join(", ")}` : ""}`,
      `- Done: ${e.done}`,
      `- Left off: ${e.open}`,
      "",
    );
  }
  return out.join("\n").trim();
}

export function beginHistory() {
  if (!kv.get("historyWatermark")) kv.set("historyWatermark", now());
  if (allEntries().length && !existsSync(HISTORY_FILE)) writeHistoryFile();

  hub.onEvent((e) => {
    if (e.t === "gone") {
      if (getEntry(e.uid)) {
        deleteEntry(e.uid);
        writeHistoryFile();
        emitState();
      }
      emptyChecked.delete(e.uid);
    }
  });

  ticker = setInterval(() => {
    tickQuiet().catch((e) => log("history quiet", e));
  }, TICK_MS);

  return () => {
    stopWanted = true;
    if (ticker) clearInterval(ticker);
    ticker = null;
  };
}

/** For tests: resets cooldowns, caches, and timers. */
export function resetHistory() {
  resting.clear();
  emptyChecked.clear();
  stopWanted = false;
  running = false;
  runMode = undefined;
  progressDone = 0;
  progressTotal = 0;
  currentTitle = undefined;
  lastErr = undefined;
  activeJob = null;
  if (ticker) clearInterval(ticker);
  ticker = null;
}
