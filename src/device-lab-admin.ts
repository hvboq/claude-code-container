import { existsSync, mkdirSync, readdirSync, readFileSync, unlinkSync, writeFileSync } from "fs";
import { homedir } from "os";
import { dirname, join } from "path";
import { spawnSync } from "child_process";
import { deviceBrokerCli } from "./device-lab-broker.js";
import { deviceLabOwnerBasis, deviceLabOwnerId as canonicalDeviceLabOwnerId } from "./device-lab-owner.js";

export const DEVICE_BACKENDS = [
    { stateKey: "android", name: "android-emulator", tools: ["adb", "emulator", "avdmanager"] },
    { stateKey: "android-device", name: "android-device", tools: ["adb"] },
    { stateKey: "ios", name: "ios-simulator", tools: ["xcrun"] },
    { stateKey: "ios-device", name: "ios-device", tools: ["xcrun", "xcodebuild"] },
    { stateKey: "windows", name: "windows-sandbox", tools: ["wsb"] },
    { stateKey: "macos", name: "macos-vm", tools: ["tart", "vz", "utmctl"] },
] as const;

type Backend = typeof DEVICE_BACKENDS[number];
type DeviceRecord = Record<string, unknown> & { id?: string; status?: string };
type CommandResult = { command: string; status: number | null; stderr?: string; stdout?: string };
type OwnerDeviceMatch = { backend: Backend; devices: DeviceRecord[]; index: number; device: DeviceRecord };
type SmokeResult = { backend: string; status: "PASS" | "SKIP" | "FAIL"; detail: string; commands?: CommandResult[] };
type SmokeMode = "prerequisite" | "real-provider";
type SmokeOptions = { mode?: SmokeMode };
type ParsedSmokeArgs = { ok: true; mode: SmokeMode; timeoutMs: number } | { ok: false; message: string };
type CleanupDeviceResult = { id: string; backend: string; previousStatus: string; status: "stopped" | "skipped" | "failed"; commands: CommandResult[] };
type AdminBackendSnapshot = { stateKey: string; name: string; devices: DeviceRecord[] };
type AdminOwnerSnapshot = { ownerId: string; backends: AdminBackendSnapshot[] };
type PhysicalLeaseRecord = Record<string, unknown> & { ownerId?: string; deviceId?: string; hardwareId?: string; expiresAt?: string };
type BenchDeviceStatus = "healthy" | "lease-ok" | "missing-hardware-id" | "missing-lease" | "expired-lease" | "foreign-lease" | "device-mismatch" | "inventory-missing";
type BenchDeviceCheck = {
    deviceId: string;
    name: string;
    status: BenchDeviceStatus;
    detail: string;
    hardwareId: string | null;
    inventoryState: "present" | "missing" | "unknown";
    expiresAt?: string;
};
type BenchBackendHealth = {
    backend: "android-device" | "ios-device";
    status: "PASS" | "SKIP" | "FAIL";
    detail: string;
    command: { command: string; status: number | null } | null;
    devices: BenchDeviceCheck[];
};
export type DeviceLabBenchHealth = { ownerId: string; backends: BenchBackendHealth[] };

export function deviceLabOwnerIdentity(cwd = process.cwd(), profile?: string): { ownerId: string; basis: string } {
    const projectPath = cwd || "/project";
    return {
        ownerId: canonicalDeviceLabOwnerId(projectPath, profile),
        basis: deviceLabOwnerBasis(projectPath, profile),
    };
}

export function deviceLabOwnerId(cwd = process.cwd(), profile?: string): string {
    return deviceLabOwnerIdentity(cwd, profile).ownerId;
}

function ownerDevicesFile(ownerId: string, stateKey: string): string {
    return join(homedir(), ".ccc/devices/owners", ownerId, stateKey, "devices.json");
}

function ownersRoot(): string {
    return join(homedir(), ".ccc/devices/owners");
}

function physicalLeaseLockFile(stateKey: string, hardwareId: string): string {
    return join(homedir(), ".ccc/devices/physical-leases", stateKey, "locks", `${encodeURIComponent(hardwareId)}.json`);
}

function readPhysicalLeaseLock(stateKey: string, hardwareId: string): PhysicalLeaseRecord | null {
    try {
        return JSON.parse(readFileSync(physicalLeaseLockFile(stateKey, hardwareId), "utf-8")) as PhysicalLeaseRecord;
    } catch {
        return null;
    }
}

function leaseExpired(lease: PhysicalLeaseRecord | null, nowMs = Date.now()): boolean {
    if (!lease?.expiresAt || Number.isNaN(Date.parse(lease.expiresAt))) return false;
    return Date.parse(lease.expiresAt) <= nowMs;
}

function allOwnerIds(): string[] {
    const root = ownersRoot();
    if (!existsSync(root)) return [];
    try {
        return readdirSync(root, { withFileTypes: true })
            .filter((entry) => entry.isDirectory())
            .map((entry) => entry.name)
            .sort();
    } catch {
        return [];
    }
}

function readDevices(ownerId: string, stateKey: string): DeviceRecord[] {
    const file = ownerDevicesFile(ownerId, stateKey);
    if (!existsSync(file)) return [];
    try {
        const parsed = JSON.parse(readFileSync(file, "utf-8"));
        return Array.isArray(parsed.devices) ? parsed.devices : [];
    } catch {
        return [];
    }
}

function writeDevices(ownerId: string, stateKey: string, devices: DeviceRecord[]): void {
    const file = ownerDevicesFile(ownerId, stateKey);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, JSON.stringify({ devices }, null, 2), { mode: 0o600 });
}

function commandPath(command: string): string | null {
    const result = process.platform === "win32"
        ? spawnSync("where", [command], { encoding: "utf-8", env: process.env })
        : spawnSync("/bin/sh", ["-c", `command -v ${command}`], {
            encoding: "utf-8",
            env: process.env,
        });
    if (result.status !== 0) return null;
    const firstPath = (result.stdout || "")
        .split(/\r?\n/)
        .map((line) => line.trim())
        .find(Boolean);
    return firstPath || null;
}

function isGuid(value: unknown): value is string {
    return typeof value === "string" && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value);
}

function runCommand(command: string | null, args: string[], timeoutMs?: number): CommandResult | null {
    if (!command) return null;
    const result = spawnSync(command, args, { encoding: "utf-8", env: process.env, timeout: timeoutMs });
    return {
        command: [command, ...args].join(" "),
        status: result.status,
        stdout: result.stdout || "",
        stderr: result.stderr || result.error?.message || "",
    };
}

function smokeCommand(command: string, args: string[], timeoutMs: number): CommandResult {
    return runCommand(command, args, timeoutMs) || {
        command: [command, ...args].join(" "),
        status: null,
        stderr: "command not found",
    };
}

function smokeFromCommands(backend: string, commands: Array<[string, string[]]>, detail: string, timeoutMs: number): SmokeResult {
    const results = commands.map(([command, args]) => smokeCommand(command, args, timeoutMs));
    const failed = results.find((result) => result.status !== 0);
    if (failed) {
        return {
            backend,
            status: "FAIL",
            detail: failed.stderr || failed.stdout || `command exited ${failed.status}`,
            commands: results,
        };
    }
    return { backend, status: "PASS", detail, commands: results };
}

function smokeDetail(mode: SmokeMode, normal: string, realProvider: string): string {
    return mode === "real-provider" ? realProvider : normal;
}

function smokePathCheck(command: string): CommandResult {
    return {
        command: `${command} path-check`,
        status: 0,
        stdout: "",
        stderr: "",
    };
}

function macosSmokeResult(tools: Record<string, string | null>, mode: SmokeMode, timeoutMs: number): SmokeResult {
    const macosProvider = tools.tart || tools.vz || tools.utmctl;
    if (!macosProvider) {
        return { backend: "macos-vm", status: "SKIP", detail: "missing tart, vz, utmctl" };
    }

    const provider = smokeCommand(macosProvider, ["--version"], timeoutMs);
    const commands: CommandResult[] = [provider];
    if (provider.status !== 0) {
        return {
            backend: "macos-vm",
            status: "FAIL",
            detail: provider.stderr || provider.stdout || `command exited ${provider.status}`,
            commands,
        };
    }

    if (mode !== "real-provider") {
        return { backend: "macos-vm", status: "PASS", detail: "macOS VM provider responded", commands };
    }

    const ssh = commandPath("ssh");
    const scp = commandPath("scp");
    const missingBridgeTools = [
        ["ssh", ssh],
        ["scp", scp],
    ].filter(([, path]) => !path).map(([tool]) => tool);
    if (missingBridgeTools.length > 0) {
        return {
            backend: "macos-vm",
            status: "SKIP",
            detail: `missing ${missingBridgeTools.join(", ")}`,
            commands,
        };
    }

    const sshTool = ssh as string;
    const scpTool = scp as string;
    const sshVersion = smokeCommand(sshTool, ["-V"], timeoutMs);
    const bridgeCommands = [sshVersion, smokePathCheck(scpTool)];
    commands.push(...bridgeCommands);
    const failed = bridgeCommands.find((result) => result.status !== 0);
    if (failed) {
        return {
            backend: "macos-vm",
            status: "FAIL",
            detail: failed.stderr || failed.stdout || `command exited ${failed.status}`,
            commands,
        };
    }

    return {
        backend: "macos-vm",
        status: "PASS",
        detail: "real provider macOS VM CLI and SSH bridge responded; SCP bridge tool found; no VM started",
        commands,
    };
}

export function deviceLabSmoke(cwd = process.cwd(), timeoutMs = 5000, profile?: string, options: SmokeOptions = {}): { ownerId: string; mode: SmokeMode; results: SmokeResult[] } {
    const ownerId = deviceLabOwnerId(cwd, profile);
    const mode = options.mode || "prerequisite";
    const tools = Object.fromEntries(
        DEVICE_BACKENDS.flatMap((backend) => backend.tools.map((tool) => [tool, commandPath(tool)])),
    ) as Record<string, string | null>;

    const results: SmokeResult[] = [];
    if (!tools.adb || !tools.emulator) {
        results.push({ backend: "android-emulator", status: "SKIP", detail: `missing ${["adb", "emulator"].filter((tool) => !tools[tool]).join(", ")}` });
    } else {
        results.push(smokeFromCommands("android-emulator", [[tools.adb, ["version"]], [tools.emulator, ["-list-avds"]]], smokeDetail(mode, "adb and emulator responded", "real provider adb/emulator readiness responded; no emulator started"), timeoutMs));
    }
    if (!tools.adb) {
        results.push({ backend: "android-device", status: "SKIP", detail: "missing adb" });
    } else {
        results.push(smokeFromCommands("android-device", [[tools.adb, ["devices", "-l"]]], smokeDetail(mode, "adb physical-device inventory responded", "real provider adb physical-device inventory responded; no device claimed"), timeoutMs));
    }

    if (!tools.xcrun) {
        results.push({ backend: "ios-simulator", status: "SKIP", detail: "missing xcrun" });
    } else {
        results.push(smokeFromCommands("ios-simulator", [[tools.xcrun, ["simctl", "list", "-j"]]], smokeDetail(mode, "xcrun simctl inventory responded", "real provider simctl inventory responded; no simulator booted"), timeoutMs));
    }
    if (!tools.xcrun || !tools.xcodebuild) {
        results.push({ backend: "ios-device", status: "SKIP", detail: `missing ${["xcrun", "xcodebuild"].filter((tool) => !tools[tool]).join(", ")}` });
    } else {
        results.push(smokeFromCommands("ios-device", [[tools.xcrun, ["xctrace", "list", "devices"]], [tools.xcodebuild, ["-version"]]], smokeDetail(mode, "xcrun xctrace and xcodebuild responded", "real provider xctrace/xcodebuild inventory responded; no device claimed"), timeoutMs));
    }

    if (!tools.wsb) {
        results.push({ backend: "windows-sandbox", status: "SKIP", detail: "missing wsb" });
    } else {
        results.push(smokeFromCommands("windows-sandbox", [[tools.wsb, ["--help"]]], smokeDetail(mode, "wsb CLI responded", "real provider Windows Sandbox CLI responded; no sandbox started"), timeoutMs));
    }

    results.push(macosSmokeResult(tools, mode, timeoutMs));

    return { ownerId, mode, results };
}

function parseDevicesSmokeArgs(args: string[]): ParsedSmokeArgs {
    let mode: SmokeMode = "prerequisite";
    let timeoutMs = 5000;
    for (let i = 0; i < args.length; i += 1) {
        const arg = args[i];
        if (arg === "--real-provider" || arg === "--real-lab") {
            mode = "real-provider";
            continue;
        }
        if (arg === "--timeout-ms") {
            const value = args[i + 1];
            i += 1;
            const parsed = Number(value);
            if (!Number.isInteger(parsed) || parsed < 1 || parsed > 600000) {
                return { ok: false, message: "Usage: ccc devices smoke [--real-provider|--real-lab] [--timeout-ms 1..600000]" };
            }
            timeoutMs = parsed;
            continue;
        }
        if (arg.startsWith("--timeout-ms=")) {
            const parsed = Number(arg.slice("--timeout-ms=".length));
            if (!Number.isInteger(parsed) || parsed < 1 || parsed > 600000) {
                return { ok: false, message: "Usage: ccc devices smoke [--real-provider|--real-lab] [--timeout-ms 1..600000]" };
            }
            timeoutMs = parsed;
            continue;
        }
        return { ok: false, message: "Usage: ccc devices smoke [--real-provider|--real-lab] [--timeout-ms 1..600000]" };
    }
    return { ok: true, mode, timeoutMs };
}

function benchInventory(stateKey: "android-device" | "ios-device", timeoutMs: number): { status: "PASS" | "SKIP" | "FAIL"; detail: string; command: CommandResult | null } {
    if (stateKey === "android-device") {
        const adb = commandPath("adb");
        if (!adb) return { status: "SKIP", detail: "missing adb", command: null };
        const command = smokeCommand(adb, ["devices", "-l"], timeoutMs);
        if (command.status !== 0) return { status: "FAIL", detail: `inventory command failed with status ${command.status ?? "unknown"}`, command };
        return { status: "PASS", detail: "adb physical-device inventory responded", command };
    }
    const xcrun = commandPath("xcrun");
    if (!xcrun) return { status: "SKIP", detail: "missing xcrun", command: null };
    const command = smokeCommand(xcrun, ["xctrace", "list", "devices"], timeoutMs);
    if (command.status !== 0) return { status: "FAIL", detail: `inventory command failed with status ${command.status ?? "unknown"}`, command };
    return { status: "PASS", detail: "xcrun physical-device inventory responded", command };
}

function inventoryContains(command: CommandResult | null, hardwareId: string): "present" | "missing" | "unknown" {
    if (!command || command.status !== 0) return "unknown";
    const output = `${command.stdout || ""}\n${command.stderr || ""}`;
    const tokens: string[] = output.match(/[A-Za-z0-9._:-]+/g) || [];
    return tokens.includes(hardwareId) ? "present" : "missing";
}

function benchDeviceCheck(ownerId: string, backend: Backend, device: DeviceRecord, command: CommandResult | null): BenchDeviceCheck {
    const deviceId = device.id || "(unknown)";
    const name = typeof device.name === "string" ? device.name : deviceId;
    const hardwareId = hardwareIdForPhysicalDevice(backend, device);
    if (!hardwareId) {
        return { deviceId, name, hardwareId: null, status: "missing-hardware-id", detail: "attached physical device record has no serial/UDID", inventoryState: "unknown" };
    }
    const lease = readPhysicalLeaseLock(backend.stateKey, hardwareId);
    const inventoryState = inventoryContains(command, hardwareId);
    if (!lease) return { deviceId, name, hardwareId, status: "missing-lease", detail: "physical lease lock is missing", inventoryState };
    if (lease.ownerId !== ownerId) return { deviceId, name, hardwareId, status: "foreign-lease", detail: "lease belongs to another owner", inventoryState };
    if (lease.deviceId && lease.deviceId !== deviceId) return { deviceId, name, hardwareId, status: "device-mismatch", detail: "lease is bound to a different device id", inventoryState };
    if (leaseExpired(lease)) return { deviceId, name, hardwareId, status: "expired-lease", detail: `lease expired at ${lease.expiresAt}`, inventoryState, expiresAt: lease.expiresAt };
    if (inventoryState === "missing") return { deviceId, name, hardwareId, status: "inventory-missing", detail: "host inventory did not list the attached hardware id", inventoryState };
    if (inventoryState === "unknown") return { deviceId, name, hardwareId, status: "lease-ok", detail: "lease is current; inventory unavailable", inventoryState };
    return { deviceId, name, hardwareId, status: "healthy", detail: "lease is current and host inventory lists the device", inventoryState };
}

export function deviceLabBenchHealth(cwd = process.cwd(), profile?: string, timeoutMs = 5000): DeviceLabBenchHealth {
    const ownerId = deviceLabOwnerId(cwd, profile);
    const backends = DEVICE_BACKENDS
        .filter((backend): backend is Extract<Backend, { stateKey: "android-device" | "ios-device" }> => backend.stateKey === "android-device" || backend.stateKey === "ios-device")
        .map((backend) => {
            const inventory = benchInventory(backend.stateKey, timeoutMs);
            const devices = readDevices(ownerId, backend.stateKey)
                .filter((device) => device.physical === true && device.status === "attached")
                .map((device) => benchDeviceCheck(ownerId, backend, device, inventory.command));
            return {
                backend: backend.stateKey,
                status: inventory.status,
                detail: inventory.detail,
                command: inventory.command ? { command: inventory.command.command, status: inventory.command.status } : null,
                devices,
            };
        });
    return { ownerId, backends };
}

function killPid(value: unknown): boolean {
    if (typeof value !== "number" || !Number.isInteger(value) || value <= 0) return false;
    try {
        process.kill(value);
        return true;
    } catch {
        return false;
    }
}

function findOwnerDevice(ownerId: string, deviceId: string): OwnerDeviceMatch | null {
    for (const backend of DEVICE_BACKENDS) {
        const devices = readDevices(ownerId, backend.stateKey);
        const index = devices.findIndex((device) => device.id === deviceId);
        if (index >= 0) return { backend, devices, index, device: devices[index] };
    }
    return null;
}

function now(): string {
    return new Date().toISOString();
}

function serialForAndroid(device: DeviceRecord): string | null {
    if (typeof device.serial === "string" && device.serial) return device.serial;
    if (typeof device.port === "number") return `emulator-${device.port}`;
    return null;
}

function hardwareIdForPhysicalDevice(backend: Backend, device: DeviceRecord): string | null {
    if (backend.stateKey === "android-device") return serialForAndroid(device);
    if (backend.stateKey === "ios-device") {
        const udid = device.udid;
        return typeof udid === "string" && udid ? udid : null;
    }
    return null;
}

function releasePhysicalLeaseForOwner(ownerId: string, backend: Backend, device: DeviceRecord): void {
    const hardwareId = hardwareIdForPhysicalDevice(backend, device);
    if (!hardwareId) return;
    const file = physicalLeaseLockFile(backend.stateKey, hardwareId);
    try {
        const lease = JSON.parse(readFileSync(file, "utf-8")) as { ownerId?: string; deviceId?: string };
        if (lease.ownerId === ownerId && (!device.id || !lease.deviceId || lease.deviceId === device.id)) unlinkSync(file);
    } catch {
        /* ignore missing, stale, or malformed physical lock files */
    }
}

function simctlTarget(device: DeviceRecord): string | null {
    for (const key of ["udid", "simulatorName", "name", "id"]) {
        const value = device[key];
        if (typeof value === "string" && value) return value;
    }
    return null;
}

function stopMacosArgs(provider: string, instance: string): string[] | null {
    if (provider === "tart") return ["stop", instance];
    if (provider === "vz") return ["stop", instance];
    if (provider === "utmctl") return ["stop", instance];
    return null;
}

function lifecycleActive(device: DeviceRecord): boolean {
    return ["running", "starting", "booted"].includes(device.status || "");
}

function appiumServerPid(device: DeviceRecord): unknown {
    const appium = device.appium as { serverPid?: unknown } | null | undefined;
    return appium?.serverPid;
}

function recordingPid(device: DeviceRecord): unknown {
    const recording = device.recording as { pid?: unknown } | null | undefined;
    return recording?.pid;
}

function hasVolatileProcessMetadata(device: DeviceRecord): boolean {
    return Boolean(device.pid || appiumServerPid(device) || recordingPid(device) || device.recording || device.appium);
}

function stopOwnedDevice(match: OwnerDeviceMatch, timeoutMs?: number): CommandResult[] {
    const results: CommandResult[] = [];
    killPid(match.device.pid);
    killPid(recordingPid(match.device));
    killPid(appiumServerPid(match.device));

    if (match.backend.stateKey === "android") {
        const adb = commandPath("adb");
        const serial = serialForAndroid(match.device);
        if (adb && serial && match.device.recording) {
            const result = runCommand(adb, ["-s", serial, "shell", "pkill", "-2", "screenrecord"], timeoutMs);
            if (result) results.push(result);
        }
        if (adb && serial && lifecycleActive(match.device)) {
            const result = runCommand(adb, ["-s", serial, "emu", "kill"], timeoutMs);
            if (result) results.push(result);
        }
    } else if (match.backend.stateKey === "android-device") {
        const adb = commandPath("adb");
        const serial = serialForAndroid(match.device);
        if (adb && serial && match.device.recording) {
            const result = runCommand(adb, ["-s", serial, "shell", "pkill", "-2", "screenrecord"], timeoutMs);
            if (result) results.push(result);
        }
    } else if (match.backend.stateKey === "ios") {
        const xcrun = commandPath("xcrun");
        const target = simctlTarget(match.device);
        if (xcrun && target && lifecycleActive(match.device)) {
            const result = runCommand(xcrun, ["simctl", "shutdown", target], timeoutMs);
            if (result) results.push(result);
        }
    } else if (match.backend.stateKey === "ios-device") {
        // Physical iOS devices are never powered off or disconnected by cleanup.
    } else if (match.backend.stateKey === "windows") {
        if (lifecycleActive(match.device)) {
            const sandboxId = isGuid(match.device.sandboxId) ? match.device.sandboxId : null;
            const result = sandboxId ? runCommand(commandPath("wsb"), ["stop", "--id", sandboxId], timeoutMs) : null;
            if (result) results.push(result);
        }
    } else if (match.backend.stateKey === "macos") {
        const provider = typeof match.device.provider === "string" ? match.device.provider : null;
        const instance = typeof match.device.providerInstance === "string" ? match.device.providerInstance : null;
        if (provider && instance && lifecycleActive(match.device)) {
            const args = stopMacosArgs(provider, instance);
            if (args) {
                const result = runCommand(commandPath(provider), args, timeoutMs);
                if (result) results.push(result);
            }
        }
    }
    return results;
}

function lifecycleStopRequired(backend: Backend, device: DeviceRecord): boolean {
    if (!lifecycleActive(device)) return false;
    if (backend.stateKey === "android-device" || backend.stateKey === "ios-device") return false;
    return true;
}

function lifecycleStopFailed(backend: Backend, device: DeviceRecord, commands: CommandResult[]): boolean {
    if (!lifecycleStopRequired(backend, device)) return false;
    return commands.length === 0 || commands.some((command) => command.status !== 0);
}

function stoppedDevice(device: DeviceRecord): DeviceRecord {
    return {
        ...device,
        status: "stopped",
        pid: null,
        appium: null,
        recording: null,
        updatedAt: now(),
    };
}

function cleanedDevice(backend: Backend, device: DeviceRecord): DeviceRecord {
    if (backend.stateKey === "android-device" || backend.stateKey === "ios-device") {
        return {
            ...device,
            status: "detached",
            pid: null,
            appium: null,
            recording: null,
            updatedAt: now(),
        };
    }
    return stoppedDevice(device);
}

function shouldCleanupDevice(backend: Backend, device: DeviceRecord): boolean {
    if ((backend.stateKey === "android-device" || backend.stateKey === "ios-device") && device.status === "attached") return true;
    return lifecycleActive(device) || hasVolatileProcessMetadata(device);
}

export function cleanupOwnerDevices(cwd = process.cwd(), timeoutMs = 5000, profile?: string): { ownerId: string; results: CleanupDeviceResult[] } {
    const ownerId = deviceLabOwnerId(cwd, profile);
    const results: CleanupDeviceResult[] = [];
    for (const backend of DEVICE_BACKENDS) {
        const devices = readDevices(ownerId, backend.stateKey);
        let changed = false;
        const updated = devices.map((device) => {
            if (!device.id || !shouldCleanupDevice(backend, device)) {
                results.push({
                    id: device.id || "(unknown)",
                    backend: backend.name,
                    previousStatus: device.status || "unknown",
                    status: "skipped",
                    commands: [],
                });
                return device;
            }

            const commands = stopOwnedDevice({ backend, devices, index: -1, device }, timeoutMs);
            if (lifecycleStopFailed(backend, device, commands)) {
                results.push({
                    id: device.id,
                    backend: backend.name,
                    previousStatus: device.status || "unknown",
                    status: "failed",
                    commands,
                });
                return device;
            }

            releasePhysicalLeaseForOwner(ownerId, backend, device);
            results.push({
                id: device.id,
                backend: backend.name,
                previousStatus: device.status || "unknown",
                status: "stopped",
                commands,
            });
            changed = true;
            return cleanedDevice(backend, device);
        });
        if (changed) writeDevices(ownerId, backend.stateKey, updated);
    }
    return { ownerId, results };
}

export function deviceLabSnapshot(cwd = process.cwd(), profile?: string) {
    const ownerId = deviceLabOwnerId(cwd, profile);
    const backends = DEVICE_BACKENDS.map((backend) => {
        const devices = readDevices(ownerId, backend.stateKey);
        const tools = Object.fromEntries(backend.tools.map((tool) => [tool, commandPath(tool)]));
        const missing = backend.tools.filter((tool) => !tools[tool]);
        return {
            ...backend,
            devices,
            tools,
            missing,
            available: missing.length === 0,
        };
    });
    return { ownerId, backends };
}

export function deviceLabAllOwnersSnapshot(): { owners: AdminOwnerSnapshot[] } {
    const owners = allOwnerIds().map((ownerId) => ({
        ownerId,
        backends: DEVICE_BACKENDS.map((backend) => ({
            stateKey: backend.stateKey,
            name: backend.name,
            devices: readDevices(ownerId, backend.stateKey),
        })),
    }));
    return { owners };
}

function deviceLabel(device: unknown): string {
    if (!device || typeof device !== "object") return "(unknown)";
    const d = device as Record<string, unknown>;
    return [
        d.id,
        d.name ? `name=${d.name}` : null,
        d.status ? `status=${d.status}` : null,
        d.platform ? `platform=${d.platform}` : null,
    ].filter(Boolean).join("  ");
}

export function stopOwnerDevice(deviceId: string, cwd = process.cwd(), profile?: string): { ok: boolean; text: string } {
    const ownerId = deviceLabOwnerId(cwd, profile);
    const match = findOwnerDevice(ownerId, deviceId);
    if (!match) return { ok: false, text: `Device not found for owner ${ownerId}: ${deviceId}\n` };

    const commands = stopOwnedDevice(match);
    if (lifecycleStopFailed(match.backend, match.device, commands)) {
        const lines = [
            `failed: ${deviceId}`,
            `backend: ${match.backend.name}`,
            `owner: ${ownerId}`,
        ];
        for (const result of commands) lines.push(`command: ${result.command} -> ${result.status ?? "unknown"}`);
        return { ok: false, text: `${lines.join("\n")}\n` };
    }

    releasePhysicalLeaseForOwner(ownerId, match.backend, match.device);
    const updated = cleanedDevice(match.backend, match.device);
    const devices = [...match.devices];
    devices[match.index] = updated;
    writeDevices(ownerId, match.backend.stateKey, devices);

    const lines = [
        `stopped: ${deviceId}`,
        `backend: ${match.backend.name}`,
        `owner: ${ownerId}`,
    ];
    for (const result of commands) {
        lines.push(`command: ${result.command} -> ${result.status ?? "unknown"}`);
    }
    return { ok: true, text: `${lines.join("\n")}\n` };
}

export function deleteOwnerDevice(deviceId: string, cwd = process.cwd(), profile?: string): { ok: boolean; text: string } {
    const ownerId = deviceLabOwnerId(cwd, profile);
    const match = findOwnerDevice(ownerId, deviceId);
    if (!match) return { ok: false, text: `Device not found for owner ${ownerId}: ${deviceId}\n` };
    if (match.device.status !== "stopped" && match.device.status !== "detached") {
        return { ok: false, text: `Refusing to delete ${deviceId} while status is ${match.device.status || "unknown"}; run 'ccc devices stop ${deviceId}' first.\n` };
    }

    const remaining = match.devices.filter((device) => device.id !== deviceId);
    writeDevices(ownerId, match.backend.stateKey, remaining);
    return { ok: true, text: `deleted: ${deviceId}\nbackend: ${match.backend.name}\nowner: ${ownerId}\n` };
}

export function pruneOwnerDevices(cwd = process.cwd(), profile?: string): { ok: boolean; text: string } {
    const ownerId = deviceLabOwnerId(cwd, profile);
    const lines = [`owner: ${ownerId}`];
    let deleted = 0;
    for (const backend of DEVICE_BACKENDS) {
        const devices = readDevices(ownerId, backend.stateKey);
        const remaining = devices.filter((device) => {
            const prune = device.status === "stopped" || device.status === "detached";
            if (prune) {
                deleted += 1;
                lines.push(`pruned: ${device.id || "(unknown)"}  backend=${backend.name}`);
            }
            return !prune;
        });
        if (remaining.length !== devices.length) writeDevices(ownerId, backend.stateKey, remaining);
    }
    if (deleted === 0) lines.push("pruned: 0");
    return { ok: true, text: `${lines.join("\n")}\n` };
}

export function stopAllOwnerDevices(timeoutMs = 5000): { ok: boolean; text: string } {
    const lines = ["admin: stop --all"];
    let stopped = 0;
    let skipped = 0;
    let failed = 0;
    for (const ownerId of allOwnerIds()) {
        lines.push(`owner: ${ownerId}`);
        for (const backend of DEVICE_BACKENDS) {
            const devices = readDevices(ownerId, backend.stateKey);
            let changed = false;
            const updated = devices.map((device, index) => {
                if (!device.id || !shouldCleanupDevice(backend, device)) {
                    skipped += 1;
                    lines.push(`skipped: ${device.id || "(unknown)"}  backend=${backend.name}  status=${device.status || "unknown"}`);
                    return device;
                }

                const commands = stopOwnedDevice({ backend, devices, index, device }, timeoutMs);
                if (lifecycleStopFailed(backend, device, commands)) {
                    failed += 1;
                    lines.push(`failed: ${device.id}  backend=${backend.name}  previous=${device.status || "unknown"}`);
                    for (const result of commands) lines.push(`command: ${result.command} -> ${result.status ?? "unknown"}`);
                    return device;
                }

                releasePhysicalLeaseForOwner(ownerId, backend, device);
                stopped += 1;
                changed = true;
                lines.push(`stopped: ${device.id}  backend=${backend.name}  previous=${device.status || "unknown"}`);
                for (const result of commands) lines.push(`command: ${result.command} -> ${result.status ?? "unknown"}`);
                return cleanedDevice(backend, device);
            });
            if (changed) writeDevices(ownerId, backend.stateKey, updated);
        }
    }
    if (stopped === 0) lines.push("stopped: 0");
    if (failed > 0) lines.push(`failed: ${failed}`);
    lines.push(`skipped: ${skipped}`);
    return { ok: failed === 0, text: `${lines.join("\n")}\n` };
}

export function pruneAllOwnerDevices(): { ok: boolean; text: string } {
    const lines = ["admin: prune"];
    let deleted = 0;
    for (const ownerId of allOwnerIds()) {
        lines.push(`owner: ${ownerId}`);
        for (const backend of DEVICE_BACKENDS) {
            const devices = readDevices(ownerId, backend.stateKey);
            const remaining = devices.filter((device) => {
                const prune = device.status === "stopped" || device.status === "detached";
                if (prune) {
                    releasePhysicalLeaseForOwner(ownerId, backend, device);
                    deleted += 1;
                    lines.push(`pruned: ${device.id || "(unknown)"}  backend=${backend.name}`);
                }
                return !prune;
            });
            if (remaining.length !== devices.length) writeDevices(ownerId, backend.stateKey, remaining);
        }
    }
    if (deleted === 0) lines.push("pruned: 0");
    return { ok: true, text: `${lines.join("\n")}\n` };
}

export function formatDevicesStatus(cwd = process.cwd(), profile?: string): string {
    const snapshot = deviceLabSnapshot(cwd, profile);
    const lines = [
        "=== CCC Devices Status ===",
        "",
        `owner: ${snapshot.ownerId}`,
        "",
        "Backends:",
    ];
    for (const backend of snapshot.backends) {
        lines.push(`  ${backend.name}: ${backend.devices.length} device(s), ${backend.available ? "available" : `missing ${backend.missing.join(", ")}`}`);
    }
    return `${lines.join("\n")}\n`;
}

export function formatDevicesList(cwd = process.cwd(), profile?: string): string {
    const snapshot = deviceLabSnapshot(cwd, profile);
    const lines = [
        "=== CCC Devices ===",
        "",
        `owner: ${snapshot.ownerId}`,
        "",
    ];
    for (const backend of snapshot.backends) {
        lines.push(`${backend.name}:`);
        if (backend.devices.length === 0) {
            lines.push("  (none)");
        } else {
            for (const device of backend.devices) lines.push(`  ${deviceLabel(device)}`);
        }
    }
    return `${lines.join("\n")}\n`;
}

export function formatDevicesAdminListAll(): string {
    const snapshot = deviceLabAllOwnersSnapshot();
    const lines = [
        "=== CCC Devices Admin: All Owners ===",
        "",
    ];
    if (snapshot.owners.length === 0) {
        lines.push("(none)");
        return `${lines.join("\n")}\n`;
    }
    for (const owner of snapshot.owners) {
        lines.push(`owner: ${owner.ownerId}`);
        for (const backend of owner.backends) {
            lines.push(`${backend.name}:`);
            if (backend.devices.length === 0) {
                lines.push("  (none)");
            } else {
                for (const device of backend.devices) lines.push(`  ${deviceLabel(device)}`);
            }
        }
        lines.push("");
    }
    return `${lines.join("\n").trimEnd()}\n`;
}

export function formatDevicesBackends(cwd = process.cwd(), profile?: string): string {
    const snapshot = deviceLabSnapshot(cwd, profile);
    const lines = [
        "=== CCC Device Backends ===",
        "",
        `owner: ${snapshot.ownerId}`,
        "",
    ];
    for (const backend of snapshot.backends) {
        lines.push(`${backend.name}:`);
        lines.push(`  status: ${backend.available ? "available" : "missing-prerequisites"}`);
        for (const [tool, path] of Object.entries(backend.tools)) {
            lines.push(`  ${tool}: ${path || "missing"}`);
        }
    }
    return `${lines.join("\n")}\n`;
}

export function formatDevicesDoctor(cwd = process.cwd(), profile?: string): string {
    const snapshot = deviceLabSnapshot(cwd, profile);
    const bench = deviceLabBenchHealth(cwd, profile);
    const lines = [
        "=== CCC Devices Doctor ===",
        "",
        `owner: ${snapshot.ownerId}`,
        "",
        "Device-lab MCP: managed by CCC when containers are started",
        "Startup policy: lazy; these diagnostics do not start devices",
        "",
    ];
    for (const backend of snapshot.backends) {
        if (backend.available) {
            lines.push(`${backend.name}: ok`);
        } else {
            lines.push(`${backend.name}: missing ${backend.missing.join(", ")}`);
        }
    }
    lines.push("");
    lines.push("Lab bench health:");
    for (const backend of bench.backends) {
        lines.push(`${backend.backend}: ${backend.status} - ${backend.detail}`);
        if (backend.devices.length === 0) {
            lines.push("  (no current-owner attached physical devices)");
            continue;
        }
        for (const device of backend.devices) {
            const hardware = device.hardwareId ? ` hardware=${device.hardwareId}` : "";
            lines.push(`  ${device.deviceId}: ${device.status}${hardware} inventory=${device.inventoryState} - ${device.detail}`);
        }
    }
    return `${lines.join("\n")}\n`;
}

export function formatDevicesSmoke(cwd = process.cwd(), timeoutMs = 5000, profile?: string, options: SmokeOptions = {}): string {
    const smoke = deviceLabSmoke(cwd, timeoutMs, profile, options);
    const lines = [
        "=== CCC Devices Smoke ===",
        "",
        `owner: ${smoke.ownerId}`,
        "Startup policy: lazy; smoke checks do not start devices",
        "",
    ];
    if (smoke.mode === "real-provider") {
        lines.splice(4, 0, "mode: real-provider (explicit opt-in)", "Real provider policy: bounded readiness/inventory commands only; no devices are created, started, stopped, or deleted");
    }
    for (const result of smoke.results) {
        lines.push(`${result.backend}: ${result.status} - ${result.detail}`);
        for (const command of result.commands || []) {
            lines.push(`  ${command.command} -> ${command.status ?? "unknown"}`);
        }
    }
    return `${lines.join("\n")}\n`;
}

export function devicesCli(args: string[], cwd = process.cwd(), profile?: string): number {
    const subcommand = args[0] || "status";
    switch (subcommand) {
        case "status":
            console.log(formatDevicesStatus(cwd, profile));
            return 0;
        case "list":
            console.log(formatDevicesList(cwd, profile));
            return 0;
        case "backends":
            console.log(formatDevicesBackends(cwd, profile));
            return 0;
        case "doctor":
            console.log(formatDevicesDoctor(cwd, profile));
            return 0;
        case "smoke":
            {
                const parsed = parseDevicesSmokeArgs(args.slice(1));
                if (!parsed.ok) {
                    console.error(parsed.message);
                    return 1;
                }
                console.log(formatDevicesSmoke(cwd, parsed.timeoutMs, profile, { mode: parsed.mode }));
            }
            return 0;
        case "stop": {
            const deviceId = args[1];
            if (!deviceId) {
                console.error("Usage: ccc devices stop <device-id>");
                return 1;
            }
            const result = stopOwnerDevice(deviceId, cwd, profile);
            (result.ok ? console.log : console.error)(result.text);
            return result.ok ? 0 : 1;
        }
        case "delete": {
            const deviceId = args[1];
            if (!deviceId) {
                console.error("Usage: ccc devices delete <device-id>");
                return 1;
            }
            const result = deleteOwnerDevice(deviceId, cwd, profile);
            (result.ok ? console.log : console.error)(result.text);
            return result.ok ? 0 : 1;
        }
        case "prune": {
            const result = pruneOwnerDevices(cwd, profile);
            console.log(result.text);
            return 0;
        }
        case "admin": {
            const adminCommand = args[1];
            if (adminCommand === "list" && args[2] === "--all" && args.length === 3) {
                console.log(formatDevicesAdminListAll());
                return 0;
            }
            if (adminCommand === "stop" && args[2] === "--all" && args.length === 3) {
                const result = stopAllOwnerDevices();
                console.log(result.text);
                return result.ok ? 0 : 1;
            }
            if (adminCommand === "prune" && args.length === 2) {
                const result = pruneAllOwnerDevices();
                console.log(result.text);
                return 0;
            }
            console.error("Usage: ccc devices admin <list --all|stop --all|prune>");
            return 1;
        }
        case "broker":
            return deviceBrokerCli(args.slice(1), cwd, profile);
        default:
            console.error("Usage: ccc devices <status|list|backends|doctor|smoke|stop|delete|prune|admin|broker>");
            return 1;
    }
}
