import { mkdtempSync, readFileSync, rmSync } from "fs";
import { tmpdir } from "os";
import { join } from "path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createDeviceBrokerServer } from "../device-lab-broker.js";
import { cleanupOwner, close, listen, ownerRpcEndpoint, ownerRpcHeaders, writeBrokerDevices } from "./helpers/host-broker-test-fixture.js";

describe("device-lab host broker Appium session authority", () => {
    let originalHome: string | undefined;

    beforeEach(() => {
        originalHome = process.env.HOME;
        process.env.HOME = mkdtempSync(join(tmpdir(), "ccc-device-broker-appium-test-home-"));
    });

    afterEach(() => {
        if (process.env.HOME) rmSync(process.env.HOME, { recursive: true, force: true });
        if (originalHome === undefined) delete process.env.HOME;
        else process.env.HOME = originalHome;
    });

    it("records, reports, lists, and clears owner-scoped Android Appium metadata", async () => {
        const ownerId = "aaaabbbbccccdddd";
        const server = createDeviceBrokerServer({ cwd: "/project/broker-appium-test", host: "127.0.0.1", port: 0 });
        const baseUrl = await listen(server);
        const endpoint = ownerRpcEndpoint(baseUrl, ownerId);
        const headers = ownerRpcHeaders(ownerId);
        const root = writeBrokerDevices(ownerId, "android", [
            { id: "pixel-owned", status: "running", backend: "android-emulator", appium: null, appiumPort: 4723 },
            { id: "pixel-idle", status: "stopped", backend: "android-emulator", appium: null },
        ]);

        try {
            const record = await fetch(endpoint, {
                method: "POST",
                headers,
                body: JSON.stringify({
                    method: "broker.appium.record",
                    params: {
                        backend: "android-emulator",
                        deviceId: "pixel-owned",
                        appium: {
                            serverUrl: "http://127.0.0.1:4723",
                            sessionId: "ANDROID-SESSION-1",
                            serverPid: 12345,
                            port: 4723,
                            automationName: "UiAutomator2",
                            provider: "appium-uiautomator2",
                        },
                    },
                }),
            });
            expect(record.status).toBe(200);
            expect(await record.json()).toEqual(expect.objectContaining({
                ok: true,
                result: expect.objectContaining({
                    ownerId,
                    backend: "android-emulator",
                    stateKey: "android",
                    deviceId: "pixel-owned",
                    authority: "host-broker",
                    appium: expect.objectContaining({
                        authority: "host-broker",
                        serverUrl: "http://127.0.0.1:4723",
                        sessionId: "ANDROID-SESSION-1",
                        serverPid: 12345,
                        port: 4723,
                    }),
                }),
            }));

            const status = await fetch(endpoint, {
                method: "POST",
                headers,
                body: JSON.stringify({
                    method: "broker.appium.status",
                    params: { backend: "android-emulator", deviceId: "pixel-owned" },
                }),
            });
            expect(status.status).toBe(200);
            expect(await status.json()).toEqual(expect.objectContaining({
                ok: true,
                result: expect.objectContaining({
                    appium: expect.objectContaining({ sessionId: "ANDROID-SESSION-1", authority: "host-broker" }),
                    device: expect.objectContaining({ appiumPort: 4723 }),
                }),
            }));

            const list = await fetch(endpoint, {
                method: "POST",
                headers,
                body: JSON.stringify({
                    method: "broker.appium.list",
                    params: { backend: "android-emulator" },
                }),
            });
            expect(list.status).toBe(200);
            expect(await list.json()).toEqual(expect.objectContaining({
                ok: true,
                result: expect.objectContaining({
                    authority: "host-broker",
                    sessions: [
                        expect.objectContaining({ deviceId: "pixel-owned", appium: expect.objectContaining({ sessionId: "ANDROID-SESSION-1" }) }),
                        expect.objectContaining({ deviceId: "pixel-idle", appium: null }),
                    ],
                }),
            }));

            const clear = await fetch(endpoint, {
                method: "POST",
                headers,
                body: JSON.stringify({
                    method: "broker.appium.clear",
                    params: { backend: "android-emulator", deviceId: "pixel-owned" },
                }),
            });
            expect(clear.status).toBe(200);
            expect(await clear.json()).toEqual(expect.objectContaining({
                ok: true,
                result: expect.objectContaining({ cleared: true, authority: "host-broker" }),
            }));
            const devicesFile = JSON.parse(readFileSync(join(root, "devices.json"), "utf8")) as { devices: Array<{ id: string; appium: unknown }> };
            expect(devicesFile.devices.find((device) => device.id === "pixel-owned")?.appium).toBeNull();
        } finally {
            await close(server);
            cleanupOwner(ownerId);
        }
    });

    it("keeps Appium metadata isolated by CCC owner", async () => {
        const ownerA = "1111222233334444";
        const ownerB = "5555666677778888";
        const server = createDeviceBrokerServer({ cwd: "/project/broker-appium-owner-test", host: "127.0.0.1", port: 0 });
        const baseUrl = await listen(server);
        const endpointA = ownerRpcEndpoint(baseUrl, ownerA);
        const endpointB = ownerRpcEndpoint(baseUrl, ownerB);
        const headersA = ownerRpcHeaders(ownerA);
        const headersB = ownerRpcHeaders(ownerB);
        writeBrokerDevices(ownerA, "ios", [{ id: "ios-owned", status: "booted", backend: "ios-simulator", appium: null }]);

        try {
            const foreignStatus = await fetch(endpointB, {
                method: "POST",
                headers: headersB,
                body: JSON.stringify({
                    method: "broker.appium.status",
                    params: { backend: "ios-simulator", deviceId: "ios-owned" },
                }),
            });
            expect(foreignStatus.status).toBe(404);
            expect(await foreignStatus.json()).toEqual(expect.objectContaining({
                ok: false,
                error: "owner-device-not-found",
                ownerId: ownerB,
            }));

            const ownerRecord = await fetch(endpointA, {
                method: "POST",
                headers: headersA,
                body: JSON.stringify({
                    method: "broker.appium.record",
                    params: {
                        backend: "ios-simulator",
                        deviceId: "ios-owned",
                        serverUrl: "http://127.0.0.1:8100",
                        sessionId: "IOS-SESSION-1",
                        serverPid: 23456,
                        automationName: "XCUITest",
                    },
                }),
            });
            expect(ownerRecord.status).toBe(200);

            const foreignClear = await fetch(endpointB, {
                method: "POST",
                headers: headersB,
                body: JSON.stringify({
                    method: "broker.appium.clear",
                    params: { backend: "ios-simulator", deviceId: "ios-owned" },
                }),
            });
            expect(foreignClear.status).toBe(404);

            const ownerStatus = await fetch(endpointA, {
                method: "POST",
                headers: headersA,
                body: JSON.stringify({
                    method: "broker.appium.status",
                    params: { backend: "ios-simulator", deviceId: "ios-owned" },
                }),
            });
            expect(ownerStatus.status).toBe(200);
            expect(await ownerStatus.json()).toEqual(expect.objectContaining({
                ok: true,
                result: expect.objectContaining({
                    appium: expect.objectContaining({ sessionId: "IOS-SESSION-1", authority: "host-broker" }),
                }),
            }));
        } finally {
            await close(server);
            cleanupOwner(ownerA);
            cleanupOwner(ownerB);
        }
    });

    it("rejects unsupported backends and malformed Appium metadata", async () => {
        const ownerId = "9999aaaabbbbcccc";
        const server = createDeviceBrokerServer({ cwd: "/project/broker-appium-validation-test", host: "127.0.0.1", port: 0 });
        const baseUrl = await listen(server);
        const endpoint = ownerRpcEndpoint(baseUrl, ownerId);
        const headers = ownerRpcHeaders(ownerId);
        writeBrokerDevices(ownerId, "android-device", [{ id: "phone-owned", status: "attached", backend: "android-device", appium: null }]);

        try {
            const invalidBackend = await fetch(endpoint, {
                method: "POST",
                headers,
                body: JSON.stringify({
                    method: "broker.appium.status",
                    params: { backend: "windows-sandbox", deviceId: "phone-owned" },
                }),
            });
            expect(invalidBackend.status).toBe(400);
            expect(await invalidBackend.json()).toEqual(expect.objectContaining({
                ok: false,
                error: "invalid-appium-backend",
                allowed: ["android-emulator", "android-device", "ios-simulator", "ios-device"],
            }));

            const invalidUrl = await fetch(endpoint, {
                method: "POST",
                headers,
                body: JSON.stringify({
                    method: "broker.appium.record",
                    params: { backend: "android-device", deviceId: "phone-owned", serverUrl: "file:///tmp/socket", sessionId: "S1" },
                }),
            });
            expect(invalidUrl.status).toBe(400);
            expect(await invalidUrl.json()).toEqual(expect.objectContaining({ ok: false, error: "invalid-appium-server-url" }));

            const missingMetadata = await fetch(endpoint, {
                method: "POST",
                headers,
                body: JSON.stringify({
                    method: "broker.appium.record",
                    params: { backend: "android-device", deviceId: "phone-owned", automationName: "UiAutomator2" },
                }),
            });
            expect(missingMetadata.status).toBe(400);
            expect(await missingMetadata.json()).toEqual(expect.objectContaining({ ok: false, error: "missing-appium-metadata" }));

            const invalidId = await fetch(endpoint, {
                method: "POST",
                headers,
                body: JSON.stringify({
                    method: "broker.appium.clear",
                    params: { backend: "android-device", deviceId: "../phone-owned" },
                }),
            });
            expect(invalidId.status).toBe(400);
            expect(await invalidId.json()).toEqual(expect.objectContaining({ ok: false, error: "invalid-appium-device-id" }));
        } finally {
            await close(server);
            cleanupOwner(ownerId);
        }
    });
});
