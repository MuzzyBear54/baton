// Suggestions & unified Session History sheet + Settings section.
// Suggestions runs catch-up + a 2-turn verified pass over History.md and adds up to 3 to continue and up to 3 new ones.
// The list grows from the top until the owner starts or deletes what is on it.
import { useEffect, useMemo, useState } from "preact/hooks";
import type { ContinueSuggestion, FreshSuggestion, HistoryEntry, SuggestScope } from "../core/types.ts";
import { Badge, Btn, Info, Menu, Seg, Toggle } from "./bits.tsx";
import { Sheet } from "./Dialogs.tsx";
import { ago, plural, project, tilde } from "./format.ts";
import { Icon } from "./icons.tsx";
import { TakesLine } from "./Takes.tsx";
import {
  acc,
  accounts,
  act,
  caps,
  dismissSuggestion,
  go,
  guarded,
  historyState,
  isPhone,
  mayAct,
  modal,
  prefs,
  revealPathOnMac,
  rpc,
  sessions,
  suggestState,
  toast,
} from "./store.ts";

const STATUS_LABEL: Record<string, string> = {
  done: "Done",
  "open-next-steps": "Open",
  "waiting-on-user": "Waiting",
  "paused-or-interrupted": "Paused",
  superseded: "Superseded",
  "idea-started": "Idea started",
  "idea-unstarted": "Open idea",
  "one-off": "One-off",
};
const OPEN_STATUSES = new Set(["open-next-steps", "waiting-on-user", "paused-or-interrupted", "idea-unstarted"]);

const fmtDay = (ms: number) => {
  if (!ms) return "";
  const d = new Date(ms);
  return `${d.toLocaleDateString("en-GB", { day: "numeric", month: "short" })} ${d.toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" })}`;
};

function SourceChips({ uids }: { uids: string[] }) {
  if (!uids.length) return null;
  return (
    <div class="sg-refs">
      {uids.map((uid) => {
        const s = sessions.value.get(uid);
        return (
          <button
            type="button"
            class="sg-ref"
            key={uid}
            title={s ? `${s.title} (${project(s.project)})` : uid}
            onClick={() => {
              if (!s) return;
              modal.value = null;
              go({ v: "session", uid });
            }}
          >
            {s && <Badge a={s.account} />}
            <span dir="auto">{s?.title || uid}</span>
          </button>
        );
      })}
    </div>
  );
}

const ACTION_LABEL: Record<ContinueSuggestion["action"], string> = {
  send: "Continue in session",
  handoff: "New with Handoff",
  merge: "Merge sessions",
  idea: "Start open idea",
};

/** Begins what was suggested, here or later from the to-do list. Only what is sent right away is done at once; the rest opens its sheet. */
export async function startSuggestion(item: ContinueSuggestion | FreshSuggestion, prompt = item.prompt) {
  const more = { takes: item.takes, suggestionId: item.id };
  if (!("action" in item)) return void (modal.value = { m: "new", prompt, cwd: item.cwd, ...more });
  const [uid] = item.uids;
  if (item.action === "idea" && item.ideaId) return void (modal.value = { m: "push", ids: [item.ideaId], ...more });
  if (item.action === "merge" && item.uids.length >= 2)
    return void (modal.value = { m: "join", uids: item.uids, instruction: prompt, ...more });
  if (item.action === "handoff" && uid) return void (modal.value = { m: "handoff", uid, instruction: prompt, ...more });
  if (item.action !== "send" || !uid) return;
  try {
    if ((await guarded((confirm) => rpc("send", { uid, text: prompt, confirm }))) === undefined) return;
    dismissSuggestion(item.id);
    modal.value = null;
    go({ v: "session", uid });
  } catch (e: any) {
    toast(e.message || "Could not send prompt", "error");
  }
}
/** Moves a suggestion to the to-do list. */
const Later = ({ id }: { id: string }) =>
  mayAct.value && !isPhone ? (
    <Btn
      sm
      kind="quiet"
      icon="todo"
      title="Put on the to-do list"
      onClick={() => act(rpc("todoPush", { suggestion: id }), "On the to-do list")}
    >
      To do
    </Btn>
  ) : null;

/** Of the last run, when there are others from before. */
const New = ({ at }: { at?: number }) => {
  const s = suggestState.value,
    all = [...s.continue, ...s.fresh].map((c) => c.at || 0),
    last = Math.max(...all);
  return at && at === last && all.some((t) => t < last) ? <span class="sg-tag sg-new">New</span> : null;
};
const day = (ms: number) => new Date(ms).toLocaleDateString("en-GB", { day: "numeric", month: "short" });

function ContinueCard({ item }: { item: ContinueSuggestion }) {
  const [prompt, setPrompt] = useState(item.prompt),
    [edit, setEdit] = useState(false),
    [busy, setBusy] = useState(false);

  const run = async () => {
    if (busy) return;
    setBusy(true);
    await startSuggestion(item, prompt);
    setBusy(false);
  };

  return (
    <div class="sg-card">
      <div class="sg-head">
        <b dir="auto">{item.title}</b>
        <div class="row">
          <New at={item.at} />
          <span class={`sg-tag sg-a-${item.action}`}>{ACTION_LABEL[item.action]}</span>
          {mayAct.value && (
            <Btn
              sm
              kind="quiet"
              icon="x"
              title="Delete, and do not suggest it again"
              onClick={() => dismissSuggestion(item.id, "dismissed")}
            />
          )}
        </div>
      </div>
      <p class="sg-why" dir="auto">
        {item.why}
      </p>
      {item.takes && (
        <p class="sg-takes">
          <TakesLine v={item.takes} />
        </p>
      )}
      {item.verified && (
        <small class="sg-ver">
          <Icon n="check" s={12} /> {item.verified}
        </small>
      )}
      {item.moved && (
        <small class="sg-moved">
          <Icon n="clock" s={12} /> This session has gone on since. Look there before you start.
        </small>
      )}
      <SourceChips uids={item.uids} />
      {edit && (
        <textarea
          class="field sg-edit"
          rows={4}
          dir="auto"
          value={prompt}
          onInput={(e) => setPrompt((e.target as HTMLTextAreaElement).value)}
        />
      )}
      <div class="sg-acts">
        {mayAct.value && (
          <Btn sm kind="solid" icon="play" busy={busy} onClick={run}>
            {item.action === "send"
              ? "Send prompt"
              : item.action === "handoff"
                ? "Open handoff"
                : item.action === "merge"
                  ? "Merge & start"
                  : "Start idea"}
          </Btn>
        )}
        <Later id={item.id} />
        <Btn sm kind="quiet" icon="edit" onClick={() => setEdit(!edit)}>
          {edit ? "Hide prompt" : "Prompt"}
        </Btn>
      </div>
    </div>
  );
}

function FreshCard({ item }: { item: FreshSuggestion }) {
  const [prompt, setPrompt] = useState(item.prompt),
    [edit, setEdit] = useState(false),
    [saved, setSaved] = useState(false);

  const start = () => startSuggestion(item, prompt);
  const saveIdea = async () => {
    const r = await act(rpc("ideaPour", { text: `${item.title}\n\n${item.why}\n\n${prompt}` }), "Saved to Ideas");
    if (r !== undefined) {
      setSaved(true);
      dismissSuggestion(item.id, "saved");
    }
  };

  return (
    <div class="sg-card">
      <div class="sg-head">
        <b dir="auto">{item.title}</b>
        <div class="row">
          <New at={item.at} />
          <span class="sg-tag">{item.area || item.kind}</span>
          {mayAct.value && (
            <Btn
              sm
              kind="quiet"
              icon="x"
              title="Delete, and do not suggest it again"
              onClick={() => dismissSuggestion(item.id, "dismissed")}
            />
          )}
        </div>
      </div>
      <p class="sg-why" dir="auto">
        {item.why}
      </p>
      {item.takes && (
        <p class="sg-takes">
          <TakesLine v={item.takes} />
        </p>
      )}
      {item.backed && (
        <small class="sg-back" dir="auto">
          {item.backed.quote
            ? `You wrote${item.backed.quoteAt ? ` on ${day(item.backed.quoteAt)}` : ""}: “${item.backed.quote}”`
            : `Came up in ${item.backed.times} separate pieces of work, last on ${day(item.backed.last)}`}
        </small>
      )}
      <SourceChips uids={item.basedOn} />
      {edit && (
        <textarea
          class="field sg-edit"
          rows={4}
          dir="auto"
          value={prompt}
          onInput={(e) => setPrompt((e.target as HTMLTextAreaElement).value)}
        />
      )}
      <div class="sg-acts">
        {mayAct.value && (
          <Btn sm kind="solid" icon="plus" onClick={start}>
            Start session
          </Btn>
        )}
        {mayAct.value && (
          <Btn sm kind="quiet" icon="ideas" disabled={saved} onClick={saveIdea}>
            {saved ? "Saved" : "Save idea"}
          </Btn>
        )}
        <Later id={item.id} />
        <Btn sm kind="quiet" icon="edit" onClick={() => setEdit(!edit)}>
          {edit ? "Hide prompt" : "Prompt"}
        </Btn>
      </div>
    </div>
  );
}

export function SuggestSheet({ tab: initTab = "suggest" }: { tab?: "suggest" | "history" }) {
  const [tab, setTab] = useState<"suggest" | "history">(initTab),
    [scope, setScope] = useState<SuggestScope>(suggestState.value.scope || "all"),
    [entries, setEntries] = useState<HistoryEntry[]>([]),
    [loadingEntries, setLoadingEntries] = useState(false),
    [q, setQ] = useState(""),
    [stFilter, setStFilter] = useState<"all" | "open" | "done" | "ideas">("all"),
    [refreshingUid, setRefreshingUid] = useState<string | null>(null);

  const hs = historyState.value,
    sg = suggestState.value,
    sgBusy = sg.state === "catchup" || sg.state === "thinking" || sg.state === "verifying";

  const loadEntries = async () => {
    setLoadingEntries(true);
    try {
      const l = await rpc<HistoryEntry[]>("historyList", { limit: 250 });
      setEntries(l || []);
    } catch {}
    setLoadingEntries(false);
  };

  useEffect(() => {
    rpc("historyState")
      .then((s) => s && (historyState.value = s))
      .catch(() => {});
    rpc("suggestState")
      .then((s) => s && (suggestState.value = s))
      .catch(() => {});
  }, []);

  useEffect(() => {
    if (tab === "history") loadEntries();
  }, [tab, hs.count, hs.lastAt]);

  const filtered = useMemo(() => {
    const words = q.toLowerCase().split(/\s+/).filter(Boolean);
    return entries.filter((e) => {
      if (stFilter === "open" && !OPEN_STATUSES.has(e.status)) return false;
      if (stFilter === "done" && e.status !== "done" && e.status !== "superseded") return false;
      if (stFilter === "ideas" && !e.idea && e.status !== "idea-started" && e.status !== "idea-unstarted") return false;
      if (!words.length) return true;
      const hay =
        `${e.title} ${sessions.value.get(e.uid)?.title || ""} ${e.project} ${e.done} ${e.open} ${(e.commits || []).join(" ")}`.toLowerCase();
      return words.every((w) => hay.includes(w));
    });
  }, [entries, q, stFilter]);

  const runSuggest = () => act(rpc("suggestRun", { scope }));
  const runHistory = () => act(rpc("historyUpdate"));
  const stopHistory = () => act(rpc("historyStop"));

  return (
    <Sheet
      wide
      title="Suggestions & History"
      sub={tab === "suggest" ? "What to go on with, and what could be new" : "What was done in every session, and where it stopped"}
      foot={
        <>
          {!isPhone && hs.path && (
            <Btn sm kind="quiet" icon="ext" onClick={() => revealPathOnMac(hs.path!)}>
              Show HISTORY.md
            </Btn>
          )}
          <span class="sp" />
          <Btn onClick={() => (modal.value = null)}>Close</Btn>
        </>
      }
    >
      <div class="sg-top">
        <Seg
          value={tab}
          options={[
            ["suggest", "Suggestions"],
            ["history", `History (${hs.count})`],
          ]}
          on={(v) => setTab(v as "suggest" | "history")}
        />
        {tab === "suggest" && (
          <Seg
            value={scope}
            options={[
              ["all", "All"],
              ["30d", "30d"],
              ["7d", "7d"],
            ]}
            on={(v) => setScope(v as SuggestScope)}
          />
        )}
        <div class="sg-top-r">
          {mayAct.value &&
            (hs.running ? (
              <Btn sm kind="quiet" icon="stop" onClick={stopHistory}>
                Stop ({hs.done}/{hs.total})
              </Btn>
            ) : (
              <Btn sm kind="quiet" icon="refresh" disabled={sgBusy} onClick={runHistory}>
                {hs.stale > 0 ? `Update History (${hs.stale})` : "Update History"}
              </Btn>
            ))}
          {tab === "suggest" && mayAct.value && (
            <Btn sm kind="solid" icon="spark" busy={sgBusy} disabled={hs.running} onClick={runSuggest}>
              {sg.continue.length + sg.fresh.length || sg.state === "ok" ? "Refresh" : "Suggest"}
            </Btn>
          )}
        </div>
      </div>

      {hs.running && (
        <div class="hs-prog">
          <span class="spin" />
          <span>
            Updating History ({hs.done}/{hs.total}){hs.current ? ` · ${hs.current}` : ""}
          </span>
        </div>
      )}

      {tab === "suggest" && (
        <div class="sg-body">
          {sgBusy && (
            <div class="hs-prog">
              <span class="spin" />
              <span>{sg.phaseText || "Thinking…"}</span>
            </div>
          )}
          {sg.state === "err" && sg.error && (
            <div class="limit">
              <Icon n="warn" s={15} />
              <span>{sg.error}</span>
            </div>
          )}
          {sg.state === "ok" && sg.added === 0 && (
            <div class="sg-none">
              Nothing new this time. Baton has asked for more, and leaves out what you have seen and ideas without anything in your sessions
              to back them.
            </div>
          )}
          {sg.state === "idle" && !sg.continue.length && !sg.fresh.length && (
            <div class="sg-empty">
              <Icon n="spark" s={22} />
              <b>What comes next?</b>
              <p>
                An agent reads what is open in your sessions. It proposes up to three to go on with, and up to three new ideas. Each refresh
                adds others.
              </p>
              {hs.count === 0 && hs.stale > 0 && (
                <p class="quiet">
                  {plural(hs.stale, "session")} {hs.stale === 1 ? "is" : "are"} not in the history yet. <b>Suggest</b> reads the newest, and{" "}
                  <b>Update History</b> all of them.
                </p>
              )}
            </div>
          )}
          {(sg.continue.length > 0 || sg.fresh.length > 0) && (
            <>
              {sg.at && (
                <div class="sg-meta">
                  {[
                    sg.by,
                    sg.historyCount ? `${sg.historyCount} entries` : "",
                    sg.checksRun ? `${sg.checksRun} verified` : "",
                    ago(sg.at) === "now" ? "just now" : `${ago(sg.at)} ago`,
                  ]
                    .filter(Boolean)
                    .join(" · ")}
                </div>
              )}
              {sg.continue.length > 0 && (
                <div class="sg-sec">
                  <h3>Continue or resume</h3>
                  {sg.continue.map((c) => (
                    <ContinueCard key={c.id} item={c} />
                  ))}
                </div>
              )}
              {sg.fresh.length > 0 && (
                <div class="sg-sec">
                  <h3>Something new</h3>
                  {sg.fresh.map((f) => (
                    <FreshCard key={f.id} item={f} />
                  ))}
                </div>
              )}
            </>
          )}
        </div>
      )}

      {tab === "history" && (
        <div class="hs-body">
          {hs.error && (
            <div class="limit">
              <Icon n="warn" s={15} />
              <span>{hs.error}</span>
            </div>
          )}
          <div class="hs-filt">
            <input
              class="field"
              value={q}
              placeholder="Filter History by title, project, commit, or open thread…"
              onInput={(e) => setQ((e.target as HTMLInputElement).value)}
            />
            <Seg
              value={stFilter}
              options={[
                ["all", "All"],
                ["open", "Open"],
                ["done", "Done"],
                ["ideas", "Ideas"],
              ]}
              on={(v) => setStFilter(v as any)}
            />
          </div>
          {loadingEntries && !entries.length ? (
            <div class="hs-prog">
              <span class="spin" />
              <span>Loading History…</span>
            </div>
          ) : !filtered.length ? (
            <p class="quiet hs-none">
              {entries.length ? "No History entries match this filter." : "No History entries yet. Click Update History to build the log."}
            </p>
          ) : (
            <div class="hs-list">
              {filtered.map((e) => (
                <div class="hs-item" key={e.uid}>
                  <div class="hs-head">
                    <Badge a={e.account} />
                    <button
                      type="button"
                      class="hs-title"
                      onClick={() => {
                        if (!sessions.value.has(e.uid)) return;
                        modal.value = null;
                        go({ v: "session", uid: e.uid });
                      }}
                    >
                      <b dir="auto">{e.title}</b>
                      <small>
                        {fmtDay(e.created)} – {fmtDay(e.updated)} · {tilde(e.project || e.cwd)}
                      </small>
                    </button>
                    <span class={`hs-st hs-st-${OPEN_STATUSES.has(e.status) ? "open" : e.status === "done" ? "done" : "muted"}`}>
                      {STATUS_LABEL[e.status] || e.status}
                    </span>
                    {mayAct.value && sessions.value.has(e.uid) && (
                      <Btn
                        sm
                        kind="quiet"
                        icon="refresh"
                        title="Refresh this entry"
                        busy={refreshingUid === e.uid}
                        onClick={async () => {
                          setRefreshingUid(e.uid);
                          await act(rpc("historyRefreshOne", { uid: e.uid }));
                          setRefreshingUid(null);
                          loadEntries();
                        }}
                      />
                    )}
                  </div>
                  <p class="hs-line" dir="auto">
                    <b>Done:</b> {e.done}
                  </p>
                  <p class="hs-line hs-open" dir="auto">
                    <b>Left off:</b> {e.open}
                  </p>
                </div>
              ))}
            </div>
          )}
        </div>
      )}
    </Sheet>
  );
}

/** Settings section allowing non-Claude agents for background tasks (Recap, Overview, History, Suggestions, session names). */
export function BackgroundSettings() {
  const p = prefs.value!,
    bg = p.background || { other: false },
    set = (x: Partial<typeof bg>) => act(rpc("prefs", { background: x })),
    eligible = accounts.value.filter(
      (a) =>
        a.enabled &&
        a.installed &&
        ["claude", "codex"].includes(a.provider) &&
        a.group === "personal" &&
        (!a.seat || !!p.unasked?.[a.id]),
    ),
    picked = bg.account ? acc(bg.account) : undefined,
    modelName =
      picked && bg.model ? caps.value[picked.id]?.models.find((m) => m.id === bg.model)?.name || bg.model : undefined,
    label = bg.account
      ? picked
        ? `${picked.label}${modelName ? `, ${modelName}` : " (auto model)"}`
        : bg.account
      : "Automatic";

  useEffect(() => {
    if (!bg.other) return;
    for (const a of eligible) {
      if (!caps.value[a.id]?.models?.length) rpc("caps", { account: a.id }).catch(() => {});
    }
  }, [bg.other]);

  return (
    <section>
      <h2>
        Background tasks
        <Info>
          Applies to session summaries (Recap), Overview, History, Suggestions, and automatic session names. Ideas has its own selector
          above. Off keeps these tasks on Claude only; on allows Codex when no Claude account is available, or lets you pin a Claude or
          Codex account and model. When enabled, Codex gets to read your sessions, including Claude ones.
        </Info>
      </h2>
      <Toggle
        label="Allow Codex for background tasks"
        sub="Use Codex when no Claude account is available, or choose one below. Codex then gets to read your sessions, including Claude ones"
        on={!!bg.other}
        set={(v) => set({ ...bg, other: v })}
      />
      {bg.other && (
        <div class="toggle">
          <span>
            <b>Agent for background tasks</b>
            <small>
              Automatic prefers Claude, then Codex (soonest-expiring quota first). Only Claude and Codex are allowed; institutional accounts
              still need permission under Safety.
            </small>
          </span>
          <Menu
            button={
              <button type="button" class="chip big">
                {label}
                <Icon n="down" s={10} />
              </button>
            }
            items={() => [
              {
                label: "Automatic",
                sub: "Claude first, then Codex",
                on: !bg.account,
                run: () => set({ other: true }),
              },
              ...eligible.flatMap((a) => {
                const l = (caps.value[a.id]?.models || []).filter((m) => !m.metered && !(a.provider === "claude" && m.id === "default"));
                return [
                  { label: a.label, head: true },
                  {
                    label: "Auto model",
                    sub: "Matches task tier",
                    on: bg.account === a.id && !bg.model,
                    run: () => set({ other: true, account: a.id }),
                  },
                  ...l.map((m) => ({
                    label: m.name,
                    on: bg.account === a.id && bg.model === m.id,
                    run: () => set({ other: true, account: a.id, model: m.id }),
                  })),
                ];
              }),
            ]}
          />
        </div>
      )}
    </section>
  );
}

/** Settings section for History auto-updates and consistent Claude model choices. */
export function HistorySettings() {
  const p = prefs.value!,
    hp = p.history || { auto: true, quietMin: 60, sweepModel: "sonnet", suggestModel: "sonnet", names: true },
    other = !!p.background?.other,
    hs = historyState.value,
    set = (x: Partial<typeof hp>) => act(rpc("prefs", { history: { ...hp, ...x } }));

  return (
    <section>
      <h2>
        History &amp; Suggestions
        <Info>
          Keeps one unified HISTORY.md log of past sessions (used by Suggestions and available to agents through Baton's history tool).
          Uses the same Claude model by default, on whichever subscription's quota expires first. Claude Work takes part only if you allow
          that under Safety.
        </Info>
      </h2>
      <Toggle
        label="Auto-update History when sessions go quiet"
        sub="Rewrites a session's entry after 1 hour without activity (or shortly before cache expiry for ≥ 200k sessions, then compacts them while warm)"
        on={hp.auto}
        set={(v) => set({ auto: v })}
      />
      <Toggle
        label="Name sessions by what they are about"
        sub="A short name from the first message, and a better one with the History when it is needed. Names that you type yourself stay"
        on={hp.names !== false}
        set={(v) => set({ names: v })}
      />
      <div class="toggle">
        <span>
          <b>Model for History sweeps</b>
          <small>
            {other
              ? "Used for Claude accounts; other agents match this tier unless a model is pinned above"
              : "Consistent across Claude 1 & Claude 2 (soonest-expiring quota first)"}
          </small>
        </span>
        <Seg
          value={hp.sweepModel}
          options={[
            ["haiku", "Haiku"],
            ["sonnet", "Sonnet"],
          ]}
          on={(v) => set({ sweepModel: v as "haiku" | "sonnet" })}
        />
      </div>
      <div class="toggle">
        <span>
          <b>Model for Suggestions</b>
          <small>
            {other
              ? "Used for Claude accounts; other agents match this tier unless a model is pinned above"
              : "Reads History and verifies top candidates across Claude 1 & Claude 2"}
          </small>
        </span>
        <Seg
          value={hp.suggestModel}
          options={[
            ["sonnet", "Sonnet"],
            ["opus", "Opus"],
          ]}
          on={(v) => set({ suggestModel: v as "sonnet" | "opus" })}
        />
      </div>
      <div class="toggle">
        <span>
          <b>{hs.count} sessions in History</b>
          <small>
            {hs.stale > 0 ? `${hs.stale} waiting for update` : "Up to date"}
            {hs.lastAt ? ` · last updated ${ago(hs.lastAt) === "now" ? "just now" : `${ago(hs.lastAt)} ago`}` : ""}
          </small>
        </span>
        <div class="row">
          {hs.path && (
            <Btn sm kind="quiet" icon="ext" onClick={() => revealPathOnMac(hs.path!)}>
              Show file
            </Btn>
          )}
          <Btn sm onClick={() => (modal.value = { m: "suggest", tab: "history" })}>
            Open History
          </Btn>
        </div>
      </div>
    </section>
  );
}
