import { createHash } from "crypto";
import { spawn, spawnSync } from "child_process";
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "fs";
import { hostname } from "os";
import { basename, isAbsolute, join, relative, resolve } from "path";

export const DEFAULT_LAB_STATE_DIR = "/home/ccc/.ccc/labs";
export const PROVIDER_NAME = "container-qemu";

function nowIso(options = {}) {
    return options.now || new Date().toISOString();
}

export function ownerId(env = process.env) {
    const basis = env.CCC_DEVICE_LAB_OWNER_BASIS || [hostname(), process.cwd() || "/project"].join(":");
    return createHash("sha256").update(String(basis)).digest("hex").slice(0, 16);
}

export function slug(value) {
    return String(value || "")
        .toLowerCase()
        .replace(/[^a-z0-9._-]+/g, "-")
        .replace(/^-+|-+$/g, "")
        .slice(0, 64) || "";
}

function validId(value) {
    return typeof value === "string" && value.length > 0 && value.length <= 128 && /^[a-zA-Z0-9._-]+$/.test(value);
}

function commandPath(command, env = process.env) {
    const result = spawnSync("/bin/sh", ["-c", `command -v ${command}`], { encoding: "utf8", env });
    return result.status === 0 ? result.stdout.trim().split("\n")[0] : null;
}

function context(options = {}) {
    const env = options.env || process.env;
    const stateRoot = resolve(options.stateRoot || env.CCC_LAB_STATE_DIR || DEFAULT_LAB_STATE_DIR);
    const owner = options.ownerId || ownerId(env);
    const ownerRoot = join(stateRoot, "owners", owner);
    return { env, stateRoot, owner, ownerRoot };
}

function inside(root, candidate) {
    const rel = relative(resolve(root), resolve(candidate));
    return rel === "" || (!rel.startsWith("..") && !isAbsolute(rel));
}

function ownerLabDir(ctx, labId) {
    return join(ctx.ownerRoot, "labs", labId);
}

function metadataPath(ctx, labId) {
    return join(ownerLabDir(ctx, labId), "lab.json");
}

function readJson(file) {
    return JSON.parse(readFileSync(file, "utf8"));
}

function writeLab(ctx, lab) {
    mkdirSync(ownerLabDir(ctx, lab.id), { recursive: true });
    writeFileSync(metadataPath(ctx, lab.id), `${JSON.stringify(lab, null, 2)}\n`, { mode: 0o600 });
}

function readLab(ctx, labId) {
    if (!validId(labId)) return { ok: false, error: "invalid-lab-id" };
    const file = metadataPath(ctx, labId);
    if (!existsSync(file)) return { ok: false, error: "lab-not-found", labId };
    return { ok: true, lab: readJson(file) };
}

function boundedPath(ctx, value, label) {
    if (value === undefined || value === null || value === "") return { ok: true, path: null };
    if (typeof value !== "string" || /[\u0000-\u001f]/.test(value) || value.includes("..")) {
        return { ok: false, error: `invalid-${label}` };
    }
    const candidate = resolve(isAbsolute(value) ? value : join(ctx.stateRoot, value));
    if (!inside(ctx.stateRoot, candidate)) return { ok: false, error: `${label}-outside-lab-state-root` };
    return { ok: true, path: candidate };
}

export function labProviderStatus(options = {}) {
    const ctx = context(options);
    const qemu = options.qemuPath ?? commandPath("qemu-system-x86_64", ctx.env);
    const qemuImg = options.qemuImgPath ?? commandPath("qemu-img", ctx.env);
    const kvmPath = options.kvmPath || "/dev/kvm";
    const kvmAvailable = options.kvmAvailable ?? existsSync(kvmPath);
    let status = "unsupported";
    let reason = "";
    if (ctx.env.CCC_LAB_RUNNER !== "1") reason = "CCC_LAB_RUNNER is not enabled for this container";
    else if (ctx.env.CCC_LAB_RUNNER_STATUS !== "ready") reason = ctx.env.CCC_LAB_RUNNER_UNSUPPORTED_REASON || `lab-runner status is ${ctx.env.CCC_LAB_RUNNER_STATUS || "unset"}`;
    else if (!kvmAvailable) reason = `${kvmPath} is not available`;
    else if (!qemu) reason = "qemu-system-x86_64 is not available";
    else status = "ready";
    return {
        ok: true,
        provider: PROVIDER_NAME,
        available: status === "ready",
        status,
        unsupportedReason: reason || null,
        ownerId: ctx.owner,
        stateRoot: ctx.stateRoot,
        qemu,
        qemuImg,
        kvmPath,
    };
}

export function listLabs(options = {}) {
    const ctx = context(options);
    const labsRoot = join(ctx.ownerRoot, "labs");
    if (!existsSync(labsRoot)) return { ok: true, ownerId: ctx.owner, labs: [] };
    const labs = readdirSync(labsRoot, { withFileTypes: true })
        .filter((entry) => entry.isDirectory())
        .map((entry) => {
            try {
                return readJson(join(labsRoot, entry.name, "lab.json"));
            } catch {
                return null;
            }
        })
        .filter(Boolean);
    return { ok: true, ownerId: ctx.owner, labs };
}

export function createLab(args = {}, options = {}) {
    const ctx = context(options);
    const name = String(args.name || "").trim();
    const labId = args.labId ? String(args.labId) : slug(name);
    if (!name) return { ok: false, error: "missing-lab-name" };
    if (!validId(labId)) return { ok: false, error: "invalid-lab-id" };
    const labDir = ownerLabDir(ctx, labId);
    if (existsSync(metadataPath(ctx, labId)) && args.force !== true) return { ok: false, error: "lab-already-exists", labId };
    const source = boundedPath(ctx, args.sourceImage, "source-image");
    if (!source.ok) return source;
    mkdirSync(join(labDir, "disks"), { recursive: true });
    mkdirSync(join(labDir, "snapshots"), { recursive: true });
    mkdirSync(join(labDir, "artifacts"), { recursive: true });
    const timestamp = nowIso(options);
    const lab = {
        id: labId,
        name,
        ownerId: ctx.owner,
        provider: PROVIDER_NAME,
        runtimeState: "stopped",
        createdAt: timestamp,
        updatedAt: timestamp,
        resources: {
            memoryMb: Number.isInteger(args.memoryMb) ? args.memoryMb : 2048,
            cpus: Number.isInteger(args.cpus) ? args.cpus : 2,
        },
        image: {
            sourceImage: source.path,
            diskImage: join(labDir, "disks", "root.qcow2"),
        },
        paths: {
            labDir,
            snapshotsDir: join(labDir, "snapshots"),
            artifactsDir: join(labDir, "artifacts"),
        },
        runtime: null,
        snapshots: [],
    };
    writeLab(ctx, lab);
    return { ok: true, ownerId: ctx.owner, lab };
}

export function buildQemuArgs(lab) {
    const args = [
        "-machine", "q35,accel=kvm:tcg",
        "-m", String(lab.resources.memoryMb),
        "-smp", String(lab.resources.cpus),
        "-name", `ccc-${lab.ownerId}-${lab.id}`,
        "-display", "none",
        "-monitor", `unix:${join(lab.paths.labDir, "qemu-monitor.sock")},server,nowait`,
        "-pidfile", join(lab.paths.labDir, "qemu.pid"),
    ];
    const disk = existsSync(lab.image.diskImage) ? lab.image.diskImage : lab.image.sourceImage;
    if (disk) args.push("-drive", `file=${disk},if=virtio,format=qcow2`);
    return args;
}

function defaultCommandRunner(command, args, runOptions) {
    const child = spawn(command, args, { cwd: runOptions.cwd, env: runOptions.env, detached: true, stdio: "ignore" });
    child.unref();
    return { ok: true, pid: child.pid, command, args };
}

export function startLab(args = {}, options = {}) {
    const ctx = context(options);
    const loaded = readLab(ctx, String(args.labId || ""));
    if (!loaded.ok) return loaded;
    const status = labProviderStatus(options);
    const qemuArgs = buildQemuArgs(loaded.lab);
    if (args.dryRun === true) return { ok: true, ownerId: ctx.owner, dryRun: true, lab: loaded.lab, command: status.qemu || "qemu-system-x86_64", args: qemuArgs, providerStatus: status };
    if (!status.available) return { ok: false, error: "lab-provider-unsupported", providerStatus: status };
    if (loaded.lab.runtimeState === "running") return { ok: true, ownerId: ctx.owner, lab: loaded.lab, reused: true };
    const runner = options.commandRunner || defaultCommandRunner;
    const started = runner(status.qemu, qemuArgs, { cwd: loaded.lab.paths.labDir, env: ctx.env });
    if (!started?.ok) return { ok: false, error: "lab-start-failed", result: started };
    const timestamp = nowIso(options);
    const lab = {
        ...loaded.lab,
        runtimeState: "running",
        updatedAt: timestamp,
        runtime: { pid: started.pid || null, command: status.qemu, args: qemuArgs, startedAt: timestamp },
    };
    writeLab(ctx, lab);
    return { ok: true, ownerId: ctx.owner, lab, started };
}

export function stopLab(args = {}, options = {}) {
    const ctx = context(options);
    const loaded = readLab(ctx, String(args.labId || ""));
    if (!loaded.ok) return loaded;
    const pid = loaded.lab.runtime?.pid;
    if (loaded.lab.runtimeState !== "running" || !pid) {
        return { ok: true, ownerId: ctx.owner, lab: loaded.lab, stopped: false };
    }
    const kill = options.killProcess || ((targetPid) => process.kill(targetPid, args.force ? "SIGKILL" : "SIGTERM"));
    try {
        kill(pid);
    } catch (error) {
        if (error?.code !== "ESRCH") return { ok: false, error: "lab-stop-failed", message: error.message };
    }
    const lab = { ...loaded.lab, runtimeState: "stopped", updatedAt: nowIso(options), runtime: null };
    writeLab(ctx, lab);
    return { ok: true, ownerId: ctx.owner, lab, stopped: true };
}

export function deleteLab(args = {}, options = {}) {
    const ctx = context(options);
    const loaded = readLab(ctx, String(args.labId || ""));
    if (!loaded.ok) return loaded;
    if (loaded.lab.runtimeState === "running" && args.force !== true) return { ok: false, error: "lab-running", labId: loaded.lab.id };
    rmSync(ownerLabDir(ctx, loaded.lab.id), { recursive: true, force: true });
    return { ok: true, ownerId: ctx.owner, labId: loaded.lab.id, deleted: true };
}

function qemuImgSnapshot(action, lab, snapshotName, options) {
    if (!existsSync(lab.image.diskImage)) return { ok: true, diskSnapshot: false, reason: "disk-image-not-found" };
    const status = labProviderStatus(options);
    if (!status.qemuImg) return { ok: true, diskSnapshot: false, reason: "qemu-img-unavailable" };
    const runner = options.commandRunner || ((command, args, runOptions) => {
        const result = spawnSync(command, args, { cwd: runOptions.cwd, env: runOptions.env, encoding: "utf8" });
        return { ok: result.status === 0, status: result.status, stdout: result.stdout, stderr: result.stderr, command, args };
    });
    const flag = action === "create" ? "-c" : action === "restore" ? "-a" : "-d";
    return runner(status.qemuImg, ["snapshot", flag, snapshotName, lab.image.diskImage], { cwd: lab.paths.labDir, env: options.env || process.env });
}

export function snapshotLab(action, args = {}, options = {}) {
    const ctx = context(options);
    const loaded = readLab(ctx, String(args.labId || ""));
    if (!loaded.ok) return loaded;
    if (loaded.lab.runtimeState === "running") return { ok: false, error: "lab-running", labId: loaded.lab.id };
    const snapshotName = slug(args.snapshotName);
    if (!validId(snapshotName)) return { ok: false, error: "invalid-snapshot-name" };
    const snapshots = Array.isArray(loaded.lab.snapshots) ? loaded.lab.snapshots : [];
    const existingIndex = snapshots.findIndex((snapshot) => snapshot.name === snapshotName);
    if (action === "create" && existingIndex >= 0) return { ok: false, error: "snapshot-already-exists", snapshotName };
    if (action !== "create" && existingIndex < 0) return { ok: false, error: "snapshot-not-found", snapshotName };
    const disk = qemuImgSnapshot(action, loaded.lab, snapshotName, options);
    if (disk && disk.ok === false) return { ok: false, error: "qemu-img-snapshot-failed", result: disk };
    const timestamp = nowIso(options);
    const nextSnapshots = action === "create"
        ? [...snapshots, { id: snapshotName, name: snapshotName, createdAt: timestamp, diskSnapshot: disk.diskSnapshot !== false }]
        : snapshots.filter((snapshot) => snapshot.name !== snapshotName || action === "restore");
    const lab = {
        ...loaded.lab,
        updatedAt: timestamp,
        activeSnapshot: action === "restore" ? snapshotName : loaded.lab.activeSnapshot,
        snapshots: nextSnapshots,
    };
    writeLab(ctx, lab);
    return { ok: true, ownerId: ctx.owner, lab, snapshotName, action, disk };
}

export function handleLabTool(name, args = {}, options = {}) {
    if (name === "lab_status") return { ...labProviderStatus(options), labs: listLabs(options).labs };
    if (name === "lab_list") return listLabs(options);
    if (name === "lab_create") return createLab(args, options);
    if (name === "lab_start") return startLab(args, options);
    if (name === "lab_stop") return stopLab(args, options);
    if (name === "lab_delete") return deleteLab(args, options);
    if (name === "lab_snapshot_create") return snapshotLab("create", args, options);
    if (name === "lab_snapshot_restore") return snapshotLab("restore", args, options);
    if (name === "lab_snapshot_delete") return snapshotLab("delete", args, options);
    return { ok: false, error: "unknown-lab-tool", tool: name };
}
