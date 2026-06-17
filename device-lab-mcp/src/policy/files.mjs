import { lstatSync } from "fs";
import { basename, dirname, isAbsolute, join, parse, relative, resolve, sep } from "path";

export const DEFAULT_LOCAL_FILE_POLICY = {
    maxFileBytes: 16 * 1024 * 1024,
};

const SECRET_FILE_RE = /^(?:\.env(?:\..*)?|\.npmrc|\.pypirc|\.netrc|id_rsa|id_dsa|id_ecdsa|id_ed25519|.*\.(?:pem|key|p12|pfx))$/i;

function fail(error, path, extra = {}) {
    return { ok: false, error, path, message: `${error}: ${path}`, ...extra };
}

function boundedPath(value, label) {
    if (typeof value !== "string" || value.length === 0) return fail(`missing-${label}`, "");
    if (/[\u0000-\u001f]/.test(value)) return fail(`invalid-${label}`, value);
    return { ok: true, path: resolve(value) };
}

function rejectSecretName(path, label) {
    const name = basename(path);
    if (SECRET_FILE_RE.test(name)) return fail(`${label}-secret-looking-file`, path);
    return { ok: true };
}

function rejectSymlinkAncestors(path, label) {
    const resolved = resolve(path);
    const parent = dirname(resolved);
    const { root } = parse(parent);
    const rel = relative(root, parent);
    if (!rel) return { ok: true };
    let current = root;
    for (const part of rel.split(/[\\/]+/).filter(Boolean)) {
        current = join(current, part);
        try {
            if (lstatSync(current).isSymbolicLink()) {
                return fail(`${label}-symlink-ancestor-rejected`, path, { ancestorPath: current });
            }
        } catch (error) {
            if (error?.code === "ENOENT") return { ok: true };
            return fail(`${label}-ancestor-stat-failed`, path, { ancestorPath: current, detail: error.message });
        }
    }
    return { ok: true };
}

function rejectRawSymlinkPrefixes(value, label) {
    const absoluteRaw = isAbsolute(value) ? value : `${process.cwd()}${sep}${value}`;
    const { root } = parse(absoluteRaw);
    const parts = absoluteRaw.slice(root.length).split(/[\\/]+/).filter(Boolean);
    let current = root || sep;
    for (let index = 0; index < parts.length; index += 1) {
        const part = parts[index];
        if (part === ".") continue;
        if (part === "..") {
            current = join(current, part);
            continue;
        }
        current = join(current, part);
        try {
            if (lstatSync(current).isSymbolicLink()) {
                const suffix = index === parts.length - 1 ? "symlink-rejected" : "symlink-ancestor-rejected";
                return fail(`${label}-${suffix}`, value, { symlinkPath: current, ancestorPath: current });
            }
        } catch (error) {
            if (error?.code === "ENOENT") return { ok: true };
            return fail(`${label}-raw-prefix-stat-failed`, value, { prefixPath: current, detail: error.message });
        }
    }
    return { ok: true };
}

export function validateLocalInputPath(value, options = {}) {
    const label = options.label || "local-input-path";
    const parsed = boundedPath(value, label);
    if (!parsed.ok) return parsed;
    const secret = options.rejectSecretName === false ? { ok: true } : rejectSecretName(parsed.path, label);
    if (!secret.ok) return secret;
    const rawPrefixes = rejectRawSymlinkPrefixes(value, label);
    if (!rawPrefixes.ok) return rawPrefixes;
    const ancestors = rejectSymlinkAncestors(parsed.path, label);
    if (!ancestors.ok) return ancestors;
    let stat;
    try {
        stat = lstatSync(parsed.path);
    } catch (error) {
        if (error?.code === "ENOENT") return fail(`${label}-does-not-exist`, parsed.path);
        return fail(`${label}-stat-failed`, parsed.path, { detail: error.message });
    }
    if (stat.isSymbolicLink()) return fail(`${label}-symlink-rejected`, parsed.path);
    if (!stat.isFile()) return fail(`${label}-not-a-file`, parsed.path);
    const maxFileBytes = Number(options.maxFileBytes ?? DEFAULT_LOCAL_FILE_POLICY.maxFileBytes);
    if (Number.isFinite(maxFileBytes) && stat.size > maxFileBytes) {
        return fail(`${label}-file-too-large`, parsed.path, { size: stat.size, maxFileBytes });
    }
    return { ok: true, path: parsed.path, size: stat.size };
}

export function validateLocalOutputPath(value, options = {}) {
    const label = options.label || "local-output-path";
    const parsed = boundedPath(value, label);
    if (!parsed.ok) return parsed;
    const secret = options.rejectSecretName === false ? { ok: true } : rejectSecretName(parsed.path, label);
    if (!secret.ok) return secret;
    const rawPrefixes = rejectRawSymlinkPrefixes(value, label);
    if (!rawPrefixes.ok) return rawPrefixes;
    const ancestors = rejectSymlinkAncestors(parsed.path, label);
    if (!ancestors.ok) return ancestors;
    try {
        const stat = lstatSync(parsed.path);
        if (stat.isSymbolicLink()) return fail(`${label}-symlink-rejected`, parsed.path);
        if (!stat.isFile()) return fail(`${label}-not-a-file`, parsed.path);
    } catch (error) {
        if (error?.code !== "ENOENT") return fail(`${label}-stat-failed`, parsed.path, { detail: error.message });
    }
    return { ok: true, path: parsed.path };
}

export function validateLocalReferencePath(value, options = {}) {
    if (value === undefined || value === null || value === "") return { ok: true, path: null };
    const label = options.label || "local-reference-path";
    const parsed = boundedPath(value, label);
    if (!parsed.ok) return parsed;
    const rawPrefixes = rejectRawSymlinkPrefixes(value, label);
    if (!rawPrefixes.ok) return rawPrefixes;
    const ancestors = rejectSymlinkAncestors(parsed.path, label);
    if (!ancestors.ok) return ancestors;
    try {
        const stat = lstatSync(parsed.path);
        if (stat.isSymbolicLink()) return fail(`${label}-symlink-rejected`, parsed.path);
        if (!stat.isFile()) return fail(`${label}-not-a-file`, parsed.path);
    } catch (error) {
        if (error?.code !== "ENOENT") return fail(`${label}-stat-failed`, parsed.path, { detail: error.message });
    }
    return { ok: true, path: parsed.path };
}
