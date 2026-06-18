import { mkdirSync, readFileSync } from "fs";
import { join } from "path";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
    devicesCli,
    formatDevicesSmoke,
} from "../device-lab-admin.js";
import { createDeviceLabAdminTestFixture } from "./helpers/device-lab-admin-fixture.js";

describe("device-lab admin smoke diagnostics", () => {
    const fixture = createDeviceLabAdminTestFixture();

    afterEach(() => {
        vi.restoreAllMocks();
        fixture.cleanup();
    });

    it("reports smoke SKIP for missing host prerequisites without starting devices", () => {
        const cwd = "/project/admin-smoke-skip-test";
        fixture.setupFixture(cwd);

        const smoke = formatDevicesSmoke(cwd);

        expect(smoke).toContain("=== CCC Devices Smoke ===");
        expect(smoke).toContain("Startup policy: lazy; smoke checks do not start devices");
        expect(smoke).toContain("android-emulator: SKIP - missing adb, emulator");
        expect(smoke).toContain("android-device: SKIP - missing adb");
        expect(smoke).toContain("ios-simulator: SKIP - missing xcrun");
        expect(smoke).toContain("ios-device: SKIP - missing xcrun, xcodebuild");
        expect(smoke).toContain("windows-sandbox: SKIP - missing wsb");
        expect(smoke).toContain("macos-vm: SKIP - missing tart, vz, utmctl");
    });

    it("reports opt-in real provider smoke mode without lifecycle commands", () => {
        const cwd = "/project/admin-smoke-real-provider-test";
        fixture.setupFixture(cwd);
        const binDir = join(fixture.homeDir, "bin");
        const logPath = join(fixture.homeDir, "smoke-real-provider.log");
        mkdirSync(binDir, { recursive: true });
        process.env.PATH = binDir;
        const recorder = `printf '%s %s\\n' "$0" "$*" >> "${logPath}"; echo ok; exit 0`;
        fixture.writeTool(binDir, "adb", recorder);
        fixture.writeTool(binDir, "emulator", recorder);
        fixture.writeTool(binDir, "xcrun", recorder);
        fixture.writeTool(binDir, "xcodebuild", recorder);
        fixture.writeTool(binDir, "wsb", recorder);
        fixture.writeTool(binDir, "tart", recorder);
        fixture.writeTool(binDir, "ssh", recorder);
        fixture.writeTool(binDir, "scp", recorder);

        const smoke = formatDevicesSmoke(cwd, 250, undefined, { mode: "real-provider" });

        expect(smoke).toContain("mode: real-provider (explicit opt-in)");
        expect(smoke).toContain("Real provider policy: bounded readiness/inventory commands only; no devices are created, started, stopped, or deleted");
        expect(smoke).toContain("android-emulator: PASS - real provider adb/emulator readiness responded; no emulator started");
        expect(smoke).toContain("android-device: PASS - real provider adb physical-device inventory responded; no device claimed");
        expect(smoke).toContain("ios-simulator: PASS - real provider simctl inventory responded; no simulator booted");
        expect(smoke).toContain("ios-device: PASS - real provider xctrace/xcodebuild inventory responded; no device claimed");
        expect(smoke).toContain("windows-sandbox: PASS - real provider Windows Sandbox CLI responded; no sandbox started");
        expect(smoke).toContain("macos-vm: PASS - real provider macOS VM CLI and SSH bridge responded; SCP bridge tool found; no VM started");
        expect(smoke).toContain(`${join(binDir, "scp")} path-check -> 0`);
        const commandLog = readFileSync(logPath, "utf-8");
        expect(commandLog).toContain("adb version");
        expect(commandLog).toContain("emulator -list-avds");
        expect(commandLog).toContain("xcrun simctl list -j");
        expect(commandLog).toContain("xcrun xctrace list devices");
        expect(commandLog).toContain("xcodebuild -version");
        expect(commandLog).toContain("wsb --help");
        expect(commandLog).toContain("tart --version");
        expect(commandLog).toContain("ssh -V");
        expect(commandLog).not.toMatch(/\b(start|run|launch|boot|delete|stop|shutdown)\b/);
    });

    it("reports missing macOS SSH/SCP bridge tools in real provider smoke without starting VMs", () => {
        const cwd = "/project/admin-smoke-real-provider-macos-bridge-test";
        fixture.setupFixture(cwd);
        const binDir = join(fixture.homeDir, "bin");
        mkdirSync(binDir, { recursive: true });
        process.env.PATH = binDir;
        fixture.writeTool(binDir, "tart", "echo tart-ok; exit 0");

        const smoke = formatDevicesSmoke(cwd, 250, undefined, { mode: "real-provider" });

        expect(smoke).toContain("macos-vm: SKIP - missing ssh, scp");
        expect(smoke).toContain(`${join(binDir, "tart")} --version -> 0`);
        expect(smoke).not.toMatch(/\b(tart|vz|utmctl) (start|run|launch|boot|delete|stop|shutdown)\b/);
    });

    it.each([
        { presentTool: "ssh", missingDetail: "missing scp" },
        { presentTool: "scp", missingDetail: "missing ssh" },
    ])("reports missing macOS $missingDetail bridge tool in real provider smoke", ({ presentTool, missingDetail }) => {
        const cwd = `/project/admin-smoke-real-provider-macos-${presentTool}-only-test`;
        fixture.setupFixture(cwd);
        const binDir = join(fixture.homeDir, "bin");
        mkdirSync(binDir, { recursive: true });
        process.env.PATH = binDir;
        fixture.writeTool(binDir, "tart", "echo tart-ok; exit 0");
        fixture.writeTool(binDir, presentTool, "echo bridge-ok; exit 0");

        const smoke = formatDevicesSmoke(cwd, 250, undefined, { mode: "real-provider" });

        expect(smoke).toContain(`macos-vm: SKIP - ${missingDetail}`);
        expect(smoke).toContain(`${join(binDir, "tart")} --version -> 0`);
        expect(smoke).not.toMatch(/\b(tart|vz|utmctl) (start|run|launch|boot|delete|stop|shutdown)\b/);
    });

    it("routes opt-in real provider smoke through the CLI with bounded timeout parsing", () => {
        const cwd = "/project/admin-smoke-real-cli-test";
        fixture.setupFixture(cwd);
        const binDir = join(fixture.homeDir, "bin");
        mkdirSync(binDir, { recursive: true });
        process.env.PATH = binDir;
        fixture.writeTool(binDir, "adb", "echo ok; exit 0");
        fixture.writeTool(binDir, "emulator", "echo ok; exit 0");
        const log = vi.spyOn(console, "log").mockImplementation(() => {});

        const exitCode = devicesCli(["smoke", "--real-lab", "--timeout-ms=123"], cwd);

        expect(exitCode).toBe(0);
        expect(log).toHaveBeenCalledWith(expect.stringContaining("mode: real-provider (explicit opt-in)"));
        expect(log).toHaveBeenCalledWith(expect.stringContaining("android-emulator: PASS - real provider adb/emulator readiness responded; no emulator started"));
    });

    it("rejects invalid smoke flags without running host tools", () => {
        const cwd = "/project/admin-smoke-invalid-flag-test";
        fixture.setupFixture(cwd);
        const error = vi.spyOn(console, "error").mockImplementation(() => {});

        const exitCode = devicesCli(["smoke", "--timeout-ms", "0"], cwd);

        expect(exitCode).toBe(1);
        expect(error).toHaveBeenCalledWith("Usage: ccc devices smoke [--real-provider|--real-lab] [--timeout-ms 1..600000]");
    });

    it("reports smoke PASS and FAIL from fake non-destructive host commands", () => {
        const cwd = "/project/admin-smoke-fake-test";
        fixture.setupFixture(cwd);
        const binDir = join(fixture.homeDir, "bin");
        mkdirSync(binDir, { recursive: true });
        process.env.PATH = binDir;
        fixture.writeTool(binDir, "adb", "echo adb-version; exit 0");
        fixture.writeTool(binDir, "emulator", "echo avd-one; exit 0");
        fixture.writeTool(binDir, "xcrun", "echo '{\"devices\":{}}'; exit 0");
        fixture.writeTool(binDir, "xcodebuild", "echo Xcode; exit 0");
        fixture.writeTool(binDir, "wsb", "echo wsb-help; exit 0");
        fixture.writeTool(binDir, "tart", "echo tart-version >&2; exit 7");

        const smoke = formatDevicesSmoke(cwd);

        expect(smoke).toContain("android-emulator: PASS - adb and emulator responded");
        expect(smoke).toContain("android-device: PASS - adb physical-device inventory responded");
        expect(smoke).toContain(`${join(binDir, "adb")} version -> 0`);
        expect(smoke).toContain(`${join(binDir, "emulator")} -list-avds -> 0`);
        expect(smoke).toContain("ios-simulator: PASS - xcrun simctl inventory responded");
        expect(smoke).toContain("ios-device: PASS - xcrun xctrace and xcodebuild responded");
        expect(smoke).toContain("windows-sandbox: PASS - wsb CLI responded");
        expect(smoke).toContain("macos-vm: FAIL - tart-version");
        expect(smoke).toContain(`${join(binDir, "tart")} --version -> 7`);
    });

    it("bounds smoke host command execution with a timeout", () => {
        const cwd = "/project/admin-smoke-timeout-test";
        fixture.setupFixture(cwd);
        const binDir = join(fixture.homeDir, "bin");
        mkdirSync(binDir, { recursive: true });
        process.env.PATH = binDir;
        fixture.writeTool(binDir, "adb", `"${process.execPath}" -e 'setTimeout(() => {}, 1000)'`);
        fixture.writeTool(binDir, "emulator", "echo avd-one; exit 0");

        const smoke = formatDevicesSmoke(cwd, 50);

        expect(smoke).toContain("android-emulator: FAIL -");
        expect(smoke).toContain(`${join(binDir, "adb")} version -> unknown`);
        expect(smoke).toMatch(/ETIMEDOUT|timed out|Timeout/i);
    });
});
