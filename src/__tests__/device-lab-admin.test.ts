import { readFileSync } from "fs";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
    deviceLabAllOwnersSnapshot,
    formatDevicesAdminListAll,
    formatDevicesBackends,
    formatDevicesDoctor,
    formatDevicesList,
    formatDevicesStatus,
} from "../device-lab-admin.js";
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
