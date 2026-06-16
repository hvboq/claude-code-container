import { closeSync, existsSync, mkdirSync, openSync, readFileSync, unlinkSync, writeFileSync } from "fs";
import { homedir } from "os";
import { dirname, join } from "path";
import { ownerId } from "../context.mjs";

export const DEFAULT_PHYSICAL_LEASE_TTL_MS = 60 * 60 * 1000;
export const MIN_PHYSICAL_LEASE_TTL_MS = 30 * 1000;
export const MAX_PHYSICAL_LEASE_TTL_MS = 24 * 60 * 60 * 1000;
export const DEFAULT_PHYSICAL_LEASE_HEARTBEAT_INTERVAL_MS = 5 * 60 * 1000;

const heartbeatTimers = new Map();

function leaseFile(backend) {
    return join(homedir(), ".ccc/devices/physical-leases", `${backend}.json`);
}

function lockFile(backend, hardwareId) {
    return join(homedir(), ".ccc/devices/physical-leases", backend, "locks", `${encodeURIComponent(hardwareId)}.json`);
}

export function readPhysicalLeases(backend) {
    const file = leaseFile(backend);
    if (!existsSync(file)) return [];
    try {
        const parsed = JSON.parse(readFileSync(file, "utf-8"));
        return Array.isArray(parsed.leases) ? parsed.leases : [];
    } catch {
        return [];
    }
}

export function writePhysicalLeases(backend, leases) {
    const file = leaseFile(backend);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, JSON.stringify({ leases }, null, 2), { mode: 0o600 });
}

function normalizedTtlMs(ttlMs) {
    if (ttlMs === undefined || ttlMs === null) return DEFAULT_PHYSICAL_LEASE_TTL_MS;
    if (!Number.isInteger(ttlMs) || ttlMs < MIN_PHYSICAL_LEASE_TTL_MS || ttlMs > MAX_PHYSICAL_LEASE_TTL_MS) return null;
    return ttlMs;
}

function expiresAt(updatedAt, ttlMs) {
    return new Date(new Date(updatedAt).getTime() + ttlMs).toISOString();
}

function leaseTtlMs(lease) {
    return Number.isInteger(lease?.ttlMs) && lease.ttlMs > 0 ? lease.ttlMs : DEFAULT_PHYSICAL_LEASE_TTL_MS;
}

function leaseExpiresAt(lease) {
    if (typeof lease?.expiresAt === "string" && !Number.isNaN(Date.parse(lease.expiresAt))) return lease.expiresAt;
    const updatedAt = typeof lease?.updatedAt === "string" && !Number.isNaN(Date.parse(lease.updatedAt)) ? lease.updatedAt : new Date(0).toISOString();
    return expiresAt(updatedAt, leaseTtlMs(lease));
}

function leaseExpired(lease, nowMs = Date.now()) {
    return Date.parse(leaseExpiresAt(lease)) <= nowMs;
}

function withExpiry(lease, ttlMs = leaseTtlMs(lease), now = new Date().toISOString()) {
    return {
        ...lease,
        ttlMs,
        heartbeatAt: now,
        updatedAt: now,
        expiresAt: expiresAt(now, ttlMs),
    };
}

function readLock(lock) {
    try {
        return JSON.parse(readFileSync(lock, "utf-8"));
    } catch {
        return null;
    }
}

function heartbeatKey(backend, hardwareId, deviceId) {
    return `${backend}\0${hardwareId}\0${deviceId || ""}`;
}

function heartbeatIntervalMs(ttlMs, intervalMs) {
    if (Number.isInteger(intervalMs) && intervalMs > 0) return intervalMs;
    return Math.max(10 * 1000, Math.min(DEFAULT_PHYSICAL_LEASE_HEARTBEAT_INTERVAL_MS, Math.floor(ttlMs / 3)));
}

function writeLock(lock, lease) {
    mkdirSync(dirname(lock), { recursive: true });
    writeFileSync(lock, JSON.stringify(lease, null, 2), { mode: 0o600 });
}

function removeAggregateLease(backend, owner, hardwareId, deviceId) {
    const leases = readPhysicalLeases(backend);
    const remaining = leases.filter((lease) => {
        if (lease.hardwareId !== hardwareId) return true;
        if (lease.ownerId !== owner) return true;
        if (deviceId && lease.deviceId !== deviceId) return true;
        return false;
    });
    if (remaining.length !== leases.length) writePhysicalLeases(backend, remaining);
    return remaining.length !== leases.length;
}

function upsertAggregateLease(backend, lease) {
    const leases = readPhysicalLeases(backend)
        .filter((entry) => !(entry.hardwareId === lease.hardwareId && entry.ownerId === lease.ownerId));
    writePhysicalLeases(backend, [...leases, lease]);
}

export function prunePhysicalLeases(backend) {
    const owner = ownerId();
    const leases = readPhysicalLeases(backend);
    const kept = [];
    const pruned = [];
    for (const lease of leases) {
        if (lease.ownerId === owner && leaseExpired(lease)) {
            const current = readLock(lockFile(backend, lease.hardwareId));
            if (current && (current.ownerId !== owner || !leaseExpired(current))) {
                if (current.ownerId === owner) kept.push(current);
                continue;
            }
            pruned.push({ ...lease, expired: true, expiresAt: leaseExpiresAt(lease) });
            try { unlinkSync(lockFile(backend, lease.hardwareId)); } catch { /* ignore missing lock */ }
            continue;
        }
        kept.push(lease);
    }
    if (kept.length !== leases.length) writePhysicalLeases(backend, kept);
    return pruned;
}

export function claimPhysicalLease(backend, hardwareId, deviceId, options = {}) {
    const owner = ownerId();
    const ttlMs = normalizedTtlMs(options.ttlMs);
    if (ttlMs === null) return { ok: false, error: "invalid-lease-ttl-ms" };
    const lock = lockFile(backend, hardwareId);
    const now = new Date().toISOString();
    const lease = {
        backend,
        hardwareId,
        ownerId: owner,
        deviceId,
        claimedAt: now,
    };
    const expiringLease = withExpiry(lease, ttlMs, now);
    mkdirSync(dirname(lock), { recursive: true });
    try {
        const fd = openSync(lock, "wx", 0o600);
        try {
            writeFileSync(fd, JSON.stringify(expiringLease, null, 2));
        } finally {
            closeSync(fd);
        }
    } catch (error) {
        if (error?.code !== "EEXIST") throw error;
        const existing = readLock(lock) || { backend, hardwareId, ownerId: "unknown", deviceId: null };
        if (existing.ownerId === owner && leaseExpired(existing)) {
            try { unlinkSync(lock); } catch { /* retry below */ }
            removeAggregateLease(backend, owner, hardwareId, existing.deviceId);
            if (!existsSync(lock)) return claimPhysicalLease(backend, hardwareId, deviceId, options);
        }
        if (existing.ownerId !== owner) {
            if (leaseExpired(existing)) {
                try { unlinkSync(lock); } catch { /* retry below */ }
                if (!existsSync(lock)) return claimPhysicalLease(backend, hardwareId, deviceId, options);
            }
            return { ok: false, conflict: existing };
        }
        const refreshed = withExpiry(existing, ttlMs, now);
        writeLock(lock, refreshed);
        upsertAggregateLease(backend, refreshed);
        return { ok: true, lease: refreshed, reused: true, heartbeat: true };
    }

    upsertAggregateLease(backend, expiringLease);
    return { ok: true, lease: expiringLease };
}

export function startPhysicalLeaseHeartbeat(backend, hardwareId, deviceId, options = {}) {
    const ttlMs = normalizedTtlMs(options.ttlMs);
    if (ttlMs === null) return { ok: false, error: "invalid-lease-ttl-ms" };
    const key = heartbeatKey(backend, hardwareId, deviceId);
    stopPhysicalLeaseHeartbeat(backend, hardwareId, deviceId);
    const timer = setInterval(() => {
        const result = heartbeatPhysicalLease(backend, hardwareId, deviceId, { ttlMs });
        if (!result.ok) stopPhysicalLeaseHeartbeat(backend, hardwareId, deviceId);
    }, heartbeatIntervalMs(ttlMs, options.intervalMs));
    timer.unref?.();
    heartbeatTimers.set(key, timer);
    return { ok: true, heartbeatManaged: true, intervalMs: heartbeatIntervalMs(ttlMs, options.intervalMs), ttlMs };
}

export function stopPhysicalLeaseHeartbeat(backend, hardwareId, deviceId) {
    const key = heartbeatKey(backend, hardwareId, deviceId);
    const timer = heartbeatTimers.get(key);
    if (!timer) return false;
    clearInterval(timer);
    heartbeatTimers.delete(key);
    return true;
}

export function heartbeatPhysicalLease(backend, hardwareId, deviceId, options = {}) {
    const owner = ownerId();
    const ttlMs = normalizedTtlMs(options.ttlMs);
    if (ttlMs === null) return { ok: false, error: "invalid-lease-ttl-ms" };
    const lock = lockFile(backend, hardwareId);
    const existing = readLock(lock);
    if (!existing) return { ok: false, error: "physical-lease-not-found" };
    if (existing.ownerId !== owner) {
        if (leaseExpired(existing)) {
            try { unlinkSync(lock); } catch { /* ignore */ }
            return { ok: false, error: "physical-lease-expired", pruned: true, lease: existing };
        }
        return { ok: false, conflict: existing };
    }
    if (deviceId && existing.deviceId && existing.deviceId !== deviceId) {
        return { ok: false, error: "physical-lease-device-mismatch", lease: existing };
    }
    if (leaseExpired(existing)) {
        try { unlinkSync(lock); } catch { /* ignore */ }
        removeAggregateLease(backend, owner, hardwareId, deviceId);
        return { ok: false, error: "physical-lease-expired", pruned: true, lease: existing };
    }
    const refreshed = withExpiry(existing, ttlMs);
    writeLock(lock, refreshed);
    upsertAggregateLease(backend, refreshed);
    return { ok: true, lease: refreshed, heartbeat: true };
}

export function releasePhysicalLease(backend, hardwareId, deviceId) {
    const owner = ownerId();
    stopPhysicalLeaseHeartbeat(backend, hardwareId, deviceId);
    const lock = lockFile(backend, hardwareId);
    const existing = readLock(lock);
    if (existing?.ownerId === owner && (!deviceId || existing.deviceId === deviceId)) {
        try { unlinkSync(lock); } catch { /* ignore missing lock */ }
    }
    return removeAggregateLease(backend, owner, hardwareId, deviceId);
}
