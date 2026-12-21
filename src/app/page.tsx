'use client';

import React, { Suspense } from 'react';
import { useSearchParams } from 'next/navigation';
import BillingScreen from '@/components/billing/BillingScreen';
import { ModuleErrorBoundary } from '@/components/ModuleErrorBoundary';
import { MasLogo } from '@/components/BrandLogo';
import { useTenantConfig } from '@/context/TenantConfigContext';

function HomeContent() {
  const searchParams = useSearchParams();
  const { activeStore } = useTenantConfig();

  const hasBillingIntent = Boolean(
    searchParams?.get('edit') ||
      searchParams?.get('convertB2b') ||
      searchParams?.get('new') ||
      searchParams?.get('billing')
  );

  if (hasBillingIntent) {
    return <BillingScreen />;
  }

  const companyName = activeStore?.trade_name || activeStore?.name || '';

  return (
    <div className="flex-1 flex flex-col items-center justify-center bg-slate-100 px-6 py-12 select-none">
      <div className="flex flex-col items-center text-center max-w-md space-y-4">
        <MasLogo variant="light" className="scale-125" />
        <div className="space-y-1.5">
          <h1 className="text-2xl font-extrabold tracking-tight text-slate-900">
            MAS Accounting
          </h1>
          {companyName && (
            <p className="text-base font-semibold text-slate-600">{companyName}</p>
          )}
        </div>
      </div>
    </div>
  );
}

export default function HomePage() {
  return (
    <ModuleErrorBoundary moduleName="Home">
      <Suspense fallback={<div className="flex-1 bg-white" />}>
        <HomeContent />
      </Suspense>
    </ModuleErrorBoundary>
  );
}
