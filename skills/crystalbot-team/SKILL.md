---
name: crystalbot-team
description: Use when managing the CrystalBot team in bb from a thread - listing agents, creating or renaming a bot/role, moving a thread to a role (e.g. "move this to Designer"), spawning a helper into a role, setting the Chief, or posting a result card in the Chief's chat.
---

# CrystalBot team

CrystalBot (CLI mode value `simple`) is a view of the same bb threads: one **Chief** (a parent thread) and a team of **roles** (Builder, Researcher, Applications, Designer by default, plus any you create). Each thread can belong to one role. Roles outlive their threads and keep their history, archived threads included. Use `bb team …` to manage roles and their threads from the CLI.

**Threads join a role automatically through their parent.** A thread with no role of its own inherits the role of its nearest ancestor that has one. Children, grandchildren and forks of a Builder thread sit under Builder with no `assign`. The Chief's unassigned descendants are the Chief's helpers. A thread bb cut loose when its parent was archived keeps its role. An explicit `assign` always wins, and `optout` takes a thread (and its sub-threads) off the team. Archived threads keep the role they had when they were archived. `bb team list` and `show` count inherited threads too.

Every command takes `--json` and prints a stable object. Errors come back as `{"ok": false, "error": {"code", "message", "hint"}}`. Follow the hint. `bb team <command> --help` shows every option.

For Ask cards, adding bots, changing defaults, @ mentions, saved teams and opening results beside chat, see [CrystalBot in the app](references/crystalbot-app.md).

## Commands

| Goal | Command |
| --- | --- |
| See the team | `bb team list` (roles, status free/working/needs-you/stuck/idle, current thread, thread counts, Chief, mode) |
| Check unfinished work | `bb team open-work [--role <bot>] [--query <text>] [--group stopped\|code\|needsYou\|scheduled] [--limit <n>] [--cursor <n>] [--thread-offset <n>] [--json]` (derived read-only view: stopped/failed chats, code awaiting next step, Needs you, scheduled) |
| One role in detail | `bb team show Builder` (description, look, full thread history) |
| Create a role (a new bot) | `bb team role create "Writer" --description "Writes posts" --eyes happy --color teal` |
| Change its look or job | `bb team role update Writer --eyes curious --color "#7c3aed"` (`default` resets eyes or colour) |
| Rename (threads move with it) | `bb team role rename Writer Copywriter` |
| Delete a role | `bb team role delete Writer --yes [--unassign]`. Ask the user first. Threads are kept; only their role link goes. |
| A role's personal skills | `bb team role skills Builder` |
| Give a role a skill | `bb team role skill add "Bot Maker" character-avatar` (a skill in `~/.bb/skills`) or `… /abs/path/to/skill/SKILL.md` (any skill folder; keep personal skills outside `~/.bb/skills` so other threads don't see them) |
| Take it away | `bb team role skill remove "Bot Maker" character-avatar` (files untouched) |
| Give a bot an automation | In that bot's chat: `bb automation create … --target-thread "$BB_THREAD_ID"`. For another bot, pass a chat of that bot. It always runs in that one chat and shows in that bot's settings under Automations. Switching the chat to another provider starts a new chat, so point the automation at it: `bb automation update <id> --target-thread <new chat>`, then `resume` |
| Move a thread to a role | `bb team assign thr_abc123 Designer` (`--create` makes the role if missing) |
| Take a thread off its own role (it follows its parent again) | `bb team unassign thr_abc123` |
| Keep a thread off the team, even if its parent is in a role | `bb team optout thr_abc123` (undo with `unassign`) |
| Where does a thread sit? | `bb team where thr_abc123` (agent with own/inherited role, the Chief's helpers, or Other) |
| Start work in a role | `bb team spawn Builder --prompt "…" [--title …] [--provider codex --model gpt-6.1-terra] [--reasoning-level high] [--permission-mode full] [--checks-json '[…]' --request <key>]` |
| Run a code slip's pre-review gate | `bb team complete [--base <ref>] [--file <path>…] [--json]` (from the assigned worker thread; commit first and it reads the changed files from Git, or list every one with `--file`; runs the diff/secret/tsc/vitest gate, records local verification and submits the review packet). Also works when the last review ended without a verdict (`blocked` in `bb team review status`). Gate failures have their own limit of five in a row and never use a review round (three by default) |
| Manage task slips | `bb team slip list [--open]` / `bb team slip open …` / `bb team slip start <id> [--worker <thread> \| --role <bot>]` / `bb team slip resume <id> --deadline 2h [--worker <thread> \| --role <bot>]` / `bb team slip finish <id> --proof "…"` / `bb team slip cancel <id>`. A deadline is information only: passing it never stops or blocks a job |
| Start a closed-loop workflow | `bb team loop start [recipe] --kind code\|draft\|research …` (`--kind code` routes to named bots, task slips, pre-review gate and managed review; `--kind draft\|research` runs validated BB workflow recipes) |
| Get one completion update for a batch | Only for two or more parallel helpers; a lone helper keeps normal notifications, since "stuck" without a batch finishes silently. Start each helper with `--parent-notifications stuck`, then run `bb team batch <id> <id> ...` from the parent and end the turn. BB still alerts the parent when a helper is blocked. For a follow-up using the same helpers, add `--round <new-name>`. If BB stopped mid-send it reports "Delivery unconfirmed" and won't resend; check the parent before starting a new round. A chat that is a helper in a pending batch waits to switch models; a Chief (or any bot) that started batches can still switch, and the batch reports to the chat that carries on. `bb team batches` lists this chat's waiting batches and what each waits on, without changing anything. |
| Bring a request to the Chief | `bb team chief ask --prompt "…"` from a bot's own chat, only when the user explicitly asks to involve the Chief. It names your chat, steers a busy Chief when supported, and never sends the same request twice (`--request-id` to set the identity). A task the Chief assigned already reports to it, so it refuses there. Results come back to you through `bb team tell`. |
| Ask in the current chat | `bb team ask --key <stable-key> --question "…"` shows a question in this chat only while the turn is active. If the turn ends unanswered, check whether the decision still matters and reuse the same key if needed in a later turn. Put one short question first. Give two to four real answers using a separate `--choice` for each, with the recommendation first. Leave choices out for genuinely open questions. A request for clarification gives no approval. If still needed, explain the options and ask again using the fresh follow-up key in the request and a separate `--choice` for each option. BB sends the answer back to the requesting thread with when it was asked. Before acting on any answer, check the current state first, and if the work is already done or superseded, take no action. |
| Long brief | `bb team spawn Builder --brief-file /absolute/path.md` reads and validates the file on the calling thread’s machine before creating a helper. |
| Continue a helper | `bb team tell <thread> --prompt "…"` rejects helpers above 15 user messages or 60,000 context tokens. Use `--same-task` for a continuation or `--compact-first` to request compaction before sending. |
| Chief | `bb team chief show` / `bb team chief set thr_abc123` / `bb team chief unset` |
| Switch the Chief's model | `bb team chief switch --target gpt-sol` (`claude-opus`, `claude-fable`, `gpt-sol`, `gemini-neon`), or `--provider codex --model gpt-6.2-sol [--reasoning-level high]`. Same provider: changes in place (idle only). Another provider: continues in a linked chat, like any bot. |
| The Chief's linked chat | `bb team chief history` lists its parts, oldest first. To go back to an earlier model, switch to that model again. |
| Make the Chief a bot (one-time) | `bb team chief migrate` shows the plan and writes nothing; `--apply` links the old Chief chats in order, creates the Chief bot and moves open questions from old Chief chats to the current one; `--undo` removes exactly what `--apply` wrote and puts those questions back. If an apply stopped halfway, the plan says so: run `--undo`, then apply again. Old Chief chats are never archived. |
| Animations | `bb team animations on` / `off` (reduced-motion is always respected) |
| Settings at a glance | `bb team settings` |
| Link to a role's page | `bb team peek Builder` (prints `/plugins/running-threads-plus/agent/Builder`) |
| Card line for a helper | `bb team card thr_abc123` |

`spawn` follows the caller’s parent links to its own Chief chat. It uses the default Chief when there is no owner. Override the parent with `--parent <thread>` or `--no-parent`. A spawned helper is a task of its bot and reports to its parent. Use New chat on the Chief page to start an independent Chief conversation. From a bot's main chat, pass `--parent <this thread>` so the result comes back there.

Each bot has one main chat and any number of task chats (clicking its name opens its newest active chat). Don't use the main chat for unrelated long jobs; start a task. The new thread lands in its parent's project (else your personal project). Eye styles: `neutral happy focused wide sleepy sideways curious sparkle wink loved oops`. Shapes: `round squircle capsule egg ghost kitty antenna`. Colours: `pearl obsidian amber cyan indigo teal orchid copper slate`, older names, or `#rrggbb`. For anything about how the UI looks or where a button lives, use the `liquid-ui-customization` skill if it is installed.

## Role skills

Each role can own skills. A thread gets its role's skills right away, on any provider:
- **Started with `bb team spawn`:** a "Your skills" block with each skill's name, description and SKILL.md path is added to its first prompt.
- **Assigned with `bb team assign` or "Add to team as…":** it gets one message with the same block after any running turn. `--quiet` skips the message.
- **Joined by inheritance** (a child of a thread in that role): it gets the same message after any running turn.

Adding a skill to a role doesn't message threads already running; tell them yourself if they need it now.

## Bot identity and skills

Describe the role in one line in Bot settings → Name and role. Attach the personal role skill first under Skills. Read the first listed skill on every task, then any other relevant skills. New chats get the identity and skill paths in their pinned briefing. Existing chats keep their original briefing.


## Learning chats

Turn on the learning card on a bot's page or with `bb team role update <bot> --learning on`.
Run `bb team learn show` inside the learning chat for the saved question, current step and recent slips.
Outside that chat, use `bb team learn <bot> show`. Add `--all --json` when a full record is needed.
The card saves visits with only Start and hint controls directly. Otherwise, save one session with `bb team learn log --topic "…"`. Add `--right "…"` only for observed work, or
`--no-attempt` if the learner gave no answer. Use a repeatable `--slip <id>` for actual mistakes.
When continuing the same exercise, leave out `--next` so the question stays whole.
Add `--next "…?" --first-move "…"` only when moving to another exercise.
Use `route --step N` when the learner moves to another step, and `--complete` only after mastery.
Use `next`, `concept` or `park` for individual updates, and `import <file>` to seed an empty record.
Turning learning off hides the card and pauses lesson updates. You can still view, export or seed a record.
Removing a bot with saved learning history requires separate approval and `--delete-learning`.

## Result cards in the Chief's chat

When a helper **has a result to open, or needs the user to act** (a question, approval or block), the Chief puts this on its own line in its reply. Routine progress needs no card; the Now bar shows it:

```text
::agent-result{thread="thr_abc123"}
```

bb draws a live card there: the agent's avatar, the task, a one-line result, and Open, Answer, Approve or Deny buttons that act on the helper directly. Your words can't approve anything for the user; the buttons can. Use one card per helper, with at most one line of your own text around it. Don't wrap it in backticks or a code block, or it shows as plain text. Only assistant messages render cards.

## Switch the Chief to another model

The Chief tile opens the latest eligible conversation. Use **Chats** to choose one, or **New chat** to start a separate conversation and make it the default. Switching providers continues only that chat. Its helpers, open questions and task slips follow it. Switching an older conversation leaves the default alone. The earlier parts stay open as history.

From the CLI, `bb team chief switch --target <id>` does the same. Confirm with the user before switching their real Chief. Until `bb team chief migrate --apply` runs, the Chief is still chosen by the pinned setting and its old `chief:history` is shown as the linked chat, so nothing looks lost. Old keys (`simpleModeChief`, `chief:history`, `chief:look`, `chief:color`, `chief-profile`) are kept in sync for one release, so going back to the older build is safe after `--undo`.

## Create a new bot end to end

1. `bb team role create "Scout" --description "Finds grants and deadlines" --eyes curious --color gold`
2. `bb team spawn Scout --title "Grant scan" --prompt "Find three open grants for Launch and report back in plain words."`. Note the `threadId` it prints.
3. Tell the user in one line, then post `::agent-result{thread="<threadId>"}` so they can follow it.
4. Check with `bb team list`: Scout shows as working.

"Move this thread to Designer" means `bb team assign <thread> Designer`, using `bb status` for the current thread id.

## Rules

- **Check open work before answering Progress? or starting duplicate work.** Run `bb team open-work` (optionally scoped with `--query <topic>` or `--role <bot>`) before answering "Progress?" or starting a new assignment that could overlap a stopped chat, an unreviewed/unverified code job, or a pending request. Open work is derived read-only from BB’s own records: stopped jobs stay visible until archived or resumed, and never restart on their own.
- **Close the loop.** Carry work through its result, verification and required review. Helpers report once with evidence; avoid status-check loops.
- **New assignments.** Without a provider, model or saved bot execution, a fresh assignment uses the project's default provider if ready, then the asking chat's, then the first ready one. If BB can't tell, BB's default applies. Draft and research loops use the starting chat's own provider and model. For both, if every known provider is signed out or missing, nothing starts and the message says why. Readiness covers sign-in, not usage limits. Honor explicit choices and the separate review pairing.
- **Be time-efficient.** When a new job does not depend on a busy helper's result, start another helper right away (e.g. `bb team spawn <role> --prompt …`) instead of queueing it. Give parallel helpers separate working copies or worktrees if they touch the same repo. Only queue true follow-ups that need the earlier result.
- **Ask before deleting a role**, and before `--unassign`. Renaming is safe: history moves with it.
- **Archive test threads** (`bb thread archive <id>`) as soon as a test finishes, and delete test roles (`bb team role delete <name> --yes --unassign`).
- "Chief" is the coordinator bot's name; no other bot can use it. Use `bb team chief set` to choose its chat.
- Don't relay approvals in your own words. Point the user to the card or the helper's own approval.

## Check

`bb team list --json` reflects every change immediately, and the sidebar updates live. If a command fails with `role_not_found`, run `bb team list` and use an existing name or `--create`.

Opening prompts such as `Read the brief at /absolute/brief.md` are checked on the calling thread’s machine when available. For reliable validation, pass `--brief-file` explicitly.

The guard applies only to `bb team tell`. Core `bb thread tell` and other dispatch paths are not guarded. The user-message count is a proxy for turns. Missing context usage requires an explicit override. Chief chats compact when BB reports them idle and unqueued, from 150,000 recorded, non-estimated tokens once BB offers compaction, and at 300,000 regardless. Existing bot compaction remains opt-in.
## Chief instructions and follow-through

New Chief chats get the coordinator prompt, role identity and personal skills through BB’s agent configuration.


## Check provider health

Use `bb team chief health --provider codex` to check a provider. The current usage tracker merges hosts and accounts and does not establish the observation time for the execution, so health is unknown. Team spawn reports that uncertainty and keeps the chosen model. New Chat routing and automatic failover are owned by BB core.

Code jobs also require an independent review of the current packet and receipt before their live verification can clear. Use `--job paper` or `--job outreach` for source-grounded artifact review. Native thread spawns and unrestricted prose are outside this gate.


## Automatic helper alerts

The notifier watches helpers under every active Chief chat. Two failed turns, a rate limit, five minutes without progress or a quiet finish go to the owning Chief chat. Unowned rate limits go to the default. Each 30-second pass sends at most one digest to one chat. The six-message rolling hourly limit is shared. Held alerts wait on an inline card in the owning chat. Batch reports, reviews and user answers are separate.

Rate limits are observed from every BB provider, including direct bot chats, nested helpers, batches and managed reviewers. It saves metadata only and steers a busy Chief when supported, otherwise queuing the alert. This is an automatic BB alert, not a message from the user and not a native core system notice. Existing failures are never backfilled at install.

Chief should notify the user and ask once in the active chat using the alert's stable key: wait for normal retry, or switch to an available harness. Include affected threads and known reset times only when privacy allows. Keep private or unknown-capture sources generic. Explicit notification exclusions, pending native interactions and plugin dispatch holds suppress delivery; private-role isolation and managed-reviewer isolation allow generic attention notices under the existing watchdog policy. The plugin cannot read a hold expressed only in prose, so Chief must check newer user instructions before asking or acting.

Before acting on a delayed notice or answer, check the current Chief, failed request, provider, recovery, pending retry and user holds. Drop resolved or superseded cases. Never switch, cancel, alter retries or bypass review automatically. After an ambiguous send or restart during delivery, BB does not resend the alert; an inline item asks for a status check instead. Exactly-once delivery across a lost send reply needs a core idempotency API; this path avoids automatic duplicates and preserves uncertainty.

## Workflow recipes

Run these in a BB project thread with an execution environment and Workflows enabled. Replace the example names with three different configured bots. Each command supplies all required slots. Both `draft` and `research` accept all three recipes. CrystalBot assembles the JavaScript templates in `loop-recipes/` with the chosen roles and validates the result before starting BB.

**Execution** plans, drafts and verifies the whole answer. It returns the result and any unresolved findings. Repeated findings stop repairs. Use `--max-rounds` for up to five checks (default three).

```sh
bb team loop start execution-loop --kind draft \
  --role planner=Planner --role executor=Author --role verifier=Editor \
  --user-words 'Summarize the release notes in CHANGELOG.md.' \
  --outcome 'A short release brief' --checks-json '["Cite the version","List breaking changes"]'
```

**Self-improvement** reviews completed work once. It proposes one reversible trial with success and revert criteria, or explains why none is warranted.

```sh
bb team loop start self-improvement-loop --kind research \
  --role evaluator=Reader --role analyst=Analyst --role proposer=Planner \
  --user-words 'Review the completed handoff described in handoff.md.' \
  --outcome 'A lesson from this handoff' --checks-json '["Back the lesson with evidence or flag gaps"]'
```

**Unblocking** checks one task for a real obstacle. It recommends a small authorized next step or explains why to wait.

```sh
bb team loop start unblocking-loop --kind research \
  --role detector=Reader --role diagnostician=Analyst --role resolver=Planner \
  --user-words 'Check the pending handoff in status.md.' \
  --outcome 'A next step or reason to wait' --checks-json '["Cite the latest task evidence"]'
```

These recipes ask workers for read-only answers. BB worker permissions still apply. For code, omit the recipe and use `bb team loop start --kind code` with one named bot and the verification target shown in `bb team loop start --help`. The task slip, pre-review checks and independent review still apply.
