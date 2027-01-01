# Bringing Baton to another system or another person

For the agent that does it, and the person it works for. Baton was built for one Mac and its owner's habits. Since December 2026 it runs on **Linux** as
well, from the same source: [docs/LINUX.md](docs/LINUX.md) says how to install it and what is different there. If that is all your person needs, install it
and read on at *Another person*.

Read this, then `docs/ARCHITECTURE.md` (decision 57 is about Linux). `AGENTS.md` holds the rules of the original; where they speak of "the owner", that is
now your person.

## Ask first

Do not guess these. They decide most of the work.

1. Which system, which desktop, which processor and graphics card?
2. Which agents are installed and signed in? Which of them bill per token?
3. Which model may do Baton's small jobs (summaries, history, sorting ideas), and what may that cost in a day?
4. A phone? iPhone or Android? Is Tailscale in use?
5. Other machines, a Slurm cluster, local models, Overleaf, Google?
6. Is one of the accounts a company's or an institution's? Then ask whether to keep it apart. That is a switch, and it is off.

Leave out what nobody needs. Most parts do nothing until they are set up.

## Stay able to update

The original changes almost daily, as new commits on `main`. So:

- Keep it as a remote (`upstream`) and merge from it now and then. Do not copy files out of it.
- Put what is yours beside what is there, and keep edits in existing files small. Do not rename, reformat or tidy up; every such line can be a
  conflict next week.
- Accounts and machines need no code. `accounts.json` and `machines.json` in the data folder change or add them (user guide, *Adding
  another agent*; fields in `core/types.ts` and `core/machines/types.ts`). `"enabled": false` turns an account off.
- After each merge: `bun x tsc -p .` and `scripts/test.sh`.

## You have a port already

Then begin anew from here and carry over only what this one lacks, for example a driver for another agent (`core/driver.ts` says what one has to do).
What you have changed so that Baton runs on Linux at all is no longer needed, and a core written anew has to follow every change by hand. The
interface was made anew in 4.0: `ui/styles.css` is gone, the sheets are in `ui/styles/`.

## Another person

Whoever has none of the original's other Claude profiles gets one Claude, called so, their home folder as the usual place, and none of the rules for
several accounts (`several()` in `core/config.ts`). What is left of the original is listed under *Only the owner's taste*.

## Another system

| What | Where |
|---|---|
| Paths, the shell, where disks are | `core/os.ts` |
| Opening files and pages, terminals, notices, whether somebody is there, staying awake, power, memory | `core/desktop.ts` |
| Logins of connected accounts | `core/connections/secrets.ts`, one small `Store` for each system |
| The fence for commands of local models, and for a Claude that only reads | `core/local/sandbox.ts`, `core/local/fence.py` |
| What another machine is asked, this computer included | `core/machines/probe.ts` |
| The window | `shell/main.swift`, `shell/linux/baton.py`. The page works in a browser too; `isNative` in `ui/store.ts` says that there is no window |
| Words and keys | `scripts/linux/words.ts`, `ui/keys.ts` |
| Package | `scripts/linux/build.ts` |

**Another Linux than Ubuntu or Debian** is no port any more: the archive of a release installs Baton for one person on Arch, Fedora, openSUSE and others
([docs/LINUX.md](docs/LINUX.md) says what was tried). A distribution that it does not know needs its package names in `scripts/linux/portable-install.sh`.
Under a tiling window manager the window has no bar. Not tried: KDE, NVIDIA. What needs glibc does not run on Alpine.

**Git 2.38 or newer is required** for separate copies and Overleaf.

**Tests** run on both systems, the interface included: `scripts/test.sh`. `tests/webkit.ts` needs a program that shows a page, runs a script in it and takes
a picture; `shell/linux/snapshot.py` is one in 80 lines.

## Without Claude

Sessions, hand-offs, cross-checks, merging, schedules, and connections work with other agents, sorting ideas with Codex. These ask Claude only:

- **Summary & Overview**: `pickAccount()` and `eligible()` in `core/recap.ts` (used by `core/overview.ts`)
- **History, Suggestions, and session names**: `pickPersonalClaude()` in `core/history.ts` (used by `core/suggest.ts` and `core/names.ts`); the models in `core/types.ts` and `ui/History.tsx`
- **Agents on other machines**: `core/machines/agents.ts`. That is real work, not a switch

For the first two, **Settings › Tools › Background tasks** (`prefs.background`, off by default) lets you allow Codex without code changes:
automatic mode prefers Claude and falls back to Codex (`ephemeral`, no tools), or you can pin a Claude or Codex account and model. When
enabled, Codex reads your sessions, including Claude ones. Agents over ACP (Antigravity, OpenCode) are left out here and in `choose()` in
`core/ideas.ts`, because their tools cannot be taken away beforehand and what they read may come from anywhere.

## Paying per token

The original has subscriptions only, and treats money per token as an accident. If cheap API models are your person's everyday choice, this is the
largest difference:

- `agentEnv()` in `core/util.ts` takes API keys out of every agent's environment. A switch for each agent in *Settings › Safety* brings the key of your
  person's shell back (`core/keys.ts`). A key that is stored in OpenCode itself should still work; try it.
- `metered` in `core/config.ts` says which models cost money. They ask for a yes each time, or *Settings* allows them.
- Even then they are refused by `isMetered` and `unwatched` for ideas, summaries and history, the phone, repeating schedules, agents of agents, and
  going on after a limit.

There is no spending limit behind these gates. **Whoever opens one should put a daily budget in its place**, and ask before anything that
runs by itself may spend.

Capacity (`core/quota.ts`): Claude Code and Codex say themselves what is left, on every system. AI Quota Bar, a Mac app, only adds to that.
All figures of Antigravity come from a script that is not part of this repository.

## Only the owner's taste

Change freely: the accounts and their colours, the reserve of 20 % on Codex and `ONLY`, a model that only one account includes (both only count with
several Claude accounts), the rule for a company's account (`seat` in `core/config.ts`), going on by itself after a
limit, the monitors in `core/systems.ts`, the research lease in `core/lease.ts` (does nothing without its folder), the closed folder names, the
models and workflows in `core/pictures/` and `core/local/servers.ts`, and that ideas prefer Claude.

## Do not trade these away

They look like obstacles in a port, and are the reason why one can leave Baton alone:

- **No logins in plain files.** `BATON_SECRETS` writes one, and is for tests. Without a keyring, leave connections off.
- **No commands of local agents without a sandbox.** Where there is none, *Auto* has to ask.
- **Nothing is approved without the person,** and phones get only what `core/remote.ts` lists.
- **The core listens on 127.0.0.1 only.** The way in from outside is Tailscale and a paired device.
- **Never write into the agents' own files,** except the two cases that `AGENTS.md` names.

## A good order

1. The questions above. 2. Install it and open it as it is. 3. One real session with each agent. 4. Accounts, costs and small jobs. 5. Only then the
rest, and only what is wanted.
