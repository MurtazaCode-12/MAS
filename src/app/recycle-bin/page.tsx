'use client';

import { ModuleErrorBoundary } from '@/components/ModuleErrorBoundary';
import React, { useState, useEffect } from 'react';
import { useRouter } from 'next/navigation';
import { useQueryClient } from '@tanstack/react-query';
import {
  Trash2,
  Archive,
  Search,
  RefreshCw,
  FileText,
  AlertTriangle,
  Eye,
  ShieldAlert,
  Clock,
  X,
  CheckCircle2,
  Ban,
  Settings,
} from 'lucide-react';
import { supabase, isSupabaseConfigured } from '@/lib/supabase';
import { INITIAL_MOCK_STORE } from '@/lib/mock-data';
import { formatINR, toRupees } from '@/lib/money';
import { formatDate } from '@/lib/formatters';
import { useStaffRole } from '@/context/StaffRoleContext';
import { syncAccountingState } from '@/lib/sync-accounting-state';

interface VoidedArchiveRecord {
  id: string;
  store_id: string;
  document_type: string;
  document_id: string;
  document_number: string;
  party_id?: string;
  party_name?: string;
  total_paise: number;
  deleted_by?: string;
  deleted_at: string;
  deletion_reason: string;
  document_payload?: any;
}

function RecycleBinPageContent() {
  const router = useRouter();
  const queryClient = useQueryClient();
  const { verifyApprovalPin, getApprovalPinStatus } = useStaffRole();
  const [archives, setArchives] = useState<VoidedArchiveRecord[]>([]);
  const [loading, setLoading] = useState(true);
  const [search, setSearch] = useState('');
  const [typeFilter, setTypeFilter] = useState('ALL');
  const [activeSnapshot, setActiveSnapshot] = useState<VoidedArchiveRecord | null>(null);
  const [purgeTarget, setPurgeTarget] = useState<VoidedArchiveRecord | null>(null);
  const [purgePin, setPurgePin] = useState('');
  const [pinConfigured, setPinConfigured] = useState<boolean | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [flashNotice, setFlashNotice] = useState<string | null>(null);

  useEffect(() => {
    if (!purgeTarget) return;
    setPinConfigured(null);
    getApprovalPinStatus()
      .then((status) => setPinConfigured(status.is_pin_configured))
      .catch(() => setPinConfigured(null));
  }, [purgeTarget, getApprovalPinStatus]);

  const fetchArchives = async () => {
    setLoading(true);
    try {
      if (isSupabaseConfigured()) {
        const { data, error } = await supabase
          .from('voided_documents_archive')
          .select('*')
          .order('deleted_at', { ascending: false });

        if (!error && data) {
          const mapped: VoidedArchiveRecord[] = data.map((d: any) => ({
            id: d.id,
            store_id: d.store_id,
            document_type: d.document_type,
            document_id: d.document_id,
            document_number: d.document_number,
            party_id: d.party_id,
            party_name: d.party_name || 'Walk-in Customer',
            total_paise: Number(d.total_paise) || 0,
            deleted_by: d.deleted_by || 'Store Manager',
            deleted_at: d.deleted_at,
            deletion_reason: d.deletion_reason || 'Administrative voiding',
            document_payload: d.document_payload,
          }));
          setArchives(mapped);
          setLoading(false);
          return;
        }
      }

      setArchives([]);
    } catch (err) {
      console.error('Error fetching voided documents:', err);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    fetchArchives();
  }, []);

  const handlePermanentPurge = async () => {
    if (!purgeTarget) return;
    
    setSubmitting(true);
    try {
      const pinRes = await verifyApprovalPin(purgePin, 'PERMANENT_PURGE', purgeTarget.id);
      if (!pinRes.success) {
        setFlashNotice(pinRes.message || 'Security Verification Failed: Incorrect Approval PIN.');
        setTimeout(() => setFlashNotice(null), 4000);
        return;
      }

      if (isSupabaseConfigured()) {
        const { error } = await supabase.rpc('purge_voided_document_atomic', {
          p_store_id: purgeTarget.store_id || INITIAL_MOCK_STORE.id,
          p_archive_id: purgeTarget.id,
          p_admin_user_id: null,
        });

        if (error) {
          const { data: deletedRows, error: delErr } = await supabase
            .from('voided_documents_archive')
            .delete()
            .eq('id', purgeTarget.id)
            .select('id');
          if (delErr) throw delErr;
          if (!deletedRows || deletedRows.length === 0) {
            throw new Error('Purge failed: 0 archive rows affected.');
          }
        }
      }

      const purgedStoreId = purgeTarget.store_id || INITIAL_MOCK_STORE.id;
      setArchives((prev) => prev.filter((a) => a.id !== purgeTarget.id));
      await syncAccountingState(queryClient, purgedStoreId, { scope: 'PURGE_ARCHIVE' });
      setFlashNotice(`✓ Document ${purgeTarget.document_number} permanently purged with Owner PIN authorization.`);
      setPurgeTarget(null);
      setPurgePin('');
      setTimeout(() => setFlashNotice(null), 4000);
    } catch (err: any) {
      setFlashNotice(`Purge failed: ${err?.message || 'Database error'}`);
      setTimeout(() => setFlashNotice(null), 4000);
    } finally {
      setSubmitting(false);
    }
  };

  const filteredArchives = archives.filter((a) => {
    const matchesType = typeFilter === 'ALL' || a.document_type === typeFilter;
    const q = search.toLowerCase();
    const matchesSearch =
      !search ||
      a.document_number.toLowerCase().includes(q) ||
      (a.party_name && a.party_name.toLowerCase().includes(q)) ||
      a.deletion_reason.toLowerCase().includes(q);
    return matchesType && matchesSearch;
  });

  return (
    <div className="flex-1 flex flex-col bg-slate-100 text-slate-900 text-[15px] overflow-hidden">
      {flashNotice && (
        <div className="bg-emerald-600 text-white px-4 py-2 font-bold flex items-center justify-between select-none shadow-sm">
          <span>{flashNotice}</span>
          <button onClick={() => setFlashNotice(null)} className="text-white hover:text-emerald-200">
            &times;
          </button>
        </div>
      )}

      {/* Header Bar */}
      <div className="bg-white border-b border-slate-200 px-6 py-3.5 flex items-center justify-between shadow-flat-sm">
        <div>
          <h1 className="text-base font-bold text-slate-900 flex items-center space-x-2">
            <Archive className="w-5 h-5 text-purple-600" />
            <span>Recycle Bin & Voided Documents Audit Log</span>
          </h1>
          <p className="text-slate-500 text-[11px] mt-0.5">
            Admin audit repository for all soft-deleted Estimate Memos and Sales Orders. No blind deletions permitted.
          </p>
        </div>

        <button
          onClick={fetchArchives}
          className="flex items-center space-x-1 px-3 py-1.5 border border-slate-300 rounded font-semibold text-slate-700 hover:bg-slate-50 transition-colors"
        >
          <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
          <span>Refresh Archive</span>
        </button>
      </div>

      {/* Notice Banner */}
      <div className="bg-purple-50 border-b border-purple-200 px-6 py-2 text-purple-900 flex items-center justify-between text-[11px] font-medium">
        <div className="flex items-center space-x-2">
          <ShieldAlert className="w-4 h-4 text-purple-600" />
          <span>
            Compliance Policy: Formal GST Tax Invoices are strictly immutable by law and can never be voided here. Only informal Estimate Memos and draft Sales Orders appear in this recycle bin.
          </span>
        </div>
      </div>

      {/* Filter and Search Bar */}
      <div className="px-6 py-2.5 bg-slate-100/70 border-b border-slate-200 flex items-center justify-between gap-3">
        <div className="relative flex-1 max-w-sm">
          <Search className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 top-2" />
          <input
            type="text"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search voided archive by doc #, customer or reason..."
            className="w-full pl-8 pr-3 py-1 bg-white border border-slate-300 rounded text-xs focus:border-blue-600 focus:outline-none"
          />
        </div>

        <div className="flex items-center space-x-2">
          <span className="text-[11px] font-bold text-slate-600">Document Type:</span>
          <select
            value={typeFilter}
            onChange={(e) => setTypeFilter(e.target.value)}
            className="bg-white border border-slate-300 px-2.5 py-1 rounded text-xs font-semibold focus:border-blue-600 focus:outline-none"
          >
            <option value="ALL">All Documents</option>
            <option value="ESTIMATE_MEMO">Estimate Memos</option>
            <option value="SALES_ORDER">Sales Orders</option>
          </select>
        </div>
      </div>

      {/* Voided Archive Table */}
      <div className="flex-1 overflow-auto px-6 py-4">
        <div className="bg-white border border-slate-300 rounded-lg overflow-hidden shadow-flat-sm">
          <table className="w-full text-left border-collapse text-xs">
            <thead className="bg-slate-100 border-b border-slate-300 text-slate-700 font-bold uppercase text-[10px] tracking-wider select-none">
              <tr>
                <th className="py-2.5 px-3 w-32">Date Voided</th>
                <th className="py-2.5 px-3">Type</th>
                <th className="py-2.5 px-3 font-mono">Doc #</th>
                <th className="py-2.5 px-4">Party / Customer</th>
                <th className="py-2.5 px-3 text-right">Value (₹)</th>
                <th className="py-2.5 px-4">Deletion Reason (Audit Trail)</th>
                <th className="py-2.5 px-3">Voided By</th>
                <th className="py-2.5 px-4 text-center w-36">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-200">
              {filteredArchives.map((rec) => (
                <tr key={rec.id} className="hover:bg-slate-50 transition-colors">
                  <td className="py-3 px-3 text-slate-500 font-mono text-[11px]">
                    {formatDate(rec.deleted_at)}
                  </td>
                  <td className="py-3 px-3">
                    <span className="inline-block bg-purple-50 text-purple-700 border border-purple-200 px-2 py-0.5 rounded text-[10px] font-bold">
                      {rec.document_type === 'ESTIMATE_MEMO' ? 'Estimate Memo' : rec.document_type}
                    </span>
                  </td>
                  <td className="py-3 px-3 font-mono font-bold text-slate-800">
                    {rec.document_number}
                  </td>
                  <td className="py-3 px-4 font-semibold text-slate-900">{rec.party_name}</td>
                  <td className="py-3 px-3 text-right font-mono font-bold text-slate-900">
                    {formatINR(rec.total_paise)}
                  </td>
                  <td className="py-3 px-4 text-slate-700 max-w-xs">
                    <p className="line-clamp-2 leading-relaxed">{rec.deletion_reason}</p>
                  </td>
                  <td className="py-3 px-3 text-slate-600 font-medium">{rec.deleted_by}</td>
                  <td className="py-3 px-4 text-center">
                    <div className="flex items-center justify-center space-x-1.5">
                      <button
                        onClick={() => setActiveSnapshot(rec)}
                        className="px-2 py-1 bg-slate-100 hover:bg-slate-200 text-slate-700 border border-slate-300 rounded font-semibold text-[11px] flex items-center space-x-1 transition-colors"
                        title="View Original Snapshot"
                      >
                        <Eye className="w-3 h-3 text-blue-600" />
                        <span>Inspect</span>
                      </button>

                      <button
                        onClick={() => setPurgeTarget(rec)}
                        className="px-2 py-1 bg-red-50 hover:bg-red-100 text-red-700 border border-red-200 rounded font-semibold text-[11px] flex items-center space-x-1 transition-colors"
                        title="Permanent Admin Purge"
                      >
                        <Ban className="w-3 h-3 text-red-600" />
                        <span>Purge</span>
                      </button>
                    </div>
                  </td>
                </tr>
              ))}

              {filteredArchives.length === 0 && (
                <tr>
                  <td colSpan={8} className="py-12 text-center text-slate-500">
                    <Archive className="w-8 h-8 text-slate-400 mx-auto mb-2" />
                    <p className="font-bold text-slate-700">Recycle Bin is empty.</p>
                    <p className="text-[11px] text-slate-400 mt-0.5">
                      No soft-deleted memos or cancelled orders in the audit archive.
                    </p>
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </div>

      {/* MODAL: Inspect Snapshot */}
      {activeSnapshot && (
        <div className="fixed inset-0 bg-slate-900/60 backdrop-blur-sm z-50 flex items-center justify-center p-4">
          <div className="bg-white rounded-lg border border-slate-300 shadow-2xl w-full max-w-lg overflow-hidden flex flex-col max-h-[85vh]">
            <div className="bg-slate-900 text-white px-5 py-3 flex items-center justify-between">
              <div className="flex items-center space-x-2">
                <FileText className="w-5 h-5 text-purple-400" />
                <h3 className="font-bold text-sm">
                  Document Snapshot - {activeSnapshot.document_number}
                </h3>
              </div>
              <button
                onClick={() => setActiveSnapshot(null)}
                className="text-slate-400 hover:text-white"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="p-5 flex-1 overflow-y-auto space-y-4">
              <div className="bg-slate-50 p-3 rounded border border-slate-200 space-y-1">
                <div className="flex justify-between text-xs">
                  <span className="text-slate-500">Party:</span>
                  <strong className="text-slate-900">{activeSnapshot.party_name}</strong>
                </div>
                <div className="flex justify-between text-xs">
                  <span className="text-slate-500">Original Total:</span>
                  <strong className="font-mono text-slate-900">{formatINR(activeSnapshot.total_paise)}</strong>
                </div>
                <div className="flex justify-between text-xs">
                  <span className="text-slate-500">Void Reason:</span>
                  <span className="text-slate-700 italic">{activeSnapshot.deletion_reason}</span>
                </div>
              </div>

              <div>
                <h4 className="font-bold text-xs text-slate-800 mb-2 uppercase tracking-wide">
                  Line Items Captured at Deletion
                </h4>
                <div className="border border-slate-300 rounded overflow-hidden">
                  <table className="w-full text-left border-collapse text-xs">
                    <thead className="bg-slate-100 font-bold text-slate-700">
                      <tr>
                        <th className="p-2">Item</th>
                        <th className="p-2 text-right">Qty</th>
                        <th className="p-2 text-right">Rate</th>
                        <th className="p-2 text-right">Total</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-200">
                      {(activeSnapshot.document_payload?.items || []).map((it: any, i: number) => (
                        <tr key={i}>
                          <td className="p-2 font-medium text-slate-900">{it.product_name}</td>
                          <td className="p-2 text-right font-mono">{it.quantity}</td>
                          <td className="p-2 text-right font-mono">{toRupees(it.unit_rate_paise || 0)}</td>
                          <td className="p-2 text-right font-mono font-bold">{toRupees(it.total_item_paise || 0)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            </div>

            <div className="bg-slate-100 px-5 py-3 border-t border-slate-200 flex justify-end">
              <button
                onClick={() => setActiveSnapshot(null)}
                className="px-4 py-1.5 bg-slate-200 hover:bg-slate-300 text-slate-800 rounded font-semibold text-xs"
              >
                Close
              </button>
            </div>
          </div>
        </div>
      )}

      {/* MODAL: Permanent Purge with Security PIN */}
      {purgeTarget && (
        <div className="fixed inset-0 bg-slate-900/60 backdrop-blur-sm z-50 flex items-center justify-center p-4">
          <div className="bg-white rounded-lg border border-red-300 shadow-2xl w-full max-w-md overflow-hidden">
            <div className="bg-red-600 text-white px-5 py-3 flex items-center justify-between">
              <div className="flex items-center space-x-2">
                <AlertTriangle className="w-5 h-5 text-white" />
                <h3 className="font-bold text-sm">Permanent Purge Warning</h3>
              </div>
              <button onClick={() => setPurgeTarget(null)} className="text-white/80 hover:text-white">
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="p-5 space-y-4">
              <p className="text-slate-700 leading-relaxed text-xs">
                You are about to permanently purge document{' '}
                <strong className="text-red-700 font-mono">{purgeTarget.document_number}</strong> ({purgeTarget.party_name}).
                This will wipe the audit trail from the database. This action CANNOT be undone.
              </p>

              {pinConfigured === false ? (
                <div className="bg-[#FFFBEB] p-3.5 rounded-[6px] border border-amber-200 space-y-2.5">
                  <div className="text-xs font-semibold text-[#B45309]">
                    Approval PIN is not configured yet for this store. Configure a Manager PIN before purging records.
                  </div>
                  <button
                    type="button"
                    onClick={() => {
                      setPurgeTarget(null);
                      router.push('/admin#pin');
                    }}
                    className="w-full min-h-[40px] px-3 py-2 bg-[#2563EB] hover:bg-[#1D4ED8] text-white rounded-[6px] font-semibold text-xs inline-flex items-center justify-center gap-1.5 cursor-pointer"
                  >
                    <Settings className="w-3.5 h-3.5" />
                    <span>Settings &rarr; Security &amp; Approval PINs</span>
                  </button>
                </div>
              ) : (
                <div className="bg-red-50 p-3 rounded border border-red-200">
                  <label className="block text-[11px] font-bold text-red-900 mb-1">
                    Enter Owner Approval PIN to confirm permanent purge:
                  </label>
                  <input
                    type="password"
                    value={purgePin}
                    onChange={(e) => setPurgePin(e.target.value)}
                    placeholder="Approval PIN"
                    className="w-full px-3 py-1.5 bg-white border border-red-300 rounded font-mono font-bold text-center tracking-widest text-sm focus:outline-none focus:ring-2 focus:ring-red-500"
                  />
                </div>
              )}

              <div className="flex items-center justify-end space-x-2 pt-2 border-t border-slate-200">
                <button
                  type="button"
                  onClick={() => setPurgeTarget(null)}
                  className="px-4 py-1.5 border border-slate-300 rounded font-semibold text-slate-700 hover:bg-slate-100"
                >
                  Cancel
                </button>
                <button
                  type="button"
                  disabled={submitting || !purgePin || pinConfigured === false}
                  onClick={handlePermanentPurge}
                  className="px-4 py-1.5 bg-red-600 hover:bg-red-700 text-white rounded font-bold transition-colors disabled:opacity-50"
                >
                  {submitting ? 'Purging...' : 'Permanently Purge'}
                </button>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

export default function RecycleBinPage() {
  return (
    <ModuleErrorBoundary moduleName="Recycle Bin">
      <RecycleBinPageContent />
    </ModuleErrorBoundary>
  );
}
