'use client';

import React, { useState, useEffect, useCallback } from 'react';
import { 
  Lock, 
  Unlock, 
  Calendar, 
  ShieldAlert, 
  CheckCircle2, 
  AlertCircle, 
  RefreshCw, 
  FileText,
  Clock,
  Layers
} from 'lucide-react';
import { useTenantConfig } from '@/context/TenantConfigContext';
import { supabase, isSupabaseConfigured } from '@/lib/supabase';
import { useStaffRole } from '@/context/StaffRoleContext';
import OwnerPinModal from '@/components/modals/OwnerPinModal';
import { formatDate } from '@/lib/formatters';

interface FinancialYearRecord {
  id: string;
  store_id: string;
  financial_year: string;
  start_date: string;
  end_date: string;
  is_locked: boolean;
  locked_at: string | null;
  notes: string | null;
}

export default function FinancialYearLockManager() {
  const { activeStore } = useTenantConfig();
  const { hasPermission } = useStaffRole();

  const [years, setYears] = useState<FinancialYearRecord[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [notice, setNotice] = useState<{ text: string; isError: boolean } | null>(null);

  // PIN Gateway Modal State for Reopening / Locking
  const [showPinModal, setShowPinModal] = useState(false);
  const [pendingAction, setPendingAction] = useState<{
    year: string;
    targetLock: boolean;
    reason: string;
    callback: () => Promise<void>;
  } | null>(null);

  const fetchYears = useCallback(async () => {
    if (!activeStore?.id || !isSupabaseConfigured() || !supabase) return;
    setIsLoading(true);
    try {
      const { data, error } = await supabase.rpc('get_store_financial_year_locks', {
        p_store_id: activeStore.id,
      });

      if (error) throw error;
      setYears((data as FinancialYearRecord[]) || []);
    } catch (err: any) {
      console.error('Error fetching financial year locks:', err);
      setNotice({ text: `Failed to load FY locks: ${err.message || err}`, isError: true });
    } finally {
      setIsLoading(false);
    }
  }, [activeStore?.id]);

  useEffect(() => {
    fetchYears();
  }, [fetchYears]);

  const executeToggleLock = async (year: string, targetLock: boolean, notes?: string) => {
    if (!activeStore?.id || !isSupabaseConfigured() || !supabase) return;
    setIsLoading(true);
    setNotice(null);

    try {
      const { data, error } = await supabase.rpc('toggle_financial_year_lock', {
        p_store_id: activeStore.id,
        p_financial_year: year,
        p_is_locked: targetLock,
        p_notes: notes || (targetLock ? 'Closed under statutory MCA compliance' : 'Reopened for authorized audit adjustments'),
      });

      if (error) throw error;

      setNotice({
        text: `✓ Financial Year ${year} has been ${targetLock ? 'LOCKED' : 'REOPENED'} successfully.`,
        isError: false,
      });
      await fetchYears();
    } catch (err: any) {
      setNotice({ text: err.message || 'Error updating Financial Year lock.', isError: true });
    } finally {
      setIsLoading(false);
    }
  };

  const handleToggleClick = (yearRec: FinancialYearRecord) => {
    const targetLock = !yearRec.is_locked;
    const actionLabel = targetLock ? 'Lock' : 'Reopen';
    const reason = `${actionLabel} Financial Year ${yearRec.financial_year} (${yearRec.start_date} to ${yearRec.end_date}) requires Manager Authorization.`;

    // Reopening a locked FY is a high-risk statutory event that requires PIN verification
    setPendingAction({
      year: yearRec.financial_year,
      targetLock,
      reason,
      callback: () => executeToggleLock(yearRec.financial_year, targetLock),
    });
    setShowPinModal(true);
  };

  return (
    <div className="space-y-5">
      {/* Overview Banner */}
      <div className="bg-gradient-to-r from-slate-900 to-indigo-950 rounded-xl p-5 text-white shadow-sm flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <div className="flex items-center gap-2 mb-1">
            <Lock className="w-5 h-5 text-indigo-400" />
            <h2 className="text-base font-bold">Financial Year Lock & Backdating Protection</h2>
          </div>
          <p className="text-xs text-slate-300 max-w-2xl leading-relaxed">
            Under MCA Rule 11(g) and Indian statutory standards, closed financial years must be locked. Once locked, any attempt to create invoices, journal entries, or settlements dated inside a locked period is rejected at the database trigger layer.
          </p>
        </div>
        <button
          type="button"
          onClick={fetchYears}
          disabled={isLoading}
          className="inline-flex items-center gap-1.5 px-3 py-1.5 bg-slate-800 hover:bg-slate-700 active:bg-slate-600 rounded-lg text-xs font-semibold text-slate-200 transition-colors self-start sm:self-auto"
        >
          <RefreshCw className={`w-3.5 h-3.5 ${isLoading ? 'animate-spin' : ''}`} />
          <span>Refresh</span>
        </button>
      </div>

      {notice && (
        <div
          className={`p-3 rounded-lg text-xs font-semibold flex items-center space-x-2 ${
            notice.isError
              ? 'bg-rose-50 border border-rose-200 text-rose-800'
              : 'bg-emerald-50 border border-emerald-200 text-emerald-800'
          }`}
        >
          {notice.isError ? (
            <AlertCircle className="w-4 h-4 flex-shrink-0 text-rose-600" />
          ) : (
            <CheckCircle2 className="w-4 h-4 flex-shrink-0 text-emerald-600" />
          )}
          <span>{notice.text}</span>
        </div>
      )}

      {/* Financial Years Table */}
      <div className="bg-white border border-slate-300 rounded-xl p-5 shadow-flat-sm space-y-4">
        <div className="flex items-center justify-between pb-3 border-b border-slate-200">
          <div className="flex items-center space-x-2">
            <Calendar className="w-4 h-4 text-blue-600" />
            <h3 className="text-sm font-bold text-slate-900">Registered Financial Year Periods</h3>
          </div>
          <span className="text-[11px] text-slate-500 font-medium">April 1 to March 31 Fiscal Cycles</span>
        </div>

        {isLoading && years.length === 0 ? (
          <div className="py-8 text-center text-slate-400 text-xs">
            Loading Financial Year lock status...
          </div>
        ) : years.length === 0 ? (
          <div className="py-8 text-center text-slate-400 text-xs">
            No Financial Years found. Click Refresh to initialize standard fiscal periods.
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs border-collapse">
              <thead>
                <tr className="border-b border-slate-200 bg-slate-50 text-slate-600 font-bold">
                  <th className="py-2.5 px-4">Financial Year</th>
                  <th className="py-2.5 px-4">Fiscal Period</th>
                  <th className="py-2.5 px-4">Lock Status</th>
                  <th className="py-2.5 px-4">Locked Date & Notes</th>
                  <th className="py-2.5 px-4 text-right">Action</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {years.map((y) => (
                  <tr key={y.id} className="hover:bg-slate-50 transition-colors">
                    <td className="py-3 px-4 font-mono font-bold text-slate-800">
                      FY {y.financial_year}
                    </td>
                    <td className="py-3 px-4 text-slate-600 font-medium">
                      {formatDate(y.start_date)}
                      {' → '}
                      {formatDate(y.end_date)}
                    </td>
                    <td className="py-3 px-4">
                      <span className={`inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full text-[10px] font-extrabold uppercase tracking-wide border ${
                        y.is_locked
                          ? 'bg-rose-50 text-rose-700 border-rose-200'
                          : 'bg-emerald-50 text-emerald-700 border-emerald-200'
                      }`}>
                        {y.is_locked ? <Lock className="w-3 h-3 text-rose-600" /> : <Unlock className="w-3 h-3 text-emerald-600" />}
                        <span>{y.is_locked ? 'LOCKED (CLOSED)' : 'OPEN (ACTIVE)'}</span>
                      </span>
                    </td>
                    <td className="py-3 px-4 text-slate-500 text-[11px]">
                      {y.locked_at ? (
                        <div>
                          <span className="font-semibold text-slate-700">
                            Locked {formatDate(y.locked_at)}
                          </span>
                          {y.notes && <p className="text-slate-400 italic truncate max-w-xs">{y.notes}</p>}
                        </div>
                      ) : (
                        <span className="text-slate-400 italic">Transactions Permitted</span>
                      )}
                    </td>
                    <td className="py-3 px-4 text-right">
                      <button
                        type="button"
                        onClick={() => handleToggleClick(y)}
                        className={`px-3 py-1 rounded text-xs font-bold transition-all shadow-sm ${
                          y.is_locked
                            ? 'bg-amber-100 hover:bg-amber-200 text-amber-900 border border-amber-300'
                            : 'bg-rose-600 hover:bg-rose-700 text-white'
                        }`}
                      >
                        {y.is_locked ? 'Reopen FY...' : 'Lock FY'}
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {/* Security PIN Authorization Modal */}
      <OwnerPinModal
        isOpen={showPinModal}
        reason={pendingAction?.reason || ''}
        actionType="FY_LOCK_TOGGLED"
        referenceId={pendingAction?.year}
        onSuccess={() => {
          const cb = pendingAction?.callback;
          setPendingAction(null);
          setShowPinModal(false);
          if (cb) cb();
        }}
        onCancel={() => {
          setPendingAction(null);
          setShowPinModal(false);
        }}
      />
    </div>
  );
}
