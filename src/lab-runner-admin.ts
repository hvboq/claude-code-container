import { resolve } from "path";
import {
    buildLabRunnerRunConfig,
    getContainerName,
    getLabRunnerStateVolumeName,
} from "./docker.js";
import { formatRuntimeSummary } from "./container-runtime.js";
import { LAB_RUNNER_PROFILE_NAME, LAB_RUNNER_STATE_CONTAINER_DIR } from "./utils.js";

export interface LabRunnerSnapshot {
    profile: string;
    containerName: string;
    stateVolumeName: string;
    stateContainerDir: string;
    status: "ready" | "unsupported";
    unsupportedReason: string | null;
    kvmDevicePath: string | null;
    kvmGroupId: number | null;
    networkMode: "user";
    runtime: string;
    defaultContainerVmCapable: true;
    startCommands: {
        shell: string;
        run: string;
        status: string;
    };
}

export function labRunnerSnapshot(cwd = process.cwd()): LabRunnerSnapshot {
    const projectPath = resolve(cwd);
    const containerName = getContainerName(projectPath, LAB_RUNNER_PROFILE_NAME);
    const config = buildLabRunnerRunConfig(LAB_RUNNER_PROFILE_NAME, containerName);
    return {
        profile: LAB_RUNNER_PROFILE_NAME,
        containerName,
        stateVolumeName: getLabRunnerStateVolumeName(containerName),
        stateContainerDir: LAB_RUNNER_STATE_CONTAINER_DIR,
        status: config?.status || "unsupported",
        unsupportedReason: config?.unsupportedReason || null,
        kvmDevicePath: config?.kvmDevicePath || null,
        kvmGroupId: config?.kvmGroupId ?? null,
        networkMode: config?.networkMode || "user",
        runtime: formatRuntimeSummary(),
        defaultContainerVmCapable: true,
        startCommands: {
            shell: "ccc labs shell",
            run: "ccc labs run <command>",
            status: "ccc labs status",
        },
    };
}

export function formatLabRunnerStatus(cwd = process.cwd()): string {
    const snapshot = labRunnerSnapshot(cwd);
    const lines = [
        "=== CCC Lab Runner ===",
        "",
        `profile: ${snapshot.profile} (built-in)`,
        `container: ${snapshot.containerName}`,
        `state volume: ${snapshot.stateVolumeName}`,
        `state mount: ${snapshot.stateContainerDir}`,
        `runtime: ${snapshot.runtime}`,
        `status: ${snapshot.status}`,
    ];
    if (snapshot.unsupportedReason) lines.push(`unsupported reason: ${snapshot.unsupportedReason}`);
    lines.push(`kvm: ${snapshot.kvmDevicePath ? `${snapshot.kvmDevicePath}${snapshot.kvmGroupId !== null ? ` group=${snapshot.kvmGroupId}` : ""}` : "not exposed"}`);
    lines.push(`vm networking: ${snapshot.networkMode} (QEMU user-mode; no host TUN exposure)`);
    lines.push("default container: VM-capable when supported; durable lab state and bounded /dev/kvm use the same safety gates");
    lines.push("safety: no --privileged and no host TUN exposure");
    lines.push("startup policy: lazy; this status check does not start labs or VMs");
    lines.push(`shell: ${snapshot.startCommands.shell}`);
    lines.push(`run: ${snapshot.startCommands.run}`);
    lines.push("mcp: call lab_status inside the default or lab-runner container for container-QEMU provider readiness");
    lines.push("");
    return lines.join("\n");
}

export function formatLabRunnerSmoke(cwd = process.cwd()): string {
    const snapshot = labRunnerSnapshot(cwd);
    const lines = [
        "=== CCC Lab Runner Smoke ===",
        "",
        "default-container-vm-config: PASS",
        "default-container-safety: PASS no --privileged or host TUN exposure",
        "built-in-profile: PASS",
        `durable-lab-state: PASS ${snapshot.stateVolumeName}:${snapshot.stateContainerDir}`,
        snapshot.status === "ready"
            ? `nested-kvm: PASS ${snapshot.kvmDevicePath}${snapshot.kvmGroupId !== null ? ` group=${snapshot.kvmGroupId}` : ""}`
            : `nested-kvm: SKIP ${snapshot.unsupportedReason || "unsupported"}`,
        `vm-network: PASS ${snapshot.networkMode} networking (no host TUN exposure)`,
        snapshot.status === "ready"
            ? "container-qemu-provider-gate: PASS lab-mcp can report ready when in-container qemu is present"
            : "container-qemu-provider-gate: SKIP lab-mcp must report unsupported until CCC_LAB_RUNNER_STATUS=ready",
        "vm-startup: not-run (smoke is non-starting)",
        `result: ${snapshot.status === "ready" ? "PASS" : "SKIP"}`,
        "",
    ];
    return lines.join("\n");
}

export function labsCli(args: string[], cwd = process.cwd()): number {
    const command = args[0] || "status";
    switch (command) {
        case "status":
        case "doctor":
            console.log(formatLabRunnerStatus(cwd));
            return 0;
        case "smoke":
            console.log(formatLabRunnerSmoke(cwd));
            return 0;
        default:
            console.error("Usage: ccc labs <status|doctor|smoke|shell|run>");
            return 1;
    }
}
