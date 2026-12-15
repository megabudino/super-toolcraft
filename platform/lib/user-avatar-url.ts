/** Versioned URL of a user's profile image, or null when they have none. No canvas import: safe anywhere. */
export function userAvatarUrl(userId: string, updatedAt: Date | null): string | null {
  return updatedAt ? `/u/${userId}/avatar?v=${updatedAt.getTime()}` : null;
}
