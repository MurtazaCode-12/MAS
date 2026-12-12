'use client';

import React, { useEffect, useState } from 'react';
import Link from 'next/link';
import { ShieldAlert, AlertTriangle, ArrowRight, Clock, Eye, LogOut } from 'lucide-react';
import { useTenantConfig } from '@/context/TenantConfigContext';

export default function LicenseWarningBanner() {
  const {
    activeStore,
    effectiveLicenseStatus,
    lifecycleState,
    isSuperAdmin,
    isReadOnlySupportMode,
    activeSupportSession,
    endSupportSession,
  } = useTenantConfig();

  const [countdownLabel, setCountdownLabel] = useState('00:00');
  const [isEndingSupport, setIsEndingSupport] = useState(false);

  useEffect(() => {
    if (!isReadOnlySupportMode || !activeSupportSession) return;
    const updateTick = () => {
      const remMs = Math.max(0, Date.parse(activeSupportSession.expiresAt) - Date.now());
      const totalSec = Math.floor(remMs / 1000);
      const mins = String(Math.floor(totalSec / 60)).padStart(2, '0');
      const secs = String(totalSec % 60).padStart(2, '0');
      setCountdownLabel(`${mins}:${secs}`);
    };
    updateTick();
    const id = window.setInterval(updateTick, 1000);
    return () => window.clearInterval(id);
  }, [isReadOnlySupportMode, activeSupportSession]);

  const storeLabel = activeStore.trade_name || activeStore.name;

  if (isReadOnlySupportMode && activeSupportSession) {
    const handleEnd = async () => {
      setIsEndingSupport(true);
      try {
        await endSupportSession();
      } finally {
        setIsEndingSupport(false);
      }
    };
    return (
      <div className="bg-amber-600 text-white px-4 py-2 flex items-center justify-between text-xs font-medium border-b border-amber-700 select-none z-50">
        <div className="flex items-center gap-2.5 min-w-0">
          <Eye className="w-4 h-4 text-amber-100 shrink-0" />
          <div className="truncate">
            <span className="font-bold uppercase tracking-wider bg-amber-900/70 text-white px-1.5 py-0.5 rounded-[4px] text-[10px] mr-2">
              READ-ONLY SUPPORT MODE
            </span>
            <span>
              Viewing <strong>{activeSupportSession.storeName || storeLabel}</strong>
              {' • '}Expires in <strong className="font-mono tabular-nums">{countdownLabel}</strong>
              {' • '}All Edits &amp; Saves Disabled
            </span>
          </div>
        </div>
        <button
          type="button"
          onClick={handleEnd}
          disabled={isEndingSupport}
          className="ml-4 inline-flex items-center gap-1.5 bg-white text-amber-900 hover:bg-amber-50 px-3 py-1 rounded-[5px] font-bold text-[11px] transition shrink-0 cursor-pointer disabled:opacity-60"
        >
          <LogOut className="w-3.5 h-3.5" />
          <span>{isEndingSupport ? 'Closing...' : 'End Support Session'}</span>
        </button>
      </div>
    );
  }

  if (lifecycleState.isGracePeriod) {
    const daysLeft = lifecycleState.graceDaysRemaining;
    const graceDate = activeStore.grace_until ? activeStore.grace_until.split('T')[0] : null;
    return (
      <div className="bg-amber-50 text-amber-950 px-4 py-2 flex items-center justify-between text-xs font-medium border-b border-amber-300 select-none z-50">
        <div className="flex items-center gap-2.5 min-w-0">
          <Clock className="w-4 h-4 text-amber-700 shrink-0" />
          <div className="truncate">
            <span className="font-bold uppercase tracking-wider bg-amber-200/80 text-amber-900 px-1.5 py-0.5 rounded-[4px] text-[10px] mr-2">
              GRACE PERIOD
            </span>
            <span>
              <strong>{storeLabel}</strong> AMC renewal is due.{' '}
              {daysLeft !== null ? (
                <>
                  <strong>{daysLeft} {daysLeft === 1 ? 'day' : 'days'} remaining</strong>
                  {graceDate ? ` (until ${graceDate})` : ''} before restricted/suspended mode.
                </>
              ) : (
                'Please renew immediately to prevent write interruption.'
              )}
            </span>
          </div>
        </div>
        {isSuperAdmin ? (
          <Link
            href="/super-admin"
            className="ml-4 inline-flex items-center bg-amber-900 text-white hover:bg-amber-800 px-2.5 py-1 rounded-[5px] font-semibold text-[11px] transition shrink-0"
          >
            <span>Extend AMC</span>
            <ArrowRight className="w-3.5 h-3.5 ml-1" />
          </Link>
        ) : (
          <span className="ml-4 text-[11px] font-semibold text-amber-800 shrink-0 hidden sm:inline">
            Contact MCodes Support to renew
          </span>
        )}
      </div>
    );
  }

  if (lifecycleState.isRestricted) {
    return (
      <div className="bg-rose-50 text-rose-950 px-4 py-2 flex items-center justify-between text-xs font-medium border-b border-rose-300 select-none z-50">
        <div className="flex items-center gap-2.5 min-w-0">
          <AlertTriangle className="w-4 h-4 text-rose-700 shrink-0" />
          <div className="truncate">
            <span className="font-bold uppercase tracking-wider bg-rose-200 text-rose-900 px-1.5 py-0.5 rounded-[4px] text-[10px] mr-2">
              RESTRICTED MODE
            </span>
            <span>
              <strong>{storeLabel}</strong> is in Restricted Compliance mode. New voucher writes and restricted modules are paused, while historical reports &amp; Tally / GST exports remain downloadable.
            </span>
          </div>
        </div>
        {isSuperAdmin && (
          <Link
            href="/super-admin"
            className="ml-4 inline-flex items-center bg-rose-700 text-white hover:bg-rose-800 px-2.5 py-1 rounded-[5px] font-semibold text-[11px] transition shrink-0"
          >
            <span>Manage License</span>
            <ArrowRight className="w-3.5 h-3.5 ml-1" />
          </Link>
        )}
      </div>
    );
  }

  if (lifecycleState.isLocked && isSuperAdmin) {
    return (
      <div className="bg-rose-700 text-white px-4 py-2 flex items-center justify-between text-xs font-medium border-b border-rose-800 select-none z-50">
        <div className="flex items-center gap-2">
          <ShieldAlert className="w-4 h-4 text-rose-100 shrink-0" />
          <span>
            <strong className="uppercase tracking-wider bg-rose-900 px-1.5 py-0.5 rounded-[4px] text-[10px] mr-2">
              {effectiveLicenseStatus}
            </strong>
            <strong>{storeLabel}</strong> is locked for tenant users (previewing as Super Admin).
          </span>
        </div>
        <Link
          href="/super-admin"
          className="ml-4 inline-flex items-center bg-white text-rose-700 hover:bg-rose-50 px-2.5 py-1 rounded-[5px] font-semibold text-[11px] transition shrink-0"
        >
          <span>Manage in Super Admin</span>
          <ArrowRight className="w-3.5 h-3.5 ml-1" />
        </Link>
      </div>
    );
  }

  return null;
}
