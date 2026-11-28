# Remove the harness, keep the app shell

## Goal
Granite builds and launches with the frontend intact and no agent behind it. Explorer, agents, notes, and saved chats keep working. Sending a message shows a clear "No agent connected yet" state instead of crashing. This clears the ground for the Claude Code and Codex adapters (see `ORCHESTRATOR_PLAN.md`).

## Acceptance criteria
- [ ] `npm run lint`, `npm run typecheck`, `npm run typecheck:tests`, `npm test`, and `npm run build` all pass.
- [ ] The kept IPC actions (below) still work. Their existing tests pass **without weakened assertions**.
- [ ] Every removed IPC action is gone from `src/shared/ipc.ts`, `src/main/ipc.ts`, `src/preload/index.ts`, and `src/backend/agents/worker.ts`. Nothing references it.
- [ ] Sending a message in a chat saves the user's message and shows an assistant-side error "No agent connected yet." through the existing run-error display. Nothing hangs or crashes.
- [ ] Stopping a run (`model:stop`) is still accepted and does nothing harmful.
- [ ] No source file imports `src/backend/harness/`, `models/`, `context/`, `connections/`, or `auth/`, and those directories are deleted.
- [ ] No npm dependency remains that is only imported by deleted code. Matching entries are removed from `docs/third-party/pass4-notices.txt`.
- [ ] The app launches (`npm run dev`). The user checks this manually; the reviewer reports it as not verified.

## Keep (behavior must not change)
- **IPC:** `agents:*`, `organization:*`, `workspace:*`, `conversations:*`, `attachments:convert`, `repositories:open`, `repositories:editors`, `repositories:chooseEditor`, `window:setMinimumSize`, `model:stream`, `model:delta`, `model:stop`.
  - `model:stream` stays as the send path, but its worker `run` action now answers with the "No agent connected yet." error instead of running a harness.
- **Main ↔ worker plumbing:** `src/main/agent-client.ts`, the worker process, `StreamDelta`, and the `src/shared/` types still used by kept code.
- **Renderer:** explorer, window/layout, transcript, markdown/math rendering, attachments, run controls.
- **`ApprovalPrompt` and `QuestionPrompt` components:** keep the files even if nothing triggers them now. Milestone 2 reconnects them to the adapters. Remove only their harness IPC wiring.
- **Native setup:** `node-pty`, `scripts/prepare-pty.mjs`, and the `package.json` build config, unchanged.

## Remove
- **Backend directories:** `src/backend/harness/`, `models/`, `context/`, `connections/`, `auth/`.
- **IPC:** `harness:*` (settings, skills, answer, approve, rejectQuestion), `connections:*`, `chatgpt:*`, `model:list`, `context:read`, `setup:grants`, `setup:revoke`, `previews:*`, `repositories:reports`, `repositories:review`, `runs:*`.
- **Backend parts of kept directories** that only serve removed IPC: previews, setup authorization, command workspaces, repository sessions and change tracking, and harness run recovery in `src/backend/agents/runtime.ts`. Keep whatever the kept IPC still uses.
- **Renderer:**
  - the composer model picker (`ChatModelPicker`, `useConnectionModel`, `chatModelBinding`)
  - `ContextIndicator` and its context display helpers
  - the changes panel (`RepositoryChanges`, `RepositoryActivity`)
  - previews UI
  - Settings → Connections (API and ChatGPT editors, provider presets)
  - harness settings and skills UI
  - If the Settings page ends up empty, remove it and its entry point in the header.
- **Tests and scripts:** delete tests and `scripts/verify-*` that only cover removed code. For a test that covers both kept and removed code, delete only the removed parts.

## Out of scope
- Any Claude Code or Codex adapter, MCP server, or agent picker
- Renaming or redesigning Granite's "agents", sections, or projects
- Explorer, window, transcript, or styling changes beyond removing the UI listed above
- Database migrations or deleting user data. Old stored data (connections, runs, harness tables) stays on disk untouched; code just stops reading it.
- Refactoring kept code beyond what the removals require

## Interfaces
- **Worker `run` action:** keeps its current request shape. Its response is the existing run-error result with the message `No agent connected yet.` Milestone 1 replaces this stub with adapter dispatch, so keep it as one obvious spot.
- **`StreamDelta`, `AgentMessage`, `RunStatus`, `ToolActivity`:** unchanged unless a field's only producer was deleted. Then remove the field and list it in the handoff.

## Affected areas
- `src/backend/` — delete five directories; trim `agents/runtime.ts`, `agents/worker.ts`, `repositories/`
- `src/shared/ipc.ts`, `src/main/ipc.ts`, `src/preload/index.ts` — remove actions
- `src/renderer/src/components/workspace/content/chat/` (composer, activity, run) and `components/settings/` — remove UI
- `tests/`, `scripts/` — delete or trim
- `package.json`, `package-lock.json`, `docs/third-party/pass4-notices.txt` — drop unused dependencies

## Future constraints
Next come adapters for Claude Code (Agent SDK) and Codex (`app-server`), which plug into the worker's `run` path and stream `StreamDelta`. Later, agents spawn subagents in git worktrees through an MCP server hosted by the app. Don't remove anything that path needs: the worker process, streaming deltas, approval and question UI, or the chat store.

## Open questions
None.
