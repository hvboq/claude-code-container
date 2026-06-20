import { spawnSync } from "child_process";
import { join } from "path";
import { describe, expect, it } from "vitest";
import { repoRoot } from "./helpers/device-lab-mcp-fixture.js";

const runner = join(repoRoot, "scripts", "test-level.js");

function dryRun(level: string) {
    const result = spawnSync(process.execPath, [runner, level, "--dry-run"], {
        cwd: repoRoot,
        encoding: "utf-8",
    });
    expect(result.status).toBe(0);
    return JSON.parse(result.stdout) as { level: number; args: string[]; env: Record<string, string> };
}

function dryRunNode(level: string) {
    const result = spawnSync(process.execPath, [runner, level, "--dry-run", "--node-test"], {
        cwd: repoRoot,
        encoding: "utf-8",
    });
    expect(result.status).toBe(0);
    return JSON.parse(result.stdout) as { level: number; mode: string; args: string[]; env: Record<string, string> };
}

describe("test level runner", () => {
    it("keeps level 0 mapped to the default vitest suite", () => {
        const plan = dryRun("0");

        expect(plan.level).toBe(0);
        expect(plan.env.CCC_TEST_LEVEL).toBe("0");
        expect(plan.args).toEqual(expect.arrayContaining(["run"]));
        expect(plan.args).not.toEqual(expect.arrayContaining(["src/__tests__/device-lab.real-provider-readiness.test.ts"]));
    });

    it("maps opt-in real levels to focused real-environment tests", () => {
        const level1 = dryRun("level1");
        const level2 = dryRun("2");
        const level3 = dryRun("3");

        expect(level1.args).toEqual(expect.arrayContaining(["src/__tests__/device-lab.real-provider-readiness.test.ts"]));
        expect(level1.args).toEqual(expect.arrayContaining(["--reporter", "verbose"]));
        expect(level2.args).toEqual(expect.arrayContaining([
            "src/__tests__/device-lab.real-provider-readiness.test.ts",
            "src/__tests__/device-lab.real-host-integration.test.ts",
            "src/__tests__/device-lab.real-windows-sandbox.test.ts",
            "src/__tests__/lab-mcp.real-linux-vm.test.ts",
        ]));
        expect(level3.args).toEqual(expect.arrayContaining([
            "src/__tests__/device-lab.real-destructive.test.ts",
        ]));
    });

    it("prints usage for invalid levels without running vitest", () => {
        const result = spawnSync(process.execPath, [runner, "9"], {
            cwd: repoRoot,
            encoding: "utf-8",
        });

        expect(result.status).toBe(1);
        expect(result.stderr).toContain("Usage: node scripts/test-level.js");
    });

    it("can target self-contained node tests for installed package fallback", () => {
        const level2 = dryRunNode("2");

        expect(level2.mode).toBe("node-test");
        expect(level2.args.join("\n")).toContain("scripts/real-tests/run.mjs");
        expect(level2.args.join("\n")).toContain("scripts/real-tests/level1-real-provider-readiness.mjs");
        expect(level2.args.join("\n")).toContain("scripts/real-tests/level2-host-integration-slots.mjs");
        expect(level2.args.join("\n")).toContain("scripts/real-tests/level2-windows-sandbox.mjs");
        expect(level2.args.join("\n")).toContain("scripts/real-tests/level2-real-linux-vm.mjs");
    });
});
