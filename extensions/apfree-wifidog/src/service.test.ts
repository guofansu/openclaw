import { once } from "node:events";
import { afterEach, describe, expect, it, vi } from "vitest";
import { WebSocket } from "ws";
import { resolveApFreeWifidogConfig } from "./config.js";
import { ApFreeWifidogBridge } from "./manager.js";

function createLogger() {
  return {
    info() {},
    warn() {},
    error() {},
    debug() {},
  };
}

const bridges: ApFreeWifidogBridge[] = [];

afterEach(async () => {
  while (bridges.length > 0) {
    const bridge = bridges.pop();
    if (bridge) {
      await bridge.stop();
    }
  }
});

describe("ApFreeWifidogBridge", () => {
  it("tracks device connect and resolves req_id-correlated responses", async () => {
    const bridge = new ApFreeWifidogBridge({
      config: resolveApFreeWifidogConfig({
        enabled: true,
        bind: "127.0.0.1",
        port: 19190,
        path: "/ws/wifidogx",
        requestTimeoutMs: 5000,
      }),
      logger: createLogger(),
    });
    bridges.push(bridge);
    await bridge.start();

    const ws = new WebSocket("ws://127.0.0.1:19190/ws/wifidogx");
    await once(ws, "open");
    ws.send(
      JSON.stringify({
        op: "connect",
        device_id: "dev-1",
        device_info: { ap_device_id: "ap-1" },
        gateway: [{ gw_id: "gw-1" }],
      }),
    );

    await new Promise((resolve) => setTimeout(resolve, 50));
    const devices = bridge.listDevices();
    expect(devices).toHaveLength(1);
    expect(devices[0]?.deviceId).toBe("dev-1");

    const responsePromise = bridge.callDevice({
      deviceId: "dev-1",
      op: "get_status",
    });

    const [messageEvent] = (await once(ws, "message")) as [Buffer];
    const outbound = JSON.parse(messageEvent.toString("utf8")) as Record<string, unknown>;
    expect(outbound.op).toBe("get_status");
    expect(outbound.device_id).toBe("dev-1");
    expect(typeof outbound.req_id).toBe("number");

    ws.send(
      JSON.stringify({
        op: "get_status_response",
        req_id: outbound.req_id,
        data: { service: "apfree-wifidog" },
      }),
    );

    const response = await responsePromise;
    expect(response.op).toBe("get_status_response");
    expect(response.data).toEqual({ service: "apfree-wifidog" });

    ws.close();
    await once(ws, "close");
  });

  it("removes stale device aliases when a device disconnects", async () => {
    const bridge = new ApFreeWifidogBridge({
      config: resolveApFreeWifidogConfig({
        enabled: true,
        bind: "127.0.0.1",
        port: 19212,
        path: "/ws/wifidogx",
        requestTimeoutMs: 3000,
      }),
      logger: createLogger(),
    });
    bridges.push(bridge);
    await bridge.start();

    const ws = new WebSocket("ws://127.0.0.1:19212/ws/wifidogx");
    await once(ws, "open");
    ws.send(JSON.stringify({ op: "connect", device_id: "dev-alias", gateway: [] }));
    await new Promise((resolve) => setTimeout(resolve, 50));

    expect(bridge.listDevices()[0]?.alias).toBe("Router-1");

    ws.close();
    await once(ws, "close");

    expect(
      (
        bridge as unknown as {
          deviceAliases: Map<string, string>;
        }
      ).deviceAliases.has("dev-alias"),
    ).toBe(false);
  });

  it("clears a prior device binding before remapping the same socket", async () => {
    const bridge = new ApFreeWifidogBridge({
      config: resolveApFreeWifidogConfig({
        enabled: true,
        bind: "127.0.0.1",
        port: 19209,
        path: "/ws/wifidogx",
        requestTimeoutMs: 3000,
      }),
      logger: createLogger(),
    });
    bridges.push(bridge);
    await bridge.start();

    const ws = new WebSocket("ws://127.0.0.1:19209/ws/wifidogx");
    await once(ws, "open");

    ws.send(JSON.stringify({ op: "connect", device_id: "dev-old", gateway: [] }));
    await new Promise((resolve) => setTimeout(resolve, 50));

    ws.send(JSON.stringify({ op: "heartbeat", device_id: "dev-new", gateway: [] }));
    await new Promise((resolve) => setTimeout(resolve, 50));

    const devices = bridge.listDevices();
    expect(devices.map((entry) => entry.deviceId)).toEqual(["dev-new"]);
    expect(bridge.getDevice("dev-old")).toBeNull();

    await expect(
      bridge.callDevice({
        deviceId: "dev-old",
        op: "get_status",
      }),
    ).rejects.toThrow("device offline or not found: dev-old");

    ws.terminate();
  });

  it("resolves one-way operations without waiting for a response", async () => {
    const bridge = new ApFreeWifidogBridge({
      config: resolveApFreeWifidogConfig({
        enabled: true,
        bind: "127.0.0.1",
        port: 19191,
        path: "/ws/wifidogx",
      }),
      logger: createLogger(),
    });
    bridges.push(bridge);
    await bridge.start();

    const ws = new WebSocket("ws://127.0.0.1:19191/ws/wifidogx");
    await once(ws, "open");
    ws.send(JSON.stringify({ op: "connect", device_id: "dev-2", gateway: [] }));
    await new Promise((resolve) => setTimeout(resolve, 50));

    const responsePromise = bridge.callDevice({
      deviceId: "dev-2",
      op: "auth",
      payload: {
        client_ip: "192.168.1.10",
        client_mac: "AA:BB:CC:DD:EE:FF",
        token: "token-1",
        gw_id: "gw-1",
      },
    });

    const [messageEvent] = (await once(ws, "message")) as [Buffer];
    const outbound = JSON.parse(messageEvent.toString("utf8")) as Record<string, unknown>;
    expect(outbound.op).toBe("auth");

    const response = await responsePromise;
    expect(response.status).toBe("sent");
    expect(response.type).toBe("auth");

    ws.close();
    await once(ws, "close");
  });

  it("normalizes envelope responses and rejects envelope data.type *_error", async () => {
    const bridge = new ApFreeWifidogBridge({
      config: resolveApFreeWifidogConfig({
        enabled: true,
        bind: "127.0.0.1",
        port: 19192,
        path: "/ws/wifidogx",
        requestTimeoutMs: 3000,
      }),
      logger: createLogger(),
    });
    bridges.push(bridge);
    await bridge.start();

    const ws = new WebSocket("ws://127.0.0.1:19192/ws/wifidogx");
    await once(ws, "open");
    ws.send(JSON.stringify({ op: "connect", device_id: "dev-3", gateway: [] }));
    await new Promise((resolve) => setTimeout(resolve, 50));

    const successPromise = bridge.callDevice({
      deviceId: "dev-3",
      op: "get_clients",
    });

    const [successEvent] = (await once(ws, "message")) as [Buffer];
    const successReq = JSON.parse(successEvent.toString("utf8")) as Record<string, unknown>;
    ws.send(
      JSON.stringify({
        req_id: successReq.req_id,
        response: "200",
        data: {
          type: "get_clients_response",
          clients: [{ mac: "AA:BB:CC:DD:EE:FF", ip: "192.168.1.10" }],
          req_id: successReq.req_id,
        },
      }),
    );

    const success = await successPromise;
    expect(success.op).toBe("get_clients_response");
    expect(Array.isArray(success.clients)).toBe(true);

    const errorPromise = bridge.callDevice({
      deviceId: "dev-3",
      op: "kickoff",
      payload: {
        client_ip: "192.168.1.10",
        client_mac: "AA:BB:CC:DD:EE:FF",
        gw_id: "gw-1",
      },
    });

    const [errorEvent] = (await once(ws, "message")) as [Buffer];
    const errorReq = JSON.parse(errorEvent.toString("utf8")) as Record<string, unknown>;
    ws.send(
      JSON.stringify({
        req_id: errorReq.req_id,
        response: "200",
        data: {
          type: "kickoff_error",
          error: "Client not found",
          req_id: errorReq.req_id,
        },
      }),
    );

    await expect(errorPromise).rejects.toThrow("Client not found");

    ws.close();
    await once(ws, "close");
  });

  it("rejects forged responses from a different socket for the same req_id", async () => {
    const bridge = new ApFreeWifidogBridge({
      config: resolveApFreeWifidogConfig({
        enabled: true,
        bind: "127.0.0.1",
        port: 19207,
        path: "/ws/wifidogx",
        requestTimeoutMs: 3000,
      }),
      logger: createLogger(),
    });
    bridges.push(bridge);
    await bridge.start();

    const wsA = new WebSocket("ws://127.0.0.1:19207/ws/wifidogx");
    const wsB = new WebSocket("ws://127.0.0.1:19207/ws/wifidogx");
    await once(wsA, "open");
    await once(wsB, "open");

    wsA.send(JSON.stringify({ op: "connect", device_id: "dev-a", gateway: [] }));
    wsB.send(JSON.stringify({ op: "connect", device_id: "dev-b", gateway: [] }));
    await new Promise((resolve) => setTimeout(resolve, 50));

    const responsePromise = bridge.callDevice({
      deviceId: "dev-a",
      op: "get_status",
    });

    const [messageEvent] = (await once(wsA, "message")) as [Buffer];
    const outbound = JSON.parse(messageEvent.toString("utf8")) as Record<string, unknown>;

    wsB.send(
      JSON.stringify({
        op: "get_status_response",
        req_id: outbound.req_id,
        data: { service: "forged" },
      }),
    );
    await new Promise((resolve) => setTimeout(resolve, 50));

    wsA.send(
      JSON.stringify({
        op: "get_status_response",
        req_id: outbound.req_id,
        data: { service: "legit" },
      }),
    );

    const response = await responsePromise;
    expect(response.data).toEqual({ service: "legit" });

    wsA.terminate();
    wsB.terminate();
  });

  it("tracks AWAS pending state by device and req_id", async () => {
    const bridge = new ApFreeWifidogBridge({
      config: resolveApFreeWifidogConfig({
        enabled: true,
        bind: "127.0.0.1",
        port: 19193,
        path: "/ws/wifidogx",
        requestTimeoutMs: 3000,
      }),
      logger: createLogger(),
    });
    bridges.push(bridge);
    await bridge.start();

    const awasForward = vi.fn();
    (
      bridge as unknown as { awasProxy: { forwardToAwas: typeof awasForward } }
    ).awasProxy.forwardToAwas = awasForward;

    const ws1 = new WebSocket("ws://127.0.0.1:19193/ws/wifidogx");
    const ws2 = new WebSocket("ws://127.0.0.1:19193/ws/wifidogx");
    await once(ws1, "open");
    await once(ws2, "open");

    ws1.send(JSON.stringify({ op: "connect", device_id: "dev-a", gateway: [] }));
    ws2.send(JSON.stringify({ op: "connect", device_id: "dev-b", gateway: [] }));
    await new Promise((resolve) => setTimeout(resolve, 50));
    awasForward.mockClear();

    (
      bridge as unknown as {
        handleAwasCommand: (deviceId: string, command: Record<string, unknown>) => void;
      }
    ).handleAwasCommand("dev-a", { type: "auth", req_id: 7, client_ip: "192.168.1.10" });
    (
      bridge as unknown as {
        handleAwasCommand: (deviceId: string, command: Record<string, unknown>) => void;
      }
    ).handleAwasCommand("dev-b", { type: "auth", req_id: 7, client_ip: "192.168.1.11" });

    await once(ws1, "message");
    await once(ws2, "message");

    ws1.send(JSON.stringify({ op: "auth_response", req_id: 7, ok: true }));
    ws2.send(JSON.stringify({ op: "auth_response", req_id: 7, ok: true }));
    await new Promise((resolve) => setTimeout(resolve, 50));

    expect(awasForward).toHaveBeenCalledTimes(2);
    expect(awasForward).toHaveBeenCalledWith(
      "dev-a",
      expect.objectContaining({ op: "auth_response", req_id: 7 }),
    );
    expect(awasForward).toHaveBeenCalledWith(
      "dev-b",
      expect.objectContaining({ op: "auth_response", req_id: 7 }),
    );

    ws1.terminate();
    ws2.terminate();
  });

  it("rejects forged AWAS replies from a non-active socket for the same device and req_id", async () => {
    const bridge = new ApFreeWifidogBridge({
      config: resolveApFreeWifidogConfig({
        enabled: true,
        bind: "127.0.0.1",
        port: 19210,
        path: "/ws/wifidogx",
        requestTimeoutMs: 3000,
      }),
      logger: createLogger(),
    });
    bridges.push(bridge);
    await bridge.start();

    const awasForward = vi.fn();
    (
      bridge as unknown as { awasProxy: { forwardToAwas: typeof awasForward } }
    ).awasProxy.forwardToAwas = awasForward;

    const wsActive = new WebSocket("ws://127.0.0.1:19210/ws/wifidogx");
    const wsForged = new WebSocket("ws://127.0.0.1:19210/ws/wifidogx");
    await once(wsActive, "open");
    await once(wsForged, "open");

    wsActive.send(JSON.stringify({ op: "connect", device_id: "dev-aws", gateway: [] }));
    wsForged.send(JSON.stringify({ op: "connect", device_id: "dev-other", gateway: [] }));
    await new Promise((resolve) => setTimeout(resolve, 50));
    awasForward.mockClear();

    (
      bridge as unknown as {
        handleAwasCommand: (deviceId: string, command: Record<string, unknown>) => void;
      }
    ).handleAwasCommand("dev-aws", { type: "auth", req_id: 9, client_ip: "192.168.1.10" });

    await once(wsActive, "message");

    wsForged.send(
      JSON.stringify({
        op: "auth_response",
        device_id: "dev-aws",
        req_id: 9,
        ok: true,
      }),
    );
    await new Promise((resolve) => setTimeout(resolve, 50));

    expect(awasForward).not.toHaveBeenCalled();

    wsActive.send(
      JSON.stringify({
        op: "auth_response",
        device_id: "dev-aws",
        req_id: 9,
        ok: true,
      }),
    );
    await new Promise((resolve) => setTimeout(resolve, 50));

    expect(awasForward).toHaveBeenCalledTimes(1);
    expect(awasForward).toHaveBeenCalledWith(
      "dev-aws",
      expect.objectContaining({ op: "auth_response", req_id: 9 }),
    );

    wsActive.terminate();
    wsForged.terminate();
  });

  it("tracks AWAS req_id 0 as a pending request", async () => {
    const bridge = new ApFreeWifidogBridge({
      config: resolveApFreeWifidogConfig({
        enabled: true,
        bind: "127.0.0.1",
        port: 19205,
        path: "/ws/wifidogx",
        requestTimeoutMs: 3000,
      }),
      logger: createLogger(),
    });
    bridges.push(bridge);
    await bridge.start();

    const awasForward = vi.fn();
    (
      bridge as unknown as { awasProxy: { forwardToAwas: typeof awasForward } }
    ).awasProxy.forwardToAwas = awasForward;

    const ws = new WebSocket("ws://127.0.0.1:19205/ws/wifidogx");
    await once(ws, "open");
    ws.send(JSON.stringify({ op: "connect", device_id: "dev-zero", gateway: [] }));
    await new Promise((resolve) => setTimeout(resolve, 50));
    awasForward.mockClear();

    (
      bridge as unknown as {
        handleAwasCommand: (deviceId: string, command: Record<string, unknown>) => void;
      }
    ).handleAwasCommand("dev-zero", { type: "auth", req_id: 0, client_ip: "192.168.1.10" });

    await once(ws, "message");

    ws.send(JSON.stringify({ op: "auth_response", req_id: 0, ok: true }));
    await new Promise((resolve) => setTimeout(resolve, 50));

    expect(awasForward).toHaveBeenCalledTimes(1);
    expect(awasForward).toHaveBeenCalledWith(
      "dev-zero",
      expect.objectContaining({ op: "auth_response", req_id: 0 }),
    );

    ws.terminate();
  });

  it("clears AWAS pending timers when a device disconnects", async () => {
    const bridge = new ApFreeWifidogBridge({
      config: resolveApFreeWifidogConfig({
        enabled: false,
        requestTimeoutMs: 150,
      }),
      logger: createLogger(),
    });

    const awasForward = vi.fn();
    (
      bridge as unknown as { awasProxy: { forwardToAwas: typeof awasForward } }
    ).awasProxy.forwardToAwas = awasForward;

    const socket = {
      readyState: WebSocket.OPEN,
      send(_payload: string, cb?: (error?: Error) => void) {
        cb?.();
      },
    } as unknown as WebSocket;

    (
      bridge as unknown as {
        sessions: Map<string, { socket: WebSocket; snapshot: Record<string, unknown> }>;
        socketToDeviceId: Map<WebSocket, string>;
        handleAwasCommand: (deviceId: string, command: Record<string, unknown>) => void;
        handleClose: (socket: WebSocket) => void;
      }
    ).sessions.set("dev-disconnect", {
      socket,
      snapshot: {
        deviceId: "dev-disconnect",
        connectedAtMs: Date.now(),
        lastSeenAtMs: Date.now(),
      },
    });
    (
      bridge as unknown as {
        socketToDeviceId: Map<WebSocket, string>;
      }
    ).socketToDeviceId.set(socket, "dev-disconnect");

    (
      bridge as unknown as {
        handleAwasCommand: (deviceId: string, command: Record<string, unknown>) => void;
      }
    ).handleAwasCommand("dev-disconnect", { type: "auth", req_id: 42, client_ip: "192.168.1.10" });
    (
      bridge as unknown as {
        handleClose: (socket: WebSocket) => void;
      }
    ).handleClose(socket);

    await new Promise((resolve) => setTimeout(resolve, 250));

    expect(awasForward).not.toHaveBeenCalledWith(
      "dev-disconnect",
      expect.objectContaining({ op: "request_error", req_id: "42" }),
    );
  });

  it("cancels AWAS pending timers during bridge shutdown", async () => {
    const bridge = new ApFreeWifidogBridge({
      config: resolveApFreeWifidogConfig({
        enabled: false,
        requestTimeoutMs: 150,
      }),
      logger: createLogger(),
    });

    const timeoutSpy = vi.fn();
    const timer = setTimeout(timeoutSpy, 150) as unknown as ReturnType<typeof setTimeout>;
    (
      bridge as unknown as {
        awasPending: Map<string, Map<string, ReturnType<typeof setTimeout>>>;
      }
    ).awasPending.set("dev-stop", new Map([["42", timer]]));

    await bridge.stop();
    await new Promise((resolve) => setTimeout(resolve, 250));

    expect(timeoutSpy).not.toHaveBeenCalled();
    expect(
      (
        bridge as unknown as {
          awasPending: Map<string, Map<string, ReturnType<typeof setTimeout>>>;
        }
      ).awasPending.size,
    ).toBe(0);
  });

  it("clears AWAS state for one device without affecting prefixed device ids", () => {
    const bridge = new ApFreeWifidogBridge({
      config: resolveApFreeWifidogConfig({
        enabled: false,
        requestTimeoutMs: 150,
      }),
      logger: createLogger(),
    });

    const timerA = setTimeout(() => {}, 1_000) as unknown as ReturnType<typeof setTimeout>;
    const timerB = setTimeout(() => {}, 1_000) as unknown as ReturnType<typeof setTimeout>;

    (
      bridge as unknown as {
        awasPending: Map<string, Map<string, ReturnType<typeof setTimeout>>>;
        clearAwasStateForDevice: (deviceId: string) => void;
      }
    ).awasPending.set("dev", new Map([["1", timerA]]));
    (
      bridge as unknown as {
        awasPending: Map<string, Map<string, ReturnType<typeof setTimeout>>>;
      }
    ).awasPending.set("dev:backup", new Map([["1", timerB]]));

    (
      bridge as unknown as {
        clearAwasStateForDevice: (deviceId: string) => void;
      }
    ).clearAwasStateForDevice("dev");

    expect(
      (
        bridge as unknown as {
          awasPending: Map<string, Map<string, ReturnType<typeof setTimeout>>>;
        }
      ).awasPending.has("dev"),
    ).toBe(false);
    expect(
      (
        bridge as unknown as {
          awasPending: Map<string, Map<string, ReturnType<typeof setTimeout>>>;
        }
      ).awasPending.has("dev:backup"),
    ).toBe(true);

    clearTimeout(timerB);
  });

  it("does not reject new-session requests when a superseded socket closes", async () => {
    const bridge = new ApFreeWifidogBridge({
      config: resolveApFreeWifidogConfig({
        enabled: true,
        bind: "127.0.0.1",
        port: 19204,
        path: "/ws/wifidogx",
        requestTimeoutMs: 3000,
      }),
      logger: createLogger(),
    });
    bridges.push(bridge);
    await bridge.start();

    const wsOld = new WebSocket("ws://127.0.0.1:19204/ws/wifidogx");
    await once(wsOld, "open");
    wsOld.send(JSON.stringify({ op: "connect", device_id: "dev-reconnect", gateway: [] }));
    await new Promise((resolve) => setTimeout(resolve, 50));

    const wsNew = new WebSocket("ws://127.0.0.1:19204/ws/wifidogx");
    await once(wsNew, "open");
    wsNew.send(JSON.stringify({ op: "connect", device_id: "dev-reconnect", gateway: [] }));
    await new Promise((resolve) => setTimeout(resolve, 50));

    const responsePromise = bridge.callDevice({
      deviceId: "dev-reconnect",
      op: "get_status",
    });

    const [messageEvent] = (await once(wsNew, "message")) as [Buffer];
    const outbound = JSON.parse(messageEvent.toString("utf8")) as Record<string, unknown>;

    wsOld.terminate();
    await new Promise((resolve) => setTimeout(resolve, 50));

    wsNew.send(
      JSON.stringify({
        op: "get_status_response",
        req_id: outbound.req_id,
        data: { service: "ok-after-reconnect" },
      }),
    );

    const response = await responsePromise;
    expect(response.data).toEqual({ service: "ok-after-reconnect" });

    wsNew.terminate();
  });

  it("does not tear down AWAS state when a superseded socket closes", async () => {
    const bridge = new ApFreeWifidogBridge({
      config: resolveApFreeWifidogConfig({
        enabled: true,
        bind: "127.0.0.1",
        port: 19208,
        path: "/ws/wifidogx",
        requestTimeoutMs: 3000,
      }),
      logger: createLogger(),
    });
    bridges.push(bridge);
    await bridge.start();

    const removeProxy = vi.fn();
    (
      bridge as unknown as { awasProxy: { removeProxy: typeof removeProxy } }
    ).awasProxy.removeProxy = removeProxy;

    const wsOld = new WebSocket("ws://127.0.0.1:19208/ws/wifidogx");
    await once(wsOld, "open");
    wsOld.send(JSON.stringify({ op: "connect", device_id: "dev-aways", gateway: [] }));
    await new Promise((resolve) => setTimeout(resolve, 50));
    removeProxy.mockClear();

    const wsNew = new WebSocket("ws://127.0.0.1:19208/ws/wifidogx");
    await once(wsNew, "open");
    wsNew.send(JSON.stringify({ op: "connect", device_id: "dev-aways", gateway: [] }));
    await new Promise((resolve) => setTimeout(resolve, 50));

    wsOld.terminate();
    await new Promise((resolve) => setTimeout(resolve, 50));

    expect(removeProxy).not.toHaveBeenCalled();

    wsNew.terminate();
  });

  it("does not tear down AWAS state when remapping a superseded socket", async () => {
    const bridge = new ApFreeWifidogBridge({
      config: resolveApFreeWifidogConfig({
        enabled: true,
        bind: "127.0.0.1",
        port: 19211,
        path: "/ws/wifidogx",
        requestTimeoutMs: 3000,
      }),
      logger: createLogger(),
    });
    bridges.push(bridge);
    await bridge.start();

    const removeProxy = vi.fn();
    (
      bridge as unknown as { awasProxy: { removeProxy: typeof removeProxy } }
    ).awasProxy.removeProxy = removeProxy;

    const wsActive = new WebSocket("ws://127.0.0.1:19211/ws/wifidogx");
    const wsSuperseded = new WebSocket("ws://127.0.0.1:19211/ws/wifidogx");
    await once(wsActive, "open");
    await once(wsSuperseded, "open");

    wsSuperseded.send(JSON.stringify({ op: "connect", device_id: "dev-old", gateway: [] }));
    await new Promise((resolve) => setTimeout(resolve, 50));
    wsActive.send(JSON.stringify({ op: "connect", device_id: "dev-old", gateway: [] }));
    await new Promise((resolve) => setTimeout(resolve, 50));
    removeProxy.mockClear();

    wsSuperseded.send(JSON.stringify({ op: "heartbeat", device_id: "dev-new", gateway: [] }));
    await new Promise((resolve) => setTimeout(resolve, 50));

    expect(removeProxy).not.toHaveBeenCalled();

    wsActive.terminate();
    wsSuperseded.terminate();
  });
});
