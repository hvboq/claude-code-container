import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
    cleanupDeviceLabMcpTestContext,
    createDeviceLabMcpTestContext,
    TIMEOUT,
    type DeviceLabMcpTestContext,
} from "./helpers/device-lab-mcp-fixture.js";

describe("device-lab MCP foundation and definitions", () => {
    let context: DeviceLabMcpTestContext;
    let client: DeviceLabMcpTestContext["client"];

    beforeAll(async () => {
        context = await createDeviceLabMcpTestContext();
        client = context.client;
    }, TIMEOUT);

    afterAll(async () => {
        await cleanupDeviceLabMcpTestContext(context);
    }, TIMEOUT);

    it("lists foundation device-lab and current display tools", { timeout: TIMEOUT }, async () => {
        const result = await client.listTools();
        const names = result.tools.map((tool) => tool.name);

        expect(names).toContain("device_backends");
        expect(names).toContain("device_broker_status");
        expect(names).toContain("device_broker_shutdown");
        expect(names).toContain("device_broker_service");
        expect(names).toContain("device_broker_rpc");
        expect(names).toContain("device_broker_lease");
        expect(names).toContain("device_broker_attach");
        expect(names).toContain("device_broker_apple");
        expect(names).toContain("device_broker_command");
        expect(names).toContain("device_broker_appium");
        expect(names).toContain("device_list");
        expect(names).toContain("device_inventory");
        expect(names).toContain("device_wireless");
        expect(names).toContain("display_current");
        expect(names).toContain("display_screenshot");
        expect(names).toContain("display_click");
        expect(names).toContain("display_double_click");
        expect(names).toContain("display_key");
        expect(names).toContain("display_type");
        expect(names).toContain("display_scroll");
        expect(names).toContain("display_cursor_position");
        expect(names).toContain("device_create");
        expect(names).toContain("device_attach");
        expect(names).toContain("device_detach");
        expect(names).toContain("device_delete");
        expect(names).toContain("device_start");
        expect(names).toContain("device_stop");
        expect(names).toContain("device_status");
        expect(names).toContain("device_exec");
        expect(names).toContain("device_screenshot");
        expect(names).toContain("device_click");
        expect(names).toContain("device_double_click");
        expect(names).toContain("device_key");
        expect(names).toContain("device_type");
        expect(names).toContain("device_scroll");
        expect(names).toContain("device_cursor_position");
        expect(names).toContain("device_window_list");
        expect(names).toContain("device_accessibility_snapshot");
        expect(names).toContain("device_image_create");
        expect(names).toContain("device_image_clone");
        expect(names).toContain("device_base_image_create");
        expect(names).toContain("device_base_image_clone");
        expect(names).toContain("device_snapshot_create");
        expect(names).toContain("device_snapshot_restore");
        expect(names).toContain("device_snapshot_delete");
        expect(names).toContain("device_record_video_start");
        expect(names).toContain("device_record_video_stop");
        expect(names).toContain("device_record_video_status");
        expect(names).toContain("device_upload");
        expect(names).toContain("device_download");
        expect(names).toContain("device_reset");
        expect(names).toContain("device_install_app");
        expect(names).toContain("device_launch_app");
        expect(names).toContain("mobile_session_status");
        expect(names).toContain("mobile_dump_ui");
        expect(names).toContain("mobile_tap");
        expect(names).toContain("mobile_double_tap");
        expect(names).toContain("mobile_long_press");
        expect(names).toContain("mobile_swipe");
        expect(names).toContain("mobile_drag");
        expect(names).toContain("mobile_type_text");
        expect(names).toContain("mobile_key");
        expect(names).toContain("mobile_home");
        expect(names).toContain("mobile_back");
        expect(names).toContain("mobile_forward");
        expect(names).toContain("mobile_recents");
        expect(names).toContain("mobile_power");
        expect(names).toContain("mobile_lock");
        expect(names).toContain("mobile_unlock");
        expect(names).toContain("mobile_rotate_left");
        expect(names).toContain("mobile_rotate_right");
        expect(names).toContain("mobile_set_orientation");
        expect(names).toContain("mobile_open_url");
        expect(names).toContain("mobile_install_app");
        expect(names).toContain("mobile_launch_app");
        expect(names).toContain("mobile_uninstall_app");
        expect(names).toContain("mobile_stop_app");
        expect(names).toContain("mobile_clear_app_data");
        expect(names).toContain("mobile_grant_permission");
        expect(names).toContain("mobile_revoke_permission");
        expect(names).toContain("mobile_set_location");
        expect(names).toContain("mobile_set_battery");
        expect(names).toContain("mobile_set_network");
        expect(names).toContain("mobile_toggle_airplane_mode");
        expect(names).toContain("mobile_set_clipboard");
        expect(names).toContain("mobile_get_clipboard");
        expect(names).toContain("mobile_wait_for_text");
        expect(names).toContain("mobile_wait_for_app");
        expect(names).toContain("mobile_screenshot");
        expect(names).toContain("mobile_run_flow");
        expect(names).toContain("device_run_flow");
        const deviceRunFlowTool = result.tools.find((tool) => tool.name === "device_run_flow");
        expect(deviceRunFlowTool?.inputSchema).toEqual(expect.objectContaining({
            required: ["steps"],
            properties: expect.objectContaining({
                stopOnError: expect.objectContaining({ type: "boolean" }),
                steps: expect.objectContaining({ type: "array", maxItems: 50 }),
            }),
        }));
        const wirelessTool = result.tools.find((tool) => tool.name === "device_wireless");
        expect(wirelessTool?.inputSchema).toEqual(expect.objectContaining({
            required: ["backend"],
            properties: expect.objectContaining({
                backend: expect.objectContaining({ enum: ["android-device", "ios-device"] }),
                action: expect.objectContaining({ enum: ["status", "usb-tcpip", "pair", "connect"] }),
                pairingCode: expect.objectContaining({ type: "string" }),
                timeoutMs: expect.objectContaining({ maximum: 30000 }),
            }),
        }));
        const brokerTool = result.tools.find((tool) => tool.name === "device_broker_status");
        expect(brokerTool?.inputSchema).toEqual(expect.objectContaining({
            properties: expect.objectContaining({
                hostCandidates: expect.objectContaining({ maxItems: 8 }),
                timeoutMs: expect.objectContaining({ maximum: 2000 }),
                autolaunch: expect.objectContaining({ type: "boolean" }),
                launchTimeoutMs: expect.objectContaining({ maximum: 5000 }),
            }),
        }));
        const brokerShutdownTool = result.tools.find((tool) => tool.name === "device_broker_shutdown");
        expect(brokerShutdownTool?.inputSchema).toEqual(expect.objectContaining({
            properties: expect.objectContaining({ force: expect.objectContaining({ type: "boolean" }) }),
        }));
        const brokerServiceTool = result.tools.find((tool) => tool.name === "device_broker_service");
        expect(brokerServiceTool?.inputSchema).toEqual(expect.objectContaining({
            required: [],
            properties: expect.objectContaining({
                action: expect.objectContaining({ enum: ["status", "install", "uninstall", "start", "stop"] }),
                dryRun: expect.objectContaining({ type: "boolean" }),
                hostCandidates: expect.objectContaining({ maxItems: 8 }),
                timeoutMs: expect.objectContaining({ maximum: 2000 }),
                autolaunch: expect.objectContaining({ type: "boolean" }),
            }),
        }));
        const brokerRpcTool = result.tools.find((tool) => tool.name === "device_broker_rpc");
        expect(brokerRpcTool?.inputSchema).toEqual(expect.objectContaining({
            required: ["method"],
            properties: expect.objectContaining({
                method: expect.objectContaining({ enum: ["broker.status", "broker.inventory", "broker.echo"] }),
                hostCandidates: expect.objectContaining({ maxItems: 8 }),
                timeoutMs: expect.objectContaining({ maximum: 2000 }),
                autolaunch: expect.objectContaining({ type: "boolean" }),
            }),
        }));
        const brokerLeaseTool = result.tools.find((tool) => tool.name === "device_broker_lease");
        expect(brokerLeaseTool?.inputSchema).toEqual(expect.objectContaining({
            required: ["action", "backend"],
            properties: expect.objectContaining({
                action: expect.objectContaining({ enum: ["claim", "heartbeat", "prune", "list", "release"] }),
                backend: expect.objectContaining({ enum: ["android-device", "ios-device"] }),
                ttlMs: expect.objectContaining({ minimum: 30000, maximum: 86400000 }),
                hostCandidates: expect.objectContaining({ maxItems: 8 }),
                timeoutMs: expect.objectContaining({ maximum: 2000 }),
                autolaunch: expect.objectContaining({ type: "boolean" }),
            }),
        }));
        const brokerAppleTool = result.tools.find((tool) => tool.name === "device_broker_apple");
        expect(brokerAppleTool?.inputSchema).toEqual(expect.objectContaining({
            required: [],
            properties: expect.objectContaining({
                action: expect.objectContaining({ enum: ["status", "pair", "connect"] }),
                backend: expect.objectContaining({ enum: ["ios-device"] }),
                hostCandidates: expect.objectContaining({ maxItems: 8 }),
                timeoutMs: expect.objectContaining({ maximum: 2000 }),
                autolaunch: expect.objectContaining({ type: "boolean" }),
            }),
        }));
        const brokerAttachTool = result.tools.find((tool) => tool.name === "device_broker_attach");
        expect(brokerAttachTool?.inputSchema).toEqual(expect.objectContaining({
            required: ["action", "backend"],
            properties: expect.objectContaining({
                action: expect.objectContaining({ enum: ["attach", "detach", "list"] }),
                backend: expect.objectContaining({ enum: ["android-device", "ios-device"] }),
                devicePort: expect.objectContaining({ type: "number" }),
                autolaunch: expect.objectContaining({ type: "boolean" }),
            }),
        }));
        const brokerCommandTool = result.tools.find((tool) => tool.name === "device_broker_command");
        expect(brokerCommandTool?.inputSchema).toEqual(expect.objectContaining({
            required: ["action", "backend", "command", "deviceId"],
            properties: expect.objectContaining({
                action: expect.objectContaining({ enum: ["plan", "invoke"] }),
                command: expect.objectContaining({ enum: ["device_status", "device_start", "device_stop", "device_delete"] }),
                hostCandidates: expect.objectContaining({ maxItems: 8 }),
                timeoutMs: expect.objectContaining({ maximum: 2000 }),
                autolaunch: expect.objectContaining({ type: "boolean" }),
            }),
        }));
        const brokerAppiumTool = result.tools.find((tool) => tool.name === "device_broker_appium");
        expect(brokerAppiumTool?.inputSchema).toEqual(expect.objectContaining({
            required: ["action", "backend"],
            properties: expect.objectContaining({
                action: expect.objectContaining({ enum: ["status", "record", "clear", "list", "start", "stop", "ensure-session", "delete-session", "request"] }),
                backend: expect.objectContaining({ enum: ["android-emulator", "android-device", "ios-simulator", "ios-device"] }),
                appiumPort: expect.objectContaining({ maximum: 65535 }),
                force: expect.objectContaining({ type: "boolean" }),
                method: expect.objectContaining({ enum: ["GET", "POST", "DELETE"] }),
                path: expect.objectContaining({ maxLength: 512 }),
                hostCandidates: expect.objectContaining({ maxItems: 8 }),
                timeoutMs: expect.objectContaining({ maximum: 2000 }),
                autolaunch: expect.objectContaining({ type: "boolean" }),
            }),
        }));
        const mobileDumpTool = result.tools.find((tool) => tool.name === "mobile_dump_ui");
        expect(mobileDumpTool?.inputSchema).toEqual(expect.objectContaining({
            required: ["deviceId"],
            properties: expect.objectContaining({
                backend: expect.objectContaining({ enum: ["android-emulator", "android-device", "ios-simulator", "ios-device"] }),
                broker: expect.objectContaining({ type: "boolean" }),
                viaBroker: expect.objectContaining({ type: "boolean" }),
                autolaunch: expect.objectContaining({ type: "boolean" }),
                hostCandidates: expect.objectContaining({ maxItems: 8 }),
                port: expect.objectContaining({ type: "number" }),
                appiumPort: expect.objectContaining({ maximum: 65535 }),
            }),
        }));
        const mobileTapTool = result.tools.find((tool) => tool.name === "mobile_tap");
        expect(mobileTapTool?.inputSchema).toEqual(expect.objectContaining({
            required: ["deviceId", "x", "y"],
            properties: expect.objectContaining({
                x: expect.objectContaining({ type: "number" }),
                y: expect.objectContaining({ type: "number" }),
                viaBroker: expect.objectContaining({ type: "boolean" }),
                appiumPort: expect.objectContaining({ maximum: 65535 }),
            }),
        }));
        for (const name of ["mobile_forward", "mobile_recents", "mobile_power", "mobile_rotate_left", "mobile_rotate_right"]) {
            const mobileControlTool = result.tools.find((tool) => tool.name === name);
            expect(mobileControlTool?.inputSchema).toEqual(expect.objectContaining({
                required: ["deviceId"],
                properties: expect.objectContaining({
                    viaBroker: expect.objectContaining({ type: "boolean" }),
                    backend: expect.objectContaining({ enum: ["android-emulator", "android-device", "ios-simulator", "ios-device"] }),
                    appiumPort: expect.objectContaining({ maximum: 65535 }),
                }),
            }));
        }
        for (const name of ["mobile_screenshot", "mobile_open_url", "mobile_install_app", "mobile_launch_app", "mobile_uninstall_app", "mobile_stop_app", "mobile_clear_app_data", "mobile_set_location", "mobile_set_clipboard", "mobile_get_clipboard", "mobile_wait_for_app"]) {
            const mobileAppTool = result.tools.find((tool) => tool.name === name);
            expect(mobileAppTool?.inputSchema).toEqual(expect.objectContaining({
                required: expect.arrayContaining(["deviceId"]),
                properties: expect.objectContaining({
                    viaBroker: expect.objectContaining({ type: "boolean" }),
                    backend: expect.objectContaining({ enum: ["android-emulator", "android-device", "ios-simulator", "ios-device"] }),
                    appiumPort: expect.objectContaining({ maximum: 65535 }),
                }),
            }));
        }
        for (const name of ["mobile_set_network", "mobile_toggle_airplane_mode"]) {
            const mobileNetworkTool = result.tools.find((tool) => tool.name === name);
            expect(mobileNetworkTool?.inputSchema).toEqual(expect.objectContaining({
                required: expect.arrayContaining(["deviceId"]),
                properties: expect.objectContaining({
                    confirmDestructive: expect.objectContaining({ type: "boolean" }),
                    viaBroker: expect.objectContaining({ type: "boolean" }),
                    backend: expect.objectContaining({ enum: ["android-emulator", "android-device", "ios-simulator", "ios-device"] }),
                    appiumPort: expect.objectContaining({ maximum: 65535 }),
                }),
            }));
        }
        const lifecycleTool = result.tools.find((tool) => tool.name === "device_start");
        expect(lifecycleTool?.inputSchema).toEqual(expect.objectContaining({
            required: ["deviceId"],
            properties: expect.objectContaining({
                backend: expect.objectContaining({ enum: ["android-emulator", "android-device", "ios-simulator", "ios-device", "windows-sandbox", "macos-vm"] }),
                broker: expect.objectContaining({ type: "boolean" }),
                viaBroker: expect.objectContaining({ type: "boolean" }),
                implicitBroker: expect.objectContaining({ type: "boolean" }),
                autolaunch: expect.objectContaining({ type: "boolean" }),
                dryRun: expect.objectContaining({ type: "boolean" }),
            }),
        }));
        const inventoryTool = result.tools.find((tool) => tool.name === "device_inventory");
        expect(inventoryTool?.inputSchema).toEqual(expect.objectContaining({
            properties: expect.objectContaining({
                backend: expect.objectContaining({ enum: ["android-emulator", "android-device", "ios-simulator", "ios-device", "windows-sandbox", "macos-vm"] }),
                broker: expect.objectContaining({ type: "boolean" }),
                implicitBroker: expect.objectContaining({ type: "boolean" }),
            }),
        }));
        const recordingStatusTool = result.tools.find((tool) => tool.name === "device_record_video_status");
        expect(recordingStatusTool?.inputSchema).toEqual(expect.objectContaining({
            required: ["deviceId"],
            properties: expect.objectContaining({
                backend: expect.objectContaining({ enum: ["android-emulator", "android-device", "ios-simulator", "ios-device", "windows-sandbox", "macos-vm"] }),
                broker: expect.objectContaining({ type: "boolean" }),
                implicitBroker: expect.objectContaining({ type: "boolean" }),
            }),
        }));
        const accessibilityTool = result.tools.find((tool) => tool.name === "device_accessibility_snapshot");
        expect(accessibilityTool?.inputSchema).toEqual(expect.objectContaining({
            required: ["deviceId"],
            properties: expect.objectContaining({
                maxDepth: expect.objectContaining({ maximum: 8 }),
                maxNodes: expect.objectContaining({ maximum: 1000 }),
            }),
        }));
    });

    it("runs target-neutral display flow steps and rejects lifecycle steps", { timeout: TIMEOUT }, async () => {
        const flow = await client.callTool({
            name: "device_run_flow",
            arguments: {
                steps: [
                    { label: "current display", tool: "display_current", arguments: {} },
                    { label: "inventory", tool: "device_inventory", arguments: { backend: "windows-sandbox" } },
                ],
            },
        });
        expect(flow.isError).not.toBe(true);
        const payload = JSON.parse(((flow.content as Array<{ text?: string }>)[0].text ?? "{}")) as {
            ok: boolean;
            results: Array<{ label: string; isError: boolean; content: Array<{ type: string; value?: { id?: string; backend?: string } }> }>;
        };
        expect(payload.ok).toBe(true);
        expect(payload.results.map((result) => result.label)).toEqual(["current display", "inventory"]);
        expect(payload.results[0].content[0].value).toEqual(expect.objectContaining({
            id: "x11-current-display",
            backend: "x11",
        }));
        expect(payload.results[1].content[0].value).toEqual(expect.objectContaining({ backend: "windows-sandbox" }));

        const stopped = await client.callTool({
            name: "device_run_flow",
            arguments: {
                steps: [
                    { label: "start", tool: "device_start", arguments: { deviceId: "win-flow" } },
                    { label: "display", tool: "display_current", arguments: {} },
                ],
            },
        });
        expect(stopped.isError).not.toBe(true);
        const stoppedPayload = JSON.parse(((stopped.content as Array<{ text?: string }>)[0].text ?? "{}")) as {
            ok: boolean;
            stoppedAt: number;
            results: Array<{ label: string; tool?: string; isError: boolean; error?: string }>;
        };
        expect(stoppedPayload).toEqual(expect.objectContaining({ ok: false, stoppedAt: 0 }));
        expect(stoppedPayload.results).toHaveLength(1);
        expect(stoppedPayload.results[0]).toEqual(expect.objectContaining({
            label: "start",
            tool: "device_start",
            isError: true,
            error: "device_run_flow does not allow step tool: device_start",
        }));

        const continued = await client.callTool({
            name: "device_run_flow",
            arguments: {
                stopOnError: false,
                steps: [
                    { label: "upload", tool: "device_upload", arguments: { deviceId: "win-flow", localPath: "/tmp/a", remotePath: "C:\\a" } },
                    { label: "display", name: "display_current", arguments: {} },
                ],
            },
        });
        expect(continued.isError).not.toBe(true);
        const continuedPayload = JSON.parse(((continued.content as Array<{ text?: string }>)[0].text ?? "{}")) as {
            ok: boolean;
            results: Array<{ label: string; isError: boolean; error?: string; content?: Array<{ value?: { id?: string } }> }>;
        };
        expect(continuedPayload.ok).toBe(false);
        expect(continuedPayload.results).toHaveLength(2);
        expect(continuedPayload.results[0]).toEqual(expect.objectContaining({
            label: "upload",
            isError: true,
            error: "device_run_flow does not allow step tool: device_upload",
        }));
        expect(continuedPayload.results[1].content?.[0].value).toEqual(expect.objectContaining({ id: "x11-current-display" }));

        const recordingStatus = await client.callTool({
            name: "device_run_flow",
            arguments: {
                steps: [
                    { label: "recording", tool: "device_record_video_status", arguments: { deviceId: "win-flow" } },
                    { label: "display", tool: "display_current", arguments: {} },
                ],
            },
        });
        expect(recordingStatus.isError).not.toBe(true);
        const recordingStatusPayload = JSON.parse(((recordingStatus.content as Array<{ text?: string }>)[0].text ?? "{}")) as {
            ok: boolean;
            stoppedAt: number;
            results: Array<{ label: string; isError: boolean; error?: string }>;
        };
        expect(recordingStatusPayload).toEqual(expect.objectContaining({ ok: false, stoppedAt: 0 }));
        expect(recordingStatusPayload.results).toHaveLength(1);
        expect(recordingStatusPayload.results[0]).toEqual(expect.objectContaining({
            label: "recording",
            isError: true,
            error: "device_run_flow does not allow step tool: device_record_video_status",
        }));

        const semanticFailure = await client.callTool({
            name: "device_run_flow",
            arguments: {
                steps: [
                    { label: "broker status", tool: "device_status", arguments: { deviceId: "unknown-flow-device", broker: true } },
                    { label: "display", tool: "display_current", arguments: {} },
                ],
            },
        });
        expect(semanticFailure.isError).not.toBe(true);
        const semanticFailurePayload = JSON.parse(((semanticFailure.content as Array<{ text?: string }>)[0].text ?? "{}")) as {
            ok: boolean;
            stoppedAt: number;
            results: Array<{ label: string; isError: boolean; content: Array<{ value?: { ok?: boolean } }> }>;
        };
        expect(semanticFailurePayload).toEqual(expect.objectContaining({ ok: false, stoppedAt: 0 }));
        expect(semanticFailurePayload.results).toHaveLength(1);
        expect(semanticFailurePayload.results[0]).toEqual(expect.objectContaining({
            label: "broker status",
            isError: true,
        }));
        expect(semanticFailurePayload.results[0].content[0].value).toEqual(expect.objectContaining({ ok: false }));

        const tooMany = await client.callTool({
            name: "device_run_flow",
            arguments: {
                steps: Array.from({ length: 51 }, () => ({ tool: "display_current", arguments: {} })),
            },
        });
        expect(tooMany.isError).toBe(true);
        expect(((tooMany.content as Array<{ text?: string }>)[0].text ?? "")).toContain("device_run_flow supports at most 50 steps");
    });

    it("reports backends without starting heavyweight devices", { timeout: TIMEOUT }, async () => {
        const result = await client.callTool({ name: "device_backends", arguments: {} });
        expect(result.isError).not.toBe(true);

        const content = result.content as Array<{ type: string; text?: string }>;
        const payload = JSON.parse(content[0].text ?? "{}") as {
            ownerId?: string;
            broker?: { mode: string; lazy: boolean; transport: { environmentRequired: boolean }; implemented: string[]; deferred: string[] };
            backends?: Array<{ name: string; available: boolean; status?: string; capabilities?: string[] }>;
        };

        expect(payload.ownerId).toMatch(/^[a-f0-9]{16}$/);
        expect(payload.broker).toEqual(expect.objectContaining({
            mode: "direct-provider",
            lazy: true,
            transport: expect.objectContaining({ environmentRequired: false }),
            implemented: expect.arrayContaining(["lazy host broker autolaunch"]),
            deferred: expect.not.arrayContaining(["host broker daemon launcher"]),
        }));
        expect(payload.backends?.map((backend) => backend.name)).toEqual([
            "x11-current-display",
            "android-emulator",
            "android-device",
            "ios-simulator",
            "ios-device",
            "windows-sandbox",
            "macos-vm",
        ]);
        expect(payload.backends?.find((backend) => backend.name === "android-emulator")?.status).toBe("missing-prerequisites");
        expect(payload.backends?.find((backend) => backend.name === "android-device")?.status).toBe("missing-prerequisites");
        expect(payload.backends?.find((backend) => backend.name === "android-device")?.capabilities).toContain("device_wireless");
        const iosSimulatorBackend = payload.backends?.find((backend) => backend.name === "ios-simulator");
        expect(iosSimulatorBackend?.status).toBe("missing-prerequisites");
        expect(iosSimulatorBackend?.capabilities).toEqual(expect.arrayContaining([
            "mobile_tap",
            "mobile_double_tap",
            "mobile_long_press",
            "mobile_swipe",
            "mobile_drag",
            "mobile_type_text",
            "mobile_key",
            "mobile_home",
            "mobile_lock",
            "mobile_unlock",
            "mobile_set_orientation",
            "mobile_wait_for_text",
        ]));
        expect(payload.backends?.find((backend) => backend.name === "ios-device")?.status).toBe("missing-prerequisites");
        expect(payload.backends?.find((backend) => backend.name === "ios-device")?.capabilities).toContain("device_wireless");
        const windowsBackend = payload.backends?.find((backend) => backend.name === "windows-sandbox");
        expect(windowsBackend?.status).toBe("missing-prerequisites");
        expect(windowsBackend?.capabilities).toContain("device_inventory");
        expect(windowsBackend?.capabilities).toEqual(expect.arrayContaining(["device_window_list", "device_accessibility_snapshot"]));
        const macosBackend = payload.backends?.find((backend) => backend.name === "macos-vm");
        expect(macosBackend?.status).toBe("missing-prerequisites");
        expect(macosBackend?.capabilities).toContain("device_inventory");
        expect(macosBackend?.capabilities).toEqual(expect.arrayContaining([
            "device_window_list",
            "device_accessibility_snapshot",
            "device_base_image_create",
            "device_base_image_clone",
        ]));
    });

    it("reports real-device wireless missing prerequisites without environment configuration", { timeout: TIMEOUT }, async () => {
        const android = await client.callTool({
            name: "device_wireless",
            arguments: { backend: "android-device", action: "status" },
        });
        expect(android.isError).toBe(true);
        expect(JSON.parse((android.content as Array<{ text?: string }>)[0].text ?? "{}")).toEqual(expect.objectContaining({
            ok: false,
            error: "android-wireless-missing-adb",
            missing: ["adb"],
        }));

        const ios = await client.callTool({
            name: "device_wireless",
            arguments: { backend: "ios-device", action: "status" },
        });
        expect(ios.isError).toBe(true);
        expect(JSON.parse((ios.content as Array<{ text?: string }>)[0].text ?? "{}")).toEqual(expect.objectContaining({
            ok: false,
            error: "ios-wireless-missing-xcrun",
            missing: ["xcrun"],
        }));
    });

    it("reports zero-config broker contract without starting host providers", { timeout: TIMEOUT }, async () => {
        const result = await client.callTool({
            name: "device_broker_status",
            arguments: {},
        });
        expect(result.isError).not.toBe(true);
        const payload = JSON.parse(((result.content as Array<{ text?: string }>)[0].text ?? "{}")) as {
            ownerId: string;
            mode: string;
            lazy: boolean;
            available: boolean;
            transport: { hostCandidates: string[]; defaultPort: number; zeroConfig: boolean; environmentRequired: boolean };
            probe: { requested: boolean; available: boolean; attempts: unknown[] };
            state: { root: string; ownerRoot: string; locksRoot: string; logsRoot: string };
            implemented: string[];
            deferred: string[];
        };

        expect(payload.ownerId).toMatch(/^[a-f0-9]{16}$/);
        expect(payload.mode).toBe("direct-provider");
        expect(payload.lazy).toBe(true);
        expect(payload.available).toBe(false);
        expect(payload.probe).toEqual(expect.objectContaining({ requested: false, available: false, attempts: [] }));
        expect(payload.transport).toEqual(expect.objectContaining({
            hostCandidates: expect.arrayContaining(["host.docker.internal", "172.17.0.1"]),
            defaultPort: 17373,
            zeroConfig: true,
            environmentRequired: false,
        }));
        expect(payload.state.ownerRoot).toContain(payload.ownerId);
        expect(payload.state.locksRoot).toContain(".ccc/devices/broker/locks");
        expect(payload.state).toEqual(expect.objectContaining({ runtimeFile: expect.stringContaining(".ccc/devices/broker/runtime.json") }));
        expect(payload.implemented).toContain("broker contract inspection");
        expect(payload.implemented).toContain("lazy host broker autolaunch");
        expect(payload.implemented).toContain("secret-backed broker owner token auth");
        expect(payload.implemented).toContain("implicit broker lifecycle routing for reachable broker devices");
        expect(payload.implemented).toContain("broker read-only device inventory and recording status routing");
        expect(payload.implemented).toContain("explicit broker recording start/stop routing");
        expect(payload.implemented).toContain("explicit broker Appium process/session/request routing");
        expect(payload.implemented).toContain("opt-in high-level mobile broker Appium routing");
        expect(payload.deferred).not.toContain("host broker daemon launcher");
        expect(payload.deferred).not.toContain("strong broker authentication token handshake");
        expect(payload.deferred).not.toContain("mutating non-lifecycle direct-provider broker routes");
        expect(payload.deferred).not.toContain("full direct-provider routing parity through broker");
    });

    it("lists only the current non-creatable X11 display in the foundation slice", { timeout: TIMEOUT }, async () => {
        const result = await client.callTool({ name: "device_list", arguments: {} });
        expect(result.isError).not.toBe(true);

        const content = result.content as Array<{ type: string; text?: string }>;
        const payload = JSON.parse(content[0].text ?? "{}") as {
            devices?: Array<{ id: string; kind: string; creatable: boolean; lifecycle: string; targetStatus: { targetKind: string; runtimeState: string; readiness: { state: string }; leaseState: { state: string }; sessionState: { state: string } } }>;
        };

        expect(payload.devices).toEqual([
            expect.objectContaining({
                id: "x11-current-display",
                kind: "display",
                creatable: false,
                lifecycle: "current",
                targetKind: "current-display",
                runtimeState: "current",
                targetStatus: expect.objectContaining({
                    targetKind: "current-display",
                    creatable: false,
                    attachable: false,
                    runtimeState: "current",
                    readiness: { state: "ready" },
                    leaseState: { state: "not-required" },
                    sessionState: expect.objectContaining({ state: "none" }),
                }),
            }),
        ]);
    });

});
