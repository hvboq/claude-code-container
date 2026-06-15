import { readFileSync } from "fs";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
    deviceLabAllOwnersSnapshot,
    deviceLabOwnerId,
    deviceLabOwnerIdentity,
    formatDevicesAdminListAll,
    formatDevicesBackends,
    formatDevicesDoctor,
    formatDevicesList,
    formatDevicesStatus,
} from "../device-lab-admin.js";
import { deviceLabContainerName, deviceLabProjectMountPath } from "../device-lab-owner.js";
import { createDeviceLabAdminTestFixture } from "./helpers/device-lab-admin-fixture.js";

describe("device-lab admin CLI formatters", () => {
    const fixture = createDeviceLabAdminTestFixture();

    afterEach(() => {
        vi.restoreAllMocks();
        fixture.cleanup();
    });

    it("formats owner-scoped device status without exposing other owners", () => {
        const cwd = "/project/admin-test";
        const { owner } = fixture.setupFixture(cwd);

        const output = formatDevicesStatus(cwd);

        expect(output).toContain(`owner: ${owner}`);
        expect(output).toContain("android-emulator: 2 device(s)");
        expect(output).toContain("android-device: 2 device(s)");
        expect(output).toContain("ios-simulator: 2 device(s)");
        expect(output).toContain("ios-device: 1 device(s)");
        expect(output).not.toContain("android-foreign");
    });

    it("derives owner identity from the CCC container name and project mount path", () => {
        const cwd = "/home/user/project-a";
        const identity = deviceLabOwnerIdentity(cwd);

        expect(identity.basis).toBe(`${deviceLabContainerName(cwd)}:${deviceLabProjectMountPath(cwd)}`);
        expect(identity.ownerId).toMatch(/^[a-f0-9]{16}$/);
        expect(identity.ownerId).toBe(deviceLabOwnerId(cwd));
    });

    it("uses distinct owner namespaces for profiles and different worktree paths", () => {
        const cwd = "/home/user/project-a";
        const worktree = "/home/user/project-a-worktree";

        expect(deviceLabOwnerId(cwd, "work")).not.toBe(deviceLabOwnerId(cwd));
        expect(deviceLabOwnerId(cwd, "work")).not.toBe(deviceLabOwnerId(cwd, "lab-runner"));
        expect(deviceLabOwnerId(cwd, "work")).not.toBe(deviceLabOwnerId(worktree, "work"));
    });

    it("formats status using the requested profile owner namespace", () => {
        const cwd = "/project/admin-profile-test";
        const { owner } = fixture.setupFixture(cwd, "work");

        const output = formatDevicesStatus(cwd, "work");
        const defaultOutput = formatDevicesStatus(cwd);

        expect(output).toContain(`owner: ${owner}`);
        expect(output).toContain("android-emulator: 2 device(s)");
        expect(defaultOutput).not.toContain(`owner: ${owner}`);
        expect(defaultOutput).toContain("android-emulator: 0 device(s)");
    });

    it("lists current-owner device definitions grouped by backend", () => {
        const cwd = "/project/admin-list-test";
        fixture.setupFixture(cwd);

        const output = formatDevicesList(cwd);

        expect(output).toContain("android-emulator:");
        expect(output).toContain("android-device:");
        expect(output).toContain("android-owned  name=Pixel  status=stopped  platform=android");
        expect(output).toContain("android-running  name=Pixel Running  status=running  platform=android");
        expect(output).toContain("android-real  name=Real Pixel  status=attached  platform=android");
        expect(output).toContain("ios-owned  name=iPhone  status=booted  platform=ios");
        expect(output).toContain("ios-stopped  name=iPhone Stopped  status=stopped  platform=ios");
        expect(output).toContain("ios-device:");
        expect(output).toContain("ios-real  name=Real iPhone  status=attached  platform=ios");
        expect(output).toContain("windows-sandbox:");
        expect(output).not.toContain("android-foreign");
    });

    it("admin list reads all owner namespaces without mutating state", () => {
        const cwd = "/project/admin-list-all-test";
        const { owner, androidFile, otherOwnerFile } = fixture.setupFixture(cwd);
        const beforeOwned = readFileSync(androidFile, "utf-8");
        const beforeForeign = readFileSync(otherOwnerFile, "utf-8");

        const snapshot = deviceLabAllOwnersSnapshot();
        const output = formatDevicesAdminListAll();

        expect(snapshot.owners.map((entry) => entry.ownerId).sort()).toEqual(["other-owner", owner].sort());
        expect(output).toContain("=== CCC Devices Admin: All Owners ===");
        expect(output).toContain(`owner: ${owner}`);
        expect(output).toContain("owner: other-owner");
        expect(output).toContain("android-running  name=Pixel Running  status=running  platform=android");
        expect(output).toContain("android-foreign  name=Foreign  status=running  platform=android");
        expect(readFileSync(androidFile, "utf-8")).toBe(beforeOwned);
        expect(readFileSync(otherOwnerFile, "utf-8")).toBe(beforeForeign);
    });

    it("reports backend prerequisites as diagnostics without requiring devices", () => {
        const cwd = "/project/admin-backends-test";
        fixture.setupFixture(cwd);

        const backends = formatDevicesBackends(cwd);
        const doctor = formatDevicesDoctor(cwd);

        expect(backends).toContain("android-emulator:");
        expect(backends).toContain("android-device:");
        expect(backends).toContain("ios-device:");
        expect(backends).toContain("adb: missing");
        expect(backends).toContain("xcrun: missing");
        expect(doctor).toContain("Startup policy: lazy; these diagnostics do not start devices");
        expect(doctor).toContain("android-emulator: missing");
    });
});
