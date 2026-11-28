# Granite Orchestrator Plan

Started November 28, 2026.

## Why this branch exists

Granite started as a custom harness with a matching desktop app. Building a *good* harness turned out to be much harder than expected. The hand-written harness continues on the `agent` branch as a learning project.

This branch is about **UI and systems design**. It turns Granite into an app that combines existing agents (Claude Code, Codex) into one multi-agent system, similar to Paradev or T3 Code. At this level of abstraction, connecting good agents well is more achievable than building a good agent.

### Priorities

1. The harness on the `agent` branch
2. Finals
3. This branch. It is a side project and the **first thing dropped** if I'm behind on either of the above.

There is no deadline and no benchmark. It ships when the v1 ideas below work properly. Dropping it is an acceptable outcome, as long as I write down what I learned (see [When I hit a wall](#when-i-hit-a-wall)).

## v1 scope

**Keep as-is:** file explorer, window system, the current frontend.

**Build:**

1. **Claude Code adapter.** Chat streams into the transcript, and approvals work.
2. **Codex adapter** that produces the same event type.
3. **Consistent chat rendering** across both agents, including math.
4. **Agent-spawned subagents in worktrees.** A running agent can start a child agent in its own git worktree, see the child in the UI, and get its result back.

**Done =** open a repo → start a Claude or Codex chat → that agent spawns at least one subagent → the subagent works in its own worktree → its result returns to the parent, all visible in the app.

## Parked ideas

New ideas go here, not into v1. Only move one up deliberately.

- **OpenCode adapter.** Gives API models (DeepSeek etc.) by routing them through OpenCode instead of building provider support myself. It's just another adapter, so it's a good test of the shared event model after v1.
- **Code → review loop built into the app.** The lead/coder/reviewer loop below, run by Granite instead of by Paradev.

## Architecture decisions

### Replace the harness, keep the plumbing

The existing app already has what a wrapper needs:

- `src/main/agent-client.ts` starts a separate process for each agent and streams `StreamDelta` events to the renderer.
- The renderer already handles runs, approvals (`ApprovalPrompt`), questions (`QuestionPrompt`), and the activity panel.
- `node-pty` is already a dependency.

**Delete:** the parts that *are* the agent: `src/backend/harness/`, `models/`, `context/`, and most of `connections/` and `auth/` (Claude Code and Codex handle their own login).
**Replace:** the harness worker, with adapters that drive real agents.

### Structured protocols, not terminal wrapping

| | Terminal (PTY + xterm) | Structured protocol (chosen) |
|---|---|---|
| How | Run the `claude` / `codex` CLI in a terminal pane | Claude Agent SDK; Codex `app-server` (JSON-RPC) |
| Who uses it | Paradev | T3 Code; Codex's IDE extension |
| UI | Their terminal interface inside my window | **My** chat UI, transcript, and approvals |
| Orchestration | Scrape screen text for done-markers (fragile) | Real events: turn finished, approval requested, tool call |

Reasons: the existing chat UI only stays useful with structured events, and orchestration needs reliable "done" and "needs approval" signals.

What to learn from where:

- **Paradev:** workspace and worktree management, process supervision, multi-host design
- **T3 Code:** how it talks to Codex

### Shared event model

The hardest design problem in v1 is one event type that both Claude's SDK messages and Codex's JSON-RPC notifications convert into. If it's right, a new agent takes one adapter. If it's wrong, every UI component ends up with `if claude … else codex` branches.

`StreamDelta` was designed for my own harness. Milestone 3 (adding Codex) is the test: if Codex events don't fit, **change the type** rather than forcing them in.

### Math rendering

Most of the difference between agents is delimiter style (`\( \)` vs `$`), which `normalizeMathDelimiters` in `src/renderer/src/components/workspace/content/formatting/` may already handle. If Claude doesn't write math at all, add "use LaTeX for math" to its system prompt through the Agent SDK. **Check what each agent actually outputs before building anything.**

### How agents spawn subagents (item 4): an MCP server hosted by the app

Structured protocols and MCP cover **opposite directions**:

- **App → agent** (start a turn, stream events, answer approvals): the structured protocols.
- **Agent → app** (the agent wants to spawn a child): the agent can only call a **tool**. Something has to expose `spawn_agent` as a tool, and MCP is the format both Claude Code and Codex support.

So it's both: structured protocols to drive the agents, plus an MCP server so they can call back into the app.

Plan:

- Run **one local MCP server in the Electron main process**, over HTTP, bound to `127.0.0.1`.
- Each agent session gets the server URL plus a **per-session token**. The token tells the server which session is calling (so the app knows the parent) and stops other local processes from spawning agents.
- Tools (first draft): `spawn_agent(agent, prompt)` → creates a worktree and a child session, returns a child ID. `wait_agent(id)` → returns the child's final result.
- **The app owns everything:** creating worktrees, starting processes, tracking parent/child, and showing children in the UI. The agent only asks.

Alternatives considered:

- **A CLI the agent runs from its shell** (Paradev's approach). Works with any agent, but means building and installing a CLI, and results come back as text output.
- **Claude's built-in subagents.** They don't run in separate worktrees, can't be Codex, and the app can't see them. Not suitable.

Open questions:

- Is spawning blocking (one call that waits) or two calls (spawn, then wait)?
- How deep can nesting go?
- What happens to children when the parent stops?

## Milestones

1. One Claude Code turn: prompt in, streamed reply rendered in the transcript.
2. Approvals: a tool permission request appears in `ApprovalPrompt`, and my answer gets back to the agent.
3. Codex as a second adapter producing the **same** event type.
4. Two agents in parallel, each in its own git worktree.
5. Agent-spawned subagents through the app's MCP server, which completes v1.

### Carried-over notes

From run 01 (remove the harness). Fold each into the plan that touches it.

- **Milestone 1:** `src/backend/agents/runtime.ts` (~line 424) loads a retried message *before* its database transaction starts. That is safe only while the worker handles one call at a time. Streaming adapters make calls concurrent, so move the read inside the transaction.
- **Milestone 2:** `RunSnapshot.question` and `RecoveryNotice` were removed. `QuestionPrompt` needs a new data source, and interrupted runs need a recovery notice again.
- **Whenever packaging is touched:** `docs/third-party/pass4-notices.txt` is down to its header. Deleting it also means removing the `extraResources` entry in `package.json`.
- **Known, no action:** the rewritten `workspaceEntries` and `workspaceText` in `src/backend/workspace/workspace.ts` replaced `deepagents`. They are covered by the symlink and size tests, and they are a path-security boundary, so review any change there carefully. Old `repository_runs` rows stay on disk by design.

## Building it: the Paradev code → review loop

I build this app using Paradev with a multi-agent loop. Full operating rules are in [agent-loop-rulebook.md](agent-loop-rulebook.md), which goes to the lead along with the goal and a `plan.md`.

### Planning happens outside the loop

- Plan each feature with **Opus**, interactively, before the loop starts. The output is a plan file in `plans/`, following the format of `plans/01-remove-harness.md`.
- Plan **what and where**, not **how**: goal, testable acceptance criteria, out of scope, interfaces, affected areas, and a few lines of future constraints.
- Write acceptance criteria as the **visible end state**, e.g. "no pending indicator remains after sending", not "nothing hangs". Run 01 passed a stuck pending bar because its criterion was vague.
- Open questions must be resolved before handoff.
- The plan goes **word for word** to both the coder and the reviewer. It is the coder's spec and the reviewer's grading standard.

### Roles and models

| Role | Model | Why |
|---|---|---|
| Lead | Sonnet | Only routes messages and counts rounds. Never edits code. |
| Coder (default) | GPT-6.2 Sol | Uses the most tokens; the 6.1 version matched Astra on DeepSWE at about one fifth of the cost |
| Reviewer (default) | Opus | A different model family from the coder, so different blind spots |
| Coder (escalated) | Opus | Used only when a task proves hard |
| Reviewer (escalated) | GPT-6.2 Astra | Keeps the coder and reviewer in different families |

### Loop rules

- **Same coder across rounds, new reviewer every round.** The coder keeps its reasons for earlier choices. A fresh reviewer doesn't get attached to its own earlier findings and still catches bugs the fixes introduce.
- The reviewer **does not edit code.** It reports findings only. A reviewer that patches becomes an author, and nobody reviews its patches.
- The reviewer gets the previous round's findings as a checklist but reviews the **whole** diff. It also builds and runs the tests itself.
- **Only blocking findings send work back** (bugs, failing tests, missing acceptance criteria, scope violations, security). Without this rule, a fresh reviewer always finds *something*.
- At most 3 reviews. Open findings are reported, never silently passed.
- **Escalate based on what happens, not on predicted difficulty:** if the same blocking finding repeats or the coder reports a technical blocker, switch once to Opus coding and Astra reviewing.
- Disputes and flaws in the plan go to me. The lead never settles them.
- Workers never spawn agents. Nothing gets pushed, opened as a PR, or merged without me.

### Principles behind it

- Multi-agent systems fail most often at **handoffs**. Every level adds a summary that loses detail and a done-message that can get lost. Prefer shallow structures.
- A fresh context gives the reviewer **separate information**. Its findings only count if it also has **separate authority**: the author can't edit the reviewer's prompt or decide what happens with its verdict.
- A reviewer from a **different model family** catches more than a stronger reviewer from the same family.

## When I hit a wall

Spend a few minutes on a short note before stopping:

```
Date:
What I was building:
What I didn't know:
What I'd need to learn:
```

A dropped project with this note teaches me something. Without it, I just quit again.

## To verify before relying on it

- Current Claude Agent SDK APIs: message stream, permission callback, system prompt option, MCP server config
- Codex `app-server` protocol: approvals, and whether MCP servers can be configured per session
- Whether OpenCode has a server mode (when its adapter is no longer parked)
- Whether Astra is available in my Codex model list
