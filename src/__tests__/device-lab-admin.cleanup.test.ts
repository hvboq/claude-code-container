import { mkdirSync, readFileSync, writeFileSync } from "fs";
import { join } from "path";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
    cleanupOwnerDevices,
    stopAllOwnerDevices,
    stopOwnerDevice,
} from "../device-lab-admin.js";
import { createDeviceLabAdminTestFixture } from "./helpers/device-lab-admin-fixture.js";

describe("device-lab admin cleanup and stop commands", () => {
    const fixture = createDeviceLabAdminTestFixture();

    afterEach(() => {
        vi.restoreAllMocks();
        fixture.cleanup();
    });

    it("stops an owned device without mutating other owner devices", () => {
        const cwd = "/project/admin-stop-test";
        const { androidFile, otherOwnerFile } = fixture.setupFixture(cwd);
        const binDir = join(fixture.homeDir, "bin");
        mkdirSync(binDir, { recursive: true });
        process.env.PATH = binDir;
        fixture.writeTool(binDir, "adb", "exit 0");

        const result = stopOwnerDevice("android-running", cwd);

        expect(result.ok).toBe(true);
        expect(result.text).toContain("stopped: android-running");
        expect(fixture.readDeviceIds(androidFile)).toEqual(["android-owned:stopped", "android-running:stopped"]);
        expect(fixture.readDeviceIds(otherOwnerFile)).toEqual(["android-foreign:running"]);
    });

    it("explicit stop preserves active state when the backend stop command fails", () => {
        const cwd = "/project/admin-stop-failure-test";
        const { androidFile, otherOwnerFile } = fixture.setupFixture(cwd);
        const binDir = join(fixture.homeDir, "bin");
        mkdirSync(binDir, { recursive: true });
        process.env.PATH = binDir;
        fixture.writeTool(binDir, "adb", "echo stop-failed >&2; exit 9");

        const result = stopOwnerDevice("android-running", cwd);

        expect(result.ok).toBe(false);
        expect(result.text).toContain("failed: android-running");
        expect(result.text).toContain("command:");
        expect(result.text).toContain("-> 9");
        expect(fixture.readDeviceIds(androidFile)).toEqual(["android-owned:stopped", "android-running:running"]);
        expect(fixture.readDeviceIds(otherOwnerFile)).toEqual(["android-foreign:running"]);
    });

    it("cleans up running current-owner devices across all backends and preserves stopped and foreign devices", () => {
        const cwd = "/project/admin-cleanup-all-test";
        const { androidFile, androidDeviceFile, iosFile, iosDeviceFile, windowsFile, macosFile, otherOwnerFile } = fixture.setupFixture(cwd);
        const binDir = join(fixture.homeDir, "bin");
        const logPath = join(fixture.homeDir, "cleanup.log");
        mkdirSync(binDir, { recursive: true });
        process.env.PATH = binDir;
        fixture.writeTool(binDir, "adb", `echo "adb $*" >> "${logPath}"; exit 0`);
        fixture.writeTool(binDir, "xcrun", `echo "xcrun $*" >> "${logPath}"; exit 0`);
        fixture.writeTool(binDir, "wsb", `echo "wsb $*" >> "${logPath}"; exit 0`);
        fixture.writeTool(binDir, "tart", `echo "tart $*" >> "${logPath}"; exit 0`);

        const cleanup = cleanupOwnerDevices(cwd);

        expect(cleanup.results.filter((result) => result.status === "stopped").map((result) => result.id).sort()).toEqual([
            "android-real",
            "android-real-recording",
            "android-running",
            "ios-owned",
            "ios-real",
            "macos-owned",
            "windows-owned",
        ]);
        expect(fixture.readDeviceIds(androidFile)).toEqual(["android-owned:stopped", "android-running:stopped"]);
        expect(fixture.readDeviceIds(androidDeviceFile)).toEqual(["android-real:detached", "android-real-recording:detached"]);
        expect(fixture.readDeviceIds(iosFile)).toEqual(["ios-owned:stopped", "ios-stopped:stopped"]);
        expect(fixture.readDeviceIds(iosDeviceFile)).toEqual(["ios-real:detached"]);
        expect(fixture.readDeviceIds(windowsFile)).toEqual(["windows-owned:stopped"]);
        expect(fixture.readDeviceIds(macosFile)).toEqual(["macos-owned:stopped", "macos-stopped:stopped"]);
        expect(fixture.readDeviceIds(otherOwnerFile)).toEqual(["android-foreign:running"]);
        const log = readFileSync(logPath, "utf-8");
        expect(log).toContain("adb -s emulator-5582 emu kill");
        expect(log).toContain("adb -s R5CREAL456 shell pkill -2 screenrecord");
        expect(log).toContain("xcrun simctl shutdown IOS-UDID");
        expect(log).not.toContain("xcrun simctl shutdown REAL-IOS-UDID");
        expect(log).not.toContain("adb -s R5CREAL123 emu kill");
        expect(log).not.toContain("adb -s R5CREAL456 emu kill");
        expect(log).toContain("wsb stop --id 12345678-1234-4234-9234-1234567890ab");
        expect(log).toContain("tart stop ccc-mac");
        expect(log).not.toContain("IOS-STOPPED");
        expect(log).not.toContain("ccc-mac-stopped");
        expect(() => readFileSync(fixture.physicalLeaseLockPath("android-device", "R5CREAL123"), "utf-8")).toThrow();
        expect(() => readFileSync(fixture.physicalLeaseLockPath("android-device", "R5CREAL456"), "utf-8")).toThrow();
        expect(() => readFileSync(fixture.physicalLeaseLockPath("ios-device", "REAL-IOS-UDID"), "utf-8")).toThrow();
        expect(readFileSync(fixture.physicalLeaseLockPath("android-device", "FOREIGN-REAL"), "utf-8")).toContain("other-owner");
    });

    it("cleans stale process metadata even when device lifecycle status is already stopped", () => {
        const cwd = "/project/admin-cleanup-stale-metadata-test";
        const { androidFile, iosFile, windowsFile, macosFile, otherOwnerFile } = fixture.setupFixture(cwd);
        const android = fixture.readDevices(androidFile);
        android.push({
            id: "android-stale-recording",
            name: "Pixel Stale Recording",
            status: "stopped",
            platform: "android",
            serial: "emulator-5590",
            pid: 10101,
            appium: { serverPid: 20202 },
            recording: { active: true, pid: 30303, provider: "adb-screenrecord" },
        });
        writeFileSync(androidFile, JSON.stringify({ devices: android }));
        const ios = fixture.readDevices(iosFile);
        ios.push({
            id: "ios-stale-recording",
            name: "iPhone Stale Recording",
            status: "stopped",
            platform: "ios",
            udid: "IOS-STALE",
            appium: { serverPid: 40404 },
            recording: { active: true, pid: 50505, provider: "simctl-recordVideo" },
        });
        writeFileSync(iosFile, JSON.stringify({ devices: ios }));
        const windows = fixture.readDevices(windowsFile);
        windows.push({
            id: "windows-stale-pid",
            name: "Win Stale Pid",
            status: "stopped",
            platform: "windows",
            pid: 60606,
        });
        writeFileSync(windowsFile, JSON.stringify({ devices: windows }));
        const macos = fixture.readDevices(macosFile);
        macos.push({
            id: "macos-stale-pid",
            name: "Mac Stale Pid",
            status: "stopped",
            platform: "macos",
            provider: "tart",
            providerInstance: "ccc-mac-stale",
            pid: 70707,
        });
        writeFileSync(macosFile, JSON.stringify({ devices: macos }));
        const binDir = join(fixture.homeDir, "bin");
        const logPath = join(fixture.homeDir, "cleanup-stale.log");
        mkdirSync(binDir, { recursive: true });
        process.env.PATH = binDir;
        fixture.writeTool(binDir, "adb", `echo "adb $*" >> "${logPath}"; exit 0`);
        fixture.writeTool(binDir, "xcrun", `echo "xcrun $*" >> "${logPath}"; exit 0`);
        fixture.writeTool(binDir, "wsb", `echo "wsb $*" >> "${logPath}"; exit 0`);
        fixture.writeTool(binDir, "tart", `echo "tart $*" >> "${logPath}"; exit 0`);
        const killSpy = vi.spyOn(process, "kill").mockImplementation(() => true);

        const cleanup = cleanupOwnerDevices(cwd);

        expect(cleanup.results.filter((result) => result.status === "stopped").map((result) => result.id)).toEqual(expect.arrayContaining([
            "android-running",
            "android-stale-recording",
            "ios-owned",
            "ios-stale-recording",
            "macos-stale-pid",
            "macos-owned",
            "windows-stale-pid",
            "windows-owned",
        ]));
        expect(killSpy).toHaveBeenCalledWith(10101);
        expect(killSpy).toHaveBeenCalledWith(20202);
        expect(killSpy).toHaveBeenCalledWith(30303);
        expect(killSpy).toHaveBeenCalledWith(40404);
        expect(killSpy).toHaveBeenCalledWith(50505);
        expect(killSpy).toHaveBeenCalledWith(60606);
        expect(killSpy).toHaveBeenCalledWith(70707);

        const androidAfter = fixture.readDevices(androidFile);
        expect(androidAfter.find((device) => device.id === "android-stale-recording")).toEqual(expect.objectContaining({
            status: "stopped",
            pid: null,
            appium: null,
            recording: null,
        }));
        const iosAfter = fixture.readDevices(iosFile);
        expect(iosAfter.find((device) => device.id === "ios-stale-recording")).toEqual(expect.objectContaining({
            status: "stopped",
            appium: null,
            recording: null,
        }));
        expect(fixture.readDevices(windowsFile).find((device) => device.id === "windows-stale-pid")).toEqual(expect.objectContaining({
            status: "stopped",
            pid: null,
        }));
        expect(fixture.readDevices(macosFile).find((device) => device.id === "macos-stale-pid")).toEqual(expect.objectContaining({
            status: "stopped",
            pid: null,
        }));
        expect(fixture.readDeviceIds(otherOwnerFile)).toEqual(["android-foreign:running"]);
        const log = readFileSync(logPath, "utf-8");
        expect(log).toContain("adb -s emulator-5590 shell pkill -2 screenrecord");
        expect(log).not.toContain("adb -s emulator-5590 emu kill");
        expect(log).not.toContain("xcrun simctl shutdown IOS-STALE");
        expect(log).not.toContain("tart stop ccc-mac-stale");
    });

    it("clears volatile metadata when process.kill throws or pid metadata is invalid", () => {
        const cwd = "/project/admin-cleanup-stale-pid-values-test";
        const { androidFile } = fixture.setupFixture(cwd);
        const android = fixture.readDevices(androidFile);
        android.push({
            id: "android-invalid-pids",
            name: "Pixel Invalid Pids",
            status: "stopped",
            platform: "android",
            serial: "emulator-5594",
            pid: 0,
            appium: { serverPid: "not-a-number" },
            recording: { active: true, pid: 80808, provider: "adb-screenrecord" },
        });
        writeFileSync(androidFile, JSON.stringify({ devices: android }));
        const binDir = join(fixture.homeDir, "bin");
        const logPath = join(fixture.homeDir, "cleanup-invalid-pids.log");
        mkdirSync(binDir, { recursive: true });
        process.env.PATH = binDir;
        fixture.writeTool(binDir, "adb", `echo "adb $*" >> "${logPath}"; exit 0`);
        const killSpy = vi.spyOn(process, "kill").mockImplementation(() => {
            throw new Error("stale pid");
        });

        const cleanup = cleanupOwnerDevices(cwd);

        expect(cleanup.results.find((result) => result.id === "android-invalid-pids")?.status).toBe("stopped");
        expect(killSpy).toHaveBeenCalledWith(80808);
        expect(killSpy).not.toHaveBeenCalledWith(0);
        expect(killSpy).not.toHaveBeenCalledWith("not-a-number");
        expect(fixture.readDevices(androidFile).find((device) => device.id === "android-invalid-pids")).toEqual(expect.objectContaining({
            status: "stopped",
            pid: null,
            appium: null,
            recording: null,
        }));
        expect(readFileSync(logPath, "utf-8")).toContain("adb -s emulator-5594 shell pkill -2 screenrecord");
    });

    it("cleanup preserves active state for retry when lifecycle stop tools are missing", () => {
        const cwd = "/project/admin-cleanup-idempotent-test";
        const { androidFile, androidDeviceFile, iosFile, iosDeviceFile, windowsFile, macosFile, otherOwnerFile } = fixture.setupFixture(cwd);

        const first = cleanupOwnerDevices(cwd);
        const second = cleanupOwnerDevices(cwd);

        expect(first.results.filter((result) => result.status === "failed").map((result) => result.id).sort()).toEqual([
            "android-running",
            "ios-owned",
            "macos-owned",
            "windows-owned",
        ]);
        expect(first.results.filter((result) => result.status === "stopped").map((result) => result.id).sort()).toEqual([
            "android-real",
            "android-real-recording",
            "ios-real",
        ]);
        expect(second.results.filter((result) => result.status === "failed").map((result) => result.id).sort()).toEqual([
            "android-running",
            "ios-owned",
            "macos-owned",
            "windows-owned",
        ]);
        expect(fixture.readDeviceIds(androidFile)).toEqual(["android-owned:stopped", "android-running:running"]);
        expect(fixture.readDeviceIds(androidDeviceFile)).toEqual(["android-real:detached", "android-real-recording:detached"]);
        expect(fixture.readDeviceIds(iosFile)).toEqual(["ios-owned:booted", "ios-stopped:stopped"]);
        expect(fixture.readDeviceIds(iosDeviceFile)).toEqual(["ios-real:detached"]);
        expect(fixture.readDeviceIds(windowsFile)).toEqual(["windows-owned:running"]);
        expect(fixture.readDeviceIds(macosFile)).toEqual(["macos-owned:running", "macos-stopped:stopped"]);
        expect(fixture.readDeviceIds(otherOwnerFile)).toEqual(["android-foreign:running"]);
    });

    it("cleanup records failed stop commands and preserves active state for retry", () => {
        const cwd = "/project/admin-cleanup-failure-test";
        const { androidFile, windowsFile, otherOwnerFile } = fixture.setupFixture(cwd);
        const binDir = join(fixture.homeDir, "bin");
        mkdirSync(binDir, { recursive: true });
        process.env.PATH = binDir;
        fixture.writeTool(binDir, "adb", "echo adb-failed >&2; exit 9");
        fixture.writeTool(binDir, "wsb", "echo wsb-failed >&2; exit 8");

        const cleanup = cleanupOwnerDevices(cwd);

        const android = cleanup.results.find((result) => result.id === "android-running");
        const windows = cleanup.results.find((result) => result.id === "windows-owned");
        expect(android?.status).toBe("failed");
        expect(windows?.status).toBe("failed");
        expect(android?.commands[0]).toEqual(expect.objectContaining({ status: 9, stderr: expect.stringContaining("adb-failed") }));
        expect(windows?.commands[0]).toEqual(expect.objectContaining({ status: 8, stderr: expect.stringContaining("wsb-failed") }));
        expect(fixture.readDeviceIds(androidFile)).toEqual(["android-owned:stopped", "android-running:running"]);
        expect(fixture.readDevices(androidFile).find((device) => device.id === "android-running")).toEqual(expect.objectContaining({
            serial: "emulator-5582",
            pid: 999999,
        }));
        expect(fixture.readDeviceIds(windowsFile)).toEqual(["windows-owned:running"]);
        expect(fixture.readDeviceIds(otherOwnerFile)).toEqual(["android-foreign:running"]);
    });

    it("admin stop --all cleans active devices and matching physical leases across all owners", () => {
        const cwd = "/project/admin-stop-all-test";
        const { androidFile, androidDeviceFile, iosFile, iosDeviceFile, windowsFile, macosFile, otherOwnerFile } = fixture.setupFixture(cwd);
        const otherPhysicalDir = join(fixture.homeDir, ".ccc/devices/owners", "other-owner", "android-device");
        mkdirSync(otherPhysicalDir, { recursive: true });
        const otherPhysicalFile = join(otherPhysicalDir, "devices.json");
        writeFileSync(otherPhysicalFile, JSON.stringify({
            devices: [{ id: "foreign-real", name: "Foreign Real", status: "attached", platform: "android", physical: true, serial: "FOREIGN-REAL" }],
        }));
        const matchingForeignLock = fixture.physicalLeaseLockPath("android-device", "FOREIGN-REAL");
        writeFileSync(matchingForeignLock, JSON.stringify({ backend: "android-device", hardwareId: "FOREIGN-REAL", ownerId: "other-owner", deviceId: "foreign-real" }));
        const binDir = join(fixture.homeDir, "bin");
        const logPath = join(fixture.homeDir, "admin-stop-all.log");
        mkdirSync(binDir, { recursive: true });
        process.env.PATH = binDir;
        fixture.writeTool(binDir, "adb", `echo "adb $*" >> "${logPath}"; exit 0`);
        fixture.writeTool(binDir, "xcrun", `echo "xcrun $*" >> "${logPath}"; exit 0`);
        fixture.writeTool(binDir, "wsb", `echo "wsb $*" >> "${logPath}"; exit 0`);
        fixture.writeTool(binDir, "tart", `echo "tart $*" >> "${logPath}"; exit 0`);

        const result = stopAllOwnerDevices();

        expect(result.ok).toBe(true);
        expect(result.text).toContain("admin: stop --all");
        expect(result.text).toContain("owner: other-owner");
        expect(result.text).toContain("stopped: android-running  backend=android-emulator");
        expect(result.text).toContain("stopped: android-foreign  backend=android-emulator");
        expect(result.text).toContain("stopped: foreign-real  backend=android-device");
        expect(fixture.readDeviceIds(androidFile)).toEqual(["android-owned:stopped", "android-running:stopped"]);
        expect(fixture.readDeviceIds(androidDeviceFile)).toEqual(["android-real:detached", "android-real-recording:detached"]);
        expect(fixture.readDeviceIds(iosFile)).toEqual(["ios-owned:stopped", "ios-stopped:stopped"]);
        expect(fixture.readDeviceIds(iosDeviceFile)).toEqual(["ios-real:detached"]);
        expect(fixture.readDeviceIds(windowsFile)).toEqual(["windows-owned:stopped"]);
        expect(fixture.readDeviceIds(macosFile)).toEqual(["macos-owned:stopped", "macos-stopped:stopped"]);
        expect(fixture.readDeviceIds(otherOwnerFile)).toEqual(["android-foreign:stopped"]);
        expect(fixture.readDeviceIds(otherPhysicalFile)).toEqual(["foreign-real:detached"]);
        const log = readFileSync(logPath, "utf-8");
        expect(log).toContain("adb -s emulator-5582 emu kill");
        expect(log).toContain("adb -s R5CREAL456 shell pkill -2 screenrecord");
        expect(log).not.toContain("adb -s R5CREAL123 emu kill");
        expect(log).not.toContain("adb -s FOREIGN-REAL emu kill");
        expect(log).toContain("xcrun simctl shutdown IOS-UDID");
        expect(log).toContain("wsb stop --id 12345678-1234-4234-9234-1234567890ab");
        expect(log).toContain("tart stop ccc-mac");
        expect(() => readFileSync(fixture.physicalLeaseLockPath("android-device", "R5CREAL123"), "utf-8")).toThrow();
        expect(() => readFileSync(fixture.physicalLeaseLockPath("android-device", "R5CREAL456"), "utf-8")).toThrow();
        expect(() => readFileSync(fixture.physicalLeaseLockPath("ios-device", "REAL-IOS-UDID"), "utf-8")).toThrow();
        expect(() => readFileSync(matchingForeignLock, "utf-8")).toThrow();
    });

    it("admin stop --all reports failures and preserves retryable active definitions", () => {
        const cwd = "/project/admin-stop-all-failure-test";
        const { androidFile, windowsFile, otherOwnerFile } = fixture.setupFixture(cwd);
        const binDir = join(fixture.homeDir, "bin");
        mkdirSync(binDir, { recursive: true });
        process.env.PATH = binDir;
        fixture.writeTool(binDir, "adb", "echo adb-failed >&2; exit 9");
        fixture.writeTool(binDir, "wsb", "echo wsb-failed >&2; exit 8");

        const result = stopAllOwnerDevices();

        expect(result.ok).toBe(false);
        expect(result.text).toContain("failed: android-running  backend=android-emulator");
        expect(result.text).toContain("failed: android-foreign  backend=android-emulator");
        expect(result.text).toContain("failed: windows-owned  backend=windows-sandbox");
        expect(result.text).toContain("failed: 5");
        expect(fixture.readDeviceIds(androidFile)).toEqual(["android-owned:stopped", "android-running:running"]);
        expect(fixture.readDeviceIds(windowsFile)).toEqual(["windows-owned:running"]);
        expect(fixture.readDeviceIds(otherOwnerFile)).toEqual(["android-foreign:running"]);
    });

    it("bounds cleanup stop command execution with a timeout", () => {
        const cwd = "/project/admin-cleanup-timeout-test";
        const { androidFile, otherOwnerFile } = fixture.setupFixture(cwd);
        const binDir = join(fixture.homeDir, "bin");
        mkdirSync(binDir, { recursive: true });
        process.env.PATH = binDir;
        fixture.writeTool(binDir, "adb", `"${process.execPath}" -e 'setTimeout(() => {}, 1000)'`);

        const cleanup = cleanupOwnerDevices(cwd, 50);

        const android = cleanup.results.find((result) => result.id === "android-running");
        expect(android?.status).toBe("failed");
        expect(android?.commands[0]).toEqual(expect.objectContaining({
            status: null,
            stderr: expect.stringMatching(/ETIMEDOUT|timed out|Timeout/i),
        }));
        expect(fixture.readDeviceIds(androidFile)).toEqual(["android-owned:stopped", "android-running:running"]);
        expect(fixture.readDevices(androidFile).find((device) => device.id === "android-running")).toEqual(expect.objectContaining({
            serial: "emulator-5582",
            pid: 999999,
        }));
        expect(fixture.readDeviceIds(otherOwnerFile)).toEqual(["android-foreign:running"]);
    });

    it("refuses to stop unknown devices from other owner namespaces", () => {
        const cwd = "/project/admin-foreign-stop-test";
        const { otherOwnerFile } = fixture.setupFixture(cwd);

        const result = stopOwnerDevice("android-foreign", cwd);

        expect(result.ok).toBe(false);
        expect(result.text).toContain("Device not found for owner");
        expect(fixture.readDeviceIds(otherOwnerFile)).toEqual(["android-foreign:running"]);
    });
});
