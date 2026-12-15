# react-acp

> **Unstable fork:** This repository is a fork of [`hafbit/react-acp`](https://github.com/hafbit/react-acp). It is experimental, may change without notice, and is not an official release of the upstream package. The current source checkout has not been published as a new package version.

`react-acp` connects [Agent Client Protocol (ACP)](https://agentclientprotocol.com/) agents to [assistant-ui](https://www.assistant-ui.com/) runtimes. ACP remains the source of truth for sessions and protocol events; the library adapts those events to assistant-ui and exposes React hooks and unstyled UI primitives.

ACP v1 is enabled by default. ACP v2 Preview is opt-in and uses the official TypeScript SDK's experimental v2 entry point. The v2 API may change with future SDK releases.

## Install a published release

The published npm and JSR package is currently version `0.1.9`. It is a prior release and does not include unreleased changes from this repository. Install it with Bun:

```bash
bun add @hafbit/react-acp@0.1.9 @assistant-ui/react react
```

Or with npm:

```bash
npm install @hafbit/react-acp@0.1.9 @assistant-ui/react react
```

The same prior release is available from [JSR](https://jsr.io/@hafbit/react-acp):

```bash
bun add jsr:@hafbit/react-acp@0.1.9 @assistant-ui/react react
```

Registry packages are published by their package maintainer. This repository does not automatically publish releases, and the ACP v2 work in the source tree is not part of `0.1.9`.

## Install this fork from GitHub

To use the unreleased fork in an application, pin it directly to the ACP v2 implementation commit in your `package.json`:

```json
{
  "dependencies": {
    "@hafbit/react-acp": "github:MatteoFasulo/react-acp#9fd8d15",
    "@assistant-ui/react": "^0.15.0",
    "react": "^19.0.0"
  }
}
```

Then install with Bun:

```bash
bun install
```

The GitHub dependency is pinned to a commit, so it does not change when the branch advances. Keep `@assistant-ui/react` and `react` aligned with your application's versions.

## Use the current source checkout

To try the code in this repository before a new registry release, clone and build it:

```bash
git clone https://github.com/MatteoFasulo/react-acp.git
cd react-acp
bun install
bun run build
```

From another local project, install that built checkout by path (adjust the relative path as needed):

```bash
bun add file:../react-acp
```

## Add it to a React app

Create an ACP stream with your existing host or gateway and pass it to `useAcpRuntime`. A browser app cannot launch a local stdio process directly, so the host is responsible for providing a browser-compatible transport such as WebSocket or HTTP streaming.

```tsx
import type { ReactNode } from "react";
import { AssistantRuntimeProvider } from "@assistant-ui/react";
import { useAcpRuntime } from "@hafbit/react-acp";

function AcpProvider({ children }: { children: ReactNode }) {
  const runtime = useAcpRuntime({
    connection: {
      type: "stream",
      createStream: ({ signal }) => connectYourAcpHost({ signal }),
    },
    workspace: { cwd: "/absolute/project/path" },
  });

  return <AssistantRuntimeProvider runtime={runtime}>{children}</AssistantRuntimeProvider>;
}
```

`createStream` must return the official ACP SDK `Stream` type. The host owns authentication secrets, session persistence, filesystem access, and execution. `react-acp` does not launch agents or grant filesystem or terminal permissions.

When the agent or workspace changes, key the provider by its identity so the runtime reconnects with the new configuration:

```tsx
<AcpProvider key={`${agent.id}:${workspace.cwd}`} />
```

## Use ACP v2 Preview

Keep the v1 stream factory alongside the v2 factory if the application should fall back to a v1-only agent. Fallback uses a fresh v1 connection. A `v2-stream` source is also available for a v2-only host.

```tsx
const runtime = useAcpRuntime({
  protocolVersion: 2,
  connection: {
    type: "stream",
    createStream: ({ signal }) => connectV1({ signal }),
    createV2Stream: ({ signal }) => connectV2({ signal }),
  },
  workspace: { cwd: "/absolute/project/path" },
});
```

V2 supports native message and tool updates, reasoning, plans, configuration, commands, usage, permission and elicitation requests, session references, subagent relationships, agent terminal output, structured diffs, and unknown notifications. Image, audio, and resource prompt blocks are sent when supported by the agent's negotiated capabilities. MCP servers and system prompt overrides can be configured through the v2 workspace options when negotiated.

V2 is a Preview protocol. The pinned SDK client initializes as v2; v1 fallback is available when a peer rejects the v2 initialization and the caller provided both stream factories. Pending permission or elicitation requests belong to their original SDK connection. After reconnect, the host or agent must issue a new request if the interaction is still needed. See the [capability matrix](./docs/protocol-capability-matrix.md) and [external host guide](./docs/external-host-adapter.md) for details.

## Runtime API

### `useAcpRuntime(options)`

Creates an assistant-ui runtime. Its main options are:

| Option                                               | Purpose                                                                                   |
| ---------------------------------------------------- | ----------------------------------------------------------------------------------------- |
| `connection`                                         | Select an SDK `stream`, `v2-stream`, or custom v1 `adapter`.                              |
| `workspace`                                          | Set `cwd`, MCP servers, additional directories, and v2 system prompt options.             |
| `protocolVersion`                                    | Choose ACP v1 (default) or opt into v2.                                                   |
| `threadId`                                           | Attach to a controlled existing session.                                                  |
| `onThreadIdChange`                                   | Observe session selection and creation.                                                   |
| `clientCapabilities`, `clientServices`, `clientInfo` | Configure capabilities and host-provided services.                                        |
| `extensions`                                         | Interpret application-owned ACP `_meta` fields without adding vendor assumptions to core. |
| `onError`                                            | Receive asynchronous connection and runtime errors.                                       |

See the exported `AcpRuntimeOptions` type for the full option set.

### Hooks

- `useAcpConnection()` — connection status, errors, capabilities, and reconnect.
- `useAcpSession()` — active v1 session state; v2 session state is available in `useAcpRuntimeExtras().v2Session`.
- `useAcpRuntimeExtras()` — create, select, load, resume, close, delete, cancel, authenticate, configure, and reply to interactions.
- `useAcpAuth()`, `useAcpPermissions()`, `useAcpPlan()`, `useAcpCommands()`, `useAcpModes()`, `useAcpConfigOptions()`, `useAcpUsage()` — focused v1 state and actions.
- `useAcpThreadState()` — full public runtime state.

V2 prompt blocks can be submitted with `extras.promptV2(sessionId, content, idempotencyKey?)`. The standard assistant-ui composer serializes supported text and attachment content based on negotiated prompt capabilities.

### UI primitives

The package includes unstyled components that applications can compose or replace:

- V1: `AcpAuthMethods`, `AcpPermissionList`, `AcpPlan`, `AcpModeSelect`, `AcpConfigOptions`, `AcpCommandMenu`, `AcpUsage`.
- V2: `AcpV2ElicitationList`, `AcpV2ConfigOptions`, `AcpV2CommandMenu`, `AcpV2SessionActivity`.
- ACP artifacts: `AcpToolArtifact`, `AcpDiff`, `AcpTerminal`, `AcpResource`, `AcpUnsupported`, `AcpDataPart`.

## Package entry points

| Import                         | Use                                                                                                |
| ------------------------------ | -------------------------------------------------------------------------------------------------- |
| `@hafbit/react-acp`            | React runtime, hooks, types, and common primitives.                                                |
| `@hafbit/react-acp/core`       | Controller, SDK adapters, reducers, projectors, serializers, and errors for headless integrations. |
| `@hafbit/react-acp/primitives` | Unstyled ACP React components.                                                                     |

```tsx
import { useAcpRuntime, useAcpRuntimeExtras } from "@hafbit/react-acp";
import { AcpThreadController } from "@hafbit/react-acp/core";
import { AcpPermissionList } from "@hafbit/react-acp/primitives";
```

The existing v1 `AcpClientAdapter` integration remains supported. The library does not provide a second execution engine or persistence layer; for externally managed sessions, see the [host adapter example](./docs/external-host-adapter.md).

## Run the example app

From a clone of this repository:

```bash
bun install
bun run --cwd examples/vite dev
```

The Vite workbench demonstrates both protocol versions with local mock agents. Run the full automated check suite with:

```bash
bun run check
```

## Credits and license

This fork builds on [`hafbit/react-acp`](https://github.com/hafbit/react-acp), originally created by [Witon AI](https://github.com/hafbit). The upstream project and its authors retain credit for their original work. This repository is distributed under the [MIT License](./LICENSE); see the repository history for subsequent changes and contributions.
