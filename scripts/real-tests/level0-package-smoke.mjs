import assert from "assert";
import { existsSync } from "fs";
import { join } from "path";
import { repoRoot } from "./helpers.mjs";

export const name = "level 0 package smoke";

export async function run() {
    assert.strictEqual(existsSync(join(repoRoot, "dist", "index.js")), true);
    assert.strictEqual(existsSync(join(repoRoot, "dist", "device-lab-mcp", "server.mjs")), true);
    assert.strictEqual(existsSync(join(repoRoot, "dist", "lab-mcp", "server.mjs")), true);
    assert.strictEqual(existsSync(join(repoRoot, "scripts", "test-level.js")), true);
    return { status: "PASS" };
}
