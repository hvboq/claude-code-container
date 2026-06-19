import { spawnSync } from "child_process";
import { existsSync } from "fs";
import { join, relative, resolve, sep } from "path";

export const repoRoot = resolve(new URL("../..", import.meta.url).pathname);
export const stateRoot = resolve(process.env.CCC_LAB_STATE_DIR || "/home/ccc/.ccc/labs");
export const providerEnv = {
    ...process.env,
    CCC_LAB_RUNNER: "1",
    CCC_LAB_RUNNER_STATUS: "ready",
    CCC_LAB_STATE_DIR: stateRoot,
    CCC_DEVICE_LAB_OWNER_BASIS: `ccc-real-linux-vm-test:${process.cwd()}`,
};

export function commandPath(command) {
    const result = spawnSync("/bin/sh", ["-c", `command -v ${command}`], {
        encoding: "utf-8",
        env: process.env,
    });
    return result.status === 0 ? result.stdout.trim().split("\n")[0] : null;
}

export function stateRelative(path) {
    const rel = relative(stateRoot, resolve(path));
    if (rel === "" || rel.startsWith("..") || resolve(rel) === rel) return null;
    return rel.split(sep).join("/");
}

export function imageCandidates() {
    return [
        process.env.CCC_REAL_LINUX_VM_IMAGE,
        join(stateRoot, "images", "base.qcow2"),
        join(stateRoot, "images", "linux.qcow2"),
        join(stateRoot, "images", "base.raw"),
        join(stateRoot, "images", "linux.raw"),
    ].filter(Boolean);
}

export function findBaseImage() {
    return imageCandidates().find((candidate) => existsSync(candidate)) || null;
}
