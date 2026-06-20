import { createHash, randomBytes, randomUUID } from "crypto";
import { spawn, spawnSync } from "child_process";
import { accessSync, chmodSync, closeSync, constants as fsConstants, existsSync, mkdirSync, openSync, readdirSync, readFileSync, statSync, unlinkSync, writeFileSync } from "fs";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "http";
import { homedir, hostname } from "os";
import { delimiter, dirname, join } from "path";
import { deviceLabOwnerId as canonicalDeviceLabOwnerId } from "./device-lab-owner.js";

export const DEVICE_BROKER_DEFAULT_HOST = "127.0.0.1";
export const DEVICE_BROKER_DEFAULT_PORT = 17373;
export const DEVICE_BROKER_NAME = "ccc-device-broker";
export const DEVICE_BROKER_RPC_BODY_LIMIT = 64 * 1024;
export const DEVICE_BROKER_INVENTORY_FILE_LIMIT = 256 * 1024;
export const DEVICE_BROKER_INVENTORY_DEVICE_LIMIT = 200;
export const DEVICE_BROKER_COMMAND_TIMEOUT_MS = 5000;
export const DEVICE_BROKER_COMMAND_OUTPUT_LIMIT = 32 * 1024;
const DEVICE_BROKER_DETACHED_READY_MS = 150;
const DEVICE_BROKER_RECORDING_STOP_TIMEOUT_MS = 3000;
const DEVICE_BROKER_PHYSICAL_LEASE_TTL_MS = 60 * 60 * 1000;
const DEVICE_BROKER_PHYSICAL_LEASE_MIN_TTL_MS = 30 * 1000;
const DEVICE_BROKER_PHYSICAL_LEASE_MAX_TTL_MS = 24 * 60 * 60 * 1000;
const DEVICE_BROKER_PHYSICAL_LEASE_HEARTBEAT_INTERVAL_MS = 5 * 60 * 1000;
const DEVICE_BROKER_BACKEND_STATE_KEYS = ["android", "android-device", "ios", "ios-device", "windows", "macos"];
const DEVICE_BROKER_PHYSICAL_BACKENDS = new Set(["android-device", "ios-device"]);
const DEVICE_BROKER_MACOS_PROVIDERS = new Set(["tart", "vz", "utmctl"]);
const DEVICE_BROKER_COMMAND_BACKENDS = new Map([
    ["android-emulator", "android"],
    ["android-device", "android-device"],
    ["ios-simulator", "ios"],
    ["ios-device", "ios-device"],
    ["windows-sandbox", "windows"],
    ["macos-vm", "macos"],
]);
const DEVICE_BROKER_APPIUM_BACKENDS = new Map([
    ["android-emulator", "android"],
    ["android-device", "android-device"],
    ["ios-simulator", "ios"],
    ["ios-device", "ios-device"],
]);
const DEVICE_BROKER_STATE_BACKENDS = new Map([...DEVICE_BROKER_COMMAND_BACKENDS].map(([backend, stateKey]) => [stateKey, backend]));
const DEVICE_BROKER_LIFECYCLE_COMMANDS = new Set(["device_status", "device_start", "device_stop", "device_delete"]);
const LIFECYCLE_METHOD_RE = /^(device|mobile)\./;
const DEVICE_BROKER_TOOL_METHODS = new Set(["device_inventory", "device_record_video_status", "device_record_video_start", "device_record_video_stop"]);
const DEVICE_BROKER_SERVICE_ACTIONS = new Set(["status", "install", "uninstall", "start", "stop"]);
const DEVICE_BROKER_APPLE_TRUST_ACTIONS = new Set(["status", "pair", "connect"]);
const DEVICE_BROKER_RECORDING_PROVIDERS = new Map([
    ["android", "adb-screenrecord"],
    ["android-device", "adb-screenrecord"],
    ["ios", "simctl-recordVideo"],
    ["windows", "windows-helper-frame-archive"],
    ["macos", "ssh-screencapture-video"],
]);
const DEVICE_BROKER_APPIUM_REQUEST_ALLOWLIST = new Map<string, ReadonlySet<"GET" | "POST" | "DELETE">>([
    ["/source", new Set(["GET"])],
    ["/screenshot", new Set(["GET"])],
    ["/actions", new Set(["POST"])],
    ["/keys", new Set(["POST"])],
    ["/back", new Set(["POST"])],
    ["/orientation", new Set(["POST"])],
    ["/url", new Set(["POST"])],
    ["/location", new Set(["POST"])],
    ["/execute/sync", new Set(["POST"])],
    ["/appium/device/press_keycode", new Set(["POST"])],
    ["/appium/device/install_app", new Set(["POST"])],
    ["/appium/device/activate_app", new Set(["POST"])],
    ["/appium/device/remove_app", new Set(["POST"])],
    ["/appium/device/terminate_app", new Set(["POST"])],
    ["/appium/device/set_clipboard", new Set(["POST"])],
    ["/appium/device/get_clipboard", new Set(["POST"])],
    ["/appium/device/app_state", new Set(["POST"])],
]);

export interface DeviceBrokerOptions {
    cwd?: string;
    profile?: string;
    host?: string;
    port?: number;
    startedAt?: string;
    ownerId?: string;
    providerPaths?: Record<string, string>;
    commandTimeoutMs?: number;
    commandRunner?: ProviderCommandRunner;
    platform?: NodeJS.Platform;
    cliPath?: string;
}

type BrokerRpcResult = { status: number; payload: unknown };
type LeaseParamError = { ok: false; status: number; error: string; allowed?: string[] };
type LeaseParamSuccess = {
    ok: true;
    backend: string;
    hardwareId: string;
    deviceId: string | null;
    connection: string;
    transport: object;
    ttlMs: number;
};
type CommandParamError = { ok: false; status: number; error: string; allowed?: string[] };
type CommandParamSuccess = {
    ok: true;
    backend: string;
    stateKey: string;
    command: string;
    deviceId: string;
    force: boolean;
    dryRun: boolean;
};
type AppiumParamError = { ok: false; status: number; error: string; allowed?: string[] };
type AppiumParamSuccess = {
    ok: true;
    backend: string;
    stateKey: string;
    deviceId: string;
};
type AppiumListParamSuccess = {
    ok: true;
    backend: string;
    stateKey: string;
};
type AppiumMetadataResult = { ok: true; appium: Record<string, unknown> } | { ok: false; status: number; error: string };
type AppiumRequestParamError = { ok: false; status: number; error: string; allowed?: string[] };
type AppiumRequestParamSuccess = AppiumParamSuccess & {
    method: "GET" | "POST" | "DELETE";
    path: string;
    body: unknown;
};
type AppiumRequestBodyValidation = { ok: true } | { ok: false; status: number; error: string; allowed?: string[] };
type DeviceToolParamError = { ok: false; status: number; error: string; allowed?: string[]; supported?: string[] };
type DeviceToolParamSuccess = {
    ok: true;
    tool: string;
    backend: string | null;
    stateKey: string | null;
    deviceId: string | null;
    remotePath: string | null;
    localPath: string | null;
    timeLimitSec: number | null;
};
type AttachParamError = { ok: false; status: number; error: string; allowed?: string[] };
type AttachParamSuccess = {
    ok: true;
    backend: string;
    stateKey: string;
    deviceId: string;
    name: string | null;
    serial: string | null;
    udid: string | null;
    connection: string;
    connectionProvided: boolean;
    host: string | null;
    port: number | null;
};
type AppleTrustParamError = { ok: false; status: number; error: string; allowed?: string[] };
type AppleTrustParamSuccess = {
    ok: true;
    action: string;
    backend: "ios-device";
    udid: string | null;
};
type ProviderCommand = {
    mode: "exec" | "detached" | "noop";
    provider: string;
    executable?: string;
    args?: string[];
    reason?: string;
    sandboxId?: string;
};
type ProviderCommandResult = {
    mode: string;
    provider: string;
    executable?: string;
    args?: string[];
    status?: number | null;
    signal?: string | null;
    stdout?: string;
    stderr?: string;
    error?: string;
    pid?: number;
    timedOut?: boolean;
};
type ProviderCommandRunner = (command: ProviderCommand, options: { timeoutMs: number; outputLimit: number }) => ProviderCommandResult;
type ServiceAction = "status" | "install" | "uninstall" | "start" | "stop";
type ServicePlan = {
    supported: boolean;
    platform: NodeJS.Platform;
    manager: string;
    serviceName: string;
    definitionPath: string | null;
    command: string[];
    diagnostics: string[];
    files: { path: string; content: string }[];
    commands: ProviderCommand[];
};
type ServiceOwnerRecord = {
    ownerId: string;
    serviceName: string;
    manager: string;
    installedAt: string;
    updatedAt: string;
};

function brokerRoot(): string {
    return join(homedir(), ".ccc/devices");
}

function deviceBrokerPersistence(ownerId: string) {
    const root = brokerRoot();
    const ownerRoot = join(root, "owners", ownerId);
    const backendRoots = Object.fromEntries(DEVICE_BROKER_BACKEND_STATE_KEYS.map((stateKey) => [stateKey, join(ownerRoot, stateKey)]));
    return {
        root,
        durableAcrossContainerRecreation: true,
        environmentVariablesRequired: false,
        ownerScoped: {
            ownerRoot,
            backendRoots,
            deviceDefinitions: Object.fromEntries(DEVICE_BROKER_BACKEND_STATE_KEYS.map((stateKey) => [stateKey, join(ownerRoot, stateKey, "devices.json")])),
            appiumMetadata: "stored on owner device records as appium; host-broker-owned server processes include processOwner=host-broker and startedBy=broker.appium.start",
            recordings: {
                android: join(ownerRoot, "android", "<device-id>", "recordings"),
                ios: join(ownerRoot, "ios", "<device-id>", "recordings"),
                windows: join(ownerRoot, "windows", "<device-id>", "recordings"),
                macos: join(ownerRoot, "macos", "<device-id>", "recordings"),
                metadata: "stored on owner device records as recording",
            },
            helpers: {
                windows: join(ownerRoot, "windows", "<device-id>", "tools"),
                macos: join(ownerRoot, "macos", "<device-id>", "tools"),
            },
            images: {
                androidAvd: "host Android SDK AVD storage; CCC stores only owner-prefixed avdName metadata in owner devices",
                iosSimulator: "host CoreSimulator storage; CCC stores only owner-prefixed simulatorName/UDID metadata in owner devices",
                macosVm: "provider-owned VM instances named from ccc-<owner-id>-<device-id>; metadata is stored under the macos owner root",
                windowsSandbox: "ephemeral Windows Sandbox instances; CCC stores owner-scoped .wsb/helper/scratch metadata under the windows owner root",
            },
            snapshots: {
                macosVm: "Tart snapshots are represented by owner-scoped provider clones recorded on the macos device definition",
            },
        },
        brokerScoped: {
            brokerRoot: join(root, "broker"),
            authRoot: join(root, "broker", "auth"),
            locksRoot: join(root, "broker", "locks"),
            logsRoot: join(root, "broker", "logs"),
            serviceRoot: join(root, "broker", "service"),
            runtimeFile: join(root, "broker", "runtime.json"),
        },
        hostToolchains: {
            ownership: "host-owned",
            discovery: "PATH plus explicit providerPaths supplied by CCC tests or host integrations",
            appium: "host Appium executable is discovered through PATH/providerPaths; broker stores only owner-scoped process/session metadata",
            androidSdk: "host Android SDK/emulator/adb/avdmanager state is not deleted by owner cleanup",
            xcode: "host Xcode/xcrun/simctl/xctrace/devicectl state is not deleted by owner cleanup",
            windowsSandbox: "host Windows Sandbox feature and wsb command are not deleted by owner cleanup",
            macosVmProviders: "host tart/vz/utmctl installations and provider image catalogs are not deleted by owner cleanup",
        },
        cleanupBoundary: {
            ownerCleanupMayMutate: [ownerRoot, join(root, "physical-leases", "<backend>", "locks", "<hardware-id>.json")],
            ownerCleanupPreserves: [
                join(root, "owners", "<foreign-owner-id>"),
                join(root, "broker", "auth"),
                join(root, "broker", "service"),
                join(root, "broker", "logs"),
                "host SDKs, Appium packages, Xcode, Windows Sandbox, and VM provider installations",
                "shared/base VM images and host provider catalogs",
            ],
            staleMetadataPolicy: "owner cleanup clears stale owner appium/recording metadata and retries provider stops without deleting shared toolchain caches or foreign owner state",
        },
        diagnostics: [
            "If a CCC container is recreated, broker state remains under the host user home at ~/.ccc/devices.",
            "If host toolchains are missing after recreation, status/smoke commands report missing prerequisites instead of silently recreating devices.",
            "Owner cleanup is scoped to the current owner namespace and physical leases for that owner.",
        ],
    };
}

function deviceBrokerOwnerId(cwd: string, profile?: string): string {
    return canonicalDeviceLabOwnerId(cwd || "/project", profile);
}

export function deviceBrokerOwnerToken(ownerId: string): string {
    const secret = deviceBrokerOwnerSecret(ownerId);
    return createHash("sha256").update(`${DEVICE_BROKER_NAME}:owner:${ownerId}:secret:${secret}`).digest("hex");
}

export function deviceBrokerAuthSecretFile(ownerId: string): string {
    if (!/^[a-f0-9]{16}$/.test(ownerId)) throw new Error("invalid-owner-id");
    return join(brokerRoot(), "broker", "auth", `${ownerId}.json`);
}

export function deviceBrokerOwnerSecret(ownerId: string): string {
    const file = deviceBrokerAuthSecretFile(ownerId);
    try {
        if (existsSync(file)) {
            const parsed = JSON.parse(readFileSync(file, "utf8")) as { secret?: unknown };
            if (typeof parsed.secret === "string" && /^[a-f0-9]{64}$/.test(parsed.secret)) {
                try { chmodSync(file, 0o600); } catch { /* best effort on non-POSIX filesystems */ }
                return parsed.secret;
            }
        }
    } catch {
        // Replace unreadable/invalid auth metadata with a fresh owner secret.
    }
    const secret = randomBytes(32).toString("hex");
    mkdirSync(join(brokerRoot(), "broker", "auth"), { recursive: true });
    writeFileSync(file, JSON.stringify({
        ownerId,
        secret,
        createdAt: new Date().toISOString(),
        version: 1,
    }, null, 2), { mode: 0o600 });
    try { chmodSync(file, 0o600); } catch { /* best effort on non-POSIX filesystems */ }
    return secret;
}

function normalizeBrokerOptions(options: DeviceBrokerOptions = {}) {
    const cwd = options.cwd || process.cwd();
    const host = options.host || DEVICE_BROKER_DEFAULT_HOST;
    const port = Number.isInteger(options.port) ? Number(options.port) : DEVICE_BROKER_DEFAULT_PORT;
    const startedAt = options.startedAt || new Date().toISOString();
    const commandTimeoutMs = Number.isFinite(options.commandTimeoutMs)
        ? Math.min(30000, Math.max(1, Number(options.commandTimeoutMs)))
        : DEVICE_BROKER_COMMAND_TIMEOUT_MS;
    return {
        cwd,
        host,
        port,
        startedAt,
        providerPaths: options.providerPaths || {},
        commandTimeoutMs,
        commandRunner: options.commandRunner || defaultProviderCommandRunner,
        usesDefaultCommandRunner: !options.commandRunner,
        platform: options.platform || process.platform,
        cliPath: options.cliPath || process.argv[1] || "ccc",
    };
}

export function deviceBrokerStatus(options: DeviceBrokerOptions = {}) {
    const normalized = normalizeBrokerOptions(options);
    const ownerId = options.ownerId || deviceBrokerOwnerId(normalized.cwd, options.profile);
    const root = brokerRoot();
    const service = deviceBrokerServicePlan(normalized);
    const serviceOwner = readServiceOwner();
    return {
        name: DEVICE_BROKER_NAME,
        host: normalized.host,
        port: normalized.port,
        url: `http://${normalized.host}:${normalized.port}`,
        ownerId,
        hostId: hostname(),
        mode: "host-broker-daemon",
        lazy: true,
        startupPolicy: "manual CLI serve or explicit MCP autolaunch; never starts device providers on daemon startup",
        startedAt: normalized.startedAt,
        state: {
            root,
            ownerRoot: join(root, "owners", ownerId),
            brokerRoot: join(root, "broker"),
            locksRoot: join(root, "broker", "locks"),
            logsRoot: join(root, "broker", "logs"),
        },
        persistence: deviceBrokerPersistence(ownerId),
        serviceManager: {
            supported: service.supported,
            platform: service.platform,
            manager: service.manager,
            serviceName: service.serviceName,
            definitionPath: service.definitionPath,
            command: service.command,
            diagnostics: service.diagnostics,
            owner: serviceOwner,
            ownedByCurrentOwner: serviceOwner?.ownerId === ownerId,
            actions: [...DEVICE_BROKER_SERVICE_ACTIONS],
        },
        implemented: [
            "http-health",
            "http-status",
            "http-owner-rpc",
            "owner-token-guard",
            "http-physical-lease-api",
            "http-physical-attach-api",
            "http-lifecycle-command-plan",
            "http-readonly-device-tool-routing",
            "http-recording-device-tool-routing",
            "http-appium-process-api",
            "http-appium-webdriver-session-api",
            "bounded-appium-webdriver-request-proxy",
            "owner-runtime-cleanup-rpc",
            "high-level-mobile-broker-routing-compatible",
            "bounded-provider-command-execution",
            "explicit-mcp-autolaunch-compatible",
            "owner-state-path-reporting",
            "zero-config-default-port",
            "secret-backed-owner-token-auth",
            "host-service-manager-diagnostics",
            "host-service-manager-explicit-actions",
        ],
        deferred: [],
    };
}

function serviceNameForPlatform(platform: NodeJS.Platform): string {
    if (platform === "darwin") return "com.ccc.device-broker";
    if (platform === "win32") return "CCC Device Broker";
    return "ccc-device-broker";
}

function serviceCommand(normalized: ReturnType<typeof normalizeBrokerOptions>): string[] {
    return [
        process.execPath,
        normalized.cliPath,
        "devices",
        "broker",
        "serve",
        "--host",
        normalized.host,
        "--port",
        String(normalized.port),
    ];
}

function serviceLogPath(name: "out" | "err"): string {
    return join(brokerRoot(), "broker", "logs", `service.${name}.log`);
}

function serviceOwnerFile(): string {
    return join(brokerRoot(), "broker", "service", "owner.json");
}

function readServiceOwner(): ServiceOwnerRecord | null {
    try {
        if (!existsSync(serviceOwnerFile())) return null;
        const parsed = JSON.parse(readFileSync(serviceOwnerFile(), "utf8")) as Partial<ServiceOwnerRecord>;
        if (
            typeof parsed.ownerId === "string"
            && /^[a-f0-9]{16}$/.test(parsed.ownerId)
            && typeof parsed.serviceName === "string"
            && typeof parsed.manager === "string"
        ) {
            return {
                ownerId: parsed.ownerId,
                serviceName: parsed.serviceName,
                manager: parsed.manager,
                installedAt: typeof parsed.installedAt === "string" ? parsed.installedAt : new Date(0).toISOString(),
                updatedAt: typeof parsed.updatedAt === "string" ? parsed.updatedAt : new Date(0).toISOString(),
            };
        }
    } catch {
        // Invalid service owner metadata is treated as absent.
    }
    return null;
}

function writeServiceOwner(ownerId: string, plan: ServicePlan): ServiceOwnerRecord {
    const existing = readServiceOwner();
    const now = new Date().toISOString();
    const record = {
        ownerId,
        serviceName: plan.serviceName,
        manager: plan.manager,
        installedAt: existing?.ownerId === ownerId ? existing.installedAt : now,
        updatedAt: now,
    };
    mkdirSync(dirname(serviceOwnerFile()), { recursive: true });
    writeFileSync(serviceOwnerFile(), JSON.stringify(record, null, 2), { mode: 0o600 });
    try { chmodSync(serviceOwnerFile(), 0o600); } catch { /* best effort on non-POSIX filesystems */ }
    return record;
}

function removeServiceOwner(ownerId: string): void {
    const existing = readServiceOwner();
    if (existing && existing.ownerId !== ownerId) return;
    try { unlinkSync(serviceOwnerFile()); } catch { /* already absent */ }
}

function xmlEscape(value: string): string {
    return value
        .replace(/&/g, "&amp;")
        .replace(/</g, "&lt;")
        .replace(/>/g, "&gt;")
        .replace(/"/g, "&quot;")
        .replace(/'/g, "&apos;");
}

function systemdQuote(value: string): string {
    return `"${value.replace(/\\/g, "\\\\").replace(/"/g, "\\\"")}"`;
}

function psQuote(value: string): string {
    return `'${value.replace(/'/g, "''")}'`;
}

function windowsArgQuote(value: string): string {
    return `"${value.replace(/"/g, "\\\"")}"`;
}

function providerExecutable(name: string, normalized: ReturnType<typeof normalizeBrokerOptions>): string | null {
    const injected = normalized.providerPaths[name];
    if (injected) return injected;
    return executableExists(name) ? name : null;
}

function serviceProviderCommand(provider: string, executable: string | null, args: string[]): ProviderCommand {
    if (!executable) return { mode: "noop", provider, reason: `${provider} unavailable` };
    return { mode: "exec", provider, executable, args };
}

function linuxServicePlan(normalized: ReturnType<typeof normalizeBrokerOptions>): ServicePlan {
    const executable = providerExecutable("systemctl", normalized);
    const serviceName = `${serviceNameForPlatform("linux")}.service`;
    const definitionPath = join(homedir(), ".config", "systemd", "user", serviceName);
    const command = serviceCommand(normalized);
    const content = [
        "[Unit]",
        "Description=CCC Device Broker",
        "Documentation=https://github.com/anthropics/claude-code",
        "",
        "[Service]",
        "Type=simple",
        `WorkingDirectory=${systemdQuote(normalized.cwd)}`,
        `ExecStart=${command.map(systemdQuote).join(" ")}`,
        "Restart=on-failure",
        "RestartSec=2",
        `StandardOutput=append:${serviceLogPath("out")}`,
        `StandardError=append:${serviceLogPath("err")}`,
        "",
        "[Install]",
        "WantedBy=default.target",
        "",
    ].join("\n");
    return {
        supported: Boolean(executable),
        platform: "linux",
        manager: "systemd-user",
        serviceName,
        definitionPath,
        command,
        diagnostics: executable ? [] : ["systemctl not found; user systemd service management is unavailable"],
        files: [{ path: definitionPath, content }],
        commands: [],
    };
}

function macosServicePlan(normalized: ReturnType<typeof normalizeBrokerOptions>): ServicePlan {
    const executable = providerExecutable("launchctl", normalized);
    const label = serviceNameForPlatform("darwin");
    const definitionPath = join(homedir(), "Library", "LaunchAgents", `${label}.plist`);
    const command = serviceCommand(normalized);
    const array = command.map((arg) => `        <string>${xmlEscape(arg)}</string>`).join("\n");
    const content = [
        "<?xml version=\"1.0\" encoding=\"UTF-8\"?>",
        "<!DOCTYPE plist PUBLIC \"-//Apple//DTD PLIST 1.0//EN\" \"http://www.apple.com/DTDs/PropertyList-1.0.dtd\">",
        "<plist version=\"1.0\">",
        "<dict>",
        "    <key>Label</key>",
        `    <string>${xmlEscape(label)}</string>`,
        "    <key>ProgramArguments</key>",
        "    <array>",
        array,
        "    </array>",
        "    <key>WorkingDirectory</key>",
        `    <string>${xmlEscape(normalized.cwd)}</string>`,
        "    <key>RunAtLoad</key>",
        "    <false/>",
        "    <key>KeepAlive</key>",
        "    <false/>",
        "    <key>StandardOutPath</key>",
        `    <string>${xmlEscape(serviceLogPath("out"))}</string>`,
        "    <key>StandardErrorPath</key>",
        `    <string>${xmlEscape(serviceLogPath("err"))}</string>`,
        "</dict>",
        "</plist>",
        "",
    ].join("\n");
    return {
        supported: Boolean(executable),
        platform: "darwin",
        manager: "launchd-user",
        serviceName: label,
        definitionPath,
        command,
        diagnostics: executable ? [] : ["launchctl not found; launchd service management is unavailable"],
        files: [{ path: definitionPath, content }],
        commands: [],
    };
}

function windowsServicePlan(normalized: ReturnType<typeof normalizeBrokerOptions>): ServicePlan {
    const executable = providerExecutable("powershell.exe", normalized) || providerExecutable("pwsh", normalized) || providerExecutable("powershell", normalized);
    const serviceName = serviceNameForPlatform("win32");
    const command = serviceCommand(normalized);
    return {
        supported: Boolean(executable),
        platform: "win32",
        manager: "scheduled-task",
        serviceName,
        definitionPath: null,
        command,
        diagnostics: executable ? [] : ["PowerShell not found; Windows scheduled task service management is unavailable"],
        files: [],
        commands: [],
    };
}

function unsupportedServicePlan(normalized: ReturnType<typeof normalizeBrokerOptions>): ServicePlan {
    const platform = normalized.platform;
    return {
        supported: false,
        platform,
        manager: "unsupported",
        serviceName: serviceNameForPlatform(platform),
        definitionPath: null,
        command: serviceCommand(normalized),
        diagnostics: [`unsupported host platform for broker service management: ${platform}`],
        files: [],
        commands: [],
    };
}

function deviceBrokerServicePlan(normalized: ReturnType<typeof normalizeBrokerOptions>): ServicePlan {
    if (normalized.platform === "darwin") return macosServicePlan(normalized);
    if (normalized.platform === "win32") return windowsServicePlan(normalized);
    if (normalized.platform === "linux") return linuxServicePlan(normalized);
    return unsupportedServicePlan(normalized);
}

function serviceCommandsFor(action: ServiceAction, plan: ServicePlan, normalized: ReturnType<typeof normalizeBrokerOptions>): ProviderCommand[] {
    if (!plan.supported) return [];
    if (plan.platform === "linux") {
        const executable = providerExecutable("systemctl", normalized);
        if (action === "status") return [
            serviceProviderCommand("systemctl", executable, ["--user", "is-active", plan.serviceName]),
            serviceProviderCommand("systemctl", executable, ["--user", "is-enabled", plan.serviceName]),
        ];
        if (action === "install") return [
            serviceProviderCommand("systemctl", executable, ["--user", "daemon-reload"]),
            serviceProviderCommand("systemctl", executable, ["--user", "enable", plan.serviceName]),
        ];
        if (action === "uninstall") return [
            serviceProviderCommand("systemctl", executable, ["--user", "disable", "--now", plan.serviceName]),
            serviceProviderCommand("systemctl", executable, ["--user", "daemon-reload"]),
        ];
        return [serviceProviderCommand("systemctl", executable, ["--user", action, plan.serviceName])];
    }
    if (plan.platform === "darwin") {
        const executable = providerExecutable("launchctl", normalized);
        const domain = `gui/${typeof process.getuid === "function" ? process.getuid() : 0}`;
        const target = `${domain}/${plan.serviceName}`;
        if (action === "status") return [serviceProviderCommand("launchctl", executable, ["print", target])];
        if (action === "install") return [
            serviceProviderCommand("launchctl", executable, ["bootstrap", domain, plan.definitionPath || ""]),
            serviceProviderCommand("launchctl", executable, ["enable", target]),
        ];
        if (action === "uninstall") return [serviceProviderCommand("launchctl", executable, ["bootout", target])];
        if (action === "start") return [serviceProviderCommand("launchctl", executable, ["kickstart", "-k", target])];
        return [serviceProviderCommand("launchctl", executable, ["kill", "TERM", target])];
    }
    if (plan.platform === "win32") {
        const executable = providerExecutable("powershell.exe", normalized) || providerExecutable("pwsh", normalized) || providerExecutable("powershell", normalized);
        const task = psQuote(plan.serviceName);
        const node = psQuote(plan.command[0]);
        const nodeArgs = psQuote(plan.command.slice(1).map(windowsArgQuote).join(" "));
        const cwd = psQuote(normalized.cwd);
        const actionScript = `$action = New-ScheduledTaskAction -Execute ${node} -Argument ${nodeArgs} -WorkingDirectory ${cwd}; Register-ScheduledTask -TaskName ${task} -Action $action -Description 'CCC Device Broker' -Force | Out-Null`;
        const scripts: Record<ServiceAction, string> = {
            status: `Get-ScheduledTask -TaskName ${task} | Select-Object TaskName,State | ConvertTo-Json -Compress`,
            install: actionScript,
            uninstall: `Unregister-ScheduledTask -TaskName ${task} -Confirm:$false`,
            start: `Start-ScheduledTask -TaskName ${task}`,
            stop: `Stop-ScheduledTask -TaskName ${task}`,
        };
        return [serviceProviderCommand("powershell", executable, ["-NoProfile", "-ExecutionPolicy", "Bypass", "-Command", scripts[action]])];
    }
    return [];
}

export function deviceBrokerService(action: string = "status", options: DeviceBrokerOptions & { dryRun?: boolean } = {}) {
    const normalized = normalizeBrokerOptions(options);
    const ownerId = options.ownerId || deviceBrokerOwnerId(normalized.cwd, options.profile);
    const requested = DEVICE_BROKER_SERVICE_ACTIONS.has(action) ? action as ServiceAction : null;
    if (!requested) {
        return {
            ok: false,
            error: "invalid-service-action",
            action,
            allowed: [...DEVICE_BROKER_SERVICE_ACTIONS],
        };
    }
    const plan = deviceBrokerServicePlan(normalized);
    const commands = serviceCommandsFor(requested, plan, normalized);
    const dryRun = options.dryRun === true;
    const serviceOwner = readServiceOwner();
    const ownedByCurrentOwner = serviceOwner?.ownerId === ownerId;
    const mutating = requested !== "status";
    const installedBefore = plan.definitionPath ? existsSync(plan.definitionPath) : serviceOwner ? true : null;
    if (!plan.supported) {
        return {
            ok: false,
            ownerId,
            action: requested,
            dryRun,
            service: { ...plan, commands },
            serviceOwner,
            ownedByCurrentOwner,
            installed: installedBefore,
            running: null,
            results: [],
            changed: false,
            error: "service-manager-unsupported",
            diagnostics: plan.diagnostics,
        };
    }
    if (dryRun) {
        return {
            ok: true,
            ownerId,
            action: requested,
            dryRun,
            service: { ...plan, commands },
            serviceOwner,
            ownedByCurrentOwner,
            installed: installedBefore,
            running: null,
            results: [],
            changed: false,
            diagnostics: plan.diagnostics,
        };
    }
    if (mutating && serviceOwner && !ownedByCurrentOwner) {
        return {
            ok: false,
            ownerId,
            action: requested,
            dryRun,
            service: { ...plan, commands },
            serviceOwner,
            ownedByCurrentOwner,
            installed: installedBefore,
            running: null,
            results: [],
            changed: false,
            error: "service-manager-owned-by-another-owner",
            diagnostics: [`service manager is owned by ${serviceOwner.ownerId}`],
        };
    }
    if (mutating && requested !== "install" && !serviceOwner) {
        return {
            ok: false,
            ownerId,
            action: requested,
            dryRun,
            service: { ...plan, commands },
            serviceOwner,
            ownedByCurrentOwner,
            installed: installedBefore,
            running: null,
            results: [],
            changed: false,
            error: "service-manager-owner-missing",
            diagnostics: ["service manager has not been installed through CCC for this owner"],
        };
    }
    if (requested === "install") {
        mkdirSync(dirname(serviceLogPath("out")), { recursive: true });
        for (const file of plan.files) {
            mkdirSync(dirname(file.path), { recursive: true });
            writeFileSync(file.path, file.content);
        }
        writeServiceOwner(ownerId, plan);
    }
    const results = commands.map((command) => normalized.commandRunner(command, {
        timeoutMs: normalized.commandTimeoutMs,
        outputLimit: DEVICE_BROKER_COMMAND_OUTPUT_LIMIT,
    }));
    const ok = requested === "status" ? true : results.every(commandSucceeded);
    if (ok && requested === "uninstall" && plan.definitionPath) {
        try { unlinkSync(plan.definitionPath); } catch { /* Already absent or not removable; command result carries manager diagnostics. */ }
    }
    if (ok && requested === "uninstall") removeServiceOwner(ownerId);
    const serviceOwnerAfter = readServiceOwner();
    const installedAfter = plan.definitionPath ? existsSync(plan.definitionPath) : serviceOwnerAfter ? true : null;
    const running = requested === "status" && results.length > 0 ? commandSucceeded(results[0]) : null;
    return {
        ok,
        ownerId,
        action: requested,
        dryRun,
        service: { ...plan, commands },
        serviceOwner: serviceOwnerAfter,
        ownedByCurrentOwner: serviceOwnerAfter?.ownerId === ownerId,
        installed: installedAfter,
        installedBefore,
        running,
        results,
        changed: requested === "install" ? installedAfter === true : requested === "uninstall" ? Boolean(installedBefore) && !installedAfter : results.some(commandSucceeded),
        diagnostics: plan.diagnostics,
        ...(ok ? {} : { error: "service-manager-command-failed" }),
    };
}

function writeJson(res: ServerResponse, status: number, body: unknown, headers: Record<string, string> = {}): void {
    const payload = JSON.stringify(body, null, 2);
    res.writeHead(status, {
        "content-type": "application/json; charset=utf-8",
        "content-length": Buffer.byteLength(payload),
        ...headers,
    });
    res.end(payload);
}

function readRequestJson(req: IncomingMessage, limit = DEVICE_BROKER_RPC_BODY_LIMIT): Promise<{ ok: true; body: unknown } | { ok: false; status: number; error: string }> {
    return new Promise((resolve) => {
        const chunks: Buffer[] = [];
        let total = 0;
        let resolved = false;

        function finish(result: { ok: true; body: unknown } | { ok: false; status: number; error: string }) {
            if (resolved) return;
            resolved = true;
            resolve(result);
        }

        req.on("data", (chunk: Buffer) => {
            total += chunk.length;
            if (total > limit) {
                finish({ ok: false, status: 413, error: "request-too-large" });
                return;
            }
            chunks.push(chunk);
        });
        req.on("end", () => {
            if (resolved) return;
            try {
                const text = Buffer.concat(chunks).toString("utf8");
                finish({ ok: true, body: text ? JSON.parse(text) : {} });
            } catch {
                finish({ ok: false, status: 400, error: "invalid-json" });
            }
        });
        req.on("error", () => finish({ ok: false, status: 400, error: "request-read-failed" }));
    });
}

function ownerInventory(ownerId: string) {
    const root = brokerRoot();
    const backends = DEVICE_BROKER_BACKEND_STATE_KEYS.map((stateKey) => {
        const file = join(root, "owners", ownerId, stateKey, "devices.json");
        if (!existsSync(file)) return { stateKey, devices: [], exists: false };
        try {
            const stat = statSync(file);
            if (stat.size > DEVICE_BROKER_INVENTORY_FILE_LIMIT) {
                return {
                    stateKey,
                    devices: [],
                    exists: true,
                    truncated: true,
                    error: "inventory-file-too-large",
                    maxBytes: DEVICE_BROKER_INVENTORY_FILE_LIMIT,
                    bytes: stat.size,
                };
            }
            const parsed = JSON.parse(readFileSync(file, "utf8")) as { devices?: unknown[] };
            const devices = Array.isArray(parsed.devices) ? parsed.devices : [];
            return {
                stateKey,
                devices: devices.slice(0, DEVICE_BROKER_INVENTORY_DEVICE_LIMIT),
                exists: true,
                truncated: devices.length > DEVICE_BROKER_INVENTORY_DEVICE_LIMIT,
                totalDevices: devices.length,
                maxDevices: DEVICE_BROKER_INVENTORY_DEVICE_LIMIT,
            };
        } catch (error) {
            return { stateKey, devices: [], exists: true, error: error instanceof Error ? error.message : String(error) };
        }
    });
    return {
        ownerId,
        root,
        ownerRoot: join(root, "owners", ownerId),
        backends,
    };
}

function backendForStateKey(stateKey: string): string | null {
    return typeof DEVICE_BROKER_STATE_BACKENDS.get(stateKey) === "string" ? DEVICE_BROKER_STATE_BACKENDS.get(stateKey) as string : null;
}

function validateDeviceToolParams(params: unknown): DeviceToolParamError | DeviceToolParamSuccess {
    if (!params || typeof params !== "object" || Array.isArray(params)) {
        return { ok: false, status: 400, error: "invalid-device-tool-params", supported: [...DEVICE_BROKER_TOOL_METHODS] };
    }
    const record = params as Record<string, unknown>;
    const tool = typeof record.tool === "string" ? record.tool : "";
    if (!tool) return { ok: false, status: 400, error: "missing-device-tool", supported: [...DEVICE_BROKER_TOOL_METHODS] };
    if (!DEVICE_BROKER_TOOL_METHODS.has(tool)) {
        return { ok: false, status: 501, error: "broker-device-tool-not-supported", supported: [...DEVICE_BROKER_TOOL_METHODS] };
    }
    const backend = typeof record.backend === "string" && record.backend ? record.backend : null;
    const stateKey = backend ? DEVICE_BROKER_COMMAND_BACKENDS.get(backend) : null;
    if (backend && !stateKey) {
        return { ok: false, status: 400, error: "invalid-device-tool-backend", allowed: [...DEVICE_BROKER_COMMAND_BACKENDS.keys()] };
    }
    const deviceId = typeof record.deviceId === "string" && record.deviceId ? record.deviceId : null;
    if ((tool === "device_record_video_status" || tool === "device_record_video_start" || tool === "device_record_video_stop") && !deviceId) {
        return { ok: false, status: 400, error: "missing-device-id" };
    }
    const remotePath = typeof record.remotePath === "string" && record.remotePath ? record.remotePath : null;
    const localPath = typeof record.localPath === "string" && record.localPath ? record.localPath : null;
    const rawTimeLimit = Number(record.timeLimitSec);
    const timeLimitSec = Number.isFinite(rawTimeLimit) ? Math.max(1, Math.min(1800, Math.floor(rawTimeLimit))) : null;
    return { ok: true, tool, backend, stateKey: stateKey || null, deviceId, remotePath, localPath, timeLimitSec };
}

function invokeDeviceInventory(ownerId: string, parsed: DeviceToolParamSuccess) {
    const inventory = ownerInventory(ownerId);
    const backends = parsed.stateKey
        ? inventory.backends.filter((entry) => entry.stateKey === parsed.stateKey)
        : inventory.backends;
    return {
        status: 200,
        payload: {
            ok: true,
            result: {
                ownerId,
                tool: parsed.tool,
                backend: parsed.backend,
                devices: parsed.stateKey ? (backends[0]?.devices || []) : undefined,
                backends: backends.map((entry) => ({
                    ...entry,
                    backend: backendForStateKey(entry.stateKey),
                })),
                source: "host-broker-owner-state",
                startsDevices: false,
            },
        },
    };
}

type DeviceToolMatch = { stateKey: string; backend: string | null; device: Record<string, unknown> };

function findOwnerDeviceForTool(ownerId: string, parsed: DeviceToolParamSuccess): DeviceToolMatch | BrokerRpcResult {
    const stateKeys = parsed.stateKey ? [parsed.stateKey] : DEVICE_BROKER_BACKEND_STATE_KEYS;
    const matches: DeviceToolMatch[] = [];
    for (const stateKey of stateKeys) {
        const devices = readOwnerDevices(ownerId, stateKey);
        const found = devices.find((device) => device && typeof device === "object" && (device as Record<string, unknown>).id === parsed.deviceId);
        if (found && typeof found === "object") matches.push({ stateKey, backend: backendForStateKey(stateKey), device: found as Record<string, unknown> });
    }
    if (matches.length === 0) {
        return { status: 404, payload: { ok: false, error: "owner-device-not-found", deviceId: parsed.deviceId, backend: parsed.backend } };
    }
    if (matches.length > 1) {
        return { status: 409, payload: { ok: false, error: "ambiguous-device-backend", deviceId: parsed.deviceId, matches: matches.map((match) => match.backend) } };
    }
    return matches[0];
}

function invokeDeviceRecordingStatus(ownerId: string, parsed: DeviceToolParamSuccess) {
    const match = findOwnerDeviceForTool(ownerId, parsed);
    if ("status" in match) return match;
    const provider = DEVICE_BROKER_RECORDING_PROVIDERS.get(match.stateKey) || null;
    return {
        status: 200,
        payload: {
            ok: true,
            result: {
                ownerId,
                tool: parsed.tool,
                deviceId: parsed.deviceId,
                backend: match.backend,
                stateKey: match.stateKey,
                recording: match.device.recording || null,
                provider,
                supported: Boolean(provider),
                source: "host-broker-owner-state",
                startsDevices: false,
            },
        },
    };
}

function ownerRecordingDir(ownerId: string, stateKey: string, deviceId: string) {
    return join(brokerRoot(), "owners", ownerId, stateKey, deviceId, "recordings");
}

function ownerRecordingLocalPath(ownerId: string, stateKey: string, deviceId: string, extension: string) {
    return join(ownerRecordingDir(ownerId, stateKey, deviceId), `recording-${Date.now()}.${extension}`);
}

async function sleep(ms: number) {
    await new Promise((resolve) => setTimeout(resolve, ms));
}

function processIsAlive(pid: unknown) {
    if (typeof pid !== "number" || !Number.isInteger(pid) || pid <= 0) return false;
    try {
        process.kill(pid, 0);
        return true;
    } catch {
        return false;
    }
}

async function waitForProcessExit(pid: unknown, timeoutMs = DEVICE_BROKER_RECORDING_STOP_TIMEOUT_MS) {
    if (typeof pid !== "number" || !Number.isInteger(pid) || pid <= 0) return true;
    const deadline = Date.now() + Math.max(0, timeoutMs);
    while (Date.now() <= deadline) {
        if (!processIsAlive(pid)) return true;
        await sleep(50);
    }
    return !processIsAlive(pid);
}

async function startDetachedProviderCommand(command: ProviderCommand, normalized: ReturnType<typeof normalizeBrokerOptions>, label: string): Promise<ProviderCommandResult> {
    if (command.mode !== "detached") {
        return normalized.commandRunner(command, {
            timeoutMs: normalized.commandTimeoutMs,
            outputLimit: DEVICE_BROKER_COMMAND_OUTPUT_LIMIT,
        });
    }
    if (!command.executable) {
        return { mode: "detached", provider: command.provider, error: "missing-executable", status: null };
    }
    const executable = command.executable;
    if (!executableExists(executable)) {
        return { mode: "detached", provider: command.provider, executable, args: command.args || [], status: null, error: "executable-not-found" };
    }
    return await new Promise((resolve) => {
        let settled = false;
        let child: ReturnType<typeof spawn> | null = null;
        const done = (result: ProviderCommandResult) => {
            if (settled) return;
            settled = true;
            clearTimeout(timer);
            resolve(result);
        };
        const ready = () => {
            if (settled || !child) return;
            settled = true;
            child.unref();
            resolve({ mode: "detached", provider: command.provider, executable, args: command.args || [], pid: child.pid, status: 0 });
        };
        const timer = setTimeout(ready, DEVICE_BROKER_DETACHED_READY_MS);
        try {
            const spawned = spawn(executable, command.args || [], { detached: true, stdio: "ignore" });
            child = spawned;
            spawned.once("error", (error) => done({ mode: "detached", provider: command.provider, executable, args: command.args || [], status: null, error: `${label} failed to start: ${error.message}` }));
            spawned.once("exit", (code, signal) => done({ mode: "detached", provider: command.provider, executable, args: command.args || [], pid: spawned.pid, status: code, signal, error: `${label} exited before it was ready: ${signal || `exit ${code}`}` }));
        } catch (error) {
            done({ mode: "detached", provider: command.provider, executable, args: command.args || [], status: null, error: error instanceof Error ? error.message : String(error) });
        }
    });
}

function updateOwnerDeviceRecord(ownerId: string, stateKey: string, deviceId: string, updater: (device: Record<string, unknown>) => Record<string, unknown>) {
    const devices = readOwnerDevices(ownerId, stateKey);
    let updatedDevice: Record<string, unknown> | null = null;
    const updatedDevices = devices.map((candidate) => {
        if (candidate && typeof candidate === "object" && (candidate as { id?: unknown }).id === deviceId) {
            updatedDevice = updater(candidate as Record<string, unknown>);
            return updatedDevice;
        }
        return candidate;
    });
    if (updatedDevice) writeOwnerDevices(ownerId, stateKey, updatedDevices);
    return updatedDevice;
}

function recordingUnsupported(ownerId: string, parsed: DeviceToolParamSuccess, match: DeviceToolMatch, reason: string): BrokerRpcResult {
    return {
        status: 501,
        payload: {
            ok: false,
            error: "broker-device-recording-unsupported",
            ownerId,
            tool: parsed.tool,
            backend: match.backend,
            stateKey: match.stateKey,
            deviceId: parsed.deviceId,
            reason,
            directProviderFallback: true,
            startsDevices: false,
        },
    };
}

function recordingStartPlan(ownerId: string, parsed: DeviceToolParamSuccess, match: DeviceToolMatch, normalized: ReturnType<typeof normalizeBrokerOptions>): { command: ProviderCommand; recording: Record<string, unknown> } | { error: BrokerRpcResult } {
    const deviceId = String(parsed.deviceId);
    const provider = DEVICE_BROKER_RECORDING_PROVIDERS.get(match.stateKey) || "unknown";
    const now = new Date().toISOString();
    if (match.stateKey === "android" || match.stateKey === "android-device") {
        const serial = androidSerial(match.device);
        if (!serial) {
            return { error: { status: 400, payload: { ok: false, error: "missing-provider-metadata", missing: ["serial or port"], backend: match.backend, deviceId } } };
        }
        const remotePath = parsed.remotePath || `/sdcard/ccc-${deviceId}-recording.mp4`;
        const localPath = parsed.localPath || ownerRecordingLocalPath(ownerId, match.stateKey, deviceId, "mp4");
        mkdirSync(dirname(localPath), { recursive: true });
        const timeLimitSec = parsed.timeLimitSec || 180;
        return {
            command: {
                mode: "detached",
                provider: "adb",
                executable: executableFor("adb", normalized),
                args: ["-s", serial, "shell", "screenrecord", "--time-limit", String(timeLimitSec), remotePath],
            },
            recording: {
                active: true,
                provider,
                authority: "host-broker",
                processOwner: "host-broker",
                startedBy: "broker.device.recording.start",
                remotePath,
                localPath,
                timeLimitSec,
                startedAt: now,
            },
        };
    }
    if (match.stateKey === "ios") {
        const target = field(match.device, "udid") || field(match.device, "simulatorName");
        if (!target) {
            return { error: { status: 400, payload: { ok: false, error: "missing-provider-metadata", missing: ["udid or simulatorName"], backend: match.backend, deviceId } } };
        }
        const localPath = parsed.localPath || ownerRecordingLocalPath(ownerId, match.stateKey, deviceId, "mp4");
        mkdirSync(dirname(localPath), { recursive: true });
        return {
            command: {
                mode: "detached",
                provider: "xcrun",
                executable: executableFor("xcrun", normalized),
                args: ["simctl", "io", target, "recordVideo", localPath],
            },
            recording: {
                active: true,
                provider,
                authority: "host-broker",
                processOwner: "host-broker",
                startedBy: "broker.device.recording.start",
                localPath,
                timeLimitSec: parsed.timeLimitSec,
                startedAt: now,
            },
        };
    }
    if (match.stateKey === "ios-device") return { error: recordingUnsupported(ownerId, parsed, match, "physical iOS recording is not mutated through broker.device.tool.invoke; use a dedicated Appium/Xcode/device-farm path when available") };
    if (match.stateKey === "windows") return { error: recordingUnsupported(ownerId, parsed, match, "Windows Sandbox recording uses the guest-helper file channel and remains a direct-provider helper operation") };
    if (match.stateKey === "macos") return { error: recordingUnsupported(ownerId, parsed, match, "macOS VM recording uses the SSH guest-helper bridge and remains a direct-provider helper operation") };
    return { error: recordingUnsupported(ownerId, parsed, match, "recording is not supported for this backend through broker.device.tool.invoke") };
}

async function invokeDeviceRecordingStart(ownerId: string, parsed: DeviceToolParamSuccess, normalized: ReturnType<typeof normalizeBrokerOptions>) {
    const match = findOwnerDeviceForTool(ownerId, parsed);
    if ("status" in match) return match;
    const currentRecording = match.device.recording && typeof match.device.recording === "object" ? match.device.recording as Record<string, unknown> : null;
    if (currentRecording?.active) {
        return { status: 409, payload: { ok: false, error: "recording-already-active", ownerId, backend: match.backend, stateKey: match.stateKey, deviceId: parsed.deviceId, recording: currentRecording } };
    }
    const plan = recordingStartPlan(ownerId, parsed, match, normalized);
    if ("error" in plan) return plan.error;
    const execution = normalized.usesDefaultCommandRunner
        ? await startDetachedProviderCommand(plan.command, normalized, String(plan.recording.provider || parsed.tool))
        : normalized.commandRunner(plan.command, {
            timeoutMs: normalized.commandTimeoutMs,
            outputLimit: DEVICE_BROKER_COMMAND_OUTPUT_LIMIT,
        });
    if (!commandSucceeded(execution)) {
        return { status: 502, payload: { ok: false, error: "recording-start-failed", ownerId, backend: match.backend, stateKey: match.stateKey, deviceId: parsed.deviceId, execution } };
    }
    const recording: Record<string, unknown> = { ...plan.recording, pid: execution.pid ?? null };
    const updated = updateOwnerDeviceRecord(ownerId, match.stateKey, String(parsed.deviceId), (device) => ({
        ...device,
        recording,
        updatedAt: new Date().toISOString(),
    }));
    return {
        status: 200,
        payload: {
            ok: true,
            result: {
                ownerId,
                tool: parsed.tool,
                backend: match.backend,
                stateKey: match.stateKey,
                deviceId: parsed.deviceId,
                provider: recording.provider,
                recording,
                device: updated,
                execution,
                source: "host-broker-owner-state",
                startsDevices: false,
            },
        },
    };
}

async function invokeDeviceRecordingStop(ownerId: string, parsed: DeviceToolParamSuccess, normalized: ReturnType<typeof normalizeBrokerOptions>) {
    const match = findOwnerDeviceForTool(ownerId, parsed);
    if ("status" in match) return match;
    const recording = match.device.recording && typeof match.device.recording === "object" ? match.device.recording as Record<string, unknown> : null;
    if (!recording?.active) {
        return { status: 409, payload: { ok: false, error: "recording-not-active", ownerId, backend: match.backend, stateKey: match.stateKey, deviceId: parsed.deviceId, recording: recording || null } };
    }
    if (match.stateKey === "windows") return recordingUnsupported(ownerId, parsed, match, "Windows Sandbox recording stop uses the guest-helper file channel and remains a direct-provider helper operation");
    if (match.stateKey === "macos") return recordingUnsupported(ownerId, parsed, match, "macOS VM recording stop uses the SSH guest-helper bridge and remains a direct-provider helper operation");
    if (match.stateKey === "ios-device") return recordingUnsupported(ownerId, parsed, match, "physical iOS recording stop is not managed through broker.device.tool.invoke");

    const signal = processSignal(recording.pid, "SIGINT");
    if (signal.attempted && !signal.ok) {
        return { status: 502, payload: { ok: false, error: "recording-stop-signal-failed", ownerId, backend: match.backend, stateKey: match.stateKey, deviceId: parsed.deviceId, signal, recording, startsDevices: false } };
    }
    const executions: ProviderCommandResult[] = [];
    let artifactCopy: ProviderCommandResult | null = null;
    let stopCommandFailed: ProviderCommandResult | null = null;
    const provider = DEVICE_BROKER_RECORDING_PROVIDERS.get(match.stateKey) || String(recording.provider || "unknown");
    const localPath = parsed.localPath || (typeof recording.localPath === "string" ? recording.localPath : ownerRecordingLocalPath(ownerId, match.stateKey, String(parsed.deviceId), "mp4"));
    mkdirSync(dirname(localPath), { recursive: true });
    let serial: string | null = null;
    if (match.stateKey === "android" || match.stateKey === "android-device") {
        serial = androidSerial(match.device);
        if (!serial) return { status: 400, payload: { ok: false, error: "missing-provider-metadata", missing: ["serial or port"], backend: match.backend, deviceId: parsed.deviceId } };
        const pkillCommand: ProviderCommand = { mode: "exec", provider: "adb", executable: executableFor("adb", normalized), args: ["-s", serial, "shell", "pkill", "-2", "screenrecord"] };
        const pkill = normalized.commandRunner(pkillCommand, { timeoutMs: normalized.commandTimeoutMs, outputLimit: DEVICE_BROKER_COMMAND_OUTPUT_LIMIT });
        executions.push(pkill);
        if (!commandSucceeded(pkill)) stopCommandFailed = pkill;
    }
    const processExited = normalized.usesDefaultCommandRunner
        ? await waitForProcessExit(recording.pid, DEVICE_BROKER_RECORDING_STOP_TIMEOUT_MS)
        : true;
    if (!processExited) {
        return { status: 502, payload: { ok: false, error: "recording-process-still-running", ownerId, backend: match.backend, stateKey: match.stateKey, deviceId: parsed.deviceId, signal, executions, recording, startsDevices: false } };
    }
    if (stopCommandFailed && !signal.stale) {
        return { status: 502, payload: { ok: false, error: "recording-stop-command-failed", ownerId, backend: match.backend, stateKey: match.stateKey, deviceId: parsed.deviceId, signal, executions, recording, startsDevices: false } };
    }
    if (match.stateKey === "android" || match.stateKey === "android-device") {
        if (!serial) return { status: 400, payload: { ok: false, error: "missing-provider-metadata", missing: ["serial or port"], backend: match.backend, deviceId: parsed.deviceId } };
        if (typeof recording.remotePath === "string" && recording.remotePath) {
            const pullCommand: ProviderCommand = { mode: "exec", provider: "adb", executable: executableFor("adb", normalized), args: ["-s", serial, "pull", recording.remotePath, localPath] };
            artifactCopy = normalized.commandRunner(pullCommand, { timeoutMs: normalized.commandTimeoutMs, outputLimit: DEVICE_BROKER_COMMAND_OUTPUT_LIMIT });
            executions.push(artifactCopy);
            const rmCommand: ProviderCommand = { mode: "exec", provider: "adb", executable: executableFor("adb", normalized), args: ["-s", serial, "shell", "rm", "-f", recording.remotePath] };
            executions.push(normalized.commandRunner(rmCommand, { timeoutMs: normalized.commandTimeoutMs, outputLimit: DEVICE_BROKER_COMMAND_OUTPUT_LIMIT }));
        }
    }
    const stoppedAt = new Date().toISOString();
    const updated = updateOwnerDeviceRecord(ownerId, match.stateKey, String(parsed.deviceId), (device) => ({
        ...device,
        recording: null,
        updatedAt: stoppedAt,
    }));
    const copyFailed = artifactCopy && !commandSucceeded(artifactCopy);
    return {
        status: copyFailed ? 502 : 200,
        payload: {
            ok: !copyFailed,
            ...(copyFailed ? { error: "recording-artifact-copy-failed" } : {}),
            result: {
                ownerId,
                tool: parsed.tool,
                backend: match.backend,
                stateKey: match.stateKey,
                deviceId: parsed.deviceId,
                stopped: true,
                provider,
                signal,
                executions,
                recording: { ...recording, active: false, localPath, stoppedAt },
                device: updated,
                source: "host-broker-owner-state",
                startsDevices: false,
            },
        },
    };
}

async function invokeDeviceTool(ownerId: string, params: unknown, normalized: ReturnType<typeof normalizeBrokerOptions>): Promise<BrokerRpcResult> {
    const parsed = validateDeviceToolParams(params);
    if (!parsed.ok) {
        const { status, ...payload } = parsed;
        return { status, payload };
    }
    if (parsed.tool === "device_inventory") return invokeDeviceInventory(ownerId, parsed);
    if (parsed.tool === "device_record_video_status") return invokeDeviceRecordingStatus(ownerId, parsed);
    if (parsed.tool === "device_record_video_start") return await invokeDeviceRecordingStart(ownerId, parsed, normalized);
    if (parsed.tool === "device_record_video_stop") return await invokeDeviceRecordingStop(ownerId, parsed, normalized);
    return { status: 501, payload: { ok: false, error: "broker-device-tool-not-supported", supported: [...DEVICE_BROKER_TOOL_METHODS] } };
}

function ownerDevicesFile(ownerId: string, stateKey: string) {
    return join(brokerRoot(), "owners", ownerId, stateKey, "devices.json");
}

function readOwnerDevices(ownerId: string, stateKey: string) {
    const file = ownerDevicesFile(ownerId, stateKey);
    if (!existsSync(file)) return [];
    const stat = statSync(file);
    if (stat.size > DEVICE_BROKER_INVENTORY_FILE_LIMIT) {
        throw new Error("owner-devices-file-too-large");
    }
    const parsed = JSON.parse(readFileSync(file, "utf8")) as { devices?: unknown[] };
    return Array.isArray(parsed.devices) ? parsed.devices : [];
}

function writeOwnerDevices(ownerId: string, stateKey: string, devices: unknown[]) {
    const file = ownerDevicesFile(ownerId, stateKey);
    mkdirSync(join(brokerRoot(), "owners", ownerId, stateKey), { recursive: true });
    writeFileSync(file, JSON.stringify({ devices }, null, 2), { mode: 0o600 });
}

function physicalLeaseLocksDir(backend: string) {
    return join(brokerRoot(), "physical-leases", backend, "locks");
}

function physicalLeaseLockFile(backend: string, hardwareId: string) {
    return join(physicalLeaseLocksDir(backend), `${encodeURIComponent(hardwareId)}.json`);
}

function normalizedLeaseTtlMs(value: unknown) {
    if (value === undefined || value === null) return DEVICE_BROKER_PHYSICAL_LEASE_TTL_MS;
    if (typeof value !== "number" || !Number.isInteger(value) || value < DEVICE_BROKER_PHYSICAL_LEASE_MIN_TTL_MS || value > DEVICE_BROKER_PHYSICAL_LEASE_MAX_TTL_MS) {
        return null;
    }
    return value;
}

function validateLeaseParams(params: unknown, action: "claim" | "list" | "release" | "heartbeat" | "prune"): LeaseParamError | LeaseParamSuccess {
    if (!params || typeof params !== "object" || Array.isArray(params)) {
        return { ok: false, status: 400, error: "invalid-lease-params" };
    }
    const input = params as Record<string, unknown>;
    const backend = typeof input.backend === "string" ? input.backend : "";
    if (!DEVICE_BROKER_PHYSICAL_BACKENDS.has(backend)) {
        return { ok: false, status: 400, error: "invalid-lease-backend", allowed: [...DEVICE_BROKER_PHYSICAL_BACKENDS] };
    }
    if (input.all === true) {
        return { ok: false, status: 403, error: "all-owner-lease-list-requires-admin" };
    }
    const hardwareId = typeof input.hardwareId === "string" ? input.hardwareId.trim() : "";
    if (action !== "list" && action !== "prune" && (!hardwareId || hardwareId.length > 256 || /[\u0000-\u001f]/.test(hardwareId))) {
        return { ok: false, status: 400, error: "invalid-hardware-id" };
    }
    const deviceId = typeof input.deviceId === "string" ? input.deviceId.trim() : null;
    if (deviceId !== null && (!deviceId || deviceId.length > 128 || /[^a-zA-Z0-9._:-]/.test(deviceId))) {
        return { ok: false, status: 400, error: "invalid-device-id" };
    }
    const connection = typeof input.connection === "string" ? input.connection : "unknown";
    if (!["usb", "wifi", "unknown"].includes(connection)) {
        return { ok: false, status: 400, error: "invalid-connection" };
    }
    const transport = input.transport && typeof input.transport === "object" && !Array.isArray(input.transport)
        ? input.transport
        : {};
    const ttlMs = normalizedLeaseTtlMs(input.ttlMs);
    if (ttlMs === null) {
        return { ok: false, status: 400, error: "invalid-lease-ttl-ms" };
    }
    return { ok: true, backend, hardwareId, deviceId, connection, transport, ttlMs };
}

function leaseParamError(parsed: LeaseParamError) {
    return {
        status: parsed.status,
        payload: {
            ok: false,
            error: parsed.error,
            ...(parsed.allowed ? { allowed: parsed.allowed } : {}),
        },
    };
}

function readLeaseFile(file: string) {
    try {
        return JSON.parse(readFileSync(file, "utf8"));
    } catch {
        return null;
    }
}

function leaseExpiryFrom(updatedAt: string, ttlMs: number) {
    return new Date(new Date(updatedAt).getTime() + ttlMs).toISOString();
}

function leaseTtlMs(lease: Record<string, unknown> | null | undefined) {
    return typeof lease?.ttlMs === "number" && Number.isInteger(lease.ttlMs) && lease.ttlMs > 0
        ? lease.ttlMs
        : DEVICE_BROKER_PHYSICAL_LEASE_TTL_MS;
}

function leaseExpiresAt(lease: Record<string, unknown>) {
    if (typeof lease.expiresAt === "string" && !Number.isNaN(Date.parse(lease.expiresAt))) return lease.expiresAt;
    const updatedAt = typeof lease.updatedAt === "string" && !Number.isNaN(Date.parse(lease.updatedAt)) ? lease.updatedAt : new Date(0).toISOString();
    return leaseExpiryFrom(updatedAt, leaseTtlMs(lease));
}

function leaseExpired(lease: Record<string, unknown>, nowMs = Date.now()) {
    return Date.parse(leaseExpiresAt(lease)) <= nowMs;
}

function withLeaseExpiry(lease: Record<string, unknown>, ttlMs = leaseTtlMs(lease), now = new Date().toISOString()) {
    return {
        ...lease,
        ttlMs,
        heartbeatAt: now,
        updatedAt: now,
        expiresAt: leaseExpiryFrom(now, ttlMs),
    };
}

function writeLeaseFile(file: string, lease: Record<string, unknown>) {
    writeFileSync(file, JSON.stringify(lease, null, 2), { mode: 0o600 });
}

const brokerPhysicalLeaseHeartbeatTimers = new Map<string, ReturnType<typeof setInterval>>();

function brokerPhysicalLeaseHeartbeatKey(ownerId: string, backend: string, hardwareId: string, deviceId?: string) {
    return `${ownerId}\0${backend}\0${hardwareId}\0${deviceId || ""}`;
}

function brokerPhysicalLeaseHeartbeatIntervalMs(ttlMs: number) {
    return Math.max(10 * 1000, Math.min(DEVICE_BROKER_PHYSICAL_LEASE_HEARTBEAT_INTERVAL_MS, Math.floor(ttlMs / 3)));
}

function stopBrokerPhysicalLeaseHeartbeat(ownerId: string, backend: string, hardwareId: string, deviceId?: string) {
    const key = brokerPhysicalLeaseHeartbeatKey(ownerId, backend, hardwareId, deviceId);
    const timer = brokerPhysicalLeaseHeartbeatTimers.get(key);
    if (!timer) return false;
    clearInterval(timer);
    brokerPhysicalLeaseHeartbeatTimers.delete(key);
    return true;
}

function startBrokerPhysicalLeaseHeartbeat(ownerId: string, backend: string, hardwareId: string, deviceId: string, ttlMs = DEVICE_BROKER_PHYSICAL_LEASE_TTL_MS) {
    stopBrokerPhysicalLeaseHeartbeat(ownerId, backend, hardwareId, deviceId);
    const intervalMs = brokerPhysicalLeaseHeartbeatIntervalMs(ttlMs);
    const timer = setInterval(() => {
        const result = heartbeatPhysicalBrokerLease(ownerId, { backend, hardwareId, deviceId, ttlMs });
        if (result.status !== 200) stopBrokerPhysicalLeaseHeartbeat(ownerId, backend, hardwareId, deviceId);
    }, intervalMs);
    timer.unref?.();
    brokerPhysicalLeaseHeartbeatTimers.set(brokerPhysicalLeaseHeartbeatKey(ownerId, backend, hardwareId, deviceId), timer);
    return { intervalMs, ttlMs };
}

function stopAllBrokerPhysicalLeaseHeartbeats() {
    for (const timer of brokerPhysicalLeaseHeartbeatTimers.values()) clearInterval(timer);
    brokerPhysicalLeaseHeartbeatTimers.clear();
}

function listPhysicalLeases(ownerId: string, backend: string) {
    const locksDir = physicalLeaseLocksDir(backend);
    if (!existsSync(locksDir)) return [];
    const leases = [];
    for (const name of readdirSync(locksDir).filter((entry) => entry.endsWith(".json"))) {
        const file = join(locksDir, name);
        const lease = readLeaseFile(file);
        if (!lease || lease.ownerId !== ownerId) continue;
        if (leaseExpired(lease)) {
            try { unlinkSync(file); } catch { /* ignore stale lease cleanup failure */ }
            continue;
        }
        leases.push({ ...lease, expiresAt: leaseExpiresAt(lease), ttlMs: leaseTtlMs(lease) });
    }
    return leases;
}

function createPhysicalLease(ownerId: string, parsed: LeaseParamSuccess, now: string) {
    return withLeaseExpiry({
        backend: parsed.backend,
        hardwareId: parsed.hardwareId,
        ownerId,
        deviceId: parsed.deviceId,
        connection: parsed.connection,
        transport: parsed.transport,
        claimedAt: now,
    }, parsed.ttlMs, now);
}

function claimPhysicalLease(ownerId: string, params: unknown): BrokerRpcResult {
    const parsed = validateLeaseParams(params, "claim");
    if (!parsed.ok) return leaseParamError(parsed);
    const now = new Date().toISOString();
    const lease = createPhysicalLease(ownerId, parsed, now);
    mkdirSync(physicalLeaseLocksDir(parsed.backend), { recursive: true });
    const file = physicalLeaseLockFile(parsed.backend, parsed.hardwareId);
    try {
        const fd = openSync(file, "wx", 0o600);
        try {
            writeFileSync(fd, JSON.stringify(lease, null, 2));
        } finally {
            closeSync(fd);
        }
        return { status: 200, payload: { ok: true, result: { lease, created: true } } };
    } catch (error) {
        const existing = readLeaseFile(file);
        if (existing?.ownerId === ownerId) {
            if (leaseExpired(existing)) {
                try { unlinkSync(file); } catch { /* retry below will report conflict if cleanup failed */ }
                if (!existsSync(file)) return claimPhysicalLease(ownerId, params);
            }
            const refreshed = withLeaseExpiry(existing, parsed.ttlMs, now);
            writeLeaseFile(file, refreshed);
            return { status: 200, payload: { ok: true, result: { lease: refreshed, created: false, reused: true, heartbeat: true } } };
        }
        if (existing && leaseExpired(existing)) {
            try { unlinkSync(file); } catch { /* retry below will report conflict if cleanup failed */ }
            if (!existsSync(file)) return claimPhysicalLease(ownerId, params);
        }
        return {
            status: 409,
            payload: {
                ok: false,
                error: "physical-lease-conflict",
                conflict: existing || { backend: parsed.backend, hardwareId: parsed.hardwareId, ownerId: "unknown" },
            },
        };
    }
}

function heartbeatPhysicalBrokerLease(ownerId: string, params: unknown) {
    const parsed = validateLeaseParams(params, "heartbeat");
    if (!parsed.ok) return leaseParamError(parsed);
    const file = physicalLeaseLockFile(parsed.backend, parsed.hardwareId);
    const existing = existsSync(file) ? readLeaseFile(file) : null;
    if (!existing) return { status: 404, payload: { ok: false, error: "physical-lease-not-found" } };
    if (existing.ownerId !== ownerId) {
        if (leaseExpired(existing)) {
            try { unlinkSync(file); } catch { /* ignore */ }
            return { status: 404, payload: { ok: false, error: "physical-lease-expired", pruned: true, lease: existing } };
        }
        return { status: 403, payload: { ok: false, error: "physical-lease-owned-by-another-owner", conflict: existing } };
    }
    if (parsed.deviceId && existing.deviceId && existing.deviceId !== parsed.deviceId) {
        return { status: 409, payload: { ok: false, error: "physical-lease-device-mismatch", lease: existing } };
    }
    if (leaseExpired(existing)) {
        try { unlinkSync(file); } catch { /* ignore */ }
        return { status: 404, payload: { ok: false, error: "physical-lease-expired", pruned: true, lease: existing } };
    }
    const refreshed = withLeaseExpiry(existing, parsed.ttlMs);
    writeLeaseFile(file, refreshed);
    return { status: 200, payload: { ok: true, result: { lease: refreshed, heartbeat: true } } };
}

function releasePhysicalBrokerLease(ownerId: string, params: unknown) {
    const parsed = validateLeaseParams(params, "release");
    if (!parsed.ok) return leaseParamError(parsed);
    const file = physicalLeaseLockFile(parsed.backend, parsed.hardwareId);
    const existing = existsSync(file) ? readLeaseFile(file) : null;
    if (!existing) return { status: 404, payload: { ok: false, error: "physical-lease-not-found" } };
    if (existing.ownerId !== ownerId) {
        return { status: 403, payload: { ok: false, error: "physical-lease-owned-by-another-owner", conflict: existing } };
    }
    if (parsed.deviceId && existing.deviceId && existing.deviceId !== parsed.deviceId) {
        return { status: 409, payload: { ok: false, error: "physical-lease-device-mismatch", lease: existing } };
    }
    stopBrokerPhysicalLeaseHeartbeat(ownerId, parsed.backend, parsed.hardwareId, parsed.deviceId || undefined);
    unlinkSync(file);
    return { status: 200, payload: { ok: true, result: { released: true, lease: existing } } };
}

function prunePhysicalBrokerLeases(ownerId: string, params: unknown) {
    const parsed = validateLeaseParams(params, "prune");
    if (!parsed.ok) return leaseParamError(parsed);
    const locksDir = physicalLeaseLocksDir(parsed.backend);
    const pruned: Array<Record<string, unknown>> = [];
    if (!existsSync(locksDir)) {
        return { status: 200, payload: { ok: true, result: { ownerId, backend: parsed.backend, pruned } } };
    }
    for (const name of readdirSync(locksDir).filter((entry) => entry.endsWith(".json"))) {
        const file = join(locksDir, name);
        const lease = readLeaseFile(file);
        if (!lease || lease.ownerId !== ownerId || !leaseExpired(lease)) continue;
        try {
            unlinkSync(file);
            pruned.push({ ...lease, expired: true, expiresAt: leaseExpiresAt(lease) });
        } catch {
            // A later prune can retry.
        }
    }
    return { status: 200, payload: { ok: true, result: { ownerId, backend: parsed.backend, pruned } } };
}

function listPhysicalBrokerLeases(ownerId: string, params: unknown) {
    const parsed = validateLeaseParams(params, "list");
    if (!parsed.ok) return leaseParamError(parsed);
    return {
        status: 200,
        payload: {
            ok: true,
            result: {
                ownerId,
                backend: parsed.backend,
                leases: listPhysicalLeases(ownerId, parsed.backend),
            },
        },
    };
}

function validateAttachParams(params: unknown): AttachParamError | AttachParamSuccess {
    if (!params || typeof params !== "object" || Array.isArray(params)) {
        return { ok: false, status: 400, error: "invalid-attach-params" };
    }
    const input = params as Record<string, unknown>;
    const backend = typeof input.backend === "string" ? input.backend : "";
    if (!DEVICE_BROKER_PHYSICAL_BACKENDS.has(backend)) {
        return { ok: false, status: 400, error: "invalid-attach-backend", allowed: [...DEVICE_BROKER_PHYSICAL_BACKENDS] };
    }
    const stateKey = backend;
    const name = typeof input.name === "string" && input.name.trim() ? input.name.trim() : null;
    const serial = typeof input.serial === "string" && input.serial.trim() ? input.serial.trim() : null;
    const udid = typeof input.udid === "string" && input.udid.trim() ? input.udid.trim() : null;
    const identity = backend === "android-device" ? serial || (typeof input.host === "string" ? input.host : null) : udid;
    const deviceId = typeof input.deviceId === "string" && input.deviceId.trim()
        ? input.deviceId.trim()
        : `${backend}-${createHash("sha256").update(String(identity || name || "real-device")).digest("hex").slice(0, 10)}`;
    if (!deviceId || deviceId.length > 128 || /[^a-zA-Z0-9._:-]/.test(deviceId)) {
        return { ok: false, status: 400, error: "invalid-device-id" };
    }
    const connectionProvided = typeof input.connection === "string";
    const connection = connectionProvided ? String(input.connection) : "usb";
    if (!["usb", "wifi"].includes(connection)) return { ok: false, status: 400, error: "invalid-connection" };
    const host = typeof input.host === "string" && input.host.trim() ? input.host.trim() : null;
    const port = Number.isFinite(input.port) ? Number(input.port) : null;
    return { ok: true, backend, stateKey, deviceId, name, serial, udid, connection, connectionProvided, host, port };
}

function attachParamError(parsed: AttachParamError) {
    return {
        status: parsed.status,
        payload: {
            ok: false,
            error: parsed.error,
            ...(parsed.allowed ? { allowed: parsed.allowed } : {}),
        },
    };
}

function parseAdbDevices(text: string) {
    return String(text || "")
        .split(/\r?\n/)
        .map((line) => line.trim())
        .filter((line) => line && !line.startsWith("List of devices"))
        .map((line) => {
            const [serial, state, ...detailParts] = line.split(/\s+/);
            const details = Object.fromEntries(detailParts.map((part) => {
                const index = part.indexOf(":");
                return index > 0 ? [part.slice(0, index), part.slice(index + 1)] : [part, true];
            }));
            return { serial, state: state || "unknown", details };
        })
        .filter((device) => device.serial);
}

function parseXctraceDevices(text: string) {
    return String(text || "")
        .split(/\r?\n/)
        .map((line) => line.trim())
        .filter((line) => line && !line.endsWith(":") && !line.includes("Simulator"))
        .map((line) => {
            const matches = [...line.matchAll(/\(([^()]*)\)/g)].map((match) => match[1]);
            const udid = matches.find((value) => /^[A-Fa-f0-9-]{8,}$/.test(value));
            if (!udid) return null;
            const version = matches.find((value) => value !== udid && /\d/.test(value)) || null;
            const name = line.split(" (")[0].trim();
            if (!/\b(iPhone|iPad|iPod)\b/i.test(name)) return null;
            const markers = matches.filter((value) => value !== udid && value !== version);
            const connection = markers.some((value) => /^(network|wifi|wi-fi)$/i.test(value.trim())) ? "wifi" : "usb";
            const availability = markers.some((value) => /^(unavailable|not available|disconnected)$/i.test(value.trim())) ? "unavailable" : "available";
            return { name, udid, version, connection, availability, raw: line };
        })
        .filter(Boolean) as Array<{ name: string; udid: string; version: string | null; connection: string; availability: string; raw: string }>;
}

function validateAppleTrustParams(params: unknown): AppleTrustParamError | AppleTrustParamSuccess {
    if (!params || typeof params !== "object" || Array.isArray(params)) {
        return { ok: false, status: 400, error: "invalid-apple-trust-params" };
    }
    const input = params as Record<string, unknown>;
    const backend = typeof input.backend === "string" ? input.backend : "ios-device";
    if (backend !== "ios-device") {
        return { ok: false, status: 400, error: "invalid-apple-trust-backend", allowed: ["ios-device"] };
    }
    const action = typeof input.action === "string" && input.action.trim() ? input.action.trim() : "status";
    if (!DEVICE_BROKER_APPLE_TRUST_ACTIONS.has(action)) {
        return { ok: false, status: 400, error: "invalid-apple-trust-action", allowed: [...DEVICE_BROKER_APPLE_TRUST_ACTIONS] };
    }
    const udid = typeof input.udid === "string" && input.udid.trim() ? input.udid.trim() : null;
    return { ok: true, action, backend, udid };
}

function appleTrustManualSteps() {
    return [
        "Connect the iPhone or iPad to the macOS host over USB, unlock it, and accept the Trust This Computer prompt.",
        "Enable Developer Mode on the device when iOS requires it.",
        "Open Xcode Devices and Simulators on the macOS host and enable network pairing if Wi-Fi attach is needed.",
        "Re-run device_broker_apple with action=status, then call device_broker_attach when xctrace reports the UDID as USB or Network.",
    ];
}

function appleTrustDiagnostic(action: string, udid: string | null, hostDevice: ReturnType<typeof parseXctraceDevices>[number] | null, inventory: ProviderCommandResult | null) {
    const visible = Boolean(hostDevice);
    const networkVisible = hostDevice?.connection === "wifi";
    const unavailable = hostDevice?.availability === "unavailable";
    const readyToAttach = visible && !unavailable;
    const manualRequired = action !== "status" || !readyToAttach;
    return {
        backend: "ios-device",
        action,
        udid,
        provider: "xcrun-xctrace",
        selected: hostDevice,
        visible,
        networkVisible,
        readyToAttach,
        manualRequired,
        trustState: visible ? unavailable ? "visible-unavailable" : "visible-to-xctrace" : "not-visible",
        supportedActions: ["status"],
        unsupportedActions: ["pair", "connect"],
        attachFlow: networkVisible
            ? "Call device_broker_attach with backend=ios-device, connection=wifi, and this UDID."
            : readyToAttach
                ? "Call device_broker_attach with backend=ios-device and this UDID for USB attach, or complete Xcode network pairing first for Wi-Fi attach."
                : "Complete Apple trust, Developer Mode, and Xcode pairing on the macOS host, then re-run this status check.",
        manualSteps: appleTrustManualSteps(),
        safety: {
            bypassesTrustPrompt: false,
            powersOffDevice: false,
            erasesDevice: false,
            disconnectsDevice: false,
        },
        inventoryCommand: inventory ? {
            provider: inventory.provider,
            executable: inventory.executable,
            args: inventory.args,
            status: inventory.status,
            stderr: inventory.stderr,
        } : null,
    };
}

function appleTrustParamError(parsed: AppleTrustParamError) {
    return {
        status: parsed.status,
        payload: {
            ok: false,
            error: parsed.error,
            ...(parsed.allowed ? { allowed: parsed.allowed } : {}),
        },
    };
}

function existingPhysicalDevice(ownerId: string, stateKey: string, deviceId: string, hardwareId: string, hardwareField: "serial" | "udid") {
    return readOwnerDevices(ownerId, stateKey).find((device) => {
        if (!device || typeof device !== "object") return false;
        const candidate = device as Record<string, unknown>;
        return candidate.id === deviceId || candidate[hardwareField] === hardwareId;
    });
}

function brokerAttachAndroid(ownerId: string, parsed: AttachParamSuccess, normalized: ReturnType<typeof normalizeBrokerOptions>) {
    const adb = executableFor("adb", normalized);
    if (parsed.connection === "wifi" && !parsed.host && !parsed.serial) {
        return { status: 400, payload: { ok: false, error: "missing-android-wifi-target" } };
    }
    const target = parsed.connection === "wifi"
        ? (parsed.serial?.includes(":") ? parsed.serial : `${parsed.host || parsed.serial}:${parsed.port || 5555}`)
        : parsed.serial;
    if (!target || target.startsWith("emulator-")) {
        return { status: 400, payload: { ok: false, error: target?.startsWith("emulator-") ? "android-emulator-not-physical-device" : "missing-android-serial" } };
    }
    if (existingPhysicalDevice(ownerId, parsed.stateKey, parsed.deviceId, target, "serial")) {
        return { status: 409, payload: { ok: false, error: "owner-device-already-attached", deviceId: parsed.deviceId, hardwareId: target } };
    }
    const lease = claimPhysicalLease(ownerId, {
        backend: parsed.backend,
        hardwareId: target,
        deviceId: parsed.deviceId,
        connection: parsed.connection,
        transport: parsed.connection === "wifi" ? { type: "wifi", host: parsed.host || target.split(":")[0], port: Number(target.split(":")[1] || parsed.port || 5555) } : { type: "usb" },
    });
    if (lease.status !== 200) return lease;
    const leasePayload = lease.payload as { result?: { lease?: unknown } };
    if (parsed.connection === "wifi") {
        const connect = normalized.commandRunner({ mode: "exec", provider: "adb", executable: adb, args: ["connect", target] }, {
            timeoutMs: normalized.commandTimeoutMs,
            outputLimit: DEVICE_BROKER_COMMAND_OUTPUT_LIMIT,
        });
        if (!commandSucceeded(connect)) {
            releasePhysicalBrokerLease(ownerId, { backend: parsed.backend, hardwareId: target, deviceId: parsed.deviceId });
            return { status: 502, payload: { ok: false, error: "adb-connect-failed", command: connect } };
        }
    }
    const inventory = normalized.commandRunner({ mode: "exec", provider: "adb", executable: adb, args: ["devices", "-l"] }, {
        timeoutMs: normalized.commandTimeoutMs,
        outputLimit: DEVICE_BROKER_COMMAND_OUTPUT_LIMIT,
    });
    if (!commandSucceeded(inventory)) {
        releasePhysicalBrokerLease(ownerId, { backend: parsed.backend, hardwareId: target, deviceId: parsed.deviceId });
        return { status: 502, payload: { ok: false, error: "adb-inventory-failed", command: inventory } };
    }
    const hostDevice = parseAdbDevices(inventory.stdout || "").find((device) => device.serial === target);
    if (!hostDevice) {
        releasePhysicalBrokerLease(ownerId, { backend: parsed.backend, hardwareId: target, deviceId: parsed.deviceId });
        return { status: 404, payload: { ok: false, error: "android-device-not-visible", hardwareId: target, command: inventory } };
    }
    if (hostDevice.state !== "device") {
        releasePhysicalBrokerLease(ownerId, { backend: parsed.backend, hardwareId: target, deviceId: parsed.deviceId });
        return { status: 409, payload: { ok: false, error: "android-device-not-attachable", hardwareId: target, state: hostDevice.state } };
    }
    const now = new Date().toISOString();
    const device = {
        id: parsed.deviceId,
        name: parsed.name || target,
        backend: "android-device",
        kind: "mobile",
        platform: "android",
        physical: true,
        ownerId,
        serial: target,
        connection: parsed.connection,
        transport: parsed.connection === "wifi" ? { type: "wifi", host: parsed.host || target.split(":")[0], port: Number(target.split(":")[1] || parsed.port || 5555) } : { type: "usb", host: null, port: null },
        hostDetails: hostDevice.details,
        status: "attached",
        creatable: false,
        attachable: true,
        attachedAt: now,
        updatedAt: now,
    };
    try {
        writeOwnerDevices(ownerId, parsed.stateKey, [...readOwnerDevices(ownerId, parsed.stateKey), device]);
    } catch (error) {
        releasePhysicalBrokerLease(ownerId, { backend: parsed.backend, hardwareId: target, deviceId: parsed.deviceId });
        return { status: 500, payload: { ok: false, error: "owner-state-write-failed", detail: error instanceof Error ? error.message : String(error) } };
    }
    const heartbeat = startBrokerPhysicalLeaseHeartbeat(ownerId, parsed.backend, target, parsed.deviceId, leaseTtlMs(leasePayload.result?.lease as Record<string, unknown>));
    return { status: 200, payload: { ok: true, result: { device, lease: leasePayload.result?.lease, heartbeat, provider: "adb", inventory } } };
}

function brokerAttachIos(ownerId: string, parsed: AttachParamSuccess, normalized: ReturnType<typeof normalizeBrokerOptions>) {
    if (!parsed.udid) return { status: 400, payload: { ok: false, error: "missing-ios-udid" } };
    if (existingPhysicalDevice(ownerId, parsed.stateKey, parsed.deviceId, parsed.udid, "udid")) {
        return { status: 409, payload: { ok: false, error: "owner-device-already-attached", deviceId: parsed.deviceId, hardwareId: parsed.udid } };
    }
    const xcrun = executableFor("xcrun", normalized);
    const inventory = normalized.commandRunner({ mode: "exec", provider: "xcrun", executable: xcrun, args: ["xctrace", "list", "devices"] }, {
        timeoutMs: normalized.commandTimeoutMs,
        outputLimit: DEVICE_BROKER_COMMAND_OUTPUT_LIMIT,
    });
    if (!commandSucceeded(inventory)) return { status: 502, payload: { ok: false, error: "xctrace-inventory-failed", command: inventory, diagnostic: appleTrustDiagnostic("status", parsed.udid, null, inventory) } };
    const hostDevice = parseXctraceDevices(inventory.stdout || "").find((device) => device.udid === parsed.udid);
    if (!hostDevice) return { status: 404, payload: { ok: false, error: "ios-device-not-visible", hardwareId: parsed.udid, command: inventory, diagnostic: appleTrustDiagnostic("status", parsed.udid, null, inventory) } };
    if (hostDevice.availability === "unavailable") {
        return { status: 409, payload: { ok: false, error: "ios-device-not-attachable", hardwareId: parsed.udid, command: inventory, diagnostic: appleTrustDiagnostic("status", parsed.udid, hostDevice, inventory) } };
    }
    if (parsed.connection === "wifi" && hostDevice.connection !== "wifi") {
        return { status: 409, payload: { ok: false, error: "ios-wifi-device-not-network-visible", hardwareId: parsed.udid, diagnostic: appleTrustDiagnostic("connect", parsed.udid, hostDevice, inventory) } };
    }
    const connection = parsed.connectionProvided ? parsed.connection : hostDevice.connection;
    const lease = claimPhysicalLease(ownerId, {
        backend: parsed.backend,
        hardwareId: parsed.udid,
        deviceId: parsed.deviceId,
        connection,
        transport: { type: connection, host: connection === "wifi" ? parsed.host : null, port: connection === "wifi" ? parsed.port : null, visibleVia: "xctrace" },
    });
    if (lease.status !== 200) return lease;
    const leasePayload = lease.payload as { result?: { lease?: unknown } };
    const now = new Date().toISOString();
    const device = {
        id: parsed.deviceId,
        name: parsed.name || hostDevice.name || parsed.udid,
        backend: "ios-device",
        kind: "mobile",
        platform: "ios",
        physical: true,
        ownerId,
        udid: parsed.udid,
        connection,
        transport: { type: connection, host: connection === "wifi" ? parsed.host : null, port: connection === "wifi" ? parsed.port : null, visibleVia: "xctrace" },
        hostDetails: hostDevice,
        status: "attached",
        creatable: false,
        attachable: true,
        attachedAt: now,
        updatedAt: now,
    };
    try {
        writeOwnerDevices(ownerId, parsed.stateKey, [...readOwnerDevices(ownerId, parsed.stateKey), device]);
    } catch (error) {
        releasePhysicalBrokerLease(ownerId, { backend: parsed.backend, hardwareId: parsed.udid, deviceId: parsed.deviceId });
        return { status: 500, payload: { ok: false, error: "owner-state-write-failed", detail: error instanceof Error ? error.message : String(error) } };
    }
    const heartbeat = startBrokerPhysicalLeaseHeartbeat(ownerId, parsed.backend, parsed.udid, parsed.deviceId, leaseTtlMs(leasePayload.result?.lease as Record<string, unknown>));
    return { status: 200, payload: { ok: true, result: { device, lease: leasePayload.result?.lease, heartbeat, provider: "xcrun", inventory } } };
}

function appleTrustStatus(ownerId: string, params: unknown, normalized: ReturnType<typeof normalizeBrokerOptions>) {
    const parsed = validateAppleTrustParams(params);
    if (!parsed.ok) return appleTrustParamError(parsed);
    const xcrun = executableFor("xcrun", normalized);
    const inventory = normalized.commandRunner({ mode: "exec", provider: "xcrun", executable: xcrun, args: ["xctrace", "list", "devices"] }, {
        timeoutMs: normalized.commandTimeoutMs,
        outputLimit: DEVICE_BROKER_COMMAND_OUTPUT_LIMIT,
    });
    if (!commandSucceeded(inventory)) {
        return {
            status: 502,
            payload: {
                ok: false,
                error: inventory.error === "executable-not-found" ? "ios-wireless-missing-xcrun" : "xctrace-inventory-failed",
                result: {
                    ownerId,
                    ...appleTrustDiagnostic(parsed.action, parsed.udid, null, inventory),
                },
            },
        };
    }
    const devices = parseXctraceDevices(inventory.stdout || "");
    const selected = parsed.udid ? devices.find((device) => device.udid === parsed.udid) || null : null;
    const diagnostic = {
        ownerId,
        ...appleTrustDiagnostic(parsed.action, parsed.udid, selected, inventory),
        inventory: {
            devices,
            count: devices.length,
        },
    };
    if (parsed.action === "status") {
        return { status: 200, payload: { ok: true, result: diagnostic } };
    }
    if (selected?.connection === "wifi" && selected.availability !== "unavailable" && parsed.action === "connect") {
        return { status: 200, payload: { ok: true, result: { ...diagnostic, alreadyNetworkVisible: true, manualRequired: false } } };
    }
    return {
        status: 409,
        payload: {
            ok: false,
            error: "ios-apple-pairing-manual-required",
            result: diagnostic,
        },
    };
}

function attachPhysicalDevice(ownerId: string, params: unknown, normalized: ReturnType<typeof normalizeBrokerOptions>) {
    const parsed = validateAttachParams(params);
    if (!parsed.ok) return attachParamError(parsed);
    return parsed.backend === "android-device"
        ? brokerAttachAndroid(ownerId, parsed, normalized)
        : brokerAttachIos(ownerId, parsed, normalized);
}

function detachPhysicalDevice(ownerId: string, params: unknown) {
    const parsed = validateAttachParams(params);
    if (!parsed.ok) return attachParamError(parsed);
    const input = params as Record<string, unknown>;
    if (typeof input.deviceId !== "string" || !input.deviceId.trim()) {
        return { status: 400, payload: { ok: false, error: "invalid-device-id" } };
    }
    const devices = readOwnerDevices(ownerId, parsed.stateKey);
    const device = devices.find((candidate) => candidate && typeof candidate === "object" && (candidate as { id?: unknown }).id === parsed.deviceId) as Record<string, unknown> | undefined;
    if (!device) return { status: 404, payload: { ok: false, error: "owner-device-not-found", deviceId: parsed.deviceId } };
    const hardwareId = parsed.backend === "android-device" ? String(device.serial || "") : String(device.udid || "");
    if (hardwareId) stopBrokerPhysicalLeaseHeartbeat(ownerId, parsed.backend, hardwareId, parsed.deviceId);
    if (hardwareId) releasePhysicalBrokerLease(ownerId, { backend: parsed.backend, hardwareId, deviceId: parsed.deviceId });
    writeOwnerDevices(ownerId, parsed.stateKey, devices.filter((candidate) => !(candidate && typeof candidate === "object" && (candidate as { id?: unknown }).id === parsed.deviceId)));
    return { status: 200, payload: { ok: true, result: { detached: parsed.deviceId, device, physicalDevicePoweredOff: false, disconnected: false } } };
}

function listAttachedPhysicalDevices(ownerId: string, params: unknown) {
    const parsed = validateLeaseParams(params, "list");
    if (!parsed.ok) return leaseParamError(parsed);
    return { status: 200, payload: { ok: true, result: { ownerId, backend: parsed.backend, devices: readOwnerDevices(ownerId, parsed.backend), leases: listPhysicalLeases(ownerId, parsed.backend) } } };
}

function validateCommandParams(params: unknown): CommandParamError | CommandParamSuccess {
    if (!params || typeof params !== "object" || Array.isArray(params)) {
        return { ok: false, status: 400, error: "invalid-command-params" };
    }
    const input = params as Record<string, unknown>;
    const backend = typeof input.backend === "string" ? input.backend : "";
    const stateKey = DEVICE_BROKER_COMMAND_BACKENDS.get(backend);
    if (!stateKey) {
        return { ok: false, status: 400, error: "invalid-command-backend", allowed: [...DEVICE_BROKER_COMMAND_BACKENDS.keys()] };
    }
    const command = typeof input.command === "string" ? input.command : "";
    if (!DEVICE_BROKER_LIFECYCLE_COMMANDS.has(command)) {
        return { ok: false, status: 400, error: "unsupported-lifecycle-command", allowed: [...DEVICE_BROKER_LIFECYCLE_COMMANDS] };
    }
    const deviceId = typeof input.deviceId === "string" ? input.deviceId.trim() : "";
    if (!deviceId || deviceId.length > 128 || /[^a-zA-Z0-9._:-]/.test(deviceId)) {
        return { ok: false, status: 400, error: "invalid-device-id" };
    }
    const dryRun = input.dryRun === true;
    return { ok: true, backend, stateKey, command, deviceId, force: input.force === true, dryRun };
}

function commandParamError(parsed: CommandParamError) {
    return {
        status: parsed.status,
        payload: {
            ok: false,
            error: parsed.error,
            ...(parsed.allowed ? { allowed: parsed.allowed } : {}),
        },
    };
}

function validateAppiumParams(params: unknown, action: "status" | "record" | "clear" | "start" | "stop" | "session" | "delete-session" | "request"): AppiumParamError | AppiumParamSuccess {
    if (!params || typeof params !== "object" || Array.isArray(params)) {
        return { ok: false, status: 400, error: "invalid-appium-params" };
    }
    const input = params as Record<string, unknown>;
    const backend = typeof input.backend === "string" ? input.backend : "";
    const stateKey = DEVICE_BROKER_APPIUM_BACKENDS.get(backend);
    if (!stateKey) {
        return { ok: false, status: 400, error: "invalid-appium-backend", allowed: [...DEVICE_BROKER_APPIUM_BACKENDS.keys()] };
    }
    const deviceId = typeof input.deviceId === "string" ? input.deviceId.trim() : "";
    if (!deviceId || deviceId.length > 128 || /[^a-zA-Z0-9._:-]/.test(deviceId)) {
        return { ok: false, status: 400, error: action === "record" ? "invalid-device-id" : "invalid-appium-device-id" };
    }
    return { ok: true, backend, stateKey, deviceId };
}

function allowedAppiumRequests() {
    return [...DEVICE_BROKER_APPIUM_REQUEST_ALLOWLIST.entries()]
        .flatMap(([path, methods]) => [...methods].map((method) => `${method} ${path}`));
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
    return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function jsonBodySize(value: unknown) {
    try {
        return Buffer.byteLength(JSON.stringify(value), "utf8");
    } catch {
        return Infinity;
    }
}

function safeText(value: unknown, maxLength = 512): value is string {
    return typeof value === "string" && value.length > 0 && value.length <= maxLength && !/[\u0000-\u001f]/.test(value);
}

function safeAbsolutePath(value: unknown) {
    return safeText(value, 1024) && value.startsWith("/") && !value.includes("..") && !value.includes("://");
}

function safeAppId(value: unknown) {
    return safeText(value, 256) && /^[A-Za-z][A-Za-z0-9_-]*(?:\.[A-Za-z][A-Za-z0-9_-]*)+$/.test(value);
}

function safeAndroidComponent(value: unknown) {
    return safeText(value, 256) && /^[A-Za-z][A-Za-z0-9_.$]*(?:\.[A-Za-z][A-Za-z0-9_.$]*)*\/\.?[A-Za-z][A-Za-z0-9_.$]*$/.test(value);
}

function emptyOrPlainBody(body: unknown) {
    return body === null || isPlainRecord(body);
}

function validateAndroidShellRequest(command: unknown, args: unknown): AppiumRequestBodyValidation {
    if (command === "svc" && Array.isArray(args) && args.every((arg) => typeof arg === "string")) {
        const [service, action] = args;
        if (args.length === 2 && ["wifi", "data"].includes(service) && ["enable", "disable"].includes(action)) {
            return { ok: true };
        }
    }
    if (command === "settings" && Array.isArray(args) && args.every((arg) => typeof arg === "string")) {
        const [verb, namespace, key, value] = args;
        if (args.length === 4 && verb === "put" && namespace === "system" && key === "accelerometer_rotation" && ["0", "1"].includes(value)) {
            return { ok: true };
        }
        if (args.length === 4 && verb === "put" && namespace === "system" && key === "user_rotation" && ["0", "1", "2", "3"].includes(value)) {
            return { ok: true };
        }
        if (args.length === 4 && verb === "put" && namespace === "global" && key === "airplane_mode_on" && ["0", "1"].includes(value)) {
            return { ok: true };
        }
    }
    if (command === "am" && Array.isArray(args) && args.length === 3 && args[0] === "start" && args[1] === "-n" && safeAndroidComponent(args[2])) {
        return { ok: true };
    }
    if (command === "am" && Array.isArray(args) && args.every((arg) => typeof arg === "string")) {
        if (args.length === 6 && args[0] === "broadcast" && args[1] === "-a" && args[2] === "android.intent.action.AIRPLANE_MODE" && args[3] === "--ez" && args[4] === "state" && ["true", "false"].includes(args[5])) {
            return { ok: true };
        }
    }
    if (command === "pm" && Array.isArray(args) && args.length === 2 && args[0] === "clear" && safeAppId(args[1])) {
        return { ok: true };
    }
    return { ok: false, status: 403, error: "disallowed-appium-mobile-shell-command", allowed: ["settings put system accelerometer_rotation", "settings put system user_rotation", "settings put global airplane_mode_on", "svc wifi|data enable|disable", "am broadcast airplane mode", "am start -n <component>", "pm clear <package>"] };
}

function validateAppiumExecuteSyncBody(backend: string, body: unknown): AppiumRequestBodyValidation {
    if (!isPlainRecord(body) || typeof body.script !== "string") {
        return { ok: false, status: 400, error: "invalid-appium-execute-sync-body" };
    }
    const args = body.args;
    if (body.script === "mobile: shell") {
        if (!backend.startsWith("android") || !Array.isArray(args) || args.length !== 1 || !isPlainRecord(args[0])) {
            return { ok: false, status: 403, error: "disallowed-appium-mobile-shell-command" };
        }
        return validateAndroidShellRequest(args[0].command, args[0].args);
    }
    if (body.script === "mobile: activeAppInfo" && backend.startsWith("ios") && Array.isArray(args) && args.length === 0) {
        return { ok: true };
    }
    if (body.script === "mobile: pressButton" && backend.startsWith("ios") && Array.isArray(args) && args.length === 1 && isPlainRecord(args[0]) && args[0].name === "home") {
        return { ok: true };
    }
    if ((body.script === "mobile: lock" || body.script === "mobile: unlock") && backend.startsWith("ios") && Array.isArray(args) && args.length === 0) {
        return { ok: true };
    }
    return { ok: false, status: 403, error: "disallowed-appium-mobile-script", allowed: ["mobile: activeAppInfo", "mobile: pressButton home", "mobile: lock", "mobile: unlock", "mobile: shell allowlist"] };
}

function validateAppiumRequestBody(backend: string, method: "GET" | "POST" | "DELETE", path: string, body: unknown): AppiumRequestBodyValidation {
    const allowedMethods = DEVICE_BROKER_APPIUM_REQUEST_ALLOWLIST.get(path);
    if (!allowedMethods?.has(method)) {
        return { ok: false, status: 403, error: "disallowed-appium-request", allowed: allowedAppiumRequests() };
    }
    if (method === "GET") {
        return body === null ? { ok: true } : { ok: false, status: 400, error: "invalid-appium-request-body" };
    }
    if (!emptyOrPlainBody(body)) {
        return { ok: false, status: 400, error: "invalid-appium-request-body" };
    }
    if (path === "/execute/sync") return validateAppiumExecuteSyncBody(backend, body);
    if (path === "/actions") return isPlainRecord(body) && Array.isArray(body.actions) && body.actions.length > 0 && body.actions.length <= 8
        ? { ok: true }
        : { ok: false, status: 400, error: "invalid-appium-actions-body" };
    if (path === "/keys") return isPlainRecord(body) && safeText(body.text, 4096) && Array.isArray(body.value) && body.value.every((entry) => typeof entry === "string")
        ? { ok: true }
        : { ok: false, status: 400, error: "invalid-appium-keys-body" };
    if (path === "/back") return isPlainRecord(body) && Object.keys(body).length === 0
        ? { ok: true }
        : { ok: false, status: 400, error: "invalid-appium-back-body" };
    if (path === "/orientation") return isPlainRecord(body) && typeof body.orientation === "string" && ["PORTRAIT", "LANDSCAPE"].includes(body.orientation)
        ? { ok: true }
        : { ok: false, status: 400, error: "invalid-appium-orientation-body" };
    if (path === "/url") return isPlainRecord(body) && safeText(body.url, 2048) && /^[a-z][a-z0-9+.-]*:/i.test(body.url)
        ? { ok: true }
        : { ok: false, status: 400, error: "invalid-appium-url-body" };
    if (path === "/location") {
        const location = isPlainRecord(body) ? body.location : null;
        return isPlainRecord(location)
            && typeof location.latitude === "number" && Number.isFinite(location.latitude) && location.latitude >= -90 && location.latitude <= 90
            && typeof location.longitude === "number" && Number.isFinite(location.longitude) && location.longitude >= -180 && location.longitude <= 180
            && (location.altitude === undefined || (typeof location.altitude === "number" && Number.isFinite(location.altitude)))
            ? { ok: true }
            : { ok: false, status: 400, error: "invalid-appium-location-body" };
    }
    if (path === "/appium/device/press_keycode") return backend.startsWith("android") && isPlainRecord(body) && Number.isInteger(body.keycode) && Number(body.keycode) >= 0 && Number(body.keycode) <= 300
        ? { ok: true }
        : { ok: false, status: 403, error: "disallowed-appium-press-keycode" };
    if (path === "/appium/device/install_app") return isPlainRecord(body) && safeAbsolutePath(body.appPath)
        ? { ok: true }
        : { ok: false, status: 400, error: "invalid-appium-install-app-body" };
    if (["/appium/device/activate_app", "/appium/device/remove_app", "/appium/device/terminate_app", "/appium/device/app_state"].includes(path)) {
        return isPlainRecord(body) && safeAppId(body.appId)
            ? { ok: true }
            : { ok: false, status: 400, error: "invalid-appium-app-id-body" };
    }
    if (path === "/appium/device/set_clipboard") return isPlainRecord(body) && safeText(body.content, 16384) && body.contentType === "plaintext" && (body.label === undefined || safeText(body.label, 128))
        ? { ok: true }
        : { ok: false, status: 400, error: "invalid-appium-clipboard-body" };
    if (path === "/appium/device/get_clipboard") return isPlainRecord(body) && body.contentType === "plaintext"
        ? { ok: true }
        : { ok: false, status: 400, error: "invalid-appium-clipboard-body" };
    return { ok: false, status: 403, error: "disallowed-appium-request", allowed: allowedAppiumRequests() };
}

function validateAppiumRequestParams(params: unknown): AppiumRequestParamError | AppiumRequestParamSuccess {
    const parsed = validateAppiumParams(params, "request");
    if (!parsed.ok) return parsed;
    const input = params as Record<string, unknown>;
    const method = typeof input.method === "string" ? input.method.toUpperCase() : "GET";
    if (!["GET", "POST", "DELETE"].includes(method)) {
        return { ok: false, status: 400, error: "invalid-appium-request-method", allowed: ["GET", "POST", "DELETE"] };
    }
    const path = typeof input.path === "string" ? input.path.trim() : "";
    if (!path || path.length > 512 || !path.startsWith("/") || path.includes("://") || path.includes("..") || /[\u0000-\u001f]/.test(path)) {
        return { ok: false, status: 400, error: "invalid-appium-request-path" };
    }
    const body = input.body ?? null;
    if (body !== null && (!isPlainRecord(body) || jsonBodySize(body) > DEVICE_BROKER_RPC_BODY_LIMIT)) {
        return { ok: false, status: 400, error: "invalid-appium-request-body" };
    }
    const bodyValidation = validateAppiumRequestBody(parsed.backend, method as "GET" | "POST" | "DELETE", path, body);
    if (!bodyValidation.ok) return bodyValidation;
    return { ...parsed, method: method as "GET" | "POST" | "DELETE", path, body };
}

function requestedAppiumPort(params: unknown) {
    if (!params || typeof params !== "object" || Array.isArray(params)) return null;
    const input = params as Record<string, unknown>;
    const value = input.port ?? input.appiumPort ?? input.serverPort;
    return typeof value === "number" && Number.isInteger(value) && value >= 1 && value <= 65535 ? value : null;
}

function defaultAppiumPort(ownerId: string, backend: string, deviceId: string) {
    const digest = createHash("sha256").update(`${ownerId}:${backend}:${deviceId}:appium`).digest();
    return 20000 + digest.readUInt16BE(0) % 20000;
}

function appiumAutomationName(backend: string) {
    return backend.startsWith("android") ? "UiAutomator2" : "XCUITest";
}

function appiumProviderName(backend: string) {
    return backend.startsWith("android") ? "appium-uiautomator2" : "appium-xcuitest";
}

function appiumCapabilities(backend: string, device: unknown) {
    if (!device || typeof device !== "object") return {};
    const record = device as Record<string, unknown>;
    if (backend.startsWith("android")) {
        const serial = androidSerial(device);
        return {
            platformName: "Android",
            "appium:automationName": "UiAutomator2",
            "appium:deviceName": field(device, "name") || field(device, "id") || backend,
            ...(serial ? { "appium:udid": serial } : {}),
            ...(typeof record.avdName === "string" && record.avdName ? { "appium:avd": record.avdName } : {}),
        };
    }
    return {
        platformName: "iOS",
        "appium:automationName": "XCUITest",
        "appium:deviceName": field(device, "simulatorName") || field(device, "name") || field(device, "id") || backend,
        ...(typeof record.udid === "string" && record.udid ? { "appium:udid": record.udid } : {}),
        ...(backend === "ios-device" ? { "appium:realDevice": true } : {}),
    };
}

async function fetchAppiumJson(url: string, options: { method?: string; body?: unknown; timeoutMs?: number } = {}) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), Math.min(30000, Math.max(1, options.timeoutMs || DEVICE_BROKER_COMMAND_TIMEOUT_MS)));
    try {
        const response = await fetch(url, {
            method: options.method || "GET",
            signal: controller.signal,
            headers: options.body === undefined ? undefined : { "content-type": "application/json" },
            body: options.body === undefined ? undefined : JSON.stringify(options.body),
        });
        const text = await response.text();
        let body: unknown = null;
        try {
            body = text ? JSON.parse(text) : null;
        } catch {
            body = { raw: truncateOutput(text, DEVICE_BROKER_COMMAND_OUTPUT_LIMIT) };
        }
        return { ok: response.ok, status: response.status, body };
    } catch (error) {
        return {
            ok: false,
            status: null,
            body: {
                error: error instanceof Error && error.name === "AbortError" ? "timeout" : error instanceof Error ? error.message : String(error),
            },
        };
    } finally {
        clearTimeout(timer);
    }
}

function brokerOwnedAppiumPid(appium: unknown) {
    if (!appium || typeof appium !== "object") return null;
    const metadata = appium as { serverPid?: unknown; processOwner?: unknown; startedBy?: unknown };
    if (metadata.processOwner !== "host-broker" && metadata.startedBy !== "broker.appium.start") return null;
    return typeof metadata.serverPid === "number" && Number.isInteger(metadata.serverPid) && metadata.serverPid > 0
        ? metadata.serverPid
        : null;
}

function brokerOwnedAppiumServerUrl(appium: unknown) {
    if (!appium || typeof appium !== "object") return null;
    const metadata = appium as { serverUrl?: unknown; processOwner?: unknown; startedBy?: unknown };
    if (metadata.processOwner !== "host-broker" && metadata.startedBy !== "broker.appium.start") return null;
    if (typeof metadata.serverUrl !== "string") return null;
    try {
        const url = new URL(metadata.serverUrl);
        if (url.protocol !== "http:" || url.hostname !== "127.0.0.1") return null;
        return `${url.origin}${url.pathname === "/" ? "" : url.pathname}`;
    } catch {
        return null;
    }
}

function terminateBrokerOwnedAppium(appium: unknown) {
    const serverPid = brokerOwnedAppiumPid(appium);
    if (!serverPid) return { attempted: false, ok: true };
    return processSignal(serverPid, "SIGTERM");
}

function processSignal(pid: unknown, signal: NodeJS.Signals) {
    if (typeof pid !== "number" || !Number.isInteger(pid) || pid <= 0) {
        return { attempted: false, ok: true };
    }
    try {
        process.kill(pid, signal);
        return { attempted: true, ok: true, pid, signal };
    } catch (error) {
        const detail = error instanceof Error ? error.message : String(error);
        const code = error && typeof error === "object" && "code" in error ? String((error as { code?: unknown }).code) : null;
        return { attempted: true, ok: code === "ESRCH", stale: code === "ESRCH", pid, signal, error: detail };
    }
}

function deviceHasRuntimeMetadata(record: Record<string, unknown>) {
    return record.appium !== undefined || record.recording !== undefined;
}

function cleanupOwnerPhysicalLease(ownerId: string, stateKey: string, record: Record<string, unknown>) {
    const hardwareId = stateKey === "android-device"
        ? (typeof record.serial === "string" ? record.serial : "")
        : (typeof record.udid === "string" ? record.udid : "");
    if (!hardwareId) return { attempted: false, ok: true };
    const released = releasePhysicalBrokerLease(ownerId, { backend: stateKey, hardwareId, deviceId: record.id });
    return {
        attempted: true,
        ok: released.status === 200 || released.status === 404,
        status: released.status,
        payload: released.payload,
    };
}

function shouldStopOwnerDevice(stateKey: string, status: unknown) {
    if (stateKey === "android-device" || stateKey === "ios-device") return false;
    return ["running", "booted", "started", "starting"].includes(String(status || "").toLowerCase());
}

function cleanupOwnerDeviceRuntime(ownerId: string, stateKey: string, device: unknown, normalized: ReturnType<typeof normalizeBrokerOptions>, options: { stopDevices: boolean; detachPhysical: boolean }) {
    if (!device || typeof device !== "object" || Array.isArray(device)) {
        return { device, changed: false, result: { skipped: true, reason: "invalid-device-record" } };
    }
    const record = device as Record<string, unknown>;
    const id = typeof record.id === "string" ? record.id : null;
    const backend = DEVICE_BROKER_STATE_BACKENDS.get(stateKey) || stateKey;
    const result: Record<string, unknown> = { stateKey, backend, deviceId: id, changed: false };
    let updated = { ...record };
    let changed = false;

    if (record.appium !== undefined) {
        const signal = terminateBrokerOwnedAppium(record.appium);
        updated.appium = null;
        changed = true;
        result.appium = { cleared: true, signal };
    }

    if (record.recording !== undefined) {
        const recording = record.recording && typeof record.recording === "object" ? record.recording as Record<string, unknown> : {};
        const signal = processSignal(recording.pid, "SIGINT");
        updated.recording = null;
        changed = true;
        result.recording = { cleared: true, signal };
    }

    if ((stateKey === "android-device" || stateKey === "ios-device") && options.detachPhysical) {
        const lease = cleanupOwnerPhysicalLease(ownerId, stateKey, record);
        if (updated.status !== "detached") {
            updated.status = "detached";
            changed = true;
        }
        result.physical = { detached: true, poweredOff: false, disconnected: false, lease };
    } else if (options.stopDevices && id && shouldStopOwnerDevice(stateKey, record.status)) {
        const parsed = { ok: true as const, backend, stateKey, command: "device_stop", deviceId: id, force: true, dryRun: false };
        const providerCommand = providerCommandFor(parsed, record, normalized);
        if ("error" in providerCommand) {
            result.stop = { attempted: false, ok: false, error: providerCommand.error, missing: providerCommand.missing };
        } else {
            const execution = normalized.commandRunner(providerCommand, {
                timeoutMs: normalized.commandTimeoutMs,
                outputLimit: DEVICE_BROKER_COMMAND_OUTPUT_LIMIT,
            });
            const ok = commandSucceeded(execution);
            result.stop = { attempted: true, ok, execution };
            if (ok) {
                updated.status = "stopped";
                changed = true;
            }
        }
    }

    if (changed) updated.updatedAt = new Date().toISOString();
    result.changed = changed;
    if (!changed && !deviceHasRuntimeMetadata(record)) result.skipped = true;
    return { device: changed ? updated : device, changed, result };
}

function cleanupOwnerRuntime(ownerId: string, params: unknown, normalized: ReturnType<typeof normalizeBrokerOptions>) {
    const input = params && typeof params === "object" && !Array.isArray(params) ? params as Record<string, unknown> : {};
    const stopDevices = input.stopDevices !== false;
    const detachPhysical = input.detachPhysical !== false;
    const backendFilter = typeof input.backend === "string"
        ? DEVICE_BROKER_BACKEND_STATE_KEYS.includes(input.backend) ? input.backend : DEVICE_BROKER_COMMAND_BACKENDS.get(input.backend)
        : null;
    if (input.backend !== undefined && !backendFilter) {
        return { status: 400, payload: { ok: false, error: "invalid-cleanup-backend", allowed: [...DEVICE_BROKER_BACKEND_STATE_KEYS, ...DEVICE_BROKER_COMMAND_BACKENDS.keys()] } };
    }
    const stateKeys = backendFilter ? [backendFilter] : DEVICE_BROKER_BACKEND_STATE_KEYS;
    const results = [];
    let changedDevices = 0;
    let failed = 0;
    for (const stateKey of stateKeys) {
        let devices: unknown[];
        try {
            devices = readOwnerDevices(ownerId, stateKey);
        } catch {
            failed += 1;
            results.push({ stateKey, ok: false, error: "owner-devices-file-too-large" });
            continue;
        }
        let backendChanged = false;
        const deviceResults: unknown[] = [];
        const updatedDevices = devices.map((device) => {
            const cleanup = cleanupOwnerDeviceRuntime(ownerId, stateKey, device, normalized, { stopDevices, detachPhysical });
            if (cleanup.changed) {
                backendChanged = true;
                changedDevices += 1;
            }
            deviceResults.push(cleanup.result);
            const stop = cleanup.result && typeof cleanup.result === "object" ? (cleanup.result as { stop?: { ok?: boolean; attempted?: boolean }; appium?: { signal?: { ok?: boolean; attempted?: boolean } }; recording?: { signal?: { ok?: boolean; attempted?: boolean } }; physical?: { lease?: { ok?: boolean; attempted?: boolean } } }) : {};
            if (stop.stop?.attempted && !stop.stop.ok) failed += 1;
            if (stop.appium?.signal?.attempted && !stop.appium.signal.ok) failed += 1;
            if (stop.recording?.signal?.attempted && !stop.recording.signal.ok) failed += 1;
            if (stop.physical?.lease?.attempted && !stop.physical.lease.ok) failed += 1;
            return cleanup.device;
        });
        if (backendChanged) writeOwnerDevices(ownerId, stateKey, updatedDevices);
        results.push({ stateKey, ok: true, changed: backendChanged, devices: deviceResults });
    }
    return {
        status: 200,
        payload: {
            ok: failed === 0,
            result: {
                ownerId,
                cleaned: true,
                stopDevices,
                detachPhysical,
                changedDevices,
                failed,
                results,
                authority: "host-broker",
            },
        },
    };
}

function validateAppiumListParams(params: unknown): AppiumParamError | AppiumListParamSuccess {
    if (!params || typeof params !== "object" || Array.isArray(params)) {
        return { ok: false, status: 400, error: "invalid-appium-params" };
    }
    const input = params as Record<string, unknown>;
    const backend = typeof input.backend === "string" ? input.backend : "";
    const stateKey = DEVICE_BROKER_APPIUM_BACKENDS.get(backend);
    if (!stateKey) {
        return { ok: false, status: 400, error: "invalid-appium-backend", allowed: [...DEVICE_BROKER_APPIUM_BACKENDS.keys()] };
    }
    return { ok: true, backend, stateKey };
}

function appiumParamError(parsed: AppiumParamError) {
    return {
        status: parsed.status,
        payload: {
            ok: false,
            error: parsed.error,
            ...(parsed.allowed ? { allowed: parsed.allowed } : {}),
        },
    };
}

function stringMetadataField(input: Record<string, unknown>, name: string, maxLength: number) {
    const value = input[name];
    if (value === undefined || value === null) return undefined;
    if (typeof value !== "string") return null;
    const trimmed = value.trim();
    if (!trimmed || trimmed.length > maxLength || /[\u0000-\u001f]/.test(trimmed)) return null;
    return trimmed;
}

function numberMetadataField(input: Record<string, unknown>, name: string, min: number, max: number) {
    const value = input[name];
    if (value === undefined || value === null) return undefined;
    if (typeof value !== "number" || !Number.isInteger(value) || value < min || value > max) return null;
    return value;
}

function appiumMetadata(params: unknown): AppiumMetadataResult {
    if (!params || typeof params !== "object" || Array.isArray(params)) {
        return { ok: false, status: 400, error: "invalid-appium-params" };
    }
    const root = params as Record<string, unknown>;
    const nested = root.appium && typeof root.appium === "object" && !Array.isArray(root.appium)
        ? root.appium as Record<string, unknown>
        : null;
    const input = nested ? { ...root, ...nested } : root;
    const serverUrl = stringMetadataField(input, "serverUrl", 2048);
    if (serverUrl === null) return { ok: false, status: 400, error: "invalid-appium-server-url" };
    if (serverUrl !== undefined) {
        try {
            const parsed = new URL(serverUrl);
            if (!["http:", "https:"].includes(parsed.protocol)) return { ok: false, status: 400, error: "invalid-appium-server-url" };
        } catch {
            return { ok: false, status: 400, error: "invalid-appium-server-url" };
        }
    }
    const sessionId = stringMetadataField(input, "sessionId", 512);
    if (sessionId === null) return { ok: false, status: 400, error: "invalid-appium-session-id" };
    const automationName = stringMetadataField(input, "automationName", 128);
    if (automationName === null) return { ok: false, status: 400, error: "invalid-appium-automation-name" };
    const provider = stringMetadataField(input, "provider", 128);
    if (provider === null) return { ok: false, status: 400, error: "invalid-appium-provider" };
    const serverPid = numberMetadataField(input, "serverPid", 1, Number.MAX_SAFE_INTEGER);
    if (serverPid === null) return { ok: false, status: 400, error: "invalid-appium-server-pid" };
    const port = numberMetadataField(input, "port", 1, 65535);
    if (port === null) return { ok: false, status: 400, error: "invalid-appium-port" };
    const physical = input.physical;
    if (physical !== undefined && typeof physical !== "boolean") {
        return { ok: false, status: 400, error: "invalid-appium-physical" };
    }
    const metadata: Record<string, unknown> = {
        authority: "host-broker",
        updatedAt: new Date().toISOString(),
    };
    if (serverUrl !== undefined) metadata.serverUrl = serverUrl;
    if (sessionId !== undefined) metadata.sessionId = sessionId;
    if (automationName !== undefined) metadata.automationName = automationName;
    if (provider !== undefined) metadata.provider = provider;
    if (serverPid !== undefined) metadata.serverPid = serverPid;
    if (port !== undefined) metadata.port = port;
    if (physical !== undefined) metadata.physical = physical;
    if (!metadata.serverUrl && !metadata.sessionId && !metadata.serverPid && !metadata.port) {
        return { ok: false, status: 400, error: "missing-appium-metadata" };
    }
    return { ok: true, appium: metadata };
}

function field(device: unknown, name: string): string | null {
    if (!device || typeof device !== "object") return null;
    const value = (device as Record<string, unknown>)[name];
    return typeof value === "string" && value ? value : null;
}

function numberField(device: unknown, name: string): number | null {
    if (!device || typeof device !== "object") return null;
    const value = (device as Record<string, unknown>)[name];
    return typeof value === "number" && Number.isFinite(value) ? value : null;
}

function executableFor(provider: string, normalized: ReturnType<typeof normalizeBrokerOptions>) {
    return normalized.providerPaths[provider] || provider;
}

function isGuid(value: unknown): value is string {
    return typeof value === "string" && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value);
}

function androidSerial(device: unknown) {
    return field(device, "serial") || (numberField(device, "port") ? `emulator-${numberField(device, "port")}` : null);
}

function providerCommandFor(parsed: CommandParamSuccess, device: unknown, normalized: ReturnType<typeof normalizeBrokerOptions>): ProviderCommand | { error: string; missing: string[] } {
    if (parsed.backend === "android-emulator") {
        const adb = executableFor("adb", normalized);
        const emulator = executableFor("emulator", normalized);
        const avdmanager = executableFor("avdmanager", normalized);
        const serial = androidSerial(device);
        const avdName = field(device, "avdName");
        if (parsed.command === "device_status") {
            if (!serial) return { error: "missing-provider-metadata", missing: ["serial or port"] };
            return { mode: "exec", provider: "adb", executable: adb, args: ["-s", serial, "get-state"] };
        }
        if (parsed.command === "device_stop") {
            if (!serial) return { error: "missing-provider-metadata", missing: ["serial or port"] };
            return { mode: "exec", provider: "adb", executable: adb, args: ["-s", serial, "emu", "kill"] };
        }
        if (parsed.command === "device_delete") {
            if (!avdName) return { error: "missing-provider-metadata", missing: ["avdName"] };
            return { mode: "exec", provider: "avdmanager", executable: avdmanager, args: ["delete", "avd", "--name", avdName] };
        }
        if (!avdName) return { error: "missing-provider-metadata", missing: ["avdName"] };
        const port = numberField(device, "port");
        return { mode: "detached", provider: "emulator", executable: emulator, args: ["-avd", avdName, ...(port ? ["-port", String(port)] : [])] };
    }

    if (parsed.backend === "android-device") {
        const serial = field(device, "serial");
        if ((parsed.command === "device_status" || parsed.command === "device_start") && serial) {
            return { mode: "exec", provider: "adb", executable: executableFor("adb", normalized), args: ["-s", serial, "get-state"] };
        }
        if (parsed.command === "device_status" || parsed.command === "device_start") return { error: "missing-provider-metadata", missing: ["serial"] };
        return { mode: "noop", provider: "android-device", reason: "physical Android stop/delete does not power off or disconnect the real device" };
    }

    if (parsed.backend === "ios-simulator") {
        const target = field(device, "udid") || field(device, "simulatorName");
        if (!target) return { error: "missing-provider-metadata", missing: ["udid or simulatorName"] };
        const xcrun = executableFor("xcrun", normalized);
        if (parsed.command === "device_status") return { mode: "exec", provider: "xcrun", executable: xcrun, args: ["simctl", "list", "devices", target] };
        if (parsed.command === "device_start") return { mode: "exec", provider: "xcrun", executable: xcrun, args: ["simctl", "boot", target] };
        if (parsed.command === "device_stop") return { mode: "exec", provider: "xcrun", executable: xcrun, args: ["simctl", "shutdown", target] };
        return { mode: "exec", provider: "xcrun", executable: xcrun, args: ["simctl", "delete", target] };
    }

    if (parsed.backend === "ios-device") {
        const udid = field(device, "udid");
        if (parsed.command === "device_status" || parsed.command === "device_start") {
            if (!udid) return { error: "missing-provider-metadata", missing: ["udid"] };
            return { mode: "exec", provider: "xcrun", executable: executableFor("xcrun", normalized), args: ["devicectl", "device", "info", "details", "--device", udid] };
        }
        return { mode: "noop", provider: "ios-device", reason: "physical iOS stop/delete does not power off, erase, or disconnect the real device" };
    }

    if (parsed.backend === "windows-sandbox") {
        if (parsed.command === "device_status" || parsed.command === "device_delete") {
            return { mode: "noop", provider: "wsb", reason: "Windows Sandbox status/delete is represented by owner state in this broker layer" };
        }
        const wsb = executableFor("wsb", normalized);
        if (parsed.command === "device_stop") {
            const sandboxId = field(device, "sandboxId");
            if (!isGuid(sandboxId)) return { error: "missing-provider-metadata", missing: ["sandboxId GUID"] };
            return { mode: "exec", provider: "wsb", executable: wsb, args: ["stop", "--id", sandboxId], sandboxId };
        }
        const configPath = field(device, "configPath") || field(device, "wsbConfigPath");
        if (!configPath) return { error: "missing-provider-metadata", missing: ["configPath"] };
        let config: string;
        try {
            config = readFileSync(configPath, "utf-8");
        } catch {
            return { error: "missing-provider-metadata", missing: ["configPath readable"] };
        }
        const existingSandboxId = field(device, "sandboxId");
        const sandboxId = isGuid(existingSandboxId) ? existingSandboxId : randomUUID();
        return { mode: "exec", provider: "wsb", executable: wsb, args: ["start", "--id", sandboxId, "--config", config], sandboxId };
    }

    if (parsed.backend === "macos-vm") {
        const provider = field(device, "provider") === "auto" || !field(device, "provider") ? "tart" : field(device, "provider") || "tart";
        if (!DEVICE_BROKER_MACOS_PROVIDERS.has(provider)) {
            return { error: "unsupported-provider-command", missing: ["provider"] };
        }
        const instance = field(device, "providerInstance");
        if (!instance) return { error: "missing-provider-metadata", missing: ["providerInstance"] };
        const executable = executableFor(provider, normalized);
        if (parsed.command === "device_status") return { mode: "exec", provider, executable, args: provider === "tart" ? ["get", instance] : ["status", instance] };
        if (parsed.command === "device_start") return { mode: "exec", provider, executable, args: ["start", instance] };
        if (parsed.command === "device_stop") return { mode: "exec", provider, executable, args: ["stop", instance] };
        return { mode: "exec", provider, executable, args: ["delete", instance] };
    }

    return { error: "unsupported-provider-command", missing: [] };
}

function truncateOutput(value: unknown, limit: number) {
    const text = Buffer.isBuffer(value) ? value.toString("utf8") : String(value || "");
    return text.length > limit ? text.slice(0, limit) : text;
}

function executableExists(executable: string) {
    if (executable.includes("/") || executable.includes("\\")) {
        try {
            accessSync(executable, fsConstants.X_OK);
            return true;
        } catch {
            return false;
        }
    }
    const extensions = process.platform === "win32" && !/\.[^\\/]+$/.test(executable)
        ? (process.env.PATHEXT || ".EXE;.CMD;.BAT;.COM").split(";").filter(Boolean)
        : [""];
    for (const pathEntry of (process.env.PATH || "").split(delimiter).filter(Boolean)) {
        for (const extension of extensions) {
            try {
                accessSync(join(pathEntry, `${executable}${extension}`), fsConstants.X_OK);
                return true;
            } catch {
                // Continue PATH lookup without invoking a shell.
            }
        }
    }
    return false;
}

function defaultProviderCommandRunner(command: ProviderCommand, options: { timeoutMs: number; outputLimit: number }): ProviderCommandResult {
    if (command.mode === "noop") {
        return { mode: "noop", provider: command.provider, stdout: command.reason || "", stderr: "", status: 0 };
    }
    if (!command.executable) {
        return { mode: command.mode, provider: command.provider, error: "missing-executable", status: null };
    }
    if (command.mode === "detached") {
        if (!executableExists(command.executable)) {
            return { mode: "detached", provider: command.provider, executable: command.executable, args: command.args || [], status: null, error: "executable-not-found" };
        }
        try {
            const child = spawn(command.executable, command.args || [], { detached: true, stdio: "ignore" });
            child.once("error", () => undefined);
            child.unref();
            return { mode: "detached", provider: command.provider, executable: command.executable, args: command.args || [], pid: child.pid, status: 0 };
        } catch (error) {
            return { mode: "detached", provider: command.provider, executable: command.executable, args: command.args || [], status: null, error: error instanceof Error ? error.message : String(error) };
        }
    }
    const result = spawnSync(command.executable, command.args || [], {
        encoding: "utf8",
        timeout: options.timeoutMs,
        maxBuffer: options.outputLimit,
    });
    return {
        mode: "exec",
        provider: command.provider,
        executable: command.executable,
        args: command.args || [],
        status: result.status,
        signal: result.signal,
        stdout: truncateOutput(result.stdout, options.outputLimit),
        stderr: truncateOutput(result.stderr, options.outputLimit),
        error: result.error ? result.error.message : undefined,
        timedOut: result.error?.message?.includes("ETIMEDOUT"),
    };
}

function commandSucceeded(result: ProviderCommandResult) {
    return result.status === 0 && !result.error;
}

function mutateDeviceAfterCommand(ownerId: string, parsed: CommandParamSuccess, device: unknown, providerCommand?: ProviderCommand) {
    if (parsed.command === "device_status") return device;
    const devices = readOwnerDevices(ownerId, parsed.stateKey);
    if (parsed.command === "device_delete") {
        writeOwnerDevices(ownerId, parsed.stateKey, devices.filter((candidate) => {
            return !(candidate && typeof candidate === "object" && (candidate as { id?: unknown }).id === parsed.deviceId);
        }));
        return null;
    }
    const status = parsed.command === "device_start" ? "running" : "stopped";
    let updated: unknown = null;
    writeOwnerDevices(ownerId, parsed.stateKey, devices.map((candidate) => {
        if (candidate && typeof candidate === "object" && (candidate as { id?: unknown }).id === parsed.deviceId) {
            updated = {
                ...(candidate as object),
                status,
                ...(parsed.backend === "windows-sandbox" && parsed.command === "device_start" && providerCommand?.sandboxId ? { sandboxId: providerCommand.sandboxId } : {}),
                updatedAt: new Date().toISOString(),
            };
            return updated;
        }
        return candidate;
    }));
    return updated || device;
}

function lifecycleCommandPlan(ownerId: string, params: unknown, normalized?: ReturnType<typeof normalizeBrokerOptions>) {
    const parsed = validateCommandParams(params);
    if (!parsed.ok) return commandParamError(parsed);
    let devices: unknown[];
    try {
        devices = readOwnerDevices(ownerId, parsed.stateKey);
    } catch (error) {
        return { status: 413, payload: { ok: false, error: "owner-devices-file-too-large", backend: parsed.backend, stateKey: parsed.stateKey } };
    }
    const device = devices.find((candidate) => {
        return candidate && typeof candidate === "object" && (candidate as { id?: unknown }).id === parsed.deviceId;
    });
    if (!device) {
        return {
            status: 404,
            payload: {
                ok: false,
                error: "owner-device-not-found",
                ownerId,
                backend: parsed.backend,
                deviceId: parsed.deviceId,
            },
        };
    }
    return {
        status: 200,
        payload: {
            ok: true,
            result: {
                ownerId,
                backend: parsed.backend,
                stateKey: parsed.stateKey,
                command: parsed.command,
                deviceId: parsed.deviceId,
                force: parsed.force,
                dryRun: parsed.dryRun,
                device,
                providerCommand: normalized ? providerCommandFor(parsed, device, normalized) : null,
                execution: {
                    mode: "planned",
                    providerExecution: normalized ? "available" : "deferred",
                    mutatesHost: false,
                },
            },
        },
    };
}

function lifecycleCommandInvoke(ownerId: string, params: unknown, normalized: ReturnType<typeof normalizeBrokerOptions>) {
    const parsed = validateCommandParams(params);
    if (!parsed.ok) return commandParamError(parsed);
    const plan = lifecycleCommandPlan(ownerId, params, normalized);
    if (plan.status !== 200) return plan;
    const payload = plan.payload as { result?: { device?: unknown; providerCommand?: ProviderCommand | { error: string; missing: string[] } } };
    if (parsed.dryRun) {
        return {
            status: 200,
            payload: {
                ok: true,
                result: {
                    ...(payload.result || {}),
                    invoked: false,
                    dryRun: true,
                    execution: {
                        mode: "dry-run",
                        providerExecution: "available",
                        mutatesHost: false,
                    },
                },
            },
        };
    }
    const providerCommand = payload.result?.providerCommand;
    if (!providerCommand || "error" in providerCommand) {
        return {
            status: 400,
            payload: {
                ok: false,
                error: providerCommand?.error || "missing-provider-command",
                missing: providerCommand?.missing || [],
                plan: payload.result || null,
            },
        };
    }
    const execution = normalized.commandRunner(providerCommand, {
        timeoutMs: normalized.commandTimeoutMs,
        outputLimit: DEVICE_BROKER_COMMAND_OUTPUT_LIMIT,
    });
    const success = commandSucceeded(execution);
    const updatedDevice = success ? mutateDeviceAfterCommand(ownerId, parsed, payload.result?.device, providerCommand) : payload.result?.device;
    return {
        status: success ? 200 : 502,
        payload: {
            ok: success,
            ...(success ? {} : { error: "provider-command-failed" }),
            result: {
                ...(payload.result || {}),
                device: updatedDevice,
                invoked: true,
                dryRun: false,
                execution: {
                    mode: execution.mode,
                    providerExecution: "executed",
                    mutatesHost: success && parsed.command !== "device_status",
                    command: execution,
                },
            },
        },
    };
}

function ownerDeviceNotFound(ownerId: string, backend: string, deviceId: string) {
    return {
        status: 404,
        payload: {
            ok: false,
            error: "owner-device-not-found",
            ownerId,
            backend,
            deviceId,
        },
    };
}

function appiumSessionStatus(ownerId: string, params: unknown) {
    const parsed = validateAppiumParams(params, "status");
    if (!parsed.ok) return appiumParamError(parsed);
    let devices: unknown[];
    try {
        devices = readOwnerDevices(ownerId, parsed.stateKey);
    } catch {
        return { status: 413, payload: { ok: false, error: "owner-devices-file-too-large", backend: parsed.backend, stateKey: parsed.stateKey } };
    }
    const device = devices.find((candidate) => candidate && typeof candidate === "object" && (candidate as { id?: unknown }).id === parsed.deviceId);
    if (!device) return ownerDeviceNotFound(ownerId, parsed.backend, parsed.deviceId);
    const appium = device && typeof device === "object" ? (device as { appium?: unknown }).appium ?? null : null;
    return {
        status: 200,
        payload: {
            ok: true,
            result: {
                ownerId,
                backend: parsed.backend,
                stateKey: parsed.stateKey,
                deviceId: parsed.deviceId,
                device,
                appium,
                authority: "host-broker",
            },
        },
    };
}

function appiumSessionList(ownerId: string, params: unknown) {
    const parsed = validateAppiumListParams(params);
    if (!parsed.ok) return appiumParamError(parsed);
    let devices: unknown[];
    try {
        devices = readOwnerDevices(ownerId, parsed.stateKey);
    } catch {
        return { status: 413, payload: { ok: false, error: "owner-devices-file-too-large", backend: parsed.backend, stateKey: parsed.stateKey } };
    }
    const sessions = devices
        .filter((device) => device && typeof device === "object")
        .map((device) => {
            const record = device as Record<string, unknown>;
            return {
                deviceId: record.id,
                status: record.status ?? null,
                appium: record.appium ?? null,
            };
        })
        .filter((session) => typeof session.deviceId === "string");
    return {
        status: 200,
        payload: {
            ok: true,
            result: {
                ownerId,
                backend: parsed.backend,
                stateKey: parsed.stateKey,
                authority: "host-broker",
                sessions,
            },
        },
    };
}

function recordAppiumSession(ownerId: string, params: unknown) {
    const parsed = validateAppiumParams(params, "record");
    if (!parsed.ok) return appiumParamError(parsed);
    const metadata = appiumMetadata(params);
    if (!metadata.ok) return { status: metadata.status, payload: { ok: false, error: metadata.error } };
    let devices: unknown[];
    try {
        devices = readOwnerDevices(ownerId, parsed.stateKey);
    } catch {
        return { status: 413, payload: { ok: false, error: "owner-devices-file-too-large", backend: parsed.backend, stateKey: parsed.stateKey } };
    }
    let updatedDevice: unknown = null;
    const updatedDevices = devices.map((candidate) => {
        if (candidate && typeof candidate === "object" && (candidate as { id?: unknown }).id === parsed.deviceId) {
            const record = candidate as Record<string, unknown>;
            updatedDevice = {
                ...record,
                appium: metadata.appium,
                appiumPort: metadata.appium.port ?? record.appiumPort,
                updatedAt: metadata.appium.updatedAt,
            };
            return updatedDevice;
        }
        return candidate;
    });
    if (!updatedDevice) return ownerDeviceNotFound(ownerId, parsed.backend, parsed.deviceId);
    writeOwnerDevices(ownerId, parsed.stateKey, updatedDevices);
    return {
        status: 200,
        payload: {
            ok: true,
            result: {
                ownerId,
                backend: parsed.backend,
                stateKey: parsed.stateKey,
                deviceId: parsed.deviceId,
                device: updatedDevice,
                appium: metadata.appium,
                authority: "host-broker",
            },
        },
    };
}

function clearAppiumSession(ownerId: string, params: unknown) {
    const parsed = validateAppiumParams(params, "clear");
    if (!parsed.ok) return appiumParamError(parsed);
    let devices: unknown[];
    try {
        devices = readOwnerDevices(ownerId, parsed.stateKey);
    } catch {
        return { status: 413, payload: { ok: false, error: "owner-devices-file-too-large", backend: parsed.backend, stateKey: parsed.stateKey } };
    }
    let updatedDevice: unknown = null;
    const updatedAt = new Date().toISOString();
    const updatedDevices = devices.map((candidate) => {
        if (candidate && typeof candidate === "object" && (candidate as { id?: unknown }).id === parsed.deviceId) {
            updatedDevice = { ...(candidate as Record<string, unknown>), appium: null, updatedAt };
            return updatedDevice;
        }
        return candidate;
    });
    if (!updatedDevice) return ownerDeviceNotFound(ownerId, parsed.backend, parsed.deviceId);
    writeOwnerDevices(ownerId, parsed.stateKey, updatedDevices);
    return {
        status: 200,
        payload: {
            ok: true,
            result: {
                ownerId,
                backend: parsed.backend,
                stateKey: parsed.stateKey,
                deviceId: parsed.deviceId,
                device: updatedDevice,
                cleared: true,
                authority: "host-broker",
            },
        },
    };
}

function startAppiumServer(ownerId: string, params: unknown, normalized: ReturnType<typeof normalizeBrokerOptions>) {
    const parsed = validateAppiumParams(params, "start");
    if (!parsed.ok) return appiumParamError(parsed);
    let devices: unknown[];
    try {
        devices = readOwnerDevices(ownerId, parsed.stateKey);
    } catch {
        return { status: 413, payload: { ok: false, error: "owner-devices-file-too-large", backend: parsed.backend, stateKey: parsed.stateKey } };
    }
    const device = devices.find((candidate) => candidate && typeof candidate === "object" && (candidate as { id?: unknown }).id === parsed.deviceId);
    if (!device) return ownerDeviceNotFound(ownerId, parsed.backend, parsed.deviceId);
    const existingAppium = device && typeof device === "object" ? (device as { appium?: unknown }).appium : null;
    const force = (params as { force?: unknown })?.force === true;
    if (existingAppium && typeof existingAppium === "object" && !force) {
        return {
            status: 200,
            payload: {
                ok: true,
                result: {
                    ownerId,
                    backend: parsed.backend,
                    stateKey: parsed.stateKey,
                    deviceId: parsed.deviceId,
                    device,
                    appium: existingAppium,
                    started: false,
                    reused: true,
                    authority: "host-broker",
                },
            },
        };
    }
    const replaced = force ? terminateBrokerOwnedAppium(existingAppium) : { attempted: false, ok: true };
    const record = device as Record<string, unknown>;
    const port = requestedAppiumPort(params) || (typeof record.appiumPort === "number" ? record.appiumPort : null) || defaultAppiumPort(ownerId, parsed.backend, parsed.deviceId);
    const serverUrl = `http://127.0.0.1:${port}`;
    const appiumArgs = ["server", "--port", String(port), "--base-path", "/"];
    if (parsed.backend.startsWith("android")) appiumArgs.push("--allow-insecure", "adb_shell");
    const command: ProviderCommand = {
        mode: "detached",
        provider: "appium",
        executable: executableFor("appium", normalized),
        args: appiumArgs,
    };
    const execution = normalized.commandRunner(command, {
        timeoutMs: normalized.commandTimeoutMs,
        outputLimit: DEVICE_BROKER_COMMAND_OUTPUT_LIMIT,
    });
    if (!commandSucceeded(execution)) {
        return {
            status: 502,
            payload: {
                ok: false,
                error: "appium-server-start-failed",
                ownerId,
                backend: parsed.backend,
                deviceId: parsed.deviceId,
                execution,
            },
        };
    }
    const appium = {
        authority: "host-broker",
        processOwner: "host-broker",
        startedBy: "broker.appium.start",
        serverUrl,
        serverPid: execution.pid ?? null,
        port,
        automationName: appiumAutomationName(parsed.backend),
        provider: appiumProviderName(parsed.backend),
        physical: parsed.backend.endsWith("-device"),
        updatedAt: new Date().toISOString(),
    };
    const updatedDevices = devices.map((candidate) => {
        if (candidate && typeof candidate === "object" && (candidate as { id?: unknown }).id === parsed.deviceId) {
            return {
                ...(candidate as Record<string, unknown>),
                appium,
                appiumPort: port,
                updatedAt: appium.updatedAt,
            };
        }
        return candidate;
    });
    writeOwnerDevices(ownerId, parsed.stateKey, updatedDevices);
    return {
        status: 200,
        payload: {
            ok: true,
            result: {
                ownerId,
                backend: parsed.backend,
                stateKey: parsed.stateKey,
                deviceId: parsed.deviceId,
                appium,
                started: true,
                reused: false,
                replaced,
                authority: "host-broker",
                execution,
                session: null,
            },
        },
    };
}

function stopAppiumServer(ownerId: string, params: unknown) {
    const parsed = validateAppiumParams(params, "stop");
    if (!parsed.ok) return appiumParamError(parsed);
    let devices: unknown[];
    try {
        devices = readOwnerDevices(ownerId, parsed.stateKey);
    } catch {
        return { status: 413, payload: { ok: false, error: "owner-devices-file-too-large", backend: parsed.backend, stateKey: parsed.stateKey } };
    }
    const device = devices.find((candidate) => candidate && typeof candidate === "object" && (candidate as { id?: unknown }).id === parsed.deviceId);
    if (!device) return ownerDeviceNotFound(ownerId, parsed.backend, parsed.deviceId);
    const appium = device && typeof device === "object" ? (device as { appium?: unknown }).appium : null;
    const signal = terminateBrokerOwnedAppium(appium);
    const updatedAt = new Date().toISOString();
    const updatedDevices = devices.map((candidate) => {
        if (candidate && typeof candidate === "object" && (candidate as { id?: unknown }).id === parsed.deviceId) {
            return { ...(candidate as Record<string, unknown>), appium: null, updatedAt };
        }
        return candidate;
    });
    writeOwnerDevices(ownerId, parsed.stateKey, updatedDevices);
    return {
        status: 200,
        payload: {
            ok: true,
            result: {
                ownerId,
                backend: parsed.backend,
                stateKey: parsed.stateKey,
                deviceId: parsed.deviceId,
                stopped: true,
                stalePid: signal.attempted && !signal.ok,
                signal,
                authority: "host-broker",
            },
        },
    };
}

function findOwnerAppiumDevice(ownerId: string, parsed: AppiumParamSuccess) {
    const devices = readOwnerDevices(ownerId, parsed.stateKey);
    const device = devices.find((candidate) => candidate && typeof candidate === "object" && (candidate as { id?: unknown }).id === parsed.deviceId);
    return { devices, device };
}

function writeUpdatedAppiumDevice(ownerId: string, parsed: AppiumParamSuccess, devices: unknown[], appium: Record<string, unknown> | null) {
    let updatedDevice: unknown = null;
    const updatedAt = new Date().toISOString();
    const updatedDevices = devices.map((candidate) => {
        if (candidate && typeof candidate === "object" && (candidate as { id?: unknown }).id === parsed.deviceId) {
            updatedDevice = { ...(candidate as Record<string, unknown>), appium, updatedAt };
            return updatedDevice;
        }
        return candidate;
    });
    writeOwnerDevices(ownerId, parsed.stateKey, updatedDevices);
    return updatedDevice;
}

async function ensureAppiumWebDriverSession(ownerId: string, params: unknown, normalized: ReturnType<typeof normalizeBrokerOptions>) {
    const parsed = validateAppiumParams(params, "session");
    if (!parsed.ok) return appiumParamError(parsed);
    let devices: unknown[];
    let device: unknown;
    try {
        ({ devices, device } = findOwnerAppiumDevice(ownerId, parsed));
    } catch {
        return { status: 413, payload: { ok: false, error: "owner-devices-file-too-large", backend: parsed.backend, stateKey: parsed.stateKey } };
    }
    if (!device) return ownerDeviceNotFound(ownerId, parsed.backend, parsed.deviceId);

    let appium = device && typeof device === "object" && (device as { appium?: unknown }).appium && typeof (device as { appium?: unknown }).appium === "object"
        ? { ...((device as { appium: Record<string, unknown> }).appium) }
        : {};
    const force = params && typeof params === "object" && !Array.isArray(params) && (params as { force?: unknown }).force === true;
    const existingServerUrl = brokerOwnedAppiumServerUrl(appium);
    if (existingServerUrl && typeof appium.sessionId === "string" && force) {
        const deleteResponse = await fetchAppiumJson(`${existingServerUrl}/session/${encodeURIComponent(appium.sessionId)}`, { method: "DELETE", timeoutMs: normalized.commandTimeoutMs });
        if (!deleteResponse.ok) {
            return {
                status: 502,
                payload: {
                    ok: false,
                    error: "appium-session-delete-failed",
                    result: {
                        ownerId,
                        backend: parsed.backend,
                        stateKey: parsed.stateKey,
                        deviceId: parsed.deviceId,
                        appium,
                        created: false,
                        reused: false,
                        authority: "host-broker",
                        response: deleteResponse,
                    },
                },
            };
        }
        appium = { ...appium, sessionId: null, sessionCapabilities: null, updatedAt: new Date().toISOString() };
        writeUpdatedAppiumDevice(ownerId, parsed, devices, appium);
    }
    if (existingServerUrl && typeof appium.sessionId === "string" && !force) {
        const status = await fetchAppiumJson(`${existingServerUrl}/status`, { method: "GET", timeoutMs: normalized.commandTimeoutMs });
        const session = status.ok ? await fetchAppiumJson(`${existingServerUrl}/session/${encodeURIComponent(appium.sessionId)}`, { method: "GET", timeoutMs: normalized.commandTimeoutMs }) : null;
        if (status.ok && session?.ok) {
            return {
                status: 200,
                payload: {
                    ok: true,
                    result: {
                        ownerId,
                        backend: parsed.backend,
                        stateKey: parsed.stateKey,
                        deviceId: parsed.deviceId,
                        appium,
                        reused: true,
                        created: false,
                        authority: "host-broker",
                    },
                },
            };
        }
        appium = { ...appium, sessionId: null, sessionCapabilities: null, updatedAt: new Date().toISOString() };
        writeUpdatedAppiumDevice(ownerId, parsed, devices, appium);
    }

    if (!brokerOwnedAppiumServerUrl(appium)) {
        const started = startAppiumServer(ownerId, params, normalized);
        if (started.status !== 200) return started;
        try {
            ({ devices, device } = findOwnerAppiumDevice(ownerId, parsed));
        } catch {
            return { status: 413, payload: { ok: false, error: "owner-devices-file-too-large", backend: parsed.backend, stateKey: parsed.stateKey } };
        }
        appium = device && typeof device === "object" && (device as { appium?: unknown }).appium && typeof (device as { appium?: unknown }).appium === "object"
            ? { ...((device as { appium: Record<string, unknown> }).appium) }
            : {};
    }

    const serverUrl = brokerOwnedAppiumServerUrl(appium);
    if (!serverUrl) {
        return { status: 400, payload: { ok: false, error: "missing-appium-server-url", ownerId, backend: parsed.backend, deviceId: parsed.deviceId } };
    }
    const capabilities = appiumCapabilities(parsed.backend, device);
    const response = await fetchAppiumJson(`${serverUrl}/session`, {
        method: "POST",
        body: { capabilities: { alwaysMatch: capabilities } },
        timeoutMs: normalized.commandTimeoutMs,
    });
    if (!response.ok) {
        return {
            status: 502,
            payload: {
                ok: false,
                error: "appium-session-create-failed",
                ownerId,
                backend: parsed.backend,
                deviceId: parsed.deviceId,
                response,
            },
        };
    }
    const responseBody = response.body as { value?: { sessionId?: unknown }; sessionId?: unknown } | null;
    const sessionId = typeof responseBody?.value?.sessionId === "string"
        ? responseBody.value.sessionId
        : typeof responseBody?.sessionId === "string"
            ? responseBody.sessionId
            : null;
    if (!sessionId) {
        return { status: 502, payload: { ok: false, error: "appium-session-id-missing", ownerId, backend: parsed.backend, deviceId: parsed.deviceId, response } };
    }
    const updatedAppium = {
        ...appium,
        authority: "host-broker",
        sessionId,
        sessionCapabilities: capabilities,
        updatedAt: new Date().toISOString(),
    };
    const updatedDevice = writeUpdatedAppiumDevice(ownerId, parsed, devices, updatedAppium);
    return {
        status: 200,
        payload: {
            ok: true,
            result: {
                ownerId,
                backend: parsed.backend,
                stateKey: parsed.stateKey,
                deviceId: parsed.deviceId,
                device: updatedDevice,
                appium: updatedAppium,
                created: true,
                reused: false,
                authority: "host-broker",
                response,
            },
        },
    };
}

async function deleteAppiumWebDriverSession(ownerId: string, params: unknown, normalized: ReturnType<typeof normalizeBrokerOptions>) {
    const parsed = validateAppiumParams(params, "delete-session");
    if (!parsed.ok) return appiumParamError(parsed);
    let devices: unknown[];
    let device: unknown;
    try {
        ({ devices, device } = findOwnerAppiumDevice(ownerId, parsed));
    } catch {
        return { status: 413, payload: { ok: false, error: "owner-devices-file-too-large", backend: parsed.backend, stateKey: parsed.stateKey } };
    }
    if (!device) return ownerDeviceNotFound(ownerId, parsed.backend, parsed.deviceId);
    const appium = device && typeof device === "object" && (device as { appium?: unknown }).appium && typeof (device as { appium?: unknown }).appium === "object"
        ? { ...((device as { appium: Record<string, unknown> }).appium) }
        : null;
    const serverUrl = brokerOwnedAppiumServerUrl(appium);
    if (!appium || !serverUrl || typeof appium.sessionId !== "string") {
        return { status: 200, payload: { ok: true, result: { ownerId, backend: parsed.backend, stateKey: parsed.stateKey, deviceId: parsed.deviceId, deleted: false, authority: "host-broker" } } };
    }
    const response = await fetchAppiumJson(`${serverUrl}/session/${encodeURIComponent(appium.sessionId)}`, { method: "DELETE", timeoutMs: normalized.commandTimeoutMs });
    if (!response.ok) {
        return {
            status: 502,
            payload: {
                ok: false,
                error: "appium-session-delete-failed",
                result: {
                    ownerId,
                    backend: parsed.backend,
                    stateKey: parsed.stateKey,
                    deviceId: parsed.deviceId,
                    appium,
                    deleted: false,
                    authority: "host-broker",
                    response,
                },
            },
        };
    }
    const { sessionId: _sessionId, sessionCapabilities: _sessionCapabilities, ...remainingAppium } = appium;
    const updatedAppium = { ...remainingAppium, updatedAt: new Date().toISOString() };
    const updatedDevice = writeUpdatedAppiumDevice(ownerId, parsed, devices, updatedAppium);
    return {
        status: 200,
        payload: {
            ok: true,
            result: {
                ownerId,
                backend: parsed.backend,
                stateKey: parsed.stateKey,
                deviceId: parsed.deviceId,
                device: updatedDevice,
                appium: updatedAppium,
                deleted: response.ok,
                authority: "host-broker",
                response,
            },
        },
    };
}

async function proxyAppiumWebDriverRequest(ownerId: string, params: unknown, normalized: ReturnType<typeof normalizeBrokerOptions>) {
    const parsed = validateAppiumRequestParams(params);
    if (!parsed.ok) return appiumParamError(parsed);
    let device: unknown;
    try {
        ({ device } = findOwnerAppiumDevice(ownerId, parsed));
    } catch {
        return { status: 413, payload: { ok: false, error: "owner-devices-file-too-large", backend: parsed.backend, stateKey: parsed.stateKey } };
    }
    if (!device) return ownerDeviceNotFound(ownerId, parsed.backend, parsed.deviceId);
    const appium = device && typeof device === "object" && (device as { appium?: unknown }).appium && typeof (device as { appium?: unknown }).appium === "object"
        ? (device as { appium: Record<string, unknown> }).appium
        : null;
    const serverUrl = brokerOwnedAppiumServerUrl(appium);
    if (!appium || !serverUrl || typeof appium.sessionId !== "string") {
        return { status: 400, payload: { ok: false, error: "missing-appium-session", ownerId, backend: parsed.backend, deviceId: parsed.deviceId } };
    }
    const response = await fetchAppiumJson(`${serverUrl}/session/${encodeURIComponent(appium.sessionId)}${parsed.path}`, {
        method: parsed.method,
        body: parsed.method === "GET" ? undefined : parsed.body,
        timeoutMs: normalized.commandTimeoutMs,
    });
    return {
        status: response.ok ? 200 : 502,
        payload: {
            ok: response.ok,
            ...(response.ok ? {} : { error: "appium-request-failed" }),
            result: {
                ownerId,
                backend: parsed.backend,
                stateKey: parsed.stateKey,
                deviceId: parsed.deviceId,
                method: parsed.method,
                path: parsed.path,
                authority: "host-broker",
                response,
            },
        },
    };
}

async function handleBrokerRpc(ownerId: string, body: unknown, normalized: ReturnType<typeof normalizeBrokerOptions>, startedAt: string): Promise<BrokerRpcResult> {
    if (!body || typeof body !== "object" || Array.isArray(body)) {
        return { status: 400, payload: { ok: false, error: "invalid-rpc-body" } };
    }
    const rpc = body as { method?: unknown; params?: unknown; ownerId?: unknown };
    const method = typeof rpc.method === "string" ? rpc.method : "";
    if (rpc.ownerId !== undefined && rpc.ownerId !== ownerId) {
        return { status: 403, payload: { ok: false, error: "owner-mismatch", ownerId } };
    }
    if (!method) return { status: 400, payload: { ok: false, error: "missing-method" } };
    if (LIFECYCLE_METHOD_RE.test(method)) {
        return {
            status: 501,
            payload: {
                ok: false,
                error: "method-not-implemented",
                method,
                deferred: "mutating backend command proxy is intentionally not implemented in this broker transport slice",
            },
        };
    }
    if (method === "broker.status") {
        return { status: 200, payload: { ok: true, result: deviceBrokerStatus({ ...normalized, startedAt, ownerId }) } };
    }
    if (method === "broker.service.manager") {
        const params = rpc.params && typeof rpc.params === "object" && !Array.isArray(rpc.params) ? rpc.params as { action?: unknown; dryRun?: unknown; host?: unknown; port?: unknown } : {};
        const action = typeof params.action === "string" ? params.action : "status";
        const result = deviceBrokerService(action, {
            ...normalized,
            host: typeof params.host === "string" ? params.host : normalized.host,
            port: typeof params.port === "number" ? params.port : normalized.port,
            dryRun: params.dryRun === true,
            ownerId,
        });
        const error = "error" in result ? result.error : "";
        const status = result.ok
            ? 200
            : error === "service-manager-unsupported"
                ? 501
                : error === "service-manager-owned-by-another-owner"
                    ? 403
                    : 400;
        return { status, payload: { ok: result.ok, ...(result.ok ? {} : { error: "service-manager-failed" }), result } };
    }
    if (method === "broker.inventory") {
        return { status: 200, payload: { ok: true, result: ownerInventory(ownerId) } };
    }
    if (method === "broker.echo") {
        return { status: 200, payload: { ok: true, result: { ownerId, params: rpc.params ?? null } } };
    }
    if (method === "broker.cleanup.owner") return cleanupOwnerRuntime(ownerId, rpc.params, normalized);
    if (method === "broker.lease.claim") return claimPhysicalLease(ownerId, rpc.params);
    if (method === "broker.lease.list") return listPhysicalBrokerLeases(ownerId, rpc.params);
    if (method === "broker.lease.heartbeat") return heartbeatPhysicalBrokerLease(ownerId, rpc.params);
    if (method === "broker.lease.prune") return prunePhysicalBrokerLeases(ownerId, rpc.params);
    if (method === "broker.lease.release") return releasePhysicalBrokerLease(ownerId, rpc.params);
    if (method === "broker.physical.attach") return attachPhysicalDevice(ownerId, rpc.params, normalized);
    if (method === "broker.physical.detach") return detachPhysicalDevice(ownerId, rpc.params);
    if (method === "broker.physical.list") return listAttachedPhysicalDevices(ownerId, rpc.params);
    if (method === "broker.apple.trust") return appleTrustStatus(ownerId, rpc.params, normalized);
    if (method === "broker.command.plan") return lifecycleCommandPlan(ownerId, rpc.params, normalized);
    if (method === "broker.command.invoke") return lifecycleCommandInvoke(ownerId, rpc.params, normalized);
    if (method === "broker.device.tool.invoke") return invokeDeviceTool(ownerId, rpc.params, normalized);
    if (method === "broker.appium.status") return appiumSessionStatus(ownerId, rpc.params);
    if (method === "broker.appium.list") return appiumSessionList(ownerId, rpc.params);
    if (method === "broker.appium.record") return recordAppiumSession(ownerId, rpc.params);
    if (method === "broker.appium.clear") return clearAppiumSession(ownerId, rpc.params);
    if (method === "broker.appium.start") return startAppiumServer(ownerId, rpc.params, normalized);
    if (method === "broker.appium.stop") return stopAppiumServer(ownerId, rpc.params);
    if (method === "broker.appium.session.ensure") return ensureAppiumWebDriverSession(ownerId, rpc.params, normalized);
    if (method === "broker.appium.session.delete") return deleteAppiumWebDriverSession(ownerId, rpc.params, normalized);
    if (method === "broker.appium.request") return proxyAppiumWebDriverRequest(ownerId, rpc.params, normalized);
    return { status: 404, payload: { ok: false, error: "unknown-method", method } };
}

function authorizeBrokerRpc(req: IncomingMessage, ownerId: string): { ok: true } | { ok: false; status: number; error: string } {
    const token = req.headers["x-ccc-device-token"];
    if (token !== deviceBrokerOwnerToken(ownerId)) {
        return { ok: false, status: 401, error: "invalid-owner-token" };
    }
    return { ok: true };
}

export function createDeviceBrokerServer(options: DeviceBrokerOptions = {}): Server {
    const normalized = normalizeBrokerOptions(options);
    const startedAt = normalized.startedAt;
    const server = createServer(async (req: IncomingMessage, res: ServerResponse) => {
        const url = new URL(req.url || "/", `http://${req.headers.host || `${normalized.host}:${normalized.port}`}`);
        if (url.pathname === "/health") {
            if (req.method !== "GET") {
                writeJson(res, 405, { ok: false, error: "method-not-allowed" }, { allow: "GET" });
                return;
            }
            writeJson(res, 200, {
                ok: true,
                name: DEVICE_BROKER_NAME,
                mode: "host-broker-daemon",
                uptimeMs: Date.now() - Date.parse(startedAt),
            });
            return;
        }
        if (url.pathname === "/status") {
            if (req.method !== "GET") {
                writeJson(res, 405, { ok: false, error: "method-not-allowed" }, { allow: "GET" });
                return;
            }
            writeJson(res, 200, {
                ok: true,
                broker: deviceBrokerStatus({ ...normalized, startedAt }),
            });
            return;
        }
        const ownerRpcMatch = /^\/v1\/owners\/([^/]+)\/rpc$/.exec(url.pathname);
        if (ownerRpcMatch) {
            if (req.method !== "POST") {
                writeJson(res, 405, { ok: false, error: "method-not-allowed" }, { allow: "POST" });
                return;
            }
            const ownerId = decodeURIComponent(ownerRpcMatch[1]);
            if (!/^[a-f0-9]{16}$/.test(ownerId)) {
                writeJson(res, 400, { ok: false, error: "invalid-owner-id" });
                return;
            }
            const auth = authorizeBrokerRpc(req, ownerId);
            if (!auth.ok) {
                writeJson(res, auth.status, { ok: false, error: auth.error });
                return;
            }
            const body = await readRequestJson(req);
            if (!body.ok) {
                writeJson(res, body.status, { ok: false, error: body.error });
                return;
            }
            const result = await handleBrokerRpc(ownerId, body.body, normalized, startedAt);
            writeJson(res, result.status, result.payload);
            return;
        }
        if (req.method !== "GET") {
            writeJson(res, 405, { ok: false, error: "method-not-allowed" }, { allow: "GET" });
            return;
        }
        writeJson(res, 404, { ok: false, error: "not-found", path: url.pathname });
    });
    server.once("close", stopAllBrokerPhysicalLeaseHeartbeats);
    return server;
}

export function formatDeviceBrokerStatus(options: DeviceBrokerOptions = {}): string {
    const status = deviceBrokerStatus(options);
    const lines = [
        "=== CCC Device Broker ===",
        "",
        `name: ${status.name}`,
        `mode: ${status.mode}`,
        `host: ${status.host}`,
        `port: ${status.port}`,
        `url: ${status.url}`,
        `owner: ${status.ownerId}`,
        `state: ${status.state.root}`,
        `startup: ${status.startupPolicy}`,
        `service: ${status.serviceManager.manager} (${status.serviceManager.supported ? "available" : "unavailable"})`,
        `implemented: ${status.implemented.join(", ")}`,
        `deferred: ${status.deferred.join(", ")}`,
    ];
    return `${lines.join("\n")}\n`;
}

export function parseBrokerServeArgs(args: string[]): { host: string; port: number } {
    let host = DEVICE_BROKER_DEFAULT_HOST;
    let port = DEVICE_BROKER_DEFAULT_PORT;
    for (let i = 0; i < args.length; i += 1) {
        if (args[i] === "--host" && args[i + 1]) {
            host = args[i + 1];
            i += 1;
        } else if (args[i] === "--port" && args[i + 1]) {
            port = Number(args[i + 1]);
            i += 1;
        }
    }
    return { host, port: Number.isInteger(port) ? port : DEVICE_BROKER_DEFAULT_PORT };
}

export function parseBrokerServiceArgs(args: string[]): { action: string; host: string; port: number; dryRun: boolean } {
    let action = "status";
    let host = DEVICE_BROKER_DEFAULT_HOST;
    let port = DEVICE_BROKER_DEFAULT_PORT;
    let dryRun = false;
    let actionSeen = false;
    for (let i = 0; i < args.length; i += 1) {
        if (args[i] === "--dry-run" || args[i] === "--plan") {
            dryRun = true;
        } else if (args[i] === "--host" && args[i + 1]) {
            host = args[i + 1];
            i += 1;
        } else if (args[i] === "--port" && args[i + 1]) {
            port = Number(args[i + 1]);
            i += 1;
        } else if (!args[i].startsWith("--") && !actionSeen) {
            action = args[i];
            actionSeen = true;
        }
    }
    return { action, host, port: Number.isInteger(port) ? port : DEVICE_BROKER_DEFAULT_PORT, dryRun };
}

export function formatDeviceBrokerService(result: ReturnType<typeof deviceBrokerService>): string {
    const service = "service" in result ? result.service : null;
    const lines = [
        "=== CCC Device Broker Service ===",
        "",
        `action: ${"action" in result ? result.action : "unknown"}`,
        `ok: ${result.ok}`,
    ];
    if ("error" in result && result.error) lines.push(`error: ${result.error}`);
    if (service) {
        lines.push(`platform: ${service.platform}`);
        lines.push(`manager: ${service.manager}`);
        lines.push(`supported: ${service.supported}`);
        lines.push(`service: ${service.serviceName}`);
        lines.push(`definition: ${service.definitionPath || "(manager-owned)"}`);
        lines.push(`command: ${service.command.join(" ")}`);
    }
    if ("serviceOwner" in result) lines.push(`owner: ${result.serviceOwner?.ownerId || "(none)"}`);
    if ("ownedByCurrentOwner" in result) lines.push(`ownedByCurrentOwner: ${result.ownedByCurrentOwner}`);
    if ("dryRun" in result) lines.push(`dryRun: ${result.dryRun}`);
    if ("installed" in result) lines.push(`installed: ${result.installed ?? "unknown"}`);
    if ("running" in result) lines.push(`running: ${result.running ?? "unknown"}`);
    const diagnostics = "diagnostics" in result && Array.isArray(result.diagnostics) ? result.diagnostics : [];
    for (const diagnostic of diagnostics) lines.push(`diagnostic: ${diagnostic}`);
    const commands = service?.commands || [];
    if (commands.length > 0) {
        lines.push("commands:");
        for (const command of commands) lines.push(`  ${command.provider}: ${command.executable || "(missing)"} ${(command.args || []).join(" ")}`.trimEnd());
    }
    const results = "results" in result && Array.isArray(result.results) ? result.results : [];
    if (results.length > 0) {
        lines.push("results:");
        for (const command of results) lines.push(`  ${command.provider}: status=${command.status ?? "null"}${command.error ? ` error=${command.error}` : ""}`);
    }
    return `${lines.join("\n")}\n`;
}

export function startDeviceBrokerServe(
    args: string[],
    cwd = process.cwd(),
    profileOrFactory: string | typeof createDeviceBrokerServer | undefined = undefined,
    serverFactory: typeof createDeviceBrokerServer = createDeviceBrokerServer,
): number {
    const profile = typeof profileOrFactory === "string" ? profileOrFactory : undefined;
    const factory = typeof profileOrFactory === "function" ? profileOrFactory : serverFactory;
    const { host, port } = parseBrokerServeArgs(args);
    const startedAt = new Date().toISOString();
    const server = factory({ cwd, profile, host, port, startedAt });
    server.listen(port, host, () => {
        console.log(`ccc-device-broker listening on http://${host}:${port}`);
    });
    return 0;
}

export function deviceBrokerCli(args: string[], cwd = process.cwd(), profile?: string): number {
    const command = args[0] || "status";
    if (command === "status") {
        console.log(formatDeviceBrokerStatus({ cwd, profile }));
        return 0;
    }
    if (command === "serve") {
        return startDeviceBrokerServe(args.slice(1), cwd, profile);
    }
    if (command === "service") {
        const parsed = parseBrokerServiceArgs(args.slice(1));
        const result = deviceBrokerService(parsed.action, { cwd, profile, host: parsed.host, port: parsed.port, dryRun: parsed.dryRun });
        (result.ok ? console.log : console.error)(formatDeviceBrokerService(result));
        return result.ok ? 0 : 1;
    }
    console.error("Usage: ccc devices broker <status|serve|service> [--host HOST] [--port PORT]");
    return 1;
}
