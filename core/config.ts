import { existsSync } from "node:fs";
import { join } from "node:path";
import { keysFor } from "./keys.ts";
import { PIC_DEFAULTS } from "./pictures/kinds.ts";
import { SITES } from "./sites.ts";
import type { Account, Prefs } from "./types.ts";
import { DATA, HOME, expand, readJson, which, writeJson } from "./util.ts";

const WB = "~/workspace";
/** Where a session begins unless something leads it elsewhere. Whoever has no such folder begins in the home folder. */
export const ROOT = existsSync(expand(WB)) ? expand(WB) : HOME;
/** An example of a rule for a company seat: where it may work while it is kept apart (Settings › Safety), where it never
 * may, and what to ask elsewhere. */
const WORK_FOLDERS = ["research", "simulations", "report", "studies", "analysis", "data", "cluster-ops", "automation"].map(
  (d) => `${WB}/${d}`,
);
const PERSONAL = ["home-server", "photos", "personal-site", "side-projects"].map((d) => `${WB}/${d}`);
/**
 * Models that only some of the owner's subscriptions include. The agents' own lists do not say so: they name every
 * model for every account, and on the wrong one a session ends at once with "usage limit reached". `alias` is what the newest one is called,
 * and `versions` how a list says which one that is.
 */
export const ONLY: { name: string; model: RegExp; alias: RegExp; versions: RegExp; accounts: string[] }[] = [
  {
    name: "Fable 5.2",
    model: /fable[ -]?5[.-]2(?!\d)/i,
    alias: /(^|\/)fable(\[|$)/i,
    versions: /fable[ -]?\d/i,
    accounts: ["claude-work"],
  },
];

function all(): Account[] {
  const claude = (
    id: string,
    label: string,
    badge: string,
    color: string,
    dir: string | null,
    quotaKey: string,
    terminal: string,
    extra: Partial<Account> = {},
  ): Account => ({
    id,
    provider: "claude",
    label,
    badge,
    color,
    family: "anthropic",
    group: "personal",
    enabled: true,
    bin: "claude",
    terminal,
    quotaKey,
    configDir: dir ?? undefined,
    accountFile: dir ? `${dir}/.claude.json` : "~/.claude.json",
    ...extra,
  });
  return [
    claude("claude-1", "Claude 1", "C1", "blue", null, "claude-pro", "claude"),
    claude("claude-2", "Claude 2", "C2", "orange", "~/.claude-secondary", "claude-pro-secondary", "claude"),
    claude("claude-work", "Claude Work", "CW", "purple", "~/.claude-work", "claude-work", "claude", {
      group: "institutional",
      policy: {
        allow: WORK_FOLDERS,
        deny: PERSONAL,
        ask: "Claude Work is the company seat: work projects only.",
        note: "Company seat: work projects only",
      },
    }),
    {
      id: "openai-plus",
      provider: "codex",
      label: "Codex",
      badge: "CX",
      color: "green",
      family: "openai",
      group: "personal",
      enabled: true,
      bin: "codex",
      configDir: "~/.codex",
      quotaKey: "openai",
      terminal: "codex",
    },
    {
      id: "gemini-antigravity",
      provider: "acp",
      label: "Antigravity",
      badge: "AG",
      color: "amber",
      family: "google",
      group: "personal",
      enabled: true,
      bin: "agy",
      args: ["acp"],
      history: "acp",
      clean: ["conversations", "clean", "--yes"],
      quotaKey: "antigravity",
      terminal: "agy",
    },
    {
      id: "opencode",
      provider: "acp",
      label: "OpenCode",
      badge: "OC",
      color: "rose",
      family: "mixed",
      group: "personal",
      enabled: true,
      bin: "opencode",
      args: ["acp"],
      history: "opencode-db",
      terminal: "opencode",
      metered: ["google/", "deepseek/", "inception/", "anthropic/", "openrouter/"],
    },
    // Models on the owner's own machines. Baton is the agent around them, so there is no program and no terminal to open; see local/.
    {
      id: "local",
      provider: "local",
      label: "Local",
      badge: "LO",
      color: "gray",
      family: "local",
      group: "personal",
      enabled: true,
      bin: "",
      terminal: "",
    },
  ];
}
/** The profiles of Claude Code besides the usual one. */
const others = () => all().filter((a) => a.provider === "claude" && a.configDir);
/**
 * Is this the computer that the list above was written for? Then there is at least one of its other profiles. Everybody else has one Claude, called
 * so, and is spared what only makes sense with several: accounts that will never be there, a model that only one of them includes, and a part of
 * another subscription that is kept back.
 */
export const several = () => others().some((a) => existsSync(expand(a.configDir!)));
function defaults(): Account[] {
  if (several()) return all();
  const more = new Set(others().map((a) => a.id));
  return all()
    .filter((a) => !more.has(a.id))
    .map((a) => (a.id === "claude-1" ? { ...a, label: "Claude", badge: "CL" } : a));
}
const ACCOUNTS = join(DATA, "accounts.json"),
  PREFS = join(DATA, "prefs.json");
export let accounts: Account[] = [];
export const account = (id: string) => accounts.find((a) => a.id === id);

export function loadAccounts() {
  const saved = readJson<Account[]>(ACCOUNTS) || [],
    out = new Map(accounts.map((a) => [a.id, a.signedOut]));
  const base = defaults();
  // Saved edits win field by field; new defaults are adopted; extra ACP agents added by hand are kept.
  accounts = base.map((d) => {
    const own = { ...(saved.find((s) => s.id === d.id) || ({} as Partial<Account>)) };
    if (own.badge === "Work") delete own.badge; // version 1.0 stored a copy of everything; the tiles have two letters now
    // Built-in refusals always stay. A stored copy may add rules but never drop one.
    const policy = d.policy && {
      ...d.policy,
      allow: own.policy?.allow ?? d.policy.allow,
      deny: [...new Set([...(d.policy.deny || []), ...(own.policy?.deny || [])])],
    };
    const a: Account = { ...d, ...own, policy: policy ?? own.policy };
    if (d.group !== "institutional") return a;
    const kept = !!prefs.apart[d.id];
    return { ...a, group: kept ? "institutional" : "personal", policy: kept ? a.policy : undefined, seat: a.policy ?? {} };
  });
  for (const s of saved)
    if (!base.some((d) => d.id === s.id) && s.id && s.provider && s.bin) accounts.push({ ...s, terminal: s.terminal || s.bin });
  const order = new Map(saved.map((s, i) => [s.id, i]));
  accounts.sort((a, b) => (order.get(a.id) ?? 99) - (order.get(b.id) ?? 99));
  for (const a of accounts) if (out.get(a.id)) a.signedOut = out.get(a.id);
  for (const a of accounts)
    a.installed =
      a.provider === "local"
        ? !!readJson(join(DATA, "models.json"))?.servers?.length
        : !!which(a.bin) && (a.provider !== "claude" || !!a.ownKey || existsSync(expand(a.accountFile!)));
}
/** Stores differences from the built-in accounts only, so later improvements to those reach everyone. */
export function saveAccounts() {
  const base = new Map(defaults().map((d) => [d.id, d as unknown as Record<string, unknown>]));
  writeJson(
    ACCOUNTS,
    accounts.map(({ installed, signedOut, seat, ...x }) => {
      // Whether it is kept apart stands in the settings, so its own rules are written down as if it were.
      const a = seat ? { ...x, group: "institutional", policy: seat } : x,
        d = base.get(a.id);
      return d ? Object.fromEntries(Object.entries(a).filter(([k, v]) => k === "id" || JSON.stringify(v) !== JSON.stringify(d[k]))) : a;
    }),
  );
}
export const profileDir = (a: Account) => expand(a.configDir || "~/.claude");
/** Claude Code hides the primary login when CLAUDE_CONFIG_DIR points at the default folder, so it must stay unset for Claude 1. */
export const accountEnv = (a: Account): Record<string, string | undefined> => ({
  ...keysFor(a),
  ...(a.provider === "claude" ? { CLAUDE_CONFIG_DIR: a.configDir ? expand(a.configDir) : undefined } : {}),
});

const PREF_DEFAULTS: Prefs = {
  hibernateMin: 10,
  keepAwake: true,
  notify: { needs: true, done: true, external: true },
  ring: "always",
  overageBreaker: true,
  apart: {},
  unasked: {},
  goOn: true,
  anew: true,
  shrink: true,
  compactAt: 0,
  leaseGuard: true,
  team: { on: true, most: 4, mid: false },
  ideas: {},
  ideaWeb: { on: false, sites: SITES },
  history: { auto: true, quietMin: 60, sweepModel: "sonnet", suggestModel: "sonnet", names: true },
  background: { other: false },
  pictures: PIC_DEFAULTS,
  allowMetered: false,
  newVersions: true,
  // An example: a part of this subscription stays for the chat app.
  reserve: { "openai-plus": { week: 20, five: 20 } },
  defaults: {},
  policyOk: {},
  showAutomated: false,
  theme: "system",
  look: { accent: "lime", rows: "calm", bar: true, quick: true, float: false },
  backupTo: "",
  privacy: false,
  fontScale: 1,
};
export let prefs: Prefs = structuredClone(PREF_DEFAULTS);
export function loadPrefs() {
  const { floorPct, ...s } = readJson<Partial<Prefs> & { floorPct?: number }>(PREFS) || {}; // floorPct: one floor for all, until 1.0
  prefs = {
    ...structuredClone(PREF_DEFAULTS),
    ...(several() ? {} : { reserve: {} }),
    ...s,
    apart: { ...(s.apart || {}) },
    unasked: { ...(s.unasked || {}) },
    notify: { ...PREF_DEFAULTS.notify, ...(s.notify || {}) },
    team: { ...PREF_DEFAULTS.team, ...(s.team || {}) },
    ideaWeb: { ...structuredClone(PREF_DEFAULTS.ideaWeb), ...(s.ideaWeb || {}) },
    history: { ...PREF_DEFAULTS.history, ...(s.history || {}) },
    background: { ...PREF_DEFAULTS.background!, ...(s.background || {}) },
    pictures: { ...PREF_DEFAULTS.pictures, ...(s.pictures || {}) },
    look: { ...PREF_DEFAULTS.look, ...(s.look || {}) },
  };
}
export function setPrefs(p: Partial<Prefs>) {
  prefs = { ...prefs, ...p };
  writeJson(PREFS, prefs);
  if (p.apart) loadAccounts();
  return prefs;
}
export const quotaBarApp = join(HOME, "Applications/AIQuotaBar.app");
export const quotaBarData = join(HOME, "Library/Application Support/AIQuotaBar");
