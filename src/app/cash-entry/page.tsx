'use client';

import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { useMasterData } from '@/context/MasterDataContext';
import { useTenantConfig } from '@/context/TenantConfigContext';
import { ModuleErrorBoundary } from '@/components/ModuleErrorBoundary';
import AutoCompleteInput, { AutoCompleteOption } from '@/components/AutoCompleteInput';
import WhatsAppMultiNumberModal from '@/components/modals/WhatsAppMultiNumberModal';
import MemoPinModal from '@/components/MemoPinModal';
import DateInputDDMMYY from '@/components/DateInputDDMMYY';
import { shouldIgnoreRowClick } from '@/lib/row-click';
import { supabase, isSupabaseConfigured } from '@/lib/supabase';
import { CachedParty, getCachedServerInvoicesForOffline, generateUUID, queueOrSaveReceiptVoucher } from '@/lib/offline-store';
import { syncAccountingState } from '@/lib/sync-accounting-state';
import { formatINR, toPaise, toRupees } from '@/lib/money';
import { formatUserError } from '@/lib/format-user-error';
import { printHtmlDocumentSafely } from '@/lib/print-engine';
import { extractPartyPhoneNumbers, type PartyPhoneCandidate } from '@/lib/dispatch-utils';
import { sendDocumentOnWhatsApp } from '@/lib/whatsapp-share';
import {
  CashEntryBillRow,
  CashEntryOpenBillInput,
  allocateReceiptFifo,
  applyRowManualAdjust,
  applyRowManualDiscPct,
  buildInitialCashEntryRows,
  buildReceiptVoucherPrintHtml,
  computeReceiptSummary,
  formatShortDateDDMMYY,
  generateReceiptVoucherPdfBlob,
  toggleCashEntryRowSelection,
} from '@/lib/cash-receipt-utils';
import {
  Banknote,
  Search,
  Printer,
  MessageCircle,
  Save,
  PlusCircle,
  CheckCircle2,
  AlertTriangle,
  Loader2,
  X,
  Sparkles,
  Trash2,
} from 'lucide-react';

interface SavedReceiptListItem {
  id: string;
  receipt_number: string;
  receipt_date: string;
  party_id: string;
  payment_mode: string;
  net_total_paise: number;
  total_adjusted_paise: number;
  total_discount_paise: number;
  excess_on_account_paise: number;
  narration?: string | null;
  status?: string | null;
  party?: { id?: string; name?: string | null; area?: string | null } | null;
  receipt_allocations?: Array<{
    invoice_id: string;
    adjust_paise: number;
    discount_percent?: number;
    discount_paise?: number;
    remarks?: string | null;
  }>;
}

const PAYMENT_MODE_OPTIONS: AutoCompleteOption[] = [
  { value: 'CASH', label: 'Cash Counter', keywords: 'cash' },
  { value: 'UPI', label: 'UPI / QR Code', keywords: 'upi qr gpay phonepe' },
  { value: 'BANK_TRANSFER', label: 'Bank Transfer (NEFT / RTGS / IMPS)', keywords: 'bank neft rtgs imps' },
  { value: 'CHEQUE', label: 'Cheque / DD', keywords: 'cheque chq dd' },
];

function CashEntryWorkspace() {
  const queryClient = useQueryClient();
  const { parties } = useMasterData();
  const { activeStore, isReadOnlyLicense } = useTenantConfig();
  const activeStoreId = activeStore?.id || '';
  const storeName = activeStore?.trade_name || activeStore?.name || 'MCODES ENTERPRISE';

  const todayIso = new Date().toISOString().split('T')[0];

  const [loadedReceiptId, setLoadedReceiptId] = useState<string | null>(null);
  const [receiptNumber, setReceiptNumber] = useState<string>('AUTO');
  const [receiptDate, setReceiptDate] = useState<string>(todayIso);
  const [selectedPartyId, setSelectedPartyId] = useState<string>('');
  const [paymentMode, setPaymentMode] = useState<string>('CASH');
  const [netTotalRupees, setNetTotalRupees] = useState<string>('');
  const [narration, setNarration] = useState<string>('');
  const [rows, setRows] = useState<CashEntryBillRow[]>([]);
  const [selectedRowIds, setSelectedRowIds] = useState<Record<string, boolean>>({});

  const [loadingBills, setLoadingBills] = useState(false);
  const [saving, setSaving] = useState(false);
  const [flashMsg, setFlashMsg] = useState<{ type: 'success' | 'error' | 'warning'; text: string } | null>(null);

  const [showSearchModal, setShowSearchModal] = useState(false);
  const [searchList, setSearchList] = useState<SavedReceiptListItem[]>([]);
  const [searchLoading, setSearchLoading] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');
  const [receiptToDelete, setReceiptToDelete] = useState<{ id: string; receipt_number: string } | null>(null);

  const [waModalState, setWaModalState] = useState<{
    candidates: PartyPhoneCandidate[];
    receiptNo: string;
    pdfBlob: Blob;
    party: CachedParty;
  } | null>(null);

  const idempotencyKeyRef = useRef<string>(generateUUID());
  const netInputRef = useRef<HTMLInputElement>(null);

  const partyOptions: AutoCompleteOption[] = useMemo(() => {
    return [...parties]
      .filter((p) => {
        if ((p as any).is_system_cash || (p as any).is_cash_counter || p.name?.trim().toUpperCase() === 'CASH') return false;
        const code = String(p.code || '').trim().toUpperCase();
        return code !== 'CASH-COUNTER' && code !== 'CUST-CASH';
      })
      .sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: 'base' }))
      .map((p) => ({
        value: p.id,
        label: p.name,
        sublabel: [p.area_name || p.city, p.phone].filter(Boolean).join(' • '),
        keywords: `${p.name} ${p.code || ''} ${p.phone || ''} ${p.area_name || ''}`,
      }));
  }, [parties]);

  const selectedParty = useMemo(
    () => parties.find((p) => p.id === selectedPartyId) || null,
    [parties, selectedPartyId]
  );

  const partyAddress = useMemo(() => {
    if (!selectedParty) return '';
    return (
      selectedParty.office_address ||
      selectedParty.billing_address ||
      [selectedParty.address_line1, selectedParty.address_line2, selectedParty.city, selectedParty.state]
        .filter(Boolean)
        .join(', ') ||
      selectedParty.area_name ||
      ''
    );
  }, [selectedParty]);

  const partyContactsLabel = useMemo(() => {
    if (!selectedParty) return '';
    return extractPartyPhoneNumbers(selectedParty)
      .map((c) => c.raw)
      .join(' / ');
  }, [selectedParty]);

  const loadPartyOpenBills = useCallback(
    async (
      partyId: string,
      existingAllocations?: SavedReceiptListItem['receipt_allocations'],
      autoFifoNetPaise?: number
    ) => {
      if (!partyId || !activeStoreId) {
        setRows([]);
        return;
      }
      setLoadingBills(true);
      try {
        let fetchedBills: CashEntryOpenBillInput[] = [];
        const isOnline = typeof navigator === 'undefined' ? true : navigator.onLine && isSupabaseConfigured();
        if (isOnline && supabase) {
          const { data, error } = await supabase
            .from('invoices')
            .select(
              'id, invoice_number, invoice_date, invoice_type, total_paise, paid_amount_paise, due_date, is_converted, status'
            )
            .eq('store_id', activeStoreId)
            .eq('party_id', partyId)
            .neq('status', 'CANCELLED')
            .neq('status', 'VOIDED')
            .or('is_converted.is.null,is_converted.eq.false')
            .order('invoice_date', { ascending: true })
            .order('created_at', { ascending: true });
          if (!error && Array.isArray(data)) {
            fetchedBills = data as CashEntryOpenBillInput[];
          }
        }

        if (fetchedBills.length === 0) {
          const cached = await getCachedServerInvoicesForOffline(activeStoreId);
          fetchedBills = (cached || []).filter(
            (b: any) =>
              b?.party_id === partyId &&
              b?.status !== 'CANCELLED' &&
              b?.status !== 'VOIDED' &&
              !b?.is_converted
          );
        }

        // When modifying a saved receipt, restore each previously allocated bill's paid_amount_paise
        // prior to this receipt so ClosingAmt & remaining due match the server Modify transaction.
        const adjustedBills = existingAllocations?.length
          ? fetchedBills.map((b) => {
              const prev = existingAllocations.find((a) => a.invoice_id === b.id);
              if (!prev) return b;
              const prevSettled =
                Math.max(0, Math.round(Number(prev.adjust_paise || 0))) +
                Math.max(0, Math.round(Number(prev.discount_paise || 0)));
              return {
                ...b,
                paid_amount_paise: Math.max(0, Number(b.paid_amount_paise || 0) - prevSettled),
              };
            })
          : fetchedBills;

        const baseRows = buildInitialCashEntryRows(adjustedBills, existingAllocations);
        if (autoFifoNetPaise !== undefined && !existingAllocations) {
          const allocated = allocateReceiptFifo(baseRows, autoFifoNetPaise);
          setRows(allocated);
          const nextChecked: Record<string, boolean> = {};
          for (const r of allocated) {
            if (r.adjustAmtPaise > 0 || r.discountPaise > 0) nextChecked[r.invoiceId] = true;
          }
          setSelectedRowIds(nextChecked);
        } else {
          setRows(baseRows);
          const nextChecked: Record<string, boolean> = {};
          for (const r of baseRows) {
            if (r.adjustAmtPaise > 0 || r.discountPaise > 0) nextChecked[r.invoiceId] = true;
          }
          setSelectedRowIds(nextChecked);
        }
      } catch (err) {
        setFlashMsg({ type: 'error', text: formatUserError(err).message });
      } finally {
        setLoadingBills(false);
      }
    },
    [activeStoreId]
  );

  const overdueBalancePaise = useMemo(() => {
    const today = todayIso;
    return rows.reduce((sum, r) => {
      if (r.rawDate && r.rawDate < today) {
        return sum + Math.max(0, r.balanceDueBeforePaise);
      }
      return sum;
    }, 0);
  }, [rows, todayIso]);

  const netTotalPaise = useMemo(() => toPaise(netTotalRupees), [netTotalRupees]);
  const summary = useMemo(() => computeReceiptSummary(rows, netTotalPaise), [rows, netTotalPaise]);

  const handleResetNew = () => {
    idempotencyKeyRef.current = generateUUID();
    setLoadedReceiptId(null);
    setReceiptNumber('AUTO');
    setReceiptDate(todayIso);
    setPaymentMode('CASH');
    setNetTotalRupees('');
    setNarration('');
    setSelectedRowIds({});
    if (selectedPartyId) {
      void loadPartyOpenBills(selectedPartyId, undefined, 0);
    } else {
      setRows([]);
    }
    setFlashMsg(null);
  };

  const handlePartyChange = (nextPartyId: string) => {
    idempotencyKeyRef.current = generateUUID();
    setLoadedReceiptId(null);
    setReceiptNumber('AUTO');
    setSelectedPartyId(nextPartyId);
    setSelectedRowIds({});
    setFlashMsg(null);
    // Manual Selection default: keep AdjustAmt at 0 until user ticks rows or clicks Smart Auto-Fill
    void loadPartyOpenBills(nextPartyId, undefined, 0);
  };

  const handleNetTotalChange = (rawVal: string) => {
    // Manual Selection default: keep existing row AdjustAmt values untouched on keystroke (0 by default)
    setNetTotalRupees(rawVal);
  };

  const handleToggleRowCheckbox = (rowIdx: number, checked: boolean) => {
    const row = rows[rowIdx];
    if (!row) return;
    setRows((prev) => toggleCashEntryRowSelection(prev, rowIdx, checked, netTotalPaise));
    setSelectedRowIds((prev) => ({
      ...prev,
      [row.invoiceId]: checked,
    }));
  };

  const handleSmartAutoFill = () => {
    if (!selectedPartyId || rows.length === 0) return;
    if (netTotalPaise <= 0) {
      setFlashMsg({ type: 'warning', text: 'Enter Net Total (Cr) first, then click Smart Auto-Fill (Oldest First).' });
      netInputRef.current?.focus();
      return;
    }
    const resetRows = rows.map((r) => ({
      ...r,
      discPct: 0,
      discountPaise: 0,
      adjustAmtPaise: 0,
      closingAmtPaise: r.balanceDueBeforePaise,
    }));
    const allocated = allocateReceiptFifo(resetRows, netTotalPaise);
    setRows(allocated);
    const nextChecked: Record<string, boolean> = {};
    for (const r of allocated) {
      if (r.adjustAmtPaise > 0 || r.discountPaise > 0) {
        nextChecked[r.invoiceId] = true;
      }
    }
    setSelectedRowIds(nextChecked);
    setFlashMsg(null);
  };

  const handleRowDiscPctChange = (rowIdx: number, rawVal: string) => {
    const pct = parseFloat(rawVal) || 0;
    const row = rows[rowIdx];
    setRows((prev) => {
      const next = applyRowManualDiscPct(prev, rowIdx, pct, netTotalPaise);
      if (row) {
        const updated = next[rowIdx];
        const isTicked = Boolean(updated && (updated.adjustAmtPaise > 0 || updated.discountPaise > 0 || pct > 0));
        setSelectedRowIds((sel) => ({ ...sel, [row.invoiceId]: isTicked }));
      }
      return next;
    });
  };

  const handleRowAdjustChange = (rowIdx: number, rawVal: string) => {
    const adjPaise = toPaise(rawVal);
    const row = rows[rowIdx];
    setRows((prev) => {
      const next = applyRowManualAdjust(prev, rowIdx, adjPaise);
      if (row) {
        const updated = next[rowIdx];
        const isTicked = Boolean(updated && (updated.adjustAmtPaise > 0 || updated.discountPaise > 0));
        setSelectedRowIds((sel) => ({ ...sel, [row.invoiceId]: isTicked }));
      }
      return next;
    });
  };

  const handleRowRemarksChange = (rowIdx: number, val: string) => {
    setRows((prev) => prev.map((r, i) => (i === rowIdx ? { ...r, remarks: val } : r)));
  };

  const handleSaveOrModify = async () => {
    if (saving || isReadOnlyLicense) return;
    if (!activeStoreId) return;
    if (!selectedPartyId) {
      setFlashMsg({ type: 'error', text: 'Please select a Party before saving the receipt.' });
      return;
    }
    if (netTotalPaise <= 0 && summary.totalDiscountPaise <= 0) {
      setFlashMsg({ type: 'error', text: 'Enter a positive Net Total (Cr) amount or row discount.' });
      netInputRef.current?.focus();
      return;
    }
    if (summary.differencePaise < 0) {
      setFlashMsg({
        type: 'error',
        text: `Adjusted Total (${formatINR(summary.totalAdjustPaise)}) exceeds Net Total (${formatINR(netTotalPaise)}). Adjust rows or increase Net Total.`,
      });
      return;
    }

    setSaving(true);
    setFlashMsg(null);
    try {
      const payload = {
        store_id: activeStoreId,
        receipt_id: loadedReceiptId || undefined,
        idempotency_key: idempotencyKeyRef.current,
        party_id: selectedPartyId,
        receipt_date: receiptDate,
        payment_mode: paymentMode || 'CASH',
        net_total_paise: netTotalPaise,
        narration: narration.trim() || null,
        allocations: rows
          .filter((r) => r.adjustAmtPaise > 0 || r.discountPaise > 0)
          .map((r) => ({
            invoice_id: r.invoiceId,
            adjust_paise: r.adjustAmtPaise,
            discount_percent: r.discPct,
            discount_paise: r.discountPaise,
            remarks: r.remarks.trim() || undefined,
          })),
      };

      const res = await queueOrSaveReceiptVoucher(payload);
      setReceiptNumber(res.receipt_number);
      if (res.mode === 'ONLINE') {
        setLoadedReceiptId(res.receipt_id);
        await syncAccountingState(queryClient, activeStoreId, {
          partyId: selectedPartyId,
          scope: 'PAYMENT_LOGGED',
        });
        setFlashMsg({
          type: 'success',
          text: `✓ ${loadedReceiptId ? 'Updated' : 'Saved'} Receipt #${res.receipt_number} (${formatINR(res.net_total_paise)} | On-Account: ${formatINR(res.excess_on_account_paise)})`,
        });
      } else {
        setFlashMsg({
          type: 'warning',
          text: `✓ Saved offline as ${res.receipt_number} — queued for sync when online.`,
        });
      }
    } catch (err) {
      setFlashMsg({ type: 'error', text: formatUserError(err).message });
    } finally {
      setSaving(false);
    }
  };

  const openReceiptSearch = async () => {
    setShowSearchModal(true);
    setSearchQuery('');
    if (!supabase || !activeStoreId) return;
    setSearchLoading(true);
    try {
      const { data, error } = await supabase
        .from('receipt_vouchers')
        .select(
          'id, receipt_number, receipt_date, party_id, payment_mode, net_total_paise, total_adjusted_paise, total_discount_paise, excess_on_account_paise, narration, status, party:parties(id, name, area_name), receipt_allocations(invoice_id, adjust_paise, discount_percent, discount_paise, remarks)'
        )
        .eq('store_id', activeStoreId)
        .neq('status', 'CANCELLED')
        .order('receipt_date', { ascending: false })
        .order('created_at', { ascending: false })
        .limit(100);
      if (!error && Array.isArray(data)) {
        setSearchList(data as unknown as SavedReceiptListItem[]);
      }
    } finally {
      setSearchLoading(false);
    }
  };

  const handleLoadSavedReceipt = async (rec: SavedReceiptListItem) => {
    setShowSearchModal(false);
    setLoadedReceiptId(rec.id);
    setReceiptNumber(rec.receipt_number);
    setReceiptDate(String(rec.receipt_date || todayIso).slice(0, 10));
    setSelectedPartyId(rec.party_id);
    setPaymentMode(rec.payment_mode || 'CASH');
    setNetTotalRupees(String(toRupees(rec.net_total_paise || 0)));
    setNarration(rec.narration || '');
    await loadPartyOpenBills(rec.party_id, rec.receipt_allocations || []);
    setFlashMsg({ type: 'success', text: `Loaded Receipt #${rec.receipt_number} for review / modify.` });
  };

  const handlePrintReceipt = async () => {
    if (!selectedParty) {
      setFlashMsg({ type: 'error', text: 'Select a Party and enter Receipt details before printing.' });
      return;
    }
    const html = buildReceiptVoucherPrintHtml({
      storeName,
      receiptNumber,
      receiptDate,
      partyName: selectedParty.name,
      partyAddress,
      partyPhone: partyContactsLabel,
      paymentMode,
      narration,
      rows,
      summary,
    });
    const res = await printHtmlDocumentSafely(html, 'A5', `Receipt-${receiptNumber}`);
    if (!res.ok) {
      setFlashMsg({ type: 'error', text: res.error || 'Could not open receipt print dialog.' });
    }
  };

  const dispatchReceiptWhatsApp = async (
    pdfBlob: Blob,
    party: CachedParty,
    targetPhone: string,
    existingUrl?: string | null
  ) => {
    const res = await sendDocumentOnWhatsApp({
      storeId: activeStoreId,
      storeName,
      phone: targetPhone,
      partyId: party.id,
      partyName: party.name,
      docId: loadedReceiptId || idempotencyKeyRef.current,
      docNumber: `Receipt-${receiptNumber}`,
      docType: 'STATEMENT',
      amountFormatted: formatINR(summary.netTotalPaise),
      invoiceIds: [],
      summaryLines: [
        `Receipt Date: ${formatShortDateDDMMYY(receiptDate)}`,
        `Mode: ${paymentMode}`,
        `Net Received (Cr): ${formatINR(summary.netTotalPaise)}`,
        ...(summary.totalDiscountPaise > 0 ? [`Cash Discount: ${formatINR(summary.totalDiscountPaise)}`] : []),
        ...(summary.excessOnAccountPaise > 0 ? [`On-Account Credit: ${formatINR(summary.excessOnAccountPaise)}`] : []),
      ],
      pdfBlob,
      existingSignedUrl: existingUrl,
      queryClient,
      onProgress: (m) => setFlashMsg({ type: 'success', text: m }),
    });
    if (!res.ok) {
      setFlashMsg({ type: 'error', text: res.error || 'Failed to send Receipt via WhatsApp.' });
    } else if (!res.popupBlocked) {
      setFlashMsg({ type: 'success', text: `✓ Uploaded Receipt PDF & opened WhatsApp for ${party.name}.` });
    }
    return {
      ok: res.ok,
      signedUrl: res.signedUrl,
      error: res.error,
      popupBlocked: res.popupBlocked,
    };
  };

  const handleWhatsAppReceipt = async () => {
    if (!selectedParty || netTotalPaise <= 0) {
      setFlashMsg({ type: 'error', text: 'Select a Party and enter Net Total before sharing via WhatsApp.' });
      return;
    }
    const pdfBlob = generateReceiptVoucherPdfBlob({
      storeName,
      receiptNumber,
      receiptDate,
      partyName: selectedParty.name,
      partyAddress,
      partyPhone: partyContactsLabel,
      paymentMode,
      narration,
      rows,
      summary,
    });
    const candidates = extractPartyPhoneNumbers(selectedParty);
    if (candidates.length > 1) {
      setWaModalState({ candidates, receiptNo: receiptNumber, pdfBlob, party: selectedParty });
      return;
    }
    await dispatchReceiptWhatsApp(pdfBlob, selectedParty, candidates[0]?.normalized || selectedParty.phone || '');
  };

  const filteredSearchList = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    if (!q) return searchList;
    return searchList.filter(
      (r) =>
        String(r.receipt_number || '').toLowerCase().includes(q) ||
        String(r.party?.name || '').toLowerCase().includes(q) ||
        String(r.narration || '').toLowerCase().includes(q)
    );
  }, [searchList, searchQuery]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') {
        e.preventDefault();
        void handleSaveOrModify();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  });

  return (
    <div className="flex-1 flex flex-col min-h-0 bg-emerald-50/50 text-[15px]">
      {/* Top Action & Voucher Strip */}
      <div className="bg-emerald-100 border-b-2 border-emerald-300 px-4 lg:px-6 py-3 flex flex-wrap items-center justify-between gap-3 shrink-0">
        <div className="flex items-center gap-3 flex-wrap">
          <div className="w-10 h-10 rounded-xl bg-emerald-200 border border-emerald-400 flex items-center justify-center text-emerald-950">
            <Banknote className="w-5 h-5" />
          </div>
          <div>
            <div className="flex items-center gap-2">
              <h1 className="text-[18px] font-bold text-slate-900">Cash Entry &amp; Receipt Allocation</h1>
              <span
                className={`px-2.5 py-0.5 rounded-full text-[13px] font-bold border ${
                  loadedReceiptId
                    ? 'bg-amber-200 border-amber-400 text-amber-950'
                    : 'bg-emerald-200 border-emerald-400 text-emerald-950'
                }`}
              >
                {loadedReceiptId ? `Modifying: ${receiptNumber}` : 'New Receipt'}
              </span>
            </div>
            <p className="text-[14px] text-slate-700 font-medium">
              Manual bill selection with 1-click FIFO Smart Auto-Fill, cash discount &amp; on-account advance handling
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <div className="flex items-center gap-1.5 bg-[#F8FAFC] border border-[#E2E8F0] rounded-[6px] px-2.5 h-9 text-xs">
            <span className="text-[#64748B] font-medium">Receipt No:</span>
            <span className="font-mono font-bold text-[#0F172A]">{receiptNumber}</span>
          </div>
          <DateInputDDMMYY
            aria-label="Receipt Date"
            value={receiptDate}
            onChange={(nextIso) => setReceiptDate(nextIso)}
            className="h-9 w-36 bg-white border border-[#E2E8F0] rounded-[6px]"
          />

          <button
            type="button"
            onClick={handleResetNew}
            className="h-9 px-3 bg-white hover:bg-[#EFF6FF] border border-[#CBD5E1] text-[#1D4ED8] rounded-[6px] text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer"
          >
            <PlusCircle className="w-3.5 h-3.5" />
            <span>Add (New)</span>
          </button>
          <button
            type="button"
            onClick={() => void openReceiptSearch()}
            className="h-9 px-3 bg-white hover:bg-[#F1F5F9] border border-[#E2E8F0] text-[#0F172A] rounded-[6px] text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer"
          >
            <Search className="w-3.5 h-3.5 text-[#2563EB]" />
            <span>Search</span>
          </button>
          <button
            type="button"
            onClick={() => void handlePrintReceipt()}
            disabled={!selectedParty || netTotalPaise <= 0}
            className="h-9 px-3 bg-white hover:bg-[#F1F5F9] border border-[#E2E8F0] disabled:opacity-45 text-[#0F172A] rounded-[6px] text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer"
          >
            <Printer className="w-3.5 h-3.5 text-[#475569]" />
            <span>Print</span>
          </button>
          <button
            type="button"
            onClick={() => void handleWhatsAppReceipt()}
            disabled={!selectedParty || netTotalPaise <= 0}
            className="h-9 px-3 bg-white hover:bg-[#ECFDF5] border border-emerald-200 disabled:opacity-45 text-[#047857] rounded-[6px] text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer"
          >
            <MessageCircle className="w-3.5 h-3.5" />
            <span>WhatsApp</span>
          </button>
          <button
            type="button"
            onClick={() => void handleSaveOrModify()}
            disabled={saving || isReadOnlyLicense || !selectedPartyId}
            className="h-9 px-4 bg-[#2563EB] hover:bg-[#1D4ED8] disabled:bg-[#E2E8F0] disabled:text-[#94A3B8] text-white rounded-[6px] text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer"
          >
            {saving ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Save className="w-3.5 h-3.5" />}
            <span>{loadedReceiptId ? 'Modify Receipt' : 'Save Receipt'}</span>
          </button>
        </div>
      </div>

      {flashMsg && (
        <div
          className={`px-4 lg:px-6 py-2 text-xs font-semibold border-b flex items-center justify-between ${
            flashMsg.type === 'error'
              ? 'bg-[#FEF2F2] border-red-200 text-[#B91C1C]'
              : flashMsg.type === 'warning'
                ? 'bg-[#FFFBEB] border-amber-200 text-[#B45309]'
                : 'bg-[#ECFDF5] border-emerald-200 text-[#047857]'
          }`}
        >
          <div className="flex items-center gap-2">
            {flashMsg.type === 'error' ? <AlertTriangle className="w-4 h-4" /> : <CheckCircle2 className="w-4 h-4" />}
            <span>{flashMsg.text}</span>
          </div>
          <button type="button" onClick={() => setFlashMsg(null)} className="p-0.5 cursor-pointer">
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      )}

      {/* Party Selector + Address/Balances + Payment Mode + Prominent Net Total (Cr) + Smart Auto-Fill */}
      <div className="bg-emerald-100/80 border-b-2 border-emerald-300 px-4 lg:px-6 py-3 grid grid-cols-1 lg:grid-cols-12 gap-3 shrink-0">
        <div className="lg:col-span-4">
          <label className="block text-[15px] font-bold text-slate-900 mb-1">
            Party Name *
          </label>
          <AutoCompleteInput
            ariaLabel="Party Name"
            value={selectedPartyId}
            options={partyOptions}
            allowCustom={false}
            maxVisible={50}
            placeholder="Type Party name to select..."
            className="w-full h-11 px-3 bg-white border border-[#CBD5E1] rounded-[6px] text-[15px] font-semibold text-[#0F172A] mas-focus-ring"
            onChange={(val: string) => {
              if (val) handlePartyChange(val);
            }}
            onSelectAndAdvance={() => {
              setTimeout(() => {
                netInputRef.current?.focus();
                netInputRef.current?.select();
              }, 30);
            }}
          />
          {selectedParty && (
            <div className="mt-1.5 text-xs text-[#475569] flex flex-wrap items-center gap-x-3 gap-y-0.5">
              {partyAddress && <span className="truncate max-w-full">{partyAddress}</span>}
              {partyContactsLabel && <span className="font-mono text-[#0F172A]">Ph: {partyContactsLabel}</span>}
            </div>
          )}
        </div>

        <div className="lg:col-span-2 flex flex-col justify-start">
          <label className="block text-[11px] font-semibold uppercase tracking-wide text-[#475569] mb-1">
            Payment Mode
          </label>
          <AutoCompleteInput
            ariaLabel="Receipt Payment Mode"
            value={paymentMode}
            options={PAYMENT_MODE_OPTIONS}
            allowCustom={false}
            className="w-full h-11 px-3 bg-white border border-[#CBD5E1] rounded-[6px] text-sm font-semibold text-[#0F172A] mas-focus-ring"
            onChange={(val: string) => {
              if (val) setPaymentMode(val);
            }}
          />
        </div>

        <div className="lg:col-span-2 flex flex-col justify-start">
          <label className="block text-[11px] font-semibold uppercase tracking-wide text-[#475569] mb-1">
            Party Balances
          </label>
          <div className="h-11 px-3 bg-[#F8FAFC] border border-[#E2E8F0] rounded-[6px] flex flex-col justify-center">
            <div className="flex items-center justify-between text-xs font-mono tabular-nums">
              <span className="text-[#64748B]">Total:</span>
              <strong className="text-[#0F172A]">
                {selectedParty
                  ? `${formatINR(Math.abs(selectedParty.current_balance_paise || 0))} ${(selectedParty.current_balance_paise || 0) < 0 ? 'Cr' : 'Dr'}`
                  : '—'}
              </strong>
            </div>
            <div className="flex items-center justify-between text-[11px] font-mono tabular-nums">
              <span className="text-[#64748B]">Overdue:</span>
              <strong className={overdueBalancePaise > 0 ? 'text-[#B91C1C]' : 'text-[#475569]'}>
                {selectedParty ? formatINR(overdueBalancePaise) : '—'}
              </strong>
            </div>
          </div>
        </div>

        <div className="lg:col-span-4">
          <label
            htmlFor="cash-entry-net-total"
            className="block text-[15px] font-bold text-emerald-950 mb-1"
          >
            Net Total (Cr) ₹ *
          </label>
          <div className="flex items-center gap-2">
            <input
              id="cash-entry-net-total"
              ref={netInputRef}
              type="number"
              step="any"
              min="0"
              value={netTotalRupees}
              onChange={(e) => handleNetTotalChange(e.target.value)}
              onFocus={(e) => e.target.select()}
              placeholder="0.00"
              className="flex-1 min-w-[130px] h-11 px-3 bg-white border-2 border-emerald-500 rounded-lg text-right font-mono tabular-nums font-extrabold text-xl text-slate-900 mas-focus-ring"
            />
            <button
              type="button"
              onClick={handleSmartAutoFill}
              disabled={!selectedPartyId || rows.length === 0}
              className="h-11 px-3.5 bg-emerald-600 hover:bg-emerald-700 border border-emerald-700 disabled:opacity-45 disabled:cursor-not-allowed text-white rounded-lg text-[15px] font-bold inline-flex items-center gap-1.5 whitespace-nowrap cursor-pointer shrink-0 transition-colors"
              title="Automatically allocate Net Total (Cr) across oldest unpaid bills first"
            >
              <Sparkles className="w-4 h-4 shrink-0" />
              <span>Smart Auto-Fill</span>
            </button>
          </div>
        </div>
      </div>

      {/* Bill-Wise Selection & Allocation Table */}
      <div className="flex-1 min-h-0 overflow-auto bg-white">
        {loadingBills ? (
          <div className="p-10 text-center text-sm text-[#475569] flex items-center justify-center gap-2">
            <Loader2 className="w-4 h-4 animate-spin text-[#2563EB]" />
            <span>Loading unpaid bills for party...</span>
          </div>
        ) : !selectedParty ? (
          <div className="p-12 text-center text-sm text-[#64748B]">
            Select a Party above, enter Net Total (Cr), and tick specific bills or click Smart Auto-Fill (Oldest First).
          </div>
        ) : rows.length === 0 ? (
          <div className="p-12 text-center text-sm text-[#64748B]">
            No unpaid bills found for <strong>{selectedParty.name}</strong>. Entering a Net Total will record an On-Account Credit advance.
          </div>
        ) : (
          <table className="w-full border-collapse text-left min-w-[1110px]">
            <thead className="sticky top-0 z-10 bg-emerald-200/70 border-b-2 border-emerald-300 text-[15px] font-bold text-slate-900">
              <tr className="h-11">
                <th className="py-2.5 px-2.5 border-r border-emerald-300 text-center w-12">Tick</th>
                <th className="py-2.5 px-3 border-r border-emerald-300">RefNo</th>
                <th className="py-2.5 px-2.5 border-r border-emerald-300 w-28">RefDate</th>
                <th className="py-2.5 px-2.5 border-r border-emerald-300 w-36">TransactionType</th>
                <th className="py-2.5 px-3 border-r border-emerald-300 text-right w-32">DebitAmt</th>
                <th className="py-2.5 px-3 border-r border-emerald-300 text-right w-32">CreditAmt</th>
                <th className="py-2.5 px-2.5 border-r border-emerald-300 text-right w-24">Disc%</th>
                <th className="py-2.5 px-2.5 border-r border-emerald-300 text-right w-36">AdjustAmt (₹)</th>
                <th className="py-2.5 px-3 border-r border-emerald-300 text-right w-28">Discount</th>
                <th className="py-2.5 px-3 border-r border-emerald-300 text-right w-32">ClosingAmt</th>
                <th className="py-2.5 px-3 w-44">Remarks</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-emerald-200 text-[15px]">
              {rows.map((r, idx) => {
                const isRowChecked = Boolean(selectedRowIds[r.invoiceId] || r.adjustAmtPaise > 0 || r.discountPaise > 0);
                return (
                <tr
                  key={r.invoiceId}
                  onClick={(e) => {
                    if (!shouldIgnoreRowClick(e)) {
                      handleToggleRowCheckbox(idx, !isRowChecked);
                    }
                  }}
                  className={`h-12 cursor-pointer transition-colors ${
                    isRowChecked
                      ? 'bg-emerald-100/80'
                      : 'bg-white even:bg-emerald-50/40 hover:bg-emerald-100/50'
                  }`}
                >
                  <td className="px-2.5 text-center border-r border-emerald-200">
                    <input
                      type="checkbox"
                      aria-label={`Select ${r.refNo}`}
                      checked={isRowChecked}
                      onChange={(e) => handleToggleRowCheckbox(idx, e.target.checked)}
                      className="w-5 h-5 rounded border-emerald-400 accent-emerald-700 cursor-pointer"
                    />
                  </td>
                  <td className="px-3 font-mono font-bold text-[#0F172A] border-r border-[#E2E8F0]">
                    {r.refNo}
                  </td>
                  <td className="px-2.5 font-mono text-xs text-[#475569] border-r border-[#E2E8F0]">
                    {r.refDate}
                  </td>
                  <td className="px-2.5 text-xs font-medium text-[#475569] border-r border-[#E2E8F0]">
                    {r.transactionType}
                  </td>
                  <td className="px-3 text-right font-mono tabular-nums text-[#0F172A] border-r border-[#E2E8F0]">
                    {formatINR(r.debitAmtPaise)}
                  </td>
                  <td className="px-3 text-right font-mono tabular-nums text-[#047857] border-r border-[#E2E8F0]">
                    {formatINR(r.creditAmtPaise)}
                  </td>
                  <td className="p-1.5 border-r border-[#E2E8F0]">
                    <input
                      type="number"
                      step="any"
                      min="0"
                      max="100"
                      value={r.discPct || ''}
                      onChange={(e) => handleRowDiscPctChange(idx, e.target.value)}
                      onFocus={(e) => e.target.select()}
                      placeholder="0"
                      className="w-full h-8 px-2 bg-white border border-[#E2E8F0] rounded text-right font-mono tabular-nums text-sm text-[#B45309] mas-focus-ring"
                    />
                  </td>
                  <td className="p-1.5 border-r border-[#E2E8F0]">
                    <input
                      type="number"
                      step="any"
                      min="0"
                      value={r.adjustAmtPaise > 0 ? toRupees(r.adjustAmtPaise) : ''}
                      onChange={(e) => handleRowAdjustChange(idx, e.target.value)}
                      onFocus={(e) => e.target.select()}
                      placeholder="0.00"
                      className="w-full h-8 px-2 bg-white border border-[#CBD5E1] rounded text-right font-mono tabular-nums font-semibold text-sm text-[#0F172A] mas-focus-ring"
                    />
                  </td>
                  <td className="px-3 text-right font-mono tabular-nums text-[#B45309] border-r border-[#E2E8F0]">
                    {r.discountPaise > 0 ? formatINR(r.discountPaise) : '—'}
                  </td>
                  <td className="px-3 text-right font-mono tabular-nums font-bold text-[#0F172A] border-r border-[#E2E8F0]">
                    {formatINR(r.closingAmtPaise)}
                  </td>
                  <td className="p-1.5">
                    <input
                      type="text"
                      value={r.remarks}
                      onChange={(e) => handleRowRemarksChange(idx, e.target.value)}
                      placeholder="Optional note..."
                      className="w-full h-8 px-2 bg-white border border-[#E2E8F0] rounded text-xs text-[#0F172A] mas-focus-ring"
                    />
                  </td>
                </tr>
                );
              })}
            </tbody>
          </table>
        )}
      </div>

      {/* Footer Summary Strip & Narration */}
      <div className="bg-slate-200 border-t-2 border-slate-300 px-4 lg:px-6 py-3 shrink-0 space-y-2.5">
        {summary.differencePaise < 0 && (
          <div className="px-3 py-2 rounded-[6px] bg-[#FEF2F2] border border-red-200 text-xs font-semibold text-[#B91C1C] flex items-center gap-2">
            <AlertTriangle className="w-4 h-4 shrink-0" />
            <span>
              Allocated AdjustAmt ({formatINR(summary.totalAdjustPaise)}) exceeds Net Total ({formatINR(netTotalPaise)}). Reduce row allocations or increase Net Total (Cr) before saving.
            </span>
          </div>
        )}
        <div className="grid grid-cols-2 sm:grid-cols-5 gap-3">
          <div className="bg-white border border-[#E2E8F0] rounded-[6px] px-3 py-2">
            <div className="text-[11px] font-semibold uppercase text-[#64748B]">TotalAmt</div>
            <div className="text-base font-mono font-bold tabular-nums text-[#0F172A]">
              {formatINR(summary.netTotalPaise)}
            </div>
          </div>
          <div className="bg-white border border-[#E2E8F0] rounded-[6px] px-3 py-2">
            <div className="text-[11px] font-semibold uppercase text-[#64748B]">Discount</div>
            <div className="text-base font-mono font-bold tabular-nums text-[#B45309]">
              {formatINR(summary.totalDiscountPaise)}
            </div>
          </div>
          <div className="bg-white border border-[#E2E8F0] rounded-[6px] px-3 py-2">
            <div className="text-[11px] font-semibold uppercase text-[#64748B]">AdjustAmt</div>
            <div className="text-base font-mono font-bold tabular-nums text-[#2563EB]">
              {formatINR(summary.totalAdjustPaise)}
            </div>
          </div>
          <div className="bg-white border border-[#E2E8F0] rounded-[6px] px-3 py-2">
            <div className="text-[11px] font-semibold uppercase text-[#64748B]">DifferenceAmt</div>
            <div
              className={`text-base font-mono font-bold tabular-nums ${
                summary.differencePaise < 0 ? 'text-[#B91C1C]' : 'text-[#0F172A]'
              }`}
            >
              {formatINR(summary.differencePaise)}
            </div>
          </div>
          <div className="bg-white border border-[#E2E8F0] rounded-[6px] px-3 py-2">
            <div className="text-[11px] font-semibold uppercase text-[#64748B]">ExcessAmt / OnAccountAmt</div>
            <div className="text-base font-mono font-bold tabular-nums text-[#047857]">
              {formatINR(summary.excessOnAccountPaise)}
            </div>
          </div>
        </div>

        <div className="flex flex-wrap sm:flex-nowrap items-center gap-3">
          <label className="text-xs font-semibold text-[#475569] shrink-0">Narration</label>
          <input
            type="text"
            value={narration}
            onChange={(e) => setNarration(e.target.value)}
            placeholder="Cash / UPI / Cheque details or settlement remarks..."
            className="flex-1 h-9 px-3 bg-white border border-[#E2E8F0] rounded-[6px] text-sm text-[#0F172A] mas-focus-ring"
          />
        </div>
      </div>

      {/* Search Saved Receipts Modal */}
      {showSearchModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4">
          <div className="bg-white border border-[#E2E8F0] rounded-[8px] shadow-xl w-full max-w-2xl overflow-hidden flex flex-col max-h-[82vh]">
            <div className="px-4 py-3 border-b border-[#E2E8F0] bg-[#F8FAFC] flex items-center justify-between">
              <h2 className="text-sm font-bold text-[#0F172A]">Search Saved Cash Entry Receipts</h2>
              <button
                type="button"
                onClick={() => setShowSearchModal(false)}
                className="p-1 rounded border border-[#E2E8F0] bg-white text-[#475569] cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="p-3 border-b border-[#E2E8F0]">
              <input
                type="text"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Search Receipt No, Party Name, or Narration..."
                className="w-full h-9 px-3 border border-[#E2E8F0] rounded-[6px] text-sm mas-focus-ring"
                autoFocus
              />
            </div>
            <div className="flex-1 overflow-y-auto divide-y divide-[#E2E8F0]">
              {searchLoading ? (
                <div className="p-8 text-center text-sm text-[#475569]">Loading receipts...</div>
              ) : filteredSearchList.length === 0 ? (
                <div className="p-8 text-center text-sm text-[#64748B]">No saved receipts found.</div>
              ) : (
                filteredSearchList.map((r) => (
                  <div
                    key={r.id}
                    className="w-full px-4 py-2.5 hover:bg-[#EFF6FF] flex items-center justify-between gap-3"
                  >
                    <button
                      type="button"
                      onClick={() => void handleLoadSavedReceipt(r)}
                      className="flex-1 text-left flex items-center justify-between gap-3 cursor-pointer"
                    >
                      <div>
                        <div className="flex items-center gap-2">
                          <span className="font-mono font-bold text-sm text-[#0F172A]">{r.receipt_number}</span>
                          <span className="text-xs font-mono text-[#64748B]">
                            {formatShortDateDDMMYY(r.receipt_date)}
                          </span>
                          <span className="px-2 py-0.5 rounded bg-[#F1F5F9] text-[11px] font-semibold text-[#475569]">
                            {r.payment_mode}
                          </span>
                        </div>
                        <div className="text-sm font-medium text-[#0F172A] mt-0.5">
                          {r.party?.name || parties.find((p) => p.id === r.party_id)?.name || 'Party'}
                        </div>
                      </div>
                      <div className="text-right font-mono tabular-nums">
                        <div className="text-sm font-bold text-[#0F172A]">{formatINR(r.net_total_paise)}</div>
                        {r.excess_on_account_paise > 0 && (
                          <div className="text-[11px] text-[#047857]">
                            On-Acct: {formatINR(r.excess_on_account_paise)}
                          </div>
                        )}
                      </div>
                    </button>
                    {!isReadOnlyLicense && (
                      <button
                        type="button"
                        onClick={() =>
                          setReceiptToDelete({ id: r.id, receipt_number: r.receipt_number })
                        }
                        className="p-2 rounded-[6px] border border-red-200 bg-red-50 text-red-700 hover:bg-red-100 cursor-pointer shrink-0"
                        title={`Delete Cash Receipt #${r.receipt_number}`}
                      >
                        <Trash2 className="w-4 h-4" />
                      </button>
                    )}
                  </div>
                ))
              )}
            </div>
          </div>
        </div>
      )}

      {waModalState && (
        <WhatsAppMultiNumberModal
          isOpen={true}
          partyName={waModalState.party.name}
          docLabel={`Receipt #${waModalState.receiptNo}`}
          candidates={waModalState.candidates}
          onSendToPhone={(phone, existingUrl) =>
            dispatchReceiptWhatsApp(waModalState.pdfBlob, waModalState.party, phone, existingUrl)
          }
          onClose={() => setWaModalState(null)}
        />
      )}

      <MemoPinModal
        open={Boolean(receiptToDelete)}
        action="delete"
        entityLabel={receiptToDelete ? `Delete Cash Receipt #${receiptToDelete.receipt_number}` : 'Delete Cash Receipt'}
        storeId={activeStoreId || ''}
        storedHash={activeStore?.memo_delete_pin_hash ?? null}
        isLegacyDeleteBcrypt={Boolean(activeStore?.is_legacy_delete_bcrypt)}
        onClose={() => setReceiptToDelete(null)}
        onVerified={async ({ rawPin, pinHash, deferredToServerBcrypt }) => {
          if (!receiptToDelete || !activeStoreId) return;
          if (!supabase || !isSupabaseConfigured() || !navigator.onLine) {
            throw new Error('Internet connection is required to delete a saved Cash Receipt.');
          }
          const { data, error } = await supabase.rpc('delete_receipt_voucher_with_pin_atomic', {
            p_store_id: activeStoreId,
            p_receipt_id: receiptToDelete.id,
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
              ids: [receiptToDelete.id],
            });
            throw new Error(formatUserError(error).message);
          }
          if (data && typeof data === 'object' && 'success' in data && !(data as any).success) {
            throw new Error((data as any).message || 'Could not delete Cash Receipt.');
          }
          setSearchList((prev) => prev.filter((item) => item.id !== receiptToDelete.id));
          if (loadedReceiptId === receiptToDelete.id) {
            setLoadedReceiptId(null);
          }
          const deletedNum = receiptToDelete.receipt_number;
          setReceiptToDelete(null);
          await syncAccountingState(queryClient, activeStoreId, { scope: 'RECEIPT_DELETED' });
          setFlashMsg({ type: 'success', text: `✓ Cash Receipt #${deletedNum} deleted cleanly.` });
        }}
      />
    </div>
  );
}

export default function CashEntryPage() {
  return (
    <ModuleErrorBoundary moduleName="Cash Entry">
      <CashEntryWorkspace />
    </ModuleErrorBoundary>
  );
}
