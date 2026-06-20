import { spawnSync } from "child_process";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { deviceLabSmoke } from "../device-lab-admin.js";

vi.mock("child_process", () => ({
    spawnSync: vi.fn(),
}));

const spawnSyncMock = vi.mocked(spawnSync);
const originalPlatform = process.platform;

function setPlatform(platform: NodeJS.Platform) {
    Object.defineProperty(process, "platform", {
        configurable: true,
        value: platform,
    });
}

describe("deviceLabSmoke command discovery", () => {
    beforeEach(() => {
        setPlatform("win32");
        spawnSyncMock.mockReset();
        spawnSyncMock.mockImplementation((command, args) => {
            if (command === "where") {
                const tool = Array.isArray(args) ? args[0] : undefined;
                if (tool === "wsb") {
                    return {
                        status: 0,
                        stdout: "C:\\Tools\\wsb.exe\r\nC:\\Other\\wsb.exe\r\n",
                    } as ReturnType<typeof spawnSync>;
                }
                return { status: 1 } as ReturnType<typeof spawnSync>;
            }
            return { status: 0, stdout: "ok\n", stderr: "" } as ReturnType<typeof spawnSync>;
        });
    });

    afterEach(() => {
        setPlatform(originalPlatform);
    });

    it("uses a CRLF-trimmed Windows where path for real-provider smoke commands", () => {
        const smoke = deviceLabSmoke("/project/windows-smoke", 100, undefined, { mode: "real-provider" });
        const windows = smoke.results.find((result) => result.backend === "windows-sandbox");

        expect(windows).toEqual(expect.objectContaining({ status: "PASS" }));
        expect(windows?.commands?.[0].command).toBe("C:\\Tools\\wsb.exe --help");
        expect(spawnSyncMock).toHaveBeenCalledWith(
            "C:\\Tools\\wsb.exe",
            ["--help"],
            expect.objectContaining({ timeout: 100 }),
        );
    });
});
