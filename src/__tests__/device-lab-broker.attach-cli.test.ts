import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "fs";
import { homedir, tmpdir } from "os";
import { join } from "path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
    createDeviceBrokerServer,
    deviceBrokerCli,
    deviceBrokerService,
    deviceBrokerOwnerToken,
    formatDeviceBrokerService,
    formatDeviceBrokerStatus,
    parseBrokerServiceArgs,
    parseBrokerServeArgs,
    startDeviceBrokerServe,
} from "../device-lab-broker.js";
import { deviceLabOwnerId, devicesCli } from "../device-lab-admin.js";
import { close, listen } from "./helpers/host-broker-test-fixture.js";

describe("device-lab host broker physical attach and CLI", () => {
    let originalHome: string | undefined;

    beforeEach(() => {
        originalHome = process.env.HOME;
        process.env.HOME = mkdtempSync(join(tmpdir(), "ccc-device-broker-attach-test-home-"));
    });

    afterEach(() => {
        vi.restoreAllMocks();
        if (process.env.HOME) rmSync(process.env.HOME, { recursive: true, force: true });
        if (originalHome === undefined) delete process.env.HOME;
        else process.env.HOME = originalHome;
    });

    it("attaches and detaches physical Android/iOS devices through broker RPC with leases", async () => {
        const ownerId = "bbbbccccddddeeee";
        const ownerRoot = join(homedir(), ".ccc/devices/owners", ownerId);
        const androidLease = join(homedir(), ".ccc/devices/physical-leases/android-device/locks", `${encodeURIComponent("192.168.1.80:5555")}.json`);
        const iosLease = join(homedir(), ".ccc/devices/physical-leases/ios-device/locks", `${encodeURIComponent("00008120-00AA00BB00CC00DD")}.json`);
        const commandRunner = vi.fn((command) => {
            if (command.provider === "adb" && command.args?.[0] === "connect") {
                return { mode: "exec", provider: "adb", executable: command.executable, args: command.args, status: 0, stdout: `connected to ${command.args[1]}`, stderr: "" };
            }
            if (command.provider === "adb" && command.args?.join(" ") === "devices -l") {
                return { mode: "exec", provider: "adb", executable: command.executable, args: command.args, status: 0, stdout: "List of devices attached\n192.168.1.80:5555 device product:pixel model:Pixel_8\nUSB123 device product:pixel model:Pixel_USB\n", stderr: "" };
            }
            if (command.provider === "xcrun" && command.args?.join(" ") === "xctrace list devices") {
                return { mode: "exec", provider: "xcrun", executable: command.executable, args: command.args, status: 0, stdout: "== Devices ==\nReal iPhone (17.5) (00008110-001C195E0E91801E)\nNetwork iPhone (17.5) (00008120-00AA00BB00CC00DD) (Network)\n", stderr: "" };
            }
            return { mode: "exec", provider: command.provider, executable: command.executable, args: command.args, status: 1, stdout: "", stderr: "unexpected command" };
        });
        const server = createDeviceBrokerServer({
            cwd: "/project/broker-physical-attach-test",
            host: "127.0.0.1",
            port: 0,
            providerPaths: { adb: "/fake/adb", xcrun: "/fake/xcrun" },
            commandRunner,
        });
        const baseUrl = await listen(server);
        const endpoint = `${baseUrl}/v1/owners/${ownerId}/rpc`;
        const headers = { "content-type": "application/json", "x-ccc-device-token": deviceBrokerOwnerToken(ownerId) };
        try {
            const missingWifiTarget = await fetch(endpoint, {
                method: "POST",
                headers,
                body: JSON.stringify({
                    method: "broker.physical.attach",
                    params: { backend: "android-device", deviceId: "android-missing-target", connection: "wifi" },
                }),
            });
            expect(missingWifiTarget.status).toBe(400);
            expect(await missingWifiTarget.json()).toEqual(expect.objectContaining({ ok: false, error: "missing-android-wifi-target" }));
            expect(commandRunner).not.toHaveBeenCalledWith(expect.objectContaining({ provider: "adb", args: ["connect", "null:5555"] }), expect.any(Object));

            const androidAttach = await fetch(endpoint, {
                method: "POST",
                headers,
                body: JSON.stringify({
                    method: "broker.physical.attach",
                    params: { backend: "android-device", deviceId: "android-wifi", name: "WiFi Pixel", connection: "wifi", host: "192.168.1.80", port: 5555 },
                }),
            });
            expect(androidAttach.status).toBe(200);
            expect(await androidAttach.json()).toEqual(expect.objectContaining({
                ok: true,
                result: expect.objectContaining({
                    device: expect.objectContaining({
                        id: "android-wifi",
                        serial: "192.168.1.80:5555",
                        connection: "wifi",
                        transport: { type: "wifi", host: "192.168.1.80", port: 5555 },
                    }),
                    lease: expect.objectContaining({ hardwareId: "192.168.1.80:5555", ownerId }),
                    heartbeat: expect.objectContaining({ ttlMs: expect.any(Number), intervalMs: expect.any(Number) }),
                }),
            }));
            expect(commandRunner).toHaveBeenCalledWith(expect.objectContaining({ provider: "adb", args: ["connect", "192.168.1.80:5555"] }), expect.any(Object));

            const iosAttach = await fetch(endpoint, {
                method: "POST",
                headers,
                body: JSON.stringify({
                    method: "broker.physical.attach",
                    params: { backend: "ios-device", deviceId: "ios-network", name: "Network iPhone", connection: "wifi", udid: "00008120-00AA00BB00CC00DD", host: "network-iphone.local" },
                }),
            });
            expect(iosAttach.status).toBe(200);
            expect(await iosAttach.json()).toEqual(expect.objectContaining({
                ok: true,
                result: expect.objectContaining({
                    device: expect.objectContaining({
                        id: "ios-network",
                        udid: "00008120-00AA00BB00CC00DD",
                        connection: "wifi",
                        transport: expect.objectContaining({ type: "wifi", host: "network-iphone.local", visibleVia: "xctrace" }),
                    }),
                    lease: expect.objectContaining({ hardwareId: "00008120-00AA00BB00CC00DD", ownerId }),
                    heartbeat: expect.objectContaining({ ttlMs: expect.any(Number), intervalMs: expect.any(Number) }),
                }),
            }));

            const list = await fetch(endpoint, {
                method: "POST",
                headers,
                body: JSON.stringify({ method: "broker.physical.list", params: { backend: "android-device" } }),
            });
            expect(list.status).toBe(200);
            expect(await list.json()).toEqual(expect.objectContaining({
                ok: true,
                result: expect.objectContaining({
                    devices: [expect.objectContaining({ id: "android-wifi" })],
                    leases: [expect.objectContaining({ hardwareId: "192.168.1.80:5555" })],
                }),
            }));

            const androidDetach = await fetch(endpoint, {
                method: "POST",
                headers,
                body: JSON.stringify({ method: "broker.physical.detach", params: { backend: "android-device", deviceId: "android-wifi" } }),
            });
            expect(androidDetach.status).toBe(200);
            expect(await androidDetach.json()).toEqual(expect.objectContaining({
                ok: true,
                result: expect.objectContaining({ detached: "android-wifi", physicalDevicePoweredOff: false, disconnected: false }),
            }));
            expect(existsSync(androidLease)).toBe(false);
        } finally {
            await close(server);
            rmSync(ownerRoot, { recursive: true, force: true });
            rmSync(androidLease, { force: true });
            rmSync(iosLease, { force: true });
        }
    });

    it("supports physical lease TTL, heartbeat, prune, and expired foreign lease recovery", async () => {
        const ownerId = "1111aaaabbbbcccc";
        const foreignOwner = "2222ffffeeee0000";
        const serial = "10.10.0.8:5555";
        const expiredSerial = "10.10.0.9:5555";
        const staleSerial = "10.10.0.10:5555";
        const leaseDir = join(homedir(), ".ccc/devices/physical-leases/android-device/locks");
        const leasePath = (hardwareId: string) => join(leaseDir, `${encodeURIComponent(hardwareId)}.json`);
        const server = createDeviceBrokerServer({
            cwd: "/project/broker-physical-lease-ttl-test",
            host: "127.0.0.1",
            port: 0,
        });
        const baseUrl = await listen(server);
        const endpoint = `${baseUrl}/v1/owners/${ownerId}/rpc`;
        const headers = { "content-type": "application/json", "x-ccc-device-token": deviceBrokerOwnerToken(ownerId) };
        try {
            const claim = await fetch(endpoint, {
                method: "POST",
                headers,
                body: JSON.stringify({
                    method: "broker.lease.claim",
                    params: { backend: "android-device", hardwareId: serial, deviceId: "android-ttl", ttlMs: 60000 },
                }),
            });
            expect(claim.status).toBe(200);
            const claimPayload = await claim.json();
            expect(claimPayload).toEqual(expect.objectContaining({
                ok: true,
                result: expect.objectContaining({
                    created: true,
                    lease: expect.objectContaining({
                        hardwareId: serial,
                        ownerId,
                        ttlMs: 60000,
                        heartbeatAt: expect.any(String),
                        expiresAt: expect.any(String),
                    }),
                }),
            }));
            const firstExpires = Date.parse(claimPayload.result.lease.expiresAt);

            const heartbeat = await fetch(endpoint, {
                method: "POST",
                headers,
                body: JSON.stringify({
                    method: "broker.lease.heartbeat",
                    params: { backend: "android-device", hardwareId: serial, deviceId: "android-ttl", ttlMs: 120000 },
                }),
            });
            expect(heartbeat.status).toBe(200);
            const heartbeatPayload = await heartbeat.json();
            expect(heartbeatPayload).toEqual(expect.objectContaining({
                ok: true,
                result: expect.objectContaining({
                    heartbeat: true,
                    lease: expect.objectContaining({ ttlMs: 120000 }),
                }),
            }));
            expect(Date.parse(heartbeatPayload.result.lease.expiresAt)).toBeGreaterThan(firstExpires);

            mkdirSync(leaseDir, { recursive: true });
            writeFileSync(leasePath(staleSerial), JSON.stringify({
                backend: "android-device",
                hardwareId: staleSerial,
                ownerId,
                deviceId: "android-stale",
                claimedAt: "2000-01-01T00:00:00.000Z",
                updatedAt: "2000-01-01T00:00:00.000Z",
                heartbeatAt: "2000-01-01T00:00:00.000Z",
                ttlMs: 60000,
                expiresAt: "2000-01-01T00:01:00.000Z",
            }, null, 2));
            const prune = await fetch(endpoint, {
                method: "POST",
                headers,
                body: JSON.stringify({ method: "broker.lease.prune", params: { backend: "android-device" } }),
            });
            expect(prune.status).toBe(200);
            expect(await prune.json()).toEqual(expect.objectContaining({
                ok: true,
                result: expect.objectContaining({
                    pruned: [expect.objectContaining({ hardwareId: staleSerial, expired: true })],
                }),
            }));
            expect(existsSync(leasePath(staleSerial))).toBe(false);

            const sameOwnerExpired = "10.10.0.12:5555";
            writeFileSync(leasePath(sameOwnerExpired), JSON.stringify({
                backend: "android-device",
                hardwareId: sameOwnerExpired,
                ownerId,
                deviceId: "old-owner-device",
                claimedAt: "2000-01-01T00:00:00.000Z",
                updatedAt: "2000-01-01T00:00:00.000Z",
                heartbeatAt: "2000-01-01T00:00:00.000Z",
                ttlMs: 60000,
                expiresAt: "2000-01-01T00:01:00.000Z",
            }, null, 2));
            const sameOwnerRebound = await fetch(endpoint, {
                method: "POST",
                headers,
                body: JSON.stringify({
                    method: "broker.lease.claim",
                    params: { backend: "android-device", hardwareId: sameOwnerExpired, deviceId: "new-owner-device" },
                }),
            });
            expect(sameOwnerRebound.status).toBe(200);
            expect(await sameOwnerRebound.json()).toEqual(expect.objectContaining({
                ok: true,
                result: expect.objectContaining({
                    created: true,
                    lease: expect.objectContaining({ hardwareId: sameOwnerExpired, ownerId, deviceId: "new-owner-device" }),
                }),
            }));

            writeFileSync(leasePath(expiredSerial), JSON.stringify({
                backend: "android-device",
                hardwareId: expiredSerial,
                ownerId: foreignOwner,
                deviceId: "foreign-expired",
                claimedAt: "2000-01-01T00:00:00.000Z",
                updatedAt: "2000-01-01T00:00:00.000Z",
                ttlMs: 60000,
                expiresAt: "2000-01-01T00:01:00.000Z",
            }, null, 2));
            const recovered = await fetch(endpoint, {
                method: "POST",
                headers,
                body: JSON.stringify({
                    method: "broker.lease.claim",
                    params: { backend: "android-device", hardwareId: expiredSerial, deviceId: "android-recovered" },
                }),
            });
            expect(recovered.status).toBe(200);
            expect(await recovered.json()).toEqual(expect.objectContaining({
                ok: true,
                result: expect.objectContaining({
                    created: true,
                    lease: expect.objectContaining({ hardwareId: expiredSerial, ownerId, deviceId: "android-recovered" }),
                }),
            }));

            const activeForeign = "10.10.0.11:5555";
            writeFileSync(leasePath(activeForeign), JSON.stringify({
                backend: "android-device",
                hardwareId: activeForeign,
                ownerId: foreignOwner,
                deviceId: "foreign-active",
                claimedAt: new Date().toISOString(),
                updatedAt: new Date().toISOString(),
                ttlMs: 60000,
                expiresAt: new Date(Date.now() + 60000).toISOString(),
            }, null, 2));
            const conflict = await fetch(endpoint, {
                method: "POST",
                headers,
                body: JSON.stringify({
                    method: "broker.lease.claim",
                    params: { backend: "android-device", hardwareId: activeForeign, deviceId: "android-conflict" },
                }),
            });
            expect(conflict.status).toBe(409);
            expect(await conflict.json()).toEqual(expect.objectContaining({
                ok: false,
                error: "physical-lease-conflict",
                conflict: expect.objectContaining({ ownerId: foreignOwner }),
            }));

            const foreignHeartbeat = await fetch(endpoint, {
                method: "POST",
                headers,
                body: JSON.stringify({
                    method: "broker.lease.heartbeat",
                    params: { backend: "android-device", hardwareId: activeForeign },
                }),
            });
            expect(foreignHeartbeat.status).toBe(403);
            expect(await foreignHeartbeat.json()).toEqual(expect.objectContaining({
                ok: false,
                error: "physical-lease-owned-by-another-owner",
            }));
        } finally {
            await close(server);
            for (const hardwareId of [serial, expiredSerial, staleSerial, "10.10.0.11:5555", "10.10.0.12:5555"]) {
                rmSync(leasePath(hardwareId), { force: true });
            }
        }
    });

    it("reports Apple trust and network-pairing diagnostics through broker RPC", async () => {
        const ownerId = "aaaabbbbccccdddd";
        const commandRunner = vi.fn((command) => {
            if (command.provider === "xcrun" && command.args?.join(" ") === "xctrace list devices") {
                return { mode: "exec", provider: "xcrun", executable: command.executable, args: command.args, status: 0, stdout: "== Devices ==\nTrusted USB iPhone (17.5) (00008110-001C195E0E91801E)\nNetwork Named USB iPhone (17.5) (00008111-001C195E0E91801F)\nNetwork iPhone (17.5) (00008120-00AA00BB00CC00DD) (Network)\nUnavailable iPhone (17.5) (00008130-00AA00BB00CC00EE) (Unavailable)\n", stderr: "" };
            }
            return { mode: "exec", provider: command.provider, executable: command.executable, args: command.args, status: 1, stdout: "", stderr: "unexpected command" };
        });
        const server = createDeviceBrokerServer({
            cwd: "/project/broker-apple-trust-test",
            host: "127.0.0.1",
            port: 0,
            providerPaths: { xcrun: "/fake/xcrun" },
            commandRunner,
        });
        const baseUrl = await listen(server);
        const endpoint = `${baseUrl}/v1/owners/${ownerId}/rpc`;
        const headers = { "content-type": "application/json", "x-ccc-device-token": deviceBrokerOwnerToken(ownerId) };
        try {
            const status = await fetch(endpoint, {
                method: "POST",
                headers,
                body: JSON.stringify({ method: "broker.apple.trust", params: { action: "status", backend: "ios-device", udid: "00008120-00AA00BB00CC00DD" } }),
            });
            expect(status.status).toBe(200);
            expect(await status.json()).toEqual(expect.objectContaining({
                ok: true,
                result: expect.objectContaining({
                    readyToAttach: true,
                    networkVisible: true,
                    manualRequired: false,
                    trustState: "visible-to-xctrace",
                    safety: expect.objectContaining({ bypassesTrustPrompt: false, erasesDevice: false }),
                }),
            }));

            const usbNamedNetworkConnect = await fetch(endpoint, {
                method: "POST",
                headers,
                body: JSON.stringify({ method: "broker.apple.trust", params: { action: "connect", backend: "ios-device", udid: "00008111-001C195E0E91801F" } }),
            });
            expect(usbNamedNetworkConnect.status).toBe(409);
            expect(await usbNamedNetworkConnect.json()).toEqual(expect.objectContaining({
                ok: false,
                error: "ios-apple-pairing-manual-required",
                result: expect.objectContaining({
                    networkVisible: false,
                    selected: expect.objectContaining({ name: "Network Named USB iPhone", connection: "usb" }),
                }),
            }));

            const pair = await fetch(endpoint, {
                method: "POST",
                headers,
                body: JSON.stringify({ method: "broker.apple.trust", params: { action: "pair", backend: "ios-device", udid: "00008110-001C195E0E91801E" } }),
            });
            expect(pair.status).toBe(409);
            expect(await pair.json()).toEqual(expect.objectContaining({
                ok: false,
                error: "ios-apple-pairing-manual-required",
                result: expect.objectContaining({
                    manualRequired: true,
                    networkVisible: false,
                    manualSteps: expect.arrayContaining([expect.stringContaining("Trust This Computer")]),
                }),
            }));

            const unavailable = await fetch(endpoint, {
                method: "POST",
                headers,
                body: JSON.stringify({ method: "broker.apple.trust", params: { action: "status", backend: "ios-device", udid: "00008130-00AA00BB00CC00EE" } }),
            });
            expect(unavailable.status).toBe(200);
            expect(await unavailable.json()).toEqual(expect.objectContaining({
                ok: true,
                result: expect.objectContaining({
                    readyToAttach: false,
                    manualRequired: true,
                    trustState: "visible-unavailable",
                }),
            }));

            const missing = await fetch(endpoint, {
                method: "POST",
                headers,
                body: JSON.stringify({ method: "broker.apple.trust", params: { action: "status", backend: "ios-device", udid: "MISSING-UDID" } }),
            });
            expect(missing.status).toBe(200);
            expect(await missing.json()).toEqual(expect.objectContaining({
                ok: true,
                result: expect.objectContaining({
                    readyToAttach: false,
                    visible: false,
                    trustState: "not-visible",
                    manualRequired: true,
                }),
            }));

            const wifiAttachForUsbNamedNetwork = await fetch(endpoint, {
                method: "POST",
                headers,
                body: JSON.stringify({
                    method: "broker.physical.attach",
                    params: { backend: "ios-device", deviceId: "ios-network-named-usb", name: "Network Named USB iPhone", connection: "wifi", udid: "00008111-001C195E0E91801F", host: "named-usb.local" },
                }),
            });
            expect(wifiAttachForUsbNamedNetwork.status).toBe(409);
            expect(await wifiAttachForUsbNamedNetwork.json()).toEqual(expect.objectContaining({
                ok: false,
                error: "ios-wifi-device-not-network-visible",
                diagnostic: expect.objectContaining({
                    networkVisible: false,
                    selected: expect.objectContaining({ connection: "usb" }),
                }),
            }));
        } finally {
            await close(server);
        }
    });

    it("reports missing xcrun for broker Apple trust diagnostics", async () => {
        const ownerId = "ccccddddeeeeffff";
        const commandRunner = vi.fn((command) => ({ mode: "exec", provider: command.provider, executable: command.executable, args: command.args, status: null, stdout: "", stderr: "", error: "executable-not-found" }));
        const server = createDeviceBrokerServer({
            cwd: "/project/broker-apple-missing-xcrun-test",
            host: "127.0.0.1",
            port: 0,
            commandRunner,
        });
        const baseUrl = await listen(server);
        try {
            const response = await fetch(`${baseUrl}/v1/owners/${ownerId}/rpc`, {
                method: "POST",
                headers: { "content-type": "application/json", "x-ccc-device-token": deviceBrokerOwnerToken(ownerId) },
                body: JSON.stringify({ method: "broker.apple.trust", params: { action: "status", backend: "ios-device" } }),
            });
            expect(response.status).toBe(502);
            expect(await response.json()).toEqual(expect.objectContaining({
                ok: false,
                error: "ios-wireless-missing-xcrun",
                result: expect.objectContaining({
                    manualRequired: true,
                    safety: expect.objectContaining({ bypassesTrustPrompt: false }),
                }),
            }));
        } finally {
            await close(server);
        }
    });

    it("cleans Android broker leases on adb connect failure and rejects non-network iOS Wi-Fi attach", async () => {
        const ownerId = "cccceeeeffff0000";
        const ownerRoot = join(homedir(), ".ccc/devices/owners", ownerId);
        const androidLease = join(homedir(), ".ccc/devices/physical-leases/android-device/locks", `${encodeURIComponent("192.168.1.81:5555")}.json`);
        const commandRunner = vi.fn((command) => {
            if (command.provider === "adb" && command.args?.[0] === "connect") {
                return { mode: "exec", provider: "adb", executable: command.executable, args: command.args, status: 1, stdout: "", stderr: "failed to connect" };
            }
            if (command.provider === "xcrun") {
                return { mode: "exec", provider: "xcrun", executable: command.executable, args: command.args, status: 0, stdout: "== Devices ==\nUSB iPhone (17.5) (00008110-001C195E0E91801E)\n", stderr: "" };
            }
            return { mode: "exec", provider: command.provider, executable: command.executable, args: command.args, status: 0, stdout: "", stderr: "" };
        });
        const server = createDeviceBrokerServer({
            cwd: "/project/broker-physical-failure-test",
            host: "127.0.0.1",
            port: 0,
            providerPaths: { adb: "/fake/adb", xcrun: "/fake/xcrun" },
            commandRunner,
        });
        const baseUrl = await listen(server);
        const endpoint = `${baseUrl}/v1/owners/${ownerId}/rpc`;
        const headers = { "content-type": "application/json", "x-ccc-device-token": deviceBrokerOwnerToken(ownerId) };
        try {
            const androidAttach = await fetch(endpoint, {
                method: "POST",
                headers,
                body: JSON.stringify({
                    method: "broker.physical.attach",
                    params: { backend: "android-device", deviceId: "android-fail", connection: "wifi", host: "192.168.1.81" },
                }),
            });
            expect(androidAttach.status).toBe(502);
            expect(await androidAttach.json()).toEqual(expect.objectContaining({ ok: false, error: "adb-connect-failed" }));
            expect(existsSync(androidLease)).toBe(false);

            const iosAttach = await fetch(endpoint, {
                method: "POST",
                headers,
                body: JSON.stringify({
                    method: "broker.physical.attach",
                    params: { backend: "ios-device", deviceId: "ios-usb-as-wifi", connection: "wifi", udid: "00008110-001C195E0E91801E" },
                }),
            });
            expect(iosAttach.status).toBe(409);
            expect(await iosAttach.json()).toEqual(expect.objectContaining({ ok: false, error: "ios-wifi-device-not-network-visible" }));
        } finally {
            await close(server);
            rmSync(ownerRoot, { recursive: true, force: true });
            rmSync(androidLease, { force: true });
        }
    });

    it("releases physical leases when attached device owner state cannot be written", async () => {
        const ownerId = "ddddffff00001111";
        const ownerRoot = join(homedir(), ".ccc/devices/owners", ownerId);
        const androidLease = join(homedir(), ".ccc/devices/physical-leases/android-device/locks", `${encodeURIComponent("192.168.1.82:5555")}.json`);
        const iosLease = join(homedir(), ".ccc/devices/physical-leases/ios-device/locks", `${encodeURIComponent("00008140-00AA00BB00CC00FF")}.json`);
        const commandRunner = vi.fn((command) => {
            if (command.provider === "adb" && command.args?.[0] === "connect") {
                return { mode: "exec", provider: "adb", executable: command.executable, args: command.args, status: 0, stdout: `connected to ${command.args[1]}`, stderr: "" };
            }
            if (command.provider === "adb" && command.args?.join(" ") === "devices -l") {
                return { mode: "exec", provider: "adb", executable: command.executable, args: command.args, status: 0, stdout: "List of devices attached\n192.168.1.82:5555 device product:pixel model:Pixel_8\n", stderr: "" };
            }
            if (command.provider === "xcrun") {
                return { mode: "exec", provider: "xcrun", executable: command.executable, args: command.args, status: 0, stdout: "== Devices ==\nNetwork iPhone (17.5) (00008140-00AA00BB00CC00FF) (Network)\n", stderr: "" };
            }
            return { mode: "exec", provider: command.provider, executable: command.executable, args: command.args, status: 1, stdout: "", stderr: "unexpected command" };
        });
        const server = createDeviceBrokerServer({
            cwd: "/project/broker-physical-write-failure-test",
            host: "127.0.0.1",
            port: 0,
            providerPaths: { adb: "/fake/adb", xcrun: "/fake/xcrun" },
            commandRunner,
        });
        const baseUrl = await listen(server);
        const endpoint = `${baseUrl}/v1/owners/${ownerId}/rpc`;
        const headers = { "content-type": "application/json", "x-ccc-device-token": deviceBrokerOwnerToken(ownerId) };
        try {
            mkdirSync(ownerRoot, { recursive: true });
            writeFileSync(join(ownerRoot, "android-device"), "not-a-directory");
            const androidAttach = await fetch(endpoint, {
                method: "POST",
                headers,
                body: JSON.stringify({
                    method: "broker.physical.attach",
                    params: { backend: "android-device", deviceId: "android-write-fails", connection: "wifi", host: "192.168.1.82" },
                }),
            });
            expect(androidAttach.status).toBe(500);
            expect(await androidAttach.json()).toEqual(expect.objectContaining({ ok: false, error: "owner-state-write-failed" }));
            expect(existsSync(androidLease)).toBe(false);

            rmSync(join(ownerRoot, "android-device"), { force: true });
            writeFileSync(join(ownerRoot, "ios-device"), "not-a-directory");
            const iosAttach = await fetch(endpoint, {
                method: "POST",
                headers,
                body: JSON.stringify({
                    method: "broker.physical.attach",
                    params: { backend: "ios-device", deviceId: "ios-write-fails", udid: "00008140-00AA00BB00CC00FF" },
                }),
            });
            expect(iosAttach.status).toBe(500);
            expect(await iosAttach.json()).toEqual(expect.objectContaining({ ok: false, error: "owner-state-write-failed" }));
            expect(existsSync(iosLease)).toBe(false);
        } finally {
            await close(server);
            rmSync(ownerRoot, { recursive: true, force: true });
            rmSync(androidLease, { force: true });
            rmSync(iosLease, { force: true });
        }
    });

    it("formats broker status and routes through ccc devices broker status", () => {
        const direct = formatDeviceBrokerStatus({ cwd: "/project/broker-cli-test" });
        expect(direct).toContain("=== CCC Device Broker ===");
        expect(direct).toContain("mode: host-broker-daemon");
        expect(direct).toContain("explicit-mcp-autolaunch-compatible");

        const log = vi.spyOn(console, "log").mockImplementation(() => undefined);
        const exitCode = deviceBrokerCli(["status"], "/project/broker-cli-test");
        expect(exitCode).toBe(0);
        expect(log).toHaveBeenCalledWith(expect.stringContaining("=== CCC Device Broker ==="));

        log.mockClear();
        const routedExitCode = devicesCli(["broker", "status"], "/project/broker-cli-test");
        expect(routedExitCode).toBe(0);
        expect(log).toHaveBeenCalledWith(expect.stringContaining("mode: host-broker-daemon"));

        log.mockClear();
        const profileCwd = "/project/broker-cli-profile-test";
        const profiledExitCode = devicesCli(["broker", "status"], profileCwd, "work");
        expect(profiledExitCode).toBe(0);
        expect(log).toHaveBeenCalledWith(expect.stringContaining(`owner: ${deviceLabOwnerId(profileCwd, "work")}`));
        expect(log).not.toHaveBeenCalledWith(expect.stringContaining(`owner: ${deviceLabOwnerId(profileCwd)}`));
    });

    it("parses and starts the broker serve CLI route through an injectable server", () => {
        expect(parseBrokerServeArgs(["--host", "0.0.0.0", "--port", "19001"])).toEqual({
            host: "0.0.0.0",
            port: 19001,
        });
        expect(parseBrokerServeArgs(["--port", "not-a-number"])).toEqual({
            host: "127.0.0.1",
            port: 17373,
        });

        const listen = vi.fn((_port: number, _host: string, callback: () => void) => {
            callback();
            return undefined;
        });
        const log = vi.spyOn(console, "log").mockImplementation(() => undefined);
        const factory = vi.fn(() => ({ listen }) as unknown as ReturnType<typeof createDeviceBrokerServer>);

        const exitCode = startDeviceBrokerServe(["--host", "0.0.0.0", "--port", "19001"], "/project/broker-serve-test", factory);

        expect(exitCode).toBe(0);
        expect(factory).toHaveBeenCalledWith(expect.objectContaining({
            cwd: "/project/broker-serve-test",
            host: "0.0.0.0",
            port: 19001,
        }));
        expect(listen).toHaveBeenCalledWith(19001, "0.0.0.0", expect.any(Function));
        expect(log).toHaveBeenCalledWith("ccc-device-broker listening on http://0.0.0.0:19001");
    });

    it("plans broker service actions for Linux user systemd without side effects in dry-run mode", () => {
        const result = deviceBrokerService("install", {
            cwd: "/project/broker-service-linux-test",
            host: "127.0.0.1",
            port: 19002,
            platform: "linux",
            cliPath: "/opt/ccc/dist/index.js",
            providerPaths: { systemctl: "/usr/bin/systemctl" },
            dryRun: true,
        });

        expect(result.ok).toBe(true);
        expect(result.service.manager).toBe("systemd-user");
        expect(result.service.definitionPath).toContain(".config/systemd/user/ccc-device-broker.service");
        expect(result.service.command).toEqual([
            process.execPath,
            "/opt/ccc/dist/index.js",
            "devices",
            "broker",
            "serve",
            "--host",
            "127.0.0.1",
            "--port",
            "19002",
        ]);
        expect(result.service.commands.map((command) => command.args)).toEqual([
            ["--user", "daemon-reload"],
            ["--user", "enable", "ccc-device-broker.service"],
        ]);
        expect(existsSync(result.service.definitionPath || "")).toBe(false);
    });

    it("installs and uninstalls Linux broker service definitions through injected systemd commands", () => {
        const commandRunner = vi.fn(() => ({ mode: "exec", provider: "systemctl", executable: "/usr/bin/systemctl", args: [], status: 0, stdout: "", stderr: "" }));
        const install = deviceBrokerService("install", {
            cwd: "/project/broker-service-install-test",
            platform: "linux",
            cliPath: "/opt/ccc/dist/index.js",
            providerPaths: { systemctl: "/usr/bin/systemctl" },
            commandRunner,
        });

        expect(install.ok).toBe(true);
        expect(install.installed).toBe(true);
        expect(install.serviceOwner).toEqual(expect.objectContaining({ ownerId: install.ownerId }));
        expect(commandRunner).toHaveBeenCalledTimes(2);
        const definitionPath = install.service.definitionPath || "";
        expect(readFileSync(definitionPath, "utf8")).toContain("ExecStart=");
        expect(readFileSync(definitionPath, "utf8")).toContain("/opt/ccc/dist/index.js");
        expect(existsSync(join(homedir(), ".ccc/devices/broker/logs"))).toBe(true);

        commandRunner.mockClear();
        const uninstall = deviceBrokerService("uninstall", {
            cwd: "/project/broker-service-install-test",
            platform: "linux",
            providerPaths: { systemctl: "/usr/bin/systemctl" },
            commandRunner,
        });

        expect(uninstall.ok).toBe(true);
        expect(uninstall.installed).toBe(false);
        expect(uninstall.serviceOwner).toBeNull();
        expect(existsSync(definitionPath)).toBe(false);
        expect(commandRunner).toHaveBeenCalledTimes(2);
    });

    it("keeps service ownership isolated and preserves definitions when uninstall commands fail", () => {
        const commandRunner = vi.fn(() => ({ mode: "exec", provider: "systemctl", executable: "/usr/bin/systemctl", args: [], status: 0, stdout: "", stderr: "" }));
        const install = deviceBrokerService("install", {
            cwd: "/project/broker-service-owner-a",
            platform: "linux",
            providerPaths: { systemctl: "/usr/bin/systemctl" },
            commandRunner,
            ownerId: "aaaaaaaaaaaaaaaa",
        });
        expect(install.ok).toBe(true);
        const definitionPath = install.service.definitionPath || "";

        const foreignStart = deviceBrokerService("start", {
            cwd: "/project/broker-service-owner-b",
            platform: "linux",
            providerPaths: { systemctl: "/usr/bin/systemctl" },
            commandRunner,
            ownerId: "bbbbbbbbbbbbbbbb",
        });
        expect(foreignStart.ok).toBe(false);
        expect(foreignStart.error).toBe("service-manager-owned-by-another-owner");
        expect(foreignStart.serviceOwner).toEqual(expect.objectContaining({ ownerId: "aaaaaaaaaaaaaaaa" }));

        commandRunner.mockImplementationOnce(() => ({ mode: "exec", provider: "systemctl", executable: "/usr/bin/systemctl", args: [], status: 1, stdout: "", stderr: "failed" }));
        const failedUninstall = deviceBrokerService("uninstall", {
            cwd: "/project/broker-service-owner-a",
            platform: "linux",
            providerPaths: { systemctl: "/usr/bin/systemctl" },
            commandRunner,
            ownerId: "aaaaaaaaaaaaaaaa",
        });
        expect(failedUninstall.ok).toBe(false);
        expect(failedUninstall.error).toBe("service-manager-command-failed");
        expect(existsSync(definitionPath)).toBe(true);
        expect(failedUninstall.serviceOwner).toEqual(expect.objectContaining({ ownerId: "aaaaaaaaaaaaaaaa" }));
    });

    it("plans macOS launchd and Windows scheduled-task broker service actions", () => {
        const mac = deviceBrokerService("start", {
            cwd: "/project/broker-service-macos-test",
            platform: "darwin",
            cliPath: "/opt/ccc/dist/index.js",
            providerPaths: { launchctl: "/bin/launchctl" },
            dryRun: true,
        });
        expect(mac.ok).toBe(true);
        expect(mac.service.manager).toBe("launchd-user");
        expect(mac.service.definitionPath).toContain("Library/LaunchAgents/com.ccc.device-broker.plist");
        expect(mac.service.commands[0].args).toEqual(["kickstart", "-k", expect.stringContaining("/com.ccc.device-broker")]);

        const win = deviceBrokerService("install", {
            cwd: "C:\\project\\broker-service-windows-test",
            platform: "win32",
            cliPath: "C:\\Program Files\\CCC\\dist\\index.js",
            providerPaths: { "powershell.exe": "powershell.exe" },
            dryRun: true,
        });
        expect(win.ok).toBe(true);
        expect(win.service.manager).toBe("scheduled-task");
        expect(win.service.definitionPath).toBeNull();
        const script = win.service.commands[0].args?.join(" ") || "";
        expect(script).toContain("Register-ScheduledTask");
        expect(script).toContain("CCC Device Broker");
        expect(script).toContain('"C:\\Program Files\\CCC\\dist\\index.js"');
    });

    it("reports unsupported service-manager diagnostics and formats CLI output", () => {
        const unsupported = deviceBrokerService("status", {
            cwd: "/project/broker-service-unsupported-test",
            platform: "freebsd",
        });
        expect(unsupported.ok).toBe(false);
        expect(unsupported.error).toBe("service-manager-unsupported");
        expect(formatDeviceBrokerService(unsupported)).toContain("unsupported host platform");

        expect(parseBrokerServiceArgs(["install", "--dry-run", "--host", "0.0.0.0", "--port", "19003"])).toEqual({
            action: "install",
            host: "0.0.0.0",
            port: 19003,
            dryRun: true,
        });
    });

    it("rejects unknown broker CLI subcommands", () => {
        const error = vi.spyOn(console, "error").mockImplementation(() => undefined);
        expect(deviceBrokerCli(["unknown"], "/project/broker-cli-test")).toBe(1);
        expect(error).toHaveBeenCalledWith(expect.stringContaining("Usage: ccc devices broker"));
    });
});
