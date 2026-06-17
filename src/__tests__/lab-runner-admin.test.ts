import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mockExistsSync = vi.fn();
const mockStatSync = vi.fn();

vi.mock("fs", async (importOriginal) => {
    const actual = await importOriginal<typeof import("fs")>();
    return {
        ...actual,
        existsSync: (...args: unknown[]) => mockExistsSync(...args),
        statSync: (...args: unknown[]) => mockStatSync(...args),
    };
});

const { _setRuntimeInfoForTest } = await import("../container-runtime.js");
const {
    formatLabRunnerSmoke,
    formatLabRunnerStatus,
    labRunnerSnapshot,
    labsCli,
} = await import("../lab-runner-admin.js");

describe("lab-runner admin CLI helpers", () => {
    beforeEach(() => {
        vi.spyOn(process, "platform", "get").mockReturnValue("linux");
        _setRuntimeInfoForTest({
            runtime: "docker",
            flavor: "docker-native",
            remote: false,
            rootless: false,
        });
        mockExistsSync.mockImplementation((path: string) => path === "/dev/kvm");
        mockStatSync.mockReturnValue({ gid: 108 });
    });

    afterEach(() => {
        vi.restoreAllMocks();
        mockExistsSync.mockReset();
        mockStatSync.mockReset();
    });

    it("reports ready lab-runner KVM wiring without requiring user configuration", () => {
        const snapshot = labRunnerSnapshot("/project/example");

        expect(snapshot).toEqual(expect.objectContaining({
            profile: "lab-runner",
            status: "ready",
            stateContainerDir: "/home/ccc/.ccc/labs",
            kvmDevicePath: "/dev/kvm",
            kvmGroupId: 108,
            networkMode: "user",
            defaultContainerVmCapable: true,
            startCommands: {
                shell: "ccc labs shell",
                run: "ccc labs run <command>",
                status: "ccc labs status",
            },
        }));
        expect(snapshot.containerName).toMatch(/--p--lab-runner$/);
        expect(snapshot.stateVolumeName).toBe(`${snapshot.containerName}-lab-state`);
    });

    it("reports unsupported lab-runner diagnostics clearly when KVM is unavailable", () => {
        mockExistsSync.mockReturnValue(false);
        const snapshot = labRunnerSnapshot("/project/example");

        expect(snapshot.status).toBe("unsupported");
        expect(snapshot.unsupportedReason).toMatch(/\/dev\/kvm/);
        expect(snapshot.kvmDevicePath).toBeNull();
        expect(snapshot.networkMode).toBe("user");
    });

    it("formats non-starting status and smoke output for users and agents", () => {
        const status = formatLabRunnerStatus("/project/example");
        expect(status).toContain("default container: VM-capable when supported");
        expect(status).toContain("safety: no --privileged and no host TUN exposure");
        expect(status).toContain("vm networking: user (QEMU user-mode; no host TUN exposure)");
        expect(status).toContain("startup policy: lazy; this status check does not start labs or VMs");
        expect(status).toContain("shell: ccc labs shell");
        expect(status).toContain("mcp: call lab_status");

        const smoke = formatLabRunnerSmoke("/project/example");
        expect(smoke).toContain("default-container-vm-config: PASS");
        expect(smoke).toContain("default-container-safety: PASS no --privileged or host TUN exposure");
        expect(smoke).toContain("durable-lab-state: PASS");
        expect(smoke).toContain("nested-kvm: PASS /dev/kvm group=108");
        expect(smoke).toContain("vm-network: PASS user networking (no host TUN exposure)");
        expect(smoke).toContain("vm-startup: not-run");
        expect(smoke).toContain("result: PASS");
    });

    it("marks smoke as SKIP on unsupported hosts without failing the command", () => {
        mockExistsSync.mockReturnValue(false);
        const smoke = formatLabRunnerSmoke("/project/example");

        expect(smoke).toContain("nested-kvm: SKIP /dev/kvm is not available on the container host");
        expect(smoke).toContain("container-qemu-provider-gate: SKIP");
        expect(smoke).toContain("result: SKIP");
    });

    it("exposes status, smoke, and usage through labsCli", () => {
        const logSpy = vi.spyOn(console, "log").mockImplementation(() => {});
        const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});

        expect(labsCli([], "/project/example")).toBe(0);
        expect(logSpy).toHaveBeenLastCalledWith(expect.stringContaining("=== CCC Lab Runner ==="));
        expect(labsCli(["smoke"], "/project/example")).toBe(0);
        expect(logSpy).toHaveBeenLastCalledWith(expect.stringContaining("=== CCC Lab Runner Smoke ==="));
        expect(labsCli(["unknown"], "/project/example")).toBe(1);
        expect(errorSpy).toHaveBeenLastCalledWith("Usage: ccc labs <status|doctor|smoke|shell|run>");
    });
});
