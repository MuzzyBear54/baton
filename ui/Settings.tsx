// Everything the owner can set, in groups with a list of them at the side.
import { useEffect, useRef, useState } from "preact/hooks";
import type { Look, Reserve } from "../core/types.ts";
import { Backup } from "./Backup.tsx";
import { Badge, Btn, Info, Notices, Seg, Toggle } from "./bits.tsx";
import { Deleted } from "./Bin.tsx";
import { ModelPick } from "./Composer.tsx";
import { plural, tilde } from "./format.ts";
import { BackgroundSettings, HistorySettings } from "./History.tsx";
import { Icon } from "./icons.tsx";
import { IdeaModel } from "./Ideas.tsx";
import { archived, showAway } from "./list.ts";
import { LocalModels } from "./Local.tsx";
import { ACCENTS, moves } from "./look.ts";
import { Page } from "./Pages.tsx";
import { PhoneAccess } from "./PhoneAccess.tsx";
import { PictureSettings } from "./PictureSettings.tsx";
import { SavedPrompts } from "./Prompts.tsx";
import { RemoteHostSettings } from "./RemoteHost.tsx";
import {
  accounts,
  newVersion,
  act,
  commands,
  disk,
  hostInfo,
  isMacApp,
  isNative,
  nativeCall,
  isRemote,
  lease,
  look,
  modal,
  openDiskSettings,
  prefs,
  rpc,
  settingsAt,
} from "./store.ts";
import { Updates } from "./Updates.tsx";

export const GROUPS: [id: string, icon: string, title: string, words: string, about: string][] = [
  [
    "agents",
    "agent",
    "Agents",
    "new sessions model effort permission sleep start limits conversation full disk local models",
    "What new sessions start with, when agents sleep, how many may work at once, and your own models.",
  ],
  [
    "safety",
    "shield",
    "Safety",
    "paid overage pay per token research lead keep reserve",
    "What must not cost money, and how much of a quota is kept for you.",
  ],
  [
    "look",
    "brush",
    "Appearance",
    "theme dark light accent colour color text size rows menu bar quick entry keep in view above other apps float",
    "Light and dark, the accent, how close the rows stand, what stands outside the window.",
  ],
  ["notify", "bell", "Notifications", "needs me finished ring phone hide message text", "When you are told, and where."],
  [
    "tools",
    "spark",
    "Tools",
    "pictures comfyui ideas look up web sites background codex antigravity opencode non-claude recap overview history suggestions saved prompts",
    "Pictures on your PC, who sorts your ideas and what they may look up, background tasks, session history, saved prompts.",
  ],
  ["devices", "phone", "Devices", "iphone pair other mac tailscale remote", "Your iPhone, and a Mac that is always on."],
  ["data", "archive", "Data", "backup archive deleted version build commit update install", "Backups, the archive, and what was deleted."],
];
const set = (x: any) => act(rpc("prefs", x));

/** Agents that could sign in with an API key of the owner's shell. Without such a key there is nothing to choose. */
function OwnKeys() {
  const [names, put] = useState<Record<string, string[]>>({});
  useEffect(() => void rpc("keys").then(put, () => {}), []); // another Mac with an older version does not know this
  return (
    <>
      {accounts.value
        .filter((a) => a.ownKey || names[a.id]?.length)
        .map((a) => (
          <Toggle
            key={a.id}
            label={`${a.label} uses the API key of my shell`}
            sub={
              a.ownKey && !names[a.id]?.length
                ? "Your shell has none at the moment"
                : `${(names[a.id] || []).join(", ")}. On: each request is billed to that key, and nothing that starts by itself uses it. Off: ${a.label} goes by its own sign-in, for example your subscription. Counts for sessions that start from now on`
            }
            on={!!a.ownKey}
            set={(v) => act(rpc("account", { id: a.id, set: { ownKey: v } }))}
          />
        ))}
    </>
  );
}

/** What the page shows at the top, for the list at the side. */
function useWhere(): [at: string, go: (id: string) => void, box: any] {
  const [at, put] = useState(GROUPS[0][0]),
    box = useRef<HTMLDivElement>(null),
    /** The one that was clicked stays marked until the page has come to rest, also when it is too short to reach the top. */ held =
      useRef(0);
  const go = (id: string, still?: boolean) => {
    const e = box.current?.querySelector(`#set-${id}`);
    if (!e) return;
    held.current = Date.now() + 700;
    put(id);
    const behavior = still || !moves() ? "auto" : "smooth";
    // The first one begins below the title of the page.
    if (id === GROUPS[0][0]) e.closest(".page")?.scrollTo({ top: 0, behavior });
    else e.scrollIntoView({ block: "start", behavior });
  };
  useEffect(() => {
    const page = box.current?.closest<HTMLElement>(".page");
    if (!page) return;
    const f = () => {
      if (Date.now() < held.current) return;
      const top = page.getBoundingClientRect().top + 110;
      let last = GROUPS[0][0];
      for (const [id] of GROUPS) if ((box.current?.querySelector(`#set-${id}`)?.getBoundingClientRect().top ?? 1e9) <= top) last = id;
      put(page.scrollTop + page.clientHeight >= page.scrollHeight - 4 ? GROUPS.at(-1)![0] : last);
    };
    page.addEventListener("scroll", f, { passive: true });
    return () => page.removeEventListener("scroll", f);
  }, []);
  // Asked for from somewhere else, for example by the search.
  useEffect(() => {
    if (!settingsAt.value) return;
    go(settingsAt.value, true);
    settingsAt.value = "";
  }, [settingsAt.value]);
  return [at, go, box];
}
export function Settings() {
  const p = prefs.value!,
    [at, to, box] = useWhere();
  const ord = accounts.value.map((a) => a.id),
    move = (i: number, d: number) => {
      const o = ord.slice();
      [o[i], o[i + d]] = [o[i + d], o[i]];
      act(rpc("account", { id: ord[i], set: {}, order: o }));
    };
  const parts: Record<string, any> = {
    agents: (
      <>
        <section>
          <h2>
            New sessions
            <Info>
              The model, effort and permission level a new session starts with. Each agent keeps its own login; Baton never sees it.
            </Info>
          </h2>
          {accounts.value.map((a, i) => {
            const d = p.defaults[a.id] || {};
            return (
              <div class="acc">
                <Badge a={a.id} />
                <div class="acc-t" title={a.policy?.note || tilde(a.configDir || (a.provider === "claude" ? "~/.claude" : a.bin))}>
                  <b>{a.label}</b>
                  {!a.installed && <small class="quiet">{a.provider === "local" ? " no models yet" : " not installed"}</small>}
                </div>
                {a.installed && a.enabled && (
                  <div class="row">
                    <ModelPick
                      up={false}
                      account={a.id}
                      model={d.model || ""}
                      effort={d.effort || ""}
                      access={d.access || "ask"}
                      set={(x) => set({ defaults: { ...p.defaults, [a.id]: { ...d, ...x } } })}
                    />
                  </div>
                )}
                <Btn sm kind="quiet" icon="up" title="Move up" disabled={!i} onClick={() => move(i, -1)} />
                <Btn sm kind="quiet" icon="down" title="Move down" disabled={i === accounts.value.length - 1} onClick={() => move(i, 1)} />
                <Toggle label="" on={a.enabled} set={(v) => act(rpc("account", { id: a.id, set: { enabled: v } }))} />
              </div>
            );
          })}
        </section>
        <section>
          <h2>Agents</h2>
          <div class="toggle">
            <span>
              <b>Put idle agents to sleep</b>
              <small>Frees 100 to 200 MB each. The conversation stays, and the next message wakes them</small>
            </span>
            <Seg
              value={String(p.hibernateMin)}
              options={[
                ["5", "5 min"],
                ["10", "10 min"],
                ["30", "30 min"],
                ["0", "Never"],
              ]}
              on={(v) => set({ hibernateMin: +v })}
            />
          </div>
          <Toggle
            label="Agents may start other agents"
            sub="For separate parts of a task, on the accounts and models they choose. You see each of them, and none may do more than the one that started it"
            on={p.team.on}
            set={(v) => set({ team: { ...p.team, on: v } })}
          />
          {p.team.on && (
            <div class="toggle">
              <span>
                <b>At the same time</b>
                <small>For each session. An agent takes 100 to 200 MB of memory and uses quota</small>
              </span>
              <Seg
                value={String(p.team.most)}
                options={[
                  ["2", "2"],
                  ["4", "4"],
                  ["6", "6"],
                  ["8", "8"],
                ]}
                on={(v) => set({ team: { ...p.team, most: +v } })}
              />
            </div>
          )}
          {p.team.on && (
            <Toggle
              label="Mid-tier models for these agents"
              sub="Tells agents to start others on Sonnet, Sol or Neon. A stronger one only for new derivations, such as new physics, or for designing delicate code, and then they say why. It is advice, nothing is refused"
              on={!!p.team.mid}
              set={(v) => set({ team: { ...p.team, mid: v } })}
            />
          )}
          <Toggle
            label="Go on after a limit resets"
            sub="By itself, up to three times in a row, when the reset is less than a day away"
            on={p.goOn}
            set={(v) => set({ goOn: v })}
          />
          <Toggle
            label="After a long pause, go on in a new session"
            sub="When something goes on by itself in a conversation of more than 200k tokens that has left the cache. Otherwise all of it is read again, a good part of a 5-hour window"
            on={p.anew}
            set={(v) => set({ anew: v })}
          />
          <Toggle
            label="Summarize long conversations while it is cheap"
            sub="Shortly before a limit, and before an idle one leaves the cache. The agent writes the summary and goes on from it"
            on={p.shrink}
            set={(v) => set({ shrink: v })}
          />
          <div class="toggle">
            <span>
              <b>
                Longest conversation{" "}
                <Info>
                  From this size on Claude Code summarizes a conversation and those of its helpers. Every step reads the whole conversation,
                  so long ones use much quota also while they are in the cache. “Its own” is what you have set in Claude Code with
                  /autocompact.
                </Info>
              </b>
              <small>Claude Code summarizes from here on. Counts for agents that start from now on</small>
            </span>
            <Seg
              value={String(p.compactAt)}
              options={[
                ["0", "Its own"],
                ["600000", "600k"],
                ["400000", "400k"],
                ["300000", "300k"],
              ]}
              on={(v) => set({ compactAt: +v })}
            />
          </div>
          {(disk.value || hostInfo.value?.disk) && hostInfo.value?.os !== "linux" && (
            <div class="toggle">
              <span>
                <b>
                  Use all folders{isRemote.value && hostInfo.value?.name ? ` (on ${hostInfo.value.name})` : ""}{" "}
                  <Info>
                    macOS asks for Desktop, Documents, other disks and the data of other apps one by one. With “Full Disk Access” it asks no
                    more. That holds for every agent in Baton, also for mail and messages on this Mac. Baton has to be opened again
                    afterwards.
                  </Info>
                </b>
                <small>
                  {(isRemote.value ? hostInfo.value?.disk : disk.value) === "on"
                    ? "macOS asks no more"
                    : isRemote.value
                      ? `Enable Full Disk Access for Baton in System Settings on ${hostInfo.value?.name || "the other Mac"}`
                      : "macOS asks for each of them once"}
                </small>
              </span>
              {!isRemote.value && (
                <Btn sm onClick={openDiskSettings}>
                  {disk.value === "on" ? "Change" : "Allow in macOS"}
                </Btn>
              )}
            </div>
          )}
          <Toggle label="Stay awake while agents work" sub="On the power adapter" on={p.keepAwake} set={(v) => set({ keepAwake: v })} />
        </section>
        <LocalModels />
      </>
    ),
    safety: (
      <section>
        <h2>Safety</h2>
        <Toggle
          label="Stop before paid overage"
          sub="When a plan is used up, the turn stops instead of costing money"
          on={p.overageBreaker}
          set={(v) => set({ overageBreaker: v })}
        />
        <Toggle
          label="Show pay-per-token models"
          sub="Baton still asks before using one"
          on={p.allowMetered}
          set={(v) => set({ allowMetered: v })}
        />
        <OwnKeys />
        {lease.value && (
          <Toggle
            label="Only the research lead submits cluster jobs"
            sub="Other sessions in the programme are stopped before sbatch, scancel and the like. Claude is stopped for certain; for Codex and Antigravity the card says so when they ask"
            on={p.leaseGuard}
            set={(v) => set({ leaseGuard: v })}
          />
        )}
        {accounts.value
          .filter((a) => a.seat)
          .map((a) => (
            <>
              <Toggle
                label={`Keep ${a.label} apart`}
                sub="It then works in your work folders only, asks elsewhere, and reads nothing from sessions of other accounts. Off: it works like the others, and what it is used for is up to you"
                on={!!p.apart?.[a.id]}
                set={(v) => set({ apart: { ...p.apart, [a.id]: v } })}
              />
              <Toggle
                label={`Baton may choose ${a.label} by itself`}
                sub="For summaries, History and sorting ideas, which read your other sessions without asking. Off: only when you choose it"
                on={!!p.unasked?.[a.id]}
                set={(v) => set({ unasked: { ...p.unasked, [a.id]: v } })}
              />
            </>
          ))}
        {accounts.value
          .filter((a) => p.reserve[a.id])
          .map((a) => {
            const r = p.reserve[a.id],
              pick = (k: keyof Reserve) => (
                <Seg value={String(r[k])} options={FLOORS} on={(v) => set({ reserve: { ...p.reserve, [a.id]: { ...r, [k]: +v } } })} />
              );
            return (
              <div class="toggle">
                <span>
                  <b>Keep {a.label} for me</b>
                  <small>Agents stop here and ask first</small>
                </span>
                <div class="floors">
                  Week {pick("week")}
                  5-hour {pick("five")}
                </div>
              </div>
            );
          })}
      </section>
    ),
    look: <Appearance />,
    notify: (
      <section>
        <Notices />
        <Toggle
          label="Needs me"
          sub="A question, a permission, or something that went wrong"
          on={p.notify.needs}
          set={(v) => set({ notify: { ...p.notify, needs: v } })}
        />
        <Toggle
          label="Finished"
          sub="With how long it took and the beginning of the answer"
          on={p.notify.done}
          set={(v) => set({ notify: { ...p.notify, done: v } })}
        />
        <Toggle label="Also for sessions in terminals" on={p.notify.external} set={(v) => set({ notify: { ...p.notify, external: v } })} />
        <div class="toggle">
          <span>
            <b>Ring the phone</b>
            <small>Never for a session that you have in front of you on the Mac</small>
          </span>
          <Seg
            value={p.ring}
            options={[
              ["always", "Always"],
              ["away", "When I am away"],
            ]}
            on={(v) => set({ ring: v })}
          />
        </div>
        <Toggle
          label="Hide message text"
          sub="Notices then say who needs you, not what about"
          on={p.privacy}
          set={(v) => set({ privacy: v })}
        />
      </section>
    ),
    tools: (
      <>
        <PictureSettings />
        <IdeaModel />
        <BackgroundSettings />
        <HistorySettings />
        <SavedPrompts />
      </>
    ),
    devices: (
      <>
        <PhoneAccess />
        <RemoteHostSettings />
      </>
    ),
    data: (
      <>
        <Backup />
        {newVersion.value?.on && (
          <Toggle
            label="Look for new versions"
            sub="Once a day Baton reads a small file at GitHub. Nothing is loaded or installed before you say so"
            on={p.newVersions}
            set={(v) => set({ newVersions: v })}
          />
        )}
        <Archive />
        <Deleted />
      </>
    ),
  };
  return (
    <Page
      title="Settings"
      cls="set"
      acts={
        <>
          <Btn kind="quiet" icon="keys" title="Keyboard shortcuts (⌘/)" onClick={() => commands.keys()} />
          <Btn icon="info" onClick={() => (modal.value = { m: "help" })}>
            Guide
          </Btn>
        </>
      }
    >
      <nav class="set-n" aria-label="Groups of settings">
        {GROUPS.map(([id, icon, title]) => (
          <button type="button" key={id} class={at === id ? "on" : ""} aria-current={at === id} onClick={() => to(id)}>
            <Icon n={icon} s={16} />
            {title}
          </button>
        ))}
      </nav>
      <div class="set-b" ref={box}>
        {GROUPS.map(([id, , title]) => (
          <div key={id} id={`set-${id}`}>
            <h3>{title}</h3>
            {parts[id]}
          </div>
        ))}
      </div>
      <Updates />
    </Page>
  );
}
/** Small pictures of the app itself in both lights, the accent, and how close the rows stand. */
function Appearance() {
  const p = prefs.value!,
    l = look.value,
    put = (x: Partial<Look>) => set({ look: { ...l, ...x } });
  return (
    <section>
      <div class="looks" role="radiogroup" aria-label="Theme">
        {(
          [
            ["system", "System"],
            ["light", "Light"],
            ["dark", "Dark"],
          ] as const
        ).map(([id, name]) => (
          <button
            type="button"
            key={id}
            role="radio"
            aria-checked={p.theme === id}
            class={p.theme === id ? "on" : ""}
            onClick={() => set({ theme: id })}
          >
            <span class="lk-p">
              <i style={{ colorScheme: id === "dark" ? "dark" : "light" }} />
              {id === "system" && <i class="half" style={{ colorScheme: "dark" }} />}
            </span>
            {name}
          </button>
        ))}
      </div>
      <div class="toggle">
        <span>
          <b>Accent</b>
          <small>For everything that is alive. Red stays for what needs you</small>
        </span>
        <div class="swat" role="radiogroup" aria-label="Accent">
          {ACCENTS.map(([id, name]) => (
            <button
              type="button"
              key={id}
              role="radio"
              data-accent={id}
              title={name}
              aria-label={name}
              aria-checked={l.accent === id}
              onClick={() => put({ accent: id })}
            >
              {l.accent === id && <Icon n="check" s={13} />}
            </button>
          ))}
        </div>
      </div>
      <div class="toggle">
        <span>
          <b>Session list</b>
          <small>{l.rows === "compact" ? "One line for every session" : "What works says in a second line what it does"}</small>
        </span>
        <Seg
          value={l.rows}
          options={[
            ["calm", "Detailed"],
            ["compact", "Compact"],
          ]}
          on={(v) => put({ rows: v })}
        />
      </div>
      <div class="toggle">
        <span>
          <b>Text size</b>
        </span>
        <Seg
          value={String(p.fontScale)}
          options={[
            ["0.92", "Small"],
            ["1", "Normal"],
            ["1.1", "Large"],
          ]}
          on={(v) => set({ fontScale: +v })}
        />
      </div>
      {isNative && (
        <>
          <Toggle
            label="Baton in the menu bar"
            sub="Who needs you, what works and what is left, without opening the window"
            on={l.bar}
            set={(v) => put({ bar: v })}
          />
          {isMacApp ? (
            <Toggle
              label="Quick entry with ⌃⌥⌘Space"
              sub="A field above every other app that starts a session or keeps an idea"
              on={l.quick}
              set={(v) => put({ quick: v })}
            />
          ) : (
            <Shortcuts />
          )}
          {isMacApp && (
            <Toggle
              label="Working agents above other apps"
              sub="A small panel, as long as Baton is not in front. Without this only sessions that you keep in view stand there"
              on={l.float}
              set={(v) => put({ float: v })}
            />
          )}
        </>
      )}
    </section>
  );
}
/** On Linux the desktop keeps the shortcuts that work in every program. GNOME lets a program enter one; elsewhere the owner does it. */
function Shortcuts() {
  const [on, set] = useState<string | null>(null);
  useEffect(() => void nativeCall<string>("shortcuts").then(set), []);
  if (on === null) return null;
  if (on === "none")
    return (
      <div class="toggle">
        <span>
          <b>Quick entry from every program</b>
          <small>Enter two shortcuts in the settings of your desktop: baton --quick for the field, baton --toggle for the window</small>
        </span>
      </div>
    );
  return (
    <Toggle
      label="Shortcuts in every program"
      sub="Ctrl+Alt+Space opens a field that starts a session or keeps an idea, Ctrl+Alt+B shows or hides Baton"
      on={on === "on"}
      set={(v) => nativeCall<string>("shortcuts", { set: v }).then(set)}
    />
  );
}
const FLOORS: [string, string][] = [
  ["0", "Off"],
  ["10", "10%"],
  ["20", "20%"],
  ["30", "30%"],
  ["50", "50%"],
];
/** The archive itself is the list at the side, where several can be selected at once. */
const Archive = () =>
  archived.value.length ? (
    <section>
      <h2>Archive</h2>
      <div class="toggle">
        <span>
          <b>{plural(archived.value.length, "session")}</b>
          <small>Out of the list, but not deleted. There you can restore, merge or delete them</small>
        </span>
        <Btn sm onClick={() => showAway(true)}>
          Show
        </Btn>
      </div>
    </section>
  ) : null;
