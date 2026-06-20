import { spawnSync } from "child_process";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { commandPath as mcpCommandPath } from "../../device-lab-mcp/src/commands.mjs";
import { commandPath as realTestCommandPath } from "../../scripts/real-tests/helpers.mjs";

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

describe("device-lab commandPath", () => {
    beforeEach(() => {
        spawnSyncMock.mockReset();
    });

    afterEach(() => {
        setPlatform(originalPlatform);
    });

    it("trims Windows where CRLF output before returning the first command path", () => {
        setPlatform("win32");
        spawnSyncMock.mockReturnValue({
            status: 0,
            stdout: "C:\\Tools\\wsb.exe\r\nC:\\Other\\wsb.exe\r\n",
        } as ReturnType<typeof spawnSync>);

        expect(mcpCommandPath("wsb")).toBe("C:\\Tools\\wsb.exe");
        expect(realTestCommandPath("wsb")).toBe("C:\\Tools\\wsb.exe");
    });

    it("returns null instead of throwing when command discovery cannot produce stdout", () => {
        setPlatform("win32");
        spawnSyncMock.mockReturnValue({
            status: null,
            error: new Error("spawn where ENOENT"),
        } as ReturnType<typeof spawnSync>);

        expect(mcpCommandPath("wsb")).toBeNull();
        expect(realTestCommandPath("wsb")).toBeNull();
    });
});
