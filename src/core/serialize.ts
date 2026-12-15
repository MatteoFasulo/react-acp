import type {
  AgentCapabilities,
  ClientCapabilities,
  ContentBlock,
  McpServer,
} from "@agentclientprotocol/sdk";
import type { AppendMessage } from "@assistant-ui/react";
import type * as AcpV2 from "@agentclientprotocol/sdk/experimental/v2";
import { AcpCapabilityError, AcpInvalidWorkspaceError, AcpUnsupportedContentError } from "./errors";
import type { AcpClientServices, AcpTerminalServices, AcpWorkspace } from "./types";

/** Returns whether every terminal operation required by ACP is implemented. */
export const hasCompleteTerminalServices = (
  terminal: AcpTerminalServices | undefined,
): terminal is AcpTerminalServices =>
  Boolean(
    terminal &&
    typeof terminal.create === "function" &&
    typeof terminal.output === "function" &&
    typeof terminal.release === "function" &&
    typeof terminal.waitForExit === "function" &&
    typeof terminal.kill === "function",
  );

const isAbsolutePath = (value: string) =>
  value.startsWith("/") || /^[A-Za-z]:[\\/]/.test(value) || value.startsWith("\\\\");

/**
 * Validates that the workspace and additional directories use absolute paths.
 * @throws {AcpInvalidWorkspaceError} When any path is relative.
 */
export function validateWorkspace(workspace: AcpWorkspace): void {
  for (const path of [workspace.cwd, ...(workspace.additionalDirectories ?? [])]) {
    if (!isAbsolutePath(path)) throw new AcpInvalidWorkspaceError(path);
  }
  for (const server of workspace.mcpServers ?? []) {
    if (!("type" in server) && !isAbsolutePath(server.command)) {
      throw new AcpInvalidWorkspaceError(server.command);
    }
  }
  for (const server of workspace.v2McpServers ?? []) {
    if (
      server.type === "stdio" &&
      "command" in server &&
      typeof server.command === "string" &&
      !isAbsolutePath(server.command)
    ) {
      throw new AcpInvalidWorkspaceError(server.command);
    }
  }
}

/** Builds advertised ACP client capabilities from host services and overrides. */
export function buildClientCapabilities(
  services: AcpClientServices | undefined,
  additions: ClientCapabilities | undefined,
): ClientCapabilities {
  const fs = services?.fileSystem;
  return {
    ...additions,
    fs:
      fs?.readTextFile || fs?.writeTextFile
        ? {
            readTextFile: Boolean(fs.readTextFile),
            writeTextFile: Boolean(fs.writeTextFile),
          }
        : undefined,
    terminal: hasCompleteTerminalServices(services?.terminal) ? true : undefined,
    session: {
      ...additions?.session,
      configOptions: { boolean: {} },
    },
  };
}

/** Builds the workspace portion of ACP new, load, and resume requests. */
export function buildSessionRequest(
  workspace: AcpWorkspace,
  capabilities?: AgentCapabilities,
): {
  cwd: string;
  mcpServers: McpServer[];
  additionalDirectories?: string[];
} {
  validateWorkspace(workspace);
  if (workspace.v2McpServers?.length || workspace.v2SystemPrompt) {
    throw new AcpCapabilityError("ACP v2 session setup fields");
  }
  for (const server of workspace.mcpServers ?? []) {
    if (!("type" in server)) continue;
    if (server.type === "http" && capabilities?.mcpCapabilities?.http !== true) {
      throw new AcpCapabilityError("MCP HTTP transport");
    }
    if (server.type === "sse" && capabilities?.mcpCapabilities?.sse !== true) {
      throw new AcpCapabilityError("MCP SSE transport");
    }
  }
  return {
    cwd: workspace.cwd,
    mcpServers: [...(workspace.mcpServers ?? [])],
    ...(workspace.additionalDirectories?.length &&
    capabilities?.sessionCapabilities?.additionalDirectories != null
      ? { additionalDirectories: [...workspace.additionalDirectories] }
      : {}),
  };
}

const parseDataUrl = (value: string) => {
  const match = /^data:([^;,]+);base64,(.*)$/s.exec(value);
  return match ? { mimeType: match[1]!, data: match[2]! } : undefined;
};

const ensureCapability = (supported: boolean | undefined, contentType: string) => {
  if (!supported) {
    throw new AcpUnsupportedContentError(
      contentType,
      `The ACP agent did not advertise prompt support for '${contentType}'.`,
    );
  }
};

function serializePart(
  part: AppendMessage["content"][number],
  capabilities: AgentCapabilities | undefined,
): ContentBlock {
  switch (part.type) {
    case "text":
      return { type: "text", text: part.text };
    case "image": {
      ensureCapability(capabilities?.promptCapabilities?.image, "image");
      const parsed = parseDataUrl(part.image);
      if (parsed) return { type: "image", ...parsed };
      return {
        type: "image",
        data: "",
        mimeType: "application/octet-stream",
        uri: part.image,
      };
    }
    case "file": {
      if (part.mimeType.startsWith("audio/")) {
        ensureCapability(capabilities?.promptCapabilities?.audio, "audio");
        const parsed = parseDataUrl(part.data);
        return {
          type: "audio",
          data: parsed?.data ?? part.data,
          mimeType: parsed?.mimeType ?? part.mimeType,
        };
      }
      if (part.sourceType === "url" || /^https?:\/\//i.test(part.data)) {
        return {
          type: "resource_link",
          uri: part.data,
          name: part.filename ?? "resource",
          mimeType: part.mimeType,
        };
      }
      ensureCapability(capabilities?.promptCapabilities?.embeddedContext, "embedded resource");
      return {
        type: "resource",
        resource: {
          uri: part.filename ?? "attachment",
          mimeType: part.mimeType,
          blob: part.data,
        },
      };
    }
    case "audio": {
      ensureCapability(capabilities?.promptCapabilities?.audio, "audio");
      return {
        type: "audio",
        data: part.audio.data,
        mimeType: `audio/${part.audio.format}`,
      };
    }
    case "data": {
      if (part.name === "acp-resource-link") {
        return part.data as ContentBlock;
      }
      if (part.name === "acp-resource") {
        ensureCapability(capabilities?.promptCapabilities?.embeddedContext, "embedded resource");
        return part.data as ContentBlock;
      }
      throw new AcpUnsupportedContentError(`data:${part.name}`);
    }
    default:
      throw new AcpUnsupportedContentError(part.type);
  }
}

/**
 * Serializes one assistant-ui user append into ACP prompt content blocks.
 * @throws {AcpUnsupportedContentError} When role, content, or capability is unsupported.
 */
export function serializeAppendMessage(
  message: AppendMessage,
  capabilities: AgentCapabilities | undefined,
): ContentBlock[] {
  if (message.role !== "user") {
    throw new AcpUnsupportedContentError(
      message.role,
      "ACP session/prompt only accepts user messages from the composer.",
    );
  }
  const parts = [
    ...message.content,
    ...(message.attachments ?? []).flatMap((attachment) => attachment.content ?? []),
  ];
  return parts.map((part) => serializePart(part, capabilities));
}

const parseDataUrlV2 = (value: string) => {
  const match = /^data:([^;,]+);base64,(.*)$/s.exec(value);
  return match ? { mimeType: match[1]!, data: match[2]! } : undefined;
};

const ensureV2Capability = (supported: unknown, contentType: string) => {
  if (supported == null) {
    throw new AcpUnsupportedContentError(
      contentType,
      `The ACP v2 agent did not advertise prompt support for '${contentType}'.`,
    );
  }
};

function serializeStoredContentV2(value: unknown): AcpV2.ContentBlock {
  const content =
    typeof value === "object" && value !== null ? (value as Record<string, unknown>) : undefined;
  if (!content || typeof content.type !== "string") {
    throw new AcpUnsupportedContentError("data:acp-resource");
  }
  switch (content.type) {
    case "text":
      if (typeof content.text === "string") return { type: "text", text: content.text };
      break;
    case "image":
      if (typeof content.data === "string" && typeof content.mimeType === "string") {
        return {
          type: "image",
          data: content.data,
          mimeType: content.mimeType,
          ...(typeof content.uri === "string" ? { uri: content.uri } : {}),
        };
      }
      break;
    case "audio":
      if (typeof content.data === "string" && typeof content.mimeType === "string") {
        return { type: "audio", data: content.data, mimeType: content.mimeType };
      }
      break;
    case "resource_link":
      if (typeof content.uri === "string") {
        return {
          type: "resource_link",
          uri: content.uri,
          name: typeof content.name === "string" ? content.name : content.uri,
          ...(typeof content.title === "string" ? { title: content.title } : {}),
          ...(typeof content.description === "string" ? { description: content.description } : {}),
          ...(typeof content.mimeType === "string" ? { mimeType: content.mimeType } : {}),
        };
      }
      break;
    case "resource": {
      const resource =
        typeof content.resource === "object" && content.resource !== null
          ? (content.resource as Record<string, unknown>)
          : undefined;
      if (!resource || typeof resource.uri !== "string") break;
      if (typeof resource.text === "string") {
        return {
          type: "resource",
          resource: {
            uri: resource.uri,
            text: resource.text,
            ...(typeof resource.mimeType === "string" ? { mimeType: resource.mimeType } : {}),
          },
        };
      }
      if (typeof resource.blob === "string") {
        return {
          type: "resource",
          resource: {
            uri: resource.uri,
            blob: resource.blob,
            ...(typeof resource.mimeType === "string" ? { mimeType: resource.mimeType } : {}),
          },
        };
      }
      break;
    }
  }
  throw new AcpUnsupportedContentError(`data:${content.type}`);
}

function serializeV2Part(
  part: AppendMessage["content"][number],
  capabilities: AcpV2.AgentCapabilities | undefined,
): AcpV2.ContentBlock {
  const prompt = capabilities?.session?.prompt;
  switch (part.type) {
    case "text":
      return { type: "text", text: part.text };
    case "image": {
      ensureV2Capability(prompt?.image, "image");
      const parsed = parseDataUrlV2(part.image);
      return parsed
        ? { type: "image", ...parsed }
        : { type: "image", data: "", mimeType: "application/octet-stream", uri: part.image };
    }
    case "file": {
      if (part.mimeType.startsWith("audio/")) {
        ensureV2Capability(prompt?.audio, "audio");
        const parsed = parseDataUrlV2(part.data);
        return {
          type: "audio",
          data: parsed?.data ?? part.data,
          mimeType: parsed?.mimeType ?? part.mimeType,
        };
      }
      if (part.sourceType === "url" || /^https?:\/\//i.test(part.data)) {
        return {
          type: "resource_link",
          uri: part.data,
          name: part.filename ?? "resource",
          mimeType: part.mimeType,
        };
      }
      ensureV2Capability(prompt?.embeddedContext, "embedded resource");
      return {
        type: "resource",
        resource: {
          uri: part.filename ?? "attachment",
          mimeType: part.mimeType,
          blob: parseDataUrlV2(part.data)?.data ?? part.data,
        },
      };
    }
    case "audio": {
      ensureV2Capability(prompt?.audio, "audio");
      return {
        type: "audio",
        data: part.audio.data,
        mimeType: `audio/${part.audio.format}`,
      };
    }
    case "data": {
      if (part.name === "acp-resource-link") return serializeStoredContentV2(part.data);
      if (part.name === "acp-resource") {
        ensureV2Capability(prompt?.embeddedContext, "embedded resource");
        return serializeStoredContentV2(part.data);
      }
      throw new AcpUnsupportedContentError(`data:${part.name}`);
    }
    default:
      throw new AcpUnsupportedContentError(part.type);
  }
}

/** Serializes assistant-ui composer content into capability-gated ACP v2 blocks. */
export function serializeAppendMessageV2(
  message: AppendMessage,
  capabilities: AcpV2.AgentCapabilities | undefined,
): AcpV2.ContentBlock[] {
  if (message.role !== "user") {
    throw new AcpUnsupportedContentError(
      message.role,
      "ACP v2 session/prompt only accepts user messages from the composer.",
    );
  }
  return [
    ...message.content,
    ...(message.attachments ?? []).flatMap((attachment) => attachment.content ?? []),
  ].map((part) => serializeV2Part(part, capabilities));
}
