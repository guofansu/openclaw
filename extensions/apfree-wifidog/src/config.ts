import { Type, type Static } from "@sinclair/typebox";
import { Value } from "@sinclair/typebox/value";
import type { OpenClawPluginConfigSchema } from "openclaw/plugin-sdk/plugin-entry";
import type { AwasConfig } from "./awas-proxy.js";

const DEFAULT_BIND = "127.0.0.1";
const DEFAULT_PATH = "/ws/wifidogx";
const DEFAULT_PORT = 8001;
const DEFAULT_TIMEOUT_MS = 10_000;
const DEFAULT_MAX_PAYLOAD_BYTES = 256 * 1024;

// AWAS (Auth WebSocket Server) defaults
const DEFAULT_AWAS_HOST = "127.0.0.1";
const DEFAULT_AWAS_PORT = 80;
const DEFAULT_AWAS_PATH = "/ws/wifidogx";

export const ApFreeWifidogConfigSchema = Type.Object(
  {
    enabled: Type.Optional(Type.Boolean()),
    bind: Type.Optional(Type.String({ minLength: 1 })),
    port: Type.Optional(Type.Integer({ minimum: 1, maximum: 65_535 })),
    path: Type.Optional(Type.String({ minLength: 1 })),
    allowDeviceIds: Type.Optional(Type.Array(Type.String({ minLength: 1 }))),
    requestTimeoutMs: Type.Optional(Type.Integer({ minimum: 1000, maximum: 120_000 })),
    maxPayloadBytes: Type.Optional(Type.Integer({ minimum: 1024, maximum: 1_048_576 })),
    // AWAS auth server proxy configuration
    awasEnabled: Type.Optional(Type.Boolean()),
    awasHost: Type.Optional(Type.String({ minLength: 1 })),
    awasPort: Type.Optional(Type.Integer({ minimum: 1, maximum: 65_535 })),
    awasPath: Type.Optional(Type.String({ minLength: 1 })),
    awasSsl: Type.Optional(Type.Boolean()),
  },
  { additionalProperties: false },
);

type ApFreeWifidogConfigInput = Static<typeof ApFreeWifidogConfigSchema>;

export type ResolvedApFreeWifidogConfig = {
  enabled: boolean;
  bind: string;
  port: number;
  path: string;
  allowDeviceIds: string[];
  requestTimeoutMs: number;
  maxPayloadBytes: number;
  awas: AwasConfig;
};

function normalizePath(input: string | undefined): string {
  const trimmed = input?.trim() || DEFAULT_PATH;
  if (trimmed.startsWith("/")) {
    return trimmed;
  }
  return `/${trimmed}`;
}

function uniqSorted(values: readonly string[] | undefined): string[] {
  return [...new Set((values ?? []).map((value) => value.trim()).filter(Boolean))].toSorted();
}

export function resolveApFreeWifidogConfig(input: unknown): ResolvedApFreeWifidogConfig {
  const parsed = Value.Check(ApFreeWifidogConfigSchema, input)
    ? (input as ApFreeWifidogConfigInput)
    : {};

  return {
    // Keep bridge enabled by default when plugin is loaded unless explicitly disabled.
    enabled: parsed.enabled !== false,
    bind: parsed.bind?.trim() || DEFAULT_BIND,
    port: parsed.port ?? DEFAULT_PORT,
    path: normalizePath(parsed.path),
    allowDeviceIds: uniqSorted(parsed.allowDeviceIds),
    requestTimeoutMs: parsed.requestTimeoutMs ?? DEFAULT_TIMEOUT_MS,
    maxPayloadBytes: parsed.maxPayloadBytes ?? DEFAULT_MAX_PAYLOAD_BYTES,
    awas: {
      enabled: parsed.awasEnabled === true,
      host: parsed.awasHost?.trim() || DEFAULT_AWAS_HOST,
      port: parsed.awasPort ?? DEFAULT_AWAS_PORT,
      path: normalizePath(parsed.awasPath ?? DEFAULT_AWAS_PATH),
      ssl: parsed.awasSsl === true,
    },
  };
}

export function createApFreeWifidogPluginConfigSchema(): OpenClawPluginConfigSchema {
  return {
    safeParse(value: unknown) {
      if (value === undefined) {
        return { success: true, data: resolveApFreeWifidogConfig(undefined) };
      }
      const issues = [...Value.Errors(ApFreeWifidogConfigSchema, value)];
      if (issues.length > 0) {
        return {
          success: false,
          error: {
            issues: issues.map((issue) => ({
              path: [],
              message: issue.message,
            })),
          },
        };
      }
      return { success: true, data: resolveApFreeWifidogConfig(value) };
    },
    jsonSchema: {
      type: "object",
      additionalProperties: false,
      properties: {
        enabled: { type: "boolean" },
        bind: { type: "string" },
        port: { type: "number", minimum: 1, maximum: 65535 },
        path: { type: "string" },
        allowDeviceIds: {
          type: "array",
          items: { type: "string" },
        },
        requestTimeoutMs: {
          type: "number",
          minimum: 1000,
          maximum: 120000,
        },
        maxPayloadBytes: {
          type: "number",
          minimum: 1024,
          maximum: 1048576,
        },
        awasEnabled: { type: "boolean" },
        awasHost: { type: "string" },
        awasPort: { type: "number", minimum: 1, maximum: 65535 },
        awasPath: { type: "string" },
        awasSsl: { type: "boolean" },
      },
    },
  };
}
