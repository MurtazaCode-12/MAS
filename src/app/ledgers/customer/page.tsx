'use client';

import React, { Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useRouter, useSearchParams } from 'next/navigation';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
  Download,
  ExternalLink,
  MessageCircle,
  Printer,
  RefreshCw,
  X,
} from 'lucide-react';
import { supabase, isSupabaseConfigured } from '@/lib/supabase';
import { useTenantConfig } from '@/context/TenantConfigContext';
import { INITIAL_MOCK_STORE } from '@/lib/mock-data';
import { formatINR } from '@/lib/money';
import DateInputDDMMYY from '@/components/DateInputDDMMYY';
import { shouldIgnoreRowClick } from '@/lib/row-click';
import { formatUserError } from '@/lib/format-user-error';
import {
  applyOfflineMemoDelete,
  cacheServerInvoicesForOffline,
  cacheServerPaymentsForOffline,
  getCachedParties,
  getOfflineLedgerDataset,
  getPendingSyncQueueItems,
  isNetworkOfflineError,
  mergePendingOfflineInvoicesForLedger,
  type CachedParty,
} from '@/lib/offline-store';
import {
  buildBillwiseBalanceRows,
  buildPerPartyGroupedLedger,
  computeCustomerLedgerStatement,
  computeSeparateVoucherPendingTotals,
  formatLedgerDateDDMMYY,
  isMemoVoucherType,
  type CustomerLedgerTxRow,
  type LedgerInvoiceInput,
  type LedgerPartyInput,
  type LedgerPaymentInput,
} from '@/lib/ledger-utils';
import PerPartyGroupedLedgerView, {
  buildPerPartyGroupedExportConfig,
} from '@/components/ledgers/PerPartyGroupedLedgerView';
import HighDensityLedgerShell from '@/components/ledgers/HighDensityLedgerShell';
import MemoPinModal from '@/components/MemoPinModal';
import { printCustomerLedgerStatement } from '@/lib/print-dispatcher';
import { generatePartyStatementPdfBlob } from '@/lib/pdf-blob-generator';
import { downloadPdfBlob, generateLedgerPdfBlob } from '@/lib/print-pdf';
import { exportLedgerOrReportPdf, printLedgerOrReportTable, type LedgerReportExportConfig } from '@/lib/ledger-report-export';
import MultiSelectFilter, { type MultiSelectOption } from '@/components/filters/MultiSelectFilter';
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
  const queryClient = useQueryClient();
  const { activeStore } = useTenantConfig();
  const storeId = activeStore?.id || INITIAL_MOCK_STORE.id;

  const [selectedPartyIds, setSelectedPartyIds] = useState<string[]>(() => {
    const pid = searchParams.get('partyId') || searchParams.get('party');
    return pid ? [pid] : [];
  });
  const [fromDate, setFromDate] = useState<string>('');
  const [toDate, setToDate] = useState<string>('');
  const [voucherScope, setVoucherScope] = useState<'ALL' | 'PAKKA_GST' | 'KACCHA_ESTIMATE'>('ALL');
  const [billwiseMode, setBillwiseMode] = useState(false);
  const [groupedPartyMode, setGroupedPartyMode] = useState(false);
  const [actionBanner, setActionBanner] = useState<{ type: 'success' | 'error'; message: string } | null>(null);
  const [isSendingWa, setIsSendingWa] = useState(false);
  const [focusedRowIdx, setFocusedRowIdx] = useState<number>(0);
  const [selectedMemoIds, setSelectedMemoIds] = useState<Set<string>>(() => new Set());
  const [deletePinOpen, setDeletePinOpen] = useState(false);
  const tableScrollRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!tableScrollRef.current) return;
    const el = tableScrollRef.current.querySelector(
      `[data-ledger-row-idx="${focusedRowIdx}"]`
    ) as HTMLElement | null;
    if (el) el.scrollIntoView({ block: 'nearest' });
  }, [focusedRowIdx, billwiseMode, selectedPartyIds]);

  const showBanner = (message: string, type: 'success' | 'error' = 'success') => {
    setActionBanner({ message, type });
    setTimeout(() => setActionBanner(null), 4500);
  };

  useEffect(() => {
    const paramParty = searchParams.get('partyId') || searchParams.get('party');
    if (paramParty) setSelectedPartyIds([paramParty]);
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
        const fetchAllInvoices = async (): Promise<LedgerInvoiceInput[]> => {
          const all: LedgerInvoiceInput[] = [];
          let offset = 0;
          while (true) {
            const { data, error } = await supabase!
              .from('invoices')
              .select('id, invoice_number, invoice_type, invoice_date, due_date, party_id, total_paise, paid_amount_paise, balance_amount_paise, payment_status, status, is_converted, converted_invoice_id, salesperson_id, salesperson_name, created_at, idempotency_key')
              .eq('store_id', storeId)
              .neq('status', 'VOIDED')
              .neq('status', 'CANCELLED')
              .order('invoice_date', { ascending: true })
              .order('created_at', { ascending: true })
              .order('id', { ascending: true })
              .range(offset, offset + 999);
            if (error) throw error;
            const batch = (data || []) as LedgerInvoiceInput[];
            all.push(...batch);
            if (batch.length < 1000) break;
            offset += 1000;
          }
          return all;
        };

        const [partiesRes, allDbInvoices, paymentsRes, receiptsRes, pendingQueue] = await Promise.all([
          supabase
            .from('parties')
            .select('id, name, code, ac_code, phone, whatsapp_no, area_id, area_name, district_name, salesperson_id, salesperson_name, opening_balance_paise, current_balance_paise')
            .eq('store_id', storeId)
            .eq('is_active', true)
            .is('deleted_at', null)
            .order('name', { ascending: true }),
          fetchAllInvoices(),
          supabase
            .from('bill_payments')
            .select('id, invoice_id, opening_bill_id, receipt_id, party_id, payment_number, payment_date, amount_paise, discount_paise, payment_mode, reference_number, notes, status, created_at')
            .eq('store_id', storeId)
            .order('payment_date', { ascending: true }),
          supabase
            .from('receipt_vouchers')
            .select('id, receipt_number, receipt_date, party_id, payment_mode, net_total_paise, total_discount_paise, narration, status')
            .eq('store_id', storeId)
            .neq('status', 'CANCELLED')
            .order('receipt_date', { ascending: true }),
          getPendingSyncQueueItems(storeId),
        ]);

        if (partiesRes.error) throw partiesRes.error;
        if (paymentsRes.error) throw paymentsRes.error;

        const dbParties = (partiesRes.data || []) as LedgerPartyInput[];
        const dbInvoices = allDbInvoices;
        const dbPayments = (paymentsRes.data || []) as LedgerPaymentInput[];

        // Include any receipt_vouchers not yet represented in bill_payments + any pending offline receipts
        const coveredReceiptIds = new Set(
          dbPayments.map((bp) => bp.receipt_id).filter((id): id is string => Boolean(id))
        );
        const extraReceiptPayments: LedgerPaymentInput[] = (receiptsRes.data || [])
          .filter((rv: any) => rv?.id && !coveredReceiptIds.has(rv.id))
          .map((rv: any) => ({
            id: `rv-${rv.id}`,
            receipt_id: rv.id,
            party_id: rv.party_id,
            payment_number: rv.receipt_number,
            payment_date: rv.receipt_date,
            amount_paise: Math.max(0, Math.round(Number(rv.net_total_paise || 0))),
            discount_paise: Math.max(0, Math.round(Number(rv.total_discount_paise || 0))),
            payment_mode: rv.payment_mode,
            notes: rv.narration || null,
            status: rv.status || 'ACTIVE',
          }));

        const pendingOfflineReceipts: LedgerPaymentInput[] = (pendingQueue || [])
          .filter((q: any) => q?.entity_type === 'receipt_voucher' && q?.sync_status !== 'SYNCED')
          .map((q: any) => {
            const p = q.payload || {};
            const discSum = Array.isArray(p.allocations)
              ? p.allocations.reduce((s: number, a: any) => s + Math.max(0, Math.round(Number(a?.discount_paise || 0))), 0)
              : 0;
            return {
              id: q.entity_id || q.queue_id,
              party_id: p.party_id,
              payment_number: `OFF-RCPT-${String(q.idempotency_key || '').slice(0, 6).toUpperCase()}`,
              payment_date: p.receipt_date || new Date().toISOString().split('T')[0],
              amount_paise: Math.max(0, Math.round(Number(p.net_total_paise || 0))),
              discount_paise: discSum,
              payment_mode: p.payment_mode || 'CASH',
              notes: p.narration || null,
              status: 'ACTIVE',
            };
          });

        const mergedPayments = [...dbPayments, ...extraReceiptPayments, ...pendingOfflineReceipts];

        void cacheServerInvoicesForOffline(storeId, dbInvoices);
        void cacheServerPaymentsForOffline(storeId, [...dbPayments, ...extraReceiptPayments]);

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
          payments: mergedPayments,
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

  const parties = useMemo(
    () => ledgerDataset?.parties || [],
    [ledgerDataset?.parties]
  );

  const partyMultiOptions: MultiSelectOption[] = useMemo(
    () =>
      parties.map((p) => ({
        value: p.id,
        label: p.name,
        sublabel: [
          p.area_name,
          typeof p.current_balance_paise === 'number' && p.current_balance_paise !== 0
            ? `${formatINR(Math.abs(p.current_balance_paise))} ${p.current_balance_paise < 0 ? 'Cr' : 'Dr'}`
            : undefined,
        ]
          .filter(Boolean)
          .join(' • '),
      })),
    [parties]
  );

  const selectedParties = useMemo(() => {
    if (selectedPartyIds.length === 0) return parties;
    const set = new Set(selectedPartyIds);
    return parties.filter((p) => set.has(p.id));
  }, [parties, selectedPartyIds]);

  const selectedParty = useMemo(
    () => (selectedParties.length === 1 ? selectedParties[0] : null),
    [selectedParties]
  );

  const allInvoices = useMemo(() => ledgerDataset?.invoices || [], [ledgerDataset?.invoices]);

  const scopedInvoices = useMemo(() => {
    if (voucherScope === 'ALL') return allInvoices;
    return allInvoices.filter((i) => {
      const normalizedType = isMemoVoucherType(i.invoice_type) ? 'KACCHA_ESTIMATE' : 'PAKKA_GST';
      return normalizedType === voucherScope;
    });
  }, [allInvoices, voucherScope]);

  const statement = useMemo(() => {
    return computeCustomerLedgerStatement({
      party: selectedParty,
      invoices: scopedInvoices,
      allInvoices,
      payments: ledgerDataset?.payments || [],
      fromDate: fromDate || undefined,
      toDate: toDate || undefined,
      includeConvertedMemos: true,
    });
  }, [selectedParty, scopedInvoices, allInvoices, ledgerDataset?.payments, fromDate, toDate]);

  const pendingSplit = useMemo(() => {
    const allowedPartyIds = new Set(selectedParties.map((p) => p.id));
    return computeSeparateVoucherPendingTotals({
      invoices: allInvoices,
      allowedPartyIds,
      fromDate: fromDate || undefined,
      toDate: toDate || undefined,
    });
  }, [allInvoices, selectedParties, fromDate, toDate]);

  const billwiseRows = useMemo(() => {
    const allowedPartyIds = new Set(selectedParties.map((p) => p.id));
    return buildBillwiseBalanceRows({
      invoices: allInvoices,
      parties,
      allowedPartyIds,
      fromDate: fromDate || undefined,
      toDate: toDate || undefined,
      voucherScope,
    });
  }, [allInvoices, parties, selectedParties, fromDate, toDate, voucherScope]);

  const groupedLedgerData = useMemo(() => {
    const allowedPartyIds = new Set(selectedParties.map((p) => p.id));
    return buildPerPartyGroupedLedger({
      invoices: allInvoices,
      parties,
      allowedPartyIds,
      fromDate: fromDate || undefined,
      toDate: toDate || undefined,
      voucherScope,
      billwiseOnly: billwiseMode,
    });
  }, [allInvoices, parties, selectedParties, fromDate, toDate, voucherScope, billwiseMode]);

  const isDeletableMemoRow = useCallback((row?: CustomerLedgerTxRow | null): boolean => {
    return Boolean(row && row.invoiceId && row.voucherType === 'ESTIMATE_MEMO' && !row.isConvertedMemo);
  }, []);

  const deletableMemoIds = useMemo(() => {
    if (billwiseMode) {
      return billwiseRows.filter((r) => r.isMemo).map((r) => r.invoiceId);
    }
    return statement.rows.filter(isDeletableMemoRow).map((r) => r.invoiceId as string);
  }, [billwiseMode, billwiseRows, statement.rows, isDeletableMemoRow]);

  useEffect(() => {
    setSelectedMemoIds(new Set());
    setFocusedRowIdx(0);
  }, [selectedParty?.id, voucherScope, fromDate, toDate, billwiseMode]);

  useEffect(() => {
    if (deletePinOpen) return;
    if (!billwiseMode && !selectedParty) return;
    const activeRowCount = billwiseMode ? billwiseRows.length : statement.rows.length;
    const onKeyDown = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement | null)?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
      if (activeRowCount === 0) return;

      if (e.key === 'ArrowDown') {
        e.preventDefault();
        setFocusedRowIdx((prev) => Math.min(activeRowCount - 1, prev + 1));
      } else if (e.key === 'ArrowUp') {
        e.preventDefault();
        setFocusedRowIdx((prev) => Math.max(0, prev - 1));
      } else if (e.key === 'F3') {
        e.preventDefault();
        e.stopPropagation();
        if (billwiseMode) {
          const row = billwiseRows[focusedRowIdx];
          if (!row?.isMemo) return;
          setSelectedMemoIds((prev) => {
            const next = new Set(prev);
            if (next.has(row.invoiceId)) next.delete(row.invoiceId);
            else next.add(row.invoiceId);
            return next;
          });
        } else {
          const row = statement.rows[focusedRowIdx];
          if (!isDeletableMemoRow(row) || !row?.invoiceId) return;
          setSelectedMemoIds((prev) => {
            const next = new Set(prev);
            if (next.has(row.invoiceId!)) next.delete(row.invoiceId!);
            else next.add(row.invoiceId!);
            return next;
          });
        }
      } else if (e.key === 'F1') {
        e.preventDefault();
        e.stopPropagation();
        if (deletableMemoIds.length === 0) return;
        setSelectedMemoIds((prev) =>
          prev.size === deletableMemoIds.length ? new Set() : new Set(deletableMemoIds)
        );
      } else if (e.key === 'Delete' && selectedMemoIds.size > 0) {
        e.preventDefault();
        setDeletePinOpen(true);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [
    selectedParty,
    billwiseMode,
    billwiseRows,
    deletePinOpen,
    statement.rows,
    focusedRowIdx,
    isDeletableMemoRow,
    deletableMemoIds,
    selectedMemoIds.size,
  ]);

  const multiPartySummary = useMemo(() => {
    const rows = selectedParties.map((p) => {
      const st = computeCustomerLedgerStatement({
        party: p,
        invoices: scopedInvoices,
        allInvoices,
        payments: ledgerDataset?.payments || [],
        fromDate: fromDate || undefined,
        toDate: toDate || undefined,
        includeConvertedMemos: true,
      });
      return {
        party: p,
        openingBalancePaise: st.openingBalancePaise,
        totalDebitsPaise: st.totalDebitsPaise,
        totalCreditsPaise: st.totalCreditsPaise,
        closingBalancePaise: st.closingBalancePaise,
        txCount: st.rows.length,
      };
    });
    return {
      rows,
      openingBalancePaise: rows.reduce((s, r) => s + r.openingBalancePaise, 0),
      totalDebitsPaise: rows.reduce((s, r) => s + r.totalDebitsPaise, 0),
      totalCreditsPaise: rows.reduce((s, r) => s + r.totalCreditsPaise, 0),
      closingBalancePaise: rows.reduce((s, r) => s + r.closingBalancePaise, 0),
    };
  }, [selectedParties, scopedInvoices, allInvoices, ledgerDataset?.payments, fromDate, toDate]);

  const activeTotals = selectedParty ? statement : multiPartySummary;

  const buildMultiExportConfig = (): LedgerReportExportConfig => {
    const filterDesc =
      selectedPartyIds.length === 0
        ? `All Customers (${multiPartySummary.rows.length})`
        : selectedParties.map((p) => p.name).join(', ');
    return {
      storeName: activeStore?.trade_name || activeStore?.name || INITIAL_MOCK_STORE.name,
      title: 'Customer-Based Ledger Summary',
      subtitle: `Period: ${fromDate || 'Opening'} to ${toDate || getTodayISO()} | Scope: ${voucherScope}`,
      filterSummary: `Customers: ${filterDesc}`,
      filename: `Customer_Ledger_Summary_${getTodayISO()}`,
      columns: [
        { label: 'Customer Name', widthPct: 30, align: 'LEFT' },
        { label: 'Area', widthPct: 16, align: 'LEFT' },
        { label: 'Opening', widthPct: 13, align: 'RIGHT' },
        { label: 'Debits Rs.', widthPct: 13, align: 'RIGHT' },
        { label: 'Credits Rs.', widthPct: 13, align: 'RIGHT' },
        { label: 'Closing Balance', widthPct: 15, align: 'RIGHT' },
      ],
      rows: multiPartySummary.rows.map((r) => [
        r.party.name,
        r.party.area_name || '-',
        `${formatINR(Math.abs(r.openingBalancePaise))} ${r.openingBalancePaise < 0 ? 'Cr' : 'Dr'}`,
        formatINR(r.totalDebitsPaise),
        formatINR(r.totalCreditsPaise),
        `${formatINR(Math.abs(r.closingBalancePaise))} ${r.closingBalancePaise < 0 ? 'Cr' : 'Dr'}`,
      ]),
      totalsRow: [
        `TOTAL (${multiPartySummary.rows.length} Customers)`,
        '',
        `${formatINR(Math.abs(multiPartySummary.openingBalancePaise))} ${multiPartySummary.openingBalancePaise < 0 ? 'Cr' : 'Dr'}`,
        formatINR(multiPartySummary.totalDebitsPaise),
        formatINR(multiPartySummary.totalCreditsPaise),
        `${formatINR(Math.abs(multiPartySummary.closingBalancePaise))} ${multiPartySummary.closingBalancePaise < 0 ? 'Cr' : 'Dr'}`,
      ],
    };
  };

  const buildSingleLedgerPdfInput = () => {
    const storeAddress =
      activeStore?.full_address ||
      [INITIAL_MOCK_STORE.address_line1, INITIAL_MOCK_STORE.city, INITIAL_MOCK_STORE.state, INITIAL_MOCK_STORE.pincode]
        .filter(Boolean)
        .join(', ');
    return {
      store: {
        name: activeStore?.trade_name || activeStore?.name || INITIAL_MOCK_STORE.name,
        legalName: activeStore?.legal_name || undefined,
        address: storeAddress,
        phone: activeStore?.phone || INITIAL_MOCK_STORE.phone,
        gstin: activeStore?.gstin || INITIAL_MOCK_STORE.gstin,
        stateName: activeStore?.state || INITIAL_MOCK_STORE.state,
        stateCode: activeStore?.state_code || undefined,
      },
      partyName: selectedParty?.name || 'Customer',
      partyAcCode: selectedParty?.ac_code || selectedParty?.code || undefined,
      partyPhone: selectedParty?.whatsapp_no || selectedParty?.phone || undefined,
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
        transaction_date: formatLedgerDateDDMMYY(r.date),
        document_number: r.docNumber,
        document_type: r.voucherType,
        description: r.particulars,
        debit_paise: r.debitPaise,
        credit_paise: r.creditPaise,
        running_balance_paise: r.runningBalancePaise,
      })),
      pendingBills: billwiseRows.map((r) => ({
        docNumber: r.refNo,
        billDate: r.dateDDMMYY,
        docType: r.isMemo ? 'Estimate Memo' : 'Tax Invoice',
        totalPaise: r.billAmtPaise,
        paidPaise: r.paidPaise,
        balanceDuePaise: r.pendingBalancePaise,
      })),
    };
  };

  const buildBillwiseExportConfig = (): LedgerReportExportConfig => {
    const filterDesc =
      selectedPartyIds.length === 0
        ? `All Customers (${selectedParties.length})`
        : selectedParties.map((p) => p.name).join(', ');
    const totalBilled = billwiseRows.reduce((s, r) => s + r.billAmtPaise, 0);
    const totalPaid = billwiseRows.reduce((s, r) => s + r.paidPaise, 0);
    const totalPending = billwiseRows.reduce((s, r) => s + r.pendingBalancePaise, 0);
    const includePartyCol = !selectedParty;
    return {
      storeName: activeStore?.trade_name || activeStore?.name || INITIAL_MOCK_STORE.name,
      title: selectedParty ? `Billwise Balance — ${selectedParty.name}` : 'Billwise Balance Report',
      subtitle: `Pending Bills Only | Period: ${fromDate || 'Opening'} to ${toDate || getTodayISO()}`,
      filterSummary: `${filterDesc} | Tax Pending: ${formatINR(pendingSplit.taxInvoicePendingPaise)} | Memo Pending: ${formatINR(pendingSplit.estimateMemoPendingPaise)}`,
      filename: `Billwise_Balance_${selectedParty ? selectedParty.name.replace(/[^A-Za-z0-9_-]/g, '_') : 'All'}_${getTodayISO()}`,
      columns: includePartyCol
        ? [
            { label: 'RefNo', widthPct: 14, align: 'LEFT' },
            { label: 'Date', widthPct: 11, align: 'LEFT' },
            { label: 'Type', widthPct: 12, align: 'LEFT' },
            { label: 'Customer', widthPct: 24, align: 'LEFT' },
            { label: 'Bill Amt', widthPct: 13, align: 'RIGHT' },
            { label: 'Paid', widthPct: 13, align: 'RIGHT' },
            { label: 'Pending', widthPct: 13, align: 'RIGHT' },
          ]
        : [
            { label: 'RefNo', widthPct: 18, align: 'LEFT' },
            { label: 'Date', widthPct: 14, align: 'LEFT' },
            { label: 'Type', widthPct: 17, align: 'LEFT' },
            { label: 'Bill Amt', widthPct: 17, align: 'RIGHT' },
            { label: 'Paid', widthPct: 17, align: 'RIGHT' },
            { label: 'Pending', widthPct: 17, align: 'RIGHT' },
          ],
      rows: billwiseRows.map((r) =>
        includePartyCol
          ? [
              r.refNo,
              r.dateDDMMYY,
              r.isMemo ? 'Memo' : 'Tax Inv',
              r.partyName,
              formatINR(r.billAmtPaise),
              formatINR(r.paidPaise),
              formatINR(r.pendingBalancePaise),
            ]
          : [
              r.refNo,
              r.dateDDMMYY,
              r.isMemo ? 'Memo' : 'Tax Inv',
              formatINR(r.billAmtPaise),
              formatINR(r.paidPaise),
              formatINR(r.pendingBalancePaise),
            ]
      ),
      totalsRow: includePartyCol
        ? [
            `TOTAL (${billwiseRows.length})`,
            '',
            '',
            '',
            formatINR(totalBilled),
            formatINR(totalPaid),
            formatINR(totalPending),
          ]
        : [
            `TOTAL (${billwiseRows.length})`,
            '',
            '',
            formatINR(totalBilled),
            formatINR(totalPaid),
            formatINR(totalPending),
          ],
    };
  };

  const useGroupedPartyRender = groupedPartyMode || (billwiseMode && !selectedParty);

  const handlePrintStatement = async () => {
    if (useGroupedPartyRender) {
      const cfg = buildPerPartyGroupedExportConfig({
        storeName: activeStore?.trade_name || activeStore?.name || INITIAL_MOCK_STORE.name,
        title: billwiseMode
          ? 'Customer Billwise Balance (Party-Grouped)'
          : 'Customer Ledger — Party-Grouped (Tax + Memo)',
        subtitle: `Period: ${fromDate || 'Opening'} to ${toDate || getTodayISO()} | Scope: ${voucherScope}`,
        filterSummary:
          selectedPartyIds.length === 0
            ? `All Customers (${selectedParties.length})`
            : selectedParties.map((p) => p.name).join(', '),
        filename: `Customer_Grouped_Ledger_${getTodayISO()}`,
        data: groupedLedgerData,
      });
      const res = await printLedgerOrReportTable(cfg, 'A5');
      if (!res.ok) showBanner(res.error || 'Could not print grouped customer ledger.', 'error');
      return;
    }
    if (billwiseMode) {
      const res = await printLedgerOrReportTable(buildBillwiseExportConfig(), 'A5');
      if (!res.ok) showBanner(res.error || 'Could not print billwise balance.', 'error');
      return;
    }
    if (selectedParty) {
      const res = await printCustomerLedgerStatement(buildSingleLedgerPdfInput(), { format: 'A5' });
      if (!res.ok) showBanner(res.error || 'Could not print customer statement.', 'error');
      return;
    }
    const res = await printLedgerOrReportTable(buildMultiExportConfig(), 'A5');
    if (!res.ok) showBanner(res.error || 'Could not print customer ledger.', 'error');
  };

  const handleExportPdf = () => {
    if (useGroupedPartyRender) {
      const cfg = buildPerPartyGroupedExportConfig({
        storeName: activeStore?.trade_name || activeStore?.name || INITIAL_MOCK_STORE.name,
        title: billwiseMode
          ? 'Customer Billwise Balance (Party-Grouped)'
          : 'Customer Ledger — Party-Grouped (Tax + Memo)',
        subtitle: `Period: ${fromDate || 'Opening'} to ${toDate || getTodayISO()} | Scope: ${voucherScope}`,
        filterSummary:
          selectedPartyIds.length === 0
            ? `All Customers (${selectedParties.length})`
            : selectedParties.map((p) => p.name).join(', '),
        filename: `Customer_Grouped_Ledger_${getTodayISO()}`,
        data: groupedLedgerData,
      });
      exportLedgerOrReportPdf(cfg);
      showBanner(`Downloaded Party-Grouped Customer Ledger PDF (${groupedLedgerData.groups.length} parties).`);
      return;
    }
    if (billwiseMode) {
      exportLedgerOrReportPdf(buildBillwiseExportConfig());
      showBanner(`Downloaded Billwise Balance PDF (${billwiseRows.length} pending bills).`);
      return;
    }
    if (selectedParty) {
      const blob = generateLedgerPdfBlob(buildSingleLedgerPdfInput(), 'A4');
      downloadPdfBlob(blob, `Ledger_${selectedParty.name.replace(/[^A-Za-z0-9_-]/g, '_')}_${getTodayISO()}`);
      showBanner(`Downloaded PDF ledger statement for ${selectedParty.name}.`);
      return;
    }
    exportLedgerOrReportPdf(buildMultiExportConfig());
    showBanner(`Downloaded Customer Ledger PDF (${multiPartySummary.rows.length} customers).`);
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
          transaction_date: formatLedgerDateDDMMYY(r.date),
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

  const selectedPartyRaw = useMemo(
    () =>
      selectedParty
        ? ledgerDataset?.rawParties.find((rp) => rp.id === selectedParty.id) || null
        : null,
    [selectedParty, ledgerDataset?.rawParties]
  );

  const selectedAddressText = selectedPartyRaw
    ? [
        selectedPartyRaw.office_address,
        selectedPartyRaw.billing_address,
        selectedPartyRaw.address_line1,
        selectedPartyRaw.city,
        selectedPartyRaw.state,
      ]
        .filter(Boolean)
        .join(', ')
    : '';

  return (
    <>
      <HighDensityLedgerShell
        tableScrollRef={tableScrollRef}
        band1Left={
          <>
            <div className="flex items-center gap-2 h-8">
              <span className="w-16 shrink-0 text-[14px] font-bold text-slate-700">Party</span>
              <div className="flex-1 min-w-0">
                <MultiSelectFilter
                  compact
                  hideChips
                  label="Customers"
                  allLabel={`All Customers (${parties.length})`}
                  options={partyMultiOptions}
                  selectedValues={selectedPartyIds}
                  onChange={setSelectedPartyIds}
                  placeholder="Search customer name or area..."
                />
              </div>
            </div>

            {selectedParty ? (
              <div className="flex items-center gap-2 h-8">
                <span className="w-16 shrink-0 text-[14px] font-bold text-slate-700">Address</span>
                <div
                  className="flex-1 min-w-0 h-8 px-2 bg-white/80 border border-amber-300 rounded flex items-center text-[15px] font-semibold text-slate-900 truncate"
                  title={selectedAddressText || selectedParty.area_name || '—'}
                >
                  <span className="truncate">{selectedAddressText || selectedParty.area_name || '—'}</span>
                </div>
              </div>
            ) : (
              <div className="flex items-center gap-2 h-8">
                <span className="w-16 shrink-0 text-[14px] font-bold text-slate-700">Selected</span>
                <div className="flex-1 min-w-0 h-8 flex items-center gap-1 flex-nowrap overflow-x-auto">
                  {selectedPartyIds.length === 0 ? (
                    <span className="text-[14px] font-semibold text-slate-600">
                      Showing all {parties.length} customers
                    </span>
                  ) : (
                    <>
                      {selectedParties.map((p) => (
                        <span
                          key={p.id}
                          className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-blue-100 border border-blue-300 text-blue-900 text-[13px] font-bold shrink-0"
                        >
                          <span className="truncate max-w-[130px]">{p.name}</span>
                          <button
                            type="button"
                            onClick={() =>
                              setSelectedPartyIds((prev) => prev.filter((id) => id !== p.id))
                            }
                            className="hover:text-rose-700 cursor-pointer"
                          >
                            <X className="w-3 h-3" />
                          </button>
                        </span>
                      ))}
                      <button
                        type="button"
                        onClick={() => setSelectedPartyIds([])}
                        className="text-[13px] font-bold text-rose-700 hover:underline shrink-0 ml-1 cursor-pointer"
                      >
                        Clear
                      </button>
                    </>
                  )}
                </div>
              </div>
            )}

            <div className="flex items-center gap-2 h-8">
              <span className="w-16 shrink-0 text-[14px] font-bold text-slate-700">Area</span>
              <div className="flex-1 min-w-0 h-8 px-2 bg-white/80 border border-amber-300 rounded flex items-center justify-between gap-2 text-[15px] font-semibold text-slate-900 truncate">
                <span className="truncate">
                  {selectedParty
                    ? selectedParty.area_name || 'Unassigned'
                    : `${selectedParties.length} of ${parties.length} Parties`}
                </span>
                {selectedParty?.salesperson_name && (
                  <span className="text-[13px] font-bold text-blue-800 shrink-0">
                    Rep: {selectedParty.salesperson_name}
                  </span>
                )}
              </div>
            </div>
          </>
        }
        band1Middle={
          <>
            <div className="flex items-center gap-2 h-8">
              <span className="w-14 shrink-0 text-[14px] font-bold text-slate-700">GSTIN</span>
              <div
                className="flex-1 min-w-0 h-8 px-2 bg-white/80 border border-amber-300 rounded flex items-center text-[15px] font-mono font-bold text-slate-900 truncate"
                title={selectedPartyRaw?.gstin || ''}
              >
                {selectedParty ? selectedPartyRaw?.gstin || 'Unregistered' : `${selectedParties.length} Parties`}
              </div>
            </div>
            <div className="flex items-center gap-2 h-8">
              <span className="w-14 shrink-0 text-[14px] font-bold text-slate-700">Phone</span>
              <div
                className="flex-1 min-w-0 h-8 px-2 bg-white/80 border border-amber-300 rounded flex items-center text-[15px] font-mono font-semibold text-slate-900 truncate"
                title={selectedParty?.whatsapp_no || selectedParty?.phone || ''}
              >
                {selectedParty ? selectedParty.whatsapp_no || selectedParty.phone || '—' : '—'}
              </div>
            </div>
            <div className="flex items-center gap-2 h-8">
              <span className="w-14 shrink-0 text-[14px] font-bold text-slate-700">Type</span>
              <div className="flex-1 min-w-0 h-8 px-2 bg-white/80 border border-amber-300 rounded flex items-center text-[15px] font-semibold text-slate-900 truncate">
                {selectedParty
                  ? (selectedParty as any).is_system_cash || /^cash$/i.test(selectedParty.name)
                    ? 'Counter Cash'
                    : 'B2B / Retail Party'
                  : 'Multi-Party'}
              </div>
            </div>
          </>
        }
        summaryRows={[
          {
            label: 'Opening',
            value: `${formatINR(Math.abs(activeTotals.openingBalancePaise))} ${activeTotals.openingBalancePaise < 0 ? 'Cr' : 'Dr'}`,
          },
          {
            label: 'Debit',
            value: formatINR(activeTotals.totalDebitsPaise),
          },
          {
            label: 'Credit',
            value: formatINR(activeTotals.totalCreditsPaise),
            toneClass: 'text-emerald-800',
          },
          {
            label: 'Closing',
            value: `${formatINR(Math.abs(activeTotals.closingBalancePaise))} ${activeTotals.closingBalancePaise < 0 ? 'Cr' : 'Dr'}`,
            toneClass:
              activeTotals.closingBalancePaise > 0
                ? 'text-amber-900'
                : activeTotals.closingBalancePaise < 0
                  ? 'text-emerald-800'
                  : 'text-slate-900',
          },
        ]}
        filterBar={
          <>
            <div className="flex items-center gap-1.5 shrink-0">
              <span className="text-[14px] font-bold text-slate-800">From</span>
              <DateInputDDMMYY
                value={fromDate}
                onChange={(nextIso) => setFromDate(nextIso)}
                className="h-9 w-32 bg-white border border-slate-300 rounded mas-focus-ring"
              />
            </div>
            <div className="flex items-center gap-1.5 shrink-0">
              <span className="text-[14px] font-bold text-slate-800">To</span>
              <DateInputDDMMYY
                value={toDate}
                onChange={(nextIso) => setToDate(nextIso)}
                className="h-9 w-32 bg-white border border-slate-300 rounded mas-focus-ring"
              />
            </div>

            <div className="inline-flex rounded-md border border-slate-300 bg-white p-0.5 shrink-0">
              {([
                { id: 'ALL', label: 'All' },
                { id: 'PAKKA_GST', label: 'Tax Invoice' },
                { id: 'KACCHA_ESTIMATE', label: 'Estimate Memo' },
              ] as const).map((opt) => (
                <button
                  key={opt.id}
                  type="button"
                  onClick={() => setVoucherScope(opt.id)}
                  className={`h-8 px-2.5 rounded text-[14px] font-bold whitespace-nowrap cursor-pointer ${
                    voucherScope === opt.id
                      ? opt.id === 'PAKKA_GST'
                        ? 'bg-blue-600 text-white'
                        : opt.id === 'KACCHA_ESTIMATE'
                          ? 'bg-amber-600 text-white'
                          : 'bg-slate-900 text-white'
                      : 'text-slate-700 hover:bg-slate-100'
                  }`}
                >
                  {opt.label}
                </button>
              ))}
            </div>

            <button
              type="button"
              onClick={() => void refetch()}
              className="h-9 px-3 bg-white hover:bg-slate-100 border border-slate-300 rounded-md text-[15px] font-bold text-slate-900 inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 cursor-pointer"
            >
              <RefreshCw className="w-4 h-4" />
              <span>OK</span>
            </button>

            <button
              type="button"
              onClick={() => setBillwiseMode((prev) => !prev)}
              className={`h-9 px-3 rounded-md border-2 text-[15px] font-bold whitespace-nowrap shrink-0 cursor-pointer ${
                billwiseMode
                  ? 'bg-indigo-600 text-white border-indigo-700'
                  : 'bg-white text-indigo-800 border-indigo-300 hover:bg-indigo-50'
              }`}
            >
              {billwiseMode ? '✓ Billwise Balance' : 'Billwise Balance'}
            </button>

            <button
              type="button"
              onClick={() => setGroupedPartyMode((prev) => !prev)}
              className={`h-9 px-3 rounded-md border-2 text-[15px] font-bold whitespace-nowrap shrink-0 cursor-pointer ${
                groupedPartyMode
                  ? 'bg-slate-900 text-white border-slate-950'
                  : 'bg-white text-slate-800 border-slate-300 hover:bg-slate-100'
              }`}
            >
              {groupedPartyMode ? '✓ Party-Grouped' : 'Party-Grouped'}
            </button>

            <button
              type="button"
              disabled={selectedParties.length === 0}
              onClick={() => void handlePrintStatement()}
              className="h-9 px-3 bg-white hover:bg-slate-100 border border-slate-300 rounded-md text-[15px] font-bold text-slate-900 inline-flex items-center gap-1.5 disabled:opacity-45 whitespace-nowrap shrink-0 cursor-pointer"
            >
              <Printer className="w-4 h-4 text-blue-600" />
              <span>Print</span>
            </button>

            <button
              type="button"
              disabled={selectedParties.length === 0}
              onClick={handleExportPdf}
              className="h-9 px-3 bg-blue-600 hover:bg-blue-700 text-white rounded-md text-[15px] font-bold inline-flex items-center gap-1.5 disabled:opacity-45 whitespace-nowrap shrink-0 cursor-pointer"
            >
              <Download className="w-4 h-4" />
              <span>PDF</span>
            </button>

            <button
              type="button"
              disabled={!selectedParty || isSendingWa}
              onClick={() => void handleWhatsAppStatement()}
              className="h-9 px-3 bg-emerald-700 hover:bg-emerald-800 text-white rounded-md text-[15px] font-bold inline-flex items-center gap-1.5 disabled:opacity-45 whitespace-nowrap shrink-0 cursor-pointer"
            >
              <MessageCircle className="w-4 h-4" />
              <span>{isSendingWa ? '...' : 'WA'}</span>
            </button>

            <button
              type="button"
              onClick={() => router.push('/')}
              className="ml-auto h-9 px-3 bg-slate-800 hover:bg-slate-900 text-white rounded-md text-[15px] font-bold inline-flex items-center gap-1 whitespace-nowrap shrink-0 cursor-pointer"
            >
              <X className="w-4 h-4" />
              <span>Close</span>
            </button>
          </>
        }
        banner={
          <>
            {actionBanner && (
              <div
                className={`px-3 py-1.5 border-b text-[14px] font-semibold ${
                  actionBanner.type === 'error'
                    ? 'bg-red-50 border-red-200 text-red-700'
                    : 'bg-emerald-50 border-emerald-200 text-emerald-700'
                }`}
              >
                {actionBanner.message}
              </div>
            )}
            {fetchError && (
              <div className="px-3 py-1.5 border-b bg-red-50 border-red-200 text-red-700 text-[14px] font-semibold">
                {formatUserError(fetchError).message}
              </div>
            )}
          </>
        }
        selectedDeleteCount={selectedMemoIds.size}
        onDeleteSelected={() => setDeletePinOpen(true)}
        taxInvoiceTotalLabel="Tax Invoice Pending"
        taxInvoiceTotalPaise={pendingSplit.taxInvoicePendingPaise}
        estimateMemoTotalLabel="Estimate Memo Pending"
        estimateMemoTotalPaise={pendingSplit.estimateMemoPendingPaise}
      >
        {isLoading ? (
          <div className="p-4">
            <SkeletonLoader rows={8} variant="table" />
          </div>
        ) : useGroupedPartyRender ? (
          <PerPartyGroupedLedgerView
            data={groupedLedgerData}
            onOpenInvoice={(invId) => router.push(`/invoices?invoiceId=${encodeURIComponent(invId)}`)}
            selectedMemoIds={selectedMemoIds}
            onToggleMemo={(invId) => {
              setSelectedMemoIds((prev) => {
                const next = new Set(prev);
                if (next.has(invId)) next.delete(invId);
                else next.add(invId);
                return next;
              });
            }}
            onDeleteSelected={() => setDeletePinOpen(true)}
            emptyMessage="No Tax Invoices or Estimate Memos matched your filter."
          />
        ) : billwiseMode ? (
          <table className="w-full text-left border-collapse">
            <thead className="sticky top-0 z-10 bg-amber-200 border-b-2 border-amber-400 text-slate-900 text-[15px] font-bold">
              <tr>
                <th className="py-1.5 px-2 w-10 text-center">Chk</th>
                <th className="py-1.5 px-2.5 w-32">RefNo</th>
                <th className="py-1.5 px-2.5 w-24">RefDate</th>
                <th className="py-1.5 px-2.5 w-36">Type</th>
                {!selectedParty && <th className="py-1.5 px-2.5">Party</th>}
                <th className="py-1.5 px-2.5 text-right w-32">Bill Amt (₹)</th>
                <th className="py-1.5 px-2.5 text-right w-36">Paid / Adjusted (₹)</th>
                <th className="py-1.5 px-2.5 text-right w-36">Pending Balance (₹)</th>
                <th className="py-1.5 px-2.5 w-36">Remarks</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-200 text-[16px] text-slate-900 tabular-nums">
              {billwiseRows.length === 0 ? (
                <tr>
                  <td colSpan={selectedParty ? 8 : 9} className="py-8 text-center text-[16px] font-semibold text-slate-500">
                    No pending Tax Invoices or Estimate Memos matched your filter.
                  </td>
                </tr>
              ) : (
                billwiseRows.map((row, rowIdx) => {
                  const isSelected = row.isMemo && selectedMemoIds.has(row.invoiceId);
                  const isFocused = rowIdx === focusedRowIdx;
                  return (
                    <tr
                      key={row.invoiceId}
                      data-ledger-row-idx={rowIdx}
                      onClick={() => setFocusedRowIdx(rowIdx)}
                      className={`font-semibold transition-colors ${
                        isSelected
                          ? 'bg-rose-100'
                          : !row.isMemo
                            ? 'bg-blue-100/85 hover:bg-blue-100'
                            : 'bg-white hover:bg-amber-50/70'
                      } ${isFocused ? 'ring-2 ring-inset ring-slate-900' : ''}`}
                    >
                      <td className="py-1.5 px-2 text-center">
                        {row.isMemo ? (
                          <input
                            type="checkbox"
                            checked={isSelected}
                            onChange={() => {
                              setFocusedRowIdx(rowIdx);
                              setSelectedMemoIds((prev) => {
                                const next = new Set(prev);
                                if (next.has(row.invoiceId)) next.delete(row.invoiceId);
                                else next.add(row.invoiceId);
                                return next;
                              });
                            }}
                            className="w-4 h-4 accent-[#DC2626] cursor-pointer"
                          />
                        ) : (
                          <span className="text-xs text-slate-300">—</span>
                        )}
                      </td>
                      <td className="py-1.5 px-2.5 font-mono font-bold">
                        <button
                          type="button"
                          onClick={() => router.push(`/invoices?invoiceId=${encodeURIComponent(row.invoiceId)}`)}
                          className="inline-flex items-center gap-1 text-blue-700 hover:underline cursor-pointer"
                        >
                          <span>{row.refNo}</span>
                          <ExternalLink className="w-3.5 h-3.5" />
                        </button>
                      </td>
                      <td className="py-1.5 px-2.5 font-mono text-[15px] text-slate-700">{row.dateDDMMYY}</td>
                      <td className="py-1.5 px-2.5">
                        <span
                          className={`inline-block px-2 py-0.5 rounded text-xs font-bold ${
                            row.isMemo ? 'bg-amber-200 text-amber-950' : 'bg-blue-200 text-blue-950'
                          }`}
                        >
                          {row.isMemo ? 'Estimate Memo' : 'Tax Invoice'}
                        </span>
                      </td>
                      {!selectedParty && <td className="py-1.5 px-2.5">{row.partyName}</td>}
                      <td className="py-1.5 px-2.5 text-right font-mono">{formatINR(row.billAmtPaise)}</td>
                      <td className="py-1.5 px-2.5 text-right font-mono text-emerald-800">{formatINR(row.paidPaise)}</td>
                      <td className="py-1.5 px-2.5 text-right font-mono font-extrabold text-amber-900">
                        {formatINR(row.pendingBalancePaise)}
                      </td>
                      <td className="py-1.5 px-2.5 text-[14px] text-slate-600">—</td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        ) : !selectedParty ? (
          <table className="w-full text-left border-collapse">
            <thead className="sticky top-0 z-10 bg-amber-200 border-b-2 border-amber-400 text-slate-900 text-[15px] font-bold">
              <tr>
                <th className="py-1.5 px-2.5 w-12 text-center">#</th>
                <th className="py-1.5 px-2.5">Customer / Party Name</th>
                <th className="py-1.5 px-2.5 w-40">Area</th>
                <th className="py-1.5 px-2.5 text-right w-32">Opening</th>
                <th className="py-1.5 px-2.5 text-right w-32">DebitAmt (₹)</th>
                <th className="py-1.5 px-2.5 text-right w-32">CreditAmt (₹)</th>
                <th className="py-1.5 px-2.5 text-right w-36">Closing Balance</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-200 text-[16px] text-slate-900 tabular-nums">
              {multiPartySummary.rows.length === 0 ? (
                <tr>
                  <td colSpan={7} className="py-8 text-center text-[16px] font-semibold text-slate-500">
                    No customers matched your selection.
                  </td>
                </tr>
              ) : (
                multiPartySummary.rows.map((r, idx) => (
                  <tr
                    key={r.party.id}
                    onClick={() => setSelectedPartyIds([r.party.id])}
                    className="hover:bg-amber-50/70 cursor-pointer font-semibold"
                  >
                    <td className="py-1.5 px-2.5 text-center font-mono text-[14px] text-slate-500">{idx + 1}</td>
                    <td className="py-1.5 px-2.5 font-bold text-blue-700 hover:underline">{r.party.name}</td>
                    <td className="py-1.5 px-2.5 text-[15px] text-slate-700">{r.party.area_name || '—'}</td>
                    <td className="py-1.5 px-2.5 text-right font-mono text-[15px] text-slate-700">
                      {formatINR(Math.abs(r.openingBalancePaise))} {r.openingBalancePaise < 0 ? 'Cr' : 'Dr'}
                    </td>
                    <td className="py-1.5 px-2.5 text-right font-mono">{formatINR(r.totalDebitsPaise)}</td>
                    <td className="py-1.5 px-2.5 text-right font-mono text-emerald-800">
                      {formatINR(r.totalCreditsPaise)}
                    </td>
                    <td
                      className={`py-1.5 px-2.5 text-right font-mono font-bold ${
                        r.closingBalancePaise > 0
                          ? 'text-amber-800'
                          : r.closingBalancePaise < 0
                            ? 'text-emerald-800'
                            : 'text-slate-600'
                      }`}
                    >
                      {formatINR(Math.abs(r.closingBalancePaise))} {r.closingBalancePaise < 0 ? 'Cr' : 'Dr'}
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        ) : (
          <table className="w-full text-left border-collapse">
            <thead className="sticky top-0 z-10 bg-amber-200 border-b-2 border-amber-400 text-slate-900 text-[15px] font-bold">
              <tr>
                <th className="py-1.5 px-2 w-10 text-center">Chk</th>
                <th className="py-1.5 px-2.5 w-32">RefNo</th>
                <th className="py-1.5 px-2.5 w-24">RefDate</th>
                <th className="py-1.5 px-2.5">Transaction Type</th>
                <th className="py-1.5 px-2.5 text-right w-32">DebitAmt (₹)</th>
                <th className="py-1.5 px-2.5 text-right w-32">CreditAmt (₹)</th>
                <th className="py-1.5 px-2.5 text-right w-24">Disc (₹)</th>
                <th className="py-1.5 px-2.5 text-right w-36">Closing (₹)</th>
                <th className="py-1.5 px-2.5 w-40">Remarks</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-200 text-[16px] text-slate-900 tabular-nums">
              <tr className="bg-slate-50 text-[15px] font-semibold">
                <td className="py-1.5 px-2 text-center text-slate-400">—</td>
                <td className="py-1.5 px-2.5 font-mono text-slate-600">B/F</td>
                <td className="py-1.5 px-2.5 font-mono text-slate-600">{fromDate || 'Opening'}</td>
                <td className="py-1.5 px-2.5">Opening Balance</td>
                <td className="py-1.5 px-2.5 text-right font-mono text-slate-500">—</td>
                <td className="py-1.5 px-2.5 text-right font-mono text-slate-500">—</td>
                <td className="py-1.5 px-2.5 text-right font-mono text-slate-500">—</td>
                <td className="py-1.5 px-2.5 text-right font-mono font-bold">
                  {formatINR(Math.abs(statement.openingBalancePaise))}{' '}
                  <span className="text-xs text-slate-600">{statement.openingBalancePaise < 0 ? 'Cr' : 'Dr'}</span>
                </td>
                <td className="py-1.5 px-2.5 text-slate-500">—</td>
              </tr>

              {statement.rows.length === 0 ? (
                <tr>
                  <td colSpan={9} className="py-8 text-center text-[16px] font-semibold text-slate-500">
                    No transactions in this period for {selectedParty.name}.
                  </td>
                </tr>
              ) : (
                statement.rows.map((row, rowIdx) => {
                  const canDelete = isDeletableMemoRow(row);
                  const isSelected = Boolean(row.invoiceId && selectedMemoIds.has(row.invoiceId));
                  const isFocused = rowIdx === focusedRowIdx;
                  const isTaxRow = row.voucherType === 'TAX_INVOICE';
                  const receiptId = (row as any).receiptId as string | undefined;
                  const isClickableRow = Boolean(row.invoiceId || receiptId);
                  return (
                    <tr
                      key={row.id}
                      data-ledger-row-idx={rowIdx}
                      onClick={(e) => {
                        setFocusedRowIdx(rowIdx);
                        if (!isClickableRow || shouldIgnoreRowClick(e)) return;
                        if (row.invoiceId) {
                          router.push(`/?edit=${encodeURIComponent(row.invoiceId)}`);
                        } else if (receiptId) {
                          router.push(`/cash-entry?receiptId=${encodeURIComponent(receiptId)}`);
                        }
                      }}
                      className={`font-semibold transition-colors ${
                        isClickableRow ? 'cursor-pointer' : 'cursor-default'
                      } ${
                        isSelected
                          ? 'bg-rose-100'
                          : row.isConvertedMemo
                            ? 'bg-slate-100/80 text-slate-600'
                            : isTaxRow
                              ? 'bg-blue-100/85 hover:bg-blue-100'
                              : 'bg-white hover:bg-amber-50/70'
                      } ${isFocused ? 'ring-2 ring-inset ring-slate-900' : ''}`}
                    >
                      <td className="py-1.5 px-2 text-center">
                        {canDelete && row.invoiceId ? (
                          <input
                            type="checkbox"
                            checked={isSelected}
                            onChange={() => {
                              setFocusedRowIdx(rowIdx);
                              setSelectedMemoIds((prev) => {
                                const next = new Set(prev);
                                if (next.has(row.invoiceId!)) next.delete(row.invoiceId!);
                                else next.add(row.invoiceId!);
                                return next;
                              });
                            }}
                            className="w-4 h-4 accent-[#DC2626] cursor-pointer"
                            title="Select Estimate Memo for deletion (F3)"
                          />
                        ) : (
                          <span className="text-xs text-slate-300">—</span>
                        )}
                      </td>
                      <td className="py-1.5 px-2.5 font-mono font-bold">
                        {row.invoiceId ? (
                          <button
                            type="button"
                            onClick={() => router.push(`/invoices?invoiceId=${encodeURIComponent(row.invoiceId!)}`)}
                            className="inline-flex items-center gap-1 text-blue-700 hover:underline cursor-pointer"
                            title="Open bill in All Bills"
                          >
                            <span>{row.docNumber}</span>
                            <ExternalLink className="w-3.5 h-3.5" />
                          </button>
                        ) : (
                          row.docNumber
                        )}
                      </td>
                      <td className="py-1.5 px-2.5 font-mono text-[15px] text-slate-700">
                        {formatLedgerDateDDMMYY(row.date)}
                      </td>
                      <td className="py-1.5 px-2.5">
                        {row.isConvertedMemo ? (
                          <div className="flex flex-wrap items-center gap-1.5">
                            <span>Estimate Memo #{row.docNumber}</span>
                            <span className="px-2 py-0.5 rounded-full bg-blue-100 border border-blue-300 text-xs font-bold text-blue-900">
                              Converted &rarr; {row.convertedInvoiceNumber || 'Tax Invoice'}
                            </span>
                          </div>
                        ) : (
                          row.particulars
                        )}
                      </td>
                      <td className="py-1.5 px-2.5 text-right font-mono">
                        {row.isConvertedMemo
                          ? '₹0.00'
                          : row.debitPaise > 0
                            ? formatINR(row.debitPaise)
                            : '—'}
                      </td>
                      <td className="py-1.5 px-2.5 text-right font-mono text-emerald-800">
                        {row.creditPaise > 0 ? formatINR(row.creditPaise) : '—'}
                      </td>
                      <td className="py-1.5 px-2.5 text-right font-mono text-slate-600">—</td>
                      <td className="py-1.5 px-2.5 text-right font-mono font-bold">
                        {formatINR(Math.abs(row.runningBalancePaise))}{' '}
                        <span className="text-xs text-slate-600">
                          {row.runningBalancePaise < 0 ? 'Cr' : 'Dr'}
                        </span>
                      </td>
                      <td className="py-1.5 px-2.5 text-[14px] text-slate-600 truncate max-w-[160px]">
                        {row.isConvertedMemo ? `Converted` : row.paymentStatus || '—'}
                      </td>
                    </tr>
                  );
                })
              )}

              <tr className="bg-slate-100 border-t-2 border-slate-300 font-bold text-[15px]">
                <td colSpan={4} className="py-1.5 px-2.5 text-right uppercase tracking-wider text-slate-700">
                  Period Totals &amp; Closing Balance
                </td>
                <td className="py-1.5 px-2.5 text-right font-mono">{formatINR(statement.totalDebitsPaise)}</td>
                <td className="py-1.5 px-2.5 text-right font-mono text-emerald-800">
                  {formatINR(statement.totalCreditsPaise)}
                </td>
                <td className="py-1.5 px-2.5 text-right font-mono text-slate-600">—</td>
                <td className="py-1.5 px-2.5 text-right font-mono">
                  {formatINR(Math.abs(statement.closingBalancePaise))}{' '}
                  <span className="text-xs text-slate-600">
                    {statement.closingBalancePaise < 0 ? 'Cr' : 'Dr'}
                  </span>
                </td>
                <td className="py-1.5 px-2.5" />
              </tr>
            </tbody>
          </table>
        )}
      </HighDensityLedgerShell>
      <MemoPinModal
        open={deletePinOpen}
        action="delete"
        memoLabel={`${selectedMemoIds.size} Estimate Memo${selectedMemoIds.size === 1 ? '' : 's'}`}
        storeId={storeId}
        invoiceIds={Array.from(selectedMemoIds)}
        storedHash={activeStore?.id === storeId ? activeStore.memo_delete_pin_hash ?? null : null}
        isLegacyDeleteBcrypt={
          activeStore?.id === storeId ? Boolean(activeStore.is_legacy_delete_bcrypt) : false
        }
        onClose={() => setDeletePinOpen(false)}
        onVerified={async ({ rawPin, pinHash, deferredToServerBcrypt }) => {
          const uuidRe = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
          const idsToDelete = Array.from(selectedMemoIds).filter((id) => uuidRe.test(id));
          if (idsToDelete.length === 0) {
            throw new Error('No valid Estimate Memo IDs selected for deletion.');
          }
          const isOnline = typeof navigator === 'undefined' ? true : navigator.onLine;
          let deletedCount = 0;

          for (const invId of idsToDelete) {
            const matchedRow =
              statement.rows.find((r) => r.invoiceId === invId) ||
              billwiseRows.find((r) => r.invoiceId === invId);
            const matchedDocNo =
              matchedRow && 'docNumber' in matchedRow
                ? matchedRow.docNumber
                : matchedRow?.refNo;
            if (isOnline && isSupabaseConfigured() && supabase) {
              const { data, error } = await supabase.rpc('delete_invoice_with_pin_atomic', {
                p_store_id: storeId,
                p_invoice_id: invId,
                p_approval_pin: deferredToServerBcrypt ? rawPin : null,
                p_reason: '',
                p_delete_pin_hash: deferredToServerBcrypt ? null : pinHash,
              });
              if (error) {
                console.error('[MAS Delete Error]', {
                  code: error.code,
                  message: error.message,
                  details: error.details,
                  hint: error.hint,
                  ids: idsToDelete,
                });
                throw new Error(formatUserError(error).message);
              }
              if (data && typeof data === 'object' && 'success' in data && !(data as any).success) {
                throw new Error((data as any).message || 'Delete Memo PIN rejected.');
              }
              deletedCount += 1;
            } else {
              await applyOfflineMemoDelete({
                storeId,
                invoiceId: invId,
                invoiceNumber: matchedDocNo,
                reason: '',
                deletePinHash: pinHash,
              });
              deletedCount += 1;
            }
          }

          setDeletePinOpen(false);
          setSelectedMemoIds(new Set());
          await Promise.all([
            queryClient.invalidateQueries({ queryKey: ['customer-ledger'] }),
            queryClient.invalidateQueries({ queryKey: ['area-ledger'] }),
            queryClient.invalidateQueries({ queryKey: ['salesperson-ledger'] }),
            queryClient.invalidateQueries({ queryKey: ['invoices'] }),
            queryClient.invalidateQueries({ queryKey: ['parties'] }),
            queryClient.invalidateQueries({ queryKey: ['products'] }),
            queryClient.invalidateQueries({ queryKey: ['cash-entry'] }),
            queryClient.invalidateQueries({ queryKey: ['receipt-vouchers'] }),
            queryClient.invalidateQueries({ queryKey: ['collections'] }),
            queryClient.invalidateQueries({ queryKey: ['reports'] }),
            queryClient.invalidateQueries({ queryKey: ['billing-history'] }),
          ]);
          if (typeof window !== 'undefined') {
            window.dispatchEvent(
              new CustomEvent('mas-financial-invalidated', {
                detail: { source: 'VOID_MEMO', timestamp: Date.now() },
              })
            );
          }
          showBanner(`Deleted ${deletedCount} Estimate Memo${deletedCount === 1 ? '' : 's'} cleanly.`);
        }}
      />
    </>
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
