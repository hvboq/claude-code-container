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
                    appiumPort: 8101,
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
                        serverUrl: "http://127.0.0.1:8101",
                        serverPid: 45678,
                        port: 8101,
                    }),
                }),
            }));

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
            allowed: ["status", "list", "record", "clear", "start", "stop"],
            attempts: [],
        }));
    });
});
