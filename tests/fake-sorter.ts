// A scripted model for the tests of the ideas, behind the three protocols that agents speak. No model, no network. It answers questions
// of Baton itself (oneshot.ts); everything else is left to the other scripted agents. What it is asked is written to sorter.log.
//
// Every line of a text becomes an entry: "todo call the bank #Money" is one to do in that category, "… ?" a question; a line that is the title of an
// entry, followed by ": more", extends it. answers.json in the home folder holds whole answers for certain texts. Some words do more:
// "garbage" gives a broken answer first, "garbage always" twice; "limit", "tools", "slow" and "crash" do what they say.
import { appendFileSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const HOME = process.env.HOME!;
/** Before the core starts: the Claude accounts get this one, and on request Codex and Antigravity too. */
export function sorterOn(home: string, data: string, more: ("openai-plus" | "gemini-antigravity")[] = []) {
  const run = (name: string, kind: string) => {
    const f = join(home, name);
    writeFileSync(f, `#!/bin/sh\nexec ${JSON.stringify(process.execPath)} run ${JSON.stringify(import.meta.path)} ${kind} "$@"\n`, {
      mode: 0o755,
    });
    return f;
  };
  run("fake-claude", "claude");
  const file = join(data, "accounts.json"),
    l = JSON.parse(readFileSync(file, "utf8")),
    bin: Record<string, string> = { "openai-plus": run("sorter-codex", "codex"), "gemini-antigravity": run("sorter-acp", "acp") };
  writeFileSync(file, JSON.stringify(l.map((a: any) => (more.includes(a.id) ? { ...a, enabled: true, bin: bin[a.id], args: [] } : a))));
}
export const sorterLog = (home: string): any[] => {
  const f = join(home, "sorter.log");
  return existsSync(f)
    ? readFileSync(f, "utf8")
        .trim()
        .split("\n")
        .map((x) => JSON.parse(x))
    : [];
};

export const TAKES = "mid-tier · medium · ordinary work that is short";
const takes = { class: "mid-tier", effort: "medium", why: "ordinary work that is short." };
const tries = new Map<string, number>();
let suggestContext = "";
/** Three words that tell what a name was made of. */
const three = (s: string) => s.split(/\s+/).slice(0, 3).join(" ");
function answer(message: string): string {
  if (message.startsWith("NAME THIS SESSION"))
    return JSON.stringify({ name: `Named ${three(JSON.parse(message.slice(message.indexOf("{"))).message.replace("Please ", ""))}` });
  if (message.startsWith("NAME PAST SESSIONS")) {
    const l: any[] = JSON.parse(message.slice(message.indexOf("[")));
    return JSON.stringify({ names: Object.fromEntries(l.map((x) => [x.n, x.rough ? `Past ${three(x.first)}` : ""])) });
  }
  if (message.startsWith("SESSION STATE:")) {
    const state = /^SESSION STATE: (.+)$/m.exec(message)?.[1] || "Done",
      prompt = /--- USER'S LAST PROMPT[^\n]*---\n([^\n]+)/.exec(message)?.[1] || "";
    return `**Status:** ${state}.\n- Summarized after: ${prompt}`;
  }
  // Every session with news has a finding of its own; an earlier one that cites it is brought up to date, all others stay. "settled" ends one.
  if (message.startsWith("OVERVIEW REQUEST")) {
    const [before, now] = message.split(/^SESSIONS.*:$/m),
      old = /^PREVIOUS SUMMARY .*\[(.*)\]:\n(.*)$/m.exec(before),
      blocks = [...now.matchAll(/^(S\d+) \| [^|]+ \| ([^|]+) \|[^]*?(?=^S\d+ \| |$(?![^]))/gm)].map((m) => ({
        id: m[1],
        title: m[2],
        all: m[0],
      })),
      news = blocks.map((b) => `Found in ${b.title.trim()}${b.all.includes("| FRESH") ? " (fresh)" : ""}.`),
      // A sentence about a session with news makes way for the new one.
      stays = (old?.[2].match(/Found in .*?\.(?= |$)/g) ?? []).filter((x) => !blocks.some((b) => x.startsWith(`Found in ${b.title.trim()}`)));
    if (now.includes("overview-garbage")) return "Here is your overview!";
    return JSON.stringify({
      summary: [...news, ...stays].join(" "),
      sessions: [...new Set([...blocks.map((b) => b.id), ...(old?.[1].split(", ") ?? [])])],
      waiting: blocks
        .filter((b) => b.all.includes("| FRESH"))
        .map((b) => ({
          session: b.id,
          asks: [...new Set([...b.all.matchAll(/WAITS\(([^)|]+)/g)].map((x) => x[1]))].map((x) => ({ do: x })),
        })),
    });
  }
  if (message.startsWith("HISTORY ENTRY REQUEST")) {
    const title = /^TITLE: (.+)$/m.exec(message)?.[1]?.trim() || "Session";
    const isInc = message.includes("--- EXISTING HISTORY ENTRY");
    const firstU = /\[U [^\]]+\] ([^\n]+)/.exec(message)?.[1]?.trim() || "";
    const status = /IDEA-CHAT.*stage=open/.test(message)
      ? "idea-unstarted"
      : /SUPERSEDED-BY:/.test(message)
        ? "superseded"
        : /open|todo|pending|left|follow/i.test(message)
          ? "open-next-steps"
          : "done";
    return JSON.stringify({
      title,
      status,
      done: isInc ? `Updated entry with new work: ${firstU || title}.` : `Worked on ${title}: ${firstU || "completed steps"}.`,
      open: status === "open-next-steps" ? `Follow-up still open for ${title}.` : "Cleanly completed; no open threads.",
      commits: [],
      resolves: [...message.matchAll(/RESOLVES\(([^)]+)\)/g)].map((x) => x[1]),
      // What waits for the owner, as a prompt of the test says it: WAITS(what|when|the words that say when),
      // where "-" are words that stand nowhere.
      asks: [...new Set([...message.matchAll(/^\[U .*?\] .*$/gm)].flatMap((u) => [...u[0].matchAll(/WAITS\(([^)]+)\)/g)].map((x) => x[1])))]
        // As the real one is told: what the owner has settled comes back only when it is asked for anew.
        .filter(
          (x) =>
            isInc || (!message.includes(`\n- ${x.split("|")[0]} (done, `) && !message.includes(`\n- ${x.split("|")[0]} (not wanted, `)),
        )
        .map((x) => {
          const [what, due, words] = x.split("|");
          return { do: what, due, said: words === "-" ? "by 31 December" : words };
        }),
      // A sweep keeps a name that fits. "Moved on" is about something else.
      name: /^CURRENT NAME: .*only the beginning/m.test(message) || /^Moved on/.test(firstU) ? `Swept ${three(firstU)}` : "",
    });
  }
  if (message.startsWith("SUGGESTION REQUEST")) {
    suggestContext = message;
    const uids = [...message.matchAll(/- \*\*ID\*\*: `([^`]+)`/g)].map((m) => m[1]);
    if (uids.length && !message.includes("SKIP_CHECKS")) {
      return JSON.stringify({
        checks: [
          { type: "fts", query: "convergence" },
          { type: "session_tail", uid: uids[0] },
        ],
      });
    }
    return buildSuggestReply(suggestContext, "");
  }
  if (message.startsWith("VERIFICATION RESULTS:")) {
    return buildSuggestReply(suggestContext, message);
  }
  // A model that has more to say, but only when it is asked: first one from a new area, then one of an area that is covered.
  if (/^(NOT TAKEN|MORE):/.test(message) && suggestContext.includes("HAS_MORE")) {
    const uids = [...suggestContext.matchAll(/- \*\*ID\*\*: `([^`]+)`/g)].map((m) => m[1]),
      o = message.includes('- "Weigh the parcels"')
        ? ["Plot the residuals by step", "solver", "They were read from a table twice."]
        : ["Weigh the parcels", "post", "The weight was guessed twice."];
    return JSON.stringify({ continue: [], fresh: [fresh(o[0], o[1], o[2], [uids[0], uids[1]])] });
  }
  if (message.startsWith("MORE:")) return JSON.stringify({ continue: [], fresh: [] });
  // It has said the same again, as a real one does, and is told so. The next one of these that it has not said yet.
  if (message.startsWith("NOT TAKEN:")) {
    const uids = [...suggestContext.matchAll(/- \*\*ID\*\*: `([^`]+)`/g)].map((m) => m[1]),
      o = OTHERS.find(([title]) => !suggestContext.includes(title));
    return JSON.stringify({ continue: [], fresh: o && uids[1] ? [fresh(o[0], o[1], o[2], [uids[0], uids[1]])] : [] });
  }
  if (message.startsWith("Your answer cannot be used")) return reply(last);
  last = message.slice(message.search(/^(Sort this|Bring this entry|Say what this takes)/m));
  return reply(last);
}
const OTHERS = [
  ["Index the scanned letters", "genealogy", "Letters were searched by hand twice."],
  ["Print the packing list", "travel", "The list was typed anew for each trip."],
];
const fresh = (title: string, area: string, why: string, basedOn: string[]) => ({
  title,
  area,
  kind: "workflow",
  why,
  basedOn,
  cwd: "",
  takes: { class: "mid-tier", effort: "high", why: "small, and the tests check it" },
  prompt: `${title}, based on the recent work.`,
});
function buildSuggestReply(ctx: string, ver: string): string {
  const uids = [...ctx.matchAll(/- \*\*ID\*\*: `([^`]+)`/g)].map((m) => m[1]);
  const cont: any[] = [];
  if (uids[0]) {
    cont.push({
      title: "Continue primary open work",
      action: "send",
      uids: [uids[0]],
      why: "Has concrete open follow-up from History.",
      verified: ver ? "Verified session tail and FTS" : "Checked live snapshot",
      cwd: "~",
      takes: { class: "SOTA", effort: "high", why: "the cause is still unknown" },
      prompt: "Continue from where you stopped and finish the remaining open item.",
    });
  }
  if (uids.length >= 3) {
    cont.push({
      title: "Merge related threads",
      action: "merge",
      uids: [uids[1], uids[2]],
      why: "Both sessions cover overlapping work that benefits from combining.",
      verified: "Checked both sessions in History",
      cwd: "~",
      takes: { class: "SOTA", effort: "high", why: "two threads that depend on each other" },
      prompt: "Combine findings from both sessions and finish the next step.",
    });
  }
  const news = uids[1]
    ? [
        {
          ...fresh("Automate regression check", "solver", "Past sessions repeatedly checked convergence by hand.", [uids[0], uids[1]]),
          prompt: "Add a fast automated regression check based on the recent solver work.",
        },
      ]
    : [];
  return JSON.stringify({ continue: cont, fresh: news });
}
let last = "";
function reply(m: string): string {
  const q = JSON.parse(m.slice(m.indexOf("{"))),
    n = (tries.get(m) || 0) + 1;
  tries.set(m, n);
  if (q.entry && !q.conversation) return JSON.stringify({ setup: { class: "low-level", effort: "high", why: `for ${q.entry.title}` } });
  if (q.entry) {
    const mine = q.conversation.filter((x: any) => x.who === "person").at(-1).text;
    return JSON.stringify({
      title: `${q.entry.title}, thought through`,
      text: `${q.entry.text} ${mine}`,
      kind: "idea",
      decided: [mine],
      // "answered: …" settles all that was open; "forget" loses it without a word.
      open: /^answered: /.test(mine)
        ? []
        : [...(/forget/.test(mine) ? [] : q.entry.open.filter((x: string) => !/cost/.test(x))), "What does it cost?"],
      answered: /^answered: /.test(mine) ? q.entry.open.map((x: string) => ({ question: x, answer: mine.slice(10) })) : [],
      step: "Write down three numbers",
      setup: { class: "SOTA", effort: "max", why: "it is needed now" },
      note: "It has become smaller.",
    });
  }
  if (/garbage always/.test(q.text) || (/garbage/.test(q.text) && n === 1)) return "Sure! Here are your entries: {entries: [oops}";
  const f = join(HOME, "answers.json"),
    given = existsSync(f) ? JSON.parse(readFileSync(f, "utf8"))[q.text] : undefined;
  if (given) {
    // "title:" stands for the short name of the entry with that title.
    const real = (x: string) => q.notebook.find((k: any) => "title:" + k.title === x)?.id ?? x;
    return (
      "```json\n" +
      JSON.stringify({ entries: given.map((e: any) => ({ ...e, id: e.id && real(e.id), related: e.related?.map(real) })) }) +
      "\n```"
    );
  }
  const entries = q.text
    .split("\n")
    .filter((l: string) => l.trim())
    .map((l: string) => {
      const old = q.notebook.find((k: any) => l.toLowerCase().startsWith(k.title.toLowerCase() + ":")),
        [, todo, title, category] = /^(todo )?(.*?)(?: #(\w+))?$/.exec(l)!;
      return old
        ? { as: "extend", id: old.id, text: l.slice(old.title.length + 1).trim(), words: l, thoughts: "That goes further." }
        : {
            as: "new",
            title,
            text: `I want this: ${title}`,
            words: l,
            kind: todo ? "to-do" : /\?$/.test(title) ? "question" : "idea",
            category: category || "Notes",
            thoughts: todo ? "" : "It could work.",
            open: [],
            step: todo ? "" : "Try it small",
            // "bare" has none at first, "bare always" never.
            setup: /bare always/.test(title) || (/bare/.test(title) && n === 1) ? undefined : takes,
            related: [],
          };
    });
  return JSON.stringify({ entries });
}
const note = (o: any) => appendFileSync(join(HOME, "sorter.log"), JSON.stringify(o) + "\n");
const out = (o: any) => process.stdout.write(JSON.stringify(o) + "\n");
async function lines(on: (m: any) => unknown) {
  let buf = "";
  for await (const c of Bun.stdin.stream() as any) {
    buf += new TextDecoder().decode(c);
    for (let i; (i = buf.indexOf("\n")) >= 0;) {
      const m = JSON.parse(buf.slice(0, i));
      buf = buf.slice(i + 1);
      on(m);
    }
  }
}

if (import.meta.main) {
  const [kind, ...a] = process.argv.slice(2);
  if (kind === "claude" && !a.includes("--system-prompt")) {
    process.argv = [process.argv[0], join(import.meta.dir, "fake-claude.ts"), ...a];
    await import("./fake-claude.ts");
  } else if (kind === "claude") {
    const env = process.env.CLAUDE_CODE_DISABLE_ATTACHMENTS;
    await lines(async (m) => {
      if (m.type === "control_request")
        return out({
          type: "control_response",
          response: { subtype: "success", request_id: m.request_id, response: { models: [], commands: [] } },
        });
      const text = m.message.content.map((b: any) => b.text || "").join("");
      note({
        kind,
        dir: process.env.CLAUDE_CONFIG_DIR?.split("/").pop() || ".claude",
        cwd: process.cwd(),
        args: a,
        env,
        text,
        pid: process.pid,
      });
      out({ type: "user", uuid: m.uuid, message: m.message, isReplay: true });
      const cfgDir = process.env.CLAUDE_CONFIG_DIR || join(HOME, ".claude");
      if (/"text": ".*crash/.test(text)) process.exit(3);
      if (
        /"text": ".*limit/.test(text) ||
        (text.startsWith("SESSION STATE:") && existsSync(join(cfgDir, "recap-limit"))) ||
        (text.startsWith("OVERVIEW REQUEST") && existsSync(join(cfgDir, "overview-limit"))) ||
        ((text.startsWith("HISTORY ENTRY REQUEST") || text.startsWith("SUGGESTION REQUEST")) && existsSync(join(cfgDir, "history-limit")))
      )
        return out({ type: "result", subtype: "success", is_error: true, api_error_status: 429, result: "You've hit your session limit" });
      if (
        /"text": ".*slow/.test(text) ||
        /^NAME THIS SESSION[^]*slowly/.test(text) ||
        (text.startsWith("SESSION STATE:") && text.includes("recap-slow")) ||
        text.startsWith("OVERVIEW REQUEST")
      )
        await Bun.sleep(350);
      const block = /"text": ".*tools/.test(text)
        ? { type: "tool_use", id: "toolu_1", name: "Bash", input: { command: "ls ~" } }
        : { type: "text", text: answer(text) };
      out({
        type: "assistant",
        uuid: crypto.randomUUID(),
        message: { id: "msg_" + crypto.randomUUID().slice(0, 8), model: "claude-haiku-5", role: "assistant", content: [block] },
      });
      if (block.type === "text") out({ type: "result", subtype: "success", is_error: false, result: "ok" });
    });
  } else {
    // Both remember every session, like the real ones, unless they are told not to.
    const kept: any[] = [],
      efforts = [
        { value: "low", name: "Low" },
        { value: "high", name: "High" },
      ],
      config = [
        {
          id: "model",
          category: "model",
          currentValue: "gemini-pro",
          options: [
            { value: "gemini-pro", name: "Gemini Pro" },
            { value: "gemini-helium", name: "Gemini Helium" },
          ],
        },
        { id: "thought_level", category: "thought_level", currentValue: "high", options: efforts },
      ];
    await lines(async (m) => {
      const p = m.params || {},
        ok = (result: any) => m.id !== undefined && out({ jsonrpc: "2.0", id: m.id, result }),
        say = (method: string, params: any) => out({ jsonrpc: "2.0", method, params });
      if (/^(thread\/start|session\/(new|set_config_option|prompt|close))$/.test(m.method)) note({ kind, m: m.method, ...p });
      switch (m.method) {
        case "initialize":
          return ok({ agentCapabilities: { sessionCapabilities: { list: {}, close: {} } } });
        case "model/list":
          return ok({
            data: [
              { id: "gpt-6-codex", displayName: "GPT-6 Codex", isDefault: true, supportedReasoningEfforts: [] },
              {
                id: "gpt-6-luna",
                displayName: "GPT-6 Luna",
                supportedReasoningEfforts: [{ reasoningEffort: "low" }, { reasoningEffort: "high" }],
              },
            ],
          });
        case "thread/list":
          return ok({ data: kept, nextCursor: null });
        case "thread/start": {
          const id = crypto.randomUUID(),
            at = Math.floor(Date.now() / 1000);
          if (!p.ephemeral) kept.push({ id, cwd: p.cwd, preview: "kept", createdAt: at, updatedAt: at, source: "appServer", path: null });
          return ok({ thread: { id }, model: p.model, cwd: p.cwd });
        }
        case "turn/start": {
          const text = p.input.map((x: any) => x.text || "").join("");
          note({ kind, m: m.method, effort: p.effort, text });
          ok({ turn: { id: "t1" } });
          say("item/completed", {
            threadId: p.threadId,
            item: { type: "agentMessage", id: "i" + Math.random(), text: answer(text) },
          });
          return say("turn/completed", { threadId: p.threadId, turn: { id: "t1", status: "completed", error: null } });
        }
        case "session/new": {
          const sessionId = "s-" + Math.random().toString(36).slice(2, 9);
          kept.push({ sessionId, cwd: p.cwd, title: "kept", updatedAt: new Date().toISOString() });
          return ok({ sessionId, configOptions: config });
        }
        case "session/list":
          return ok({ sessions: kept });
        case "session/prompt": {
          const raw = p.prompt.map((x: any) => x.text || "").join("");
          const cut = raw.indexOf("\n\n---\n\n");
          const tail = cut >= 0 ? raw.slice(cut + 7) : raw;
          const msg = /^(SESSION STATE:|HISTORY ENTRY REQUEST|OVERVIEW REQUEST|SUGGESTION REQUEST|NAME THIS SESSION|NAME PAST SESSIONS)/.test(
            tail,
          )
            ? tail
            : raw;
          say("session/update", {
            sessionId: p.sessionId,
            update: {
              sessionUpdate: "agent_message_chunk",
              content: { type: "text", text: answer(msg) },
            },
          });
          return ok({ stopReason: "end_turn" });
        }
        default:
          return ok(m.method === "session/set_config_option" ? { configOptions: config } : { data: [] });
      }
    });
  }
}
