import assert from "assert";

const destructiveEnabled = process.env.CCC_REAL_DEVICE_LAB_DESTRUCTIVE === "1";

export const name = "level 3 destructive opt-in";

export async function run() {
    if (!destructiveEnabled) return { status: "SKIP", reason: "CCC_REAL_DEVICE_LAB_DESTRUCTIVE=1 is not set" };
    assert.strictEqual(process.env.CCC_REAL_DEVICE_LAB_DESTRUCTIVE, "1");
    return { status: "PASS" };
}
