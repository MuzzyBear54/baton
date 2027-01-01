// Which subscription to use next. Quota that expires unused is lost, so the one that resets first is recommended first: the week decides,
// then the 5-hour window. How much is left does not matter as long as there is some. Pure functions, shared by the core and the interface.
import type { ModelInfo, Quota, QuotaWindow, Reserve } from "./types.ts";

export const POOL = "Claude/GPT";
/** Below this share a window counts as used up: the next request would run into the limit. */
const SPENT = 3;
const isWeek = (w: QuotaWindow) => w.span > 1000;

/** The windows that limit one model. Antigravity counts its Claude and GPT models apart from Gemini; Claude counts Fable twice. */
export function limits(q: Quota, model = ""): QuotaWindow[] {
  const apart = /claude|gpt/i.test(model) && q.windows.some((w) => w.scope === POOL);
  return q.windows.filter((w) => (w.scope === POOL ? apart : w.scope ? model.toLowerCase().includes(w.scope.toLowerCase()) : !apart));
}
/** The windows that are down to what the owner keeps for their own use, the last one to reset first. */
export const atReserve = (q: Quota, keep: Reserve | undefined, model = "") =>
  !keep
    ? []
    : limits(q, model)
        .map((w) => ({ w, keep: isWeek(w) ? keep.week : keep.five }))
        .filter((x) => x.keep > 0 && x.w.used != null && 100 - x.w.used <= x.keep)
        .sort((a, b) => (b.w.resetsAt ?? 0) - (a.w.resetsAt ?? 0));
/** When a model can be used again: the last reset of the windows that are used up. Null: none is, or nobody knows. */
export const usableAt = (q: Quota, model = ""): number | null =>
  limits(q, model)
    .filter((w) => w.used != null && 100 - w.used < SPENT)
    .reduce<number | null>((t, w) => (w.resetsAt == null ? t : Math.max(t ?? 0, w.resetsAt)), null);
/** From here on a window refuses. Readings are mostly whole percents, so this is what they call 100. */
const FULL = 99.5;
const ending = (q: Quota, model: string) =>
    limits(q, model)
      .filter((w) => w.used != null && w.resetsAt != null)
      .sort((a, b) => a.resetsAt! - b.resetsAt!),
  full = (l: QuotaWindow[]) => l.findLast((w) => w.used! >= FULL);
/** Until when a model is refused for certain. Not `usableAt`: a week with 2 % left is no place to begin something, but it stops nobody whose
 * 5-hour window has just begun again. */
export const usedUpUntil = (q: Quota, model = ""): number | null => full(ending(q, model))?.resetsAt ?? null;
/** The window that a stopped session waits for: the last one to reset of those that are used up. If no reading shows one, because it is some
 * minutes old, the first one to reset of those that nearly are. Too early costs one refusal, and that names the right time; too late costs days. */
export function awaited(q: Quota, model = ""): QuotaWindow | undefined {
  const l = ending(q, model);
  return full(l) ?? l.find((w) => 100 - w.used! < SPENT);
}
/** The reset to propose for a message that is to wait for one: as above, then of what is low, then the next one. */
export function nextReset(q: Quota, model = ""): QuotaWindow | undefined {
  const l = ending(q, model);
  return awaited(q, model) ?? l.find((w) => w.used! > 80) ?? l[0];
}
export interface Outlook {
  /** "out": the agent is signed out. "spent": at a limit until it resets. "kept": only the owner's reserve is left. "unknown": no reading, or nothing that is counted. */
  state: "ok" | "spent" | "kept" | "unknown" | "out";
  /** When the week and the 5-hour window end; null when unknown or not started. */
  week: number | null;
  five: number | null;
  /** When a used-up account works again: the reset of the window that is used up, not of the others. */ back?: number | null;
}
/** An old reading still tells when a window ends, and that it was used up: use never goes down before the reset. */
export function outlook(q: Quota, model = "", keep?: Reserve): Outlook {
  const l = limits(q, model),
    end = (week: boolean) => l.find((w) => isWeek(w) === week && w.resetsAt != null)?.resetsAt ?? null,
    spent = q.overage || l.some((w) => w.used != null && 100 - w.used < SPENT);
  return {
    state: !l.length ? "unknown" : spent ? "spent" : atReserve(q, keep, model).length ? "kept" : "ok",
    week: end(true),
    five: end(false),
    back: usableAt(q, model),
  };
}
export interface Ranked extends Outlook {
  account: string;
  verdict: "ok" | "ask" | "deny";
}
const tier = (r: Ranked) =>
    r.verdict === "deny" || r.state === "out"
      ? 5
      : r.state === "spent"
        ? 4
        : r.state === "kept"
          ? 3
          : r.verdict === "ask"
            ? 2
            : r.state === "unknown"
              ? 1
              : 0,
  /** Whole hours, so that two windows that end together count as equal. */
  sooner = (a: number | null, b: number | null) => (a === b ? 0 : Math.round((a ?? 1e15) / 3600e3) - Math.round((b ?? 1e15) / 3600e3));
/** For sorting: what can be used and expires first comes first. */
export const byExpiry = (a: Ranked, b: Ranked) => tier(a) - tier(b) || sooner(a.week, b.week) || sooner(a.five, b.five);

/** The window worth showing in one line: the week, unless the 5-hour window is about to stop the work. */
export function telling(l: QuotaWindow[]): QuotaWindow | undefined {
  const week = l.find(isWeek),
    five = l.find((w) => !isWeek(w));
  return five?.used != null && five.used >= 80 && five.used > (week?.used ?? 0) ? five : (week ?? five);
}

// ---------------------------------------------------------------- small models
/** The names that providers give to their small models, the preferred one first. */
const named = (l: string[]) => l.map((w) => new RegExp(`(^|[^a-z])${w}([^a-z]|$)`, "i")), // whole words: "gemini" is not a "mini"
  SMALL = named(["haiku", "luna", "helium", "mini", "nano", "flash", "lite", "small"]),
  /** Those between the small and the strong ones. */ MIDDLE = named(["terra", "neon", "sonnet", "sol"]);
const family = (m: ModelInfo, of = SMALL) => of.findIndex((w) => w.test(`${m.id} ${m.name}`));
export const isSmall = (m: ModelInfo) => family(m) >= 0;
/** The model for real work: the one that the provider puts first, if that is not a small one. */
export const strongOf = (l: ModelInfo[] = []): ModelInfo | undefined => {
  const big = l.filter((m) => !m.metered && !isSmall(m));
  return big.find((m) => m.isDefault) ?? big[0];
};
/** The small model that an account offers for simple work, if it has one that its subscription covers. */
export const smallOf = (l: ModelInfo[] = []): ModelInfo | undefined =>
  l
    .filter((m) => !m.metered && isSmall(m))
    .sort((a, b) => family(a) - family(b) || Number(/low/i.test(b.id)) - Number(/low/i.test(a.id)))[0];
/** The model for the owner's ideas: judging what a thought takes needs more than a small one. Providers put their newest first. */
export const thinkerOf = (l: ModelInfo[] = []): ModelInfo | undefined =>
  l.filter((m) => !m.metered && !isSmall(m) && family(m, MIDDLE) >= 0).sort((a, b) => family(a, MIDDLE) - family(b, MIDDLE))[0] ??
  smallOf(l);
/** Maps a Claude model tier to a non-metered model of any account. Undefined when no eligible model is known yet. */
export function tierModel(l: ModelInfo[] = [], tier: "haiku" | "sonnet" | "opus"): ModelInfo | undefined {
  const ok = l.filter((m) => !m.metered && m.id !== "default");
  const fallback = ok.find((m) => m.isDefault) ?? ok[0];
  if (tier === "haiku") return smallOf(ok) ?? thinkerOf(ok) ?? fallback;
  if (tier === "opus") return strongOf(ok) ?? thinkerOf(ok) ?? fallback;
  return thinkerOf(ok) ?? strongOf(ok) ?? smallOf(ok) ?? fallback;
}
