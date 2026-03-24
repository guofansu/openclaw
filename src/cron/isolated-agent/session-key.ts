import { resolveDefaultAgentId } from "../../agents/agent-scope.js";
import type { OpenClawConfig } from "../../config/config.js";
import { normalizeAgentId, toAgentStoreSessionKey } from "../../routing/session-key.js";

export function resolveCronAgentSessionKey(params: {
  sessionKey: string;
  agentId: string;
  mainKey?: string | undefined;
}): string {
  return toAgentStoreSessionKey({
    agentId: params.agentId,
    requestKey: params.sessionKey.trim(),
    mainKey: params.mainKey,
  });
}

export function resolveCronRoutedSessionKey(params: {
  cfg: OpenClawConfig;
  sessionKey: string;
  agentId: string;
}): string {
  const raw = params.sessionKey.trim();
  const lowered = raw.toLowerCase();
  if (lowered === "global") {
    return lowered;
  }
  if (lowered.startsWith("global:")) {
    return lowered;
  }
  return resolveCronAgentSessionKey({
    sessionKey: raw,
    agentId: params.agentId,
    mainKey: params.cfg.session?.mainKey,
  });
}

export function resolveCronSessionStoreAgentId(params: {
  cfg: OpenClawConfig;
  agentId: string;
  sessionKey?: string;
}): string {
  const lowered = params.sessionKey?.trim().toLowerCase();
  if (lowered === "global" || lowered?.startsWith("global:")) {
    return resolveDefaultAgentId(params.cfg);
  }
  return normalizeAgentId(params.agentId);
}
