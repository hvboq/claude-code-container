import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { evaluateDestructivePolicy } from "../../device-lab-mcp/src/policy/destructive.mjs";
import {
    cleanupDeviceLabMcpTestContext,
    createDeviceLabMcpTestContext,
    TIMEOUT,
    type DeviceLabMcpTestContext,
} from "./helpers/device-lab-mcp-fixture.js";

function textPayload(result: Awaited<ReturnType<DeviceLabMcpTestContext["client"]["callTool"]>>) {
    return (result.content as Array<{ text?: string }>)[0].text ?? "";
}

function jsonPayload(result: Awaited<ReturnType<DeviceLabMcpTestContext["client"]["callTool"]>>) {
    return JSON.parse(textPayload(result));
}

describe("device-lab destructive action policy", () => {
    let context: DeviceLabMcpTestContext;
    let client: DeviceLabMcpTestContext["client"];

    beforeAll(async () => {
        context = await createDeviceLabMcpTestContext();
        client = context.client;
    }, TIMEOUT);

    afterAll(async () => {
        await cleanupDeviceLabMcpTestContext(context);
    }, TIMEOUT);

    it("classifies direct and broker-routed destructive actions", () => {
        expect(evaluateDestructivePolicy("device_delete", { deleteAvd: true })).toEqual(expect.objectContaining({
            ok: false,
            actions: ["delete-avd"],
            confirmationField: "confirmDestructive",
        }));
        expect(evaluateDestructivePolicy("device_delete", { deleteAvd: true, confirmDestructive: true })).toEqual(expect.objectContaining({
            ok: true,
            destructive: true,
            actions: ["delete-avd"],
        }));
        expect(evaluateDestructivePolicy("device_status", { deviceId: "safe" })).toEqual({
            ok: true,
            destructive: false,
            actions: [],
        });
        expect(evaluateDestructivePolicy("device_broker_appium", {
            action: "request",
            method: "POST",
            path: "/execute/sync",
            body: { script: "mobile: shell", args: [{ command: "pm", args: ["clear", "com.example"] }] },
        })).toEqual(expect.objectContaining({
            ok: false,
            actions: ["app-data-clear"],
        }));
        expect(evaluateDestructivePolicy("device_broker_appium", {
            action: "request",
            method: "POST",
            path: "/execute/sync",
            body: { script: "mobile: shell", args: [{ command: "am", args: ["broadcast", "-a", "android.intent.action.AIRPLANE_MODE", "--ez", "state", "true"] }] },
        })).toEqual(expect.objectContaining({
            ok: false,
            actions: ["device-network-change"],
        }));
    });

    it("exposes confirmDestructive in affected tool schemas", { timeout: TIMEOUT }, async () => {
        const result = await client.listTools();
        for (const name of [
            "device_delete",
            "device_snapshot_restore",
            "device_snapshot_delete",
            "device_reset",
            "device_broker_command",
            "device_broker_appium",
            "mobile_uninstall_app",
            "mobile_clear_app_data",
            "mobile_set_battery",
            "mobile_set_network",
            "mobile_toggle_airplane_mode",
        ]) {
            const tool = result.tools.find((item) => item.name === name);
            expect(tool?.inputSchema).toEqual(expect.objectContaining({
                properties: expect.objectContaining({
                    confirmDestructive: expect.objectContaining({ type: "boolean" }),
                }),
            }));
        }
    });

    it("denies destructive direct tools before backend routing unless confirmed", { timeout: TIMEOUT }, async () => {
        const denied = await client.callTool({
            name: "device_snapshot_delete",
            arguments: { deviceId: "missing-macos", snapshotName: "before-test" },
        });
        expect(denied.isError).toBe(true);
        expect(jsonPayload(denied)).toEqual(expect.objectContaining({
            ok: false,
            policy: expect.objectContaining({
                error: "destructive-action-confirmation-required",
                confirmationField: "confirmDestructive",
                actions: ["snapshot-delete"],
            }),
        }));

        const confirmed = await client.callTool({
            name: "device_snapshot_delete",
            arguments: { deviceId: "missing-macos", snapshotName: "before-test", confirmDestructive: true },
        });
        expect(confirmed.isError).toBe(true);
        expect(textPayload(confirmed)).not.toContain("destructive-action-confirmation-required");
    });

    it("denies destructive broker calls before broker routing unless confirmed", { timeout: TIMEOUT }, async () => {
        const deniedCommand = await client.callTool({
            name: "device_broker_command",
            arguments: {
                action: "invoke",
                backend: "windows-sandbox",
                command: "device_delete",
                deviceId: "win-force-delete",
                force: true,
                hostCandidates: ["127.0.0.1"],
                port: 9,
                timeoutMs: 50,
            },
        });
        expect(deniedCommand.isError).toBe(true);
        expect(jsonPayload(deniedCommand).policy).toEqual(expect.objectContaining({
            error: "destructive-action-confirmation-required",
            actions: ["broker-force-delete"],
        }));

        const confirmedCommand = await client.callTool({
            name: "device_broker_command",
            arguments: {
                action: "invoke",
                backend: "windows-sandbox",
                command: "device_delete",
                deviceId: "win-force-delete",
                force: true,
                confirmDestructive: true,
                hostCandidates: ["127.0.0.1"],
                port: 9,
                timeoutMs: 50,
            },
        });
        expect(confirmedCommand.isError).not.toBe(true);
        expect(jsonPayload(confirmedCommand)).toEqual(expect.objectContaining({
            ok: false,
            error: "broker-rpc-unavailable",
        }));

        const deniedAppium = await client.callTool({
            name: "device_broker_appium",
            arguments: {
                action: "request",
                backend: "android-emulator",
                deviceId: "android-owned",
                method: "POST",
                path: "/appium/device/remove_app",
                body: { appId: "com.example" },
                hostCandidates: ["127.0.0.1"],
                port: 9,
                timeoutMs: 50,
            },
        });
        expect(deniedAppium.isError).toBe(true);
        expect(jsonPayload(deniedAppium).policy).toEqual(expect.objectContaining({
            error: "destructive-action-confirmation-required",
            actions: ["app-uninstall"],
        }));

        const confirmedAppium = await client.callTool({
            name: "device_broker_appium",
            arguments: {
                action: "request",
                backend: "android-emulator",
                deviceId: "android-owned",
                method: "POST",
                path: "/appium/device/remove_app",
                body: { appId: "com.example" },
                confirmDestructive: true,
                hostCandidates: ["127.0.0.1"],
                port: 9,
                timeoutMs: 50,
            },
        });
        expect(confirmedAppium.isError).not.toBe(true);
        expect(jsonPayload(confirmedAppium)).toEqual(expect.objectContaining({
            ok: false,
            error: "broker-rpc-unavailable",
        }));
    });

    it("does not gate non-destructive status tools", { timeout: TIMEOUT }, async () => {
        const list = await client.callTool({ name: "device_list", arguments: {} });
        expect(list.isError).not.toBe(true);
        expect(jsonPayload(list)).toEqual(expect.objectContaining({
            ownerId: expect.any(String),
            devices: expect.any(Array),
        }));

        const brokerPlan = await client.callTool({
            name: "device_broker_command",
            arguments: {
                action: "plan",
                backend: "windows-sandbox",
                command: "device_delete",
                deviceId: "win-metadata-delete",
                force: true,
                hostCandidates: ["127.0.0.1"],
                port: 9,
                timeoutMs: 50,
            },
        });
        expect(brokerPlan.isError).not.toBe(true);
        expect(jsonPayload(brokerPlan)).toEqual(expect.objectContaining({
            ok: false,
            error: "broker-rpc-unavailable",
        }));
    });

    it("enforces destructive policy inside mobile_run_flow steps", { timeout: TIMEOUT }, async () => {
        const denied = await client.callTool({
            name: "mobile_run_flow",
            arguments: {
                steps: [
                    {
                        tool: "mobile_clear_app_data",
                        arguments: { deviceId: "android-flow-owned", packageName: "com.example.flow" },
                    },
                ],
            },
        });
        expect(denied.isError).not.toBe(true);
        expect(jsonPayload(denied)).toEqual(expect.objectContaining({
            ok: false,
            stoppedAt: 0,
            results: [
                expect.objectContaining({
                    tool: "mobile_clear_app_data",
                    isError: true,
                    content: [
                        expect.objectContaining({
                            value: expect.objectContaining({
                                policy: expect.objectContaining({
                                    error: "destructive-action-confirmation-required",
                                    actions: ["app-data-clear"],
                                }),
                            }),
                        }),
                    ],
                }),
            ],
        }));

        const confirmed = await client.callTool({
            name: "mobile_run_flow",
            arguments: {
                steps: [
                    {
                        tool: "mobile_clear_app_data",
                        arguments: { deviceId: "android-flow-owned", packageName: "com.example.flow", confirmDestructive: true },
                    },
                ],
            },
        });
        expect(confirmed.isError).not.toBe(true);
        const payload = jsonPayload(confirmed);
        expect(payload.ok).toBe(false);
        expect(JSON.stringify(payload)).not.toContain("destructive-action-confirmation-required");
    });
});
