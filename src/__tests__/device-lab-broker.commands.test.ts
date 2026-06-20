import { spawn } from "child_process";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "fs";
import { tmpdir } from "os";
import { dirname, join } from "path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createDeviceBrokerServer } from "../device-lab-broker.js";
import { backendRoot, cleanupOwner, close, listen, ownerRoot, ownerRpcEndpoint, ownerRpcHeaders, writeBrokerDevices } from "./helpers/host-broker-test-fixture.js";

describe("device-lab host broker lifecycle commands", () => {
    let originalHome: string | undefined;

    beforeEach(() => {
        originalHome = process.env.HOME;
        process.env.HOME = mkdtempSync(join(tmpdir(), "ccc-device-broker-test-home-"));
    });

    afterEach(() => {
        vi.restoreAllMocks();
        if (process.env.HOME) rmSync(process.env.HOME, { recursive: true, force: true });
        if (originalHome === undefined) delete process.env.HOME;
        else process.env.HOME = originalHome;
    });

    it("routes read-only device inventory and recording status without provider execution", async () => {
        const ownerId = "5152535455565758";
        const commandRunner = vi.fn();
        const server = createDeviceBrokerServer({
            cwd: "/project/broker-readonly-device-test",
            host: "127.0.0.1",
            port: 0,
            commandRunner,
        });
        const baseUrl = await listen(server);
        const endpoint = ownerRpcEndpoint(baseUrl, ownerId);
        const headers = ownerRpcHeaders(ownerId);
        try {
            writeBrokerDevices("6162636465666768", "windows", [{
                id: "win-other-owner",
                status: "running",
                backend: "windows-sandbox",
                recording: { active: true, sessionId: "other-rec" },
            }]);
            writeBrokerDevices(ownerId, "windows", [{
                id: "win-readonly",
                status: "running",
                backend: "windows-sandbox",
                recording: { active: true, sessionId: "rec-1", localPath: "C:/recording.zip" },
            }]);

            const inventory = await fetch(endpoint, {
                method: "POST",
                headers,
                body: JSON.stringify({
                    method: "broker.device.tool.invoke",
                    params: { tool: "device_inventory", backend: "windows-sandbox" },
                }),
            });
            expect(inventory.status).toBe(200);
            expect(await inventory.json()).toEqual(expect.objectContaining({
                ok: true,
                result: expect.objectContaining({
                    ownerId,
                    tool: "device_inventory",
                    backend: "windows-sandbox",
                    devices: [expect.objectContaining({ id: "win-readonly" })],
                    source: "host-broker-owner-state",
                    startsDevices: false,
                }),
            }));

            const ownerMiss = await fetch(endpoint, {
                method: "POST",
                headers,
                body: JSON.stringify({
                    method: "broker.device.tool.invoke",
                    params: { tool: "device_record_video_status", deviceId: "win-other-owner" },
                }),
            });
            expect(ownerMiss.status).toBe(404);
            expect(await ownerMiss.json()).toEqual(expect.objectContaining({
                ok: false,
                error: "owner-device-not-found",
                deviceId: "win-other-owner",
            }));

            const status = await fetch(endpoint, {
                method: "POST",
                headers,
                body: JSON.stringify({
                    method: "broker.device.tool.invoke",
                    params: { tool: "device_record_video_status", deviceId: "win-readonly" },
                }),
            });
            expect(status.status).toBe(200);
            expect(await status.json()).toEqual(expect.objectContaining({
                ok: true,
                result: expect.objectContaining({
                    ownerId,
                    tool: "device_record_video_status",
                    backend: "windows-sandbox",
                    stateKey: "windows",
                    deviceId: "win-readonly",
                    recording: expect.objectContaining({ active: true, sessionId: "rec-1" }),
                    provider: "windows-helper-frame-archive",
                    startsDevices: false,
                }),
            }));

            const unsupported = await fetch(endpoint, {
                method: "POST",
                headers,
                body: JSON.stringify({
                    method: "broker.device.tool.invoke",
                    params: { tool: "device_screenshot", deviceId: "win-readonly" },
                }),
            });
            expect(unsupported.status).toBe(501);
            expect(await unsupported.json()).toEqual(expect.objectContaining({
                ok: false,
                error: "broker-device-tool-not-supported",
                supported: ["device_inventory", "device_record_video_status", "device_record_video_start", "device_record_video_stop"],
            }));
            expect(commandRunner).not.toHaveBeenCalled();
        } finally {
            await close(server);
            cleanupOwner(ownerId);
            cleanupOwner("6162636465666768");
        }
    });

    it("starts and stops broker-owned Android recordings without touching foreign owner devices", async () => {
        const ownerA = "aaaabbbbccccdddd";
        const ownerB = "bbbbaaaaddddcccc";
        const commands: unknown[] = [];
        const commandRunner = vi.fn((command) => {
            commands.push(command);
            return {
                mode: command.mode,
                provider: command.provider,
                executable: command.executable,
                args: command.args,
                status: 0,
                pid: command.mode === "detached" ? 24680 : undefined,
                stdout: "ok",
                stderr: "",
            };
        });
        const killSpy = vi.spyOn(process, "kill").mockImplementation(() => true);
        const server = createDeviceBrokerServer({
            cwd: "/project/broker-recording-test",
            host: "127.0.0.1",
            port: 0,
            providerPaths: { adb: "/fake/adb" },
            commandRunner,
        });
        const baseUrl = await listen(server);
        const endpointA = ownerRpcEndpoint(baseUrl, ownerA);
        const headersA = ownerRpcHeaders(ownerA);
        try {
            writeBrokerDevices(ownerA, "android", [{
                id: "pixel-record",
                status: "running",
                backend: "android-emulator",
                port: 5580,
            }]);
            writeBrokerDevices(ownerB, "android", [{
                id: "pixel-record",
                status: "running",
                backend: "android-emulator",
                port: 5590,
                recording: { active: true, owner: "foreign" },
            }]);

            const unauthenticated = await fetch(endpointA, {
                method: "POST",
                headers: { "content-type": "application/json" },
                body: JSON.stringify({
                    method: "broker.device.tool.invoke",
                    params: { tool: "device_record_video_start", backend: "android-emulator", deviceId: "pixel-record" },
                }),
            });
            expect(unauthenticated.status).toBe(401);
            expect(await unauthenticated.json()).toEqual(expect.objectContaining({ ok: false, error: "invalid-owner-token" }));
            expect(commandRunner).not.toHaveBeenCalled();

            const start = await fetch(endpointA, {
                method: "POST",
                headers: headersA,
                body: JSON.stringify({
                    method: "broker.device.tool.invoke",
                    params: {
                        tool: "device_record_video_start",
                        backend: "android-emulator",
                        deviceId: "pixel-record",
                        remotePath: "/sdcard/owned.mp4",
                        localPath: "/tmp/owned.mp4",
                        timeLimitSec: 12,
                    },
                }),
            });
            expect(start.status).toBe(200);
            expect(await start.json()).toEqual(expect.objectContaining({
                ok: true,
                result: expect.objectContaining({
                    ownerId: ownerA,
                    tool: "device_record_video_start",
                    backend: "android-emulator",
                    stateKey: "android",
                    provider: "adb-screenrecord",
                    startsDevices: false,
                    recording: expect.objectContaining({
                        active: true,
                        authority: "host-broker",
                        processOwner: "host-broker",
                        remotePath: "/sdcard/owned.mp4",
                        localPath: "/tmp/owned.mp4",
                        timeLimitSec: 12,
                        pid: 24680,
                    }),
                }),
            }));
            expect(commandRunner).toHaveBeenNthCalledWith(1, expect.objectContaining({
                mode: "detached",
                provider: "adb",
                executable: "/fake/adb",
                args: ["-s", "emulator-5580", "shell", "screenrecord", "--time-limit", "12", "/sdcard/owned.mp4"],
            }), expect.any(Object));

            const duplicate = await fetch(endpointA, {
                method: "POST",
                headers: headersA,
                body: JSON.stringify({
                    method: "broker.device.tool.invoke",
                    params: { tool: "device_record_video_start", backend: "android-emulator", deviceId: "pixel-record" },
                }),
            });
            expect(duplicate.status).toBe(409);
            expect(await duplicate.json()).toEqual(expect.objectContaining({ ok: false, error: "recording-already-active" }));

            const stop = await fetch(endpointA, {
                method: "POST",
                headers: headersA,
                body: JSON.stringify({
                    method: "broker.device.tool.invoke",
                    params: { tool: "device_record_video_stop", backend: "android-emulator", deviceId: "pixel-record" },
                }),
            });
            expect(stop.status).toBe(200);
            expect(await stop.json()).toEqual(expect.objectContaining({
                ok: true,
                result: expect.objectContaining({
                    stopped: true,
                    recording: expect.objectContaining({ active: false, localPath: "/tmp/owned.mp4" }),
                    device: expect.objectContaining({ id: "pixel-record", recording: null }),
                }),
            }));
            expect(killSpy).toHaveBeenCalledWith(24680, "SIGINT");
            expect(commands).toEqual([
                expect.objectContaining({ args: ["-s", "emulator-5580", "shell", "screenrecord", "--time-limit", "12", "/sdcard/owned.mp4"] }),
                expect.objectContaining({ args: ["-s", "emulator-5580", "shell", "pkill", "-2", "screenrecord"] }),
                expect.objectContaining({ args: ["-s", "emulator-5580", "pull", "/sdcard/owned.mp4", "/tmp/owned.mp4"] }),
                expect.objectContaining({ args: ["-s", "emulator-5580", "shell", "rm", "-f", "/sdcard/owned.mp4"] }),
            ]);
            expect(JSON.parse(readFileSync(join(backendRoot(ownerA, "android"), "devices.json"), "utf8")).devices[0].recording).toBeNull();
            expect(JSON.parse(readFileSync(join(backendRoot(ownerB, "android"), "devices.json"), "utf8")).devices[0].recording).toEqual({ active: true, owner: "foreign" });
        } finally {
            await close(server);
            cleanupOwner(ownerA);
            cleanupOwner(ownerB);
        }
    });

    it("reports explicit fallback diagnostics for broker recording providers that stay direct-provider", async () => {
        const ownerId = "ccccddddaaaabbbb";
        const commandRunner = vi.fn();
        const server = createDeviceBrokerServer({
            cwd: "/project/broker-recording-unsupported-test",
            host: "127.0.0.1",
            port: 0,
            commandRunner,
        });
        const baseUrl = await listen(server);
        const endpoint = ownerRpcEndpoint(baseUrl, ownerId);
        const headers = ownerRpcHeaders(ownerId);
        try {
            writeBrokerDevices(ownerId, "windows", [{
                id: "win-record",
                status: "running",
                backend: "windows-sandbox",
            }]);
            const start = await fetch(endpoint, {
                method: "POST",
                headers,
                body: JSON.stringify({
                    method: "broker.device.tool.invoke",
                    params: { tool: "device_record_video_start", backend: "windows-sandbox", deviceId: "win-record" },
                }),
            });
            expect(start.status).toBe(501);
            expect(await start.json()).toEqual(expect.objectContaining({
                ok: false,
                error: "broker-device-recording-unsupported",
                directProviderFallback: true,
                startsDevices: false,
                backend: "windows-sandbox",
                deviceId: "win-record",
            }));
            expect(commandRunner).not.toHaveBeenCalled();
        } finally {
            await close(server);
            cleanupOwner(ownerId);
        }
    });

    it("reports Android physical device broker recording provider consistently", async () => {
        const ownerId = "ddddccccbbbbaaaa";
        const server = createDeviceBrokerServer({ cwd: "/project/broker-recording-provider-test", host: "127.0.0.1", port: 0 });
        const baseUrl = await listen(server);
        const endpoint = ownerRpcEndpoint(baseUrl, ownerId);
        const headers = ownerRpcHeaders(ownerId);
        try {
            writeBrokerDevices(ownerId, "android-device", [{
                id: "android-real-record",
                status: "attached",
                backend: "android-device",
                serial: "real-serial",
            }]);
            const status = await fetch(endpoint, {
                method: "POST",
                headers,
                body: JSON.stringify({
                    method: "broker.device.tool.invoke",
                    params: { tool: "device_record_video_status", backend: "android-device", deviceId: "android-real-record" },
                }),
            });
            expect(status.status).toBe(200);
            expect(await status.json()).toEqual(expect.objectContaining({
                ok: true,
                result: expect.objectContaining({
                    backend: "android-device",
                    stateKey: "android-device",
                    provider: "adb-screenrecord",
                    supported: true,
                }),
            }));
        } finally {
            await close(server);
            cleanupOwner(ownerId);
        }
    });

    it("does not persist broker recording state when the detached provider exits before ready", async () => {
        const ownerId = "eeeeffffaaaabbbb";
        const server = createDeviceBrokerServer({
            cwd: "/project/broker-recording-early-exit-test",
            host: "127.0.0.1",
            port: 0,
            providerPaths: { adb: process.execPath },
        });
        const baseUrl = await listen(server);
        const endpoint = ownerRpcEndpoint(baseUrl, ownerId);
        const headers = ownerRpcHeaders(ownerId);
        try {
            writeBrokerDevices(ownerId, "android", [{
                id: "pixel-early-exit",
                status: "running",
                backend: "android-emulator",
                port: 5582,
            }]);
            const start = await fetch(endpoint, {
                method: "POST",
                headers,
                body: JSON.stringify({
                    method: "broker.device.tool.invoke",
                    params: { tool: "device_record_video_start", backend: "android-emulator", deviceId: "pixel-early-exit" },
                }),
            });
            expect(start.status).toBe(502);
            expect(await start.json()).toEqual(expect.objectContaining({
                ok: false,
                error: "recording-start-failed",
                execution: expect.objectContaining({
                    provider: "adb",
                    error: expect.stringContaining("exited before it was ready"),
                }),
            }));
            expect(JSON.parse(readFileSync(join(backendRoot(ownerId, "android"), "devices.json"), "utf8")).devices[0].recording).toBeUndefined();
        } finally {
            await close(server);
            cleanupOwner(ownerId);
        }
    });

    it("keeps recording state active when a default-runner recorder does not exit on stop", async () => {
        const ownerId = "ffffeeeeaaaabbbb";
        const fakeAdb = join(process.env.HOME || tmpdir(), "fake-adb");
        writeFileSync(fakeAdb, "#!/bin/sh\nexit 0\n");
        chmodSync(fakeAdb, 0o755);
        const stubborn = spawn("sh", ["-c", "trap '' INT; while :; do sleep 1; done"], {
            detached: true,
            stdio: "ignore",
        });
        stubborn.unref();
        const server = createDeviceBrokerServer({
            cwd: "/project/broker-recording-stubborn-stop-test",
            host: "127.0.0.1",
            port: 0,
            providerPaths: { adb: fakeAdb },
        });
        const baseUrl = await listen(server);
        const endpoint = ownerRpcEndpoint(baseUrl, ownerId);
        const headers = ownerRpcHeaders(ownerId);
        try {
            writeBrokerDevices(ownerId, "android", [{
                id: "pixel-stubborn-stop",
                status: "running",
                backend: "android-emulator",
                port: 5584,
                recording: {
                    active: true,
                    provider: "adb-screenrecord",
                    pid: stubborn.pid,
                    remotePath: "/sdcard/stubborn.mp4",
                    localPath: "/tmp/stubborn.mp4",
                },
            }]);
            const stop = await fetch(endpoint, {
                method: "POST",
                headers,
                body: JSON.stringify({
                    method: "broker.device.tool.invoke",
                    params: { tool: "device_record_video_stop", backend: "android-emulator", deviceId: "pixel-stubborn-stop" },
                }),
            });
            expect(stop.status).toBe(502);
            expect(await stop.json()).toEqual(expect.objectContaining({
                ok: false,
                error: "recording-process-still-running",
                recording: expect.objectContaining({ active: true, pid: stubborn.pid }),
                startsDevices: false,
            }));
            expect(JSON.parse(readFileSync(join(backendRoot(ownerId, "android"), "devices.json"), "utf8")).devices[0].recording).toEqual(expect.objectContaining({
                active: true,
                pid: stubborn.pid,
            }));
        } finally {
            if (stubborn.pid) {
                try { process.kill(-stubborn.pid, "SIGKILL"); } catch { /* already gone */ }
            }
            await close(server);
            cleanupOwner(ownerId);
        }
    });

    it("plans lifecycle commands and dry-run invokes without provider execution", async () => {
        const ownerId = "5555666677778888";
        const commandRunner = vi.fn((command) => ({
            mode: command.mode,
            provider: command.provider,
            executable: command.executable,
            args: command.args,
            status: 0,
            pid: command.mode === "detached" ? 12345 : undefined,
            stdout: "started",
            stderr: "",
        }));
        const server = createDeviceBrokerServer({
            cwd: "/project/broker-command-test",
            host: "127.0.0.1",
            port: 0,
            providerPaths: { emulator: "/fake/emulator" },
            commandRunner,
        });
        const baseUrl = await listen(server);
        const endpoint = ownerRpcEndpoint(baseUrl, ownerId);
        const headers = ownerRpcHeaders(ownerId);
        try {
            writeBrokerDevices(ownerId, "android", [{ id: "android-owned", status: "stopped", backend: "android-emulator", avdName: "ccc-test-pixel", port: 5580 }]);

            const plan = await fetch(endpoint, {
                method: "POST",
                headers,
                body: JSON.stringify({
                    method: "broker.command.plan",
                    params: { backend: "android-emulator", command: "device_start", deviceId: "android-owned" },
                }),
            });
            expect(plan.status).toBe(200);
            expect(await plan.json()).toEqual(expect.objectContaining({
                ok: true,
                result: expect.objectContaining({
                    ownerId,
                    backend: "android-emulator",
                    stateKey: "android",
                    command: "device_start",
                    deviceId: "android-owned",
                    execution: expect.objectContaining({
                        mode: "planned",
                        providerExecution: "available",
                        mutatesHost: false,
                    }),
                }),
            }));

            const invoke = await fetch(endpoint, {
                method: "POST",
                headers,
                body: JSON.stringify({
                    method: "broker.command.invoke",
                    params: { backend: "android-emulator", command: "device_start", deviceId: "android-owned", dryRun: true },
                }),
            });
            expect(invoke.status).toBe(200);
            expect(await invoke.json()).toEqual(expect.objectContaining({
                ok: true,
                result: expect.objectContaining({
                    invoked: false,
                    dryRun: true,
                    execution: expect.objectContaining({ mode: "dry-run", mutatesHost: false }),
                }),
            }));

            const realInvoke = await fetch(endpoint, {
                method: "POST",
                headers,
                body: JSON.stringify({
                    method: "broker.command.invoke",
                    params: { backend: "android-emulator", command: "device_start", deviceId: "android-owned", dryRun: false },
                }),
            });
            expect(realInvoke.status).toBe(200);
            expect(await realInvoke.json()).toEqual(expect.objectContaining({
                ok: true,
                result: expect.objectContaining({
                    invoked: true,
                    dryRun: false,
                    device: expect.objectContaining({ status: "running" }),
                    execution: expect.objectContaining({
                        mode: "detached",
                        providerExecution: "executed",
                        mutatesHost: true,
                        command: expect.objectContaining({
                            provider: "emulator",
                            executable: "/fake/emulator",
                            args: ["-avd", "ccc-test-pixel", "-port", "5580"],
                            pid: 12345,
                        }),
                    }),
                }),
            }));
            expect(commandRunner).toHaveBeenCalledWith(expect.objectContaining({
                mode: "detached",
                provider: "emulator",
                executable: "/fake/emulator",
                args: ["-avd", "ccc-test-pixel", "-port", "5580"],
            }), expect.objectContaining({ timeoutMs: 5000, outputLimit: 32768 }));
        } finally {
            await close(server);
            cleanupOwner(ownerId);
        }
    });

    it("validates lifecycle command params and keeps plans owner scoped", async () => {
        const ownerA = "6666777788889999";
        const ownerB = "777788889999aaaa";
        const server = createDeviceBrokerServer({ cwd: "/project/broker-command-guard-test", host: "127.0.0.1", port: 0 });
        const baseUrl = await listen(server);
        const endpointA = ownerRpcEndpoint(baseUrl, ownerA);
        const endpointB = ownerRpcEndpoint(baseUrl, ownerB);
        const headersA = ownerRpcHeaders(ownerA);
        const headersB = ownerRpcHeaders(ownerB);
        try {
            writeBrokerDevices(ownerA, "windows", [{ id: "win-owned", status: "stopped", backend: "windows-sandbox" }]);

            const foreignPlan = await fetch(endpointB, {
                method: "POST",
                headers: headersB,
                body: JSON.stringify({
                    method: "broker.command.plan",
                    params: { backend: "windows-sandbox", command: "device_delete", deviceId: "win-owned" },
                }),
            });
            expect(foreignPlan.status).toBe(404);
            expect(await foreignPlan.json()).toEqual(expect.objectContaining({
                ok: false,
                error: "owner-device-not-found",
                ownerId: ownerB,
            }));

            const invalidBackend = await fetch(endpointA, {
                method: "POST",
                headers: headersA,
                body: JSON.stringify({
                    method: "broker.command.plan",
                    params: { backend: "unknown", command: "device_start", deviceId: "win-owned" },
                }),
            });
            expect(invalidBackend.status).toBe(400);
            expect(await invalidBackend.json()).toEqual(expect.objectContaining({ ok: false, error: "invalid-command-backend" }));

            const invalidCommand = await fetch(endpointA, {
                method: "POST",
                headers: headersA,
                body: JSON.stringify({
                    method: "broker.command.plan",
                    params: { backend: "windows-sandbox", command: "device_exec", deviceId: "win-owned" },
                }),
            });
            expect(invalidCommand.status).toBe(400);
            expect(await invalidCommand.json()).toEqual(expect.objectContaining({ ok: false, error: "unsupported-lifecycle-command" }));

            const invalidDeviceId = await fetch(endpointA, {
                method: "POST",
                headers: headersA,
                body: JSON.stringify({
                    method: "broker.command.plan",
                    params: { backend: "windows-sandbox", command: "device_start", deviceId: "../win-owned" },
                }),
            });
            expect(invalidDeviceId.status).toBe(400);
            expect(await invalidDeviceId.json()).toEqual(expect.objectContaining({ ok: false, error: "invalid-device-id" }));
        } finally {
            await close(server);
            cleanupOwner(ownerA);
            cleanupOwner(ownerB);
        }
    });

    it("builds provider command plans for each device backend and reports missing metadata", async () => {
        const ownerId = "88889999aaaabbbb";
        const server = createDeviceBrokerServer({
            cwd: "/project/broker-provider-plan-test",
            host: "127.0.0.1",
            port: 0,
            providerPaths: {
                adb: "/fake/adb",
                xcrun: "/fake/xcrun",
                wsb: "/fake/wsb",
                tart: "/fake/tart",
            },
        });
        const baseUrl = await listen(server);
        const endpoint = ownerRpcEndpoint(baseUrl, ownerId);
        const headers = ownerRpcHeaders(ownerId);
        try {
            const windowsConfigPath = join(ownerRoot(ownerId), "win.wsb");
            mkdirSync(dirname(windowsConfigPath), { recursive: true });
            writeFileSync(windowsConfigPath, "<Configuration><Networking>Disabled</Networking></Configuration>");
            writeBrokerDevices(ownerId, "android-device", [{ id: "android-real", serial: "real-serial" }]);
            writeBrokerDevices(ownerId, "ios", [{ id: "ios-sim", udid: "SIM-UDID" }]);
            writeBrokerDevices(ownerId, "ios-device", [{ id: "ios-real", udid: "REAL-UDID" }]);
            writeBrokerDevices(ownerId, "windows", [{ id: "win", configPath: windowsConfigPath, sandboxId: "12345678-1234-4234-9234-1234567890ab" }]);
            writeBrokerDevices(ownerId, "macos", [
                { id: "mac", provider: "tart", providerInstance: "ccc-mac" },
                { id: "mac-missing", provider: "tart" },
                { id: "mac-unsafe", provider: "/tmp/unsafe-provider", providerInstance: "ccc-mac" },
            ]);

            const cases = [
                { backend: "android-device", command: "device_status", deviceId: "android-real", provider: "adb", args: ["-s", "real-serial", "get-state"] },
                { backend: "ios-simulator", command: "device_stop", deviceId: "ios-sim", provider: "xcrun", args: ["simctl", "shutdown", "SIM-UDID"] },
                { backend: "ios-device", command: "device_status", deviceId: "ios-real", provider: "xcrun", args: ["devicectl", "device", "info", "details", "--device", "REAL-UDID"] },
                { backend: "windows-sandbox", command: "device_start", deviceId: "win", provider: "wsb", args: ["start", "--id", "12345678-1234-4234-9234-1234567890ab", "--config", "<Configuration><Networking>Disabled</Networking></Configuration>"] },
                { backend: "macos-vm", command: "device_stop", deviceId: "mac", provider: "tart", args: ["stop", "ccc-mac"] },
            ];
            for (const item of cases) {
                const response = await fetch(endpoint, {
                    method: "POST",
                    headers,
                    body: JSON.stringify({ method: "broker.command.plan", params: item }),
                });
                expect(response.status).toBe(200);
                const body = await response.json() as { result: { providerCommand: { provider: string; executable: string; args: string[] } } };
                expect(body.result.providerCommand).toEqual(expect.objectContaining({
                    provider: item.provider,
                    executable: `/fake/${item.provider}`,
                    args: item.args,
                }));
            }

            const missing = await fetch(endpoint, {
                method: "POST",
                headers,
                body: JSON.stringify({
                    method: "broker.command.plan",
                    params: { backend: "macos-vm", command: "device_start", deviceId: "android-real" },
                }),
            });
            expect(missing.status).toBe(404);
            expect(await missing.json()).toEqual(expect.objectContaining({ ok: false, error: "owner-device-not-found" }));

            const missingMetadata = await fetch(endpoint, {
                method: "POST",
                headers,
                body: JSON.stringify({
                    method: "broker.command.invoke",
                    params: { backend: "macos-vm", command: "device_start", deviceId: "mac-missing", dryRun: false },
                }),
            });
            expect(missingMetadata.status).toBe(400);
            expect(await missingMetadata.json()).toEqual(expect.objectContaining({
                ok: false,
                error: "missing-provider-metadata",
                missing: ["providerInstance"],
            }));

            const unsafeProvider = await fetch(endpoint, {
                method: "POST",
                headers,
                body: JSON.stringify({
                    method: "broker.command.invoke",
                    params: { backend: "macos-vm", command: "device_start", deviceId: "mac-unsafe", dryRun: false },
                }),
            });
            expect(unsafeProvider.status).toBe(400);
            expect(await unsafeProvider.json()).toEqual(expect.objectContaining({
                ok: false,
                error: "unsupported-provider-command",
                missing: ["provider"],
            }));
        } finally {
            await close(server);
            cleanupOwner(ownerId);
        }
    });

    it("bounds default provider execution output, reports timeouts, and preserves state on failures", async () => {
        const ownerId = "9999aaaabbbbcccc";
        const ownerStateRoot = ownerRoot(ownerId);
        const windowsRoot = backendRoot(ownerId, "windows");
        const fakeWsb = join(ownerStateRoot, "fake-wsb");
        mkdirSync(windowsRoot, { recursive: true });
        writeFileSync(fakeWsb, [
            "#!/bin/sh",
            "case \"$5\" in",
            "  *slow*) sleep 1; exit 0 ;;",
            "  *loud*) head -c 40000 /dev/zero | tr \"\\0\" x; exit 7 ;;",
            "  *) echo provider failed >&2; exit 9 ;;",
            "esac",
            "",
        ].join("\n"));
        chmodSync(fakeWsb, 0o755);
        const failConfigPath = join(windowsRoot, "fail.wsb");
        const loudConfigPath = join(windowsRoot, "loud.wsb");
        const slowConfigPath = join(windowsRoot, "slow.wsb");
        writeFileSync(failConfigPath, "<Configuration>fail</Configuration>");
        writeFileSync(loudConfigPath, "<Configuration>loud</Configuration>");
        writeFileSync(slowConfigPath, "<Configuration>slow</Configuration>");
        writeBrokerDevices(ownerId, "windows", [
            { id: "win-fail", backend: "windows-sandbox", status: "stopped", configPath: failConfigPath, sandboxId: "12345678-1234-4234-9234-1234567890ab" },
            { id: "win-loud", backend: "windows-sandbox", status: "stopped", configPath: loudConfigPath, sandboxId: "12345678-1234-4234-9234-1234567890ac" },
            { id: "win-slow", backend: "windows-sandbox", status: "stopped", configPath: slowConfigPath, sandboxId: "12345678-1234-4234-9234-1234567890ad" },
        ]);

        const server = createDeviceBrokerServer({
            cwd: "/project/broker-provider-failure-test",
            host: "127.0.0.1",
            port: 0,
            providerPaths: { wsb: fakeWsb },
        });
        const baseUrl = await listen(server);
        const endpoint = ownerRpcEndpoint(baseUrl, ownerId);
        const headers = ownerRpcHeaders(ownerId);
        try {
            const failed = await fetch(endpoint, {
                method: "POST",
                headers,
                body: JSON.stringify({
                    method: "broker.command.invoke",
                    params: { backend: "windows-sandbox", command: "device_start", deviceId: "win-fail", dryRun: false },
                }),
            });
            expect(failed.status).toBe(502);
            expect(await failed.json()).toEqual(expect.objectContaining({
                ok: false,
                error: "provider-command-failed",
                result: expect.objectContaining({
                    device: expect.objectContaining({ id: "win-fail", status: "stopped" }),
                    execution: expect.objectContaining({
                        mutatesHost: false,
                        command: expect.objectContaining({
                            status: 9,
                            stderr: expect.stringContaining("provider failed"),
                        }),
                    }),
                }),
            }));

            const loudServer = createDeviceBrokerServer({
                cwd: "/project/broker-provider-output-test",
                host: "127.0.0.1",
                port: 0,
                providerPaths: { wsb: fakeWsb },
            });
            const loudBaseUrl = await listen(loudServer);
            try {
                const loud = await fetch(`${loudBaseUrl}/v1/owners/${ownerId}/rpc`, {
                    method: "POST",
                    headers,
                    body: JSON.stringify({
                        method: "broker.command.invoke",
                        params: { backend: "windows-sandbox", command: "device_start", deviceId: "win-loud", dryRun: false },
                    }),
                });
                expect(loud.status).toBe(502);
                const loudBody = await loud.json() as { result: { execution: { command: { stdout: string; error?: string; timedOut?: boolean } } } };
                expect(loudBody.result.execution.command.stdout).toHaveLength(32768);
                expect(loudBody.result.execution.command.error).toContain("ENOBUFS");
                expect(loudBody.result.execution.command.timedOut).toBe(false);
            } finally {
                await close(loudServer);
            }

            const slowServer = createDeviceBrokerServer({
                cwd: "/project/broker-provider-timeout-test",
                host: "127.0.0.1",
                port: 0,
                providerPaths: { wsb: fakeWsb },
                commandTimeoutMs: 1,
            });
            const slowBaseUrl = await listen(slowServer);
            try {
                const timedOut = await fetch(`${slowBaseUrl}/v1/owners/${ownerId}/rpc`, {
                    method: "POST",
                    headers,
                    body: JSON.stringify({
                        method: "broker.command.invoke",
                        params: { backend: "windows-sandbox", command: "device_start", deviceId: "win-slow", dryRun: false },
                    }),
                });
                expect(timedOut.status).toBe(502);
                expect(await timedOut.json()).toEqual(expect.objectContaining({
                    ok: false,
                    error: "provider-command-failed",
                    result: expect.objectContaining({
                        execution: expect.objectContaining({
                            command: expect.objectContaining({ timedOut: true }),
                        }),
                    }),
                }));
            } finally {
                await close(slowServer);
            }

            const state = JSON.parse(readFileSync(join(windowsRoot, "devices.json"), "utf8")) as { devices: Array<{ id: string; status: string }> };
            expect(state.devices).toEqual(expect.arrayContaining([
                expect.objectContaining({ id: "win-fail", status: "stopped" }),
                expect.objectContaining({ id: "win-loud", status: "stopped" }),
                expect.objectContaining({ id: "win-slow", status: "stopped" }),
            ]));
        } finally {
            await close(server);
            cleanupOwner(ownerId);
        }
    });

    it("reports detached provider startup failures before mutating owner state", async () => {
        const ownerId = "aaaabbbbccccdddd";
        const ownerStateRoot = ownerRoot(ownerId);
        const androidRoot = writeBrokerDevices(ownerId, "android", [{ id: "android-detached-missing", backend: "android-emulator", status: "stopped", avdName: "ccc-missing-provider", port: 5592 }]);
        const server = createDeviceBrokerServer({
            cwd: "/project/broker-detached-failure-test",
            host: "127.0.0.1",
            port: 0,
            providerPaths: { emulator: join(ownerStateRoot, "missing-emulator") },
        });
        const baseUrl = await listen(server);
        const endpoint = ownerRpcEndpoint(baseUrl, ownerId);
        const headers = ownerRpcHeaders(ownerId);
        try {
            const response = await fetch(endpoint, {
                method: "POST",
                headers,
                body: JSON.stringify({
                    method: "broker.command.invoke",
                    params: { backend: "android-emulator", command: "device_start", deviceId: "android-detached-missing", dryRun: false },
                }),
            });
            expect(response.status).toBe(502);
            expect(await response.json()).toEqual(expect.objectContaining({
                ok: false,
                error: "provider-command-failed",
                result: expect.objectContaining({
                    device: expect.objectContaining({ id: "android-detached-missing", status: "stopped" }),
                    execution: expect.objectContaining({
                        mode: "detached",
                        mutatesHost: false,
                        command: expect.objectContaining({
                            provider: "emulator",
                            error: "executable-not-found",
                            status: null,
                        }),
                    }),
                }),
            }));
            const state = JSON.parse(readFileSync(join(androidRoot, "devices.json"), "utf8")) as { devices: Array<{ id: string; status: string }> };
            expect(state.devices).toEqual([expect.objectContaining({ id: "android-detached-missing", status: "stopped" })]);
        } finally {
            await close(server);
            cleanupOwner(ownerId);
        }
    });
});
