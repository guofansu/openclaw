import fs from "node:fs/promises";
import path from "node:path";
import "./isolated-agent.mocks.js";
import { beforeEach, describe, expect, it } from "vitest";
import type { CliDeps } from "../cli/deps.js";
import { resolveDefaultSessionStorePath, resolveSessionFilePath } from "../config/sessions.js";
import { createCliDeps, mockAgentPayloads } from "./isolated-agent.delivery.test-helpers.js";
import { runCronIsolatedAgentTurn } from "./isolated-agent.js";
import { makeCfg, makeJob, withTempCronHome } from "./isolated-agent.test-harness.js";
import { setupIsolatedAgentTurnMocks } from "./isolated-agent.test-setup.js";
import { resetCompletedDirectCronDeliveriesForTests } from "./isolated-agent/delivery-dispatch.js";

async function writeDefaultAgentSessionStoreEntries(
  entries: Record<string, Record<string, unknown>>,
): Promise<string> {
  const storePath = resolveDefaultSessionStorePath("main");
  await fs.mkdir(path.dirname(storePath), { recursive: true });
  await fs.writeFile(storePath, JSON.stringify(entries, null, 2), "utf-8");
  return storePath;
}

async function runAnnounceTurn(params: {
  home: string;
  storePath: string;
  sessionKey: string;
  deps?: CliDeps;
  sessionTarget?: "main" | "isolated" | `session:${string}`;
  cfgOverrides?: Partial<ReturnType<typeof makeCfg>>;
  delivery: {
    mode: "announce";
    channel: "last" | "telegram";
    to?: string;
    bestEffort?: boolean;
  };
}) {
  return await runCronIsolatedAgentTurn({
    cfg: makeCfg(params.home, params.storePath, params.cfgOverrides),
    deps: params.deps ?? createCliDeps(),
    job: {
      ...makeJob({ kind: "agentTurn", message: "do it" }),
      sessionTarget: params.sessionTarget ?? "isolated",
      delivery: params.delivery,
    },
    message: "do it",
    sessionKey: params.sessionKey,
    lane: "cron",
  });
}

describe("runCronIsolatedAgentTurn cron delivery awareness", () => {
  beforeEach(() => {
    setupIsolatedAgentTurnMocks();
    resetCompletedDirectCronDeliveriesForTests();
  });

  it("mirrors delivered cron text into the main session transcript", async () => {
    await withTempCronHome(async (home) => {
      const storePath = await writeDefaultAgentSessionStoreEntries({
        "agent:main:main": {
          sessionId: "main-session",
          updatedAt: Date.now(),
          lastProvider: "telegram",
          lastChannel: "telegram",
          lastTo: "123",
        },
      });
      const deps = createCliDeps();
      mockAgentPayloads([{ text: "hello from cron" }]);

      const result = await runAnnounceTurn({
        home,
        storePath,
        sessionKey: "cron:job-1",
        deps,
        delivery: {
          mode: "announce",
          channel: "telegram",
          to: "123",
        },
      });

      expect(result.status).toBe("ok");
      expect(result.delivered).toBe(true);

      const transcript = await fs.readFile(
        resolveSessionFilePath("main-session", undefined, {
          agentId: "main",
          sessionsDir: path.dirname(storePath),
        }),
        "utf-8",
      );
      expect(transcript).toContain("hello from cron");
    });
  });

  it("uses the routed session for delivery and awareness when the run is bound to one", async () => {
    await withTempCronHome(async (home) => {
      const storePath = await writeDefaultAgentSessionStoreEntries({
        "agent:main:main": {
          sessionId: "main-session",
          updatedAt: Date.now(),
          lastProvider: "telegram",
          lastChannel: "telegram",
          lastTo: "-100111",
        },
        "agent:main:main:thread:42": {
          sessionId: "thread-session",
          updatedAt: Date.now(),
          lastProvider: "telegram",
          lastChannel: "telegram",
          lastTo: "-100222",
          lastThreadId: 42,
        },
      });
      const deps = createCliDeps();
      mockAgentPayloads([{ text: "thread digest" }]);

      const result = await runAnnounceTurn({
        home,
        storePath,
        sessionKey: "main:thread:42",
        deps,
        delivery: {
          mode: "announce",
          channel: "last",
        },
      });

      expect(result.status).toBe("ok");
      expect(result.delivered).toBe(true);
      expect(deps.sendMessageTelegram).toHaveBeenCalledWith(
        "-100222",
        "thread digest",
        expect.objectContaining({ messageThreadId: 42 }),
      );

      const threadTranscript = await fs.readFile(
        resolveSessionFilePath("thread-session", undefined, {
          agentId: "main",
          sessionsDir: path.dirname(storePath),
        }),
        "utf-8",
      );
      expect(threadTranscript).toContain("thread digest");

      await expect(
        fs.readFile(
          resolveSessionFilePath("main-session", undefined, {
            agentId: "main",
            sessionsDir: path.dirname(storePath),
          }),
          "utf-8",
        ),
      ).rejects.toThrow();
    });
  });

  it("falls back awareness to the delivery session when the bound session has no route yet", async () => {
    await withTempCronHome(async (home) => {
      const storePath = await writeDefaultAgentSessionStoreEntries({
        "agent:main:main": {
          sessionId: "main-session",
          updatedAt: Date.now(),
          lastProvider: "telegram",
          lastChannel: "telegram",
          lastTo: "-100111",
        },
        "agent:main:main:thread:42": {
          sessionId: "thread-session",
          updatedAt: Date.now(),
        },
      });
      const deps = createCliDeps();
      mockAgentPayloads([{ text: "fallback digest" }]);

      const result = await runAnnounceTurn({
        home,
        storePath,
        sessionKey: "main:thread:42",
        sessionTarget: "session:main:thread:42",
        deps,
        delivery: {
          mode: "announce",
          channel: "last",
        },
      });

      expect(result.status).toBe("ok");
      expect(result.delivered).toBe(true);
      expect(deps.sendMessageTelegram).toHaveBeenCalledWith(
        "-100111",
        "fallback digest",
        expect.anything(),
      );

      const mainTranscript = await fs.readFile(
        resolveSessionFilePath("main-session", undefined, {
          agentId: "main",
          sessionsDir: path.dirname(storePath),
        }),
        "utf-8",
      );
      expect(mainTranscript).toContain("fallback digest");

      await expect(
        fs.readFile(
          resolveSessionFilePath("thread-session", undefined, {
            agentId: "main",
            sessionsDir: path.dirname(storePath),
          }),
          "utf-8",
        ),
      ).rejects.toThrow();
    });
  });

  it("preserves global thread bindings for delivery and awareness", async () => {
    await withTempCronHome(async (home) => {
      const storePath = await writeDefaultAgentSessionStoreEntries({
        global: {
          sessionId: "main-session",
          updatedAt: Date.now(),
          lastProvider: "telegram",
          lastChannel: "telegram",
          lastTo: "-100111",
        },
        "global:thread:42": {
          sessionId: "thread-session",
          updatedAt: Date.now(),
          lastProvider: "telegram",
          lastChannel: "telegram",
          lastTo: "-100222",
          lastThreadId: 42,
        },
      });
      const deps = createCliDeps();
      mockAgentPayloads([{ text: "global digest" }]);

      const result = await runAnnounceTurn({
        home,
        storePath,
        sessionKey: "global:thread:42",
        sessionTarget: "session:global:thread:42",
        cfgOverrides: {
          session: { scope: "global", store: storePath, mainKey: "main" },
        },
        deps,
        delivery: {
          mode: "announce",
          channel: "last",
        },
      });

      expect(result.status).toBe("ok");
      expect(result.delivered).toBe(true);
      expect(deps.sendMessageTelegram).toHaveBeenCalledWith(
        "-100222",
        "global digest",
        expect.objectContaining({ messageThreadId: 42 }),
      );

      const threadTranscript = await fs.readFile(
        resolveSessionFilePath("thread-session", undefined, {
          agentId: "main",
          sessionsDir: path.dirname(storePath),
        }),
        "utf-8",
      );
      expect(threadTranscript).toContain("global digest");

      await expect(
        fs.readFile(
          resolveSessionFilePath("main-session", undefined, {
            agentId: "main",
            sessionsDir: path.dirname(storePath),
          }),
          "utf-8",
        ),
      ).rejects.toThrow();
    });
  });

  it("does not dedupe later runs that reuse the main session", async () => {
    await withTempCronHome(async (home) => {
      const storePath = await writeDefaultAgentSessionStoreEntries({
        "agent:main:main": {
          sessionId: "main-session",
          updatedAt: Date.now(),
          lastProvider: "telegram",
          lastChannel: "telegram",
          lastTo: "123",
        },
      });
      const deps = createCliDeps();

      mockAgentPayloads([{ text: "first digest" }]);
      const first = await runAnnounceTurn({
        home,
        storePath,
        sessionKey: "main",
        sessionTarget: "main",
        deps,
        delivery: {
          mode: "announce",
          channel: "telegram",
          to: "123",
        },
      });

      await new Promise((resolve) => setTimeout(resolve, 2));

      mockAgentPayloads([{ text: "second digest" }]);
      const second = await runAnnounceTurn({
        home,
        storePath,
        sessionKey: "main",
        sessionTarget: "main",
        deps,
        delivery: {
          mode: "announce",
          channel: "telegram",
          to: "123",
        },
      });

      expect(first.status).toBe("ok");
      expect(first.delivered).toBe(true);
      expect(second.status).toBe("ok");
      expect(second.delivered).toBe(true);
      expect(deps.sendMessageTelegram).toHaveBeenCalledTimes(2);

      const transcript = await fs.readFile(
        resolveSessionFilePath("main-session", undefined, {
          agentId: "main",
          sessionsDir: path.dirname(storePath),
        }),
        "utf-8",
      );
      expect(transcript).toContain("first digest");
      expect(transcript).toContain("second digest");
    });
  });

  it("does not poison the awareness route when direct delivery fails", async () => {
    await withTempCronHome(async (home) => {
      const storePath = await writeDefaultAgentSessionStoreEntries({
        "agent:main:main": {
          sessionId: "main-session",
          updatedAt: Date.now(),
        },
      });
      const deps = createCliDeps({
        sendMessageTelegram: async () => {
          throw new Error("boom");
        },
      });
      mockAgentPayloads([{ text: "hello from cron" }]);

      const result = await runAnnounceTurn({
        home,
        storePath,
        sessionKey: "cron:job-1",
        deps,
        delivery: {
          mode: "announce",
          channel: "telegram",
          to: "123",
        },
      });

      expect(result.status).toBe("error");
      expect(result.delivered).not.toBe(true);

      const store = JSON.parse(await fs.readFile(storePath, "utf-8")) as Record<
        string,
        Record<string, unknown>
      >;
      expect(store["agent:main:main"]?.lastChannel).toBeUndefined();
      expect(store["agent:main:main"]?.lastTo).toBeUndefined();
      expect(store["agent:main:main"]?.deliveryContext).toBeUndefined();
    });
  });

  it("keeps legacy agent-qualified awareness in the running agent store", async () => {
    await withTempCronHome(async (home) => {
      const storeTemplate = path.join(
        home,
        ".openclaw",
        "agents",
        "{agentId}",
        "sessions",
        "sessions.json",
      );
      const mainStorePath = storeTemplate.replace("{agentId}", "main");
      const opsStorePath = storeTemplate.replace("{agentId}", "ops");

      await fs.mkdir(path.dirname(mainStorePath), { recursive: true });
      await fs.mkdir(path.dirname(opsStorePath), { recursive: true });
      await fs.writeFile(
        mainStorePath,
        JSON.stringify(
          {
            "agent:main:main": {
              sessionId: "main-session",
              updatedAt: Date.now(),
              lastProvider: "telegram",
              lastChannel: "telegram",
              lastTo: "123",
            },
          },
          null,
          2,
        ),
        "utf-8",
      );
      await fs.writeFile(
        opsStorePath,
        JSON.stringify(
          {
            "agent:main:main": {
              sessionId: "ops-legacy-session",
              updatedAt: Date.now(),
              lastProvider: "telegram",
              lastChannel: "telegram",
              lastTo: "123",
            },
            "agent:ops:main": {
              sessionId: "ops-main-session",
              updatedAt: Date.now(),
              lastProvider: "telegram",
              lastChannel: "telegram",
              lastTo: "999",
            },
          },
          null,
          2,
        ),
        "utf-8",
      );

      const deps = createCliDeps();
      mockAgentPayloads([{ text: "legacy awareness" }]);

      const result = await runCronIsolatedAgentTurn({
        cfg: makeCfg(home, storeTemplate, {
          agents: {
            list: [{ id: "main", default: true }, { id: "ops" }],
          },
        }),
        deps,
        job: {
          ...makeJob({ kind: "agentTurn", message: "do it" }),
          agentId: "ops",
          sessionTarget: "session:agent:main:main",
          delivery: {
            mode: "announce",
            channel: "last",
          },
        },
        message: "do it",
        sessionKey: "agent:main:main",
        lane: "cron",
      });

      expect(result.status).toBe("ok");
      expect(result.delivered).toBe(true);
      expect(deps.sendMessageTelegram).toHaveBeenCalledWith(
        "123",
        "legacy awareness",
        expect.objectContaining({
          messageThreadId: undefined,
        }),
      );

      const opsTranscript = await fs.readFile(
        resolveSessionFilePath("ops-legacy-session", undefined, {
          agentId: "ops",
          sessionsDir: path.dirname(opsStorePath),
        }),
        "utf-8",
      );
      expect(opsTranscript).toContain("legacy awareness");

      await expect(
        fs.readFile(
          resolveSessionFilePath("main-session", undefined, {
            agentId: "main",
            sessionsDir: path.dirname(mainStorePath),
          }),
          "utf-8",
        ),
      ).rejects.toThrow();
    });
  });
});
