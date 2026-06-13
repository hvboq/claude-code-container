import { createServer } from "http";
import { AddressInfo } from "net";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { createDeviceBrokerServer } from "../device-lab-broker.js";
import { writeBrokerDevices } from "./helpers/host-broker-test-fixture.js";
import {
    cleanupDeviceLabMcpTestContext,
    createDeviceLabMcpTestContext,
    repoRoot,
    TIMEOUT,
    type DeviceLabMcpTestContext,
} from "./helpers/device-lab-mcp-fixture.js";

async function createFakeAppiumServer(sessionId = "MCP-BROKER-SESSION-1") {
    const requests: Array<{ method: string; url: string; body: unknown }> = [];
    const server = createServer((req, res) => {
        let raw = "";
        req.on("data", (chunk) => { raw += chunk; });
        req.on("end", () => {
            const body = raw ? JSON.parse(raw) : null;
            requests.push({ method: req.method || "GET", url: req.url || "/", body });
            res.writeHead(200, { "content-type": "application/json" });
            if (req.method === "GET" && req.url === "/status") return res.end(JSON.stringify({ value: { ready: true } }));
            if (req.method === "POST" && req.url === "/session") return res.end(JSON.stringify({ value: { sessionId } }));
            if (req.method === "GET" && req.url === `/session/${sessionId}`) return res.end(JSON.stringify({ value: { sessionId } }));
            if (req.method === "GET" && req.url === `/session/${sessionId}/source`) return res.end(JSON.stringify({ value: "<App><Text>Welcome</Text></App>" }));
            if (req.method === "POST" && req.url === `/session/${sessionId}/actions`) return res.end(JSON.stringify({ value: null }));
            if (req.method === "POST" && req.url === `/session/${sessionId}/keys`) return res.end(JSON.stringify({ value: null }));
            if (req.method === "POST" && req.url === `/session/${sessionId}/back`) return res.end(JSON.stringify({ value: null }));
            if (req.method === "POST" && req.url === `/session/${sessionId}/orientation`) return res.end(JSON.stringify({ value: null }));
            if (req.method === "POST" && req.url === `/session/${sessionId}/execute/sync`) return res.end(JSON.stringify({ value: null }));
            if (req.method === "POST" && req.url === `/session/${sessionId}/appium/device/press_keycode`) return res.end(JSON.stringify({ value: null }));
            if (req.method === "DELETE" && req.url === `/session/${sessionId}`) return res.end(JSON.stringify({ value: null }));
            res.end(JSON.stringify({ value: null }));
        });
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const address = server.address() as AddressInfo;
    return {
        port: address.port,
        requests,
        close: () => new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve())),
    };
}

describe("device-lab MCP broker Appium routing", () => {
    let context: DeviceLabMcpTestContext;
    let client: DeviceLabMcpTestContext["client"];

    beforeAll(async () => {
        context = await createDeviceLabMcpTestContext();
        client = context.client;
    }, TIMEOUT);

    afterAll(async () => {
        await cleanupDeviceLabMcpTestContext(context);
    }, TIMEOUT);

    it("routes Appium session record, status, list, and clear through an explicit host broker", { timeout: TIMEOUT }, async () => {
        const server = createDeviceBrokerServer({
            cwd: repoRoot,
            host: "127.0.0.1",
            port: 0,
            startedAt: "2026-01-01T00:00:00.000Z",
            providerPaths: { appium: "/fake/appium" },
            commandRunner: vi.fn((command) => ({
                mode: command.mode,
                provider: command.provider,
                executable: command.executable,
                args: command.args,
                status: 0,
                pid: 45678,
                stdout: "",
                stderr: "",
            })),
        });
        await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
        const address = server.address() as AddressInfo;
        const fakeAppium = await createFakeAppiumServer();
        const killSpy = vi.spyOn(process, "kill").mockImplementation(() => true);
        try {
            const echo = await client.callTool({
                name: "device_broker_rpc",
                arguments: {
                    method: "broker.echo",
                    params: { ownerProbe: true },
                    hostCandidates: ["127.0.0.1"],
                    port: address.port,
                    timeoutMs: 500,
                },
            });
            const echoPayload = JSON.parse(((echo.content as Array<{ text?: string }>)[0].text ?? "{}")) as {
                ok: boolean;
                ownerId: string;
            };
            expect(echoPayload.ok).toBe(true);
            writeBrokerDevices(echoPayload.ownerId, "ios-device", [
                { id: "iphone-owned", status: "attached", backend: "ios-device", udid: "REAL-UDID-1", appium: null },
            ]);

            const record = await client.callTool({
                name: "device_broker_appium",
                arguments: {
                    action: "record",
                    backend: "ios-device",
                    deviceId: "iphone-owned",
                    appium: {
                        serverUrl: "http://127.0.0.1:8100",
                        sessionId: "IOS-REAL-SESSION-1",
                    },
                    serverPid: 34567,
                    appiumPort: 8100,
                    automationName: "XCUITest",
                    provider: "appium-xcuitest",
                    physical: true,
                    hostCandidates: ["127.0.0.1"],
                    port: address.port,
                    timeoutMs: 500,
                },
            });
            expect(record.isError).not.toBe(true);
            expect(JSON.parse(((record.content as Array<{ text?: string }>)[0].text ?? "{}"))).toEqual(expect.objectContaining({
                ok: true,
                method: "broker.appium.record",
                result: expect.objectContaining({
                    authority: "host-broker",
                    appium: expect.objectContaining({
                        sessionId: "IOS-REAL-SESSION-1",
                        port: 8100,
                        serverPid: 34567,
                        provider: "appium-xcuitest",
                        physical: true,
                    }),
                }),
            }));

            const status = await client.callTool({
                name: "device_broker_appium",
                arguments: {
                    action: "status",
                    backend: "ios-device",
                    deviceId: "iphone-owned",
                    hostCandidates: ["127.0.0.1"],
                    port: address.port,
                    timeoutMs: 500,
                },
            });
            expect(JSON.parse(((status.content as Array<{ text?: string }>)[0].text ?? "{}"))).toEqual(expect.objectContaining({
                ok: true,
                method: "broker.appium.status",
                result: expect.objectContaining({
                    appium: expect.objectContaining({ sessionId: "IOS-REAL-SESSION-1", authority: "host-broker" }),
                }),
            }));

            const list = await client.callTool({
                name: "device_broker_appium",
                arguments: {
                    action: "list",
                    backend: "ios-device",
                    hostCandidates: ["127.0.0.1"],
                    port: address.port,
                    timeoutMs: 500,
                },
            });
            expect(JSON.parse(((list.content as Array<{ text?: string }>)[0].text ?? "{}"))).toEqual(expect.objectContaining({
                ok: true,
                method: "broker.appium.list",
                result: expect.objectContaining({
                    sessions: [expect.objectContaining({ deviceId: "iphone-owned", appium: expect.objectContaining({ sessionId: "IOS-REAL-SESSION-1" }) })],
                }),
            }));

            const clear = await client.callTool({
                name: "device_broker_appium",
                arguments: {
                    action: "clear",
                    backend: "ios-device",
                    deviceId: "iphone-owned",
                    hostCandidates: ["127.0.0.1"],
                    port: address.port,
                    timeoutMs: 500,
                },
            });
            expect(JSON.parse(((clear.content as Array<{ text?: string }>)[0].text ?? "{}"))).toEqual(expect.objectContaining({
                ok: true,
                method: "broker.appium.clear",
                result: expect.objectContaining({ cleared: true, authority: "host-broker" }),
            }));

            const start = await client.callTool({
                name: "device_broker_appium",
                arguments: {
                    action: "start",
                    backend: "ios-device",
                    deviceId: "iphone-owned",
                    appiumPort: fakeAppium.port,
                    hostCandidates: ["127.0.0.1"],
                    port: address.port,
                    timeoutMs: 500,
                },
            });
            expect(JSON.parse(((start.content as Array<{ text?: string }>)[0].text ?? "{}"))).toEqual(expect.objectContaining({
                ok: true,
                method: "broker.appium.start",
                result: expect.objectContaining({
                    started: true,
                    session: null,
                    appium: expect.objectContaining({
                        serverUrl: `http://127.0.0.1:${fakeAppium.port}`,
                        serverPid: 45678,
                        port: fakeAppium.port,
                    }),
                }),
            }));

            const ensureSession = await client.callTool({
                name: "device_broker_appium",
                arguments: {
                    action: "ensure-session",
                    backend: "ios-device",
                    deviceId: "iphone-owned",
                    hostCandidates: ["127.0.0.1"],
                    port: address.port,
                    timeoutMs: 500,
                },
            });
            expect(JSON.parse(((ensureSession.content as Array<{ text?: string }>)[0].text ?? "{}"))).toEqual(expect.objectContaining({
                ok: true,
                method: "broker.appium.session.ensure",
                result: expect.objectContaining({
                    created: true,
                    appium: expect.objectContaining({
                        sessionId: "MCP-BROKER-SESSION-1",
                        sessionCapabilities: expect.objectContaining({
                            platformName: "iOS",
                            "appium:automationName": "XCUITest",
                            "appium:udid": "REAL-UDID-1",
                            "appium:realDevice": true,
                        }),
                    }),
                }),
            }));

            const request = await client.callTool({
                name: "device_broker_appium",
                arguments: {
                    action: "request",
                    backend: "ios-device",
                    deviceId: "iphone-owned",
                    method: "POST",
                    path: "/actions",
                    body: { actions: [] },
                    hostCandidates: ["127.0.0.1"],
                    port: address.port,
                    timeoutMs: 500,
                },
            });
            expect(JSON.parse(((request.content as Array<{ text?: string }>)[0].text ?? "{}"))).toEqual(expect.objectContaining({
                ok: true,
                method: "broker.appium.request",
                result: expect.objectContaining({
                    path: "/actions",
                    response: expect.objectContaining({ ok: true }),
                }),
            }));

            const deleteSession = await client.callTool({
                name: "device_broker_appium",
                arguments: {
                    action: "delete-session",
                    backend: "ios-device",
                    deviceId: "iphone-owned",
                    hostCandidates: ["127.0.0.1"],
                    port: address.port,
                    timeoutMs: 500,
                },
            });
            expect(JSON.parse(((deleteSession.content as Array<{ text?: string }>)[0].text ?? "{}"))).toEqual(expect.objectContaining({
                ok: true,
                method: "broker.appium.session.delete",
                result: expect.objectContaining({ deleted: true }),
            }));
            expect(fakeAppium.requests.map((entry) => `${entry.method} ${entry.url}`)).toEqual(expect.arrayContaining([
                "POST /session",
                "POST /session/MCP-BROKER-SESSION-1/actions",
                "DELETE /session/MCP-BROKER-SESSION-1",
            ]));

            const stop = await client.callTool({
                name: "device_broker_appium",
                arguments: {
                    action: "stop",
                    backend: "ios-device",
                    deviceId: "iphone-owned",
                    hostCandidates: ["127.0.0.1"],
                    port: address.port,
                    timeoutMs: 500,
                },
            });
            expect(JSON.parse(((stop.content as Array<{ text?: string }>)[0].text ?? "{}"))).toEqual(expect.objectContaining({
                ok: true,
                method: "broker.appium.stop",
                result: expect.objectContaining({
                    stopped: true,
                    stalePid: false,
                    signal: { attempted: true, ok: true },
                }),
            }));
            expect(killSpy).toHaveBeenCalledWith(45678, "SIGTERM");
        } finally {
            killSpy.mockRestore();
            await fakeAppium.close();
            await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
        }
    });

    it("reports invalid Appium tool actions before contacting the broker", { timeout: TIMEOUT }, async () => {
        const result = await client.callTool({
            name: "device_broker_appium",
            arguments: {
                action: "replace",
                backend: "android-emulator",
                deviceId: "pixel-owned",
                hostCandidates: ["127.0.0.1"],
                port: 9,
                timeoutMs: 50,
            },
        });
        expect(result.isError).not.toBe(true);
        expect(JSON.parse(((result.content as Array<{ text?: string }>)[0].text ?? "{}"))).toEqual(expect.objectContaining({
            ok: false,
            error: "invalid-appium-action",
            allowed: ["status", "list", "record", "clear", "start", "stop", "ensure-session", "delete-session", "request"],
            attempts: [],
        }));
    });

    it("routes high-level mobile actions through broker-owned Appium WebDriver sessions", { timeout: TIMEOUT }, async () => {
        const server = createDeviceBrokerServer({
            cwd: repoRoot,
            host: "127.0.0.1",
            port: 0,
            startedAt: "2026-01-01T00:00:00.000Z",
            providerPaths: { appium: "/fake/appium" },
            commandRunner: vi.fn((command) => ({
                mode: command.mode,
                provider: command.provider,
                executable: command.executable,
                args: command.args,
                status: 0,
                pid: 56789,
                stdout: "",
                stderr: "",
            })),
        });
        await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
        const address = server.address() as AddressInfo;
        const fakeAppium = await createFakeAppiumServer("MCP-HIGH-LEVEL-SESSION-1");
        try {
            const echo = await client.callTool({
                name: "device_broker_rpc",
                arguments: {
                    method: "broker.echo",
                    params: { ownerProbe: true },
                    hostCandidates: ["127.0.0.1"],
                    port: address.port,
                    timeoutMs: 500,
                },
            });
            const echoPayload = JSON.parse(((echo.content as Array<{ text?: string }>)[0].text ?? "{}")) as {
                ok: boolean;
                ownerId: string;
            };
            expect(echoPayload.ok).toBe(true);
            writeBrokerDevices(echoPayload.ownerId, "ios-device", [
                { id: "iphone-broker-mobile", status: "attached", backend: "ios-device", udid: "REAL-UDID-2", appium: null },
            ]);

            const baseArgs = {
                deviceId: "iphone-broker-mobile",
                viaBroker: true,
                backend: "ios-device",
                appiumPort: fakeAppium.port,
                hostCandidates: ["127.0.0.1"],
                port: address.port,
                timeoutMs: 500,
            };
            const dump = await client.callTool({
                name: "mobile_dump_ui",
                arguments: baseArgs,
            });
            expect(dump.isError).not.toBe(true);
            expect(JSON.parse(((dump.content as Array<{ text?: string }>)[0].text ?? "{}"))).toEqual(expect.objectContaining({
                provider: "broker-appium",
                backend: "ios-device",
                source: "<App><Text>Welcome</Text></App>",
                broker: expect.objectContaining({
                    ok: true,
                    method: "broker.appium.request",
                }),
            }));

            const tap = await client.callTool({
                name: "mobile_tap",
                arguments: { ...baseArgs, x: 40, y: 50 },
            });
            expect(JSON.parse(((tap.content as Array<{ text?: string }>)[0].text ?? "{}"))).toEqual(expect.objectContaining({
                provider: "broker-appium",
                backend: "ios-device",
                requests: 1,
            }));
            const typed = await client.callTool({
                name: "mobile_type_text",
                arguments: { ...baseArgs, text: "hello" },
            });
            expect(JSON.parse(((typed.content as Array<{ text?: string }>)[0].text ?? "{}"))).toEqual(expect.objectContaining({
                provider: "broker-appium",
                backend: "ios-device",
                requests: 1,
            }));
            const back = await client.callTool({
                name: "mobile_back",
                arguments: baseArgs,
            });
            expect(JSON.parse(((back.content as Array<{ text?: string }>)[0].text ?? "{}"))).toEqual(expect.objectContaining({
                provider: "broker-appium",
                backend: "ios-device",
                requests: 1,
            }));
            const wait = await client.callTool({
                name: "mobile_wait_for_text",
                arguments: { ...baseArgs, text: "Welcome", intervalMs: 50 },
            });
            expect(JSON.parse(((wait.content as Array<{ text?: string }>)[0].text ?? "{}"))).toEqual(expect.objectContaining({
                found: true,
                provider: "broker-appium",
                backend: "ios-device",
                source: "<App><Text>Welcome</Text></App>",
            }));

            expect(fakeAppium.requests.map((entry) => `${entry.method} ${entry.url}`)).toEqual(expect.arrayContaining([
                "POST /session",
                "GET /session/MCP-HIGH-LEVEL-SESSION-1/source",
                "POST /session/MCP-HIGH-LEVEL-SESSION-1/actions",
                "POST /session/MCP-HIGH-LEVEL-SESSION-1/keys",
                "POST /session/MCP-HIGH-LEVEL-SESSION-1/back",
            ]));
            expect(fakeAppium.requests.find((entry) => entry.url === "/session/MCP-HIGH-LEVEL-SESSION-1/actions")?.body).toEqual(expect.objectContaining({
                actions: [expect.objectContaining({
                    type: "pointer",
                    parameters: { pointerType: "touch" },
                })],
            }));
            expect(fakeAppium.requests.find((entry) => entry.url === "/session/MCP-HIGH-LEVEL-SESSION-1/keys")?.body).toEqual({
                text: "hello",
                value: ["h", "e", "l", "l", "o"],
            });
        } finally {
            await fakeAppium.close();
            await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
        }
    });

    it("routes Android broker mobile key and device controls through Appium keycode and shell requests", { timeout: TIMEOUT }, async () => {
        const server = createDeviceBrokerServer({
            cwd: repoRoot,
            host: "127.0.0.1",
            port: 0,
            startedAt: "2026-01-01T00:00:00.000Z",
            providerPaths: { appium: "/fake/appium" },
            commandRunner: vi.fn((command) => ({
                mode: command.mode,
                provider: command.provider,
                executable: command.executable,
                args: command.args,
                status: 0,
                pid: 67890,
                stdout: "",
                stderr: "",
            })),
        });
        await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
        const address = server.address() as AddressInfo;
        const fakeAppium = await createFakeAppiumServer("MCP-ANDROID-HIGH-LEVEL-SESSION-1");
        try {
            const echo = await client.callTool({
                name: "device_broker_rpc",
                arguments: {
                    method: "broker.echo",
                    params: { ownerProbe: true },
                    hostCandidates: ["127.0.0.1"],
                    port: address.port,
                    timeoutMs: 500,
                },
            });
            const echoPayload = JSON.parse(((echo.content as Array<{ text?: string }>)[0].text ?? "{}")) as {
                ok: boolean;
                ownerId: string;
            };
            expect(echoPayload.ok).toBe(true);
            writeBrokerDevices(echoPayload.ownerId, "android", [
                { id: "android-broker-mobile", name: "Broker Pixel", status: "running", backend: "android-emulator", serial: "emulator-5554", appium: null },
            ]);

            const baseArgs = {
                deviceId: "android-broker-mobile",
                broker: true,
                backend: "android-emulator",
                appiumPort: fakeAppium.port,
                hostCandidates: ["127.0.0.1"],
                port: address.port,
                timeoutMs: 500,
            };
            for (const [name, args] of [
                ["mobile_key", { keyCode: 82 }],
                ["mobile_forward", {}],
                ["mobile_recents", {}],
                ["mobile_power", {}],
                ["mobile_lock", {}],
                ["mobile_unlock", {}],
            ] as const) {
                const result = await client.callTool({ name, arguments: { ...baseArgs, ...args } });
                expect(result.isError).not.toBe(true);
                expect(JSON.parse(((result.content as Array<{ text?: string }>)[0].text ?? "{}"))).toEqual(expect.objectContaining({
                    provider: "broker-appium",
                    backend: "android-emulator",
                    requests: 1,
                }));
            }

            const reverse = await client.callTool({
                name: "mobile_set_orientation",
                arguments: { ...baseArgs, orientation: "reverse-landscape" },
            });
            expect(reverse.isError).not.toBe(true);
            expect(JSON.parse(((reverse.content as Array<{ text?: string }>)[0].text ?? "{}"))).toEqual(expect.objectContaining({
                provider: "broker-appium",
                backend: "android-emulator",
                requests: 2,
            }));
            const rotate = await client.callTool({
                name: "mobile_rotate_right",
                arguments: baseArgs,
            });
            expect(rotate.isError).not.toBe(true);
            expect(JSON.parse(((rotate.content as Array<{ text?: string }>)[0].text ?? "{}"))).toEqual(expect.objectContaining({
                provider: "broker-appium",
                backend: "android-emulator",
                requests: 2,
            }));

            const pressKeycodes = fakeAppium.requests
                .filter((entry) => entry.url === "/session/MCP-ANDROID-HIGH-LEVEL-SESSION-1/appium/device/press_keycode")
                .map((entry) => (entry.body as { keycode?: number }).keycode);
            expect(pressKeycodes).toEqual(expect.arrayContaining([82, 125, 187, 26, 223, 224]));
            const shellRequests = fakeAppium.requests.filter((entry) => entry.url === "/session/MCP-ANDROID-HIGH-LEVEL-SESSION-1/execute/sync");
            expect(shellRequests).toEqual(expect.arrayContaining([
                expect.objectContaining({
                    body: { script: "mobile: shell", args: [{ command: "settings", args: ["put", "system", "accelerometer_rotation", "0"] }] },
                }),
                expect.objectContaining({
                    body: { script: "mobile: shell", args: [{ command: "settings", args: ["put", "system", "user_rotation", "3"] }] },
                }),
            ]));
        } finally {
            await fakeAppium.close();
            await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
        }
    });

    it("rejects unsupported broker mobile controls before starting a broker Appium session", { timeout: TIMEOUT }, async () => {
        const result = await client.callTool({
            name: "mobile_power",
            arguments: {
                deviceId: "iphone-broker-mobile",
                viaBroker: true,
                backend: "ios-device",
                hostCandidates: ["127.0.0.1"],
                port: 9,
                timeoutMs: 50,
            },
        });
        expect(result.isError).toBe(true);
        expect((result.content as Array<{ text?: string }>)[0].text).toContain("mobile_power is only supported by Android broker routing");
    });

    it("fails high-level broker mobile actions before contacting the broker when the owner device is unknown", { timeout: TIMEOUT }, async () => {
        const result = await client.callTool({
            name: "mobile_dump_ui",
            arguments: {
                deviceId: "not-owned-by-this-container",
                viaBroker: true,
                hostCandidates: ["127.0.0.1"],
                port: 9,
                timeoutMs: 50,
            },
        });
        expect(result.isError).not.toBe(true);
        expect(JSON.parse(((result.content as Array<{ text?: string }>)[0].text ?? "{}"))).toEqual(expect.objectContaining({
            ok: false,
            error: "device-backend-not-found",
            routedBy: "mobile-broker-appium",
            deviceId: "not-owned-by-this-container",
            matches: [],
        }));
    });
});
