import { createHash } from "crypto";
import { getProjectId } from "./utils.js";

export const DEVICE_LAB_OWNER_BASIS_ENV = "CCC_DEVICE_LAB_OWNER_BASIS";

export function deviceLabProjectMountPath(projectPath: string): string {
    return `/project/${getProjectId(projectPath)}`;
}

export function deviceLabContainerName(projectPath: string, profile?: string): string {
    const base = `ccc-${getProjectId(projectPath)}`;
    return profile ? `${base}--p--${profile}` : base;
}

export function deviceLabOwnerBasis(projectPath: string, profile?: string): string {
    const containerName = deviceLabContainerName(projectPath, profile);
    const projectMountPath = deviceLabProjectMountPath(projectPath);
    return [containerName, projectMountPath].join(":");
}

export function deviceLabOwnerId(projectPath: string, profile?: string): string {
    return createHash("sha256").update(deviceLabOwnerBasis(projectPath, profile)).digest("hex").slice(0, 16);
}
