# Migration Plan: `pi-agent-core` -> `pi-coding-agent`

Goal: migrate this repo to use `@mariozechner/pi-coding-agent` instead of `@mariozechner/pi-agent-core`, while enabling Skills discovery and expanded login options for models.

## 1. Baseline And Compatibility Check
1. Inventory current usage of `pi-agent-core` in `src/main.ts` and `src/custom-messages.ts`.
2. Review `pi-web-ui` docs for `ChatPanel.setAgent` expectations and confirm whether current `@mariozechner/pi-web-ui` supports a `pi-coding-agent` session directly or needs an adapter.
3. Inspect `@mariozechner/pi-coding-agent` SDK docs for `createAgentSession`, session events, `AuthStorage`, `ModelRegistry`, `SettingsManager`, `DefaultResourceLoader`, and tools.
4. Decide browser vs. server boundary for `pi-coding-agent` usage, since some pieces may assume filesystem access.

## 2. Dependency Updates
1. Add `@mariozechner/pi-coding-agent` to `package.json`.
2. Remove `@mariozechner/pi-agent-core` from `package.json` if no longer needed.
3. Align `@mariozechner/pi-web-ui` and `@mariozechner/pi-ai` versions to a compatible set with `pi-coding-agent`.
4. Update `scripts/apply-local-patches.mjs` if it assumes `pi-agent-core`-specific build artifacts.

## 3. Replace Agent Initialization With `createAgentSession`
1. Replace `new Agent(...)` in `src/main.ts` with `createAgentSession(...)`.
2. Map current `initialState` fields to `createAgentSession` inputs.
3. Map model selection via `getModel(...)` into `model` and `ModelRegistry`.
4. Replace `agent.subscribe(...)` with `session.subscribe(...)` and adapt event handling to new event shapes.
5. Update `chatPanel.setAgent(...)` usage to accept the new session or wrap the session in an adapter compatible with `pi-web-ui`.

## 4. Skills Discovery Integration
1. Use `DefaultResourceLoader` with `agentDir` to load skills and extensions from a local folder.
2. Expose a Skills UI panel that lists available skills and lets users enable or disable them per session.
3. Store selected skills in `SettingsStore` or a new store so selections persist across sessions.
4. Extend the tool list passed to the session to include enabled skills.

## 5. Login And Auth Flow Expansion
1. Replace `ApiKeyPromptDialog`-only flow with `AuthStorage`-based credential storage.
2. Add OAuth login options using `pi-ai` helpers (e.g., GitHub Copilot) and persist tokens in `AuthStorage`.
3. Add Settings dialog actions to trigger OAuth login flows.
4. Add Settings dialog status display for logged-in providers and token state.
5. Keep manual API key entry as a fallback path.

## 6. Session Persistence And Metadata
1. Map `session` state from `pi-coding-agent` into the existing `SessionsStore` format.
2. Ensure message serialization matches `pi-web-ui` expectations for rendering.
3. Update session title generation to use the new message structures if changed.

## 7. Custom Message Types And Rendering
1. Update module augmentation in `src/custom-messages.ts` to target the new message type definition location.
2. Re-validate that `customConvertToLlm` still receives the expected types and works with `pi-coding-agent`.
3. Confirm `registerMessageRenderer(...)` still ties into the new agent/session pipeline.

## 8. QA And Regression Checks
1. Verify chat streaming, tool execution, and artifact rendering end-to-end.
2. Validate Skills enable/disable workflow against live runs.
3. Confirm OAuth login and API key flows across providers.
4. Run `npm run dev` and `npm run build` for smoke tests.

## 9. Documentation And Cleanup
1. Update `README.md` to reflect the new agent, Skills discovery, and login flows.
2. Remove any `pi-agent-core` references from comments and examples.
