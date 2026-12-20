'use client';

import { useTenantConfig } from '@/context/TenantConfigContext';
import { normalizeProfileConfig, type ProfileConfig } from '@/lib/profile-config';

export function useProfileConfig(): ProfileConfig {
  const { activeStore } = useTenantConfig();
  return normalizeProfileConfig(activeStore?.profile_config);
}
