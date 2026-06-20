import assert from "assert";
import { deviceLabSmoke } from "../../dist/device-lab-admin.js";

const lifecycleCommandPattern = /\b(start|run|launch|boot|delete|stop|shutdown)\b/i;
const expectedBackends = [
    { backend: "android-emulator", label: "Android emulator readiness" },
    { backend: "android-device", label: "Android physical device readiness" },
    { backend: "ios-simulator", label: "iOS Simulator readiness" },
    { backend: "ios-device", label: "iOS physical device readiness" },
    { backend: "windows-sandbox", label: "Windows Sandbox readiness" },
    { backend: "macos-vm", label: "macOS VM readiness" },
];

export const name = "level 1 real-provider readiness";

function commandArgsText(command) {
    const firstSpace = command.indexOf(" ");
    return firstSpace === -1 ? "" : command.slice(firstSpace + 1);
}

export async function run() {
    const smoke = deviceLabSmoke(process.cwd(), 5000, undefined, { mode: "real-provider" });
    assert.strictEqual(smoke.mode, "real-provider");
    assert.deepStrictEqual(smoke.results.map((result) => result.backend).sort(), expectedBackends.map((item) => item.backend).sort());
    const steps = expectedBackends.map((item) => {
        const result = smoke.results.find((candidate) => candidate.backend === item.backend);
        if (!result) return { name: item.label, status: "FAIL", reason: "missing readiness result" };
        if (result.status === "SKIP") return { name: item.label, status: "SKIP", reason: result.detail };
        if (result.status === "FAIL") return { name: item.label, status: "FAIL", reason: result.detail };
        for (const command of result.commands || []) {
            assert.strictEqual(lifecycleCommandPattern.test(commandArgsText(command.command)), false, command.command);
        }
        return { name: item.label, status: "PASS" };
    });
    return { status: steps.some((step) => step.status === "FAIL") ? "FAIL" : "PASS", steps };
}
