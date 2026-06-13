import { mkdirSync, readFileSync, writeFileSync } from "fs";
import { join } from "path";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
    deleteOwnerDevice,
    devicesCli,
    pruneAllOwnerDevices,
    pruneOwnerDevices,
} from "../device-lab-admin.js";
import { createDeviceLabAdminTestFixture } from "./helpers/device-lab-admin-fixture.js";

describe("device-lab admin delete, prune, and CLI commands", () => {
    const fixture = createDeviceLabAdminTestFixture();

    afterEach(() => {
        vi.restoreAllMocks();
        fixture.cleanup();
    });

    it("deletes only owned stopped devices and refuses running definitions", () => {
        const cwd = "/project/admin-delete-test";
        const { androidFile, otherOwnerFile } = fixture.setupFixture(cwd);

        const running = deleteOwnerDevice("android-running", cwd);
        const stopped = deleteOwnerDevice("android-owned", cwd);

        expect(running.ok).toBe(false);
        expect(running.text).toContain("Refusing to delete android-running while status is running");
        expect(stopped.ok).toBe(true);
        expect(fixture.readDeviceIds(androidFile)).toEqual(["android-running:running"]);
        expect(fixture.readDeviceIds(otherOwnerFile)).toEqual(["android-foreign:running"]);
    });

    it("prunes current-owner stopped definitions while preserving running and foreign devices", () => {
        const cwd = "/project/admin-prune-test";
        const { androidFile, iosFile, otherOwnerFile } = fixture.setupFixture(cwd);

        const result = pruneOwnerDevices(cwd);

        expect(result.ok).toBe(true);
        expect(result.text).toContain("pruned: android-owned  backend=android-emulator");
        expect(fixture.readDeviceIds(androidFile)).toEqual(["android-running:running"]);
        expect(fixture.readDeviceIds(iosFile)).toEqual(["ios-owned:booted"]);
        expect(fixture.readDeviceIds(otherOwnerFile)).toEqual(["android-foreign:running"]);
    });

    it("admin prune removes stopped and detached definitions across all owners only", () => {
        const cwd = "/project/admin-prune-all-test";
        const { androidFile, androidDeviceFile, iosFile, iosDeviceFile, windowsFile, macosFile, otherOwnerFile } = fixture.setupFixture(cwd);
        const otherPhysicalDir = join(fixture.homeDir, ".ccc/devices/owners", "other-owner", "android-device");
        mkdirSync(otherPhysicalDir, { recursive: true });
        const otherPhysicalFile = join(otherPhysicalDir, "devices.json");
        writeFileSync(otherPhysicalFile, JSON.stringify({
            devices: [
                { id: "foreign-real-detached", name: "Foreign Real", status: "detached", platform: "android", physical: true, serial: "FOREIGN-REAL" },
                { id: "foreign-real-attached", name: "Foreign Attached", status: "attached", platform: "android", physical: true, serial: "FOREIGN-ATTACHED" },
            ],
        }));
        const matchingForeignLock = fixture.physicalLeaseLockPath("android-device", "FOREIGN-REAL");
        writeFileSync(matchingForeignLock, JSON.stringify({ backend: "android-device", hardwareId: "FOREIGN-REAL", ownerId: "other-owner", deviceId: "foreign-real-detached" }));

        const result = pruneAllOwnerDevices();

        expect(result.ok).toBe(true);
        expect(result.text).toContain("admin: prune");
        expect(result.text).toContain("owner: other-owner");
        expect(result.text).toContain("pruned: android-owned  backend=android-emulator");
        expect(result.text).toContain("pruned: foreign-real-detached  backend=android-device");
        expect(fixture.readDeviceIds(androidFile)).toEqual(["android-running:running"]);
        expect(fixture.readDeviceIds(androidDeviceFile)).toEqual(["android-real:attached", "android-real-recording:attached"]);
        expect(fixture.readDeviceIds(iosFile)).toEqual(["ios-owned:booted"]);
        expect(fixture.readDeviceIds(iosDeviceFile)).toEqual(["ios-real:attached"]);
        expect(fixture.readDeviceIds(windowsFile)).toEqual(["windows-owned:running"]);
        expect(fixture.readDeviceIds(macosFile)).toEqual(["macos-owned:running"]);
        expect(fixture.readDeviceIds(otherOwnerFile)).toEqual(["android-foreign:running"]);
        expect(fixture.readDeviceIds(otherPhysicalFile)).toEqual(["foreign-real-attached:attached"]);
        expect(() => readFileSync(matchingForeignLock, "utf-8")).toThrow();
    });

    it("devices CLI exposes explicit admin commands and rejects implicit all-owner usage", () => {
        const cwd = "/project/admin-cli-test";
        fixture.setupFixture(cwd);
        const logSpy = vi.spyOn(console, "log").mockImplementation(() => undefined);
        const errorSpy = vi.spyOn(console, "error").mockImplementation(() => undefined);

        expect(devicesCli(["admin", "list", "--all"], cwd)).toBe(0);
        expect(logSpy).toHaveBeenLastCalledWith(expect.stringContaining("android-foreign"));
        expect(devicesCli(["admin", "prune"], cwd)).toBe(0);
        expect(logSpy).toHaveBeenLastCalledWith(expect.stringContaining("admin: prune"));
        expect(devicesCli(["admin", "list"], cwd)).toBe(1);
        expect(errorSpy).toHaveBeenLastCalledWith("Usage: ccc devices admin <list --all|stop --all|prune>");
        expect(devicesCli(["admin", "stop"], cwd)).toBe(1);
        expect(errorSpy).toHaveBeenLastCalledWith("Usage: ccc devices admin <list --all|stop --all|prune>");
    });
});
