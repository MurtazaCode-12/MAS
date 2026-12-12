export const FEATURE_FLAGS = {
  assets: false,
  currencies: false,
  expenses: false,
  payroll: false,
  projects: false,
  purchases: false,
  quotes: false,
  recurring: false,
  taxation: false,
  adminTabs: {
    BRANCHES: false,
    API: true,
    DOCS: false,
  },
} as const;

export type FeatureFlagModuleKey = Exclude<keyof typeof FEATURE_FLAGS, 'adminTabs'>;
export type AdminTabFlagKey = keyof typeof FEATURE_FLAGS.adminTabs;

export const ROUTE_FEATURE_FLAG_MAP: Record<string, FeatureFlagModuleKey> = {
  '/assets': 'assets',
  '/currencies': 'currencies',
  '/expenses': 'expenses',
  '/payroll': 'payroll',
  '/projects': 'projects',
  '/purchases': 'purchases',
  '/quotes': 'quotes',
  '/recurring': 'recurring',
  '/taxation': 'taxation',
};

/**
 * Returns whether a given navigation path is currently enabled in FEATURE_FLAGS.
 */
export function isRouteEnabled(path: string): boolean {
  const cleanPath = (path || '').split('#')[0].split('?')[0];
  const flagKey = ROUTE_FEATURE_FLAG_MAP[cleanPath];
  return flagKey ? Boolean(FEATURE_FLAGS[flagKey]) : true;
}

/**
 * Returns whether an Admin Settings tab is enabled.
 */
export function isAdminTabEnabled(tab: string): boolean {
  if (tab in FEATURE_FLAGS.adminTabs) {
    return Boolean(FEATURE_FLAGS.adminTabs[tab as AdminTabFlagKey]);
  }
  return true;
}
