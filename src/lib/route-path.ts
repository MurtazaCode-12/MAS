/**
 * Normalizes Next.js usePathname() across both dev (`trailingSlash: false`)
 * and static production export (`trailingSlash: true`) so route comparisons
 * treat `/login` and `/login/` identically.
 */
export function normalizeAppPath(pathname?: string | null): string {
  if (!pathname || pathname === '/') return '/';
  const normalized = pathname.replace(/\/+$/, '');
  return normalized || '/';
}
