import { describe, expect, it } from "vitest";
import { resolveApFreeWifidogConfig } from "./config.js";

describe("resolveApFreeWifidogConfig", () => {
  it("enables bridge by default", () => {
    expect(resolveApFreeWifidogConfig(undefined).enabled).toBe(true);
    expect(resolveApFreeWifidogConfig({}).enabled).toBe(true);
  });

  it("allows explicit disable", () => {
    expect(resolveApFreeWifidogConfig({ enabled: false }).enabled).toBe(false);
  });
});
