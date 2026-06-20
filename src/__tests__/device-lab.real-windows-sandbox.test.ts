import { describe, expect, it } from "vitest";
import {
    handleWindowsTool,
    windowsDiscovery,
} from "../../device-lab-mcp/src/backends/windows-sandbox.mjs";

const level = Number(process.env.CCC_TEST_LEVEL || "0");
const enabled = level >= 2;
const ownerBasis = `ccc-real-windows-sandbox-test:${process.cwd()}`;
const guidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function parsePayload(result: unknown): Record<string, any> {
    const response = result as { isError?: boolean; content?: Array<{ text?: string }> };
    const text = response.content?.[0]?.text || "{}";
    if (response.isError) throw new Error(text);
    return JSON.parse(text) as Record<string, any>;
}

describe.runIf(enabled)("level 2 real Windows Sandbox integration", () => {
    const discovery = windowsDiscovery();
    const runnable = process.platform === "win32" && discovery.available;
    const reason = process.platform !== "win32"
        ? "not a Windows host"
        : `missing ${discovery.missing.join(", ") || "Windows Sandbox provider"}`;

    it.skipIf(!runnable)(runnable ? "creates, starts, stops, and deletes an owner-scoped Windows Sandbox" : `skips Windows Sandbox (${reason})`, async () => {
        const previousBasis = process.env.CCC_DEVICE_LAB_OWNER_BASIS;
        process.env.CCC_DEVICE_LAB_OWNER_BASIS = ownerBasis;
        const deviceId = `windows-real-sandbox-${Date.now()}`;
        let created = false;
        let deleted = false;

        try {
            const createResult = parsePayload(await handleWindowsTool("device_create", {
                backend: "windows-sandbox",
                name: "Real Windows Sandbox Test",
                deviceId,
                networking: false,
                clipboard: false,
                vgpu: false,
                memoryMb: 2048,
            }));
            created = true;
            expect(createResult.device).toEqual(expect.objectContaining({ id: deviceId, status: "stopped" }));

            const started = parsePayload(await handleWindowsTool("device_start", { deviceId }));
            expect(started.device).toEqual(expect.objectContaining({ id: deviceId, status: "running" }));
            expect(started.device.configPath).toContain(`${deviceId}.wsb`);
            expect(started.device.sandboxId).toMatch(guidPattern);

            const status = parsePayload(await handleWindowsTool("device_status", { deviceId }));
            expect(status.device).toEqual(expect.objectContaining({ id: deviceId, status: "running" }));

            const stopped = parsePayload(await handleWindowsTool("device_stop", { deviceId }));
            expect(stopped.device).toEqual(expect.objectContaining({ id: deviceId, status: "stopped" }));

            const deleteResult = parsePayload(await handleWindowsTool("device_delete", { deviceId, force: true }));
            expect(deleteResult.deleted).toBe(deviceId);
            deleted = true;
        } finally {
            if (created && !deleted) {
                try {
                    await handleWindowsTool("device_stop", { deviceId });
                } catch {
                    // Best-effort cleanup continues with forced delete below.
                }
                try {
                    await handleWindowsTool("device_delete", { deviceId, force: true });
                } catch {
                    // Preserve the primary assertion failure if cleanup also fails.
                }
            }
            if (previousBasis === undefined) delete process.env.CCC_DEVICE_LAB_OWNER_BASIS;
            else process.env.CCC_DEVICE_LAB_OWNER_BASIS = previousBasis;
        }
    }, 120000);
});
