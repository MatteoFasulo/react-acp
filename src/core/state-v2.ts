import type * as AcpV2 from "@agentclientprotocol/sdk/experimental/v2";
import type { AcpV2MessageRecord, AcpV2SessionState } from "./types";

const mergeMetadata = (
  previous: Readonly<Record<string, unknown>>,
  patch: Record<string, unknown> | null | undefined,
): Readonly<Record<string, unknown>> => {
  if (patch === undefined) return previous;
  if (patch === null) return {};
  const next = { ...previous };
  for (const [key, value] of Object.entries(patch)) {
    if (value === null) delete next[key];
    else next[key] = value;
  }
  return next;
};

/** Creates an empty protocol-native state snapshot for an ACP v2 session. */
export const createAcpV2SessionState = (sessionId: string): AcpV2SessionState => ({
  sessionId,
  foreground: { state: "idle" },
  stateSynchronizedAfterReplay: false,
  background: null,
  messages: [],
  tools: {},
  plans: {},
  terminals: {},
  terminalOutputChunks: {},
  timeline: [],
  foregroundMessageIds: [],
  completedMessageIds: [],
  configOptions: [],
  availableCommands: [],
  subagents: {},
  sessionMessages: {},
  notices: [],
  compactions: {},
  rawNotifications: [],
  unhandledNotifications: [],
  replayComplete: false,
  pendingInteractions: [],
});

const upsertMessage = (
  state: AcpV2SessionState,
  messageId: string,
  role: AcpV2MessageRecord["role"],
  notification: AcpV2.UpdateSessionNotification,
  operation: "replace" | "append",
  content?: readonly AcpV2.ContentBlock[] | null,
  metadataPatch?: Record<string, unknown> | null,
): AcpV2SessionState => {
  const existing = state.messages.find((message) => message.messageId === messageId);
  const current: AcpV2MessageRecord = existing ?? {
    messageId,
    role,
    content: [],
    metadata: {},
    toolCallIds: [],
    items: [],
    rawNotifications: [],
  };
  const incomingContent = content ?? [];
  const nextContent =
    operation === "append"
      ? [...current.content, ...incomingContent]
      : content === undefined
        ? current.content
        : content === null
          ? []
          : [...content];
  let items = current.items;
  if (operation === "append" && incomingContent.length) {
    items = [
      ...current.items,
      ...incomingContent.map((_, index) => ({
        type: "content" as const,
        index: current.content.length + index,
      })),
    ];
  } else if (operation === "replace" && content !== undefined) {
    const firstContentIndex = current.items.findIndex((item) => item.type === "content");
    const toolItems = current.items.filter((item) => item.type === "tool");
    const insertionIndex =
      firstContentIndex < 0
        ? toolItems.length
        : current.items.slice(0, firstContentIndex).filter((item) => item.type === "tool").length;
    items = [
      ...toolItems.slice(0, insertionIndex),
      ...nextContent.map((_, index) => ({ type: "content" as const, index })),
      ...toolItems.slice(insertionIndex),
    ];
  }
  const nextMessage: AcpV2MessageRecord = {
    ...current,
    role,
    content: nextContent,
    metadata: mergeMetadata(current.metadata, metadataPatch),
    items,
    status: role === "assistant" || role === "thought" ? "running" : current.status,
    rawNotifications: [...current.rawNotifications, notification],
  };
  const wasPresent = existing !== undefined;
  const next = {
    ...state,
    messages: wasPresent
      ? state.messages.map((message) => (message.messageId === messageId ? nextMessage : message))
      : [...state.messages, nextMessage],
    timeline: wasPresent
      ? state.timeline
      : [...state.timeline, { type: "message" as const, id: messageId }],
  };
  if (role === "assistant" || role === "thought") {
    next.foregroundMessageIds = state.foregroundMessageIds.includes(messageId)
      ? state.foregroundMessageIds
      : [...state.foregroundMessageIds, messageId];
  }
  return next;
};

const patchNullableFields = <T extends Record<string, unknown>, K extends keyof T>(
  target: T,
  patch: Partial<T>,
  nullableFields: readonly K[],
): T => {
  const next = { ...target, ...patch };
  for (const key of nullableFields) {
    if (patch[key] === null) Reflect.deleteProperty(next, key);
  }
  return next;
};

const associateToolWithLatestAssistant = (
  state: AcpV2SessionState,
  toolCallId: string,
): AcpV2SessionState => {
  const owner = [...state.messages].reverse().find((message) => message.role === "assistant");
  if (!owner || owner.toolCallIds.includes(toolCallId)) return state;
  return {
    ...state,
    messages: state.messages.map((message) =>
      message.messageId === owner.messageId
        ? {
            ...message,
            toolCallIds: [...message.toolCallIds, toolCallId],
            items: [...message.items, { type: "tool" as const, id: toolCallId }],
          }
        : message,
    ),
    timeline: state.timeline.filter((item) => !(item.type === "tool" && item.id === toolCallId)),
  };
};

const patchTool = (
  state: AcpV2SessionState,
  incoming: AcpV2.ToolCallUpdate,
  notification: AcpV2.UpdateSessionNotification,
): AcpV2SessionState => {
  const previous = state.tools[incoming.toolCallId];
  const initial = previous?.value ?? {
    toolCallId: incoming.toolCallId,
    kind: "other",
    status: "pending",
    content: [],
    locations: [],
  };
  const merged = patchNullableFields(
    initial as Record<string, unknown>,
    incoming as Partial<Record<string, unknown>>,
    ["name", "title", "capabilities"],
  );
  if (incoming.status === null) merged.status = "pending";
  if (incoming.kind === null) merged.kind = "other";
  if (incoming.content === null) merged.content = [];
  if (incoming.locations === null) merged.locations = [];
  merged._meta = mergeMetadata(previous?.value._meta ?? {}, incoming._meta);
  const value = merged as unknown as AcpV2.ToolCallUpdate;
  const tool = {
    toolCallId: incoming.toolCallId,
    value,
    rawNotifications: [...(previous?.rawNotifications ?? []), notification],
  };
  const next = {
    ...state,
    tools: { ...state.tools, [incoming.toolCallId]: tool },
    timeline: previous
      ? state.timeline
      : [...state.timeline, { type: "tool" as const, id: incoming.toolCallId }],
  };
  return associateToolWithLatestAssistant(next, incoming.toolCallId);
};

const appendToolContent = (
  state: AcpV2SessionState,
  toolCallId: string,
  content: AcpV2.ToolCallContent,
  notification: AcpV2.UpdateSessionNotification,
): AcpV2SessionState => {
  const previous = state.tools[toolCallId];
  const value: AcpV2.ToolCallUpdate = {
    ...(previous?.value ?? { toolCallId, kind: "other", status: "pending" }),
    content: [...(previous?.value.content ?? []), content],
  };
  const next = {
    ...state,
    tools: {
      ...state.tools,
      [toolCallId]: {
        toolCallId,
        value,
        rawNotifications: [...(previous?.rawNotifications ?? []), notification],
      },
    },
    timeline: previous
      ? state.timeline
      : [...state.timeline, { type: "tool" as const, id: toolCallId }],
  };
  return associateToolWithLatestAssistant(next, toolCallId);
};

/** Applies one native ACP v2 notification with its patch/upsert semantics. */
export const reduceAcpV2SessionState = (
  input: AcpV2SessionState | undefined,
  notification: AcpV2.UpdateSessionNotification,
): AcpV2SessionState => {
  let state = input ?? createAcpV2SessionState(notification.sessionId);
  const update = notification.update;
  switch (update.sessionUpdate) {
    case "user_message_chunk":
    case "agent_message_chunk":
    case "agent_thought_chunk":
      const chunk = update as AcpV2.ContentChunk & {
        sessionUpdate: "user_message_chunk" | "agent_message_chunk" | "agent_thought_chunk";
      };
      state = upsertMessage(
        state,
        chunk.messageId,
        chunk.sessionUpdate === "user_message_chunk"
          ? "user"
          : chunk.sessionUpdate === "agent_thought_chunk"
            ? "thought"
            : "assistant",
        notification,
        "append",
        [chunk.content],
        undefined,
      );
      break;
    case "user_message":
    case "agent_message":
    case "agent_thought":
      const upsert = update as (AcpV2.UserMessage | AcpV2.AgentMessage | AcpV2.AgentThought) & {
        sessionUpdate: "user_message" | "agent_message" | "agent_thought";
      };
      state = upsertMessage(
        state,
        upsert.messageId,
        upsert.sessionUpdate === "user_message"
          ? "user"
          : upsert.sessionUpdate === "agent_thought"
            ? "thought"
            : "assistant",
        notification,
        "replace",
        upsert.content,
        upsert._meta,
      );
      break;
    case "state_update":
      const snapshot = update as AcpV2.StateUpdate & { sessionUpdate: "state_update" };
      const foreground = { ...snapshot };
      Reflect.deleteProperty(foreground, "sessionUpdate");
      const background = snapshot.background;
      const previousWasIdle = state.foreground.state === "idle";
      const completionIds =
        state.foregroundMessageIds.length > 0
          ? state.foregroundMessageIds
          : state.completedMessageIds;
      state = {
        ...state,
        foreground,
        stateSynchronizedAfterReplay: state.replayComplete,
        ...((snapshot.state === "running" || snapshot.state === "requires_action") &&
        previousWasIdle
          ? { completedMessageIds: [] }
          : {}),
        ...(snapshot.state === "running" || snapshot.state === "idle"
          ? { background: Array.isArray(background) ? background : null }
          : {}),
        ...(snapshot.state === "idle"
          ? {
              messages: state.messages.map((message) =>
                completionIds.includes(message.messageId)
                  ? {
                      ...message,
                      status:
                        snapshot.stopReason === "end_turn"
                          ? ("complete" as const)
                          : snapshot.stopReason === "cancelled"
                            ? ("cancelled" as const)
                            : snapshot.stopReason === "error"
                              ? ("error" as const)
                              : ("other" as const),
                    }
                  : message,
              ),
              foregroundMessageIds: [],
              completedMessageIds: completionIds,
            }
          : {}),
      };
      break;
    case "tool_call_update":
      state = patchTool(state, update as AcpV2.ToolCallUpdate, notification);
      break;
    case "tool_call_content_chunk": {
      const chunk = update as AcpV2.ToolCallContentChunk;
      state = appendToolContent(state, chunk.toolCallId, chunk.content, notification);
      break;
    }
    case "plan_update":
      const plan = update as AcpV2.PlanUpdate & { sessionUpdate: "plan_update" };
      state = { ...state, plans: { ...state.plans, [plan.plan.planId]: plan.plan } };
      break;
    case "plan_removed": {
      const plan = update as AcpV2.PlanRemoved & { sessionUpdate: "plan_removed" };
      const plans = { ...state.plans };
      delete plans[plan.planId];
      state = { ...state, plans };
      break;
    }
    case "terminal_update":
      const terminal = update as AcpV2.TerminalUpdate & { sessionUpdate: "terminal_update" };
      {
        const previous = state.terminals[terminal.terminalId];
        const terminalPatch = { ...terminal };
        Reflect.deleteProperty(terminalPatch, "sessionUpdate");
        const value = patchNullableFields(
          (previous ?? { terminalId: terminal.terminalId }) as Record<string, unknown>,
          terminalPatch as Partial<Record<string, unknown>>,
          ["command", "cwd", "exitStatus", "size", "capabilities"],
        ) as unknown as AcpV2.TerminalUpdate;
        value._meta = mergeMetadata(previous?._meta ?? {}, terminal._meta);
        if (terminal.output !== undefined) {
          if (terminal.output === null) Reflect.deleteProperty(value, "output");
          else value.output = terminal.output;
        }
        state = {
          ...state,
          terminals: { ...state.terminals, [terminal.terminalId]: value },
          ...(terminal.output !== undefined
            ? {
                terminalOutputChunks: {
                  ...state.terminalOutputChunks,
                  [terminal.terminalId]: [],
                },
              }
            : {}),
        };
      }
      break;
    case "terminal_output_chunk":
      const output = update as AcpV2.TerminalOutputChunk;
      state = {
        ...state,
        terminalOutputChunks: {
          ...state.terminalOutputChunks,
          [output.terminalId]: [
            ...(state.terminalOutputChunks[output.terminalId] ?? []),
            output.data,
          ],
        },
      };
      break;
    case "available_commands_update":
      state = {
        ...state,
        availableCommands: (update as AcpV2.AvailableCommandsUpdate).availableCommands,
      };
      break;
    case "config_option_update":
      state = { ...state, configOptions: (update as AcpV2.ConfigOptionUpdate).configOptions };
      break;
    case "session_info_update":
      const infoUpdate = update as AcpV2.SessionInfoUpdate;
      state = {
        ...state,
        info: {
          ...(state.info ?? { sessionId: state.sessionId }),
          ...(infoUpdate.title !== undefined && infoUpdate.title !== null
            ? { title: infoUpdate.title }
            : {}),
          ...(infoUpdate.updatedAt !== undefined && infoUpdate.updatedAt !== null
            ? { updatedAt: infoUpdate.updatedAt }
            : {}),
          ...(infoUpdate._meta !== undefined
            ? { _meta: mergeMetadata(state.info?._meta ?? {}, infoUpdate._meta) }
            : {}),
        },
      };
      if (infoUpdate.title === null) Reflect.deleteProperty(state.info!, "title");
      if (infoUpdate.updatedAt === null) Reflect.deleteProperty(state.info!, "updatedAt");
      break;
    case "usage_update":
      {
        const incoming = update as AcpV2.UsageUpdate;
        const previous = state.usage;
        const usage = { ...(previous ?? {}), ...incoming };
        if (incoming.used === null) delete usage.used;
        if (incoming.size === null) delete usage.size;
        if (incoming.cost === null) delete usage.cost;
        usage._meta = mergeMetadata(previous?._meta ?? {}, incoming._meta);
        state = { ...state, usage };
      }
      break;
    case "subagent_update": {
      const subagent = update as AcpV2.SubagentUpdate;
      const previous = state.subagents[subagent.sessionId];
      const next = { ...(previous ?? { sessionId: subagent.sessionId }), ...subagent };
      for (const key of [
        "title",
        "description",
        "capabilities",
        "state",
        "cwd",
        "additionalDirectories",
      ] as const) {
        if (subagent[key] === null) Reflect.deleteProperty(next, key);
      }
      if (subagent._meta !== undefined) {
        next._meta = mergeMetadata(previous?._meta ?? {}, subagent._meta);
      }
      state = { ...state, subagents: { ...state.subagents, [subagent.sessionId]: next } };
      break;
    }
    case "session_message": {
      const incoming = update as AcpV2.SessionMessage;
      const previous = state.sessionMessages[incoming.messageId];
      const next = { ...(previous ?? { messageId: incoming.messageId }), ...incoming };
      if (incoming.content === null) delete next.content;
      for (const key of [
        "senderSessionId",
        "recipientSessionId",
        "senderMessageId",
        "recipientMessageId",
      ] as const) {
        if (incoming[key] === null) Reflect.deleteProperty(next, key);
      }
      next._meta = mergeMetadata(previous?._meta ?? {}, incoming._meta);
      if (!previous)
        state = {
          ...state,
          timeline: [...state.timeline, { type: "session-message", id: incoming.messageId }],
        };
      state = {
        ...state,
        sessionMessages: { ...state.sessionMessages, [incoming.messageId]: next },
      };
      break;
    }
    case "notice":
      state = { ...state, notices: [...state.notices, update as AcpV2.Notice] };
      break;
    case "compaction_update": {
      const incoming = update as AcpV2.CompactionUpdate;
      const previous = state.compactions[incoming.compactionId];
      const next: AcpV2.CompactionUpdate = {
        ...(previous ?? { compactionId: incoming.compactionId, status: "in_progress" }),
        ...incoming,
        status:
          incoming.status === null
            ? "in_progress"
            : (incoming.status ?? previous?.status ?? "in_progress"),
        summary: incoming.summary === null ? [] : (incoming.summary ?? previous?.summary ?? []),
        _meta: mergeMetadata(previous?._meta ?? {}, incoming._meta),
      };
      if (incoming.error === null) Reflect.deleteProperty(next, "error");
      state = { ...state, compactions: { ...state.compactions, [incoming.compactionId]: next } };
      break;
    }
    case "compaction_summary_chunk": {
      const summary = update as AcpV2.CompactionSummaryChunk;
      const previous = state.compactions[summary.compactionId];
      state = {
        ...state,
        compactions: {
          ...state.compactions,
          [summary.compactionId]: {
            ...(previous ?? { compactionId: summary.compactionId, status: "in_progress" }),
            summary: [...(previous?.summary ?? []), summary.content],
          },
        },
      };
      break;
    }
    case "session_message_chunk": {
      const incoming = update as AcpV2.SessionMessageChunk;
      const previous = state.sessionMessages[incoming.messageId];
      const next: AcpV2.SessionMessage = {
        ...(previous ?? { messageId: incoming.messageId }),
        content: [...(previous?.content ?? []), incoming.content],
      };
      state = {
        ...state,
        sessionMessages: { ...state.sessionMessages, [incoming.messageId]: next },
        ...(previous
          ? {}
          : {
              timeline: [
                ...state.timeline,
                { type: "session-message" as const, id: incoming.messageId },
              ],
            }),
      };
      break;
    }
    case "replay_complete":
      state = { ...state, replayComplete: true, stateSynchronizedAfterReplay: false };
      break;
    default:
      state = { ...state, unhandledNotifications: [...state.unhandledNotifications, notification] };
  }
  return { ...state, rawNotifications: [...state.rawNotifications, notification] };
};
