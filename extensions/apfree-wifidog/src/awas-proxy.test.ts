import { describe, expect, it, vi } from "vitest";
import { AwasDeviceProxy } from "./awas-proxy.js";

function createLogger() {
  return {
    info() {},
    warn: vi.fn(),
    error() {},
    debug() {},
  };
}

describe("AwasDeviceProxy", () => {
  it("caps queued messages while AWAS is disconnected", () => {
    const logger = createLogger();
    const proxy = new AwasDeviceProxy({
      deviceId: "dev-1",
      config: {
        enabled: true,
        host: "127.0.0.1",
        port: 8080,
        path: "/ws/wifidogx",
        ssl: false,
      },
      logger,
      onCommand() {},
    });

    for (let i = 0; i < 140; i += 1) {
      proxy.forwardToAwas({ op: "heartbeat", seq: i });
    }

    const queued = (proxy as unknown as { messageQueue: Array<Record<string, unknown>> })
      .messageQueue;
    expect(queued).toHaveLength(128);
    expect(queued[0]?.seq).toBe(12);
    expect(queued.at(-1)?.seq).toBe(139);
    expect(logger.warn).toHaveBeenCalledTimes(12);
  });
});
