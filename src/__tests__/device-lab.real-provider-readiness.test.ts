import { describe, expect, it } from "vitest";
import { deviceLabSmoke } from "../device-lab-admin.js";

const level = Number(process.env.CCC_TEST_LEVEL || "0");
const enabled = level >= 1;
const lifecycleCommandPattern = /\b(start|run|launch|boot|delete|stop|shutdown)\b/i;

function commandArgsText(command: string): string {
    const firstSpace = command.indexOf(" ");
    return firstSpace === -1 ? "" : command.slice(firstSpace + 1);
}

describe.runIf(enabled)("level 1 real-provider readiness", () => {
    it("runs bounded non-destructive readiness checks and fails only on provider command failures", () => {
        const smoke = deviceLabSmoke(process.cwd(), 5000, undefined, { mode: "real-provider" });

        expect(smoke.mode).toBe("real-provider");
        expect(smoke.results.length).toBeGreaterThan(0);
        const failures = smoke.results.filter((result) => result.status === "FAIL");
        expect(failures).toEqual([]);
        for (const result of smoke.results) {
            for (const command of result.commands || []) {
                expect(commandArgsText(command.command)).not.toMatch(lifecycleCommandPattern);
            }
        }
    });
});
