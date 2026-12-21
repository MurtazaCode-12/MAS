'use client';

import React, { Suspense, useCallback, useEffect, useMemo, useState } from 'react';
import { useRouter, useSearchParams } from 'next/navigation';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
  BookOpen,
  Calendar,
  Download,
  ExternalLink,
  MessageCircle,
  Printer,
  RefreshCw,
  Trash2,
  UserCheck,
} from 'lucide-react';
import { supabase, isSupabaseConfigured } from '@/lib/supabase';
import { useTenantConfig } from '@/context/TenantConfigContext';
import { INITIAL_MOCK_STORE } from '@/lib/mock-data';
import { formatINR } from '@/lib/money';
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
  computeCustomerLedgerStatement,
  computeSeparateVoucherPendingTotals,
  formatLedgerDateDDMMYY,
  isMemoVoucherType,
  type CustomerLedgerTxRow,
  type LedgerInvoiceInput,
  type LedgerPartyInput,
  type LedgerPaymentInput,
} from '@/lib/ledger-utils';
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
  const [actionBanner, setActionBanner] = useState<{ type: 'success' | 'error'; message: string } | null>(null);
  const [isSendingWa, setIsSendingWa] = useState(false);
  const [focusedRowIdx, setFocusedRowIdx] = useState<number>(0);
  const [selectedMemoIds, setSelectedMemoIds] = useState<Set<string>>(() => new Set());
  const [deletePinOpen, setDeletePinOpen] = useState(false);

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

  const handlePrintStatement = async () => {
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
              Opening Balance, Estimate Memos (incl. converted), Tax Invoices, Receipts &amp; Running Balance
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
            disabled={selectedParties.length === 0}
            onClick={() => void handlePrintStatement()}
            className="h-10 px-3.5 bg-white hover:bg-[#F1F5F9] border border-[#E2E8F0] rounded-[6px] text-xs font-semibold text-[#0F172A] inline-flex items-center gap-1.5 disabled:opacity-50 cursor-pointer"
          >
            <Printer className="w-3.5 h-3.5 text-[#2563EB]" />
            <span>Print</span>
          </button>
          <button
            type="button"
            disabled={selectedParties.length === 0}
            onClick={handleExportPdf}
            className="h-10 px-3.5 bg-[#2563EB] hover:bg-[#1D4ED8] text-white rounded-[6px] text-xs font-semibold inline-flex items-center gap-1.5 disabled:opacity-50 cursor-pointer"
          >
            <Download className="w-3.5 h-3.5" />
            <span>Export PDF</span>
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
      <div className="bg-amber-100 border-2 border-amber-300 rounded-xl p-3.5 grid grid-cols-1 md:grid-cols-12 gap-3 items-end">
        <div className="md:col-span-5 space-y-1">
          <label className="block text-[15px] font-bold text-slate-900">
            Select Customers ({parties.length} Total)
          </label>
          <MultiSelectFilter
            label="Customers"
            allLabel="All Customers"
            options={partyMultiOptions}
            selectedValues={selectedPartyIds}
            onChange={setSelectedPartyIds}
            placeholder="Search customer name or area..."
          />
        </div>

        <div className="md:col-span-3 space-y-1">
          <label className="block text-[13px] font-bold uppercase tracking-wider text-[#475569]">
            Voucher Scope
          </label>
          <div className="inline-flex w-full rounded-[6px] border border-[#CBD5E1] bg-[#F8FAFC] p-0.5">
            {([
              { id: 'ALL', label: 'All' },
              { id: 'PAKKA_GST', label: 'Tax Invoices' },
              { id: 'KACCHA_ESTIMATE', label: 'Estimate Memos' },
            ] as const).map((opt) => (
              <button
                key={opt.id}
                type="button"
                onClick={() => setVoucherScope(opt.id)}
                className={`flex-1 h-[38px] px-2 rounded-[4px] text-[13px] font-bold transition-colors cursor-pointer whitespace-nowrap ${
                  voucherScope === opt.id
                    ? opt.id === 'PAKKA_GST'
                      ? 'bg-[#2563EB] text-white'
                      : opt.id === 'KACCHA_ESTIMATE'
                      ? 'bg-[#334155] text-white'
                      : 'bg-[#0F172A] text-white'
                    : 'text-[#475569] hover:text-[#0F172A]'
                }`}
              >
                {opt.label}
              </button>
            ))}
          </div>
        </div>

        <div className="md:col-span-4 grid grid-cols-2 gap-2">
          <div className="space-y-1">
            <label className="block text-[11px] font-semibold uppercase tracking-wider text-[#64748B]">
              From Date
            </label>
            <input
              type="date"
              value={fromDate}
              onChange={(e) => setFromDate(e.target.value)}
              className="w-full h-[38px] px-2.5 bg-white border border-[#CBD5E1] rounded-[6px] text-xs font-mono text-[#0F172A] mas-focus-ring"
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
              className="w-full h-[38px] px-2.5 bg-white border border-[#CBD5E1] rounded-[6px] text-xs font-mono text-[#0F172A] mas-focus-ring"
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
            <button
              type="button"
              onClick={() => setBillwiseMode((prev) => !prev)}
              className={`h-8 px-3.5 rounded-[6px] border-2 text-[13px] font-bold transition-colors cursor-pointer ml-2 ${
                billwiseMode
                  ? 'bg-indigo-600 text-white border-indigo-700 shadow-sm'
                  : 'bg-white text-indigo-800 border-indigo-300 hover:bg-indigo-50'
              }`}
              title="Show only pending Tax Invoices and Estimate Memos with Balance Due > 0"
            >
              {billwiseMode ? '✓ Billwise Balance (Pending Only)' : 'Billwise Balance'}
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

      {/* KPI Cards (incl. Separate Tax Invoice vs Estimate Memo Pending) */}
      <div className="grid grid-cols-2 lg:grid-cols-6 gap-3">
        <div className="bg-white border border-[#E2E8F0] rounded-[8px] px-4 py-3">
          <div className="text-[11px] font-semibold uppercase tracking-wider text-[#64748B]">
            Opening Balance
          </div>
          <div className="text-[18px] font-bold font-mono tabular-nums text-[#0F172A] mt-1">
            {formatINR(Math.abs(activeTotals.openingBalancePaise))}{' '}
            <span className="text-xs font-semibold text-[#64748B]">
              {activeTotals.openingBalancePaise < 0 ? 'Cr' : 'Dr'}
            </span>
          </div>
        </div>

        <div className="bg-white border border-[#E2E8F0] rounded-[8px] px-4 py-3">
          <div className="text-[11px] font-semibold uppercase tracking-wider text-[#64748B]">
            Total Debits (Billed)
          </div>
          <div className="text-[18px] font-bold font-mono tabular-nums text-[#0F172A] mt-1">
            {formatINR(activeTotals.totalDebitsPaise)}
          </div>
        </div>

        <div className="bg-white border border-[#E2E8F0] rounded-[8px] px-4 py-3">
          <div className="text-[11px] font-semibold uppercase tracking-wider text-[#64748B]">
            Total Credits (Paid)
          </div>
          <div className="text-[18px] font-bold font-mono tabular-nums text-[#047857] mt-1">
            {formatINR(activeTotals.totalCreditsPaise)}
          </div>
        </div>

        <div className="bg-white border border-[#E2E8F0] rounded-[8px] px-4 py-3">
          <div className="text-[11px] font-semibold uppercase tracking-wider text-[#64748B]">
            Closing Balance
          </div>
          <div
            className={`text-[18px] font-bold font-mono tabular-nums mt-1 ${
              activeTotals.closingBalancePaise > 0
                ? 'text-[#B45309]'
                : activeTotals.closingBalancePaise < 0
                ? 'text-[#047857]'
                : 'text-[#0F172A]'
            }`}
          >
            {formatINR(Math.abs(activeTotals.closingBalancePaise))}{' '}
            <span className="text-xs font-semibold">
              {activeTotals.closingBalancePaise < 0 ? 'Cr' : 'Dr'}
            </span>
          </div>
        </div>

        <div className="bg-blue-100 border-2 border-blue-400 rounded-xl px-4 py-3">
          <div className="text-[15px] font-bold uppercase tracking-wider text-blue-950">
            Tax Invoice Totals
          </div>
          <div className="text-[26px] leading-tight font-extrabold font-mono tabular-nums text-blue-950 mt-1">
            {formatINR(pendingSplit.taxInvoicePendingPaise)}
            <span className="text-[13px] font-bold ml-1.5 uppercase">Pending</span>
          </div>
          <div className="mt-1 flex flex-wrap gap-x-3 gap-y-0.5 text-[13px] font-semibold text-blue-900 font-mono tabular-nums">
            <span>Billed: {formatINR(pendingSplit.taxInvoiceBilledPaise)}</span>
            <span>Paid: {formatINR(pendingSplit.taxInvoicePaidPaise)}</span>
          </div>
        </div>

        <div className="bg-amber-200/80 border-2 border-amber-400 rounded-xl px-4 py-3">
          <div className="text-[15px] font-bold uppercase tracking-wider text-amber-950">
            Estimate Memo Totals
          </div>
          <div className="text-[26px] leading-tight font-extrabold font-mono tabular-nums text-amber-950 mt-1">
            {formatINR(pendingSplit.estimateMemoPendingPaise)}
            <span className="text-[13px] font-bold ml-1.5 uppercase">Pending</span>
          </div>
          <div className="mt-1 flex flex-wrap gap-x-3 gap-y-0.5 text-[13px] font-semibold text-amber-900 font-mono tabular-nums">
            <span>Billed: {formatINR(pendingSplit.estimateMemoBilledPaise)}</span>
            <span>Paid: {formatINR(pendingSplit.estimateMemoPaidPaise)}</span>
          </div>
        </div>
      </div>

      {/* Statement Ledger Table (Billwise Balance OR 1 customer itemized statement OR multi-customer summary) */}
      <div className="bg-white border border-[#E2E8F0] rounded-[8px] overflow-hidden">
        {isLoading ? (
          <div className="p-4">
            <SkeletonLoader rows={6} variant="table" />
          </div>
        ) : billwiseMode ? (
          <div className="overflow-x-auto">
            <div className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 bg-indigo-50 border-b border-indigo-200 text-xs">
              <div className="text-indigo-950 font-semibold text-[14px]">
                Billwise Balance — Pending Invoices &amp; Memos ({billwiseRows.length}) &bull;{' '}
                <span className="text-xs font-medium text-indigo-800">
                  ↑/↓ Navigate &bull; F3 Toggle Memo &bull; F1 Select All Memos &bull; Del Delete Selected
                </span>
              </div>
              {selectedMemoIds.size > 0 && (
                <button
                  type="button"
                  onClick={() => setDeletePinOpen(true)}
                  className="h-8 px-3 bg-[#DC2626] hover:bg-[#B91C1C] text-white rounded-[6px] text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                  <span>Delete Selected ({selectedMemoIds.size})</span>
                </button>
              )}
            </div>
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="bg-amber-200/70 border-b-2 border-amber-300 text-[15px] font-bold text-slate-900">
                  <th className="py-2.5 px-2 w-10 text-center">Sel</th>
                  <th className="py-2.5 px-3 w-36">RefNo</th>
                  <th className="py-2.5 px-3 w-28">Date</th>
                  <th className="py-2.5 px-3 w-36">Type</th>
                  {!selectedParty && <th className="py-2.5 px-3">Customer</th>}
                  <th className="py-2.5 px-3 text-right w-36">Bill Amt (₹)</th>
                  <th className="py-2.5 px-3 text-right w-36">Paid / Adjusted (₹)</th>
                  <th className="py-2.5 px-3 text-right w-40">Pending Balance (₹)</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#E2E8F0] text-[16px]">
                {billwiseRows.length === 0 ? (
                  <tr>
                    <td colSpan={selectedParty ? 7 : 8} className="py-8 text-center text-[16px] font-medium text-[#64748B]">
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
                        onClick={() => setFocusedRowIdx(rowIdx)}
                        className={`transition-colors font-semibold ${
                          isSelected
                            ? 'bg-rose-100'
                            : !row.isMemo
                              ? 'bg-blue-100/70 hover:bg-blue-100'
                              : 'bg-white hover:bg-amber-50/70'
                        } ${isFocused ? 'ring-2 ring-inset ring-slate-900' : ''}`}
                      >
                        <td className="py-2.5 px-2 text-center">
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
                            <span className="text-xs text-[#CBD5E1]">—</span>
                          )}
                        </td>
                        <td className="py-2.5 px-3 font-mono font-bold text-[#0F172A]">
                          <button
                            type="button"
                            onClick={() => router.push(`/invoices?invoiceId=${encodeURIComponent(row.invoiceId)}`)}
                            className="inline-flex items-center gap-1 text-[#2563EB] hover:underline cursor-pointer"
                          >
                            <span>{row.refNo}</span>
                            <ExternalLink className="w-3.5 h-3.5" />
                          </button>
                        </td>
                        <td className="py-2.5 px-3 font-mono text-[15px] text-[#475569]">
                          {row.dateDDMMYY}
                        </td>
                        <td className="py-2.5 px-3">
                          <span
                            className={`inline-block px-2 py-0.5 rounded text-xs font-bold ${
                              row.isMemo
                                ? 'bg-amber-200 text-amber-950'
                                : 'bg-blue-200 text-blue-950'
                            }`}
                          >
                            {row.isMemo ? 'Estimate Memo' : 'Tax Invoice'}
                          </span>
                        </td>
                        {!selectedParty && (
                          <td className="py-2.5 px-3 text-[#0F172A]">{row.partyName}</td>
                        )}
                        <td className="py-2.5 px-3 text-right font-mono tabular-nums text-[#0F172A]">
                          {formatINR(row.billAmtPaise)}
                        </td>
                        <td className="py-2.5 px-3 text-right font-mono tabular-nums text-[#047857]">
                          {formatINR(row.paidPaise)}
                        </td>
                        <td className="py-2.5 px-3 text-right font-mono tabular-nums font-extrabold text-[#B45309]">
                          {formatINR(row.pendingBalancePaise)}
                        </td>
                      </tr>
                    );
                  })
                )}
              </tbody>
            </table>
          </div>
        ) : !selectedParty ? (
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="bg-[#F8FAFC] border-b border-[#E2E8F0] text-[11px] font-semibold uppercase tracking-wider text-[#475569]">
                  <th className="py-2.5 px-3 w-12 text-center">#</th>
                  <th className="py-2.5 px-3">Customer / Party Name</th>
                  <th className="py-2.5 px-3 w-40">Area</th>
                  <th className="py-2.5 px-3 text-right w-32">Opening</th>
                  <th className="py-2.5 px-3 text-right w-32">Debits (₹)</th>
                  <th className="py-2.5 px-3 text-right w-32">Credits (₹)</th>
                  <th className="py-2.5 px-3 text-right w-36">Closing Balance</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#E2E8F0] text-sm">
                {multiPartySummary.rows.length === 0 ? (
                  <tr>
                    <td colSpan={7} className="py-8 text-center text-sm text-[#64748B]">
                      No customers matched your selection.
                    </td>
                  </tr>
                ) : (
                  multiPartySummary.rows.map((r, idx) => (
                    <tr
                      key={r.party.id}
                      onClick={() => setSelectedPartyIds([r.party.id])}
                      className="hover:bg-[#F8FAFC] cursor-pointer transition-colors"
                    >
                      <td className="py-2 px-3 text-center font-mono text-xs text-[#64748B]">{idx + 1}</td>
                      <td className="py-2 px-3 font-semibold text-[#2563EB] hover:underline">
                        {r.party.name}
                      </td>
                      <td className="py-2 px-3 text-xs text-[#475569]">{r.party.area_name || '—'}</td>
                      <td className="py-2 px-3 text-right font-mono tabular-nums text-xs text-[#475569]">
                        {formatINR(Math.abs(r.openingBalancePaise))} {r.openingBalancePaise < 0 ? 'Cr' : 'Dr'}
                      </td>
                      <td className="py-2 px-3 text-right font-mono tabular-nums font-medium text-[#0F172A]">
                        {formatINR(r.totalDebitsPaise)}
                      </td>
                      <td className="py-2 px-3 text-right font-mono tabular-nums font-semibold text-[#047857]">
                        {formatINR(r.totalCreditsPaise)}
                      </td>
                      <td
                        className={`py-2 px-3 text-right font-mono tabular-nums font-bold ${
                          r.closingBalancePaise > 0
                            ? 'text-[#B45309]'
                            : r.closingBalancePaise < 0
                            ? 'text-[#047857]'
                            : 'text-[#64748B]'
                        }`}
                      >
                        {formatINR(Math.abs(r.closingBalancePaise))} {r.closingBalancePaise < 0 ? 'Cr' : 'Dr'}
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        ) : (
          <div className="overflow-x-auto">
            <div className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 bg-[#F8FAFC] border-b border-[#E2E8F0] text-xs">
              <div className="text-[#475569] font-medium">
                <span className="font-semibold text-[#0F172A]">Keyboard:</span>{' '}
                <kbd className="px-1.5 py-0.5 bg-white border border-[#CBD5E1] rounded font-mono text-[11px]">↑/↓</kbd> Navigate &bull;{' '}
                <kbd className="px-1.5 py-0.5 bg-white border border-[#CBD5E1] rounded font-mono text-[11px]">F3</kbd> Toggle Memo &bull;{' '}
                <kbd className="px-1.5 py-0.5 bg-white border border-[#CBD5E1] rounded font-mono text-[11px]">F1</kbd> Select All Memos &bull;{' '}
                <kbd className="px-1.5 py-0.5 bg-white border border-[#CBD5E1] rounded font-mono text-[11px]">Del</kbd> Delete Selected
              </div>
              {selectedMemoIds.size > 0 && (
                <button
                  type="button"
                  onClick={() => setDeletePinOpen(true)}
                  className="h-8 px-3 bg-[#DC2626] hover:bg-[#B91C1C] text-white rounded-[6px] text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                  <span>Delete Selected ({selectedMemoIds.size})</span>
                </button>
              )}
            </div>
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="bg-amber-200/70 border-b-2 border-amber-300 text-[15px] font-bold text-slate-900">
                  <th className="py-2.5 px-2 w-10 text-center">Sel</th>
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
                  <td className="py-2 px-2 text-center text-[#94A3B8]">—</td>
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
                    <td colSpan={7} className="py-8 text-center text-sm text-[#64748B]">
                      No transactions in this period for {selectedParty.name}.
                    </td>
                  </tr>
                ) : (
                  statement.rows.map((row, rowIdx) => {
                    const canDelete = isDeletableMemoRow(row);
                    const isSelected = Boolean(row.invoiceId && selectedMemoIds.has(row.invoiceId));
                    const isFocused = rowIdx === focusedRowIdx;
                    const isTaxRow = row.voucherType === 'TAX_INVOICE';
                    return (
                    <tr
                      key={row.id}
                      onClick={() => setFocusedRowIdx(rowIdx)}
                      className={`transition-colors text-[15px] ${
                        isSelected
                          ? 'bg-rose-100'
                          : row.isConvertedMemo
                          ? 'bg-slate-100/70'
                          : isTaxRow
                          ? 'bg-blue-100/80 hover:bg-blue-100'
                          : 'bg-white hover:bg-amber-50/70'
                      } ${isFocused ? 'ring-2 ring-inset ring-slate-900' : ''}`}
                    >
                      <td className="py-2 px-2 text-center">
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
                          <span className="text-[11px] text-[#CBD5E1]">—</span>
                        )}
                      </td>
                      <td className="py-2 px-3 font-mono text-xs text-[#475569]">
                        {formatLedgerDateDDMMYY(row.date)}
                      </td>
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
                      <td className="py-2 px-3 text-[#0F172A]">
                        {row.isConvertedMemo ? (
                          <div className="flex flex-wrap items-center gap-1.5">
                            <span className="font-medium text-[#334155]">
                              Estimate Memo #{row.docNumber}
                            </span>
                            {typeof row.memoOriginalAmountPaise === 'number' && row.memoOriginalAmountPaise > 0 && (
                              <span className="text-xs font-mono text-[#64748B]">
                                (Orig: {formatINR(row.memoOriginalAmountPaise)})
                              </span>
                            )}
                            {row.paymentStatus && (
                              <span className="px-1.5 py-0.5 rounded bg-[#F1F5F9] border border-[#E2E8F0] text-[10px] font-semibold text-[#475569]">
                                {row.paymentStatus}
                              </span>
                            )}
                            <span className="px-2 py-0.5 rounded-full bg-[#EFF6FF] border border-[#DBEAFE] text-[11px] font-semibold text-[#1D4ED8]">
                              Converted &rarr; {row.convertedInvoiceNumber || 'Tax Invoice'}
                            </span>
                          </div>
                        ) : (
                          row.particulars
                        )}
                      </td>
                      <td className="py-2 px-3 text-right font-mono tabular-nums font-medium text-[#0F172A]">
                        {row.isConvertedMemo ? (
                          <span className="text-xs text-[#64748B]" title="Converted to Tax Invoice — ₹0 impact to avoid double-counting">
                            ₹0.00
                          </span>
                        ) : row.debitPaise > 0 ? (
                          formatINR(row.debitPaise)
                        ) : (
                          '—'
                        )}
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
                    );
                  })
                )}

                <tr className="bg-[#F8FAFC] border-t-2 border-[#E2E8F0] font-bold">
                  <td colSpan={4} className="py-2.5 px-3 text-right text-xs uppercase tracking-wider text-[#475569]">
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
          const idsToDelete = Array.from(selectedMemoIds);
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
                p_reason: 'Deleted from Customer Ledger with Delete Memo PIN',
                p_delete_pin_hash: deferredToServerBcrypt ? null : pinHash,
              });
              if (error) {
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
                reason: 'Deleted from Customer Ledger (Offline)',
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
