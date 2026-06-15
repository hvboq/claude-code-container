import { createHash } from "crypto";
import { afterEach, describe, expect, it } from "vitest";
import { ownerId } from "../../device-lab-mcp/src/context.mjs";

describe("device-lab-mcp owner context", () => {
    const originalBasis = process.env.CCC_DEVICE_LAB_OWNER_BASIS;

    afterEach(() => {
        if (originalBasis === undefined) delete process.env.CCC_DEVICE_LAB_OWNER_BASIS;
        else process.env.CCC_DEVICE_LAB_OWNER_BASIS = originalBasis;
    });

    it("uses the CCC-provided owner basis before hostname/cwd fallback", () => {
        process.env.CCC_DEVICE_LAB_OWNER_BASIS = "ccc-project--p--work:/project/project-123";
        const expected = createHash("sha256")
            .update("ccc-project--p--work:/project/project-123")
            .digest("hex")
            .slice(0, 16);

        expect(ownerId()).toBe(expected);
    });
});
