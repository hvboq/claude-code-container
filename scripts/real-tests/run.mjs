import { pathToFileURL } from "url";

let failed = false;

for (const file of process.argv.slice(2)) {
    try {
        const mod = await import(pathToFileURL(file).href);
        const result = await mod.run();
        const status = result?.status || "PASS";
        const reason = result?.reason ? ` - ${result.reason}` : "";
        console.log(`${status} ${mod.name || file}${reason}`);
        if (status === "FAIL") failed = true;
    } catch (error) {
        failed = true;
        console.error(`FAIL ${file} - ${error?.stack || error?.message || String(error)}`);
    }
}

process.exit(failed ? 1 : 0);
