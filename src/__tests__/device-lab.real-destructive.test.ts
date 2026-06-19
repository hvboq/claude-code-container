import { describe, expect, it } from "vitest";

const level = Number(process.env.CCC_TEST_LEVEL || "0");
const destructiveEnabled = level >= 3 && process.env.CCC_REAL_DEVICE_LAB_DESTRUCTIVE === "1";

describe.runIf(level >= 3)("level 3 destructive and physical-device integration", () => {
    it.skipIf(!destructiveEnabled)("requires CCC_REAL_DEVICE_LAB_DESTRUCTIVE=1 and leased disposable devices/images", () => {
        expect(process.env.CCC_REAL_DEVICE_LAB_DESTRUCTIVE).toBe("1");
    });
});
