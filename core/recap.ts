// Short summary of everything important since the owner's last prompt, on Sonnet at low effort outside the session's own context.
// Reads Baton's live unified transcript, so it works mid-run and across Claude, Codex, Antigravity, OpenCode and Local without touching the
// running turn or its cache. The account of an institution reads sessions of others only if the owner has allowed that (policy.ts).
import { byExpiry, outlook, thinkerOf, tierModel, type Outlook } from "./advice.ts";
import { account, accounts, prefs } from "./config.ts";
import { framed } from "./digest.ts";
import { findings, found } from "./findings.ts";
import * as hub from "./hub.ts";
import { NoAnswer, once } from "./oneshot.ts";
import { check, crosses, folderVerdict, isMetered, missing, unasked } from "./policy.ts";
import { quotaOf, quotas, reserved } from "./quota.ts";
import type { Account, Item, Job, ModelInfo, Pending, Recap, Session } from "./types.ts";
import { clip, log, now, oneLine, tilde } from "./util.ts";
import { TAG, bare } from "./wording.ts";

const OWN = /^(The usage limit has reset\. Continue where you stopped\.|\/compact\b)/;
const MAX_CHARS = 36_000;
/** Not the small model: on 24 real traces Haiku 5.5 got something wrong that matters in 10 and Sonnet 5.6 in 2, and the owner decides by this text
 * whether to step in (30 Dec 2026, docs/ARCHITECTURE.md, decision 55). */
const FALLBACK_MODEL: ModelInfo = { id: "sonnet", name: "Sonnet", efforts: ["low"] };

export const SYSTEM = `You summarize an AI coding agent's activity since the user's last prompt so the user can check in quickly and decide whether to intervene.

Rules:
- Be concise, direct, and scannable (plain markdown, short bullets; target ~100–180 words).
- Always refer to the session's agent in third person ("the agent" or "it"), never "I".
- Focus ONLY on what happened since the user's last prompt (use prior context only to resolve short replies like "yes do it").
- Cover:
  - **Status** (1 line): Done, waiting for the user, or still running, and what it is doing right now.
  - **What happened**: Concrete findings, decisions, changes, files, versions, commits, or anything done beyond the prompt.
  - **Watch-outs** (omit if none): Errors, retries, blocked commands, pre-existing bugs, unverified steps, long detours, or anything worth intervening on.
- Count errors and blocked commands accurately from the trace. Do not invent anything not in the trace.`;
/** Added when other agents work for this one. It hears of what they found only when all are done; the owner should not have to wait for that. */
export const HELPED = `
- Subagents work for this agent. What each of them did stands after its own trace, also of those that are still running and of which the agent has heard nothing yet. Some worked before the user's last prompt; they belong here all the same.
  - Add **Subagents** after "What happened": one bullet for each, 1–2 lines: its name in bold, done or still running, and its major findings with the numbers and names that matter. For one that is still running say what it has found "so far", as preliminary; if there is nothing yet, say in a few words what it is doing.
  - Findings only: no list of steps. A finding is what the subagent says or what a result in its record shows. Failures and detours of subagents that matter go into Watch-outs, with the name.
  - Do not say the same again under "What happened". Subagents without anything of note share one bullet.
  - The target of 100–180 words is for the rest; the subagents come on top of it, with about 20–40 words each.`;

const isPrompt = (x: Item): x is Extract<Item, { k: "user" }> =>
  x.k === "user" && (!!x.text.trim() || !!x.images?.length) && !OWN.test(x.text.trim());

/** The owner's last prompt, the agent's text right before it (if any), and every item since. */
export function afterLastPrompt(items: Item[]): {
  user: Extract<Item, { k: "user" }>;
  prev: string;
  after: Item[];
} | null {
  let idx = -1;
  for (let i = items.length - 1; i >= 0; i--)
    if (isPrompt(items[i]) && !TAG.test((items[i] as Extract<Item, { k: "user" }>).text)) {
      idx = i;
      break;
    }
  if (idx < 0)
    for (let i = items.length - 1; i >= 0; i--)
      if (isPrompt(items[i])) {
        idx = i;
        break;
      }
  if (idx < 0) return null;
  let prev = "";
  for (let i = idx - 1; i >= 0; i--) {
    const it = items[i];
    if (it.k === "text" && it.text.trim()) {
      prev = clip(it.text, 600);
      break;
    }
    if (it.k === "user") break;
  }
  return { user: items[idx] as Extract<Item, { k: "user" }>, prev, after: items.slice(idx + 1) };
}

export interface TraceCtx {
  status?: Session["status"];
  statusText?: string;
  pending?: Pending[];
  jobs?: Job[];
  /** Others work or have worked for it, and so many still do: there is something to tell even if it has done nothing itself. */ helped?: number;
}

/** Compact chronological trace of everything since the last user prompt. Pure, never includes pictures. */
export function formatTrace(
  items: Item[],
  ctx: TraceCtx = {},
  maxChars = MAX_CHARS,
): { userId: string; text: string; empty: boolean } | null {
  const cut = afterLastPrompt(items);
  if (!cut) return null;
  const { user, prev, after } = cut;
  const meaningful = after.filter((x) => x.k === "text" || x.k === "think" || x.k === "tool" || x.k === "note");
  if (!meaningful.length && ctx.helped === undefined) return { userId: user.id, text: "", empty: true };

  const t0 = user.ts;
  const tEnd = after.at(-1)?.ts ?? t0;
  const elapsedMin = Math.max(0, (tEnd - t0) / 60_000).toFixed(1);

  const repoFiles = new Map<string, [number, number]>();
  const tmpFiles = new Set<string>();
  let toolCount = 0,
    errCount = 0,
    deniedCount = 0;
  let hasThink = false;
  let lastTodos: Extract<Item, { k: "tool" }>["todos"];
  for (const it of after) {
    if (it.k === "think") hasThink = true;
    if (it.k === "tool") {
      toolCount++;
      if (it.status === "err") errCount++;
      else if (it.status === "denied") deniedCount++;
      if (it.todos?.length) lastTodos = it.todos;
      for (const f of it.files || []) {
        if (f.path.startsWith("/tmp/") || f.path.startsWith("/private/tmp/")) tmpFiles.add(f.path);
        else {
          const c = repoFiles.get(f.path) || [0, 0];
          repoFiles.set(f.path, [c[0] + f.add, c[1] + f.del]);
        }
      }
    }
  }

  const stateLine =
    ctx.status === "waiting"
      ? `WAITING FOR USER${ctx.statusText ? ` (${ctx.statusText})` : ""}`
      : ctx.status === "working" || ctx.status === "starting"
        ? `STILL RUNNING${ctx.statusText ? ` (${ctx.statusText})` : ""}`
        : ctx.status === "error"
          ? `ERROR${ctx.statusText ? ` (${ctx.statusText})` : ""}`
          : ctx.helped
            ? `ITS OWN TURN IS OVER, ${ctx.helped} OF ITS SUBAGENTS STILL RUNNING`
            : "IDLE / TURN FINISHED";

  const head: string[] = [
    `SESSION STATE: ${stateLine}`,
    `ELAPSED SINCE LAST PROMPT: ${elapsedMin} min | TOOL CALLS: ${toolCount} (${errCount} failed, ${deniedCount} declined/blocked)`,
  ];
  if (repoFiles.size)
    head.push(
      `FILES MODIFIED: ${[...repoFiles]
        .slice(0, 30)
        .map(([p, [a, d]]) => `${tilde(p)} (+${a}/-${d})`)
        .join(", ")}${repoFiles.size > 30 ? `, +${repoFiles.size - 30} more` : ""}`,
    );
  if (tmpFiles.size)
    head.push(
      `TEMP FILES WRITTEN: ${tmpFiles.size} in /tmp (${[...tmpFiles]
        .slice(0, 12)
        .map((p) => p.split("/").pop())
        .join(", ")})`,
    );
  const openTodos = (lastTodos || []).filter((x) => x.status !== "completed");
  if (openTodos.length)
    head.push(
      `OPEN TO-DOS: ${openTodos
        .slice(0, 10)
        .map((x) => `${x.text}${x.status === "in_progress" ? " (in progress)" : ""}`)
        .join("; ")}`,
    );
  if (ctx.jobs?.length)
    head.push(
      `RUNNING JOBS: ${ctx.jobs
        .slice(0, 8)
        .map((j) => `${j.kind}: ${oneLine(j.text, 80)}`)
        .join("; ")}`,
    );
  if (ctx.pending?.length)
    head.push(
      `PENDING REQUESTS: ${ctx.pending
        .slice(0, 4)
        .map((p) => `${p.type}: ${oneLine(p.title, 100)}`)
        .join("; ")}`,
    );
  if (prev) head.push(`\n--- BRIEF CONTEXT (agent message right before last prompt) ---\n${prev}`);

  const promptBody = bare(framed(user.text)).trim() || "[attachment]";
  head.push(`\n--- USER'S LAST PROMPT (+0.0m) ---\n${clip(promptBody, 4000)}`);
  head.push(`\n--- ACTIVITY SINCE LAST PROMPT ---`);

  const lastTextId = [...after].reverse().find((x) => x.k === "text")?.id;
  const sparseOut = !hasThink && after.length <= 40;
  const body: string[] = [];
  for (const it of after) {
    const dt = `+${Math.max(0, (it.ts - t0) / 60_000).toFixed(1)}m`;
    if (it.k === "text") {
      body.push(`[${dt} AGENT] ${clip(it.text, it.id === lastTextId ? 4000 : 2200)}`);
    } else if (it.k === "think") {
      body.push(`[${dt} THINK] ${oneLine(it.text, 450)}`);
    } else if (it.k === "tool") {
      const files = it.files?.map((f) => `${tilde(f.path)}(+${f.add}/-${f.del})`).join(", ");
      const st = it.status === "ok" ? "" : it.status === "run" ? " [RUNNING]" : ` [${it.status.toUpperCase()}]`;
      const title = oneLine(tilde(it.title), 140);
      let line = `[${dt} TOOL] ${it.name}${st}: ${title}${files ? ` | files: ${files}` : ""}`;
      if (it.status === "err" || it.status === "denied") {
        if (it.out) line += ` | out: ${oneLine(it.out, 300)}`;
      } else if (sparseOut && it.out && ["shell", "ask", "agent", "web"].includes(it.kind)) {
        line += ` | out: ${oneLine(it.out, 200)}`;
      }
      body.push(line);
    } else if (it.k === "note") {
      const extra =
        it.text === "Earlier conversation summarized" && it.body
          ? ` | ${clip(it.body, 1500)}`
          : it.body && /background|failed|error/i.test(it.text)
            ? ` | ${oneLine(it.body, 200)}`
            : "";
      body.push(`[${dt} NOTE:${it.level}] ${oneLine(it.text, 180)}${extra}`);
    }
  }

  const prefix = head.join("\n") + "\n";
  let activity = body.join("\n");
  const room = Math.max(4000, maxChars - prefix.length);
  if (activity.length > room) {
    const keepHead = Math.floor(room * 0.3);
    const keepTail = room - keepHead - 80;
    const omitted = activity.length - keepHead - keepTail;
    activity = `${activity.slice(0, keepHead)}\n[… ${omitted} characters in the middle omitted …]\n${activity.slice(-keepTail)}`;
  }
  return { userId: user.id, text: prefix + activity, empty: false };
}

// ---------------------------------------------------------------- account selection & execution
const fault = (why: string) => Object.assign(new Error(why), { expected: true });
/** Accounts that recently hit a limit, skipped until then. */
const resting = new Map<string, number>();
const map = new Map<string, Recap>();
const inflight = new Map<string, Promise<Recap>>();
const gen = new Map<string, number>();

const bump = (uid: string) => {
  const n = (gen.get(uid) || 0) + 1;
  gen.set(uid, n);
  return n;
};
const outlookOf = (a: Account, model: string, q = quotaOf(a.id)): Outlook =>
  a.signedOut || !q
    ? { state: a.signedOut ? "out" : "unknown", week: null, five: null }
    : outlook(q, model, reserved(a.id, model).length ? prefs.reserve[a.id] : undefined);

/** Whether `to` is allowed to read this session's transcript, whatever it has left. Asked for each agent of a session as well. */
export function unreadable(s: Pick<Session, "account" | "cwd" | "place">, to: Account): string | undefined {
  const from = account(s.account);
  const cwd = s.place ? `${s.place}:${s.cwd}` : s.cwd;
  // Raw personal transcripts never enter an account that is kept apart (AGENTS.md / policy.ts).
  if (to.group === "institutional") {
    if (!from || crosses(from, to)) return `${to.label} cannot summarize a personal session`;
    if (folderVerdict(to, cwd) !== "ok") return `${to.label} is not approved for this folder`;
  }
  if (from?.id !== to.id && !unasked(to)) return `${to.label} is not chosen by itself (Settings › Safety)`;
  const v = check({ account: to.id, cwd });
  if (v.refuse || v.confirm) return v.refuse || `${to.label} needs confirmation for this folder`;
}
/** Until when an account that has hit a limit is left alone. */
export const rest = (id: string, until?: number | null) =>
  void resting.set(id, Math.min(until || now() + 15 * 60_000, now() + 6 * 3600_000));
/** Whether `to` is allowed to read this session's transcript and has capacity. Without a session: whether Baton may choose it by itself. */
export function eligible(
  s: Pick<Session, "account" | "cwd" | "place"> | null,
  to: Account,
  m: ModelInfo,
  o = outlookOf(to, m.id),
): string | undefined {
  const bg = prefs.background;
  const okProvider = to.provider === "claude" || (!!bg?.other && to.provider === "codex");
  if (!okProvider || !to.enabled || !to.installed) return `${to.label} is not available`;
  const why = s ? unreadable(s, to) : unasked(to) ? undefined : `${to.label} is not chosen by itself (Settings › Safety)`;
  if (why) return why;
  if (missing(to, m.id)) return missing(to, m.id);
  if (m.metered || isMetered(to, m.id)) return `${m.name} bills per token`;
  if (o.state === "out") return `${to.label} is signed out`;
  if (o.state === "spent") return `${to.label} is at its limit`;
  if (o.state === "kept") return `${to.label} is down to its reserve`;
  if ((resting.get(to.id) || 0) > now()) return `${to.label} is cooling down after a limit`;
}

/** Picks the best eligible subscription (Claude only by default; Codex when enabled under Settings › Tools). */
export function pickAccount(
  s: Pick<Session, "account" | "cwd" | "place"> | null,
  tried = new Set<string>(),
  /** Its agents, or all sessions that it is about: who may read more of them comes first. */ kids: Pick<
    Session,
    "account" | "cwd" | "place"
  >[] = [],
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
    if (a.provider === "claude") return { model: thinkerOf(models) ?? FALLBACK_MODEL };
    const m = tierModel(models, "sonnet");
    return m ? { model: m } : { why: `${a.label} has not said which models it has` };
  };
  if (other && bg?.account) {
    const a = account(bg.account);
    if (!a) return { why: "The agent chosen for background tasks no longer exists" };
    if (tried.has(a.id)) return { why: `${a.label} could not answer` };
    if (!["claude", "codex"].includes(a.provider)) return { why: `${a.label} cannot be used for background tasks` };
    const res = resolveModel(a);
    if (!res.model) return { why: res.why || `${a.label} has not said which models it has` };
    const o = outlookOf(
      a,
      res.model.id,
      known.find((q) => q.account === a.id),
    );
    const why = eligible(s, a, res.model, o);
    return why ? { why } : { account: a, model: res.model };
  }
  const pool = accounts.filter(
    (a) => (a.provider === "claude" || (other && a.provider === "codex")) && a.enabled && a.installed && !tried.has(a.id),
  );
  if (!pool.length)
    return {
      why: other
        ? tried.size
          ? "No other background agent is available"
          : "No eligible agent is enabled"
        : tried.size
          ? "No other Claude subscription is available"
          : "No Claude subscription is enabled",
    };
  let lastWhy = other ? "No eligible agent can summarize right now" : "No Claude subscription can summarize right now";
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
    const why = eligible(s, x.a, x.m, x);
    if (why) lastWhy = why;
    return !why;
  });
  const closed = new Map(ok.map((x) => [x.a.id, kids.filter((k) => unreadable(k, x.a)).length]));
  ok.sort(
    (x, y) => closed.get(x.a.id)! - closed.get(y.a.id)! || Number(y.a.provider === "claude") - Number(x.a.provider === "claude") || byExpiry(x, y),
  );
  return ok[0] ? { account: ok[0].a, model: ok[0].m } : { why: lastWhy };
}

const tell = (uid: string, recap: Recap | null) => hub.emit({ t: "recap", uid, recap });

export const recapOf = (uid: string): Recap | null => map.get(uid) ?? null;

export function clearRecap(uid: string) {
  bump(uid);
  inflight.delete(uid);
  map.delete(uid);
  tell(uid, null);
}

/** Summarizes everything since the last user prompt in `uid`, falling back across eligible Claude subscriptions. */
export async function summarize(uid: string): Promise<Recap> {
  const running = inflight.get(uid);
  if (running) return running;
  const s = hub.view(uid);
  if (!s) throw fault("This session no longer exists");
  if (hub.isPrivate(uid)) throw fault("Not available in a private session");
  const tr = await hub.transcript(uid, true);
  const helped = await found(uid, afterLastPrompt(tr.items)?.user.ts ?? 0),
    kids = helped.flatMap((f) => f.of ?? []);
  const trace = formatTrace(tr.items, {
    status: s.status,
    statusText: s.statusText,
    pending: s.pending,
    jobs: s.jobs,
    helped: helped.length ? helped.filter((f) => f.busy).length : undefined,
  });
  if (!trace || trace.empty) throw fault("Nothing to summarize since your last message yet.");

  const first = pickAccount(s, undefined, kids);
  if ("why" in first) throw fault(first.why);

  const myGen = bump(uid);
  const isLive = s.status === "working" || s.status === "waiting" || s.status === "starting" || helped.some((f) => f.busy);
  const prev = map.get(uid);
  const keep = prev && prev.after === trace.userId ? prev : undefined;
  const busy: Recap = {
    uid,
    state: "busy",
    text: keep?.text,
    by: keep?.by,
    account: keep?.account,
    at: now(),
    after: trace.userId,
    live: isLive,
  };
  map.set(uid, busy);
  tell(uid, busy);

  const job = (async (): Promise<Recap> => {
    const tried = new Set<string>();
    let lastErr = "Summary failed";
    for (;;) {
      const picked = pickAccount(s, tried, kids);
      if ("why" in picked) break;
      const { account: a, model: m } = picked;
      tried.add(a.id);
      try {
        const text = await once(
          {
            account: a,
            model: m.id,
            effort: m.efforts?.includes("low") ? "low" : undefined,
            system: helped.length ? SYSTEM + HELPED : SYSTEM,
            text: helped.length ? `${trace.text}\n\n${findings(helped, (k) => !unreadable(k, a))}` : trace.text,
          },
          (ans) => {
            const clean = ans.trim();
            if (!clean) throw new NoAnswer("The model returned an empty summary");
            return clean;
          },
        );
        const done: Recap = {
          uid,
          state: "ok",
          text,
          at: now(),
          by: `${m.name} · ${a.label}`,
          account: a.id,
          after: trace.userId,
          live: isLive,
        };
        if (gen.get(uid) === myGen) {
          map.set(uid, done);
          tell(uid, done);
        }
        return done;
      } catch (e) {
        if (e instanceof NoAnswer) {
          lastErr = `${a.label}: ${e.message}`;
          if (e.why === "closing" || e.why === "network") break;
          if (e.why === "limit") rest(a.id, e.until);
          log("recap fallback", a.id, e.why, e.message);
          continue;
        }
        lastErr = `${a.label}: ${(e as Error).message || "Summary failed"}`;
        log("recap", a.id, e as Error);
        continue;
      }
    }
    const err: Recap = { uid, state: "err", error: lastErr, at: now(), after: trace.userId, live: isLive };
    if (gen.get(uid) === myGen) {
      map.set(uid, err);
      tell(uid, err);
    }
    return err;
  })().finally(() => {
    if (inflight.get(uid) === job) inflight.delete(uid);
  });

  inflight.set(uid, job);
  return job;
}

export function beginRecap() {
  // Sending a new prompt makes the previous turn's summary stale, so clear it.
  hub.written.add((uid) => {
    if (map.has(uid) || inflight.has(uid)) clearRecap(uid);
  });
  hub.onEvent((e) => {
    if (e.t === "gone") {
      bump(e.uid);
      map.delete(e.uid);
    }
  });
}

/** For tests: clears cooldowns and cached summaries. */
export function resetRecap() {
  resting.clear();
  map.clear();
  inflight.clear();
  gen.clear();
}
