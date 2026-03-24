import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { parseTelegramTarget } from "../../extensions/telegram/src/targets.js";
import type { OpenClawConfig } from "../config/config.js";

const mockStore: Record<string, Record<string, unknown>> = {};

let resolveDeliveryTarget: typeof import("./isolated-agent/delivery-target.js").resolveDeliveryTarget;
beforeEach(async () => {
  vi.resetModules();
  vi.doMock("../config/sessions.js", () => ({
    canonicalizeMainSessionAlias: vi.fn(
      (params: {
        cfg?: { session?: { mainKey?: string } };
        agentId: string;
        sessionKey: string;
      }) => {
        const raw = params.sessionKey.trim();
        const mainKey = params.cfg?.session?.mainKey?.trim().toLowerCase() || "main";
        const canonical = `agent:${params.agentId}:${mainKey}`;
        return raw === "main" || raw === canonical || raw === `agent:${params.agentId}:main`
          ? canonical
          : raw;
      },
    ),
    loadSessionStore: vi.fn((storePath: string) => mockStore[storePath] ?? {}),
    resolveAgentMainSessionKey: vi.fn(
      ({ agentId }: { agentId: string }) => `agent:${agentId}:main`,
    ),
    resolveMainSessionKey: vi.fn(() => "global"),
    resolveStorePath: vi.fn(
      (_store: unknown, opts?: { agentId?: string }) =>
        `/mock/${opts?.agentId?.trim().toLowerCase() || "main"}/store.json`,
    ),
  }));
  vi.doMock("../infra/outbound/channel-selection.js", () => ({
    resolveMessageChannelSelection: vi.fn(async () => ({ channel: "telegram" })),
  }));
  vi.doMock("../channels/plugins/index.js", () => ({
    getChannelPlugin: vi.fn(() => ({
      meta: { label: "Telegram" },
      config: {},
      messaging: {
        parseExplicitTarget: ({ raw }: { raw: string }) => {
          const target = parseTelegramTarget(raw);
          return {
            to: target.chatId,
            threadId: target.messageThreadId,
            chatType: target.chatType === "unknown" ? undefined : target.chatType,
          };
        },
      },
      outbound: {
        resolveTarget: ({ to }: { to?: string }) =>
          to ? { ok: true, to } : { ok: false, error: new Error("missing") },
      },
    })),
    normalizeChannelId: vi.fn((id: string) => id),
  }));
  ({ resolveDeliveryTarget } = await import("./isolated-agent/delivery-target.js"));
  vi.clearAllMocks();
  for (const key of Object.keys(mockStore)) {
    delete mockStore[key];
  }
});

afterAll(() => {
  vi.restoreAllMocks();
  vi.resetModules();
});

describe("resolveDeliveryTarget thread session lookup", () => {
  const cfg: OpenClawConfig = {};

  it("uses thread session entry when sessionKey is provided and entry exists", async () => {
    mockStore["/mock/main/store.json"] = {
      "agent:main:main": {
        sessionId: "s1",
        updatedAt: 1,
        lastChannel: "telegram",
        lastTo: "-100111",
      },
      "agent:main:main:thread:9999": {
        sessionId: "s2",
        updatedAt: 2,
        lastChannel: "telegram",
        lastTo: "-100111",
        lastThreadId: 9999,
      },
    };

    const result = await resolveDeliveryTarget(cfg, "main", {
      channel: "last",
      sessionKey: "agent:main:main:thread:9999",
    });

    expect(result.to).toBe("-100111");
    expect(result.threadId).toBe(9999);
    expect(result.channel).toBe("telegram");
  });

  it("falls back to main session when sessionKey entry does not exist", async () => {
    mockStore["/mock/main/store.json"] = {
      "agent:main:main": {
        sessionId: "s1",
        updatedAt: 1,
        lastChannel: "telegram",
        lastTo: "-100222",
      },
    };

    const result = await resolveDeliveryTarget(cfg, "main", {
      channel: "last",
      sessionKey: "agent:main:main:thread:nonexistent",
    });

    expect(result.to).toBe("-100222");
    expect(result.threadId).toBeUndefined();
    expect(result.channel).toBe("telegram");
  });

  it("falls back to main session when no sessionKey is provided", async () => {
    mockStore["/mock/main/store.json"] = {
      "agent:main:main": {
        sessionId: "s1",
        updatedAt: 1,
        lastChannel: "telegram",
        lastTo: "-100333",
      },
    };

    const result = await resolveDeliveryTarget(cfg, "main", {
      channel: "last",
    });

    expect(result.to).toBe("-100333");
    expect(result.threadId).toBeUndefined();
  });

  it("preserves threadId from :topic: in delivery.to on first run (no session history)", async () => {
    mockStore["/mock/main/store.json"] = {};

    const result = await resolveDeliveryTarget(cfg, "main", {
      channel: "telegram",
      to: "63448508:topic:1008013",
    });

    expect(result.to).toBe("63448508");
    expect(result.threadId).toBe(1008013);
    expect(result.channel).toBe("telegram");
  });

  it("explicit accountId overrides session lastAccountId", async () => {
    mockStore["/mock/main/store.json"] = {
      "agent:main:main": {
        sessionId: "s1",
        updatedAt: 1,
        lastChannel: "telegram",
        lastTo: "-100444",
        lastAccountId: "session-account",
      },
    };

    const result = await resolveDeliveryTarget(cfg, "main", {
      channel: "telegram",
      to: "-100444",
      accountId: "explicit-account",
    });

    expect(result.accountId).toBe("explicit-account");
    expect(result.to).toBe("-100444");
  });

  it("preserves threadId from :topic: when lastTo differs", async () => {
    mockStore["/mock/main/store.json"] = {
      "agent:main:main": {
        sessionId: "s1",
        updatedAt: 1,
        lastChannel: "telegram",
        lastTo: "-100999",
      },
    };

    const result = await resolveDeliveryTarget(cfg, "main", {
      channel: "telegram",
      to: "63448508:topic:1008013",
    });

    expect(result.to).toBe("63448508");
    expect(result.threadId).toBe(1008013);
  });

  it("keeps legacy agent-qualified session keys aligned with the cron run store", async () => {
    mockStore["/mock/main/store.json"] = {
      "agent:main:main": {
        sessionId: "main-s1",
        updatedAt: 1,
        lastChannel: "telegram",
        lastTo: "main-chat",
      },
    };
    mockStore["/mock/ops/store.json"] = {
      "agent:main:main": {
        sessionId: "ops-legacy-s1",
        updatedAt: 2,
        lastChannel: "telegram",
        lastTo: "ops-legacy-chat",
      },
      "agent:ops:main": {
        sessionId: "ops-s1",
        updatedAt: 3,
        lastChannel: "telegram",
        lastTo: "ops-chat",
      },
    };

    const result = await resolveDeliveryTarget(
      {
        bindings: [
          { agentId: "main", match: { channel: "telegram", accountId: "acct-main" } },
          { agentId: "ops", match: { channel: "telegram", accountId: "acct-ops" } },
        ],
      } as OpenClawConfig,
      "ops",
      {
        channel: "last",
        sessionKey: "agent:main:main",
      },
    );

    expect(result.to).toBe("ops-legacy-chat");
    expect(result.accountId).toBe("acct-ops");
  });

  it("reads global routes from the default session store for non-default agents", async () => {
    mockStore["/mock/main/store.json"] = {
      global: {
        sessionId: "global-main",
        updatedAt: 1,
        lastChannel: "telegram",
        lastTo: "global-main-chat",
      },
    };
    mockStore["/mock/ops/store.json"] = {
      global: {
        sessionId: "global-ops",
        updatedAt: 2,
        lastChannel: "telegram",
        lastTo: "global-ops-chat",
      },
    };

    const result = await resolveDeliveryTarget(
      {
        session: { scope: "global" },
      } as OpenClawConfig,
      "ops",
      {
        channel: "last",
        sessionKey: "global",
      },
    );

    expect(result.to).toBe("global-main-chat");
  });

  it("preserves explicit global session keys outside global scope", async () => {
    mockStore["/mock/main/store.json"] = {
      global: {
        sessionId: "global-main",
        updatedAt: 1,
        lastChannel: "telegram",
        lastTo: "global-main-chat",
      },
    };
    mockStore["/mock/ops/store.json"] = {
      "agent:ops:main": {
        sessionId: "ops-main",
        updatedAt: 2,
        lastChannel: "telegram",
        lastTo: "ops-main-chat",
      },
    };

    const result = await resolveDeliveryTarget({} as OpenClawConfig, "ops", {
      channel: "last",
      sessionKey: "global",
    });

    expect(result.to).toBe("global-main-chat");
  });

  it("preserves global thread session keys under global session scope", async () => {
    mockStore["/mock/main/store.json"] = {
      global: {
        sessionId: "global-main",
        updatedAt: 1,
        lastChannel: "telegram",
        lastTo: "-100111",
      },
      "global:thread:42": {
        sessionId: "global-thread",
        updatedAt: 2,
        lastChannel: "telegram",
        lastTo: "-100222",
        lastThreadId: 42,
      },
    };

    const result = await resolveDeliveryTarget(
      { session: { scope: "global" } } as OpenClawConfig,
      "main",
      {
        channel: "last",
        sessionKey: "global:thread:42",
      },
    );

    expect(result.to).toBe("-100222");
    expect(result.threadId).toBe(42);
    expect(result.channel).toBe("telegram");
  });
});
