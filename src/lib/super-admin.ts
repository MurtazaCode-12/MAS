export const STRICT_SUPER_ADMIN_EMAIL = 'murtaza@mcodes.tech';

export interface SuperAdminCandidateUser {
  email?: string | null;
  app_metadata?: Record<string, unknown> | null;
}

/**
 * Strict Platform Super Admin check:
 * Requires BOTH verified JWT app_metadata.is_super_admin === true
 * AND exact email match to murtaza@mcodes.tech.
 * Never checks client-editable user_metadata or profile columns.
 */
export function isStrictPlatformSuperAdmin(
  user: SuperAdminCandidateUser | null | undefined
): boolean {
  if (!user) return false;
  const email = String(user.email || '').trim().toLowerCase();
  return email === STRICT_SUPER_ADMIN_EMAIL && user.app_metadata?.is_super_admin === true;
}
