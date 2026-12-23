'use client';

import { useEffect, Suspense } from 'react';
import { useRouter, useSearchParams } from 'next/navigation';

function LegacyLedgerRedirectInner() {
  const router = useRouter();
  const searchParams = useSearchParams();

  useEffect(() => {
    const partyId = searchParams.get('partyId') || searchParams.get('party') || '';
    const target = partyId ? `/ledgers?partyId=${encodeURIComponent(partyId)}` : '/ledgers';
    router.replace(target);
  }, [router, searchParams]);

  return (
    <div className="p-8 text-center text-slate-600 text-sm font-medium">
      Redirecting to Master Ledger...
    </div>
  );
}

export default function LegacyLedgerRedirect() {
  return (
    <Suspense fallback={<div className="p-8 text-center text-slate-600 text-sm">Redirecting...</div>}>
      <LegacyLedgerRedirectInner />
    </Suspense>
  );
}
