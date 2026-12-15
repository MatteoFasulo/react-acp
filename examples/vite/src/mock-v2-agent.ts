import {
  agent,
  methods,
  ndJsonStream,
  SessionConfigOption,
  SetSessionConfigOptionRequest,
} from "@agentclientprotocol/sdk/experimental/v2";
import type * as AcpV2 from "@agentclientprotocol/sdk/experimental/v2";

type DemoSession = {
  info: AcpV2.SessionInfo;
  updates: AcpV2.UpdateSessionNotification[];
};

const sessions = new Map<string, DemoSession>();
const connections = new Set<AcpV2.AgentContext>();
const configOptions: AcpV2.SessionConfigOption[] = [
  {
    type: "select",
    configId: "model",
    name: "Model",
    category: "model",
    currentValue: "fast",
    options: [
      { value: "fast", name: "Fast" },
      { value: "smart", name: "Smart" },
    ],
  },
  {
    type: "boolean",
    configId: "verbose",
    name: "Verbose output",
    currentValue: true,
  },
];

const saveUpdate = async (
  session: DemoSession,
  client: AcpV2.AgentContext,
  sessionId: string,
  update: AcpV2.SessionUpdate,
) => {
  session.updates.push({ sessionId, update });
  await client.notify(methods.client.session.update, { sessionId, update });
};

const demoAgent = agent({ name: "react-acp v2 demo" })
  .onConnect((connection) => {
    connection.signal.addEventListener("abort", () => connections.delete(connection.client), {
      once: true,
    });
  })
  .onRequest(methods.agent.initialize, ({ client }) => {
    connections.add(client);
    return {
      protocolVersion: 2,
      info: { name: "react-acp v2 demo", version: "0.2.0" },
      capabilities: {
        session: {
          delete: {},
          title: {},
          additionalDirectories: {},
          systemPrompt: { mode: { override: {} } },
          prompt: { image: {}, audio: {}, embeddedContext: {} },
          mcp: { http: {}, stdio: {} },
        },
      },
    };
  })
  .onRequest(methods.agent.session.list, () => ({
    sessions: [...sessions.values()].map(({ info }) => info),
  }))
  .onRequest(methods.agent.session.new, ({ params }) => {
    const sessionId = crypto.randomUUID();
    const info: AcpV2.SessionInfo = {
      sessionId,
      cwd: params.cwd,
      title: "New v2 session",
      additionalDirectories: params.additionalDirectories,
    };
    sessions.set(sessionId, { info, updates: [] });
    return {
      sessionId,
      configOptions,
      availableCommands: [
        { type: "command", name: "explain", description: "Explain the latest change" },
      ],
    };
  })
  .onRequest(methods.agent.session.resume, async ({ params, client }) => {
    const session = sessions.get(params.sessionId);
    if (!session) throw new Error(`Unknown session ${params.sessionId}`);
    if (params.replayFrom?.type === "start") {
      for (const notification of session.updates) {
        await client.notify(methods.client.session.update, notification);
      }
      await client.notify(methods.client.session.update, {
        sessionId: params.sessionId,
        update: { sessionUpdate: "replay_complete" },
      });
    }
    await client.notify(methods.client.session.update, {
      sessionId: params.sessionId,
      update: { sessionUpdate: "state_update", state: "idle", background: [] },
    });
    return {
      configOptions,
      availableCommands: [
        { type: "command", name: "explain", description: "Explain the latest change" },
      ],
    };
  })
  .onRequest(methods.agent.session.prompt, async ({ params, client }) => {
    const session = sessions.get(params.sessionId);
    if (!session) throw new Error(`Unknown session ${params.sessionId}`);
    const messageId = crypto.randomUUID();
    const assistantMessageId = crypto.randomUUID();
    const childSessionId = crypto.randomUUID();

    await saveUpdate(session, client, params.sessionId, {
      sessionUpdate: "state_update",
      state: "requires_action",
    });
    await client.request(methods.client.session.requestPermission, {
      sessionId: params.sessionId,
      title: "Run the demo workflow",
      description: "The demo will report file changes, a terminal and a child agent.",
      subject: { type: "command", command: "demo-workflow", cwd: session.info.cwd },
      options: [
        { optionId: "allow-once", name: "Run once", kind: "allow_once" },
        { optionId: "reject-once", name: "Reject", kind: "reject_once" },
      ],
    });
    await client.request(methods.client.elicitation.create, {
      mode: "form",
      sessionId: params.sessionId,
      message: "Choose which target the demo should use.",
      requestedSchema: {
        type: "object",
        properties: { target: { type: "string", enum: ["staging", "production"] } },
        required: ["target"],
      },
    });
    await saveUpdate(session, client, params.sessionId, {
      sessionUpdate: "state_update",
      state: "running",
      background: [{ type: "subagent", sessionId: childSessionId }],
    });
    await saveUpdate(session, client, params.sessionId, {
      sessionUpdate: "user_message",
      messageId,
      content: params.prompt,
    });
    await saveUpdate(session, client, params.sessionId, {
      sessionUpdate: "agent_thought_chunk",
      messageId: assistantMessageId,
      content: { type: "text", text: "Planning the v2 demonstration. " },
    });
    await saveUpdate(session, client, params.sessionId, {
      sessionUpdate: "agent_message_chunk",
      messageId: assistantMessageId,
      content: { type: "text", text: "This mock agent is streaming native ACP v2 updates. " },
    });

    await saveUpdate(session, client, params.sessionId, {
      sessionUpdate: "tool_call_update",
      toolCallId: `tool-${messageId}`,
      name: "edit_file",
      title: "Preparing a sample change",
      kind: "edit",
      status: "in_progress",
      rawInput: { path: "/workspace/demo.txt" },
      capabilities: { cancel: {} },
    });
    await saveUpdate(session, client, params.sessionId, {
      sessionUpdate: "subagent_update",
      sessionId: childSessionId,
      title: "Research helper",
      description: "Collects a short note for the parent session.",
      capabilities: { cancel: {} },
      state: { state: "running" },
      cwd: session.info.cwd,
    });
    await saveUpdate(session, client, params.sessionId, {
      sessionUpdate: "tool_call_content_chunk",
      toolCallId: `tool-${messageId}`,
      content: {
        type: "diff",
        changes: [{ operation: "add", path: "/workspace/demo.txt" }],
        patch: { format: "git_patch", text: "+ACP v2 demo output\n" },
      },
    });
    await saveUpdate(session, client, params.sessionId, {
      sessionUpdate: "tool_call_content_chunk",
      toolCallId: `tool-${messageId}`,
      content: { type: "session", sessionId: childSessionId },
    });
    await saveUpdate(session, client, params.sessionId, {
      sessionUpdate: "tool_call_update",
      toolCallId: `tool-${messageId}`,
      status: "completed",
      rawOutput: { written: true },
    });
    await saveUpdate(session, client, params.sessionId, {
      sessionUpdate: "plan_update",
      plan: {
        type: "items",
        planId: `plan-${messageId}`,
        entries: [
          { content: "Inspect prompt blocks", priority: "medium", status: "completed" },
          { content: "Report protocol updates", priority: "medium", status: "completed" },
        ],
      },
    });
    await saveUpdate(session, client, params.sessionId, {
      sessionUpdate: "terminal_update",
      terminalId: `terminal-${messageId}`,
      command: "printf 'ACP v2 terminal output\\n'",
      cwd: session.info.cwd,
      output: { data: "QUNQIHYyIHRlcm1pbmFsIG91dHB1dAo=" },
      capabilities: { cancel: {} },
    });
    await saveUpdate(session, client, params.sessionId, {
      sessionUpdate: "terminal_output_chunk",
      terminalId: `terminal-${messageId}`,
      data: "bW9yZSBvdXRwdXQK",
    });
    await saveUpdate(session, client, params.sessionId, {
      sessionUpdate: "session_message",
      messageId: `handoff-${messageId}`,
      senderSessionId: childSessionId,
      recipientSessionId: params.sessionId,
      content: [{ type: "text", text: "The research helper is done." }],
    });
    await saveUpdate(session, client, params.sessionId, {
      sessionUpdate: "session_message_chunk",
      messageId: `handoff-${messageId}`,
      content: { type: "text", text: " It found one useful note." },
    });
    await saveUpdate(session, client, childSessionId, {
      sessionUpdate: "agent_message",
      messageId: `child-message-${messageId}`,
      content: [{ type: "text", text: "Child session output delivered automatically." }],
    });
    await saveUpdate(session, client, params.sessionId, {
      sessionUpdate: "available_commands_update",
      availableCommands: [
        { type: "command", name: "explain", description: "Explain the sample output" },
      ],
    });
    await saveUpdate(session, client, params.sessionId, {
      sessionUpdate: "config_option_update",
      configOptions,
    });
    await saveUpdate(session, client, params.sessionId, {
      sessionUpdate: "usage_update",
      used: 1200,
      size: 128000,
      cost: { amount: 0.01, currency: "USD" },
    });
    await saveUpdate(session, client, params.sessionId, {
      sessionUpdate: "notice",
      severity: "info",
      title: "Demo workflow completed",
      description: "The mock agent sent message, tool, terminal and subagent updates.",
    });
    await saveUpdate(session, client, params.sessionId, {
      sessionUpdate: "compaction_update",
      compactionId: `compaction-${messageId}`,
      status: "in_progress",
    });
    await saveUpdate(session, client, params.sessionId, {
      sessionUpdate: "compaction_summary_chunk",
      compactionId: `compaction-${messageId}`,
      content: { type: "text", text: "A compacted summary from the demo agent." },
    });
    await saveUpdate(session, client, params.sessionId, {
      sessionUpdate: "compaction_update",
      compactionId: `compaction-${messageId}`,
      status: "completed",
    });
    await saveUpdate(session, client, params.sessionId, {
      sessionUpdate: "_demo_future_update",
      note: "Unknown protocol variants remain available in rawNotifications.",
    });
    await saveUpdate(session, client, params.sessionId, {
      sessionUpdate: "agent_message",
      messageId: assistantMessageId,
      content: [
        {
          type: "text",
          text: `Prompt accepted with ${params.prompt.length} content block(s); the host selected an elicitation response.`,
        },
      ],
    });
    session.info = { ...session.info, updatedAt: new Date().toISOString() };
    await saveUpdate(session, client, params.sessionId, {
      sessionUpdate: "session_info_update",
      title: "ACP v2 demo conversation",
      updatedAt: session.info.updatedAt,
    });
    await saveUpdate(session, client, params.sessionId, {
      sessionUpdate: "state_update",
      state: "idle",
      stopReason: "end_turn",
      background: [],
    });
    return { messageId };
  })
  .onRequest(methods.agent.session.setConfigOption, ({ params }) => {
    const updated = configOptions.map((option) => {
      if (option.configId !== params.configId) return option;
      if (SessionConfigOption.isSelect(option) && SetSessionConfigOptionRequest.isId(params)) {
        return { ...option, currentValue: params.value };
      }
      if (
        SessionConfigOption.isBoolean(option) &&
        SetSessionConfigOptionRequest.isBoolean(params)
      ) {
        return { ...option, currentValue: params.value };
      }
      return option;
    });
    return { configOptions: updated };
  })
  .onRequest(methods.agent.session.close, () => ({}))
  .onRequest(methods.agent.session.delete, ({ params }) => {
    sessions.delete(params.sessionId);
    return {};
  })
  .onRequest(methods.agent.session.setTitle, ({ params }) => {
    const session = sessions.get(params.sessionId);
    if (!session) throw new Error(`Unknown session ${params.sessionId}`);
    session.info = { ...session.info, title: params.title };
    return { title: params.title };
  })
  .onNotification(methods.agent.session.cancel, () => {});

export function createMockV2Stream() {
  const clientToAgent = new TransformStream<Uint8Array, Uint8Array>();
  const agentToClient = new TransformStream<Uint8Array, Uint8Array>();
  void demoAgent.connect(ndJsonStream(agentToClient.writable, clientToAgent.readable));
  return ndJsonStream(clientToAgent.writable, agentToClient.readable);
}

/** Sends output without a `session/prompt` request, as an attached backend may do. */
export async function sendExternalV2Update(sessionId: string): Promise<void> {
  const session = sessions.get(sessionId);
  if (!session) throw new Error(`Unknown session ${sessionId}`);
  const messageId = `external-${crypto.randomUUID()}`;
  const notification: AcpV2.UpdateSessionNotification = {
    sessionId,
    update: { sessionUpdate: "state_update", state: "running", background: [] },
  };
  session.updates.push(notification);
  await Promise.all(
    [...connections].map((connection) =>
      connection.notify(methods.client.session.update, notification),
    ),
  );
  await new Promise((resolve) => setTimeout(resolve, 700));
  const chunk: AcpV2.UpdateSessionNotification = {
    sessionId,
    update: {
      sessionUpdate: "agent_message_chunk",
      messageId,
      content: {
        type: "text",
        text: "This message was initiated by the mock backend without a composer prompt.",
      },
    },
  };
  session.updates.push(chunk);
  await Promise.all(
    [...connections].map((connection) => connection.notify(methods.client.session.update, chunk)),
  );
  const done: AcpV2.UpdateSessionNotification = {
    sessionId,
    update: {
      sessionUpdate: "state_update",
      state: "idle",
      stopReason: "end_turn",
      background: [],
    },
  };
  session.updates.push(done);
  await Promise.all(
    [...connections].map((connection) => connection.notify(methods.client.session.update, done)),
  );
}
