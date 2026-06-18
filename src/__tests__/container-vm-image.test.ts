import { readFileSync } from "fs";
import { resolve } from "path";
import { describe, expect, it } from "vitest";

const vmPackages = [
    "qemu-system-x86",
    "qemu-utils",
    "ovmf",
    "cpu-checker",
];

function readRepoFile(path: string): string {
    return readFileSync(resolve(process.cwd(), path), "utf-8");
}

describe("container VM image prerequisites", () => {
    it.each(["Dockerfile", "Containerfile"])("%s includes QEMU/KVM userland packages", (path) => {
        const content = readRepoFile(path);

        for (const packageName of vmPackages) {
            expect(content).toContain(packageName);
        }
    });
});
