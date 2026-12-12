'use client';

import BillingScreen from '@/components/billing/BillingScreen';
import { ModuleErrorBoundary } from '@/components/ModuleErrorBoundary';

export default function HomePage() {
  return (
    <ModuleErrorBoundary moduleName="Billing Counter">
      <BillingScreen />
    </ModuleErrorBoundary>
  );
}
