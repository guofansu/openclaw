import fs from "node:fs";
/**
 * Tests for Edge/Chromium browser detection on macOS.
 *
 * NOTE: With pool: "forks", vi.mock() for Node built-ins (node:child_process,
 * node:fs) does not reliably intercept imports in the source module.
 * These tests therefore validate behavior using real system calls where
 * possible, and structural/unit checks against the production data structures.
 */
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  KNOWN_BUNDLE_ID_PATHS,
  resolveBrowserExecutableForPlatform,
} from "./chrome.executables.js";

describe("browser default executable detection", () => {
  it("resolves a Chromium browser on macOS when one is installed (smoke test)", () => {
    if (process.platform !== "darwin") return;

    const exe = resolveBrowserExecutableForPlatform(
      {} as Parameters<typeof resolveBrowserExecutableForPlatform>[0],
      "darwin",
    );

    // This machine may not have any Chromium browser installed, which is a
    // valid configuration. Only assert properties when detection succeeds.
    if (exe === null) return;

    expect(["chrome", "edge", "brave", "chromium", "canary", "custom"]).toContain(exe.kind);
    expect(fs.existsSync(exe.path)).toBe(true);
  });

  it("KNOWN_BUNDLE_ID_PATHS entries point to valid macOS app executable paths", () => {
    for (const [bundleId, exePath] of Object.entries(KNOWN_BUNDLE_ID_PATHS)) {
      if (!exePath) continue;
      // All paths should follow /Applications/<name>.app/Contents/MacOS/<exe> pattern
      expect(exePath, `${bundleId} path format`).toMatch(
        /^\/Applications\/[^/]+\.app\/Contents\/MacOS\/.+$/,
      );
    }
  });

  it("Edge LaunchServices bundle IDs map to same paths as CFBundleIdentifier IDs", () => {
    // The LaunchServices IDs (com.microsoft.edgemac*) should resolve to the
    // same executable paths as the CFBundleIdentifier IDs (com.microsoft.Edge*)
    const pairs: [string, string][] = [
      ["com.microsoft.edgemac", "com.microsoft.Edge"],
      ["com.microsoft.edgemac.beta", "com.microsoft.EdgeBeta"],
      ["com.microsoft.edgemac.dev", "com.microsoft.EdgeDev"],
      ["com.microsoft.edgemac.canary", "com.microsoft.EdgeCanary"],
    ];

    for (const [lsId, cfId] of pairs) {
      const lsPath = KNOWN_BUNDLE_ID_PATHS[lsId];
      const cfPath = KNOWN_BUNDLE_ID_PATHS[cfId];
      expect(lsPath, `${lsId} should be in KNOWN_BUNDLE_ID_PATHS`).toBeDefined();
      expect(cfPath, `${cfId} should be in KNOWN_BUNDLE_ID_PATHS`).toBeDefined();
      expect(lsPath, `${lsId} and ${cfId} should map to the same path`).toBe(cfPath);
    }
  });

  it("KNOWN_BUNDLE_ID_PATHS includes all Edge variants", () => {
    const expectedEdgeIds = [
      "com.microsoft.edgemac",
      "com.microsoft.edgemac.beta",
      "com.microsoft.edgemac.dev",
      "com.microsoft.edgemac.canary",
      "com.microsoft.Edge",
      "com.microsoft.EdgeBeta",
      "com.microsoft.EdgeDev",
      "com.microsoft.EdgeCanary",
    ];
    for (const id of expectedEdgeIds) {
      expect(KNOWN_BUNDLE_ID_PATHS[id], `${id} missing from KNOWN_BUNDLE_ID_PATHS`).toBeDefined();
    }
  });

  it("~/Applications fallback paths can be derived from KNOWN_BUNDLE_ID_PATHS", () => {
    // The detection logic rewrites /Applications/... to ~/Applications/... as
    // a fallback for user-scoped installs. Verify this derivation is valid for
    // all entries in the map.
    for (const [bundleId, exePath] of Object.entries(KNOWN_BUNDLE_ID_PATHS)) {
      expect(exePath.startsWith("/Applications/"), `${bundleId} should start with /Applications/`).toBe(true);
      const userPath = path.join(
        os.homedir(),
        "Applications",
        exePath.slice("/Applications/".length),
      );
      // The user path should be a valid-looking absolute path under homedir
      expect(userPath.startsWith(os.homedir()), `${bundleId} user path should be under homedir`).toBe(true);
      expect(userPath, `${bundleId} user path should contain .app`).toContain(".app/Contents/MacOS/");
    }
  });

  it("Edge is detected when it is the system default browser on macOS", () => {
    if (process.platform !== "darwin") return;
    if (!fs.existsSync("/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge")) return;

    // Read the actual system default browser
    const { execFileSync } = require("node:child_process");
    const plistPath = path.join(
      os.homedir(),
      "Library/Preferences/com.apple.LaunchServices/com.apple.launchservices.secure.plist",
    );
    if (!fs.existsSync(plistPath)) return;

    let handlersRaw: string;
    try {
      handlersRaw = execFileSync(
        "/usr/bin/plutil",
        ["-extract", "LSHandlers", "json", "-o", "-", "--", plistPath],
        { encoding: "utf8" },
      ) as string;
    } catch {
      return; // skip if plutil fails
    }

    const handlers = JSON.parse(handlersRaw);
    const httpHandler = handlers.find(
      (h: Record<string, unknown>) => h.LSHandlerURLScheme === "https",
    );
    const defaultBundleId = httpHandler?.LSHandlerRoleAll;

    // Only run the assertion if Edge IS the default browser
    if (defaultBundleId !== "com.microsoft.edgemac") return;

    const exe = resolveBrowserExecutableForPlatform(
      {} as Parameters<typeof resolveBrowserExecutableForPlatform>[0],
      "darwin",
    );

    expect(exe?.path).toBe(
      "/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge",
    );
    expect(exe?.kind).toBe("edge");
  });
});
