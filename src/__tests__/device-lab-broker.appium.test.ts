import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "fs";
import { createServer } from "http";
import { AddressInfo } from "net";
import { homedir, tmpdir } from "os";
import { join } from "path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createDeviceBrokerServer } from "../device-lab-broker.js";
import { cleanupOwner, close, listen, ownerRpcEndpoint, ownerRpcHeaders, writeBrokerDevices } from "./helpers/host-broker-test-fixture.js";

async function createFakeAppiumServer(sessionId = "BROKER-SESSION-1", options: { deleteStatus?: number } = {}) {
    const requests: Array<{ method: string; url: string; body: unknown }> = [];
    const server = createServer((req, res) => {
        let raw = "";
        req.on("data", (chunk) => { raw += chunk; });
        req.on("end", () => {
            const body = raw ? JSON.parse(raw) : null;
            requests.push({ method: req.method || "GET", url: req.url || "/", body });
            const status = req.method === "DELETE" && req.url === `/session/${sessionId}` ? options.deleteStatus || 200 : 200;
            res.writeHead(status, { "content-type": "application/json" });
            if (req.method === "GET" && req.url === "/status") return res.end(JSON.stringify({ value: { ready: true } }));
            if (req.method === "POST" && req.url === "/session") return res.end(JSON.stringify({ value: { sessionId, capabilities: body?.capabilities?.alwaysMatch || {} } }));
            if (req.method === "GET" && req.url === `/session/${sessionId}`) return res.end(JSON.stringify({ value: { sessionId } }));
            if (req.method === "GET" && req.url === `/session/${sessionId}/source`) return res.end(JSON.stringify({ value: "<AppiumAUT />" }));
            if (req.method === "POST" && req.url === `/session/${sessionId}/actions`) return res.end(JSON.stringify({ value: null }));
            if (req.method === "DELETE" && req.url === `/session/${sessionId}`) return res.end(JSON.stringify(status >= 400 ? { value: { error: "delete failed" } } : { value: null }));
            res.end(JSON.stringify({ value: null }));
        });
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const address = server.address() as AddressInfo;
    return {
        url: `http://127.0.0.1:${address.port}`,
        port: address.port,
        requests,
        close: () => new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve())),
    };
}

describe("device-lab host broker Appium session authority", () => {
    let originalHome: string | undefined;

    beforeEach(() => {
        originalHome = process.env.HOME;
        process.env.HOME = mkdtempSync(join(tmpdir(), "ccc-device-broker-appium-test-home-"));
    });

    afterEach(() => {
        vi.restoreAllMocks();
        if (process.env.HOME) rmSync(process.env.HOME, { recursive: true, force: true });
        if (originalHome === undefined) delete process.env.HOME;
        else process.env.HOME = originalHome;
    });

    it("starts and stops host-broker owned Appium server metadata without creating a WebDriver session", async () => {
        const ownerId = "abcddcba12344321";
        const commandRunner = vi.fn((command) => ({
            mode: command.mode,
            provider: command.provider,
            executable: command.executable,
            args: command.args,
            status: 0,
            pid: 45678,
            stdout: "",
            stderr: "",
        }));
        const killSpy = vi.spyOn(process, "kill").mockImplementation(() => true);
        const server = createDeviceBrokerServer({
            cwd: "/project/broker-appium-process-test",
            host: "127.0.0.1",
            port: 0,
            providerPaths: { appium: "/fake/appium" },
            commandRunner,
        });
        const baseUrl = await listen(server);
        const endpoint = ownerRpcEndpoint(baseUrl, ownerId);
        const headers = ownerRpcHeaders(ownerId);
        writeBrokerDevices(ownerId, "ios-device", [
            { id: "iphone-owned", status: "attached", backend: "ios-device", udid: "REAL-UDID-1", appium: null },
        ]);

        try {
            const start = await fetch(endpoint, {
                method: "POST",
                headers,
                body: JSON.stringify({
                    method: "broker.appium.start",
                    params: { backend: "ios-device", deviceId: "iphone-owned", port: 8100 },
                }),
            });
            expect(start.status).toBe(200);
            expect(await start.json()).toEqual(expect.objectContaining({
                ok: true,
                result: expect.objectContaining({
                    started: true,
                    reused: false,
                    session: null,
                    appium: expect.objectContaining({
                        authority: "host-broker",
                        processOwner: "host-broker",
                        startedBy: "broker.appium.start",
                        serverUrl: "http://127.0.0.1:8100",
                        serverPid: 45678,
                        port: 8100,
                        automationName: "XCUITest",
                        provider: "appium-xcuitest",
                        physical: true,
                    }),
                    execution: expect.objectContaining({
                        mode: "detached",
                        provider: "appium",
                        executable: "/fake/appium",
                        args: ["server", "--port", "8100", "--base-path", "/"],
                    }),
                }),
            }));
            expect(commandRunner).toHaveBeenCalledTimes(1);
            expect(killSpy).not.toHaveBeenCalled();

            const reused = await fetch(endpoint, {
                method: "POST",
                headers,
                body: JSON.stringify({
                    method: "broker.appium.start",
                    params: { backend: "ios-device", deviceId: "iphone-owned", port: 8100 },
                }),
            });
            expect(reused.status).toBe(200);
            expect(await reused.json()).toEqual(expect.objectContaining({
                ok: true,
                result: expect.objectContaining({ started: false, reused: true }),
            }));
            expect(commandRunner).toHaveBeenCalledTimes(1);

            const stop = await fetch(endpoint, {
                method: "POST",
                headers,
                body: JSON.stringify({
                    method: "broker.appium.stop",
                    params: { backend: "ios-device", deviceId: "iphone-owned" },
                }),
            });
            expect(stop.status).toBe(200);
            expect(await stop.json()).toEqual(expect.objectContaining({
                ok: true,
                result: expect.objectContaining({
                    stopped: true,
                    stalePid: false,
                    signal: expect.objectContaining({ attempted: true, ok: true }),
                }),
            }));
            expect(killSpy).toHaveBeenCalledWith(45678, "SIGTERM");
        } finally {
            await close(server);
            cleanupOwner(ownerId);
        }
    });

    it("reports Appium start failures and clears stale broker-owned Appium pids on stop", async () => {
        const ownerId = "2222333344445555";
        const commandRunner = vi.fn((command) => ({
            mode: command.mode,
            provider: command.provider,
            executable: command.executable,
            args: command.args,
            status: null,
            error: "missing executable",
            stdout: "",
            stderr: "",
        }));
        const killSpy = vi.spyOn(process, "kill").mockImplementation(() => {
            throw new Error("stale pid");
        });
        const server = createDeviceBrokerServer({
            cwd: "/project/broker-appium-process-failure-test",
            host: "127.0.0.1",
            port: 0,
            providerPaths: { appium: "/missing/appium" },
            commandRunner,
        });
        const baseUrl = await listen(server);
        const endpoint = ownerRpcEndpoint(baseUrl, ownerId);
        const headers = ownerRpcHeaders(ownerId);
        const root = writeBrokerDevices(ownerId, "android-device", [
            { id: "phone-owned", status: "attached", backend: "android-device", appium: { authority: "host-broker", processOwner: "host-broker", startedBy: "broker.appium.start", serverPid: 56789, serverUrl: "http://127.0.0.1:8200" } },
        ]);

        try {
            const start = await fetch(endpoint, {
                method: "POST",
                headers,
                body: JSON.stringify({
                    method: "broker.appium.start",
                    params: { backend: "android-device", deviceId: "phone-owned", force: true, port: 8200 },
                }),
            });
            expect(start.status).toBe(502);
            expect(await start.json()).toEqual(expect.objectContaining({
                ok: false,
                error: "appium-server-start-failed",
                execution: expect.objectContaining({ provider: "appium", error: "missing executable" }),
            }));

            const stop = await fetch(endpoint, {
                method: "POST",
                headers,
                body: JSON.stringify({
                    method: "broker.appium.stop",
                    params: { backend: "android-device", deviceId: "phone-owned" },
                }),
            });
            expect(stop.status).toBe(200);
            expect(await stop.json()).toEqual(expect.objectContaining({
                ok: true,
                result: expect.objectContaining({
                    stopped: true,
                    stalePid: true,
                    signal: expect.objectContaining({ attempted: true, ok: false, error: "stale pid" }),
                }),
            }));
            expect(killSpy).toHaveBeenCalledWith(56789, "SIGTERM");
            const devicesFile = JSON.parse(readFileSync(join(root, "devices.json"), "utf8")) as { devices: Array<{ id: string; appium: unknown }> };
            expect(devicesFile.devices.find((device) => device.id === "phone-owned")?.appium).toBeNull();
        } finally {
            await close(server);
            cleanupOwner(ownerId);
        }
    });

    it("does not signal caller-recorded Appium pids without broker process provenance", async () => {
        const ownerId = "3333444455556666";
        const killSpy = vi.spyOn(process, "kill").mockImplementation(() => true);
        const server = createDeviceBrokerServer({ cwd: "/project/broker-appium-provenance-test", host: "127.0.0.1", port: 0 });
        const baseUrl = await listen(server);
        const endpoint = ownerRpcEndpoint(baseUrl, ownerId);
        const headers = ownerRpcHeaders(ownerId);
        writeBrokerDevices(ownerId, "android", [
            { id: "pixel-owned", status: "running", backend: "android-emulator", appium: { authority: "host-broker", serverPid: 67890, serverUrl: "http://127.0.0.1:8300" } },
        ]);

        try {
            const stop = await fetch(endpoint, {
                method: "POST",
                headers,
                body: JSON.stringify({
                    method: "broker.appium.stop",
                    params: { backend: "android-emulator", deviceId: "pixel-owned" },
                }),
            });
            expect(stop.status).toBe(200);
            expect(await stop.json()).toEqual(expect.objectContaining({
                ok: true,
                result: expect.objectContaining({
                    stopped: true,
                    stalePid: false,
                    signal: { attempted: false, ok: true },
                }),
            }));
            expect(killSpy).not.toHaveBeenCalled();
        } finally {
            await close(server);
            cleanupOwner(ownerId);
        }
    });

    it("force-starts Appium by first stopping the previous broker-owned pid", async () => {
        const ownerId = "4444555566667777";
        const commandRunner = vi.fn((command) => ({
            mode: command.mode,
            provider: command.provider,
            executable: command.executable,
            args: command.args,
            status: 0,
            pid: 77777,
            stdout: "",
            stderr: "",
        }));
        const killSpy = vi.spyOn(process, "kill").mockImplementation(() => true);
        const server = createDeviceBrokerServer({
            cwd: "/project/broker-appium-force-test",
            host: "127.0.0.1",
            port: 0,
            providerPaths: { appium: "/fake/appium" },
            commandRunner,
        });
        const baseUrl = await listen(server);
        const endpoint = ownerRpcEndpoint(baseUrl, ownerId);
        const headers = ownerRpcHeaders(ownerId);
        writeBrokerDevices(ownerId, "ios", [
            { id: "ios-owned", status: "booted", backend: "ios-simulator", appiumPort: 8400, appium: { authority: "host-broker", processOwner: "host-broker", startedBy: "broker.appium.start", serverPid: 11111, serverUrl: "http://127.0.0.1:8400" } },
        ]);

        try {
            const start = await fetch(endpoint, {
                method: "POST",
                headers,
                body: JSON.stringify({
                    method: "broker.appium.start",
                    params: { backend: "ios-simulator", deviceId: "ios-owned", force: true },
                }),
            });
            expect(start.status).toBe(200);
            expect(await start.json()).toEqual(expect.objectContaining({
                ok: true,
                result: expect.objectContaining({
                    started: true,
                    reused: false,
                    replaced: expect.objectContaining({ attempted: true, ok: true }),
                    appium: expect.objectContaining({ serverPid: 77777, port: 8400 }),
                }),
            }));
            expect(killSpy).toHaveBeenCalledWith(11111, "SIGTERM");
            expect(commandRunner).toHaveBeenCalledTimes(1);
        } finally {
            await close(server);
            cleanupOwner(ownerId);
        }
    });

    it("creates, reuses, proxies, and deletes broker-owned WebDriver sessions", async () => {
        const ownerId = "7777888899990000";
        const fakeAppium = await createFakeAppiumServer("ANDROID-BROKER-SESSION-1");
        const commandRunner = vi.fn((command) => ({
            mode: command.mode,
            provider: command.provider,
            executable: command.executable,
            args: command.args,
            status: 0,
            pid: 88888,
            stdout: "",
            stderr: "",
        }));
        const server = createDeviceBrokerServer({
            cwd: "/project/broker-appium-webdriver-test",
            host: "127.0.0.1",
            port: 0,
            providerPaths: { appium: "/fake/appium" },
            commandRunner,
        });
        const baseUrl = await listen(server);
        const endpoint = ownerRpcEndpoint(baseUrl, ownerId);
        const headers = ownerRpcHeaders(ownerId);
        const root = writeBrokerDevices(ownerId, "android", [
            { id: "pixel-owned", name: "Pixel Owned", status: "running", backend: "android-emulator", avdName: "Pixel_API", port: 5580, appium: null },
        ]);

        try {
            const ensure = await fetch(endpoint, {
                method: "POST",
                headers,
                body: JSON.stringify({
                    method: "broker.appium.session.ensure",
                    params: { backend: "android-emulator", deviceId: "pixel-owned", port: fakeAppium.port },
                }),
            });
            expect(ensure.status).toBe(200);
            expect(await ensure.json()).toEqual(expect.objectContaining({
                ok: true,
                result: expect.objectContaining({
                    created: true,
                    reused: false,
                    appium: expect.objectContaining({
                        serverUrl: fakeAppium.url,
                        serverPid: 88888,
                        sessionId: "ANDROID-BROKER-SESSION-1",
                        sessionCapabilities: expect.objectContaining({
                            platformName: "Android",
                            "appium:automationName": "UiAutomator2",
                            "appium:deviceName": "Pixel Owned",
                            "appium:udid": "emulator-5580",
                            "appium:avd": "Pixel_API",
                        }),
                    }),
                }),
            }));
            expect(commandRunner).toHaveBeenCalledWith(expect.objectContaining({
                provider: "appium",
                args: ["server", "--port", String(fakeAppium.port), "--base-path", "/", "--allow-insecure", "adb_shell"],
            }), expect.anything());
            expect(fakeAppium.requests.find((request) => request.method === "POST" && request.url === "/session")?.body).toEqual({
                capabilities: {
                    alwaysMatch: expect.objectContaining({
                        platformName: "Android",
                        "appium:automationName": "UiAutomator2",
                        "appium:deviceName": "Pixel Owned",
                    }),
                },
            });

            const reuse = await fetch(endpoint, {
                method: "POST",
                headers,
                body: JSON.stringify({
                    method: "broker.appium.session.ensure",
                    params: { backend: "android-emulator", deviceId: "pixel-owned" },
                }),
            });
            expect(reuse.status).toBe(200);
            expect(await reuse.json()).toEqual(expect.objectContaining({
                ok: true,
                result: expect.objectContaining({ created: false, reused: true }),
            }));

            const source = await fetch(endpoint, {
                method: "POST",
                headers,
                body: JSON.stringify({
                    method: "broker.appium.request",
                    params: { backend: "android-emulator", deviceId: "pixel-owned", method: "GET", path: "/source" },
                }),
            });
            expect(source.status).toBe(200);
            expect(await source.json()).toEqual(expect.objectContaining({
                ok: true,
                result: expect.objectContaining({
                    method: "GET",
                    path: "/source",
                    response: expect.objectContaining({ body: { value: "<AppiumAUT />" } }),
                }),
            }));

            const actions = await fetch(endpoint, {
                method: "POST",
                headers,
                body: JSON.stringify({
                    method: "broker.appium.request",
                    params: {
                        backend: "android-emulator",
                        deviceId: "pixel-owned",
                        method: "POST",
                        path: "/actions",
                        body: {
                            actions: [
                                {
                                    type: "pointer",
                                    id: "tap",
                                    parameters: { pointerType: "touch" },
                                    actions: [
                                        { type: "pointerMove", duration: 0, x: 10, y: 20 },
                                        { type: "pointerDown", button: 0 },
                                        { type: "pointerUp", button: 0 },
                                    ],
                                },
                            ],
                        },
                    },
                }),
            });
            expect(actions.status).toBe(200);
            expect(await actions.json()).toEqual(expect.objectContaining({
                ok: true,
                result: expect.objectContaining({ method: "POST", path: "/actions" }),
            }));

            const deleteSession = await fetch(endpoint, {
                method: "POST",
                headers,
                body: JSON.stringify({
                    method: "broker.appium.session.delete",
                    params: { backend: "android-emulator", deviceId: "pixel-owned" },
                }),
            });
            expect(deleteSession.status).toBe(200);
            expect(await deleteSession.json()).toEqual(expect.objectContaining({
                ok: true,
                result: expect.objectContaining({ deleted: true }),
            }));
            const devicesFile = JSON.parse(readFileSync(join(root, "devices.json"), "utf8")) as { devices: Array<{ id: string; appium: { sessionId?: unknown } }> };
            expect(devicesFile.devices.find((device) => device.id === "pixel-owned")?.appium.sessionId).toBeUndefined();
            expect(fakeAppium.requests.map((request) => `${request.method} ${request.url}`)).toEqual(expect.arrayContaining([
                "POST /session",
                "GET /status",
                "GET /session/ANDROID-BROKER-SESSION-1",
                "GET /session/ANDROID-BROKER-SESSION-1/source",
                "POST /session/ANDROID-BROKER-SESSION-1/actions",
                "DELETE /session/ANDROID-BROKER-SESSION-1",
            ]));
        } finally {
            await close(server);
            await fakeAppium.close();
            cleanupOwner(ownerId);
        }
    });

    it("refuses WebDriver session/proxy calls for caller-recorded arbitrary Appium server URLs", async () => {
        const ownerId = "8888999900001111";
        const server = createDeviceBrokerServer({ cwd: "/project/broker-appium-ssrf-test", host: "127.0.0.1", port: 0 });
        const baseUrl = await listen(server);
        const endpoint = ownerRpcEndpoint(baseUrl, ownerId);
        const headers = ownerRpcHeaders(ownerId);
        writeBrokerDevices(ownerId, "android", [
            {
                id: "pixel-owned",
                status: "running",
                backend: "android-emulator",
                appium: {
                    authority: "host-broker",
                    serverUrl: "http://169.254.169.254/latest",
                    sessionId: "CALLER-SESSION",
                },
            },
        ]);

        try {
            const request = await fetch(endpoint, {
                method: "POST",
                headers,
                body: JSON.stringify({
                    method: "broker.appium.request",
                    params: { backend: "android-emulator", deviceId: "pixel-owned", method: "GET", path: "/source" },
                }),
            });
            expect(request.status).toBe(400);
            expect(await request.json()).toEqual(expect.objectContaining({ ok: false, error: "missing-appium-session" }));

            const deleteSession = await fetch(endpoint, {
                method: "POST",
                headers,
                body: JSON.stringify({
                    method: "broker.appium.session.delete",
                    params: { backend: "android-emulator", deviceId: "pixel-owned" },
                }),
            });
            expect(deleteSession.status).toBe(200);
            expect(await deleteSession.json()).toEqual(expect.objectContaining({
                ok: true,
                result: expect.objectContaining({ deleted: false }),
            }));
        } finally {
            await close(server);
            cleanupOwner(ownerId);
        }
    });

    it("force-ensures a session by deleting the old broker-owned WebDriver session first", async () => {
        const ownerId = "9999000011112222";
        const fakeAppium = await createFakeAppiumServer("FORCED-SESSION-2");
        const server = createDeviceBrokerServer({ cwd: "/project/broker-appium-force-session-test", host: "127.0.0.1", port: 0 });
        const baseUrl = await listen(server);
        const endpoint = ownerRpcEndpoint(baseUrl, ownerId);
        const headers = ownerRpcHeaders(ownerId);
        writeBrokerDevices(ownerId, "ios", [
            {
                id: "ios-owned",
                status: "booted",
                backend: "ios-simulator",
                udid: "SIM-UDID-1",
                appium: {
                    authority: "host-broker",
                    processOwner: "host-broker",
                    startedBy: "broker.appium.start",
                    serverUrl: `http://127.0.0.1:${fakeAppium.port}`,
                    sessionId: "FORCED-SESSION-1",
                },
            },
        ]);

        try {
            const ensure = await fetch(endpoint, {
                method: "POST",
                headers,
                body: JSON.stringify({
                    method: "broker.appium.session.ensure",
                    params: { backend: "ios-simulator", deviceId: "ios-owned", force: true },
                }),
            });
            expect(ensure.status).toBe(200);
            expect(await ensure.json()).toEqual(expect.objectContaining({
                ok: true,
                result: expect.objectContaining({
                    created: true,
                    appium: expect.objectContaining({ sessionId: "FORCED-SESSION-2" }),
                }),
            }));
            expect(fakeAppium.requests.map((request) => `${request.method} ${request.url}`)).toEqual(expect.arrayContaining([
                "DELETE /session/FORCED-SESSION-1",
                "POST /session",
            ]));
        } finally {
            await close(server);
            await fakeAppium.close();
            cleanupOwner(ownerId);
        }
    });

    it("preserves WebDriver session metadata and does not create a replacement when force delete fails", async () => {
        const ownerId = "1212121234343434";
        const fakeAppium = await createFakeAppiumServer("FORCE-DELETE-FAIL", { deleteStatus: 500 });
        const server = createDeviceBrokerServer({ cwd: "/project/broker-appium-force-delete-failure-test", host: "127.0.0.1", port: 0 });
        const baseUrl = await listen(server);
        const endpoint = ownerRpcEndpoint(baseUrl, ownerId);
        const headers = ownerRpcHeaders(ownerId);
        const root = writeBrokerDevices(ownerId, "ios", [
            {
                id: "ios-owned",
                status: "booted",
                backend: "ios-simulator",
                udid: "SIM-UDID-2",
                appium: {
                    authority: "host-broker",
                    processOwner: "host-broker",
                    startedBy: "broker.appium.start",
                    serverUrl: `http://127.0.0.1:${fakeAppium.port}`,
                    sessionId: "FORCE-DELETE-FAIL",
                    sessionCapabilities: { platformName: "iOS" },
                },
            },
        ]);

        try {
            const ensure = await fetch(endpoint, {
                method: "POST",
                headers,
                body: JSON.stringify({
                    method: "broker.appium.session.ensure",
                    params: { backend: "ios-simulator", deviceId: "ios-owned", force: true },
                }),
            });
            expect(ensure.status).toBe(502);
            expect(await ensure.json()).toEqual(expect.objectContaining({
                ok: false,
                error: "appium-session-delete-failed",
                result: expect.objectContaining({
                    created: false,
                    appium: expect.objectContaining({ sessionId: "FORCE-DELETE-FAIL" }),
                }),
            }));
            expect(fakeAppium.requests.map((request) => `${request.method} ${request.url}`)).toEqual([
                "DELETE /session/FORCE-DELETE-FAIL",
            ]);
            const devicesFile = JSON.parse(readFileSync(join(root, "devices.json"), "utf8")) as { devices: Array<{ id: string; appium: { sessionId?: unknown } }> };
            expect(devicesFile.devices.find((device) => device.id === "ios-owned")?.appium.sessionId).toBe("FORCE-DELETE-FAIL");
        } finally {
            await close(server);
            await fakeAppium.close();
            cleanupOwner(ownerId);
        }
    });

    it("preserves WebDriver session metadata when Appium session deletion fails", async () => {
        const ownerId = "0000111122223333";
        const fakeAppium = await createFakeAppiumServer("DELETE-FAIL-SESSION", { deleteStatus: 500 });
        const server = createDeviceBrokerServer({ cwd: "/project/broker-appium-delete-failure-test", host: "127.0.0.1", port: 0 });
        const baseUrl = await listen(server);
        const endpoint = ownerRpcEndpoint(baseUrl, ownerId);
        const headers = ownerRpcHeaders(ownerId);
        const root = writeBrokerDevices(ownerId, "ios-device", [
            {
                id: "iphone-owned",
                status: "attached",
                backend: "ios-device",
                udid: "REAL-UDID-2",
                appium: {
                    authority: "host-broker",
                    processOwner: "host-broker",
                    startedBy: "broker.appium.start",
                    serverUrl: `http://127.0.0.1:${fakeAppium.port}`,
                    sessionId: "DELETE-FAIL-SESSION",
                    sessionCapabilities: { platformName: "iOS" },
                },
            },
        ]);

        try {
            const deleteSession = await fetch(endpoint, {
                method: "POST",
                headers,
                body: JSON.stringify({
                    method: "broker.appium.session.delete",
                    params: { backend: "ios-device", deviceId: "iphone-owned" },
                }),
            });
            expect(deleteSession.status).toBe(502);
            expect(await deleteSession.json()).toEqual(expect.objectContaining({
                ok: false,
                error: "appium-session-delete-failed",
                result: expect.objectContaining({
                    deleted: false,
                    appium: expect.objectContaining({ sessionId: "DELETE-FAIL-SESSION" }),
                }),
            }));
            const devicesFile = JSON.parse(readFileSync(join(root, "devices.json"), "utf8")) as { devices: Array<{ id: string; appium: { sessionId?: unknown } }> };
            expect(devicesFile.devices.find((device) => device.id === "iphone-owned")?.appium.sessionId).toBe("DELETE-FAIL-SESSION");
        } finally {
            await close(server);
            await fakeAppium.close();
            cleanupOwner(ownerId);
        }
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

            const foreignStart = await fetch(endpointB, {
                method: "POST",
                headers: headersB,
                body: JSON.stringify({
                    method: "broker.appium.start",
                    params: { backend: "ios-simulator", deviceId: "ios-owned", port: 8100 },
                }),
            });
            expect(foreignStart.status).toBe(404);
            expect(await foreignStart.json()).toEqual(expect.objectContaining({
                ok: false,
                error: "owner-device-not-found",
                ownerId: ownerB,
            }));

            const foreignEnsureSession = await fetch(endpointB, {
                method: "POST",
                headers: headersB,
                body: JSON.stringify({
                    method: "broker.appium.session.ensure",
                    params: { backend: "ios-simulator", deviceId: "ios-owned", port: 8100 },
                }),
            });
            expect(foreignEnsureSession.status).toBe(404);
            expect(await foreignEnsureSession.json()).toEqual(expect.objectContaining({
                ok: false,
                error: "owner-device-not-found",
                ownerId: ownerB,
            }));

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

    it("cleans owner runtime helpers, stops virtual devices, detaches physical devices, and preserves other owners", async () => {
        const ownerA = "1313131345454545";
        const ownerB = "4646464678787878";
        const commands: unknown[] = [];
        const commandRunner = vi.fn((command) => {
            commands.push(command);
            return {
                mode: command.mode,
                provider: command.provider,
                executable: command.executable,
                args: command.args,
                status: 0,
                stdout: "",
                stderr: "",
            };
        });
        const killSpy = vi.spyOn(process, "kill").mockImplementation(() => true);
        const server = createDeviceBrokerServer({
            cwd: "/project/broker-owner-cleanup-test",
            host: "127.0.0.1",
            port: 0,
            providerPaths: { adb: "/fake/adb", xcrun: "/fake/xcrun" },
            commandRunner,
        });
        const baseUrl = await listen(server);
        const endpointA = ownerRpcEndpoint(baseUrl, ownerA);
        const headersA = ownerRpcHeaders(ownerA);
        const androidRoot = writeBrokerDevices(ownerA, "android", [
            {
                id: "pixel-owned",
                status: "running",
                backend: "android-emulator",
                port: 5580,
                appium: { authority: "host-broker", processOwner: "host-broker", startedBy: "broker.appium.start", serverPid: 11111, serverUrl: "http://127.0.0.1:4723" },
                recording: { active: true, pid: 22222, provider: "adb-screenrecord" },
            },
            {
                id: "pixel-stopped",
                status: "stopped",
                backend: "android-emulator",
                appium: { authority: "host-broker", serverPid: 99999, serverUrl: "http://127.0.0.1:4999" },
            },
        ]);
        const iosRoot = writeBrokerDevices(ownerA, "ios", [
            {
                id: "ios-owned",
                status: "booted",
                backend: "ios-simulator",
                udid: "SIM-UDID-1",
                appium: { authority: "host-broker", processOwner: "host-broker", startedBy: "broker.appium.start", serverPid: 33333, serverUrl: "http://127.0.0.1:8100" },
            },
        ]);
        const phoneRoot = writeBrokerDevices(ownerA, "android-device", [
            {
                id: "phone-owned",
                status: "attached",
                backend: "android-device",
                serial: "USB123",
                appium: { authority: "host-broker", processOwner: "host-broker", startedBy: "broker.appium.start", serverPid: 44444, serverUrl: "http://127.0.0.1:8200" },
                recording: { active: true, pid: 55555, provider: "adb-screenrecord" },
            },
        ]);
        const foreignRoot = writeBrokerDevices(ownerB, "android", [
            {
                id: "foreign-pixel",
                status: "running",
                backend: "android-emulator",
                port: 5590,
                appium: { authority: "host-broker", processOwner: "host-broker", startedBy: "broker.appium.start", serverPid: 66666, serverUrl: "http://127.0.0.1:8300" },
            },
        ]);
        const leaseDir = join(homedir(), ".ccc/devices/physical-leases/android-device/locks");
        mkdirSync(leaseDir, { recursive: true });
        const ownerLease = join(leaseDir, `${encodeURIComponent("USB123")}.json`);
        const foreignLease = join(leaseDir, `${encodeURIComponent("USB999")}.json`);
        writeFileSync(ownerLease, JSON.stringify({ backend: "android-device", hardwareId: "USB123", ownerId: ownerA, deviceId: "phone-owned" }));
        writeFileSync(foreignLease, JSON.stringify({ backend: "android-device", hardwareId: "USB999", ownerId: ownerB, deviceId: "foreign-phone" }));
        const sharedToolchainDir = join(homedir(), ".ccc/devices/broker/toolchains/appium");
        const sharedImageDir = join(homedir(), ".ccc/devices/shared/images/macos");
        mkdirSync(sharedToolchainDir, { recursive: true });
        mkdirSync(sharedImageDir, { recursive: true });
        const sharedToolchainFile = join(sharedToolchainDir, "package.json");
        const sharedImageFile = join(sharedImageDir, "base-image.marker");
        writeFileSync(sharedToolchainFile, JSON.stringify({ name: "appium-cache", version: "test" }));
        writeFileSync(sharedImageFile, "base image marker");

        try {
            const cleanup = await fetch(endpointA, {
                method: "POST",
                headers: headersA,
                body: JSON.stringify({ method: "broker.cleanup.owner", params: {} }),
            });
            expect(cleanup.status).toBe(200);
            expect(await cleanup.json()).toEqual(expect.objectContaining({
                ok: true,
                result: expect.objectContaining({
                    ownerId: ownerA,
                    cleaned: true,
                    changedDevices: 4,
                    failed: 0,
                }),
            }));
            expect(killSpy).toHaveBeenCalledWith(11111, "SIGTERM");
            expect(killSpy).toHaveBeenCalledWith(22222, "SIGINT");
            expect(killSpy).toHaveBeenCalledWith(33333, "SIGTERM");
            expect(killSpy).toHaveBeenCalledWith(44444, "SIGTERM");
            expect(killSpy).toHaveBeenCalledWith(55555, "SIGINT");
            expect(killSpy).not.toHaveBeenCalledWith(99999, "SIGTERM");
            expect(killSpy).not.toHaveBeenCalledWith(66666, "SIGTERM");
            expect(commands).toEqual(expect.arrayContaining([
                expect.objectContaining({ provider: "adb", args: ["-s", "emulator-5580", "emu", "kill"] }),
                expect.objectContaining({ provider: "xcrun", args: ["simctl", "shutdown", "SIM-UDID-1"] }),
            ]));
            const android = JSON.parse(readFileSync(join(androidRoot, "devices.json"), "utf8")) as { devices: Array<Record<string, unknown>> };
            expect(android.devices.find((device) => device.id === "pixel-owned")).toEqual(expect.objectContaining({
                status: "stopped",
                appium: null,
                recording: null,
            }));
            expect(android.devices.find((device) => device.id === "pixel-stopped")?.appium).toBeNull();
            const ios = JSON.parse(readFileSync(join(iosRoot, "devices.json"), "utf8")) as { devices: Array<Record<string, unknown>> };
            expect(ios.devices.find((device) => device.id === "ios-owned")).toEqual(expect.objectContaining({
                status: "stopped",
                appium: null,
            }));
            const phone = JSON.parse(readFileSync(join(phoneRoot, "devices.json"), "utf8")) as { devices: Array<Record<string, unknown>> };
            expect(phone.devices.find((device) => device.id === "phone-owned")).toEqual(expect.objectContaining({
                status: "detached",
                appium: null,
                recording: null,
            }));
            expect(existsSync(ownerLease)).toBe(false);
            expect(existsSync(foreignLease)).toBe(true);
            expect(existsSync(sharedToolchainFile)).toBe(true);
            expect(readFileSync(sharedToolchainFile, "utf8")).toContain("appium-cache");
            expect(existsSync(sharedImageFile)).toBe(true);
            expect(readFileSync(sharedImageFile, "utf8")).toBe("base image marker");
            const foreign = JSON.parse(readFileSync(join(foreignRoot, "devices.json"), "utf8")) as { devices: Array<Record<string, unknown>> };
            expect(foreign.devices.find((device) => device.id === "foreign-pixel")).toEqual(expect.objectContaining({
                status: "running",
                appium: expect.objectContaining({ serverPid: 66666 }),
            }));
        } finally {
            await close(server);
            cleanupOwner(ownerA);
            cleanupOwner(ownerB);
        }
    });

    it("reports cleanup backend failures while still clearing readable owner state", async () => {
        const ownerId = "79797979abababab";
        const stale = new Error("no such process") as Error & { code: string };
        stale.code = "ESRCH";
        const killSpy = vi.spyOn(process, "kill").mockImplementation(() => {
            throw stale;
        });
        const server = createDeviceBrokerServer({ cwd: "/project/broker-owner-cleanup-partial-test", host: "127.0.0.1", port: 0 });
        const baseUrl = await listen(server);
        const endpoint = ownerRpcEndpoint(baseUrl, ownerId);
        const headers = ownerRpcHeaders(ownerId);
        const androidRoot = writeBrokerDevices(ownerId, "android", []);
        writeFileSync(join(androidRoot, "devices.json"), "x".repeat(300 * 1024));
        const iosRoot = writeBrokerDevices(ownerId, "ios", [
            {
                id: "ios-readable",
                status: "stopped",
                backend: "ios-simulator",
                appium: { authority: "host-broker", processOwner: "host-broker", startedBy: "broker.appium.start", serverPid: 88888, serverUrl: "http://127.0.0.1:8100" },
                recording: { active: true, pid: 77777 },
            },
        ]);
        writeBrokerDevices(ownerId, "ios-device", [
            { id: "iphone-conflict", status: "attached", backend: "ios-device", udid: "REAL-LEASE-CONFLICT" },
        ]);
        const leaseDir = join(homedir(), ".ccc/devices/physical-leases/ios-device/locks");
        mkdirSync(leaseDir, { recursive: true });
        const conflictingLease = join(leaseDir, `${encodeURIComponent("REAL-LEASE-CONFLICT")}.json`);
        writeFileSync(conflictingLease, JSON.stringify({ backend: "ios-device", hardwareId: "REAL-LEASE-CONFLICT", ownerId: "another-owner", deviceId: "iphone-conflict" }));

        try {
            const cleanup = await fetch(endpoint, {
                method: "POST",
                headers,
                body: JSON.stringify({ method: "broker.cleanup.owner", params: {} }),
            });
            expect(cleanup.status).toBe(200);
            expect(await cleanup.json()).toEqual(expect.objectContaining({
                ok: false,
                result: expect.objectContaining({
                    ownerId,
                    changedDevices: 2,
                    failed: 2,
                    results: expect.arrayContaining([
                        expect.objectContaining({ stateKey: "android", ok: false, error: "owner-devices-file-too-large" }),
                        expect.objectContaining({ stateKey: "ios", ok: true, changed: true }),
                        expect.objectContaining({ stateKey: "ios-device", ok: true, changed: true }),
                    ]),
                }),
            }));
            expect(killSpy).toHaveBeenCalledWith(88888, "SIGTERM");
            expect(killSpy).toHaveBeenCalledWith(77777, "SIGINT");
            const ios = JSON.parse(readFileSync(join(iosRoot, "devices.json"), "utf8")) as { devices: Array<Record<string, unknown>> };
            expect(ios.devices.find((device) => device.id === "ios-readable")?.appium).toBeNull();
            expect(ios.devices.find((device) => device.id === "ios-readable")?.recording).toBeNull();
            expect(existsSync(conflictingLease)).toBe(true);
        } finally {
            await close(server);
            cleanupOwner(ownerId);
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

            const invalidRequestPath = await fetch(endpoint, {
                method: "POST",
                headers,
                body: JSON.stringify({
                    method: "broker.appium.request",
                    params: { backend: "android-device", deviceId: "phone-owned", method: "GET", path: "http://127.0.0.1:1/status" },
                }),
            });
            expect(invalidRequestPath.status).toBe(400);
            expect(await invalidRequestPath.json()).toEqual(expect.objectContaining({ ok: false, error: "invalid-appium-request-path" }));

            const invalidRequestMethod = await fetch(endpoint, {
                method: "POST",
                headers,
                body: JSON.stringify({
                    method: "broker.appium.request",
                    params: { backend: "android-device", deviceId: "phone-owned", method: "PUT", path: "/source" },
                }),
            });
            expect(invalidRequestMethod.status).toBe(400);
            expect(await invalidRequestMethod.json()).toEqual(expect.objectContaining({
                ok: false,
                error: "invalid-appium-request-method",
                allowed: ["GET", "POST", "DELETE"],
            }));

            const disallowedPath = await fetch(endpoint, {
                method: "POST",
                headers,
                body: JSON.stringify({
                    method: "broker.appium.request",
                    params: { backend: "android-device", deviceId: "phone-owned", method: "GET", path: "/status" },
                }),
            });
            expect(disallowedPath.status).toBe(403);
            expect(await disallowedPath.json()).toEqual(expect.objectContaining({
                ok: false,
                error: "disallowed-appium-request",
                allowed: expect.arrayContaining(["GET /source", "POST /actions", "POST /execute/sync"]),
            }));

            const disallowedShell = await fetch(endpoint, {
                method: "POST",
                headers,
                body: JSON.stringify({
                    method: "broker.appium.request",
                    params: {
                        backend: "android-device",
                        deviceId: "phone-owned",
                        method: "POST",
                        path: "/execute/sync",
                        body: { script: "mobile: shell", args: [{ command: "rm", args: ["-rf", "/sdcard"] }] },
                    },
                }),
            });
            expect(disallowedShell.status).toBe(403);
            expect(await disallowedShell.json()).toEqual(expect.objectContaining({
                ok: false,
                error: "disallowed-appium-mobile-shell-command",
                allowed: expect.arrayContaining(["pm clear <package>", "svc wifi|data enable|disable", "settings put global airplane_mode_on"]),
            }));

            const allowedWifiShell = await fetch(endpoint, {
                method: "POST",
                headers,
                body: JSON.stringify({
                    method: "broker.appium.request",
                    params: {
                        backend: "android-device",
                        deviceId: "phone-owned",
                        method: "POST",
                        path: "/execute/sync",
                        body: { script: "mobile: shell", args: [{ command: "svc", args: ["wifi", "disable"] }] },
                    },
                }),
            });
            expect(allowedWifiShell.status).toBe(400);
            expect(await allowedWifiShell.json()).toEqual(expect.objectContaining({
                ok: false,
                error: "missing-appium-session",
            }));

            const invalidWifiShell = await fetch(endpoint, {
                method: "POST",
                headers,
                body: JSON.stringify({
                    method: "broker.appium.request",
                    params: {
                        backend: "android-device",
                        deviceId: "phone-owned",
                        method: "POST",
                        path: "/execute/sync",
                        body: { script: "mobile: shell", args: [{ command: "svc", args: ["wifi", "toggle"] }] },
                    },
                }),
            });
            expect(invalidWifiShell.status).toBe(403);
            expect(await invalidWifiShell.json()).toEqual(expect.objectContaining({
                ok: false,
                error: "disallowed-appium-mobile-shell-command",
            }));

            const allowedAirplaneSetting = await fetch(endpoint, {
                method: "POST",
                headers,
                body: JSON.stringify({
                    method: "broker.appium.request",
                    params: {
                        backend: "android-device",
                        deviceId: "phone-owned",
                        method: "POST",
                        path: "/execute/sync",
                        body: { script: "mobile: shell", args: [{ command: "settings", args: ["put", "global", "airplane_mode_on", "1"] }] },
                    },
                }),
            });
            expect(allowedAirplaneSetting.status).toBe(400);
            expect(await allowedAirplaneSetting.json()).toEqual(expect.objectContaining({
                ok: false,
                error: "missing-appium-session",
            }));

            const invalidAirplaneSetting = await fetch(endpoint, {
                method: "POST",
                headers,
                body: JSON.stringify({
                    method: "broker.appium.request",
                    params: {
                        backend: "android-device",
                        deviceId: "phone-owned",
                        method: "POST",
                        path: "/execute/sync",
                        body: { script: "mobile: shell", args: [{ command: "settings", args: ["put", "global", "airplane_mode_on", "yes"] }] },
                    },
                }),
            });
            expect(invalidAirplaneSetting.status).toBe(403);
            expect(await invalidAirplaneSetting.json()).toEqual(expect.objectContaining({
                ok: false,
                error: "disallowed-appium-mobile-shell-command",
            }));

            const allowedAirplaneBroadcast = await fetch(endpoint, {
                method: "POST",
                headers,
                body: JSON.stringify({
                    method: "broker.appium.request",
                    params: {
                        backend: "android-device",
                        deviceId: "phone-owned",
                        method: "POST",
                        path: "/execute/sync",
                        body: { script: "mobile: shell", args: [{ command: "am", args: ["broadcast", "-a", "android.intent.action.AIRPLANE_MODE", "--ez", "state", "true"] }] },
                    },
                }),
            });
            expect(allowedAirplaneBroadcast.status).toBe(400);
            expect(await allowedAirplaneBroadcast.json()).toEqual(expect.objectContaining({
                ok: false,
                error: "missing-appium-session",
            }));
        } finally {
            await close(server);
            cleanupOwner(ownerId);
        }
    });
});
