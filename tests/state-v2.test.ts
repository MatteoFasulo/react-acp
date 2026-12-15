import type * as AcpV2 from "@agentclientprotocol/sdk/experimental/v2";
import { describe, expect, it } from "vitest";
import { projectAcpV2SessionMessages } from "../src/core/projection";
import { createAcpV2SessionState, reduceAcpV2SessionState } from "../src/core/state-v2";

const update = (
  sessionUpdate: AcpV2.SessionUpdate,
  sessionId = "s1",
): AcpV2.UpdateSessionNotification => ({ sessionId, update: sessionUpdate });

describe("ACP v2 session state", () => {
  it("applies message upserts, chunk appends, metadata patches, and retains raw notifications", () => {
    let state = createAcpV2SessionState("s1");
    state = reduceAcpV2SessionState(
      state,
      update({
        sessionUpdate: "agent_message",
        messageId: "m1",
        content: [{ type: "text", text: "hello" }],
        _meta: { trace: "one", retained: true },
      }),
    );
    state = reduceAcpV2SessionState(
      state,
      update({
        sessionUpdate: "agent_message_chunk",
        messageId: "m1",
        content: { type: "text", text: " world" },
      }),
    );
    state = reduceAcpV2SessionState(
      state,
      update({ sessionUpdate: "agent_message", messageId: "m1", _meta: { trace: null, next: 2 } }),
    );
    expect(state.messages[0]).toMatchObject({
      messageId: "m1",
      content: [
        { type: "text", text: "hello" },
        { type: "text", text: " world" },
      ],
      metadata: { retained: true, next: 2 },
    });
    expect(state.rawNotifications).toHaveLength(3);
  });

  it("patches tool calls and replaces/removes plans while preserving future variants", () => {
    let state = createAcpV2SessionState("s1");
    state = reduceAcpV2SessionState(
      state,
      update({
        sessionUpdate: "tool_call_update",
        toolCallId: "t1",
        status: "in_progress",
        _meta: { a: 1 },
      }),
    );
    state = reduceAcpV2SessionState(
      state,
      update({
        sessionUpdate: "tool_call_update",
        toolCallId: "t1",
        title: "Read",
        _meta: { a: null },
      }),
    );
    state = reduceAcpV2SessionState(
      state,
      update({
        sessionUpdate: "plan_update",
        plan: { type: "markdown", planId: "p1", content: "Plan" },
      }),
    );
    state = reduceAcpV2SessionState(state, update({ sessionUpdate: "plan_removed", planId: "p1" }));
    const future = update({ sessionUpdate: "_future_v2_update", payload: { value: 1 } });
    state = reduceAcpV2SessionState(state, future);
    expect(state.tools.t1?.value).toMatchObject({
      status: "in_progress",
      title: "Read",
      _meta: {},
    });
    expect(state.plans).toEqual({});
    expect(state.unhandledNotifications).toEqual([future]);
    expect(state.rawNotifications.at(-1)).toEqual(future);
  });

  it("keeps foreground and background state native and projects v2 message IDs", () => {
    let state = createAcpV2SessionState("s1");
    state = reduceAcpV2SessionState(
      state,
      update({
        sessionUpdate: "agent_thought",
        messageId: "thought-1",
        content: [{ type: "text", text: "reason" }],
      }),
    );
    state = reduceAcpV2SessionState(
      state,
      update({
        sessionUpdate: "state_update",
        state: "running",
        background: [{ type: "tool_call", toolCallId: "t1" }],
      }),
    );
    expect(state.foreground.state).toBe("running");
    expect(state.background).toEqual([{ type: "tool_call", toolCallId: "t1" }]);
    expect(projectAcpV2SessionMessages(state)[0]).toMatchObject({
      id: "thought-1",
      role: "assistant",
      content: [{ type: "reasoning", text: "reason" }],
      metadata: { custom: { acp: { protocolVersion: 2, messageId: "thought-1" } } },
    });
  });

  it("upserts inter-session messages and retains native child relationships", () => {
    let state = createAcpV2SessionState("parent");
    state = reduceAcpV2SessionState(
      state,
      update({
        sessionUpdate: "subagent_update",
        sessionId: "child",
        title: "Research",
        capabilities: { cancel: {} },
        state: { state: "running" },
      }),
    );
    state = reduceAcpV2SessionState(
      state,
      update({ sessionUpdate: "subagent_update", sessionId: "child", title: null }),
    );
    state = reduceAcpV2SessionState(
      state,
      update({
        sessionUpdate: "session_message",
        messageId: "inter-session-1",
        senderSessionId: "child",
        recipientSessionId: "parent",
        content: [{ type: "text", text: "result" }],
        _meta: { trace: "first" },
      }),
    );
    state = reduceAcpV2SessionState(
      state,
      update({
        sessionUpdate: "session_message_chunk",
        messageId: "inter-session-1",
        content: { type: "text", text: " continued" },
      }),
    );
    expect(state.subagents.child).toMatchObject({
      sessionId: "child",
      capabilities: { cancel: {} },
      state: { state: "running" },
    });
    expect(state.subagents.child).not.toHaveProperty("title");
    expect(state.sessionMessages["inter-session-1"]?.content).toEqual([
      { type: "text", text: "result" },
      { type: "text", text: " continued" },
    ]);
    expect(
      projectAcpV2SessionMessages(state).flatMap((message) =>
        typeof message.content === "string" ? [] : message.content,
      ),
    ).toContainEqual(expect.objectContaining({ name: "acp-v2-session-message" }));
  });

  it("does not project cancelled or failed v2 work as a completed assistant turn", () => {
    let state = createAcpV2SessionState("s1");
    state = reduceAcpV2SessionState(
      state,
      update({
        sessionUpdate: "agent_message",
        messageId: "m1",
        content: [{ type: "text", text: "partial" }],
      }),
    );
    state = reduceAcpV2SessionState(
      state,
      update({ sessionUpdate: "state_update", state: "idle", stopReason: "cancelled" }),
    );
    expect(projectAcpV2SessionMessages(state)[0]?.status).toEqual({
      type: "incomplete",
      reason: "cancelled",
    });
  });

  it("applies nullable tool and terminal patches and replaces terminal snapshots", () => {
    let state = createAcpV2SessionState("s1");
    state = reduceAcpV2SessionState(
      state,
      update({
        sessionUpdate: "agent_message",
        messageId: "m1",
        content: [{ type: "text", text: "working" }],
      }),
    );
    state = reduceAcpV2SessionState(
      state,
      update({
        sessionUpdate: "tool_call_update",
        toolCallId: "t1",
        name: "run",
        title: "Run command",
        kind: "execute",
        status: "in_progress",
        content: [{ type: "diff", changes: [{ operation: "add", path: "/workspace/a.ts" }] }],
        locations: [{ path: "/workspace/a.ts" }],
        capabilities: { cancel: {} },
        _meta: { trace: "one" },
      }),
    );
    state = reduceAcpV2SessionState(
      state,
      update({
        sessionUpdate: "tool_call_update",
        toolCallId: "t1",
        name: null,
        title: null,
        kind: null,
        status: null,
        content: null,
        locations: null,
        capabilities: null,
        _meta: null,
      }),
    );
    expect(state.tools.t1?.value).toMatchObject({
      kind: "other",
      status: "pending",
      content: [],
      locations: [],
      _meta: {},
    });
    expect(state.tools.t1?.value).not.toHaveProperty("name");
    expect(state.tools.t1?.value).not.toHaveProperty("title");
    expect(state.tools.t1?.value).not.toHaveProperty("capabilities");

    state = reduceAcpV2SessionState(
      state,
      update({
        sessionUpdate: "terminal_update",
        terminalId: "term1",
        command: "npm test",
        output: { data: "c25hcHNob3Q=" },
        exitStatus: { exitCode: 0 },
        size: { rows: 24, cols: 80 },
        capabilities: { cancel: {} },
        _meta: { label: "test" },
      }),
    );
    state = reduceAcpV2SessionState(
      state,
      update({ sessionUpdate: "terminal_output_chunk", terminalId: "term1", data: "b2xk" }),
    );
    state = reduceAcpV2SessionState(
      state,
      update({
        sessionUpdate: "terminal_update",
        terminalId: "term1",
        command: null,
        output: { data: "bmV3" },
        exitStatus: null,
        size: null,
        capabilities: null,
        _meta: { label: null },
      }),
    );
    expect(state.terminals.term1).toMatchObject({
      terminalId: "term1",
      output: { data: "bmV3" },
      _meta: {},
    });
    expect(state.terminals.term1).not.toHaveProperty("command");
    expect(state.terminals.term1).not.toHaveProperty("exitStatus");
    expect(state.terminals.term1).not.toHaveProperty("size");
    expect(state.terminals.term1).not.toHaveProperty("capabilities");
    expect(state.terminalOutputChunks.term1).toEqual([]);
  });

  it("tracks foreground completion after replay and patches compaction summaries by ID", () => {
    let state = createAcpV2SessionState("s1");
    state = reduceAcpV2SessionState(
      state,
      update({
        sessionUpdate: "agent_message_chunk",
        messageId: "m1",
        content: { type: "text", text: "done" },
      }),
    );
    state = reduceAcpV2SessionState(state, update({ sessionUpdate: "replay_complete" }));
    expect(state.stateSynchronizedAfterReplay).toBe(false);
    state = reduceAcpV2SessionState(
      state,
      update({ sessionUpdate: "state_update", state: "idle", stopReason: "end_turn" }),
    );
    expect(state.stateSynchronizedAfterReplay).toBe(true);
    expect(state.messages[0]?.status).toBe("complete");
    state = reduceAcpV2SessionState(
      state,
      update({
        sessionUpdate: "compaction_update",
        compactionId: "compact-1",
        status: "in_progress",
        summary: [{ type: "text", text: "before" }],
        _meta: { trace: "one" },
      }),
    );
    state = reduceAcpV2SessionState(
      state,
      update({
        sessionUpdate: "compaction_summary_chunk",
        compactionId: "compact-1",
        content: { type: "text", text: " after" },
      }),
    );
    state = reduceAcpV2SessionState(
      state,
      update({
        sessionUpdate: "compaction_update",
        compactionId: "compact-1",
        status: null,
        summary: [{ type: "text", text: "replacement" }],
        error: "temporary",
        _meta: { trace: null, next: true },
      }),
    );
    expect(state.compactions["compact-1"]).toMatchObject({
      status: "in_progress",
      summary: [{ type: "text", text: "replacement" }],
      _meta: { next: true },
    });
    expect(state.compactions["compact-1"]).toHaveProperty("error", "temporary");
    state = reduceAcpV2SessionState(
      state,
      update({ sessionUpdate: "compaction_update", compactionId: "compact-1", error: null }),
    );
    expect(state.compactions["compact-1"]).not.toHaveProperty("error");
  });

  it("projects native tool content, plans, configuration, usage, and relationships", () => {
    let state = createAcpV2SessionState("parent");
    state = reduceAcpV2SessionState(
      state,
      update(
        {
          sessionUpdate: "agent_message",
          messageId: "assistant-1",
          content: [{ type: "text", text: "Working" }],
        },
        "parent",
      ),
    );
    state = reduceAcpV2SessionState(
      state,
      update(
        {
          sessionUpdate: "subagent_update",
          sessionId: "child",
          title: "Research",
          state: { state: "running" },
        },
        "parent",
      ),
    );
    state = reduceAcpV2SessionState(
      state,
      update(
        {
          sessionUpdate: "tool_call_update",
          toolCallId: "tool-1",
          kind: "execute",
          status: "in_progress",
        },
        "parent",
      ),
    );
    state = reduceAcpV2SessionState(
      state,
      update(
        {
          sessionUpdate: "tool_call_content_chunk",
          toolCallId: "tool-1",
          content: {
            type: "diff",
            changes: [{ operation: "add", path: "/workspace/new.ts" }],
            patch: { format: "git_patch", text: "+new" },
          },
        },
        "parent",
      ),
    );
    state = reduceAcpV2SessionState(
      state,
      update(
        {
          sessionUpdate: "tool_call_content_chunk",
          toolCallId: "tool-1",
          content: { type: "session", sessionId: "child" },
        },
        "parent",
      ),
    );
    state = reduceAcpV2SessionState(
      state,
      update(
        {
          sessionUpdate: "agent_message_chunk",
          messageId: "assistant-1",
          content: { type: "text", text: " done" },
        },
        "parent",
      ),
    );
    state = reduceAcpV2SessionState(
      state,
      update(
        {
          sessionUpdate: "plan_update",
          plan: { type: "markdown", planId: "plan-1", content: "Plan" },
        },
        "parent",
      ),
    );
    state = reduceAcpV2SessionState(
      state,
      update(
        {
          sessionUpdate: "config_option_update",
          configOptions: [
            { type: "boolean", configId: "thinking", name: "Thinking", currentValue: true },
          ],
        },
        "parent",
      ),
    );
    state = reduceAcpV2SessionState(
      state,
      update({ sessionUpdate: "usage_update", used: 10, size: 100 }, "parent"),
    );
    state = reduceAcpV2SessionState(
      state,
      update(
        {
          sessionUpdate: "session_message",
          messageId: "sm-1",
          senderSessionId: "child",
          recipientSessionId: "parent",
          content: [{ type: "text", text: "result" }],
        },
        "parent",
      ),
    );
    const projected = projectAcpV2SessionMessages(state);
    const assistant = projected.find((message) => message.id === "assistant-1");
    expect(assistant?.content).toContainEqual(
      expect.objectContaining({ type: "tool-call", toolCallId: "tool-1" }),
    );
    if (typeof assistant?.content === "string")
      throw new Error("Expected projected content parts.");
    expect(assistant?.content.map((part) => part.type)).toEqual(["text", "tool-call", "text"]);
    const tool =
      typeof assistant?.content === "string"
        ? undefined
        : assistant?.content.find((part) => part.type === "tool-call");
    expect(tool).toMatchObject({
      artifact: {
        acp: {
          content: [
            { name: "acp-v2-diff" },
            {
              name: "acp-v2-session-reference",
              data: { sessionId: "child", subagent: { title: "Research" } },
            },
          ],
        },
      },
    });
    const allParts = projected.flatMap((message) =>
      typeof message.content === "string" ? [] : message.content,
    );
    expect(allParts).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ name: "acp-v2-plan" }),
        expect.objectContaining({ name: "acp-v2-session-message-link" }),
        expect.objectContaining({ name: "acp-v2-config-options" }),
        expect.objectContaining({ name: "acp-v2-usage" }),
      ]),
    );
  });
});
