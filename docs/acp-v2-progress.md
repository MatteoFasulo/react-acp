# ACP v2 implementation progress

| Milestone                            | Status                   | Evidence / remaining work                                                                                                                                                                                                                                                                |
| ------------------------------------ | ------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| M1 — Foundation                      | Complete                 | SDK pinned to 2.15.0; v1 controller, reducer, adapter and projection regressions remain green.                                                                                                                                                                                           |
| M2 — Protocol negotiation            | Complete                 | Opt-in, SDK v2 adapter/stream type, initialization and auth negotiation, fresh v1 fallback, v2 session lifecycle. Existing v1 custom adapter integration remains available.                                                                                                              |
| M3 — Execution lifecycle             | Complete                 | Prompt ACK separated from state updates; cancellation, background state, replay completion, selected-session reconnect and non-cancelling disconnect implemented.                                                                                                                        |
| M4 — State management and projection | Complete                 | SDK-native upserts, chunks, nullable patches, ordering, replay snapshots, tools, reasoning, plans, structured diffs, session links, terminals, usage/config/commands and unknown updates are reduced and projected.                                                                      |
| M5 — Advanced interactions           | Complete                 | Permission and elicitation requests, child sessions, negotiated multimodal prompts, supported MCP setup and system prompt options are covered by SDK-backed fixtures and the Vite demo.                                                                                                  |
| M6 — External execution hosts        | Complete with limitation | Arbitrary `threadId` attach, external updates, replay rebuild, state synchronization, disconnect without cancellation and selected-session reconnect are covered. Pending request IDs remain bound to their original SDK connection; the host must reissue interactions after reconnect. |
| M7 — Validation and documentation    | Complete                 | Capability matrix, architecture, host integration and demo coverage updated. `BUN_TMPDIR=/tmp bun run check` passes, including v1/v2 protocol fixtures, Vite build, and all four Playwright scenarios.                                                                                   |

## Decisions and constraints

- Keep v1 SDK schemas, reducer, and projection intact; v2 notifications and records use SDK v2 types.
- Keep session ownership and persistence in the host/agent. Disconnecting a runtime must not imply `session/cancel`.
- Use only official SDK v2 APIs and schema types. The installed `2.15.0` SDK exposes `@agentclientprotocol/sdk/experimental/v2`; v2 remains Preview/experimental.
- ACP v2 remains Preview and opt-in. The official SDK v2 client enforces protocol version 2 and cannot return a lower-version initialization response; fallback works for v1-only peers that reject v2 schema when both stream factories are supplied.
- ACP v2 removes v1 session modes and client-side filesystem/terminal execution APIs. Agent-owned display-only terminal output remains a v2 session update.
- Pending inbound JSON-RPC requests are tied to an SDK connection. External hosts own durable pending interaction records; a reconnect must re-establish any request still requiring a frontend response.

## Follow-up implementation checklist

- [x] Apply ACP v2 upsert, chunk, clear, and snapshot replacement semantics to every recognized update.
- [x] Project native message IDs/status, ordered streaming content, tools, plans, structured diffs, session references, terminals, usage, config/commands and subagent cross-session links.
- [x] Serialize assistant-ui multimodal content and attachments into SDK v2 content blocks only when the agent advertises support.
- [x] Pass supported v2 MCP and system-prompt session setup fields through the SDK and reject unsupported transports/capabilities clearly.
- [x] Verify attachment to arbitrary external session IDs, foreground/background observation, replay/reconnect deduplication, and detach without backend cancellation.
- [x] Exercise permission, elicitation, config changes, prompts, MCP setup, multimodal content and output projection in protocol fixtures and the Vite demo.
- [x] Run `bun run check` and update this checklist with evidence and any concrete SDK blockers.
