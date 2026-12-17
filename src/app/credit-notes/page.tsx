'use client';

import { ModuleErrorBoundary } from '@/components/ModuleErrorBoundary';
import React, { useState, useEffect, useCallback } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { RotateCcw, Plus, CheckCircle2, AlertCircle, X, RefreshCw } from 'lucide-react';
import { formatINR, formatDate } from '@/lib/formatters';
import { toPaise } from '@/lib/money';
import { supabase, isSupabaseConfigured } from '@/lib/supabase';
import { useTenantConfig } from '@/context/TenantConfigContext';
import { useMasterData } from '@/context/MasterDataContext';
import { INITIAL_MOCK_STORE } from '@/lib/mock-data';
import { syncAccountingState } from '@/lib/sync-accounting-state';
import EmptyState from '@/components/ui/EmptyState';

interface CreditNoteRow {
  id: string;
  creditNoteNumber: string;
  invoiceNumber: string;
  partyName: string;
  issueDate: string;
  reason: string;
  amountPaise: number;
  remainingPaise: number;
  status: string;
}

function CreditNotesPageContent() {
  const queryClient = useQueryClient();
  const { activeStore } = useTenantConfig();
  const { parties } = useMasterData();
  const activeStoreId = activeStore?.id || INITIAL_MOCK_STORE.id;

  const [creditNotes, setCreditNotes] = useState<CreditNoteRow[]>([]);
  const [taxInvoices, setTaxInvoices] = useState<Array<{ id: string; invoice_number: string; party_id: string }>>([]);
  const [isLoading, setIsLoading] = useState(false);
  const [notice, setNotice] = useState<{ text: string; isError?: boolean } | null>(null);

  const [showCreateModal, setShowCreateModal] = useState(false);
  const [selectedInvoiceId, setSelectedInvoiceId] = useState('');
  const [amountRupees, setAmountRupees] = useState('');
  const [reason, setReason] = useState('');
  const [isSubmitting, setIsSubmitting] = useState(false);

  const loadCreditNotes = useCallback(async () => {
    if (!isSupabaseConfigured() || !supabase) {
      setCreditNotes([]);
      return;
    }
    setIsLoading(true);
    try {
      const [cnRes, invRes] = await Promise.all([
        supabase
          .from('credit_notes')
          .select('id, credit_note_number, issue_date, reason, amount_paise, remaining_balance_paise, status, parties(name), invoices(invoice_number)')
          .eq('store_id', activeStoreId)
          .order('issue_date', { ascending: false }),
        supabase
          .from('invoices')
          .select('id, invoice_number, party_id')
          .eq('store_id', activeStoreId)
          .eq('invoice_type', 'PAKKA_GST')
          .neq('status', 'VOIDED')
          .neq('status', 'CANCELLED')
          .order('invoice_date', { ascending: false })
          .limit(50),
      ]);

      if (!cnRes.error && cnRes.data) {
        setCreditNotes(
          (cnRes.data as any[]).map((r) => ({
            id: r.id,
            creditNoteNumber: r.credit_note_number,
            invoiceNumber: r.invoices?.invoice_number || '—',
            partyName: r.parties?.name || 'Customer',
            issueDate: r.issue_date,
            reason: r.reason || '',
            amountPaise: Number(r.amount_paise || 0),
            remainingPaise: Number(r.remaining_balance_paise || 0),
            status: r.status || 'ISSUED',
          }))
        );
      } else {
        setCreditNotes([]);
      }

      if (!invRes.error && invRes.data) {
        setTaxInvoices(invRes.data as any[]);
        if (invRes.data.length > 0 && !selectedInvoiceId) {
          setSelectedInvoiceId(invRes.data[0].id);
        }
      }
    } catch (err) {
      console.warn('Failed to fetch credit notes:', err);
      setCreditNotes([]);
    } finally {
      setIsLoading(false);
    }
  }, [activeStoreId, selectedInvoiceId]);

  useEffect(() => {
    loadCreditNotes();
  }, [loadCreditNotes]);

  const handleIssueCreditNote = async (e: React.FormEvent) => {
    e.preventDefault();
    const inv = taxInvoices.find((i) => i.id === selectedInvoiceId);
    const amtPaise = toPaise(amountRupees);
    if (!inv || amtPaise <= 0 || !reason.trim()) {
      setNotice({ text: 'Select a valid Tax Invoice, enter a positive credit amount, and specify a reason.', isError: true });
      return;
    }
    if (!isSupabaseConfigured() || !supabase) {
      setNotice({ text: 'Credit Note creation requires live Supabase connection.', isError: true });
      return;
    }

    setIsSubmitting(true);
    try {
      const { data, error } = await supabase.rpc('create_credit_note_atomic', {
        p_payload: {
          store_id: activeStoreId,
          party_id: inv.party_id,
          invoice_id: inv.id,
          reason: reason.trim(),
          amount_paise: amtPaise,
          items: [],
        },
      });
      if (error) throw error;

      setShowCreateModal(false);
      setAmountRupees('');
      setReason('');
      await syncAccountingState(queryClient, activeStoreId, {
        partyId: inv.party_id,
        scope: 'CREDIT_NOTE_ISSUED',
      });
      await loadCreditNotes();
      setNotice({ text: `✓ Credit Note ${data?.credit_note_number || ''} issued and posted atomically.` });
      setTimeout(() => setNotice(null), 4000);
    } catch (err: any) {
      setNotice({ text: err.message || 'Credit Note RPC failed.', isError: true });
    } finally {
      setIsSubmitting(false);
    }
  };

  return (
    <div className="flex-1 bg-[#F8FAFC] p-4 sm:p-6 flex flex-col overflow-y-auto text-xs">
      {notice && (
        <div
          className={`mb-4 px-4 py-2.5 rounded-[6px] border font-semibold flex items-center justify-between ${
            notice.isError
              ? 'bg-[#FEF2F2] border-red-200 text-[#B91C1C]'
              : 'bg-[#ECFDF5] border-emerald-200 text-[#047857]'
          }`}
        >
          <div className="flex items-center space-x-2">
            {notice.isError ? <AlertCircle className="w-4 h-4" /> : <CheckCircle2 className="w-4 h-4" />}
            <span>{notice.text}</span>
          </div>
          <button type="button" onClick={() => setNotice(null)}>
            <X className="w-4 h-4" />
          </button>
        </div>
      )}

      {/* Header */}
      <div className="bg-white border border-[#E2E8F0] rounded-[6px] p-4 mb-4 flex flex-wrap justify-between items-center gap-4">
        <div>
          <div className="flex items-center space-x-2">
            <RotateCcw className="w-5 h-5 text-[#2563EB]" />
            <h1 className="text-base font-semibold text-[#0F172A]">Credit Notes &amp; Return Refunds</h1>
          </div>
          <p className="text-[#475569] mt-1">
            Issue GST credits for returned goods or rate adjustments directly via create_credit_note_atomic.
          </p>
        </div>

        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={loadCreditNotes}
            className="h-10 w-10 rounded-[6px] border border-[#E2E8F0] bg-white hover:bg-[#F1F5F9] inline-flex items-center justify-center text-[#475569] cursor-pointer"
          >
            <RefreshCw className={`w-4 h-4 ${isLoading ? 'animate-spin text-[#2563EB]' : ''}`} />
          </button>
          <button
            type="button"
            onClick={() => setShowCreateModal(true)}
            className="h-10 bg-[#2563EB] hover:bg-[#1D4ED8] text-white px-4 rounded-[6px] font-semibold flex items-center space-x-1.5 transition-colors cursor-pointer"
          >
            <Plus className="w-4 h-4" />
            <span>Issue Credit Note</span>
          </button>
        </div>
      </div>

      {/* Credit Notes Table */}
      <div className="bg-white border border-[#E2E8F0] rounded-[6px] overflow-hidden">
        {creditNotes.length === 0 ? (
          <div className="p-6">
            <EmptyState
              variant="empty"
              title="No Credit Notes issued yet"
              description="Issue a Credit Note against a statutory Tax Invoice to reverse GST and adjust party balance atomically."
              actionLabel="Issue Credit Note"
              onAction={() => setShowCreateModal(true)}
            />
          </div>
        ) : (
          <table className="w-full text-left border-collapse text-xs">
            <thead>
              <tr className="bg-[#F8FAFC] border-b border-[#E2E8F0] text-[11px] font-semibold text-[#475569]">
                <th className="py-2.5 px-4 w-32">Note #</th>
                <th className="py-2.5 px-4 w-32">Issue Date</th>
                <th className="py-2.5 px-4 w-32">Ref Invoice #</th>
                <th className="py-2.5 px-4">Customer Name</th>
                <th className="py-2.5 px-4">Reason</th>
                <th className="py-2.5 px-4 w-32 text-right tabular-nums">Credit (₹)</th>
                <th className="py-2.5 px-4 w-32 text-right tabular-nums">Remaining (₹)</th>
                <th className="py-2.5 px-4 w-28 text-center">Status</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#E2E8F0]">
              {creditNotes.map((cn) => (
                <tr key={cn.id} className="h-[44px] hover:bg-[#F1F5F9] transition-colors">
                  <td className="py-2 px-4 font-mono font-semibold text-[#0F172A]">{cn.creditNoteNumber}</td>
                  <td className="py-2 px-4 font-mono text-[#475569]">{formatDate(cn.issueDate)}</td>
                  <td className="py-2 px-4 font-mono text-[#475569]">{cn.invoiceNumber}</td>
                  <td className="py-2 px-4 font-semibold text-[#0F172A]">{cn.partyName}</td>
                  <td className="py-2 px-4 text-[#475569]">{cn.reason}</td>
                  <td className="py-2 px-4 text-right font-mono font-bold text-[#0F172A] tabular-nums">
                    {formatINR(cn.amountPaise)}
                  </td>
                  <td className="py-2 px-4 text-right font-mono font-semibold text-[#B45309] tabular-nums">
                    {formatINR(cn.remainingPaise)}
                  </td>
                  <td className="py-2 px-4 text-center">
                    <span
                      className={`px-2 py-0.5 rounded-full text-[11px] font-semibold ${
                        cn.status === 'APPLIED' ? 'mas-pill-paid' : 'mas-pill-partial'
                      }`}
                    >
                      {cn.status}
                    </span>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>

      {/* Create Credit Note Modal */}
      {showCreateModal && (
        <div className="fixed inset-0 z-50 bg-[#0F172A]/45 backdrop-blur-sm flex items-center justify-center p-4">
          <form onSubmit={handleIssueCreditNote} className="bg-white border border-[#E2E8F0] rounded-[6px] w-full max-w-md overflow-hidden">
            <div className="px-4 py-3 border-b border-[#E2E8F0] flex items-center justify-between">
              <h3 className="font-semibold text-sm text-[#0F172A]">Issue Statutory Credit Note</h3>
              <button type="button" onClick={() => setShowCreateModal(false)}>
                <X className="w-4 h-4 text-[#64748B]" />
              </button>
            </div>
            <div className="p-4 space-y-3">
              <div>
                <label className="block mas-label mb-1">Tax Invoice Reference *</label>
                <select
                  value={selectedInvoiceId}
                  onChange={(e) => setSelectedInvoiceId(e.target.value)}
                  className="w-full h-10 px-3 bg-white border border-[#E2E8F0] rounded-[6px] text-xs mas-focus-ring"
                  required
                >
                  {taxInvoices.length === 0 && <option value="">No Tax Invoices found</option>}
                  {taxInvoices.map((inv) => {
                    const pName = parties.find((p) => p.id === inv.party_id)?.name || '';
                    return (
                      <option key={inv.id} value={inv.id}>
                        {inv.invoice_number} {pName ? `— ${pName}` : ''}
                      </option>
                    );
                  })}
                </select>
              </div>
              <div>
                <label className="block mas-label mb-1">Credit Amount (₹) *</label>
                <input
                  type="number"
                  step="any"
                  min="0.01"
                  value={amountRupees}
                  onChange={(e) => setAmountRupees(e.target.value)}
                  placeholder="0.00"
                  className="w-full h-10 px-3 bg-white border border-[#E2E8F0] rounded-[6px] text-xs font-mono text-right mas-focus-ring"
                  required
                />
              </div>
              <div>
                <label className="block mas-label mb-1">Return / Adjustment Reason *</label>
                <input
                  type="text"
                  value={reason}
                  onChange={(e) => setReason(e.target.value)}
                  placeholder="e.g. Damaged material returned / Rate difference"
                  className="w-full h-10 px-3 bg-white border border-[#E2E8F0] rounded-[6px] text-xs mas-focus-ring"
                  required
                />
              </div>
            </div>
            <div className="px-4 py-3 bg-[#F8FAFC] border-t border-[#E2E8F0] flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setShowCreateModal(false)}
                className="h-10 px-4 border border-[#E2E8F0] bg-white rounded-[6px] text-xs font-semibold cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={isSubmitting || taxInvoices.length === 0}
                className="h-10 px-4 bg-[#2563EB] hover:bg-[#1D4ED8] text-white rounded-[6px] text-xs font-semibold disabled:opacity-50 cursor-pointer"
              >
                {isSubmitting ? 'Posting...' : 'Issue Credit Note'}
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
}

export default function CreditNotesPage() {
  return (
    <ModuleErrorBoundary moduleName="Credit Notes">
      <CreditNotesPageContent />
    </ModuleErrorBoundary>
  );
}
