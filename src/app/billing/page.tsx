'use client';

import React, { Suspense } from 'react';
import BillingScreen from '@/components/billing/BillingScreen';
import { ModuleErrorBoundary } from '@/components/ModuleErrorBoundary';

export default function BillingPage() {
  return (
    <ModuleErrorBoundary moduleName="Billing Counter">
      <Suspense fallback={<div className="p-6 text-sm text-[#64748B]">Loading Billing Counter...</div>}>
        <BillingScreen />
      </Suspense>
    </ModuleErrorBoundary>
  );
}
