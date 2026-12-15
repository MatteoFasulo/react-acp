"use client";

import type { ComponentPropsWithoutRef, ReactElement, ReactNode } from "react";
import { useState } from "react";
import {
  useAcpAuth,
  useAcpCommands,
  useAcpConfigOptions,
  useAcpModes,
  useAcpPermissions,
  useAcpPlan,
  useAcpRuntimeExtras,
  useAcpUsage,
  useAcpV2Interactions,
  useAcpV2Session,
} from "../hooks";
import type { AcpV2PendingInteraction } from "../core/types";

type DivProps = ComponentPropsWithoutRef<"div">;

const objectRecord = (value: unknown): Record<string, unknown> | undefined =>
  typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;

const renderV2ConfigChoices = (choices: readonly unknown[]): ReactNode[] =>
  choices.flatMap((item, index) => {
    const record = objectRecord(item);
    if (!record) return [];
    if (
      typeof record.groupId === "string" &&
      typeof record.name === "string" &&
      Array.isArray(record.options)
    ) {
      return [
        <optgroup key={record.groupId} label={record.name}>
          {renderV2ConfigChoices(record.options)}
        </optgroup>,
      ];
    }
    if (typeof record.value === "string" && typeof record.name === "string") {
      return [
        <option key={`${record.value}-${index}`} value={record.value}>
          {record.name}
        </option>,
      ];
    }
    return [];
  });

const v2PermissionOptions = (request: unknown): { optionId: string; name: string }[] => {
  if (typeof request !== "object" || request === null || !("options" in request)) return [];
  const options: unknown = request.options;
  if (!Array.isArray(options)) return [];
  return options.flatMap((option: unknown) => {
    if (typeof option !== "object" || option === null) return [];
    if (
      !("optionId" in option) ||
      typeof option.optionId !== "string" ||
      !("name" in option) ||
      typeof option.name !== "string"
    )
      return [];
    return [{ optionId: option.optionId, name: option.name }];
  });
};

const v2PermissionTitle = (request: unknown): string => {
  if (typeof request !== "object" || request === null || !("title" in request)) {
    return "Agent permission";
  }
  return typeof request.title === "string" ? request.title : "Agent permission";
};

/**
 * Renders advertised authentication methods as buttons.
 * Returns `null` when authentication is not required.
 */
export function AcpAuthMethods({ children, ...props }: DivProps): ReactElement | null {
  const auth = useAcpAuth();
  if (!auth.required) return null;
  return (
    <div {...props}>
      {children}
      {auth.methods.map((method) => {
        const methodId = "methodId" in method ? method.methodId : method.id;
        return (
          <button type="button" key={methodId} onClick={() => void auth.authenticate(methodId)}>
            {method.name}
          </button>
        );
      })}
    </div>
  );
}

/**
 * Renders pending ACP tool-permission options for the active session.
 * Returns `null` when no permission is pending.
 */
export function AcpPermissionList({ children, ...props }: DivProps): ReactElement | null {
  const { pending, reply } = useAcpPermissions();
  const extras = useAcpRuntimeExtras();
  const v2Pending = useAcpV2Interactions().filter(
    (interaction) => interaction.kind === "permission",
  );
  if (!pending.length && !v2Pending.length) return null;
  return (
    <div {...props}>
      {children}
      {pending.map(({ request }) => (
        <fieldset key={request.toolCall.toolCallId}>
          <legend>{request.toolCall.title ?? request.toolCall.toolCallId}</legend>
          {request.options.map((option) => (
            <button
              type="button"
              key={option.optionId}
              onClick={() => void reply(request.toolCall.toolCallId, option.optionId)}
            >
              {option.name}
            </button>
          ))}
          <button type="button" onClick={() => void reply(request.toolCall.toolCallId)}>
            Cancel
          </button>
        </fieldset>
      ))}
      {v2Pending.map((interaction) => {
        const requestId = interaction.requestId;
        const options = v2PermissionOptions(interaction.request);
        if (requestId === null || options.length === 0) return null;
        return (
          <fieldset key={`v2-${requestId}`}>
            <legend>{v2PermissionTitle(interaction.request)}</legend>
            {options.map((option) => (
              <button
                type="button"
                key={option.optionId}
                onClick={() => extras.replyToV2Permission(requestId, option.optionId)}
              >
                {option.name}
              </button>
            ))}
            <button type="button" onClick={() => extras.replyToV2Permission(requestId)}>
              Cancel
            </button>
          </fieldset>
        );
      })}
    </div>
  );
}

function AcpV2ElicitationPrompt({
  interaction,
}: {
  interaction: AcpV2PendingInteraction;
}): ReactElement {
  const extras = useAcpRuntimeExtras();
  const [content, setContent] = useState("{}");
  if (interaction.kind !== "elicitation") return <></>;
  const requestId = interaction.requestId;
  const request = interaction.request;
  const isUrl = request.mode === "url" && "url" in request && typeof request.url === "string";
  const url = "url" in request && typeof request.url === "string" ? request.url : undefined;
  const schema = "requestedSchema" in request ? request.requestedSchema : undefined;
  const message =
    typeof request.message === "string" ? request.message : "The agent requests input.";
  let parsed: Record<string, unknown> | undefined;
  try {
    const value: unknown = JSON.parse(content);
    if (typeof value === "object" && value !== null && !Array.isArray(value)) {
      parsed = value as Record<string, unknown>;
    }
  } catch {
    parsed = undefined;
  }
  return (
    <fieldset>
      <legend>Agent needs input</legend>
      <p>{message}</p>
      {isUrl ? (
        <a href={url} target="_blank" rel="noreferrer">
          Continue at {url}
        </a>
      ) : (
        <>
          <pre>{JSON.stringify(schema, null, 2)}</pre>
          <textarea
            aria-label="Elicitation response JSON"
            value={content}
            onChange={(event) => setContent(event.currentTarget.value)}
          />
        </>
      )}
      {requestId !== null ? (
        <>
          <button
            type="button"
            disabled={!isUrl && parsed === undefined}
            onClick={() =>
              extras.replyToV2Elicitation(
                requestId,
                isUrl ? { action: "accept" } : { action: "accept", content: parsed },
              )
            }
          >
            Accept
          </button>
          <button
            type="button"
            onClick={() => extras.replyToV2Elicitation(requestId, { action: "decline" })}
          >
            Decline
          </button>
          <button
            type="button"
            onClick={() => extras.replyToV2Elicitation(requestId, { action: "cancel" })}
          >
            Cancel
          </button>
        </>
      ) : null}
    </fieldset>
  );
}

/** Renders ACP v2 form and URL elicitation requests with explicit responses. */
export function AcpV2ElicitationList({ children, ...props }: DivProps): ReactElement | null {
  const pending = useAcpV2Interactions().filter(
    (interaction) => interaction.kind === "elicitation",
  );
  if (!pending.length) return null;
  return (
    <div {...props}>
      {children}
      {pending.map((interaction) =>
        interaction.requestId === null ? null : (
          <AcpV2ElicitationPrompt
            key={`${typeof interaction.requestId}:${interaction.requestId}`}
            interaction={interaction}
          />
        ),
      )}
    </div>
  );
}

/** Renders all advertised ACP v2 configuration option types known to the SDK. */
export function AcpV2ConfigOptions({ children, ...props }: DivProps): ReactElement | null {
  const session = useAcpV2Session();
  const extras = useAcpRuntimeExtras();
  const options = session?.configOptions ?? [];
  if (!options.length) return null;
  return (
    <div {...props}>
      {children}
      {options.map((option) => (
        <label key={option.configId} title={option.description ?? undefined}>
          <span>{option.name}</span>
          {option.type === "boolean" &&
          "currentValue" in option &&
          typeof option.currentValue === "boolean" ? (
            <input
              type="checkbox"
              checked={option.currentValue}
              onChange={(event) =>
                void extras.setConfigOption(option.configId, event.currentTarget.checked)
              }
            />
          ) : option.type === "select" &&
            "currentValue" in option &&
            typeof option.currentValue === "string" &&
            "options" in option &&
            Array.isArray(option.options) ? (
            <select
              value={option.currentValue}
              onChange={(event) =>
                void extras.setConfigOption(option.configId, event.currentTarget.value)
              }
            >
              {renderV2ConfigChoices(option.options)}
            </select>
          ) : (
            <code>{option.type}</code>
          )}
        </label>
      ))}
    </div>
  );
}

/** Renders the ACP v2 commands advertised for the active session. */
export function AcpV2CommandMenu({
  onSelect,
  children,
  ...props
}: Omit<DivProps, "onSelect"> & { onSelect?: (prompt: string) => void }): ReactElement | null {
  const commands = useAcpV2Session()?.availableCommands ?? [];
  if (!commands.length) return null;
  return (
    <div {...props}>
      {children}
      {commands.flatMap((command) =>
        command.type === "command" ? (
          <button
            type="button"
            key={command.name}
            title={command.description}
            onClick={() => onSelect?.(`/${command.name}`)}
          >
            /{command.name}
          </button>
        ) : (
          []
        ),
      )}
    </div>
  );
}

/** Displays ACP v2 plans, terminals, background work, and extension updates. */
export function AcpV2SessionActivity({ children, ...props }: DivProps): ReactElement | null {
  const session = useAcpV2Session();
  const extras = useAcpRuntimeExtras();
  if (!session) return null;
  const hasActivity =
    Object.keys(session.plans).length > 0 ||
    Object.keys(session.terminals).length > 0 ||
    session.background !== null ||
    session.notices.length > 0 ||
    Object.keys(session.compactions).length > 0;
  if (!hasActivity) return null;
  return (
    <section {...props}>
      {children}
      <h3>ACP v2 activity</h3>
      <pre>
        {JSON.stringify(
          {
            foreground: session.foreground,
            background: session.background,
            plans: session.plans,
            terminals: session.terminals,
            terminalOutputChunks: session.terminalOutputChunks,
            notices: session.notices,
            compactions: session.compactions,
          },
          null,
          2,
        )}
      </pre>
      {Object.values(session.subagents).map((subagent) => (
        <div key={subagent.sessionId}>
          <strong>{subagent.title ?? subagent.sessionId}</strong>
          {subagent.description ? <p>{subagent.description}</p> : null}
          {subagent.capabilities?.cancel != null ? (
            <button type="button" onClick={() => void extras.cancelSession(subagent.sessionId)}>
              Cancel {subagent.title ?? subagent.sessionId}
            </button>
          ) : null}
        </div>
      ))}
      {Object.values(session.tools).map((tool) =>
        tool.value.capabilities?.cancel != null ? (
          <button
            type="button"
            key={`tool-${tool.toolCallId}`}
            onClick={() => void extras.cancelV2ToolCall(session.sessionId, tool.toolCallId)}
          >
            Cancel {tool.value.title ?? tool.toolCallId}
          </button>
        ) : null,
      )}
      {Object.values(session.terminals).map((terminal) =>
        terminal.capabilities?.cancel != null ? (
          <button
            type="button"
            key={`terminal-${terminal.terminalId}`}
            onClick={() => void extras.cancelV2Terminal(session.sessionId, terminal.terminalId)}
          >
            Cancel terminal {terminal.terminalId}
          </button>
        ) : null,
      )}
    </section>
  );
}

/** Renders the latest ACP plan as an ordered list, or `null` when absent. */
export function AcpPlan({ children, ...props }: DivProps): ReactElement | null {
  const plan = useAcpPlan();
  if (!plan) return null;
  return (
    <div {...props}>
      {children}
      <ol>
        {plan.entries.map((entry, index) => (
          <li
            key={`${index}:${entry.content}`}
            data-status={entry.status}
            data-priority={entry.priority}
          >
            {entry.content}
          </li>
        ))}
      </ol>
    </div>
  );
}

/** Renders the active session's advertised modes as an unstyled select. */
export function AcpModeSelect(
  props: Omit<ComponentPropsWithoutRef<"select">, "value" | "onChange">,
): ReactElement | null {
  const modes = useAcpModes();
  const extras = useAcpRuntimeExtras();
  const readOnly = extras.session?.access.mode === "read-only";
  if (!modes) return null;
  return (
    <select
      {...props}
      disabled={props.disabled || readOnly}
      value={modes.currentModeId}
      onChange={(event) => void extras.setMode(event.currentTarget.value)}
    >
      {modes.availableModes.map((mode) => (
        <option key={mode.id} value={mode.id} title={mode.description ?? undefined}>
          {mode.name}
        </option>
      ))}
    </select>
  );
}

/** Renders advertised boolean and select configuration options for the session. */
export function AcpConfigOptions({ children, ...props }: DivProps): ReactElement | null {
  const options = useAcpConfigOptions();
  const extras = useAcpRuntimeExtras();
  const readOnly = extras.session?.access.mode === "read-only";
  if (!options.length) return null;
  return (
    <div {...props}>
      {children}
      {options.map((option) => (
        <label key={option.id} title={option.description ?? undefined}>
          <span>{option.name}</span>
          {option.type === "boolean" ? (
            <input
              type="checkbox"
              disabled={readOnly}
              checked={option.currentValue}
              onChange={(event) =>
                void extras.setConfigOption(option.id, event.currentTarget.checked)
              }
            />
          ) : (
            <select
              disabled={readOnly}
              value={option.currentValue}
              onChange={(event) =>
                void extras.setConfigOption(option.id, event.currentTarget.value)
              }
            >
              {option.options.flatMap((item) =>
                "group" in item ? (
                  <optgroup key={item.group} label={item.name}>
                    {item.options.map((nested) => (
                      <option key={nested.value} value={nested.value}>
                        {nested.name}
                      </option>
                    ))}
                  </optgroup>
                ) : (
                  <option key={item.value} value={item.value}>
                    {item.name}
                  </option>
                ),
              )}
            </select>
          )}
        </label>
      ))}
    </div>
  );
}

/** Renders advertised slash commands and reports the selected prompt text. */
export function AcpCommandMenu({
  onSelect,
  children,
  ...props
}: DivProps & { onSelect?: (prompt: string) => void }): ReactElement | null {
  const commands = useAcpCommands();
  if (!commands.length) return null;
  return (
    <div {...props}>
      {children}
      {commands.map((command) => (
        <button
          type="button"
          key={command.name}
          title={command.description}
          onClick={() => onSelect?.(`/${command.name}`)}
        >
          /{command.name}
        </button>
      ))}
    </div>
  );
}

/** Renders the latest ACP usage update with an optional custom render function. */
export function AcpUsage({
  render,
  ...props
}: DivProps & {
  render?: (usage: NonNullable<ReturnType<typeof useAcpUsage>>) => ReactNode;
}): ReactElement | null {
  const usage = useAcpUsage();
  if (!usage) return null;
  return (
    <div {...props}>
      {render?.(usage) ?? (
        <span>
          {usage.used}/{usage.size}
          {usage.cost ? ` · ${usage.cost.amount} ${usage.cost.currency}` : ""}
        </span>
      )}
    </div>
  );
}

type AcpArtifact = {
  acp?: {
    title?: string;
    kind?: string;
    status?: string;
    content?: readonly unknown[];
    locations?: readonly unknown[];
    rawInput?: unknown;
    rawOutput?: unknown;
  };
};

/** Renders the ACP metadata retained on an assistant-ui tool-call artifact. */
export function AcpToolArtifact({
  artifact,
  ...props
}: DivProps & { artifact: unknown }): ReactElement | null {
  const acp = (artifact as AcpArtifact | null)?.acp;
  if (!acp) return null;
  return (
    <div {...props} data-kind={acp.kind} data-status={acp.status}>
      {acp.title ? <strong>{acp.title}</strong> : null}
      {acp.content?.map((part, index) => (
        <pre key={index}>{JSON.stringify(part, null, 2)}</pre>
      ))}
    </div>
  );
}

/** Renders an ACP data part as readable JSON with a stable data attribute. */
export function AcpDataPart({
  name,
  data,
  ...props
}: DivProps & { name: string; data: unknown }): ReactElement {
  return (
    <div {...props} data-acp-part={name}>
      <pre>{JSON.stringify(data, null, 2)}</pre>
    </div>
  );
}

/** Renders a protocol or tool diff value without applying visual styling. */
export function AcpDiff({ diff, ...props }: DivProps & { diff: unknown }): ReactElement {
  return (
    <div {...props} data-acp-part="diff">
      <pre>{typeof diff === "string" ? diff : JSON.stringify(diff, null, 2)}</pre>
    </div>
  );
}

/** Renders retained ACP terminal data as readable JSON. */
export function AcpTerminal({
  terminal,
  ...props
}: DivProps & { terminal: unknown }): ReactElement {
  return (
    <div {...props} data-acp-part="terminal">
      <pre>{JSON.stringify(terminal, null, 2)}</pre>
    </div>
  );
}

type ResourceLike = {
  type?: string;
  uri?: string;
  name?: string;
  title?: string | null;
};

/** Renders an ACP resource link or retained resource value. */
export function AcpResource({
  resource,
  ...props
}: DivProps & { resource: unknown }): ReactElement {
  const value = resource as ResourceLike | null;
  if (value?.type === "resource_link" && value.uri) {
    return (
      <div {...props} data-acp-part="resource">
        <a href={value.uri}>{value.title ?? value.name ?? value.uri}</a>
      </div>
    );
  }
  return (
    <div {...props} data-acp-part="resource">
      <pre>{JSON.stringify(resource, null, 2)}</pre>
    </div>
  );
}

/** Renders a forward-compatible ACP value not interpreted by this package. */
export function AcpUnsupported({ value, ...props }: DivProps & { value: unknown }): ReactElement {
  return (
    <div {...props} data-acp-part="unsupported">
      <pre>{JSON.stringify(value, null, 2)}</pre>
    </div>
  );
}
