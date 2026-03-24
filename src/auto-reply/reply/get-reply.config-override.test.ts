import { beforeEach, describe, expect, it, vi } from "vitest";
import type { OpenClawConfig } from "../../config/config.js";
import type { MsgContext } from "../templating.js";
import { registerGetReplyCommonMocks } from "./get-reply.test-mocks.js";

const mocks = vi.hoisted(() => ({
  resolveReplyDirectives: vi.fn(),
  initSessionState: vi.fn(),
}));

registerGetReplyCommonMocks();

vi.mock("../../link-understanding/apply.runtime.js", () => ({
  applyLinkUnderstanding: vi.fn(async () => undefined),
}));
vi.mock("../../media-understanding/apply.runtime.js", () => ({
  applyMediaUnderstanding: vi.fn(async () => undefined),
}));
vi.mock("./get-reply-directives.js", () => ({
  resolveReplyDirectives: (...args: unknown[]) => mocks.resolveReplyDirectives(...args),
}));
vi.mock("./get-reply-inline-actions.js", () => ({
  handleInlineActions: vi.fn(async () => ({ kind: "reply", reply: { text: "ok" } })),
}));
vi.mock("./session.js", () => ({
  initSessionState: (...args: unknown[]) => mocks.initSessionState(...args),
}));

let getReplyFromConfig: typeof import("./get-reply.js").getReplyFromConfig;
let configModule: typeof import("../../config/config.js");
let runtimeModule: typeof import("../../runtime.js");

async function loadFreshGetReplyModuleForTest() {
  vi.resetModules();
  ({ getReplyFromConfig } = await import("./get-reply.js"));
  configModule = await import("../../config/config.js");
  runtimeModule = await import("../../runtime.js");
}

function getLoadConfigMock() {
  return vi.mocked(configModule.loadConfig);
}

function getRuntimeErrorMock() {
  const error = runtimeModule.defaultRuntime.error;
  if (!error) {
    throw new Error("defaultRuntime.error mock missing");
  }
  return vi.mocked(error);
}

function buildCtx(overrides: Partial<MsgContext> = {}): MsgContext {
  return {
    Provider: "telegram",
    Surface: "telegram",
    OriginatingChannel: "telegram",
    OriginatingTo: "telegram:-100123",
    ChatType: "direct",
    Body: "hello",
    BodyForAgent: "hello",
    RawBody: "hello",
    CommandBody: "hello",
    SessionKey: "agent:main:telegram:123",
    From: "telegram:user:42",
    To: "telegram:123",
    Timestamp: 1710000000000,
    ...overrides,
  };
}

describe("getReplyFromConfig config overrides", () => {
  beforeEach(async () => {
    await loadFreshGetReplyModuleForTest();
    mocks.resolveReplyDirectives.mockReset();
    mocks.initSessionState.mockReset();
    getLoadConfigMock().mockReset();
    getRuntimeErrorMock().mockReset();

    getLoadConfigMock().mockReturnValue({});
    mocks.resolveReplyDirectives.mockResolvedValue({ kind: "reply", reply: { text: "ok" } });
    mocks.initSessionState.mockResolvedValue({
      sessionCtx: {},
      sessionEntry: {},
      previousSessionEntry: {},
      sessionStore: {},
      sessionKey: "agent:main:telegram:123",
      sessionId: "session-1",
      isNewSession: false,
      resetTriggered: false,
      systemSent: false,
      abortedLastRun: false,
      storePath: "/tmp/sessions.json",
      sessionScope: "per-chat",
      groupResolution: undefined,
      isGroup: false,
      triggerBodyNormalized: "",
      bodyStripped: "",
    });
  });

  it("refreshes unresolved secret refs while preserving caller overrides", async () => {
    getLoadConfigMock().mockReturnValue({
      channels: {
        telegram: {
          botToken: "resolved-telegram-token",
        },
      },
      agents: {
        defaults: {
          userTimezone: "UTC",
        },
      },
    } satisfies OpenClawConfig);

    const staleOverride: OpenClawConfig = {
      channels: {
        telegram: {
          botToken: "placeholder",
        },
      },
      agents: {
        defaults: {
          userTimezone: "America/New_York",
        },
      },
    };
    const telegramOverride = staleOverride.channels?.telegram;
    if (!telegramOverride) {
      throw new Error("telegram override missing");
    }
    Object.assign(telegramOverride as Record<string, unknown>, {
      botToken: {
        source: "exec",
        provider: "doppler",
        id: "TG_PERSONAL_BOT_TOKEN",
      },
    });

    await getReplyFromConfig(buildCtx(), undefined, staleOverride);

    expect(mocks.resolveReplyDirectives).toHaveBeenCalledWith(
      expect.objectContaining({
        cfg: expect.objectContaining({
          channels: expect.objectContaining({
            telegram: expect.objectContaining({
              botToken: "resolved-telegram-token",
            }),
          }),
          agents: expect.objectContaining({
            defaults: expect.objectContaining({
              userTimezone: "America/New_York",
            }),
          }),
        }),
      }),
    );
    expect(getRuntimeErrorMock()).toHaveBeenCalledWith(
      "getReplyFromConfig: configOverride contains unresolved SecretRef — refreshing stale values from loadConfig()",
    );
  });

  it("refreshes unresolved secret refs for non-telegram channel monitors too", async () => {
    getLoadConfigMock().mockReturnValue({
      channels: {
        mattermost: {
          accounts: {
            default: {
              botToken: "resolved-mattermost-token",
              baseUrl: "https://mattermost.example.test",
            },
          },
        },
      },
      agents: {
        defaults: {
          userTimezone: "UTC",
        },
      },
    } satisfies OpenClawConfig);

    const staleOverride: OpenClawConfig = {
      channels: {
        mattermost: {
          accounts: {
            default: {
              botToken: "placeholder",
              baseUrl: "https://mattermost.example.test",
            },
          },
        },
      },
      agents: {
        defaults: {
          userTimezone: "Asia/Tokyo",
        },
      },
    };
    const mattermostAccount = staleOverride.channels?.mattermost?.accounts?.default;
    if (!mattermostAccount) {
      throw new Error("mattermost override missing");
    }
    Object.assign(mattermostAccount as Record<string, unknown>, {
      botToken: {
        source: "env",
        provider: "default",
        id: "MATTERMOST_BOT_TOKEN",
      },
    });

    await getReplyFromConfig(
      buildCtx({ Provider: "mattermost", Surface: "mattermost" }),
      undefined,
      staleOverride,
    );

    expect(mocks.resolveReplyDirectives).toHaveBeenCalledWith(
      expect.objectContaining({
        cfg: expect.objectContaining({
          channels: expect.objectContaining({
            mattermost: expect.objectContaining({
              accounts: expect.objectContaining({
                default: expect.objectContaining({
                  botToken: "resolved-mattermost-token",
                  baseUrl: "https://mattermost.example.test",
                }),
              }),
            }),
          }),
          agents: expect.objectContaining({
            defaults: expect.objectContaining({
              userTimezone: "Asia/Tokyo",
            }),
          }),
        }),
      }),
    );
  });
});
