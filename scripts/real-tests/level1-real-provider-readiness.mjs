import assert from "assert";
import { deviceLabSmoke } from "../../dist/device-lab-admin.js";

const lifecycleCommandPattern = /\b(start|run|launch|boot|delete|stop|shutdown)\b/i;

export const name = "level 1 real-provider readiness";

function commandArgsText(command) {
    const firstSpace = command.indexOf(" ");
    return firstSpace === -1 ? "" : command.slice(firstSpace + 1);
}

export async function run() {
    const smoke = deviceLabSmoke(process.cwd(), 5000, undefined, { mode: "real-provider" });
    assert.strictEqual(smoke.mode, "real-provider");
    assert.ok(smoke.results.length > 0);
    const failures = smoke.results.filter((result) => result.status === "FAIL");
    assert.deepStrictEqual(failures, []);
    for (const result of smoke.results) {
        for (const command of result.commands || []) {
            assert.strictEqual(lifecycleCommandPattern.test(commandArgsText(command.command)), false, command.command);
        }
    }
    return { status: "PASS" };
}
