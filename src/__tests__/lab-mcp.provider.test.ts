import { existsSync, mkdtempSync, rmSync, writeFileSync } from "fs";
import { tmpdir } from "os";
import { join } from "path";
import { afterEach, describe, expect, it } from "vitest";
import {
    createLab,
    labProviderStatus,
    listLabs,
    ownerId,
    snapshotLab,
    startLab,
    stopLab,
    deleteLab,
} from "../../lab-mcp/src/provider.mjs";

describe("lab-mcp container-QEMU provider", () => {
    const roots: string[] = [];

    function tempRoot() {
        const root = mkdtempSync(join(tmpdir(), "ccc-lab-mcp-provider-test-"));
        roots.push(root);
        return root;
    }

    afterEach(() => {
        for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
    });

    it("reports unsupported outside the lab-runner profile without requiring user configuration", () => {
        const root = tempRoot();
        const status = labProviderStatus({
            env: {},
            stateRoot: root,
            qemuPath: "/usr/bin/qemu-system-x86_64",
            qemuImgPath: "/usr/bin/qemu-img",
            kvmAvailable: true,
        });

        expect(status).toEqual(expect.objectContaining({
            ok: true,
            provider: "container-qemu",
            available: false,
            status: "unsupported",
            unsupportedReason: "CCC_LAB_RUNNER is not enabled for this container",
            stateRoot: root,
        }));
    });

    it("creates and lists owner-scoped named labs under the lab state root", () => {
        const root = tempRoot();
        const env = { CCC_DEVICE_LAB_OWNER_BASIS: "ccc-test:/project/example" };
        const created = createLab({
            name: "Ubuntu Test",
            sourceImage: "images/base.qcow2",
            memoryMb: 4096,
            cpus: 4,
        }, { env, stateRoot: root, now: "2026-06-16T00:00:00.000Z" });

        expect(created.ok).toBe(true);
        expect(created.lab).toEqual(expect.objectContaining({
            id: "ubuntu-test",
            ownerId: ownerId(env),
            runtimeState: "stopped",
            resources: { memoryMb: 4096, cpus: 4 },
        }));
        expect(created.lab.image.sourceImage).toBe(join(root, "images/base.qcow2"));
        expect(existsSync(join(root, "owners", ownerId(env), "labs", "ubuntu-test", "lab.json"))).toBe(true);

        const listed = listLabs({ env, stateRoot: root });
        expect(listed.labs.map((lab) => lab.id)).toEqual(["ubuntu-test"]);
    });

    it("rejects source images outside the lab state root", () => {
        const root = tempRoot();
        const result = createLab({ name: "Bad Image", sourceImage: "/tmp/base.qcow2" }, { env: {}, stateRoot: root });
        expect(result).toEqual({ ok: false, error: "source-image-outside-lab-state-root" });
    });

    it("plans, starts, stops, and deletes a lab only when lab-runner is ready", () => {
        const root = tempRoot();
        const env = {
            CCC_DEVICE_LAB_OWNER_BASIS: "ccc-ready:/project/example",
            CCC_LAB_RUNNER: "1",
            CCC_LAB_RUNNER_STATUS: "ready",
        };
        const created = createLab({ name: "Ready VM" }, { env, stateRoot: root });
        expect(created.ok).toBe(true);

        const dryRun = startLab({ labId: "ready-vm", dryRun: true }, {
            env,
            stateRoot: root,
            qemuPath: "/usr/bin/qemu-system-x86_64",
            kvmAvailable: true,
        });
        expect(dryRun).toEqual(expect.objectContaining({
            ok: true,
            dryRun: true,
            command: "/usr/bin/qemu-system-x86_64",
            args: expect.arrayContaining(["-machine", "q35,accel=kvm:tcg"]),
        }));

        const calls: unknown[] = [];
        const started = startLab({ labId: "ready-vm" }, {
            env,
            stateRoot: root,
            qemuPath: "/usr/bin/qemu-system-x86_64",
            kvmAvailable: true,
            commandRunner: (command: string, args: string[]) => {
                calls.push({ command, args });
                return { ok: true, pid: 4242, command, args };
            },
        });
        expect(started.ok).toBe(true);
        expect(started.lab.runtimeState).toBe("running");
        expect(started.lab.runtime.pid).toBe(4242);
        expect(calls).toHaveLength(1);

        const killed: number[] = [];
        const stopped = stopLab({ labId: "ready-vm" }, {
            env,
            stateRoot: root,
            killProcess: (pid: number) => { killed.push(pid); },
        });
        expect(stopped.ok).toBe(true);
        expect(killed).toEqual([4242]);
        expect(stopped.lab.runtimeState).toBe("stopped");

        const deleted = deleteLab({ labId: "ready-vm" }, { env, stateRoot: root });
        expect(deleted).toEqual(expect.objectContaining({ ok: true, labId: "ready-vm", deleted: true }));
        expect(listLabs({ env, stateRoot: root }).labs).toEqual([]);
    });

    it("records snapshots and invokes qemu-img snapshot commands for existing disks", () => {
        const root = tempRoot();
        const env = {
            CCC_DEVICE_LAB_OWNER_BASIS: "ccc-snap:/project/example",
            CCC_LAB_RUNNER: "1",
            CCC_LAB_RUNNER_STATUS: "ready",
        };
        const created = createLab({ name: "Snapshot VM" }, { env, stateRoot: root });
        expect(created.ok).toBe(true);
        writeFileSync(created.lab.image.diskImage, "");

        const commands: Array<{ command: string; args: string[] }> = [];
        const options = {
            env,
            stateRoot: root,
            qemuImgPath: "/usr/bin/qemu-img",
            commandRunner: (command: string, args: string[]) => {
                commands.push({ command, args });
                return { ok: true, command, args };
            },
        };

        const snap = snapshotLab("create", { labId: "snapshot-vm", snapshotName: "Clean Base" }, options);
        expect(snap.ok).toBe(true);
        expect(snap.lab.snapshots.map((snapshot) => snapshot.name)).toEqual(["clean-base"]);

        const restore = snapshotLab("restore", { labId: "snapshot-vm", snapshotName: "clean-base" }, options);
        expect(restore.ok).toBe(true);
        expect(restore.lab.activeSnapshot).toBe("clean-base");

        const deleted = snapshotLab("delete", { labId: "snapshot-vm", snapshotName: "clean-base" }, options);
        expect(deleted.ok).toBe(true);
        expect(deleted.lab.snapshots).toEqual([]);
        expect(commands.map((entry) => entry.args.slice(0, 3))).toEqual([
            ["snapshot", "-c", "clean-base"],
            ["snapshot", "-a", "clean-base"],
            ["snapshot", "-d", "clean-base"],
        ]);
    });
});
