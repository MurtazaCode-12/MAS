'use client';

import { ModuleErrorBoundary } from '@/components/ModuleErrorBoundary';
import React, { useState, useEffect } from 'react';
import { 
  FileText, 
  Plus, 
  CheckCircle2, 
  AlertCircle, 
  Search, 
  User, 
  ArrowUpRight,
  Clock,
  XCircle
} from 'lucide-react';
import { getCachedParties, CachedParty } from '@/lib/offline-store';
import { supabase, isSupabaseConfigured } from '@/lib/supabase';
import { INITIAL_MOCK_STORE } from '@/lib/mock-data';
import { formatINR, toRupees, toPaise } from '@/lib/money';
import { useTenantConfig } from '@/context/TenantConfigContext';
import SkeletonLoader from '@/components/ui/SkeletonLoader';
import EmptyState from '@/components/ui/EmptyState';
import ActiveFilterChips from '@/components/ui/ActiveFilterChips';

interface DebitNote {
  id: string;
  debit_note_number: string;
  issue_date: string;
  party_name: string;
  party_id: string;
  invoice_number?: string;
  reason: string;
  amount_paise: number;
  status: 'ISSUED' | 'SETTLED' | 'VOIDED';
  created_at: string;
}

function DebitNotesPageContent() {
  const { activeStore } = useTenantConfig();
  const activeStoreId = activeStore?.id || INITIAL_MOCK_STORE.id;
  const [debitNotes, setDebitNotes] = useState<DebitNote[]>([]);
  const [parties, setParties] = useState<CachedParty[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [searchQuery, setSearchQuery] = useState('');
  const [notice, setNotice] = useState<{ type: 'success' | 'error'; message: string } | null>(null);

  // Modal State
  const [showCreateModal, setShowCreateModal] = useState(false);
  const [selectedPartyId, setSelectedPartyId] = useState('');
  const [invoiceNumber, setInvoiceNumber] = useState('');
  const [reason, setReason] = useState('');
  const [amountRupees, setAmountRupees] = useState('');

  useEffect(() => {
    loadData();
  }, []);

  async function loadData() {
    setIsLoading(true);
    try {
      const cachedParts = await getCachedParties();
      setParties(cachedParts);
      if (cachedParts.length > 0 && !selectedPartyId) {
        setSelectedPartyId(cachedParts[0].id);
      }

      if (isSupabaseConfigured() && supabase) {
        const { data, error } = await supabase
          .from('debit_notes')
          .select(`
            *,
            parties(name),
            invoices(invoice_number)
          `)
          .eq('store_id', activeStoreId)
          .order('issue_date', { ascending: false });

        if (!error && data) {
          const mapped: DebitNote[] = data.map((row: any) => ({
            id: row.id,
            debit_note_number: row.debit_note_number,
            issue_date: row.issue_date,
            party_name: row.parties?.name || 'Customer',
            party_id: row.party_id,
            invoice_number: row.invoices?.invoice_number,
            reason: row.reason,
            amount_paise: Number(row.amount_paise || 0),
            status: row.status,
            created_at: row.created_at,
          }));
          setDebitNotes(mapped);
        }
      }
    } catch (err: any) {
      console.warn('Error loading debit notes:', err);
    } finally {
      setIsLoading(false);
    }
  }

  const handleCreateDebitNote = async () => {
    const amtPaise = toPaise(amountRupees);
    if (!selectedPartyId || amtPaise <= 0 || !reason.trim()) {
      setNotice({ type: 'error', message: 'Please select customer, enter valid amount, and provide reason.' });
      return;
    }

    // Zero-Trust Audit Control: Direct browser inserts/updates on debit_notes & parties.current_balance_paise
    // are revoked at PostgreSQL RLS layer to guarantee double-entry ledger integrity.
    setNotice({
      type: 'error',
      message:
        'Direct Debit Note table writes are blocked for ledger integrity. Use Tax Invoice / Sales Order or atomic Credit Note / Purchase Bill RPC workflows.',
    });
    setShowCreateModal(false);
  };

  const filteredNotes = debitNotes.filter((dn) => {
    const q = searchQuery.toLowerCase();
    return (
      dn.debit_note_number.toLowerCase().includes(q) ||
      dn.party_name.toLowerCase().includes(q) ||
      dn.reason.toLowerCase().includes(q) ||
      (dn.invoice_number && dn.invoice_number.toLowerCase().includes(q))
    );
  });

  return (
    <div className="flex-1 bg-slate-50 p-6 flex flex-col overflow-y-auto text-xs">
      {notice && (
        <div
          className={`mb-4 p-3 rounded-lg border font-semibold flex items-center justify-between shadow-sm ${
            notice.type === 'success'
              ? 'bg-emerald-100 border-emerald-300 text-emerald-900'
              : 'bg-red-100 border-red-300 text-red-900'
          }`}
        >
          <div className="flex items-center space-x-2">
            {notice.type === 'success' ? (
              <CheckCircle2 className="w-4 h-4 text-emerald-600" />
            ) : (
              <AlertCircle className="w-4 h-4 text-red-600" />
            )}
            <span>{notice.message}</span>
          </div>
          <button onClick={() => setNotice(null)} className="font-bold text-base hover:opacity-75">
            &times;
          </button>
        </div>
      )}

      {/* Header */}
      <div className="bg-white border border-slate-300 rounded-lg p-4 mb-4 shadow-flat-sm flex flex-wrap justify-between items-center gap-4">
        <div>
          <div className="flex items-center space-x-2">
            <ArrowUpRight className="w-5 h-5 text-amber-600" />
            <h1 className="text-base font-bold text-slate-900">Debit Notes & Rate Difference Claims</h1>
          </div>
          <p className="text-slate-500 mt-1">
            Issue debit adjustments for rate revisions, short-supply recoveries, or supplemental charges against customers.
          </p>
        </div>

        <button
          onClick={() => setShowCreateModal(true)}
          className="bg-amber-600 hover:bg-amber-700 text-white px-3 py-1.5 rounded font-semibold flex items-center space-x-1.5 shadow-sm transition-colors"
        >
          <Plus className="w-4 h-4" />
          <span>+ Issue Debit Note</span>
        </button>
      </div>

      {/* Search Bar */}
      <div className="bg-white border border-slate-300 rounded-lg p-3 mb-4 shadow-flat-sm flex justify-between items-center">
        <div className="relative w-80">
          <Search className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 top-2.5" />
          <input
            type="text"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder="Search debit note #, customer, reason..."
            className="w-full pl-8 pr-3 py-1.5 bg-slate-50 border border-slate-300 rounded text-xs focus:bg-white focus:border-amber-600 focus:outline-none"
          />
        </div>
        <span className="font-mono text-slate-500 font-semibold">{filteredNotes.length} Debit Notes</span>
      </div>

      <ActiveFilterChips
        className="mb-3"
        chips={
          searchQuery.trim()
            ? [{ key: 'search', label: 'Search', value: searchQuery.trim(), onRemove: () => setSearchQuery('') }]
            : []
        }
        onClearAll={() => setSearchQuery('')}
        summaryText={`${filteredNotes.length} matching`}
      />

      {/* Master Grid */}
      {isLoading ? (
        <SkeletonLoader variant="table" rows={6} columns={7} />
      ) : filteredNotes.length === 0 ? (
        <EmptyState
          variant={searchQuery.trim() ? 'filtered' : 'empty'}
          title={searchQuery.trim() ? 'No debit notes match your search' : 'No debit notes issued yet'}
          description={
            searchQuery.trim()
              ? 'Adjust or clear your search query to view debit notes.'
              : 'Click "+ Issue Debit Note" to record rate adjustments or recoveries.'
          }
          onClearFilters={() => setSearchQuery('')}
          actionLabel="+ Issue Debit Note"
          onAction={() => setShowCreateModal(true)}
        />
      ) : (
      <div className="bg-white border border-[#E2E8F0] rounded-xl overflow-hidden shadow-[0_1px_3px_rgba(15,23,42,0.04)] flex-1">
        <table className="w-full text-left border-collapse">
          <thead>
            <tr className="bg-slate-50 border-b border-[#E2E8F0] text-[#475569] text-[12px] lg:text-[13px] font-semibold">
              <th className="py-2.5 px-3 w-10 text-center">#</th>
              <th className="py-2.5 px-3">Debit Note #</th>
              <th className="py-2.5 px-3">Date</th>
              <th className="py-2.5 px-4">Customer Details</th>
              <th className="py-2.5 px-3">Ref Invoice</th>
              <th className="py-2.5 px-4">Reason / Particulars</th>
              <th className="py-2.5 px-3 text-center">Status</th>
              <th className="py-2.5 px-4 text-right">Debit Amount</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-200 text-xs">
            {filteredNotes.map((dn, idx) => (
                <tr key={dn.id} className="hover:bg-slate-50 transition-colors">
                  <td className="py-3 px-3 text-center text-slate-400 font-mono">{idx + 1}</td>
                  <td className="py-3 px-3 font-mono font-bold text-amber-700">{dn.debit_note_number}</td>
                  <td className="py-3 px-3 font-mono text-slate-600">{dn.issue_date}</td>
                  <td className="py-3 px-4 font-bold text-slate-900">{dn.party_name}</td>
                  <td className="py-3 px-3 font-mono text-slate-600">{dn.invoice_number || 'Direct Ledger'}</td>
                  <td className="py-3 px-4 text-slate-700">{dn.reason}</td>
                  <td className="py-3 px-3 text-center">
                    <span className="bg-amber-100 text-amber-800 px-2 py-0.5 rounded text-[10px] font-bold">
                      {dn.status}
                    </span>
                  </td>
                  <td className="py-3 px-4 text-right font-mono font-bold text-slate-900">
                    +{formatINR(dn.amount_paise)}
                  </td>
                </tr>
              ))}
          </tbody>
        </table>
      </div>
      )}

      {/* Create Modal */}
      {showCreateModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/60 backdrop-blur-sm p-4">
          <div className="bg-white rounded-lg shadow-2xl border border-slate-300 w-full max-w-lg overflow-hidden flex flex-col">
            <div className="bg-slate-800 text-white px-4 py-3 flex items-center justify-between">
              <div className="flex items-center space-x-2">
                <ArrowUpRight className="w-4 h-4 text-amber-400" />
                <span className="font-bold text-sm">Issue Debit Note (Customer Debit)</span>
              </div>
              <button onClick={() => setShowCreateModal(false)} className="text-slate-400 hover:text-white p-1">
                <XCircle className="w-5 h-5" />
              </button>
            </div>

            <div className="p-4 space-y-3">
              <div>
                <label className="block text-[11px] font-bold text-slate-700 mb-1">Customer / Party</label>
                <select
                  value={selectedPartyId}
                  onChange={(e) => setSelectedPartyId(e.target.value)}
                  className="w-full bg-slate-50 border border-slate-300 rounded px-2.5 py-1.5 font-semibold text-xs"
                >
                  {parties.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.name} - Bal: {formatINR(p.current_balance_paise)}
                    </option>
                  ))}
                </select>
              </div>

              <div>
                <label className="block text-[11px] font-bold text-slate-700 mb-1">Original Invoice # (Optional)</label>
                <input
                  type="text"
                  value={invoiceNumber}
                  onChange={(e) => setInvoiceNumber(e.target.value)}
                  placeholder="e.g. INV-2026-1042"
                  className="w-full bg-slate-50 border border-slate-300 rounded px-2.5 py-1.5 font-mono text-xs"
                />
              </div>

              <div>
                <label className="block text-[11px] font-bold text-slate-700 mb-1">Debit Amount (₹)</label>
                <input
                  type="number"
                  step="any"
                  value={amountRupees}
                  onChange={(e) => setAmountRupees(e.target.value)}
                  placeholder="Enter debit charge amount"
                  className="w-full bg-slate-50 border border-slate-300 rounded px-2.5 py-1.5 font-mono font-bold text-xs"
                />
              </div>

              <div>
                <label className="block text-[11px] font-bold text-slate-700 mb-1">Reason / Particulars</label>
                <textarea
                  value={reason}
                  onChange={(e) => setReason(e.target.value)}
                  placeholder="e.g. Rate difference claim: agreed ₹95 instead of billed ₹85 per box"
                  rows={3}
                  className="w-full bg-slate-50 border border-slate-300 rounded px-2.5 py-1.5 text-xs"
                />
              </div>
            </div>

            <div className="bg-slate-100 border-t border-slate-300 px-4 py-2.5 flex justify-end space-x-2">
              <button
                type="button"
                onClick={() => setShowCreateModal(false)}
                className="px-3 py-1.5 bg-white border border-slate-300 text-slate-700 hover:bg-slate-100 rounded font-semibold text-xs"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={handleCreateDebitNote}
                className="px-4 py-1.5 bg-amber-600 hover:bg-amber-700 text-white font-bold rounded text-xs shadow-sm"
              >
                Confirm & Debit Ledger
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

export default function DebitNotesPage() {
  return (
    <ModuleErrorBoundary moduleName="Debit Notes">
      <DebitNotesPageContent />
    </ModuleErrorBoundary>
  );
}
