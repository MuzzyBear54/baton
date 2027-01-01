// Shared between the core and the UI. No runtime imports here.
import type { Stop } from "./flagged.ts";
import type { PicPrefs } from "./pictures/kinds.ts";
export type Provider = "claude" | "codex" | "acp" | "local";
export type Status = "working" | "waiting" | "idle" | "starting" | "error" | "ended";
/** Permission levels, provider-neutral. Each driver maps them to its own modes. */
export type Access = "plan" | "ask" | "edits" | "auto" | "full";

export interface PolicyRule {
  /** Path prefixes (~ allowed) that are fine for this account. */ allow?: string[];
  /** Path prefixes that are refused. */ deny?: string[];
  /** Shown when a folder is neither allowed nor denied. */ ask?: string;
  note?: string;
}
export interface Account {
  id: string;
  provider: Provider;
  label: string;
  badge: string;
  color: string;
  /** Vendor family, for cross-family checks. */ family: string;
  /** institutional: kept apart from the others, which the owner decides (Prefs.apart). Raw transcripts never cross into such an account. */
  group: "personal" | "institutional";
  /** An account of an institution: the rules that hold for it while it is kept apart. Without that it is one like the others. */ seat?: PolicyRule;
  enabled: boolean;
  configDir?: string;
  accountFile?: string;
  bin: string;
  args?: string[];
  /** Key of this account's reading in AI Quota Bar. */ quotaKey?: string;
  /** Where history comes from for ACP agents. */ history?: "acp" | "opencode-db";
  /** What its own program is called with to delete a conversation; the id follows. For agents that cannot do it over their protocol. */
  clean?: string[];
  policy?: PolicyRule;
  /** Model id prefixes billed per token instead of by subscription. */ metered?: string[];
  /** The owner wants it to sign in with the API key, or the cloud login, of the shell (keys.ts). Then all its models cost money. */ ownKey?: boolean;
  terminal: string; // command that opens the same account in a terminal
  installed?: boolean;
  /** Its own program says that it is signed out (signin.ts). */ signedOut?: { since: number; why: string };
}
export interface ModelInfo {
  id: string;
  name: string;
  desc?: string;
  efforts?: string[];
  defaultEffort?: string;
  metered?: boolean;
  isDefault?: boolean;
  group?: string;
}
export interface AccountCaps {
  models: ModelInfo[];
  commands: { name: string; desc?: string; hint?: string }[];
  access: Access[];
  at: number;
  defaultModel?: string;
  error?: string;
  /** What the agent's own program says about its login; undefined when it says nothing. */ signedIn?: boolean;
  /** Version of the agent's program. */ version?: string;
}

export interface Session {
  uid: string;
  account: string;
  id: string;
  cwd: string;
  project: string;
  title: string;
  preview: string;
  firstPrompt: string;
  model: string;
  effort: string;
  access: string;
  created: number;
  updated: number;
  turns: number;
  tools: number;
  tokIn: number;
  tokOut: number;
  tokCacheR: number;
  tokCacheW: number;
  cost: number | null;
  ctxUsed: number;
  ctxMax: number;
  origin: string;
  parent?: string;
  path?: string;
  // Baton metadata
  pinned: boolean;
  archived: boolean;
  unread: boolean;
  note?: string;
  // live
  status: Status;
  statusText?: string;
  owner: "baton" | "external" | null;
  pid?: number;
  since?: number;
  pending: Pending[];
  queue: Queued[];
  branch?: string;
  /** Works in a separate copy (copies.ts): where it was brought in last, and why it cannot go on when the copy is gone. */
  copy?: { name: string; in?: string; gone?: string };
  /** Cross-checks and comparisons. */ readOnly?: boolean;
  /** Until when the provider probably keeps this conversation ready; after that the next step reads all of it again. */ warm?: number;
  /** Estimated share of a 5-hour window for that, in percent. */ reread?: number;
  /** Its work went on in this session. */ next?: string;
  /** The machine on which it works, when that is not this Mac. Its folder is a folder there. */ place?: string;
  /** The session this one works for (team.ts), and its short name there: "a1". */ lead?: string;
  nick?: string;
  /** A conversation about this idea (ideas.ts). It is shown there and not in the lists. */ idea?: string;
  /** The idea that this project began with. */ from?: string;
  /** All of them in the order of its brief, when they were several. One that was deleted since keeps its place. */ ideas?: string[];
  /** The folder of the list in which the owner keeps it (folders.ts). Not a folder on the disk. */ folder?: string;
  /** The owner keeps it in view: a small panel above other apps says how far it is (shell/inview.swift). */ inView?: boolean;
  /** Shell commands that run now, also in the background. */ shells?: number;
  /** Pictures that are being made for it on the owner's PC (pictures/). */ paints?: number;
  /** What the agent has left running by itself: commands, watches, and agents inside it. */ jobs?: Job[];
  /** How far it has come with the list of tasks it made for itself, while it works. */ todo?: [done: number, all: number];
  /** Timers the agent has set for itself. */ timers?: { at: number; text: string }[];
  /** How many lasting permissions in connected accounts this session has. */ grants?: number;
  /** Ephemeral private session: kept in memory only, wiped when closed or on restart. */ private?: boolean;
}
/** Something that runs in a session while the agent goes on. */
export interface Job {
  id: string;
  kind: "shell" | "agent";
  text: string;
  at: number;
  /** What a helper holds; every step of it reads all of that. */ tokens?: number;
  /** The step that started it. */ tool?: string;
}
export interface Queued {
  id: string;
  text: string;
  images?: Img[];
}
export interface Img {
  mime: string;
  data?: string;
  path?: string;
  name?: string;
}

export type ToolKind = "shell" | "edit" | "write" | "read" | "search" | "web" | "agent" | "todo" | "plan" | "ask" | "mcp" | "other";
export interface DiffFile {
  path: string;
  diff: string;
  add: number;
  del: number;
}
export type Item =
  | { k: "user"; id: string; ts: number; text: string; images?: Img[]; from?: string }
  | { k: "text"; id: string; ts: number; text: string; model?: string; partial?: boolean }
  | { k: "think"; id: string; ts: number; text: string; partial?: boolean; ms?: number }
  | {
      k: "tool";
      id: string;
      ts: number;
      name: string;
      kind: ToolKind;
      title: string;
      detail?: string;
      input?: string;
      out?: string;
      outCut?: number;
      status: "run" | "ok" | "err" | "denied";
      files?: DiffFile[];
      todos?: Todo[];
      ms?: number;
      end?: number;
      agent?: string;
      partial?: boolean;
      images?: Img[];
    }
  | { k: "note"; id: string; ts: number; level: "info" | "warn" | "error"; text: string; body?: string }
  | { k: "turn"; id: string; ts: number; ms?: number; cost?: number | null; tokens?: number; model?: string; error?: string };
export interface Todo {
  text: string;
  status: "pending" | "in_progress" | "completed";
}

export interface Question {
  id: string;
  header?: string;
  question: string;
  multi?: boolean;
  options: { label: string; desc?: string; preview?: string }[];
  allowOther?: boolean;
}
export interface Pending {
  id: string;
  at: number;
  /** "flag": a safety check of the model has stopped the turn; see flagged.ts. */ type: "permission" | "question" | "plan" | "flag";
  flag?: Stop;
  tool?: string;
  title: string;
  detail?: string;
  reason?: string;
  /** Every value of a request to a connected account, by name. */ fields?: [string, string][];
  /** Who asks, when it is not the agent. */ from?: string;
  files?: DiffFile[];
  plan?: string;
  questions?: Question[];
  /** Buttons in order; the first is the default. */ choices: Choice[];
  external?: boolean;
}
/** Words that were taken out of a conversation, to be written differently. */
export interface Words {
  text: string;
  images?: Img[];
}
export interface Choice {
  id: string;
  label: string;
  kind: "allow" | "always" | "deny";
  hint?: string;
  /** Holds for longer than this once. Offered on the Mac only, like every lasting rule. */ lasting?: boolean;
}

export interface QuotaWindow {
  id: string;
  label: string;
  scope?: string;
  used: number | null;
  resetsAt: number | null;
  at: number;
  source: string;
  stale: boolean;
  /** Minutes in the window (300 or 10080). */ span: number;
  /** Forecast: when 100 % is reached at the current pace, if before the reset. */ fullAt?: number | null;
  pace?: number | null;
}
export interface Quota {
  account: string;
  plan?: string;
  windows: QuotaWindow[];
  note?: string;
  loginExpires?: number | null;
  overage?: boolean;
  at: number;
  headroom: number | null;
  binding?: string;
}

export interface Link {
  id: string;
  kind: "handoff" | "check" | "branch" | "ensemble" | "synthesis" | "move" | "team" | "goOn" | "merge" | "film";
  from: string;
  to: string;
  at: number;
  data?: any;
}
/** What films are made with (film.ts): a folder of 3 GB that is set up once. */
export interface FilmTools {
  ready: boolean;
  /** Programs of the system that have to be there first, and the command that installs each. */ missing: { what: string; how: string }[];
  /** It is being set up: which of the steps, and what happens in it. */ busy?: { step: number; of: number; text: string };
  error?: string;
  /** Where the tools are, or will be. */ at: string;
  /** Is the more natural voice there, which is fetched on its own? Left out where it cannot run. */ natural?: boolean;
}
/** The film of a session, as far as it has come. */
export interface Film {
  dir: string;
  /** Which of FILM_STEPS it has reached; one more than there are when it is finished. */ step: number;
  /** The newest film that can be watched. */ film?: { name: string; draft: boolean; at: number; size: number; captions: boolean };
}
export interface Ensemble {
  id: string;
  title: string;
  prompt: string;
  project: string;
  members: string[];
  at: number;
  synthesis?: string;
  winner?: string;
  isolated?: boolean;
}
export type TriggerWhen =
  { type: "time"; at: number } | { type: "quota"; account: string; window: string } | { type: "session"; uid: string };
export type TriggerDo =
  | { type: "send"; uid: string; text: string }
  | { type: "start"; spec: StartSpec }
  | { type: "check"; uid: string; spec: Partial<StartSpec> & { account: string } };
/** Days of the week (0 is Sunday) and a time on the wall clock, "08:30". */
export interface Repeat {
  days: number[];
  time: string;
}
/** One run of a schedule: the session it works in, and how it ended. */
export interface Run {
  at: number;
  uid?: string;
  state: "running" | "done" | "stopped" | "failed";
  text?: string;
}
export interface Trigger {
  id: string;
  when: TriggerWhen;
  do: TriggerDo;
  /** "paused": only schedules that repeat. */ state: "armed" | "fired" | "missed" | "failed" | "cancelled" | "paused";
  at: number;
  firedAt?: number;
  error?: string;
  label: string;
  dueAt?: number | null;
  /** A turn that a limit has ended goes on by itself. */ goOn?: true;
  /** The owner's choice for a long conversation: read all of it again, or go on in a new session (anew.ts decides when this is empty). */
  way?: "here" | "new";
  /** The phone that planned it. */ by?: string;
  /** It comes again and again; `dueAt` is the next time. See repeat.ts. */ repeat?: Repeat;
  last?: Run;
  /** What has happened since the last run: times that were left out, and why it was paused. */ note?: { at: number; text: string };
  /** Failures in a row. */ fails?: number;
  /** The last time that has been dealt with. */ past?: number;
}
export interface StartSpec {
  account: string;
  cwd: string;
  prompt: string;
  images?: Img[];
  model?: string;
  effort?: string;
  access?: Access;
  title?: string;
  worktree?: boolean;
  confirm?: string[];
  addDirs?: string[];
  /** Edit tools are removed (cross-checks, comparisons). */ readOnly?: boolean;
  /** Works on this machine, in a folder there. */ place?: string;
  /** Works for this session, under this short name. */ lead?: string;
  nick?: string;
  /** Talks about this idea. */ idea?: string;
  /** Carries out these ideas, which are several. */ ideas?: string[];
  /** Ephemeral private session: chatbot + web search + one self-cleaning folder, never stored in Baton. */ private?: boolean;
}
export interface Verdict {
  ok: boolean;
  confirm?: { key: string; title: string; text: string }[];
  refuse?: string;
}

export interface Monitor {
  id: string;
  group: string;
  label: string;
  state: "ok" | "warn" | "bad" | "off" | "info";
  value: string;
  detail?: string;
  at?: number | null;
  path?: string;
  link?: string;
  action?: { id: string; label: string };
}
export interface Reserve {
  week: number;
  five: number;
}
/** How Baton looks. A phone takes the accent from here and has a theme of its own. */
export interface Look {
  /** The colour of everything that is alive (ui/look.ts). */ accent: string;
  /** Rows of the list: closer together, or what works with a second line that says what it does. */ rows: "calm" | "compact";
  /** Baton in the menu bar of the Mac. */ bar: boolean;
  /** The field that ⌃⌥⌘Space opens above every other app. */ quick: boolean;
  /** Everything that works stands in the panel above other apps, not only what is kept in view. */ float: boolean;
}
export interface Prefs {
  hibernateMin: number;
  keepAwake: boolean;
  notify: { needs: boolean; done: boolean; external: boolean };
  /** When the phone rings: always, or only when nobody is at the Mac. */ ring: "always" | "away";
  overageBreaker: boolean;
  /** Accounts of an institution that the owner keeps apart from personal work, by id. */ apart: Record<string, boolean>;
  /** Accounts of an institution that Baton may choose by itself, for summaries, History and sorting ideas, by id. */ unasked: Record<
    string,
    boolean
  >;
  /** Turns that a limit has ended go on by themselves after the reset. */ goOn: boolean;
  /** What goes on by itself in a long conversation whose cache has expired does so in a new session, from a hand-over. */ anew: boolean;
  /** Long conversations are summarized while that is cheap: shortly before a limit, and before their cache expires. */ shrink: boolean;
  /** From how many tokens on Claude Code summarizes; 0: as the owner has set it there. */ compactAt: number;
  /** Only the session that holds the research lease may start, stop or change cluster jobs (lease.ts). */ leaseGuard: boolean;
  /** Agents may start other agents, so many at a time. mid: they are told to choose middle models for them. */
  team: { on: boolean; most: number; mid: boolean };
  /** The model that sorts ideas, when the owner has chosen one. */ ideas: { account?: string; model?: string };
  /** Whether conversations about ideas search the web and read these sites without asking (sites.ts). */ ideaWeb: {
    on: boolean;
    sites: string[];
  };
  /** Session History & Suggestions settings (history.ts, suggest.ts). */ history: HistoryPrefs;
  /** Background tasks (Recap, Overview, History, Suggestions, session names): allow non-Claude agents, or pin one account/model. */
  background?: BackgroundPrefs;
  /** Pictures that are made on the owner's PC (pictures/). */ pictures: PicPrefs;
  allowMetered: boolean;
  /** Baton asks GitHub once a day for a newer version. */ newVersions: boolean;
  /** Per account: the share of each window (in %) that agents leave to the owner. */ reserve: Record<string, Reserve>;
  defaults: Record<string, { model?: string; effort?: string; access?: Access }>;
  policyOk: Record<string, boolean>;
  showAutomated: boolean;
  theme: "system" | "light" | "dark";
  look: Look;
  /** Folder that gets a second copy of Baton's own data; empty: none. */ backupTo: string;
  privacy: boolean;
  fontScale: number;
}
export interface UsageRow {
  day: string;
  account: string;
  model: string;
  project: string;
  tokens: number;
  out: number;
  cost: number | null;
  msgs: number;
}
/** Short summary of everything since the owner's last prompt. Never enters the session's own context. */
export interface Recap {
  uid: string;
  state: "busy" | "ok" | "err";
  text?: string;
  error?: string;
  at: number;
  by?: string;
  account?: string;
  /** User message id this summary starts after. */ after?: string;
  /** True when taken while the session was still working or waiting. */ live?: boolean;
}

export type SleepPhase = "awake" | "countdown" | "preparing" | "ready" | "resuming" | "returned";
export type SleepItemState =
  | "watching"
  | "wrapping"
  | "compacting"
  | "closing"
  | "waiting"
  | "ready"
  | "handoff"
  | "external"
  /** Idle, but something of it stands still or ends with the Mac: a command in the background, a timer. */
  | "standby"
  | "resuming"
  | "waiting_machine"
  /** Told to go on; nothing has come from it yet. */
  | "sent"
  | "resumed"
  /** Has gone on, and its turn is over. */
  | "done"
  /** Not told to go on yet, by the owner's wish. */
  | "paused"
  | "error";
export interface SleepItem {
  uid: string;
  title: string;
  account: string;
  state: SleepItemState;
  wasWorking: boolean;
  needsResume: boolean;
  private?: boolean;
  place?: string;
  ctxUsed?: number;
  preTokens?: number;
  postTokens?: number;
  compacted?: boolean;
  since?: number;
  wrapUntil?: number;
  detail?: string;
  /** Commands that it has left running. */ jobs?: string[];
  /** Its own timers that are still to come. */ timers?: { at: number; text: string }[];
}
export interface SleepState {
  phase: SleepPhase;
  leaveAt?: number;
  startedAt?: number;
  readyAt?: number;
  sleptAt?: number;
  wokeAt?: number;
  checkedAt?: number;
  quitAfter?: boolean;
  /** Back within the hour: nothing is summarized. */ short?: boolean;
  online?: boolean;
  items: SleepItem[];
  overdueReminders?: number;
  summary?: string;
}

export interface BackgroundPrefs {
  /** Allow Codex for background tasks (Recap, Overview, History, Suggestions, session names). Codex then reads your sessions, including Claude ones. */ other: boolean;
  /** Optional pinned Claude or Codex account id when `other` is on; unset means automatic (Claude first, then Codex). */ account?: string;
  /** Optional pinned model id for `account`; unset picks by task tier. */ model?: string;
}

export interface HistoryPrefs {
  /** Automatically update a session's History entry after it stays quiet. */ auto: boolean;
  /** Minutes of inactivity before an auto-update runs (default 60). */ quietMin: number;
  /** Consistent Claude model used for History sweeps ("haiku" | "sonnet") on Claude 1 / Claude 2. */ sweepModel: "haiku" | "sonnet";
  /** Consistent Claude model used for Suggestions ("sonnet" | "opus") on Claude 1 / Claude 2. */ suggestModel: "sonnet" | "opus";
  /** Sessions get short names from a model (names.ts); those that the owner has typed stay. */ names: boolean;
}

export type HistoryStatus =
  "done" | "open-next-steps" | "waiting-on-user" | "paused-or-interrupted" | "superseded" | "idea-started" | "idea-unstarted" | "one-off";

export interface HistoryEntry {
  uid: string;
  title: string;
  account: string;
  model: string;
  project: string;
  cwd: string;
  created: number;
  updated: number;
  summarizedAt: number;
  itemsCount: number;
  turns: number;
  ctxUsed: number;
  status: HistoryStatus;
  pinned?: boolean;
  archived?: boolean;
  idea?: string;
  flags?: string[];
  links?: string[];
  helpers?: string[];
  commits?: string[];
  resolves?: string[];
  done: string;
  open: string;
  /** What waits for the owner, one action each. Missing in entries from before 28 Dec 2026. */ asks?: HistoryAsk[];
  by: string;
}
export interface HistoryAsk {
  do: string;
  /** "2026-12-30" or "2026-12-30T09:00" (asks.ts). */ due?: string;
}
/** The picture of all recent sessions (overview.ts). */
export interface Overview {
  state: "idle" | "busy" | "err";
  /** One paragraph. */ text: string;
  /** The sessions it draws on. */ uids: string[];
  /** When the text was last written. */ at?: number;
  /** When somebody last looked whether there is something new. */ checked?: number;
  by?: string;
  error?: string;
}
/** One line of what waits for the owner (todo.ts). */
export interface TodoLine {
  id: string;
  /** request: an agent stands still until it is answered. question: its last answer ended with one. open: from the History. stuck: it could not go
   * on after a pause. next, idea: the owner has put it here, from the suggestions or from the ideas. */
  kind: "request" | "question" | "open" | "stuck" | "next" | "idea";
  text: string;
  at: number;
  /** "2026-12-30" or "2026-12-30T09:00" (asks.ts). */ due?: string;
  uid?: string;
  /** The entry of the owner's ideas. */ idea?: string;
  suggestion?: ContinueSuggestion | FreshSuggestion;
  /** Only a sentence out of an older History entry. */ rough?: true;
  /** The last answer of its session ends with a question that can be answered where the line stands (asks.ts): the end of that answer as it was
   * written, with the whole question in it. cut: more stands before it. one: one word answers it. Also on the lines that the History has
   * written for such a session. Missing when its agent works again or has said more since, and for sessions in a terminal. */
  ask?: { end: string; cut?: true; one?: true };
}

export interface HistoryState {
  running: boolean;
  mode?: "auto" | "manual" | "catchup";
  done: number;
  total: number;
  current?: string;
  count: number;
  stale: number;
  lastAt?: number;
  error?: string;
  path?: string;
}

export type SuggestScope = "all" | "30d" | "7d";
export type SuggestAction = "send" | "handoff" | "merge" | "idea";

/** What became of a suggestion that is not on the list any more. */
export const SUGGEST_ENDS = ["dismissed", "started", "saved", "todo"] as const;
export type SuggestEnd = (typeof SUGGEST_ENDS)[number];

export interface ContinueSuggestion {
  id: string;
  title: string;
  action: SuggestAction;
  uids: string[];
  ideaId?: string;
  why: string;
  verified?: string;
  /** When it was suggested. The list grows, so each one has its own. */ at?: number;
  /** The field it belongs to: "report defence". */ area?: string;
  /** Its session has gone on since, so it may be out of date. Worked out when it is shown. */ moved?: boolean;
  /** Class of model, effort and why, in the form of takes.ts. */ takes?: string;
  cwd: string;
  prompt: string;
}

export interface FreshSuggestion {
  id: string;
  title: string;
  kind: string;
  why: string;
  basedOn: string[];
  at?: number;
  area?: string;
  /** What backs it, checked by the core: how many separate pieces of work showed the need and when the last one was, or what the owner has said. */
  backed?: { times: number; last: number; quote?: string; quoteAt?: number };
  /** Class of model, effort and why, in the form of takes.ts. */ takes?: string;
  cwd: string;
  prompt: string;
}

export interface SuggestState {
  state: "idle" | "catchup" | "thinking" | "verifying" | "ok" | "err";
  scope: SuggestScope;
  phaseText?: string;
  at?: number;
  by?: string;
  account?: string;
  historyCount?: number;
  checksRun?: number;
  /** How many the last run has put on the list. */ added?: number;
  continue: ContinueSuggestion[];
  fresh: FreshSuggestion[];
  error?: string;
}

export interface HostInfo {
  /** What it runs on. A core from before the Linux version does not say. */ os?: "mac" | "linux";
  name: string;
  remote: boolean;
  fallback: boolean;
  /** "Full Disk Access" of that Mac. */ disk: "on" | "off" | null;
}
export interface BrowseEntry {
  name: string;
  path: string;
  isDir: boolean;
  size: number;
  mtime: number;
  mode: "open" | "reveal";
}
export interface BrowseDir {
  path: string;
  parent: string | null;
  entries: BrowseEntry[];
}
/** What tells two builds with the same version apart. scripts/build.sh writes it into the app and into the core. */
export interface Build {
  version: string;
  /** When it was built. */ built: number;
  /** Unknown for builds from before 28 Dec 2026, and without Git. */ commit?: string;
  /** It also has something that was not committed. */ dirty?: boolean;
  /** A finished one from the releases on GitHub. Only such a one looks for newer versions (releases.ts). */ release?: boolean;
}
/** An agent on the page for somebody who has just begun (first.ts). */
export interface FirstAgent {
  id: string;
  /** none: its program is not there. out: it is, and nobody is signed in. */ state: "none" | "out" | "ready";
  /** The command with which its maker installs it. */ how: string;
  page: string;
  /** What one needs to use it. */ plan: string;
  /** Names of the API keys that the shell has for it. */ keys: string[];
}
/** Newer versions on GitHub, for a Baton that was installed from there. */
export interface Release {
  /** This Baton comes from a release. */ on: boolean;
  /** none: this is the newest. ready: installed, and begins with the next start (Linux). */
  state: "none" | "new" | "loading" | "waiting" | "installing" | "ready" | "failed";
  version?: string;
  /** What is new in it, as Markdown. */ notes?: string;
  url?: string;
  why?: string;
  /** When GitHub was asked last. */ at?: number;
  /** command: a package of the system, so the person installs it in a terminal, with `line`. */ how: "here" | "command";
  line: string;
  /** It is looked for once a day. */ look?: boolean;
}
/** An install.sh that waits until no agent works, or that replaces the app now (updates.ts). */
export interface Installer {
  id: string;
  pid: number;
  /** When that process began, as `ps` says it. */ start: string;
  since: number;
  state: "waiting" | "installing";
  app: string;
  build: Build;
  older: boolean;
}
export interface Updates {
  /** The core that answers. */ running: Build;
  installed: Build | null;
  /** The newest finished build that has all that the installed one has, and more. */ ready: { app: string; build: Build } | null;
  installer: Installer | null;
  /** Installers of a checkout that does not know the others. */ strangers: { pid: number; folder: string }[];
  /** What an installer waits for: agents that work, timers of agents, pictures and terminals. */
  holds: { uid?: string; what: string; at?: number }[];
}
/** Local duplicate-task match returned when starting a new non-private session (duplicate.ts). */
export interface DuplicateMatch {
  uid: string;
  title: string;
  account: string;
  project: string;
  status: Status;
  historyStatus?: HistoryStatus;
  updated: number;
  ctxUsed: number;
  coldLarge: boolean;
  score: number;
  confidence: "high" | "medium";
  folderRel: "same" | "related" | "different";
  reason: string;
  sharedTerms: string[];
  recommendedAction: "open" | "handoff";
}
