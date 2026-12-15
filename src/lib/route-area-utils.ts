import type { CachedArea, CachedParty, CachedRoute } from './offline-store';

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function normalizeRouteAreaIds(
  route?: Pick<CachedRoute, 'area_id' | 'area_ids'> | null
): string[] {
  if (!route) return [];
  const seen = new Set<string>();
  const out: string[] = [];

  const pushIfValid = (candidate?: string | null) => {
    const trimmed = String(candidate || '').trim();
    if (!trimmed || !UUID_REGEX.test(trimmed)) return;
    const lower = trimmed.toLowerCase();
    if (!seen.has(lower)) {
      seen.add(lower);
      out.push(trimmed);
    }
  };

  if (Array.isArray(route.area_ids)) {
    for (const id of route.area_ids) {
      pushIfValid(id);
    }
  }
  if (route.area_id) {
    pushIfValid(route.area_id);
  }
  return out;
}

export function toggleAreaSelection(currentIds: string[], areaId: string): string[] {
  const cleanTarget = String(areaId || '').trim();
  if (!cleanTarget || !UUID_REGEX.test(cleanTarget)) return [...currentIds];
  const exists = currentIds.some((id) => id.toLowerCase() === cleanTarget.toLowerCase());
  if (exists) {
    return currentIds.filter((id) => id.toLowerCase() !== cleanTarget.toLowerCase());
  }
  return [...currentIds, cleanTarget];
}

export function buildAreaLookupMap(areas: CachedArea[]): Map<string, CachedArea> {
  const map = new Map<string, CachedArea>();
  for (const a of areas) {
    if (a?.id) {
      map.set(a.id.toLowerCase(), a);
    }
  }
  return map;
}

export function partyMatchesRoute(
  party: Pick<CachedParty, 'route_id' | 'area_id' | 'area_name' | 'main_area' | 'district_name'>,
  route: Pick<CachedRoute, 'id' | 'name' | 'area_id' | 'area_ids'>,
  areaById: Map<string, CachedArea>
): boolean {
  if (!party || !route) return false;

  if (party.route_id && route.id && party.route_id.toLowerCase() === route.id.toLowerCase()) {
    return true;
  }

  const routeAreaIds = normalizeRouteAreaIds(route);
  const routeAreaSet = new Set(routeAreaIds.map((id) => id.toLowerCase()));

  if (party.area_id && routeAreaSet.has(party.area_id.toLowerCase())) {
    return true;
  }

  const partyAreaName = (party.area_name || '').trim().toLowerCase();
  if (partyAreaName) {
    for (const areaId of routeAreaIds) {
      const area = areaById.get(areaId.toLowerCase());
      if (area && area.name.trim().toLowerCase() === partyAreaName) {
        return true;
      }
    }
  }

  const routeNameLower = (route.name || '').trim().toLowerCase();
  const partyMainArea = (party.main_area || party.district_name || '').trim().toLowerCase();
  if (routeNameLower && partyMainArea && partyMainArea === routeNameLower) {
    return true;
  }

  return false;
}

export function summarizeRouteAreas(
  route: Pick<CachedRoute, 'area_id' | 'area_ids'>,
  areaById: Map<string, CachedArea>
): CachedArea[] {
  const ids = normalizeRouteAreaIds(route);
  const list: CachedArea[] = [];
  for (const id of ids) {
    const found = areaById.get(id.toLowerCase());
    if (found) list.push(found);
  }
  return list;
}
