import { execFileSync } from "child_process";
import { readFileSync } from "fs";
import { join } from "path";
import { describe, expect, it } from "vitest";

const repoRoot = join(__dirname, "../..");

describe("npm package contents", () => {
    it("ships the postinstall script referenced by package.json", () => {
        const pkg = JSON.parse(readFileSync(join(repoRoot, "package.json"), "utf-8")) as {
            scripts?: Record<string, string>;
        };
        expect(pkg.scripts?.postinstall).toBe("node scripts/install.js --postinstall");

        const out = execFileSync("npm", ["pack", "--dry-run", "--json"], {
            cwd: repoRoot,
            encoding: "utf-8",
            stdio: ["ignore", "pipe", "pipe"],
        });
        const [pack] = JSON.parse(out) as Array<{
            files: Array<{ path: string }>;
        }>;
        const files = new Set(pack.files.map((file) => file.path));

        expect(files).toContain("scripts/install.js");
        expect(files).toContain("dist/index.js");
        expect(files).toContain("dist/x11-mcp/server.mjs");
        expect(files).toContain("dist/device-lab-mcp/server.mjs");
        expect(files).toContain("dist/lab-mcp/server.mjs");
        expect(files).toContain("Dockerfile");
        expect(files).toContain("Containerfile");
        expect(files).toContain("x11-mcp/package.json");
        expect(files).toContain("x11-mcp/package-lock.json");
        expect(files).toContain("x11-mcp/server.mjs");
        expect(files).toContain("device-lab-mcp/package.json");
        expect(files).toContain("device-lab-mcp/package-lock.json");
        expect(files).toContain("device-lab-mcp/server.mjs");
        expect(files).toContain("device-lab-mcp/src/server.mjs");
        expect(files).toContain("device-lab-mcp/src/tools.mjs");
        expect(files).toContain("device-lab-mcp/src/backends/android.mjs");
        expect(files).toContain("device-lab-mcp/src/backends/android-device.mjs");
        expect(files).toContain("device-lab-mcp/src/backends/ios-simulator.mjs");
        expect(files).toContain("device-lab-mcp/src/backends/ios-device.mjs");
        expect(files).toContain("device-lab-mcp/src/backends/windows-sandbox.mjs");
        expect(files).toContain("device-lab-mcp/src/backends/macos-vm.mjs");
        expect(files).toContain("device-lab-mcp/src/display/x11.mjs");
        expect(files).toContain("lab-mcp/package.json");
        expect(files).toContain("lab-mcp/package-lock.json");
        expect(files).toContain("lab-mcp/server.mjs");
        expect(files).toContain("lab-mcp/src/server.mjs");
        expect(files).toContain("lab-mcp/src/provider.mjs");
        expect(files).toContain("lab-mcp/src/tools.mjs");
    });
});
