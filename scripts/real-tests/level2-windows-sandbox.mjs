import assert from "assert";
import {
    handleWindowsTool,
    windowsDiscovery,
} from "../../device-lab-mcp/src/backends/windows-sandbox.mjs";

export const name = "level 2 Windows Sandbox lifecycle";
const guidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function parsePayload(result) {
    const text = result?.content?.[0]?.text || "{}";
    if (result?.isError) throw new Error(text);
    return JSON.parse(text);
}

export async function run() {
    const discovery = windowsDiscovery();
    if (process.platform !== "win32") return { status: "SKIP", reason: "not a Windows host" };
    if (!discovery.available) return { status: "SKIP", reason: `missing ${discovery.missing.join(", ")}` };

    const previousBasis = process.env.CCC_DEVICE_LAB_OWNER_BASIS;
    process.env.CCC_DEVICE_LAB_OWNER_BASIS = `ccc-real-windows-sandbox-test:${process.cwd()}`;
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
        assert.strictEqual(createResult.device.id, deviceId);

        const started = parsePayload(await handleWindowsTool("device_start", { deviceId }));
        assert.strictEqual(started.device.status, "running");
        assert.match(started.device.sandboxId, guidPattern);

        const status = parsePayload(await handleWindowsTool("device_status", { deviceId }));
        assert.strictEqual(status.device.status, "running");

        const stopped = parsePayload(await handleWindowsTool("device_stop", { deviceId }));
        assert.strictEqual(stopped.device.id, deviceId);
        assert.strictEqual(stopped.device.status, "stopped");

        const deleteResult = parsePayload(await handleWindowsTool("device_delete", { deviceId, force: true }));
        assert.strictEqual(deleteResult.deleted, deviceId);
        deleted = true;

        return { status: "PASS" };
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
}
