import { ForbiddenException } from "@nestjs/common";
import type { AuthUser } from "./guards/auth.guard";

export function projectDeletionProtected(user: AuthUser): boolean {
  return user.protectProjects === true || process.env.STUDIO_PROTECT_PROJECTS?.trim().toLowerCase() === "on";
}

// Check both removal paths before resolving, unpublishing or stopping any runtime.
export function assertProjectDeletionAllowed(user: AuthUser) {
  if (projectDeletionProtected(user)) {
    throw new ForbiddenException({
      code: "PROJECT_DELETION_PROTECTED",
      message: "Project deletion is disabled in this workspace. You can still open and edit projects.",
    });
  }
}
