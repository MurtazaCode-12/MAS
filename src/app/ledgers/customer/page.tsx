'use client';

import React, { Suspense, useEffect, useMemo, useState } from 'react';
import { useRouter, useSearchParams } from 'next/navigation';
import { useQuery } from '@tanstack/react-query';
import {
  BookOpen,
  Calendar,
  ExternalLink,
  MessageCircle,
  Printer,
  RefreshCw,
  Search,
  UserCheck,
} from 'lucide-react';
import { supabase, isSupabaseConfigured } from '@/lib/supabase';
import { useTenantConfig } from '@/context/TenantConfigContext';
import { INITIAL_MOCK_STORE } from '@/lib/mock-data';
import { formatINR } from '@/lib/money';
import { formatUserError } from '@/lib/format-user-error';
import {
  cacheServerInvoicesForOffline,
  cacheServerPaymentsForOffline,
  getCachedParties,
  getOfflineLedgerDataset,
  isNetworkOfflineError,
  mergePendingOfflineInvoicesForLedger,
  type CachedParty,
} from '@/lib/offline-store';
import {
  computeCustomerLedgerStatement,
  type LedgerInvoiceInput,
  type LedgerPartyInput,
  type LedgerPaymentInput,
} from '@/lib/ledger-utils';
import { printCustomerLedgerStatement } from '@/lib/print-dispatcher';
import { generatePartyStatementPdfBlob } from '@/lib/pdf-blob-generator';
import { sendDocumentOnWhatsApp } from '@/lib/whatsapp-share';
import { sanitizeWhatsAppNumber } from '@/lib/followup-message';
import { ModuleErrorBoundary } from '@/components/ModuleErrorBoundary';
import SkeletonLoader from '@/components/ui/SkeletonLoader';

function getTodayISO(): string {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

function getFyStartISO(): string {
  const d = new Date();
  const y = d.getMonth() >= 3 ? d.getFullYear() : d.getFullYear() - 1;
  return `${y}-04-01`;
}

function CustomerLedgerContent() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const { activeStore } = useTenantConfig();
  const storeId = activeStore?.id || INITIAL_MOCK_STORE.id;

  const [selectedPartyId, setSelectedPartyId] = useState<string>(() => searchParams.get('partyId') || '');
  const [partySearch, setPartySearch] = useState('');
  const [fromDate, setFromDate] = useState<string>('');
  const [toDate, setToDate] = useState<string>('');
  const [voucherScope, setVoucherScope] = useState<'ALL' | 'PAKKA_GST' | 'KACCHA_ESTIMATE'>('ALL');
  const [actionBanner, setActionBanner] = useState<{ type: 'success' | 'error'; message: string } | null>(null);
  const [isSendingWa, setIsSendingWa] = useState(false);

  const showBanner = (message: string, type: 'success' | 'error' = 'success') => {
    setActionBanner({ message, type });
    setTimeout(() => setActionBanner(null), 4500);
  };

  useEffect(() => {
    const paramParty = searchParams.get('partyId');
    if (paramParty) setSelectedPartyId(paramParty);
  }, [searchParams]);

  const {
    data: ledgerDataset,
    isLoading,
    error: fetchError,
    refetch,
  } = useQuery({
    queryKey: ['ledger-customer-dataset', storeId],
    queryFn: async (): Promise<{
      parties: LedgerPartyInput[];
      rawParties: CachedParty[];
      invoices: LedgerInvoiceInput[];
      payments: LedgerPaymentInput[];
    }> => {
      const cachedParties = await getCachedParties();
      const isOfflineNow = typeof navigator !== 'undefined' && !navigator.onLine;
      if (isOfflineNow || !isSupabaseConfigured() || !supabase) {
        const offlineDs = await getOfflineLedgerDataset(storeId);
        return {
          parties: offlineDs.parties as LedgerPartyInput[],
          rawParties: offlineDs.rawParties,
          invoices: offlineDs.invoices as LedgerInvoiceInput[],
          payments: offlineDs.payments as LedgerPaymentInput[],
        };
      }

      try {
        const [partiesRes, invoicesRes, paymentsRes] = await Promise.all([
          supabase
            .from('parties')
            .select('id, name, code, ac_code, phone, whatsapp_no, area_id, area_name, district_name, salesperson_id, salesperson_name, opening_balance_paise, current_balance_paise')
            .eq('store_id', storeId)
            .eq('is_active', true)
            .is('deleted_at', null)
            .order('name', { ascending: true }),
          supabase
            .from('invoices')
            .select('id, invoice_number, invoice_type, invoice_date, due_date, party_id, total_paise, paid_amount_paise, balance_amount_paise, payment_status, status, is_converted, converted_invoice_id, salesperson_id, salesperson_name, created_at, idempotency_key')
            .eq('store_id', storeId)
            .neq('status', 'VOIDED')
            .neq('status', 'CANCELLED')
            .or('is_converted.is.null,is_converted.eq.false')
            .order('invoice_date', { ascending: true })
            .order('created_at', { ascending: true }),
          supabase
            .from('bill_payments')
            .select('id, invoice_id, party_id, payment_number, payment_date, amount_paise, payment_mode, reference_number, notes, created_at')
            .eq('store_id', storeId)
            .order('payment_date', { ascending: true }),
        ]);

        if (partiesRes.error) throw partiesRes.error;
        if (invoicesRes.error) throw invoicesRes.error;
        if (paymentsRes.error) throw paymentsRes.error;

        const dbParties = (partiesRes.data || []) as LedgerPartyInput[];
        const dbInvoices = (invoicesRes.data || []) as LedgerInvoiceInput[];
        const dbPayments = (paymentsRes.data || []) as LedgerPaymentInput[];

        void cacheServerInvoicesForOffline(storeId, dbInvoices);
        void cacheServerPaymentsForOffline(storeId, dbPayments);

        const mergedInvoices = (await mergePendingOfflineInvoicesForLedger(
          storeId,
          dbInvoices
        )) as LedgerInvoiceInput[];

        const cachedById = new Map(cachedParties.map((cp) => [cp.id, cp]));
        const mergedRawParties: CachedParty[] = dbParties.map((dp) => ({
          ...(cachedById.get(dp.id) || {}),
          ...(dp as any),
        }));

        return {
          parties: dbParties,
          rawParties: mergedRawParties,
          invoices: mergedInvoices,
          payments: dbPayments,
        };
      } catch (err) {
        if (isNetworkOfflineError(err) || (typeof navigator !== 'undefined' && !navigator.onLine)) {
          const offlineDs = await getOfflineLedgerDataset(storeId);
          return {
            parties: offlineDs.parties as LedgerPartyInput[],
            rawParties: offlineDs.rawParties,
            invoices: offlineDs.invoices as LedgerInvoiceInput[],
            payments: offlineDs.payments as LedgerPaymentInput[],
          };
        }
        throw err;
      }
    },
    staleTime: 30_000,
  });

  const parties = useMemo(() => ledgerDataset?.parties || [], [ledgerDataset?.parties]);
  const filteredParties = useMemo(() => {
    const q = partySearch.trim().toLowerCase();
    const list = !q
      ? parties
      : parties.filter(
          (p) =>
            p.name.toLowerCase().includes(q) ||
            (p.area_name || '').toLowerCase().includes(q) ||
            (p.phone || '').toLowerCase().includes(q) ||
            (p.whatsapp_no || '').toLowerCase().includes(q)
        );
    return list;
  }, [parties, partySearch]);

  useEffect(() => {
    if (!selectedPartyId && filteredParties.length > 0) {
      const nonCounter = filteredParties.find((p) => !p.name.toLowerCase().includes('counter cash'));
      setSelectedPartyId((nonCounter || filteredParties[0]).id);
    }
  }, [filteredParties, selectedPartyId]);

  const selectedParty = useMemo(
    () => parties.find((p) => p.id === selectedPartyId) || null,
    [parties, selectedPartyId]
  );

  const scopedInvoices = useMemo(() => {
    const all = ledgerDataset?.invoices || [];
    if (voucherScope === 'ALL') return all;
    return all.filter((i) => i.invoice_type === voucherScope);
  }, [ledgerDataset?.invoices, voucherScope]);

  const statement = useMemo(() => {
    return computeCustomerLedgerStatement({
      party: selectedParty,
      invoices: scopedInvoices,
      payments: ledgerDataset?.payments || [],
      fromDate: fromDate || undefined,
      toDate: toDate || undefined,
    });
  }, [selectedParty, scopedInvoices, ledgerDataset?.payments, fromDate, toDate]);

  const handlePrintStatement = async () => {
    if (!selectedParty) return;
    const storeAddress =
      activeStore?.full_address ||
      [INITIAL_MOCK_STORE.address_line1, INITIAL_MOCK_STORE.city, INITIAL_MOCK_STORE.state, INITIAL_MOCK_STORE.pincode]
        .filter(Boolean)
        .join(', ');
    const res = await printCustomerLedgerStatement(
      {
        store: {
          name: activeStore?.trade_name || activeStore?.name || INITIAL_MOCK_STORE.name,
          legalName: activeStore?.legal_name || undefined,
          address: storeAddress,
          phone: activeStore?.phone || INITIAL_MOCK_STORE.phone,
          gstin: activeStore?.gstin || INITIAL_MOCK_STORE.gstin,
          stateName: activeStore?.state || INITIAL_MOCK_STORE.state,
          stateCode: activeStore?.state_code || undefined,
        },
        partyName: selectedParty.name,
        partyAcCode: selectedParty.ac_code || selectedParty.code || undefined,
        partyPhone: selectedParty.whatsapp_no || selectedParty.phone || undefined,
        scopeLabel:
          voucherScope === 'PAKKA_GST'
            ? 'Customer Ledger — Tax Invoices'
            : voucherScope === 'KACCHA_ESTIMATE'
            ? 'Customer Ledger — Estimate Memos'
            : 'Customer Ledger Statement',
        fromDate: fromDate || 'Opening',
        toDate: toDate || getTodayISO(),
        openingBalancePaise: statement.openingBalancePaise,
        closingBalancePaise: statement.closingBalancePaise,
        totalDebitsPaise: statement.totalDebitsPaise,
        totalCreditsPaise: statement.totalCreditsPaise,
        entries: statement.rows.map((r) => ({
          transaction_date: r.date,
          document_number: r.docNumber,
          document_type: r.voucherType,
          description: r.particulars,
          debit_paise: r.debitPaise,
          credit_paise: r.creditPaise,
          running_balance_paise: r.runningBalancePaise,
        })),
        pendingBills: [],
      },
      { format: 'A4' }
    );
    if (!res.ok) {
      showBanner(res.error || 'Could not print customer statement.', 'error');
    }
  };

  const handleWhatsAppStatement = async () => {
    if (!selectedParty) return;
    const rawPhone = selectedParty.whatsapp_no || selectedParty.phone || '';
    const cleanPhone = sanitizeWhatsAppNumber(rawPhone);
    if (!cleanPhone) {
      showBanner(`Add a valid WhatsApp / Mobile number for ${selectedParty.name} before sending.`, 'error');
      return;
    }

    setIsSendingWa(true);
    try {
      const rawParty = ledgerDataset?.rawParties.find((rp) => rp.id === selectedParty.id) || selectedParty;
      const pdfBlob = generatePartyStatementPdfBlob(
        rawParty as CachedParty,
        activeStore,
        [],
        statement.rows.map((r) => ({
          transaction_date: r.date,
          document_number: r.docNumber,
          document_type: r.voucherType,
          description: r.particulars,
          debit_paise: r.debitPaise,
          credit_paise: r.creditPaise,
          running_balance_paise: r.runningBalancePaise,
        })),
        {
          scopeLabel: 'Customer Ledger Statement',
          fromDate: fromDate || 'Opening',
          toDate: toDate || getTodayISO(),
          openingBalancePaise: statement.openingBalancePaise,
          closingBalancePaise: statement.closingBalancePaise,
          totalDebitsPaise: statement.totalDebitsPaise,
          totalCreditsPaise: statement.totalCreditsPaise,
        }
      );

      const res = await sendDocumentOnWhatsApp({
        storeId,
        storeName: activeStore?.trade_name || activeStore?.name || INITIAL_MOCK_STORE.name,
        partyId: selectedParty.id,
        partyName: selectedParty.name,
        phone: cleanPhone,
        docType: 'STATEMENT',
        docId: `${selectedParty.id}-${fromDate || 'all'}-${toDate || 'now'}`,
        docNumber: `LEDGER-${selectedParty.name.slice(0, 16)}`,
        amountFormatted: `${formatINR(Math.abs(statement.closingBalancePaise))} ${statement.closingBalancePaise < 0 ? 'Cr' : 'Dr'}`,
        pdfBlob,
        summaryLines: [
          `Period: ${fromDate || 'Opening'} to ${toDate || getTodayISO()}`,
          `Opening Balance: ${formatINR(Math.abs(statement.openingBalancePaise))} ${statement.openingBalancePaise < 0 ? 'Cr' : 'Dr'}`,
          `Closing Balance: ${formatINR(Math.abs(statement.closingBalancePaise))} ${statement.closingBalancePaise < 0 ? 'Cr' : 'Dr'}`,
        ],
      });

      if (res.offline || res.popupBlocked || !res.opened) {
        showBanner(
          res.error || 'PDF downloaded. Please attach it to WhatsApp manually if popup or upload was blocked.',
          res.ok ? 'success' : 'error'
        );
      } else {
        showBanner(`Ledger PDF ready and opened in WhatsApp for ${selectedParty.name}.`);
      }
    } catch (err) {
      showBanner(formatUserError(err).message, 'error');
    } finally {
      setIsSendingWa(false);
    }
  };

  return (
    <div className="w-full min-h-[calc(100vh-56px)] bg-[#F8FAFC] text-[#0F172A] px-4 lg:px-6 py-4 space-y-4">
      {/* Header Row */}
      <div className="bg-white border border-[#E2E8F0] rounded-[8px] px-4 py-3 flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-3 min-w-0">
          <div className="w-10 h-10 rounded-[6px] bg-[#EFF6FF] border border-blue-200 flex items-center justify-center shrink-0">
            <BookOpen className="w-5 h-5 text-[#2563EB]" />
          </div>
          <div className="min-w-0">
            <h1 className="text-[18px] font-bold text-[#0F172A] tracking-tight truncate">
              Customer Ledger
            </h1>
            <p className="text-[12px] text-[#64748B]">
              Opening Balance, Debits, Credits &amp; Running Balance (converted Estimate Memos excluded)
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => void refetch()}
            className="h-10 px-3 bg-white hover:bg-[#F1F5F9] border border-[#E2E8F0] rounded-[6px] text-xs font-semibold text-[#475569] inline-flex items-center gap-1.5 cursor-pointer"
          >
            <RefreshCw className="w-3.5 h-3.5" />
            <span>Refresh</span>
          </button>
          <button
            type="button"
            disabled={!selectedParty}
            onClick={() => void handlePrintStatement()}
            className="h-10 px-3.5 bg-white hover:bg-[#F1F5F9] border border-[#E2E8F0] rounded-[6px] text-xs font-semibold text-[#0F172A] inline-flex items-center gap-1.5 disabled:opacity-50 cursor-pointer"
          >
            <Printer className="w-3.5 h-3.5 text-[#2563EB]" />
            <span>Print Statement</span>
          </button>
          <button
            type="button"
            disabled={!selectedParty || isSendingWa}
            onClick={() => void handleWhatsAppStatement()}
            className="h-10 px-4 bg-[#047857] hover:bg-emerald-800 text-white rounded-[6px] text-xs font-semibold inline-flex items-center gap-1.5 disabled:opacity-50 cursor-pointer"
          >
            <MessageCircle className="w-3.5 h-3.5" />
            <span>{isSendingWa ? 'Sending...' : 'WhatsApp PDF'}</span>
          </button>
        </div>
      </div>

      {actionBanner && (
        <div
          className={`px-4 py-2.5 rounded-[6px] border text-xs font-medium ${
            actionBanner.type === 'error'
              ? 'bg-[#FEF2F2] border-red-200 text-[#B91C1C]'
              : 'bg-[#ECFDF5] border-emerald-200 text-[#047857]'
          }`}
        >
          {actionBanner.message}
        </div>
      )}

      {fetchError && (
        <div className="px-4 py-2.5 rounded-[6px] border bg-[#FEF2F2] border-red-200 text-[#B91C1C] text-xs font-medium">
          {formatUserError(fetchError).message}
        </div>
      )}

      {/* Filter Toolbar */}
      <div className="bg-white border border-[#E2E8F0] rounded-[8px] p-3.5 grid grid-cols-1 md:grid-cols-12 gap-3 items-end">
        <div className="md:col-span-3 space-y-1">
          <label className="block text-[11px] font-semibold uppercase tracking-wider text-[#64748B]">
            Filter Customers
          </label>
          <div className="relative">
            <Search className="w-4 h-4 text-[#64748B] absolute left-3 top-3" />
            <input
              type="text"
              value={partySearch}
              onChange={(e) => setPartySearch(e.target.value)}
              placeholder="Search name, area or mobile..."
              className="w-full h-[42px] pl-9 pr-3 bg-white border border-[#E2E8F0] rounded-[6px] text-sm text-[#0F172A] mas-focus-ring"
            />
          </div>
        </div>

        <div className="md:col-span-4 space-y-1">
          <label className="block text-[11px] font-semibold uppercase tracking-wider text-[#64748B]">
            Select Customer ({filteredParties.length})
          </label>
          <select
            value={selectedPartyId}
            onChange={(e) => setSelectedPartyId(e.target.value)}
            className="w-full h-[42px] px-3 bg-white border border-[#E2E8F0] rounded-[6px] text-sm font-semibold text-[#0F172A] mas-focus-ring cursor-pointer"
          >
            <option value="">Select customer...</option>
            {filteredParties.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}
                {p.area_name ? ` — ${p.area_name}` : ''}
                {typeof p.current_balance_paise === 'number' && p.current_balance_paise !== 0
                  ? ` (${formatINR(Math.abs(p.current_balance_paise))} ${p.current_balance_paise < 0 ? 'Cr' : 'Dr'})`
                  : ''}
              </option>
            ))}
          </select>
        </div>

        <div className="md:col-span-2 space-y-1">
          <label className="block text-[11px] font-semibold uppercase tracking-wider text-[#64748B]">
            Voucher Scope
          </label>
          <select
            value={voucherScope}
            onChange={(e) => setVoucherScope(e.target.value as any)}
            className="w-full h-[42px] px-3 bg-white border border-[#E2E8F0] rounded-[6px] text-sm font-medium text-[#0F172A] mas-focus-ring cursor-pointer"
          >
            <option value="ALL">All Bills (Tax + Memo)</option>
            <option value="PAKKA_GST">Tax Invoices Only</option>
            <option value="KACCHA_ESTIMATE">Estimate Memos Only</option>
          </select>
        </div>

        <div className="md:col-span-3 grid grid-cols-2 gap-2">
          <div className="space-y-1">
            <label className="block text-[11px] font-semibold uppercase tracking-wider text-[#64748B]">
              From Date
            </label>
            <input
              type="date"
              value={fromDate}
              onChange={(e) => setFromDate(e.target.value)}
              className="w-full h-[42px] px-2.5 bg-white border border-[#E2E8F0] rounded-[6px] text-xs font-mono text-[#0F172A] mas-focus-ring"
            />
          </div>
          <div className="space-y-1">
            <label className="block text-[11px] font-semibold uppercase tracking-wider text-[#64748B]">
              To Date
            </label>
            <input
              type="date"
              value={toDate}
              onChange={(e) => setToDate(e.target.value)}
              className="w-full h-[42px] px-2.5 bg-white border border-[#E2E8F0] rounded-[6px] text-xs font-mono text-[#0F172A] mas-focus-ring"
            />
          </div>
        </div>

        <div className="md:col-span-12 flex flex-wrap items-center justify-between gap-2 pt-1 border-t border-[#E2E8F0] text-xs">
          <div className="flex flex-wrap items-center gap-1.5">
            <Calendar className="w-3.5 h-3.5 text-[#64748B]" />
            <button
              type="button"
              onClick={() => {
                setFromDate('');
                setToDate('');
              }}
              className={`h-7 px-2.5 rounded border text-[11px] font-semibold cursor-pointer ${
                !fromDate && !toDate
                  ? 'bg-[#2563EB] text-white border-[#2563EB]'
                  : 'bg-[#F8FAFC] text-[#475569] border-[#E2E8F0] hover:bg-[#F1F5F9]'
              }`}
            >
              All Dates
            </button>
            <button
              type="button"
              onClick={() => {
                setFromDate(getFyStartISO());
                setToDate(getTodayISO());
              }}
              className="h-7 px-2.5 rounded border bg-[#F8FAFC] text-[#475569] border-[#E2E8F0] hover:bg-[#F1F5F9] text-[11px] font-semibold cursor-pointer"
            >
              This FY
            </button>
            <button
              type="button"
              onClick={() => {
                const d = new Date();
                d.setDate(d.getDate() - 30);
                setFromDate(
                  `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
                );
                setToDate(getTodayISO());
              }}
              className="h-7 px-2.5 rounded border bg-[#F8FAFC] text-[#475569] border-[#E2E8F0] hover:bg-[#F1F5F9] text-[11px] font-semibold cursor-pointer"
            >
              Last 30 Days
            </button>
          </div>

          {selectedParty && (
            <div className="flex flex-wrap items-center gap-3 text-[#475569]">
              {selectedParty.area_name && (
                <span>
                  Area: <strong className="text-[#0F172A]">{selectedParty.area_name}</strong>
                </span>
              )}
              {(selectedParty.whatsapp_no || selectedParty.phone) && (
                <span>
                  Mobile:{' '}
                  <strong className="font-mono text-[#0F172A]">
                    {selectedParty.whatsapp_no || selectedParty.phone}
                  </strong>
                </span>
              )}
              {selectedParty.salesperson_name && (
                <span className="inline-flex items-center gap-1">
                  <UserCheck className="w-3.5 h-3.5 text-[#2563EB]" />
                  <span>{selectedParty.salesperson_name}</span>
                </span>
              )}
            </div>
          )}
        </div>
      </div>

      {/* 4 KPI Cards */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
        <div className="bg-white border border-[#E2E8F0] rounded-[8px] px-4 py-3">
          <div className="text-[11px] font-semibold uppercase tracking-wider text-[#64748B]">
            Opening Balance
          </div>
          <div className="text-[18px] font-bold font-mono tabular-nums text-[#0F172A] mt-1">
            {formatINR(Math.abs(statement.openingBalancePaise))}{' '}
            <span className="text-xs font-semibold text-[#64748B]">
              {statement.openingBalancePaise < 0 ? 'Cr' : 'Dr'}
            </span>
          </div>
        </div>

        <div className="bg-white border border-[#E2E8F0] rounded-[8px] px-4 py-3">
          <div className="text-[11px] font-semibold uppercase tracking-wider text-[#64748B]">
            Total Debits (Billed)
          </div>
          <div className="text-[18px] font-bold font-mono tabular-nums text-[#0F172A] mt-1">
            {formatINR(statement.totalDebitsPaise)}
          </div>
        </div>

        <div className="bg-white border border-[#E2E8F0] rounded-[8px] px-4 py-3">
          <div className="text-[11px] font-semibold uppercase tracking-wider text-[#64748B]">
            Total Credits (Paid)
          </div>
          <div className="text-[18px] font-bold font-mono tabular-nums text-[#047857] mt-1">
            {formatINR(statement.totalCreditsPaise)}
          </div>
        </div>

        <div className="bg-white border border-[#E2E8F0] rounded-[8px] px-4 py-3">
          <div className="text-[11px] font-semibold uppercase tracking-wider text-[#64748B]">
            Closing Balance
          </div>
          <div
            className={`text-[18px] font-bold font-mono tabular-nums mt-1 ${
              statement.closingBalancePaise > 0
                ? 'text-[#B45309]'
                : statement.closingBalancePaise < 0
                ? 'text-[#047857]'
                : 'text-[#0F172A]'
            }`}
          >
            {formatINR(Math.abs(statement.closingBalancePaise))}{' '}
            <span className="text-xs font-semibold">
              {statement.closingBalancePaise < 0 ? 'Cr' : 'Dr'}
            </span>
          </div>
        </div>
      </div>

      {/* Statement Ledger Table */}
      <div className="bg-white border border-[#E2E8F0] rounded-[8px] overflow-hidden">
        {isLoading ? (
          <div className="p-4">
            <SkeletonLoader rows={6} variant="table" />
          </div>
        ) : !selectedParty ? (
          <div className="p-10 text-center text-sm text-[#64748B]">
            Select a customer above to view their itemized debit/credit statement.
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="bg-[#F8FAFC] border-b border-[#E2E8F0] text-[11px] font-semibold uppercase tracking-wider text-[#475569]">
                  <th className="py-2.5 px-3 w-28">Date</th>
                  <th className="py-2.5 px-3 w-36">Doc #</th>
                  <th className="py-2.5 px-3">Particulars</th>
                  <th className="py-2.5 px-3 text-right w-32">Debit (₹)</th>
                  <th className="py-2.5 px-3 text-right w-32">Credit (₹)</th>
                  <th className="py-2.5 px-3 text-right w-36">Running Balance</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#E2E8F0] text-sm">
                <tr className="bg-[#F8FAFC]/70 text-xs">
                  <td className="py-2 px-3 font-mono text-[#64748B]">{fromDate || 'Opening'}</td>
                  <td className="py-2 px-3 font-mono font-semibold text-[#475569]">B/F</td>
                  <td className="py-2 px-3 font-semibold text-[#0F172A]">Opening Balance</td>
                  <td className="py-2 px-3 text-right font-mono tabular-nums text-[#64748B]">—</td>
                  <td className="py-2 px-3 text-right font-mono tabular-nums text-[#64748B]">—</td>
                  <td className="py-2 px-3 text-right font-mono tabular-nums font-bold text-[#0F172A]">
                    {formatINR(Math.abs(statement.openingBalancePaise))}{' '}
                    <span className="text-[11px] font-normal text-[#64748B]">
                      {statement.openingBalancePaise < 0 ? 'Cr' : 'Dr'}
                    </span>
                  </td>
                </tr>

                {statement.rows.length === 0 ? (
                  <tr>
                    <td colSpan={6} className="py-8 text-center text-sm text-[#64748B]">
                      No transactions in this period for {selectedParty.name}.
                    </td>
                  </tr>
                ) : (
                  statement.rows.map((row) => (
                    <tr key={row.id} className="hover:bg-[#F8FAFC] transition-colors">
                      <td className="py-2 px-3 font-mono text-xs text-[#475569]">{row.date}</td>
                      <td className="py-2 px-3 font-mono font-semibold text-xs text-[#0F172A]">
                        {row.invoiceId ? (
                          <button
                            type="button"
                            onClick={() => router.push(`/invoices?invoiceId=${encodeURIComponent(row.invoiceId!)}`)}
                            className="inline-flex items-center gap-1 text-[#2563EB] hover:underline cursor-pointer"
                            title="Open bill in All Bills"
                          >
                            <span>{row.docNumber}</span>
                            <ExternalLink className="w-3 h-3" />
                          </button>
                        ) : (
                          row.docNumber
                        )}
                      </td>
                      <td className="py-2 px-3 text-[#0F172A]">{row.particulars}</td>
                      <td className="py-2 px-3 text-right font-mono tabular-nums font-medium text-[#0F172A]">
                        {row.debitPaise > 0 ? formatINR(row.debitPaise) : '—'}
                      </td>
                      <td className="py-2 px-3 text-right font-mono tabular-nums font-semibold text-[#047857]">
                        {row.creditPaise > 0 ? formatINR(row.creditPaise) : '—'}
                      </td>
                      <td className="py-2 px-3 text-right font-mono tabular-nums font-bold text-[#0F172A]">
                        {formatINR(Math.abs(row.runningBalancePaise))}{' '}
                        <span className="text-[11px] font-semibold text-[#64748B]">
                          {row.runningBalancePaise < 0 ? 'Cr' : 'Dr'}
                        </span>
                      </td>
                    </tr>
                  ))
                )}

                <tr className="bg-[#F8FAFC] border-t-2 border-[#E2E8F0] font-bold">
                  <td colSpan={3} className="py-2.5 px-3 text-right text-xs uppercase tracking-wider text-[#475569]">
                    Period Totals &amp; Closing Balance
                  </td>
                  <td className="py-2.5 px-3 text-right font-mono tabular-nums text-[#0F172A]">
                    {formatINR(statement.totalDebitsPaise)}
                  </td>
                  <td className="py-2.5 px-3 text-right font-mono tabular-nums text-[#047857]">
                    {formatINR(statement.totalCreditsPaise)}
                  </td>
                  <td className="py-2.5 px-3 text-right font-mono tabular-nums text-[#0F172A]">
                    {formatINR(Math.abs(statement.closingBalancePaise))}{' '}
                    <span className="text-[11px] font-semibold text-[#64748B]">
                      {statement.closingBalancePaise < 0 ? 'Cr' : 'Dr'}
                    </span>
                  </td>
                </tr>
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
}

export default function CustomerLedgerPage() {
  return (
    <ModuleErrorBoundary moduleName="Customer Ledger">
      <Suspense fallback={<div className="p-6 text-sm text-[#64748B]">Loading Customer Ledger...</div>}>
        <CustomerLedgerContent />
      </Suspense>
    </ModuleErrorBoundary>
  );
}
