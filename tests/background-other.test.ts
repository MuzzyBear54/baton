// Opt-in Codex background tasks (Settings › Tools › Background tasks): default off keeps Claude only;
// enabling allows Codex automatically or pinning a Claude/Codex account and model while refusing ACP and respecting Safety rules.
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { tierModel } from "../core/advice.ts";
import type { ModelInfo } from "../core/types.ts";
import { sorterLog, sorterOn } from "./fake-sorter.ts";
import { S, call, data, down, extra, home, idle, start, th, until, up } from "./harness.ts";
import { claudeSession } from "./home.ts";

const codexStarts = () => sorterLog(home).filter((x) => x.kind === "codex" && x.m === "thread/start");
const acpStarts = () => sorterLog(home).filter((x) => x.kind === "acp" && x.m === "session/new");
const claudeCalls = () => sorterLog(home).filter((x) => x.kind === "claude");
const codexAsked = (prefix: string) => sorterLog(home).filter((x) => x.kind === "codex" && x.text?.startsWith(prefix));
const LONG = "Please look at the solver in this folder and find out why the second run is so much slower";

let sessionUid = "";
let roughUid = "";

beforeAll(async () => {
  sorterOn(home, data, ["openai-plus", "gemini-antigravity"]);
  Object.assign(extra, { BATON_NAMES: "1", BATON_HISTORY_TICK: "600000" });
  const t = Date.now();
  writeFileSync(
    join(home, "Library/Application Support/AIQuotaBar/openai-rate-limits.json"),
    JSON.stringify({
      capturedAt: new Date(t - 60_000).toISOString(),
      planType: "plus",
      primary: { usedPercent: 10, resetsAt: new Date(t + 5 * 3600_000).toISOString(), windowDurationMins: 300 },
      secondary: { usedPercent: 20, resetsAt: new Date(t + 80 * 3600_000).toISOString(), windowDurationMins: 10080 },
    }),
  );
  const id = claudeSession(home, ".claude", th, {
    title: "Background switch check",
    ago: 30,
    turns: [
      {
        ask: "Check the solver convergence",
        say: "Found the root cause; open follow-up to add a clamp.",
      },
    ],
  });
  sessionUid = `claude-1:${id}`;
  roughUid = `claude-1:${claudeSession(home, ".claude", th, {
    title: "",
    ago: 45,
    turns: [
      {
        ask: "Compare the two grids of the last run and tell me which one is better for the thin layer",
        say: "Done.",
      },
    ],
  })}`;
  await up();
  await call("prefs", { reserve: {} });
  for (const a of ["claude-1", "claude-2", "claude-work", "openai-plus", "gemini-antigravity"]) {
    await call("caps", { account: a, force: true });
  }
}, 25000);

afterAll(down);

describe("tierModel", () => {
  const models: ModelInfo[] = [
    { id: "default", name: "Default", isDefault: true },
    { id: "paid/big", name: "Paid Big", metered: true },
    { id: "gpt-6-codex", name: "GPT-6 Codex", isDefault: true },
    { id: "gpt-6-luna", name: "GPT-6 Luna" },
  ];

  test("maps Claude tiers to non-metered models and skips default", () => {
    expect(tierModel(models, "haiku")?.id).toBe("gpt-6-luna");
    expect(tierModel(models, "sonnet")?.id).toBe("gpt-6-luna");
    expect(tierModel(models, "opus")?.id).toBe("gpt-6-codex");
    expect(tierModel([], "sonnet")).toBeUndefined();
    expect(tierModel([{ id: "paid/only", name: "Paid", metered: true }], "haiku")).toBeUndefined();
  });
});

describe("prefs.background", () => {
  test("defaults to off (Claude only) and refuses when Claude accounts are disabled", async () => {
    expect((await call("boot")).prefs.background).toEqual({ other: false });
    for (const id of ["claude-1", "claude-2", "claude-work"]) await call("account", { id, set: { enabled: false } });
    // sorter-codex only handles structured sorter prompts; start an enabled Codex session so overviewRun has one to read while Claude is disabled.
    const codexUid = await start("openai-plus", `Sort this\n${JSON.stringify({ text: "Check codex overview", notebook: [] })}`);
    await idle(codexUid);
    const c0 = codexStarts().length,
      a0 = acpStarts().length;
    await expect(call("recap", { uid: codexUid })).rejects.toThrow(/No Claude subscription/);
    const ov = await call("overviewRun");
    expect(ov.state).toBe("err");
    expect(ov.error).toMatch(/No Claude subscription/);
    await expect(call("historyUpdate")).rejects.toThrow(/No personal Claude subscription/);
    await expect(call("suggestRun")).rejects.toThrow(/No personal Claude subscription/);
    const namedOff = await start("openai-plus", `Sort this\n${JSON.stringify({ text: LONG, notebook: [] })}`);
    await idle(namedOff);
    await Bun.sleep(250);
    expect(codexAsked("NAME THIS SESSION")).toHaveLength(0);
    expect(codexStarts().slice(c0).filter((x) => x.ephemeral)).toHaveLength(0);
    expect(acpStarts().length).toBe(a0);
  }, 20000);

  test("when enabled in Automatic mode, falls back to Codex (ephemeral) and never auto-picks ACP", async () => {
    await call("prefs", { background: { other: true } });
    const c0 = codexStarts().length,
      a0 = acpStarts().length;

    const r = await call("recap", { uid: sessionUid });
    expect(r).toMatchObject({ state: "ok", account: "openai-plus" });
    expect(r.by).toContain("Codex");

    const o = await call("overviewRun");
    expect(o.state).toBe("idle");
    expect(o.error).toBeUndefined();
    expect(o.by).toContain("Codex");

    const h = await call("historyRefreshOne", { uid: sessionUid });
    expect(h?.uid).toBe(sessionUid);
    expect(h?.by).toContain("Codex");

    const started = codexStarts().slice(c0);
    expect(started.length).toBeGreaterThanOrEqual(3);
    for (const s of started) {
      expect(s.ephemeral).toBe(true);
      expect(s.model).toBe("gpt-6-luna");
    }
    expect(acpStarts().length).toBe(a0);
  }, 20000);

  test("with all Claude accounts off, Suggestions and session names run on Codex", async () => {
    const c0 = codexStarts().length,
      a0 = acpStarts().length,
      k0 = claudeCalls().length;

    const sg = await call("suggestRun");
    expect(sg.state).toBe("ok");
    expect(sg.account).toBe("openai-plus");
    expect(sg.by).toContain("Codex");
    expect(sg.continue.length).toBeGreaterThan(0);

    const namedOn = await start("openai-plus", `Sort this\n${JSON.stringify({ text: LONG, notebook: [] })}`);
    await until(() => S.get(namedOn)?.title?.startsWith("Named "));
    await idle(namedOn);
    expect(codexAsked("NAME THIS SESSION").length).toBeGreaterThanOrEqual(1);

    await call("historyRefreshOne", { uid: roughUid });
    await until(() => S.get(roughUid)?.title === "Swept Compare the two");

    const started = codexStarts()
      .slice(c0)
      .filter((s) => s.ephemeral);
    expect(started.length).toBeGreaterThanOrEqual(3);
    for (const s of started) {
      expect(s.ephemeral).toBe(true);
      expect(s.model).toBe("gpt-6-luna");
    }
    expect(acpStarts().length).toBe(a0);
    expect(claudeCalls().length).toBe(k0);
  }, 25000);

  test("pinning Codex uses Codex even while Claude is enabled", async () => {
    await call("account", { id: "claude-1", set: { enabled: true } });
    await call("prefs", { background: { other: true, account: "openai-plus", model: "gpt-6-codex" } });
    const c0 = codexStarts().length,
      k0 = claudeCalls().length;
    const u = await start("claude-1", "Check pinned Codex recap");
    await idle(u);

    const r = await call("recap", { uid: u });
    expect(r).toMatchObject({ state: "ok", account: "openai-plus" });
    expect(codexStarts().length).toBe(c0 + 1);
    expect(codexStarts().at(-1).model).toBe("gpt-6-codex");
    expect(claudeCalls().length).toBe(k0);
  }, 20000);

  test("pinning an ACP account is refused and never starts ACP", async () => {
    await call("prefs", { background: { other: true, account: "gemini-antigravity", model: "gemini-helium" } });
    const a0 = acpStarts().length;
    await expect(call("recap", { uid: sessionUid })).rejects.toThrow(/cannot be used for background tasks/);
    const ov = await call("overviewRun");
    expect(ov.state).toBe("err");
    expect(ov.error).toMatch(/cannot be used for background tasks/);
    await expect(call("historyUpdate")).rejects.toThrow(/cannot be used for background tasks/);
    await expect(call("suggestRun")).rejects.toThrow(/cannot be used for background tasks/);
    expect(acpStarts().length).toBe(a0);
  }, 20000);

  test("pinning an institutional account without Safety permission is refused", async () => {
    await call("account", { id: "claude-work", set: { enabled: true } });
    await call("prefs", { unasked: {}, background: { other: true, account: "claude-work" } });
    await expect(call("historyUpdate")).rejects.toThrow(/not chosen by itself/);
    await expect(call("recap", { uid: sessionUid })).rejects.toThrow(/cannot summarize a personal session|not chosen by itself/);
  });

  test("toggling off restores Claude-only behavior even if a non-Claude account was pinned", async () => {
    await call("prefs", { background: { other: false, account: "openai-plus", model: "gpt-6-codex" } });
    const c0 = codexStarts().length;
    const r = await call("recap", { uid: sessionUid });
    expect(r).toMatchObject({ state: "ok", account: "claude-1" });
    expect(codexStarts().length).toBe(c0);
  }, 15000);
});
