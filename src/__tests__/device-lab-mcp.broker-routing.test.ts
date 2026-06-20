import { createHash } from "crypto";
import { chmodSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "fs";
import { createServer } from "http";
import { AddressInfo } from "net";
import { homedir, hostname } from "os";
import { join } from "path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { createDeviceBrokerServer } from "../device-lab-broker.js";
import {
    cleanupDeviceLabMcpTestContext,
    createDeviceLabMcpTestContext,
    repoRoot,
    TIMEOUT,
    type DeviceLabMcpTestContext,
} from "./helpers/device-lab-mcp-fixture.js";

describe("device-lab MCP broker routing", () => {
    let context: DeviceLabMcpTestContext;
    let client: DeviceLabMcpTestContext["client"];
    let homeDir: string;

    beforeAll(async () => {
        context = await createDeviceLabMcpTestContext();
        client = context.client;
        homeDir = context.homeDir;
    }, TIMEOUT);

    afterAll(async () => {
        await cleanupDeviceLabMcpTestContext(context);
    }, TIMEOUT);

    function mcpOwnerId() {
        return createHash("sha256").update(`${hostname()}:${repoRoot}`).digest("hex").slice(0, 16);
    }

    function writeOwnerDevices(owner: string, stateKey: string, devices: unknown[]) {
        const root = join(homeDir, ".ccc/devices/owners", owner, stateKey);
        mkdirSync(root, { recursive: true });
        writeFileSync(join(root, "devices.json"), JSON.stringify({ devices }));
    }

    it("calls an explicitly supplied host broker RPC endpoint with owner token guard", { timeout: TIMEOUT }, async () => {
        const server = createDeviceBrokerServer({
            cwd: repoRoot,
            host: "127.0.0.1",
            port: 0,
            startedAt: "2026-01-01T00:00:00.000Z",
        });
        await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
        const address = server.address() as AddressInfo;
        try {
            const result = await client.callTool({
                name: "device_broker_rpc",
                arguments: {
                    method: "broker.echo",
                    params: { wifiRealDevice: true },
                    hostCandidates: ["127.0.0.1"],
                    port: address.port,
                    timeoutMs: 500,
                },
            });
            expect(result.isError).not.toBe(true);
            const payload = JSON.parse(((result.content as Array<{ text?: string }>)[0].text ?? "{}")) as {
                ok: boolean;
                ownerId: string;
                method: string;
                selected: { endpoint: string; status: number; body: { ok: boolean } };
                result: { ownerId: string; params: { wifiRealDevice: boolean } };
                attempts: Array<{ ok: boolean; status: number }>;
            };
            expect(payload.ok).toBe(true);
            expect(payload.ownerId).toMatch(/^[a-f0-9]{16}$/);
            expect(payload.method).toBe("broker.echo");
            expect(payload.selected).toEqual(expect.objectContaining({
                endpoint: `http://127.0.0.1:${address.port}/v1/owners/${payload.ownerId}/rpc`,
                status: 200,
                body: expect.objectContaining({ ok: true }),
            }));
            expect(payload.result).toEqual({
                ownerId: payload.ownerId,
                params: { wifiRealDevice: true },
            });
            expect(payload.attempts).toEqual([expect.objectContaining({ ok: true, status: 200 })]);
        } finally {
            await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
        }
    });

    it("routes explicit recording start and stop through the owner-scoped broker", { timeout: TIMEOUT }, async () => {
        const owner = mcpOwnerId();
        writeOwnerDevices(owner, "android", [{
            id: "pixel-mcp-record",
            status: "running",
            backend: "android-emulator",
            port: 5572,
        }]);
        const commandRunner = vi.fn((command) => ({
            mode: command.mode,
            provider: command.provider,
            executable: command.executable,
            args: command.args,
            status: 0,
            pid: command.mode === "detached" ? 13579 : undefined,
            stdout: "ok",
            stderr: "",
        }));
        const killSpy = vi.spyOn(process, "kill").mockImplementation(() => true);
        const server = createDeviceBrokerServer({
            cwd: repoRoot,
            host: "127.0.0.1",
            port: 0,
            providerPaths: { adb: "/fake/adb" },
            commandRunner,
        });
        await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
        const address = server.address() as AddressInfo;
        try {
            const start = await client.callTool({
                name: "device_record_video_start",
                arguments: {
                    broker: true,
                    backend: "android-emulator",
                    deviceId: "pixel-mcp-record",
                    remotePath: "/sdcard/mcp.mp4",
                    localPath: "/tmp/mcp.mp4",
                    timeLimitSec: 9,
                    hostCandidates: ["127.0.0.1"],
                    port: address.port,
                    timeoutMs: 500,
                },
            });
            expect(start.isError).not.toBe(true);
            expect(JSON.parse(((start.content as Array<{ text?: string }>)[0].text ?? "{}"))).toEqual(expect.objectContaining({
                ok: true,
                method: "broker.device.tool.invoke",
                routedBy: "device-mutating-broker",
                result: expect.objectContaining({
                    tool: "device_record_video_start",
                    backend: "android-emulator",
                    deviceId: "pixel-mcp-record",
                    startsDevices: false,
                    recording: expect.objectContaining({
                        active: true,
                        remotePath: "/sdcard/mcp.mp4",
                        localPath: "/tmp/mcp.mp4",
                        timeLimitSec: 9,
                    }),
                }),
            }));

            const stop = await client.callTool({
                name: "device_record_video_stop",
                arguments: {
                    broker: true,
                    backend: "android-emulator",
                    deviceId: "pixel-mcp-record",
                    hostCandidates: ["127.0.0.1"],
                    port: address.port,
                    timeoutMs: 500,
                },
            });
            expect(stop.isError).not.toBe(true);
            expect(JSON.parse(((stop.content as Array<{ text?: string }>)[0].text ?? "{}"))).toEqual(expect.objectContaining({
                ok: true,
                method: "broker.device.tool.invoke",
                routedBy: "device-mutating-broker",
                result: expect.objectContaining({
                    tool: "device_record_video_stop",
                    stopped: true,
                    recording: expect.objectContaining({ active: false, localPath: "/tmp/mcp.mp4" }),
                }),
            }));
            expect(killSpy).toHaveBeenCalledWith(13579, "SIGINT");
            expect(commandRunner).toHaveBeenCalledWith(expect.objectContaining({
                mode: "detached",
                provider: "adb",
                args: ["-s", "emulator-5572", "shell", "screenrecord", "--time-limit", "9", "/sdcard/mcp.mp4"],
            }), expect.any(Object));
            expect(commandRunner).toHaveBeenCalledWith(expect.objectContaining({
                mode: "exec",
                provider: "adb",
                args: ["-s", "emulator-5572", "pull", "/sdcard/mcp.mp4", "/tmp/mcp.mp4"],
            }), expect.any(Object));
            const persisted = JSON.parse(readFileSync(join(homeDir, ".ccc/devices/owners", owner, "android", "devices.json"), "utf8"));
            expect(persisted.devices[0].recording).toBeNull();
        } finally {
            await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
        }
    });

    it("routes broker service-manager actions through the dedicated MCP tool", { timeout: TIMEOUT }, async () => {
        const commandRunner = vi.fn(() => ({ mode: "exec", provider: "systemctl", executable: "/usr/bin/systemctl", args: [], status: 0, stdout: "ok\n", stderr: "" }));
        const server = createDeviceBrokerServer({
            cwd: repoRoot,
            host: "127.0.0.1",
            port: 0,
            platform: "linux",
            providerPaths: { systemctl: "/usr/bin/systemctl" },
            commandRunner,
        });
        await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
        const address = server.address() as AddressInfo;
        try {
            const install = await client.callTool({
                name: "device_broker_service",
                arguments: {
                    action: "install",
                    hostCandidates: ["127.0.0.1"],
                    port: address.port,
                    timeoutMs: 500,
                },
            });
            expect(install.isError).not.toBe(true);
            expect(JSON.parse(((install.content as Array<{ text?: string }>)[0].text ?? "{}"))).toEqual(expect.objectContaining({
                ok: true,
                method: "broker.service.manager",
                result: expect.objectContaining({ ok: true, action: "install" }),
            }));

            const result = await client.callTool({
                name: "device_broker_service",
                arguments: {
                    action: "start",
                    hostCandidates: ["127.0.0.1"],
                    port: address.port,
                    timeoutMs: 500,
                },
            });
            expect(result.isError).not.toBe(true);
            const payload = JSON.parse(((result.content as Array<{ text?: string }>)[0].text ?? "{}")) as {
                ok: boolean;
                method: string;
                result: { ok: boolean; action: string; service: { manager: string; serviceName: string } };
            };
            expect(payload.ok).toBe(true);
            expect(payload.method).toBe("broker.service.manager");
            expect(payload.result).toEqual(expect.objectContaining({
                ok: true,
                action: "start",
                service: expect.objectContaining({
                    manager: "systemd-user",
                    serviceName: "ccc-device-broker.service",
                }),
            }));
            expect(commandRunner).toHaveBeenCalledTimes(3);
        } finally {
            await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
        }
    });

    it("routes Apple trust diagnostics through the dedicated MCP broker tool", { timeout: TIMEOUT }, async () => {
        const commandRunner = vi.fn((command) => {
            if (command.provider === "xcrun" && command.args?.join(" ") === "xctrace list devices") {
                return { mode: "exec", provider: "xcrun", executable: command.executable, args: command.args, status: 0, stdout: "== Devices ==\nNetwork iPhone (17.5) (00008120-00AA00BB00CC00DD) (Network)\n", stderr: "" };
            }
            return { mode: "exec", provider: command.provider, executable: command.executable, args: command.args, status: 1, stdout: "", stderr: "unexpected command" };
        });
        const server = createDeviceBrokerServer({
            cwd: repoRoot,
            host: "127.0.0.1",
            port: 0,
            providerPaths: { xcrun: "/fake/xcrun" },
            commandRunner,
        });
        await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
        const address = server.address() as AddressInfo;
        try {
            const result = await client.callTool({
                name: "device_broker_apple",
                arguments: {
                    action: "status",
                    backend: "ios-device",
                    udid: "00008120-00AA00BB00CC00DD",
                    hostCandidates: ["127.0.0.1"],
                    port: address.port,
                    timeoutMs: 500,
                },
            });
            expect(result.isError).not.toBe(true);
            const payload = JSON.parse(((result.content as Array<{ text?: string }>)[0].text ?? "{}")) as {
                ok: boolean;
                method: string;
                result: { readyToAttach: boolean; networkVisible: boolean; safety: { bypassesTrustPrompt: boolean } };
            };
            expect(payload.ok).toBe(true);
            expect(payload.method).toBe("broker.apple.trust");
            expect(payload.result).toEqual(expect.objectContaining({
                readyToAttach: true,
                networkVisible: true,
                safety: expect.objectContaining({ bypassesTrustPrompt: false }),
            }));

            const connect = await client.callTool({
                name: "device_broker_apple",
                arguments: {
                    action: "connect",
                    backend: "ios-device",
                    udid: "00008120-00AA00BB00CC00DD",
                    hostCandidates: ["127.0.0.1"],
                    port: address.port,
                    timeoutMs: 500,
                },
            });
            expect(connect.isError).not.toBe(true);
            expect(JSON.parse(((connect.content as Array<{ text?: string }>)[0].text ?? "{}"))).toEqual(expect.objectContaining({
                ok: true,
                result: expect.objectContaining({ alreadyNetworkVisible: true, manualRequired: false }),
            }));
        } finally {
            await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
        }
    });

    it("reports broker RPC failures as structured diagnostics without starting a broker", { timeout: TIMEOUT }, async () => {
        const unavailable = await client.callTool({
            name: "device_broker_rpc",
            arguments: {
                method: "broker.echo",
                hostCandidates: ["127.0.0.1"],
                port: 9,
                timeoutMs: 50,
            },
        });
        expect(unavailable.isError).not.toBe(true);
        const unavailablePayload = JSON.parse(((unavailable.content as Array<{ text?: string }>)[0].text ?? "{}")) as {
            ok: boolean;
            error: string;
            attempts: Array<{ ok: boolean; status: null; error: string }>;
        };
        expect(unavailablePayload.ok).toBe(false);
        expect(unavailablePayload.error).toBe("broker-rpc-unavailable");
        expect(unavailablePayload.attempts).toEqual([expect.objectContaining({ ok: false, status: null })]);

        const tooLarge = await client.callTool({
            name: "device_broker_rpc",
            arguments: {
                method: "broker.echo",
                params: { payload: "x".repeat(70 * 1024) },
                hostCandidates: ["127.0.0.1"],
                port: 9,
                timeoutMs: 50,
            },
        });
        expect(tooLarge.isError).not.toBe(true);
        expect(JSON.parse(((tooLarge.content as Array<{ text?: string }>)[0].text ?? "{}"))).toEqual(expect.objectContaining({
            ok: false,
            error: "request-too-large",
            attempts: [],
        }));

        const unsupportedLeaseRpc = await client.callTool({
            name: "device_broker_rpc",
            arguments: {
                method: "broker.lease.claim",
                params: { backend: "android-device", hardwareId: "x" },
                hostCandidates: ["127.0.0.1"],
                port: 9,
                timeoutMs: 50,
            },
        });
        expect(unsupportedLeaseRpc.isError).not.toBe(true);
        expect(JSON.parse(((unsupportedLeaseRpc.content as Array<{ text?: string }>)[0].text ?? "{}"))).toEqual(expect.objectContaining({
            ok: false,
            error: "unsupported-public-broker-rpc-method",
            attempts: [],
        }));
    });

    it("claims, lists, and releases a physical lease through an explicitly supplied host broker", { timeout: TIMEOUT }, async () => {
        const server = createDeviceBrokerServer({
            cwd: repoRoot,
            host: "127.0.0.1",
            port: 0,
            startedAt: "2026-01-01T00:00:00.000Z",
        });
        await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
        const address = server.address() as AddressInfo;
        try {
            const claim = await client.callTool({
                name: "device_broker_lease",
                arguments: {
                    action: "claim",
                    backend: "android-device",
                    hardwareId: "10.0.0.8:5555",
                    deviceId: "android-wifi-phone",
                    connection: "wifi",
                    transport: { host: "10.0.0.8", port: 5555 },
                    hostCandidates: ["127.0.0.1"],
                    port: address.port,
                    timeoutMs: 500,
                },
            });
            expect(claim.isError).not.toBe(true);
            const claimPayload = JSON.parse(((claim.content as Array<{ text?: string }>)[0].text ?? "{}")) as {
                ok: boolean;
                result: { lease: { ownerId: string; backend: string; hardwareId: string; connection: string; transport: { host: string; port: number } }; created: boolean };
            };
            expect(claimPayload.ok).toBe(true);
            expect(claimPayload.result).toEqual(expect.objectContaining({
                created: true,
                lease: expect.objectContaining({
                    backend: "android-device",
                    hardwareId: "10.0.0.8:5555",
                    connection: "wifi",
                    transport: { host: "10.0.0.8", port: 5555 },
                    expiresAt: expect.any(String),
                }),
            }));

            const heartbeat = await client.callTool({
                name: "device_broker_lease",
                arguments: {
                    action: "heartbeat",
                    backend: "android-device",
                    hardwareId: "10.0.0.8:5555",
                    deviceId: "android-wifi-phone",
                    ttlMs: 120000,
                    hostCandidates: ["127.0.0.1"],
                    port: address.port,
                    timeoutMs: 500,
                },
            });
            expect(heartbeat.isError).not.toBe(true);
            expect(JSON.parse(((heartbeat.content as Array<{ text?: string }>)[0].text ?? "{}"))).toEqual(expect.objectContaining({
                ok: true,
                result: expect.objectContaining({
                    heartbeat: true,
                    lease: expect.objectContaining({ ttlMs: 120000, expiresAt: expect.any(String) }),
                }),
            }));

            const list = await client.callTool({
                name: "device_broker_lease",
                arguments: {
                    action: "list",
                    backend: "android-device",
                    hostCandidates: ["127.0.0.1"],
                    port: address.port,
                    timeoutMs: 500,
                },
            });
            expect(list.isError).not.toBe(true);
            const listPayload = JSON.parse(((list.content as Array<{ text?: string }>)[0].text ?? "{}")) as {
                ok: boolean;
                result: { leases: Array<{ hardwareId: string }> };
            };
            expect(listPayload.ok).toBe(true);
            expect(listPayload.result.leases).toEqual([expect.objectContaining({ hardwareId: "10.0.0.8:5555" })]);

            const prune = await client.callTool({
                name: "device_broker_lease",
                arguments: {
                    action: "prune",
                    backend: "android-device",
                    hostCandidates: ["127.0.0.1"],
                    port: address.port,
                    timeoutMs: 500,
                },
            });
            expect(prune.isError).not.toBe(true);
            expect(JSON.parse(((prune.content as Array<{ text?: string }>)[0].text ?? "{}"))).toEqual(expect.objectContaining({
                ok: true,
                result: expect.objectContaining({ pruned: [] }),
            }));

            const release = await client.callTool({
                name: "device_broker_lease",
                arguments: {
                    action: "release",
                    backend: "android-device",
                    hardwareId: "10.0.0.8:5555",
                    hostCandidates: ["127.0.0.1"],
                    port: address.port,
                    timeoutMs: 500,
                },
            });
            expect(release.isError).not.toBe(true);
            expect(JSON.parse(((release.content as Array<{ text?: string }>)[0].text ?? "{}"))).toEqual(expect.objectContaining({
                ok: true,
                result: expect.objectContaining({ released: true }),
            }));
        } finally {
            await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
            rmSync(join(homedir(), ".ccc/devices/physical-leases/android-device/locks", `${encodeURIComponent("10.0.0.8:5555")}.json`), { force: true });
        }
    });

    it("attaches and detaches physical devices through an explicitly supplied host broker", { timeout: TIMEOUT }, async () => {
        const commandRunner = vi.fn((command) => {
            if (command.provider === "adb" && command.args?.[0] === "connect") {
                return { mode: "exec", provider: "adb", executable: command.executable, args: command.args, status: 0, stdout: `connected to ${command.args[1]}`, stderr: "" };
            }
            if (command.provider === "adb" && command.args?.join(" ") === "devices -l") {
                return { mode: "exec", provider: "adb", executable: command.executable, args: command.args, status: 0, stdout: "List of devices attached\n10.0.0.10:5555 device product:pixel model:Pixel_Real\n", stderr: "" };
            }
            if (command.provider === "xcrun") {
                return { mode: "exec", provider: "xcrun", executable: command.executable, args: command.args, status: 0, stdout: "== Devices ==\nBroker Network iPhone (17.5) (00008130-00AA00BB00CC00EE) (Network)\n", stderr: "" };
            }
            return { mode: "exec", provider: command.provider, executable: command.executable, args: command.args, status: 1, stdout: "", stderr: "unexpected" };
        });
        const server = createDeviceBrokerServer({
            cwd: repoRoot,
            host: "127.0.0.1",
            port: 0,
            startedAt: "2026-01-01T00:00:00.000Z",
            providerPaths: { adb: "/fake/adb", xcrun: "/fake/xcrun" },
            commandRunner,
        });
        await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
        const address = server.address() as AddressInfo;
        try {
            const androidAttach = await client.callTool({
                name: "device_broker_attach",
                arguments: {
                    action: "attach",
                    backend: "android-device",
                    deviceId: "android-broker-wifi",
                    name: "Broker WiFi Pixel",
                    connection: "wifi",
                    host: "10.0.0.10",
                    devicePort: 5555,
                    hostCandidates: ["127.0.0.1"],
                    port: address.port,
                    timeoutMs: 500,
                },
            });
            expect(androidAttach.isError).not.toBe(true);
            expect(JSON.parse(((androidAttach.content as Array<{ text?: string }>)[0].text ?? "{}"))).toEqual(expect.objectContaining({
                ok: true,
                result: expect.objectContaining({
                    device: expect.objectContaining({
                        id: "android-broker-wifi",
                        serial: "10.0.0.10:5555",
                        connection: "wifi",
                    }),
                }),
            }));

            const iosAttach = await client.callTool({
                name: "device_broker_attach",
                arguments: {
                    action: "attach",
                    backend: "ios-device",
                    deviceId: "ios-broker-wifi",
                    connection: "wifi",
                    udid: "00008130-00AA00BB00CC00EE",
                    host: "network-iphone.local",
                    hostCandidates: ["127.0.0.1"],
                    port: address.port,
                    timeoutMs: 500,
                },
            });
            expect(JSON.parse(((iosAttach.content as Array<{ text?: string }>)[0].text ?? "{}"))).toEqual(expect.objectContaining({
                ok: true,
                result: expect.objectContaining({
                    device: expect.objectContaining({
                        id: "ios-broker-wifi",
                        udid: "00008130-00AA00BB00CC00EE",
                        connection: "wifi",
                    }),
                }),
            }));

            const list = await client.callTool({
                name: "device_broker_attach",
                arguments: { action: "list", backend: "android-device", hostCandidates: ["127.0.0.1"], port: address.port, timeoutMs: 500 },
            });
            expect(JSON.parse(((list.content as Array<{ text?: string }>)[0].text ?? "{}"))).toEqual(expect.objectContaining({
                ok: true,
                result: expect.objectContaining({ devices: [expect.objectContaining({ id: "android-broker-wifi" })] }),
            }));

            const detach = await client.callTool({
                name: "device_broker_attach",
                arguments: { action: "detach", backend: "android-device", deviceId: "android-broker-wifi", hostCandidates: ["127.0.0.1"], port: address.port, timeoutMs: 500 },
            });
            expect(JSON.parse(((detach.content as Array<{ text?: string }>)[0].text ?? "{}"))).toEqual(expect.objectContaining({
                ok: true,
                result: expect.objectContaining({ detached: "android-broker-wifi", physicalDevicePoweredOff: false }),
            }));
        } finally {
            await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
            rmSync(join(homedir(), ".ccc/devices/physical-leases/android-device/locks", `${encodeURIComponent("10.0.0.10:5555")}.json`), { force: true });
            rmSync(join(homedir(), ".ccc/devices/physical-leases/ios-device/locks", `${encodeURIComponent("00008130-00AA00BB00CC00EE")}.json`), { force: true });
        }
    });

    it("reports broker lease validation and unavailable broker failures without autolaunch", { timeout: TIMEOUT }, async () => {
        const invalidAction = await client.callTool({
            name: "device_broker_lease",
            arguments: { action: "steal", backend: "android-device" },
        });
        expect(invalidAction.isError).not.toBe(true);
        expect(JSON.parse(((invalidAction.content as Array<{ text?: string }>)[0].text ?? "{}"))).toEqual(expect.objectContaining({
            ok: false,
            error: "invalid-lease-action",
            attempts: [],
        }));

        const unavailable = await client.callTool({
            name: "device_broker_lease",
            arguments: {
                action: "list",
                backend: "ios-device",
                hostCandidates: ["127.0.0.1"],
                port: 9,
                timeoutMs: 50,
            },
        });
        expect(unavailable.isError).not.toBe(true);
        expect(JSON.parse(((unavailable.content as Array<{ text?: string }>)[0].text ?? "{}"))).toEqual(expect.objectContaining({
            ok: false,
            error: "broker-rpc-unavailable",
            attempts: [expect.objectContaining({ ok: false, status: null })],
        }));
    });

    it("preserves live broker lease errors at the top level", { timeout: TIMEOUT }, async () => {
        const server = createDeviceBrokerServer({
            cwd: repoRoot,
            host: "127.0.0.1",
            port: 0,
            startedAt: "2026-01-01T00:00:00.000Z",
        });
        await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
        const address = server.address() as AddressInfo;
        const serial = "10.0.0.9:5555";
        try {
            const claim = await client.callTool({
                name: "device_broker_lease",
                arguments: {
                    action: "claim",
                    backend: "android-device",
                    hardwareId: serial,
                    deviceId: "owner-device",
                    hostCandidates: ["127.0.0.1"],
                    port: address.port,
                    timeoutMs: 500,
                },
            });
            expect(claim.isError).not.toBe(true);
            expect(JSON.parse(((claim.content as Array<{ text?: string }>)[0].text ?? "{}"))).toEqual(expect.objectContaining({ ok: true }));

            const duplicate = await client.callTool({
                name: "device_broker_lease",
                arguments: {
                    action: "release",
                    backend: "android-device",
                    hardwareId: serial,
                    deviceId: "different-device",
                    hostCandidates: ["127.0.0.1"],
                    port: address.port,
                    timeoutMs: 500,
                },
            });
            expect(duplicate.isError).not.toBe(true);
            expect(JSON.parse(((duplicate.content as Array<{ text?: string }>)[0].text ?? "{}"))).toEqual(expect.objectContaining({
                ok: false,
                error: "physical-lease-device-mismatch",
                status: 409,
                selected: expect.objectContaining({ status: 409 }),
            }));

            const invalid = await client.callTool({
                name: "device_broker_lease",
                arguments: {
                    action: "claim",
                    backend: "android-device",
                    hardwareId: "",
                    hostCandidates: ["127.0.0.1"],
                    port: address.port,
                    timeoutMs: 500,
                },
            });
            expect(invalid.isError).not.toBe(true);
            expect(JSON.parse(((invalid.content as Array<{ text?: string }>)[0].text ?? "{}"))).toEqual(expect.objectContaining({
                ok: false,
                error: "invalid-hardware-id",
                status: 400,
                selected: expect.objectContaining({ status: 400 }),
            }));
        } finally {
            await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
            rmSync(join(homedir(), ".ccc/devices/physical-leases/android-device/locks", `${encodeURIComponent(serial)}.json`), { force: true });
        }
    });

    it("plans and dry-runs lifecycle commands through an explicitly supplied host broker", { timeout: TIMEOUT }, async () => {
        const status = await client.callTool({ name: "device_broker_status", arguments: {} });
        const owner = JSON.parse(((status.content as Array<{ text?: string }>)[0].text ?? "{}")) as { ownerId: string };
        const ownerRoot = join(homedir(), ".ccc/devices/owners", owner.ownerId);
        const fakeWsb = join(homeDir, "fake-wsb");
        writeFileSync(fakeWsb, "#!/bin/sh\ncase \"$5\" in\n  *fail*) echo broker failure >&2; exit 7 ;;\n  *) echo wsb \"$@\"; exit 0 ;;\nesac\n");
        chmodSync(fakeWsb, 0o755);
        const windowsRoot = join(ownerRoot, "windows");
        mkdirSync(windowsRoot, { recursive: true });
        const planConfigPath = join(windowsRoot, "win-broker-plan.wsb");
        const failConfigPath = join(windowsRoot, "fail.wsb");
        writeFileSync(planConfigPath, "<Configuration><Networking>Disabled</Networking></Configuration>");
        writeFileSync(failConfigPath, "<Configuration>fail</Configuration>");
        writeFileSync(join(ownerRoot, "windows", "devices.json"), JSON.stringify({
            devices: [
                { id: "win-broker-plan", backend: "windows-sandbox", status: "stopped", configPath: planConfigPath, sandboxId: "12345678-1234-4234-9234-1234567890ab" },
                { id: "win-broker-fail", backend: "windows-sandbox", status: "stopped", configPath: failConfigPath, sandboxId: "12345678-1234-4234-9234-1234567890ac" },
                { id: "win-broker-missing", backend: "windows-sandbox", status: "stopped" },
            ],
        }));
        const server = createDeviceBrokerServer({
            cwd: repoRoot,
            host: "127.0.0.1",
            port: 0,
            startedAt: "2026-01-01T00:00:00.000Z",
            providerPaths: { wsb: fakeWsb },
        });
        await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
        const address = server.address() as AddressInfo;
        try {
            const plan = await client.callTool({
                name: "device_broker_command",
                arguments: {
                    action: "plan",
                    backend: "windows-sandbox",
                    command: "device_start",
                    deviceId: "win-broker-plan",
                    hostCandidates: ["127.0.0.1"],
                    port: address.port,
                    timeoutMs: 500,
                },
            });
            expect(plan.isError).not.toBe(true);
            expect(JSON.parse(((plan.content as Array<{ text?: string }>)[0].text ?? "{}"))).toEqual(expect.objectContaining({
                ok: true,
                result: expect.objectContaining({
                    ownerId: owner.ownerId,
                    backend: "windows-sandbox",
                    command: "device_start",
                    deviceId: "win-broker-plan",
                    execution: expect.objectContaining({ mode: "planned", providerExecution: "available" }),
                }),
            }));

            const dryRun = await client.callTool({
                name: "device_broker_command",
                arguments: {
                    action: "invoke",
                    backend: "windows-sandbox",
                    command: "device_start",
                    deviceId: "win-broker-plan",
                    dryRun: true,
                    hostCandidates: ["127.0.0.1"],
                    port: address.port,
                    timeoutMs: 500,
                },
            });
            expect(dryRun.isError).not.toBe(true);
            expect(JSON.parse(((dryRun.content as Array<{ text?: string }>)[0].text ?? "{}"))).toEqual(expect.objectContaining({
                ok: true,
                result: expect.objectContaining({
                    invoked: false,
                    dryRun: true,
                    execution: expect.objectContaining({ mode: "dry-run", mutatesHost: false }),
                }),
            }));

            const realRun = await client.callTool({
                name: "device_broker_command",
                arguments: {
                    action: "invoke",
                    backend: "windows-sandbox",
                    command: "device_start",
                    deviceId: "win-broker-plan",
                    dryRun: false,
                    hostCandidates: ["127.0.0.1"],
                    port: address.port,
                    timeoutMs: 500,
                },
            });
            expect(realRun.isError).not.toBe(true);
            expect(JSON.parse(((realRun.content as Array<{ text?: string }>)[0].text ?? "{}"))).toEqual(expect.objectContaining({
                ok: true,
                result: expect.objectContaining({
                    invoked: true,
                    dryRun: false,
                    device: expect.objectContaining({ status: "running" }),
                    execution: expect.objectContaining({
                        mode: "exec",
                        providerExecution: "executed",
                        mutatesHost: true,
                        command: expect.objectContaining({
                            provider: "wsb",
                            executable: fakeWsb,
                            args: ["start", "--id", "12345678-1234-4234-9234-1234567890ab", "--config", "<Configuration><Networking>Disabled</Networking></Configuration>"],
                            status: 0,
                            stdout: expect.stringContaining("wsb start --id 12345678-1234-4234-9234-1234567890ab --config <Configuration><Networking>Disabled</Networking></Configuration>"),
                        }),
                    }),
                }),
            }));

            const lifecycleStatus = await client.callTool({
                name: "device_status",
                arguments: {
                    deviceId: "win-broker-plan",
                    backend: "windows-sandbox",
                    broker: true,
                    hostCandidates: ["127.0.0.1"],
                    port: address.port,
                    timeoutMs: 500,
                },
            });
            expect(lifecycleStatus.isError).not.toBe(true);
            expect(JSON.parse(((lifecycleStatus.content as Array<{ text?: string }>)[0].text ?? "{}"))).toEqual(expect.objectContaining({
                ok: true,
                result: expect.objectContaining({
                    backend: "windows-sandbox",
                    command: "device_status",
                    deviceId: "win-broker-plan",
                    invoked: true,
                    execution: expect.objectContaining({
                        mode: "noop",
                        providerExecution: "executed",
                        mutatesHost: false,
                    }),
                }),
            }));

            const implicitLifecycleStatus = await client.callTool({
                name: "device_status",
                arguments: {
                    deviceId: "win-broker-plan",
                    hostCandidates: ["127.0.0.1"],
                    port: address.port,
                    timeoutMs: 500,
                },
            });
            expect(implicitLifecycleStatus.isError).not.toBe(true);
            expect(JSON.parse(((implicitLifecycleStatus.content as Array<{ text?: string }>)[0].text ?? "{}"))).toEqual(expect.objectContaining({
                ok: true,
                routedBy: "device-lifecycle-broker-implicit",
                result: expect.objectContaining({
                    backend: "windows-sandbox",
                    command: "device_status",
                    deviceId: "win-broker-plan",
                    invoked: true,
                }),
            }));

            const lifecycleStop = await client.callTool({
                name: "device_stop",
                arguments: {
                    deviceId: "win-broker-plan",
                    backend: "windows-sandbox",
                    viaBroker: true,
                    dryRun: true,
                    hostCandidates: ["127.0.0.1"],
                    port: address.port,
                    timeoutMs: 500,
                },
            });
            expect(lifecycleStop.isError).not.toBe(true);
            expect(JSON.parse(((lifecycleStop.content as Array<{ text?: string }>)[0].text ?? "{}"))).toEqual(expect.objectContaining({
                ok: true,
                result: expect.objectContaining({
                    backend: "windows-sandbox",
                    command: "device_stop",
                    invoked: false,
                    dryRun: true,
                    execution: expect.objectContaining({ mode: "dry-run", mutatesHost: false }),
                }),
            }));

            const implicitLifecycleStop = await client.callTool({
                name: "device_stop",
                arguments: {
                    deviceId: "win-broker-plan",
                    backend: "windows-sandbox",
                    dryRun: true,
                    hostCandidates: ["127.0.0.1"],
                    port: address.port,
                    timeoutMs: 500,
                },
            });
            expect(implicitLifecycleStop.isError).not.toBe(true);
            expect(JSON.parse(((implicitLifecycleStop.content as Array<{ text?: string }>)[0].text ?? "{}"))).toEqual(expect.objectContaining({
                ok: true,
                routedBy: "device-lifecycle-broker-implicit",
                result: expect.objectContaining({
                    backend: "windows-sandbox",
                    command: "device_stop",
                    invoked: false,
                    dryRun: true,
                }),
            }));

            const failedRun = await client.callTool({
                name: "device_broker_command",
                arguments: {
                    action: "invoke",
                    backend: "windows-sandbox",
                    command: "device_start",
                    deviceId: "win-broker-fail",
                    dryRun: false,
                    hostCandidates: ["127.0.0.1"],
                    port: address.port,
                    timeoutMs: 500,
                },
            });
            expect(failedRun.isError).not.toBe(true);
            expect(JSON.parse(((failedRun.content as Array<{ text?: string }>)[0].text ?? "{}"))).toEqual(expect.objectContaining({
                ok: false,
                error: "provider-command-failed",
                status: 502,
                result: expect.objectContaining({
                    device: expect.objectContaining({ id: "win-broker-fail", status: "stopped" }),
                    execution: expect.objectContaining({
                        command: expect.objectContaining({
                            status: 7,
                            stderr: expect.stringContaining("broker failure"),
                        }),
                    }),
                }),
            }));

            const missingMetadata = await client.callTool({
                name: "device_broker_command",
                arguments: {
                    action: "invoke",
                    backend: "windows-sandbox",
                    command: "device_start",
                    deviceId: "win-broker-missing",
                    dryRun: false,
                    hostCandidates: ["127.0.0.1"],
                    port: address.port,
                    timeoutMs: 500,
                },
            });
            expect(missingMetadata.isError).not.toBe(true);
            expect(JSON.parse(((missingMetadata.content as Array<{ text?: string }>)[0].text ?? "{}"))).toEqual(expect.objectContaining({
                ok: false,
                error: "missing-provider-metadata",
                status: 400,
                body: expect.objectContaining({ missing: ["configPath"] }),
            }));
        } finally {
            await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
            rmSync(ownerRoot, { recursive: true, force: true });
        }
    });

    it("falls back to direct lifecycle providers when implicit broker routing is unavailable", { timeout: TIMEOUT }, async () => {
        const status = await client.callTool({ name: "device_broker_status", arguments: {} });
        const owner = JSON.parse(((status.content as Array<{ text?: string }>)[0].text ?? "{}")) as { ownerId: string };
        const ownerRoot = join(homedir(), ".ccc/devices/owners", owner.ownerId);
        mkdirSync(join(ownerRoot, "windows"), { recursive: true });
        writeFileSync(join(ownerRoot, "windows", "devices.json"), JSON.stringify({
            devices: [{ id: "win-local-direct", backend: "windows-sandbox", status: "stopped", configPath: "C:/ccc/local.wsb" }],
        }));
        try {
            const result = await client.callTool({
                name: "device_status",
                arguments: {
                    deviceId: "win-local-direct",
                    backend: "windows-sandbox",
                    hostCandidates: ["127.0.0.1"],
                    port: 9,
                    timeoutMs: 50,
                },
            });
            expect(result.isError).not.toBe(true);
            expect(JSON.parse(((result.content as Array<{ text?: string }>)[0].text ?? "{}"))).toEqual(expect.objectContaining({
                device: expect.objectContaining({ id: "win-local-direct", status: "stopped" }),
                backend: expect.objectContaining({ name: "windows-sandbox" }),
            }));
        } finally {
            rmSync(join(ownerRoot, "windows"), { recursive: true, force: true });
        }
    });

    it("falls back to direct lifecycle providers when a reachable broker does not own the device", { timeout: TIMEOUT }, async () => {
        const methods: string[] = [];
        const server = createServer(async (req, res) => {
            let rawBody = "";
            for await (const chunk of req) rawBody += chunk;
            const body = JSON.parse(rawBody || "{}") as { method?: string };
            methods.push(String(body.method || ""));
            res.setHeader("content-type", "application/json");
            if (body.method === "broker.inventory") {
                res.end(JSON.stringify({ ok: true, result: { backends: [] } }));
                return;
            }
            res.statusCode = 500;
            res.end(JSON.stringify({ ok: false, error: "unexpected-broker-command" }));
        });
        await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
        const address = server.address() as AddressInfo;
        const status = await client.callTool({ name: "device_broker_status", arguments: {} });
        const owner = JSON.parse(((status.content as Array<{ text?: string }>)[0].text ?? "{}")) as { ownerId: string };
        const ownerRoot = join(homedir(), ".ccc/devices/owners", owner.ownerId);
        mkdirSync(join(ownerRoot, "windows"), { recursive: true });
        writeFileSync(join(ownerRoot, "windows", "devices.json"), JSON.stringify({
            devices: [{ id: "win-direct-only", backend: "windows-sandbox", status: "stopped", configPath: "C:/ccc/direct-only.wsb" }],
        }));
        try {
            const result = await client.callTool({
                name: "device_status",
                arguments: {
                    deviceId: "win-direct-only",
                    hostCandidates: ["127.0.0.1"],
                    port: address.port,
                    timeoutMs: 500,
                },
            });
            expect(result.isError).not.toBe(true);
            expect(JSON.parse(((result.content as Array<{ text?: string }>)[0].text ?? "{}"))).toEqual(expect.objectContaining({
                device: expect.objectContaining({ id: "win-direct-only", status: "stopped" }),
                backend: expect.objectContaining({ name: "windows-sandbox" }),
            }));
            expect(methods).toEqual(["broker.inventory"]);
        } finally {
            await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
            rmSync(join(ownerRoot, "windows"), { recursive: true, force: true });
        }
    });

    it("routes read-only device inventory and recording status through a reachable broker", { timeout: TIMEOUT }, async () => {
        const server = createDeviceBrokerServer({
            cwd: repoRoot,
            host: "127.0.0.1",
            port: 0,
            startedAt: "2026-01-01T00:00:00.000Z",
        });
        await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
        const address = server.address() as AddressInfo;
        const status = await client.callTool({ name: "device_broker_status", arguments: {} });
        const owner = JSON.parse(((status.content as Array<{ text?: string }>)[0].text ?? "{}")) as { ownerId: string };
        const ownerRoot = join(homedir(), ".ccc/devices/owners", owner.ownerId);
        mkdirSync(join(ownerRoot, "windows"), { recursive: true });
        writeFileSync(join(ownerRoot, "windows", "devices.json"), JSON.stringify({
            devices: [{
                id: "win-readonly-broker",
                backend: "windows-sandbox",
                status: "running",
                configPath: "C:/ccc/readonly.wsb",
                recording: { active: true, sessionId: "rec-broker", localPath: "C:/ccc/recording.zip" },
            }],
        }));
        try {
            const inventory = await client.callTool({
                name: "device_inventory",
                arguments: {
                    backend: "windows-sandbox",
                    broker: true,
                    hostCandidates: ["127.0.0.1"],
                    port: address.port,
                    timeoutMs: 500,
                },
            });
            expect(inventory.isError).not.toBe(true);
            expect(JSON.parse(((inventory.content as Array<{ text?: string }>)[0].text ?? "{}"))).toEqual(expect.objectContaining({
                ok: true,
                routedBy: "device-readonly-broker",
                result: expect.objectContaining({
                    tool: "device_inventory",
                    backend: "windows-sandbox",
                    devices: [expect.objectContaining({ id: "win-readonly-broker" })],
                    source: "host-broker-owner-state",
                    startsDevices: false,
                }),
            }));

            const recording = await client.callTool({
                name: "device_record_video_status",
                arguments: {
                    deviceId: "win-readonly-broker",
                    hostCandidates: ["127.0.0.1"],
                    port: address.port,
                    timeoutMs: 500,
                },
            });
            expect(recording.isError).not.toBe(true);
            expect(JSON.parse(((recording.content as Array<{ text?: string }>)[0].text ?? "{}"))).toEqual(expect.objectContaining({
                ok: true,
                routedBy: "device-readonly-broker-implicit",
                result: expect.objectContaining({
                    tool: "device_record_video_status",
                    backend: "windows-sandbox",
                    deviceId: "win-readonly-broker",
                    recording: expect.objectContaining({ active: true, sessionId: "rec-broker" }),
                    provider: "windows-helper-frame-archive",
                    startsDevices: false,
                }),
            }));
        } finally {
            await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
            rmSync(join(ownerRoot, "windows"), { recursive: true, force: true });
        }
    });

    it("falls back to direct read-only device tools when broker routing is unavailable", { timeout: TIMEOUT }, async () => {
        const status = await client.callTool({ name: "device_broker_status", arguments: {} });
        const owner = JSON.parse(((status.content as Array<{ text?: string }>)[0].text ?? "{}")) as { ownerId: string };
        const ownerRoot = join(homedir(), ".ccc/devices/owners", owner.ownerId);
        mkdirSync(join(ownerRoot, "android"), { recursive: true });
        writeFileSync(join(ownerRoot, "android", "devices.json"), JSON.stringify({
            devices: [{
                id: "android-readonly-direct",
                backend: "android-emulator",
                status: "running",
                avdName: "Pixel_Readonly",
                recording: { active: true, pid: 99999999, localPath: "/tmp/readonly.mp4" },
            }],
        }));
        try {
            const result = await client.callTool({
                name: "device_record_video_status",
                arguments: {
                    deviceId: "android-readonly-direct",
                    backend: "android-emulator",
                    hostCandidates: ["127.0.0.1"],
                    port: 9,
                    timeoutMs: 50,
                },
            });
            expect(result.isError).not.toBe(true);
            expect(JSON.parse(((result.content as Array<{ text?: string }>)[0].text ?? "{}"))).toEqual(expect.objectContaining({
                deviceId: "android-readonly-direct",
                provider: "adb-screenrecord",
            }));
        } finally {
            rmSync(join(ownerRoot, "android"), { recursive: true, force: true });
        }
    });

    it("reports broker command validation and unavailable broker failures without autolaunch", { timeout: TIMEOUT }, async () => {
        const invalidAction = await client.callTool({
            name: "device_broker_command",
            arguments: { action: "run", backend: "android-emulator", command: "device_start", deviceId: "android-x" },
        });
        expect(invalidAction.isError).not.toBe(true);
        expect(JSON.parse(((invalidAction.content as Array<{ text?: string }>)[0].text ?? "{}"))).toEqual(expect.objectContaining({
            ok: false,
            error: "invalid-command-action",
            attempts: [],
        }));

        const inferenceFailure = await client.callTool({
            name: "device_status",
            arguments: { deviceId: "missing-broker-device", broker: true },
        });
        expect(inferenceFailure.isError).not.toBe(true);
        expect(JSON.parse(((inferenceFailure.content as Array<{ text?: string }>)[0].text ?? "{}"))).toEqual(expect.objectContaining({
            ok: false,
            error: "device-backend-not-found",
            deviceId: "missing-broker-device",
            routedBy: "device-lifecycle-broker",
        }));

        const unavailable = await client.callTool({
            name: "device_broker_command",
            arguments: {
                action: "plan",
                backend: "ios-simulator",
                command: "device_start",
                deviceId: "ios-x",
                hostCandidates: ["127.0.0.1"],
                port: 9,
                timeoutMs: 50,
            },
        });
        expect(unavailable.isError).not.toBe(true);
        expect(JSON.parse(((unavailable.content as Array<{ text?: string }>)[0].text ?? "{}"))).toEqual(expect.objectContaining({
            ok: false,
            error: "broker-rpc-unavailable",
            attempts: [expect.objectContaining({ ok: false, status: null })],
        }));
    });
});
