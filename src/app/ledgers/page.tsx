'use client';

import React, { useState, useEffect, useMemo, useRef, useCallback, Suspense } from 'react';
import { useRouter, useSearchParams } from 'next/navigation';
import { useQueryClient } from '@tanstack/react-query';
import {
  Printer,
  FileDown,
  X,
  Trash2,
  ArrowUpDown,
  MapPin,
  Users,
  UserCheck,
  Search,
  RotateCcw,
} from 'lucide-react';
import { ModuleErrorBoundary } from '@/components/ModuleErrorBoundary';
import { useMasterData } from '@/context/MasterDataContext';
import { useTenantConfig } from '@/context/TenantConfigContext';
import { supabase, isSupabaseConfigured } from '@/lib/supabase';
import {
  applyOfflineMemoDelete,
  getAllOfflineInvoices,
  isUnsyncedLocalMemoInStore,
  markInvoicesDeletedLocally,
} from '@/lib/offline-store';
import { subscribeInvoicesDeleted } from '@/lib/invoice-delete-events';
import { syncAccountingState } from '@/lib/sync-accounting-state';
import { formatUserError } from '@/lib/format-user-error';
import { formatINR } from '@/lib/money';
import { shouldIgnoreRowClick } from '@/lib/row-click';
import { printHtmlDocument } from '@/lib/print-engine';
import { generateReportTablePdfBlob } from '@/lib/print-pdf';
import { compareNatural } from '@/lib/natural-sort';
import DateInputDDMMYY from '@/components/DateInputDDMMYY';
import MultiSelectPicker, { type MultiSelectOption } from '@/components/MultiSelectPicker';
import MemoPinModal from '@/components/MemoPinModal';
import {
  buildUnifiedLedgerData,
  buildUnifiedLedgerPrintHtml,
  filterLedgerRowsByQuickSearch,
  formatClosingDrCr,
  resolveLedgerPrintPaperSize,
  type LedgerAmountSortDirection,
  type LedgerDocTypeFilter,
  type LedgerPaperSize,
  type LedgerViewMode,
  type UnifiedLedgerInvoice,
  type UnifiedLedgerParty,
  type UnifiedLedgerReceipt,
  type UnifiedLedgerRow,
} from '@/lib/unified-ledger-utils';

async function fetchAllPagedRows(
  table: string,
  selectCols: string,
  storeId: string
): Promise<any[]> {
  if (!isSupabaseConfigured() || !supabase || !storeId) return [];
  const all: any[] = [];
  let offset = 0;
  const pageSize = 1000;
  while (true) {
    const { data, error } = await supabase
      .from(table)
      .select(selectCols)
      .eq('store_id', storeId)
      .order('id', { ascending: true })
      .range(offset, offset + pageSize - 1);
    if (error) throw error;
    if (!data || data.length === 0) break;
    all.push(...data);
    if (data.length < pageSize) break;
    offset += pageSize;
  }
  return all;
}

function UnifiedMasterLedgerInner() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const queryClient = useQueryClient();
  const { parties: masterParties, areas } = useMasterData();
  const { activeStore } = useTenantConfig();
  const activeStoreId = activeStore?.id || '';
  const [pagedParties, setPagedParties] = useState<UnifiedLedgerParty[]>([]);

  const initialPartyId = searchParams.get('partyId') || searchParams.get('party') || '';

  const [selectedAreaNames, setSelectedAreaNames] = useState<string[]>([]);
  const [selectedCustomerIds, setSelectedCustomerIds] = useState<string[]>(() =>
    initialPartyId ? [initialPartyId] : []
  );
  const [selectedSalespersons, setSelectedSalespersons] = useState<string[]>([]);
  const [fromDate, setFromDate] = useState<string>('');
  const [toDate, setToDate] = useState<string>('');
  const [docType, setDocType] = useState<LedgerDocTypeFilter>('ALL');
  const [viewMode, setViewMode] = useState<LedgerViewMode>('STANDARD');
  const [amountSortDir, setAmountSortDir] = useState<LedgerAmountSortDirection>('DESC');
  const [manualPaperSize, setManualPaperSize] = useState<LedgerPaperSize | null>(null);
  const [quickSearch, setQuickSearch] = useState<string>('');

  const [anyPickerOpen, setAnyPickerOpen] = useState<boolean>(false);

  const [invoices, setInvoices] = useState<UnifiedLedgerInvoice[]>([]);
  const [receipts, setReceipts] = useState<UnifiedLedgerReceipt[]>([]);
  const [loading, setLoading] = useState<boolean>(true);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [toastMsg, setToastMsg] = useState<string | null>(null);

  const [focusedRowIdx, setFocusedRowIdx] = useState<number>(-1);
  const [selectedMemoIds, setSelectedMemoIds] = useState<Set<string>>(new Set());
  const [pinModalOpen, setPinModalOpen] = useState<boolean>(false);
  const [isDeleting, setIsDeleting] = useState<boolean>(false);

  // Ordered focus refs: Customers -> Areas -> Salespersons -> Quick Search -> From -> To -> Doc Type -> Bill-Wise -> Amount-Wise -> Table
  const customerBtnRef = useRef<HTMLButtonElement>(null);
  const areaBtnRef = useRef<HTMLButtonElement>(null);
  const spBtnRef = useRef<HTMLButtonElement>(null);
  const quickSearchRef = useRef<HTMLInputElement>(null);
  const fromDateRef = useRef<HTMLInputElement>(null);
  const toDateRef = useRef<HTMLInputElement>(null);
  const docTypeRef = useRef<HTMLSelectElement>(null);
  const billWiseBtnRef = useRef<HTMLButtonElement>(null);
  const amountWiseBtnRef = useRef<HTMLButtonElement>(null);
  const tableContainerRef = useRef<HTMLDivElement>(null);
  const tableBodyRef = useRef<HTMLTableSectionElement>(null);

  useEffect(() => {
    const raf = requestAnimationFrame(() => {
      customerBtnRef.current?.focus();
    });
    return () => cancelAnimationFrame(raf);
  }, []);

  useEffect(() => {
    if (initialPartyId) {
      setSelectedCustomerIds((prev) => (prev.includes(initialPartyId) ? prev : [initialPartyId]));
    }
  }, [initialPartyId]);

  useEffect(() => {
    setManualPaperSize(null);
  }, [selectedCustomerIds, selectedAreaNames, selectedSalespersons]);

  const effectivePaperSize = useMemo(
    () =>
      resolveLedgerPrintPaperSize({
        selectedCustomerIds,
        selectedAreaIds: selectedAreaNames,
        selectedSalespersons,
        manualOverride: manualPaperSize,
      }),
    [selectedCustomerIds, selectedAreaNames, selectedSalespersons, manualPaperSize]
  );

  const loadLedgerData = useCallback(async () => {
    if (!activeStoreId) return;
    setLoading(true);
    setErrorMsg(null);
    try {
      const isOnline = typeof navigator === 'undefined' ? true : navigator.onLine;
      const [onlineInvoices, onlineReceipts, onlineParties, offlineInvs] = await Promise.all([
        isOnline && isSupabaseConfigured()
          ? fetchAllPagedRows(
              'invoices',
              'id, party_id, invoice_number, invoice_type, invoice_date, created_at, grand_total_paise, total_paise, paid_amount_paise, discount_paise, status, voided_at, is_converted, converted_invoice_id, salesperson_name, notes, transport_name',
              activeStoreId
            )
          : Promise.resolve([]),
        isOnline && isSupabaseConfigured()
          ? fetchAllPagedRows(
              'receipt_vouchers',
              'id, party_id, receipt_number, receipt_date, created_at, net_total_paise, total_discount_paise, payment_mode, status, narration',
              activeStoreId
            )
          : Promise.resolve([]),
        isOnline && isSupabaseConfigured()
          ? fetchAllPagedRows(
              'parties',
              'id, name, area_name, district_name, phone, whatsapp_no, is_system_cash, opening_balance_paise, current_balance_paise, salesperson_name',
              activeStoreId
            ).catch(() => [])
          : Promise.resolve([]),
        getAllOfflineInvoices(activeStoreId).catch(() => []),
      ]);
      setPagedParties(onlineParties as UnifiedLedgerParty[]);

      const invMap = new Map<string, UnifiedLedgerInvoice>();
      for (const row of onlineInvoices) {
        if (row?.id) invMap.set(row.id, row as UnifiedLedgerInvoice);
      }
      for (const off of offlineInvs) {
        const offId = off?.server_response?.invoice_id || off?.local_id;
        if (offId && !invMap.has(offId) && off?.payload) {
          invMap.set(offId, {
            id: offId,
            party_id: off.payload.party_id,
            invoice_number: String(off.payload.invoice_number || off.local_id),
            invoice_type: off.payload.invoice_type || 'KACCHA_ESTIMATE',
            invoice_date: String(off.payload.invoice_date || ''),
            created_at: String(off.created_at || ''),
            grand_total_paise: off.payload.grand_total_paise ?? off.payload.total_paise ?? 0,
            total_paise: off.payload.total_paise ?? 0,
            paid_amount_paise: off.payload.paid_amount_paise ?? 0,
            discount_paise: off.payload.discount_paise ?? 0,
            status: 'ACTIVE',
            is_converted: false,
            converted_invoice_id: null,
            salesperson_name: off.payload.salesperson_name || null,
            notes: off.payload.notes || null,
            transport_name: off.payload.transport_name || null,
          });
        }
      }

      setInvoices(Array.from(invMap.values()));
      setReceipts(onlineReceipts as UnifiedLedgerReceipt[]);
    } catch (err) {
      setErrorMsg(formatUserError(err).message);
    } finally {
      setLoading(false);
    }
  }, [activeStoreId]);

  useEffect(() => {
    void loadLedgerData();
  }, [loadLedgerData]);

  useEffect(() => {
    return subscribeInvoicesDeleted(({ storeId, deletedIds }) => {
      if (!activeStoreId || storeId !== activeStoreId) return;
      const delSet = new Set(deletedIds);
      setInvoices((prev) => prev.filter((inv) => !delSet.has(inv.id)));
      setSelectedMemoIds((prev) => {
        const next = new Set(prev);
        for (const id of deletedIds) next.delete(id);
        return next;
      });
    });
  }, [activeStoreId]);

  const parties = useMemo(() => {
    const map = new Map<string, UnifiedLedgerParty>();
    for (const p of pagedParties) {
      if (p?.id) map.set(p.id, p);
    }
    for (const p of masterParties) {
      if (p?.id) map.set(p.id, p as UnifiedLedgerParty);
    }
    return Array.from(map.values());
  }, [masterParties, pagedParties]);

  const areaOptions: MultiSelectOption[] = useMemo(() => {
    const set = new Set<string>();
    for (const a of areas) {
      if (a.name?.trim()) set.add(a.name.trim());
    }
    for (const p of parties) {
      if (p.area_name?.trim()) set.add(p.area_name.trim());
      if (p.district_name?.trim()) set.add(p.district_name.trim());
    }
    return Array.from(set)
      .sort((a, b) => compareNatural(a, b))
      .map((name) => ({ id: name, label: name }));
  }, [areas, parties]);

  const customerOptions: MultiSelectOption[] = useMemo(() => {
    return [...parties]
      .sort((a, b) => {
        const aCash = Boolean(a.is_system_cash || String(a.name || '').trim().toUpperCase() === 'CASH');
        const bCash = Boolean(b.is_system_cash || String(b.name || '').trim().toUpperCase() === 'CASH');
        if (aCash && !bCash) return -1;
        if (!aCash && bCash) return 1;
        return compareNatural(a.name || '', b.name || '');
      })
      .map((p) => ({
        id: p.id,
        label: p.name,
        badge: p.is_system_cash || p.name.toUpperCase() === 'CASH' ? 'CASH' : undefined,
        sublabel: [p.area_name || p.district_name, p.phone || p.whatsapp_no].filter(Boolean).join(' • '),
      }));
  }, [parties]);

  const salespersonOptions: MultiSelectOption[] = useMemo(() => {
    const set = new Set<string>();
    for (const inv of invoices) {
      if (inv.salesperson_name?.trim()) set.add(inv.salesperson_name.trim());
    }
    for (const p of parties) {
      if (p.salesperson_name?.trim()) set.add(p.salesperson_name.trim());
    }
    return Array.from(set)
      .sort((a, b) => compareNatural(a, b))
      .map((name) => ({ id: name, label: name }));
  }, [invoices, parties]);

  const areaByPartyId = useMemo(() => {
    const map = new Map<string, string>();
    for (const p of parties) {
      map.set(p.id, String(p.area_name || p.district_name || ''));
    }
    return map;
  }, [parties]);

  const ledgerData = useMemo(
    () =>
      buildUnifiedLedgerData({
        parties,
        invoices,
        receipts,
        selectedAreaNames,
        selectedCustomerIds,
        selectedSalespersons,
        fromDate,
        toDate,
        docType,
        viewMode,
        amountSortDirection: amountSortDir,
      }),
    [
      parties,
      invoices,
      receipts,
      selectedAreaNames,
      selectedCustomerIds,
      selectedSalespersons,
      fromDate,
      toDate,
      docType,
      viewMode,
      amountSortDir,
    ]
  );

  const visibleRows = useMemo(
    () => filterLedgerRowsByQuickSearch(ledgerData.flatRows, quickSearch, areaByPartyId),
    [ledgerData.flatRows, quickSearch, areaByPartyId]
  );

  const visibleRowIdSet = useMemo(() => new Set(visibleRows.map((r) => r.id)), [visibleRows]);

  const visibleGroups = useMemo(() => {
    if (!quickSearch.trim()) return ledgerData.groups;
    return ledgerData.groups
      .map((g) => ({
        ...g,
        rows: g.rows.filter((r) => visibleRowIdSet.has(r.id)),
      }))
      .filter((g) => g.rows.length > 0);
  }, [ledgerData.groups, quickSearch, visibleRowIdSet]);

  const deletableMemoIds = useMemo(
    () => visibleRows.filter((r) => r.canDeleteMemo).map((r) => r.id),
    [visibleRows]
  );

  const hasAnyFilter = Boolean(
    selectedAreaNames.length > 0 ||
      selectedCustomerIds.length > 0 ||
      selectedSalespersons.length > 0 ||
      fromDate ||
      toDate ||
      docType !== 'ALL' ||
      viewMode !== 'STANDARD' ||
      quickSearch.trim()
  );

  const handleResetFilters = () => {
    setSelectedAreaNames([]);
    setSelectedCustomerIds([]);
    setSelectedSalespersons([]);
    setFromDate('');
    setToDate('');
    setDocType('ALL');
    setViewMode('STANDARD');
    setQuickSearch('');
    setManualPaperSize(null);
    setFocusedRowIdx(0);
  };

  useEffect(() => {
    if (focusedRowIdx >= visibleRows.length && visibleRows.length > 0) {
      setFocusedRowIdx(visibleRows.length - 1);
    }
  }, [visibleRows.length, focusedRowIdx]);

  useEffect(() => {
    const rowEl = tableBodyRef.current?.querySelector<HTMLElement>(
      `[data-ledger-row-idx="${focusedRowIdx}"]`
    );
    rowEl?.scrollIntoView({ block: 'nearest' });
  }, [focusedRowIdx]);

  const toggleMemoSelection = useCallback((id: string) => {
    setSelectedMemoIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }, []);

  const toggleSelectAllMemos = useCallback(() => {
    setSelectedMemoIds((prev) => {
      const allSelected =
        deletableMemoIds.length > 0 && deletableMemoIds.every((id) => prev.has(id));
      if (allSelected) return new Set();
      return new Set(deletableMemoIds);
    });
  }, [deletableMemoIds]);

  const handleLedgerRootKeyDown = useCallback(
    (e: React.KeyboardEvent<HTMLDivElement>) => {
      if (
        pinModalOpen ||
        anyPickerOpen ||
        document.querySelector('[data-dropdown-open="true"], [role="dialog"][aria-modal="true"]')
      ) {
        return;
      }

      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        if (quickSearch.trim().length > 0) {
          setQuickSearch('');
          quickSearchRef.current?.focus();
          return;
        }
        if (selectedMemoIds.size > 0) {
          setSelectedMemoIds(new Set());
          return;
        }
        if (focusedRowIdx >= 0 || tableContainerRef.current?.contains(document.activeElement)) {
          setFocusedRowIdx(-1);
          customerBtnRef.current?.focus();
          return;
        }
        router.push('/');
        return;
      }

      if (e.key === 'F1') {
        e.preventDefault();
        e.stopPropagation();
        toggleSelectAllMemos();
      }
    },
    [
      pinModalOpen,
      anyPickerOpen,
      quickSearch,
      selectedMemoIds.size,
      focusedRowIdx,
      toggleSelectAllMemos,
      router,
    ]
  );

  const findNextNavigableRowIdx = useCallback(
    (fromIdx: number, direction: 1 | -1): number => {
      if (visibleRows.length === 0) return -1;
      let i = fromIdx + direction;
      while (i >= 0 && i < visibleRows.length) {
        if (visibleRows[i]?.canNavigate) return i;
        i += direction;
      }
      return -1;
    },
    [visibleRows]
  );

  const focusTableFirstRow = useCallback(() => {
    const firstNav = findNextNavigableRowIdx(-1, 1);
    setFocusedRowIdx(firstNav);
    tableContainerRef.current?.focus();
    if (firstNav >= 0) {
      requestAnimationFrame(() => {
        tableBodyRef.current
          ?.querySelector<HTMLElement>(`tr[data-ledger-row-idx="${firstNav}"]`)
          ?.scrollIntoView({ block: 'nearest' });
      });
    }
  }, [findNextNavigableRowIdx]);

  const handleFilterBarKeyDown = useCallback(
    (index: number, e: React.KeyboardEvent<HTMLElement>, allowArrowDownToTable = false) => {
      if (
        pinModalOpen ||
        anyPickerOpen ||
        document.querySelector('[data-dropdown-open="true"], [role="dialog"][aria-modal="true"]')
      ) {
        return;
      }

      const orderedRefs = [
        customerBtnRef,
        areaBtnRef,
        spBtnRef,
        quickSearchRef,
        fromDateRef,
        toDateRef,
        docTypeRef,
        billWiseBtnRef,
        amountWiseBtnRef,
      ];

      if (e.key === 'ArrowRight') {
        const target = e.target as HTMLInputElement;
        if (target.tagName === 'INPUT') {
          const atEnd =
            (target.selectionStart === 0 && target.selectionEnd === target.value.length) ||
            target.selectionStart === target.value.length;
          if (!atEnd) return;
        }
        const nextEl = orderedRefs[index + 1]?.current;
        if (nextEl) {
          e.preventDefault();
          e.stopPropagation();
          nextEl.focus();
        }
        return;
      }

      if (e.key === 'ArrowLeft') {
        const target = e.target as HTMLInputElement;
        if (target.tagName === 'INPUT') {
          const atStart =
            (target.selectionStart === 0 && target.selectionEnd === target.value.length) ||
            target.selectionStart === 0;
          if (!atStart) return;
        }
        const prevEl = orderedRefs[index - 1]?.current;
        if (prevEl) {
          e.preventDefault();
          e.stopPropagation();
          prevEl.focus();
        }
        return;
      }

      if (allowArrowDownToTable && e.key === 'ArrowDown') {
        e.preventDefault();
        e.stopPropagation();
        focusTableFirstRow();
      }
    },
    [pinModalOpen, anyPickerOpen, focusTableFirstRow]
  );

  const handleTableKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    if (
      pinModalOpen ||
      anyPickerOpen ||
      document.querySelector('[data-dropdown-open="true"], [role="dialog"][aria-modal="true"]')
    ) {
      return;
    }

    if (e.key === 'ArrowDown') {
      if (visibleRows.length === 0) return;
      e.preventDefault();
      e.stopPropagation();
      const nextIdx =
        focusedRowIdx < 0
          ? findNextNavigableRowIdx(-1, 1)
          : findNextNavigableRowIdx(focusedRowIdx, 1);
      if (nextIdx >= 0) {
        setFocusedRowIdx(nextIdx);
        requestAnimationFrame(() => {
          tableBodyRef.current
            ?.querySelector<HTMLElement>(`tr[data-ledger-row-idx="${nextIdx}"]`)
            ?.scrollIntoView({ block: 'nearest' });
        });
      }
      return;
    }

    if (e.key === 'ArrowUp') {
      e.preventDefault();
      e.stopPropagation();
      if (focusedRowIdx <= 0) {
        setFocusedRowIdx(-1);
        customerBtnRef.current?.focus();
        return;
      }
      const prevIdx = findNextNavigableRowIdx(focusedRowIdx, -1);
      if (prevIdx >= 0) {
        setFocusedRowIdx(prevIdx);
        requestAnimationFrame(() => {
          tableBodyRef.current
            ?.querySelector<HTMLElement>(`tr[data-ledger-row-idx="${prevIdx}"]`)
            ?.scrollIntoView({ block: 'nearest' });
        });
      } else {
        setFocusedRowIdx(-1);
        customerBtnRef.current?.focus();
      }
      return;
    }

    if (e.key === ' ') {
      e.preventDefault();
      e.stopPropagation();
      const focused = focusedRowIdx >= 0 ? visibleRows[focusedRowIdx] : undefined;
      if (focused && focused.canDeleteMemo) {
        toggleMemoSelection(focused.id);
      }
      return;
    }

    if (e.key === 'Enter') {
      const activeEl = document.activeElement as HTMLElement | null;
      const activeTag = (activeEl?.tagName || '').toUpperCase();
      if (
        !tableContainerRef.current?.contains(activeEl) ||
        focusedRowIdx < 0 ||
        activeTag === 'INPUT' ||
        activeTag === 'TEXTAREA' ||
        activeTag === 'SELECT' ||
        activeTag === 'BUTTON'
      ) {
        return;
      }
      const focused = visibleRows[focusedRowIdx];
      if (focused && focused.canNavigate) {
        e.preventDefault();
        e.stopPropagation();
        if (focused.entityType === 'INVOICE') {
          router.push(`/billing?invoiceId=${encodeURIComponent(focused.id)}`);
        } else if (focused.entityType === 'RECEIPT') {
          router.push(`/cash-entry?receiptId=${encodeURIComponent(focused.id)}`);
        }
      }
    }
  };

  const handleRowClick = (e: React.MouseEvent, row: UnifiedLedgerRow, idx: number) => {
    setFocusedRowIdx(idx);
    tableContainerRef.current?.focus();
    if (shouldIgnoreRowClick(e as unknown as React.MouseEvent<HTMLElement>)) return;
    if (!row.canNavigate) return;
    if (row.entityType === 'INVOICE') {
      router.push(`/billing?invoiceId=${encodeURIComponent(row.id)}`);
    } else if (row.entityType === 'RECEIPT') {
      router.push(`/cash-entry?receiptId=${encodeURIComponent(row.id)}`);
    }
  };

  const handlePrintLedger = async () => {
    const filterParts: string[] = [];
    if (selectedAreaNames.length > 0) filterParts.push(`Areas: ${selectedAreaNames.join(', ')}`);
    if (selectedCustomerIds.length > 0) filterParts.push(`${selectedCustomerIds.length} Customer(s)`);
    if (selectedSalespersons.length > 0) filterParts.push(`Salesperson: ${selectedSalespersons.join(', ')}`);
    if (fromDate || toDate) filterParts.push(`Period: ${fromDate || '...'} to ${toDate || '...'}`);
    const html = buildUnifiedLedgerPrintHtml({
      storeName: activeStore?.name || 'MAS',
      paperSize: effectivePaperSize,
      viewMode,
      data: {
        ...ledgerData,
        groups: visibleGroups,
        flatRows: visibleRows,
      },
      filterSummary: filterParts.join(' | ') || 'All Customers & Areas',
    });
    await printHtmlDocument(
      html,
      effectivePaperSize,
      `MAS-Master-Ledger-${effectivePaperSize}`
    );
  };

  const handleExportPdf = () => {
    const filterParts: string[] = [];
    if (selectedAreaNames.length > 0) filterParts.push(`Areas: ${selectedAreaNames.join(', ')}`);
    if (selectedCustomerIds.length > 0) filterParts.push(`${selectedCustomerIds.length} Customer(s)`);
    if (selectedSalespersons.length > 0) filterParts.push(`Salesperson: ${selectedSalespersons.join(', ')}`);
    if (fromDate || toDate) filterParts.push(`Period: ${fromDate || '...'} to ${toDate || '...'}`);

    const blob = generateReportTablePdfBlob({
      storeName: activeStore?.name || 'MAS',
      title: `Master Ledger (${viewMode} - ${effectivePaperSize})`,
      filterSummary: filterParts.join(' | ') || 'All Customers & Areas',
      columns:
        viewMode === 'AMOUNT_WISE'
          ? [
              { label: 'Party', align: 'LEFT', widthPct: 30 },
              { label: 'RefNo', align: 'LEFT', widthPct: 14 },
              { label: 'RefDate', align: 'LEFT', widthPct: 12 },
              { label: 'Transaction Type', align: 'LEFT', widthPct: 16 },
              { label: 'Bill Amt', align: 'RIGHT', widthPct: 14 },
              { label: 'Pending Amt', align: 'RIGHT', widthPct: 14 },
            ]
          : viewMode === 'BILL_WISE'
          ? [
              { label: 'RefNo', align: 'LEFT', widthPct: 12 },
              { label: 'RefDate', align: 'LEFT', widthPct: 10 },
              { label: 'Transaction Type', align: 'LEFT', widthPct: 14 },
              { label: 'Bill Amt', align: 'RIGHT', widthPct: 13 },
              { label: 'Paid / Adj', align: 'RIGHT', widthPct: 13 },
              { label: 'Pending Bal', align: 'RIGHT', widthPct: 14 },
              { label: 'Remarks', align: 'LEFT', widthPct: 24 },
            ]
          : [
              { label: 'RefNo', align: 'LEFT', widthPct: 10 },
              { label: 'RefDate', align: 'LEFT', widthPct: 9 },
              { label: 'Transaction Type', align: 'LEFT', widthPct: 15 },
              { label: 'DebitAmt', align: 'RIGHT', widthPct: 12 },
              { label: 'CreditAmt', align: 'RIGHT', widthPct: 12 },
              { label: 'Disc', align: 'RIGHT', widthPct: 9 },
              { label: 'Closing', align: 'RIGHT', widthPct: 14 },
              { label: 'Remarks', align: 'LEFT', widthPct: 19 },
            ],
      rows:
        viewMode === 'AMOUNT_WISE'
          ? visibleRows.map((r) => [
              r.partyName,
              r.refNo,
              r.refDateFormatted,
              r.txnTypeLabel,
              formatINR(r.billAmountPaise),
              formatINR(r.pendingBalancePaise),
            ])
          : visibleGroups.flatMap((grp) => [
              ...grp.rows.map((r) =>
                viewMode === 'BILL_WISE'
                  ? [
                      r.refNo,
                      r.refDateFormatted,
                      r.txnTypeLabel,
                      formatINR(r.billAmountPaise),
                      formatINR(r.paidAdjustedPaise),
                      formatINR(r.pendingBalancePaise),
                      `${grp.partyName}${r.remarks ? ` - ${r.remarks}` : ''}`,
                    ]
                  : [
                      r.refNo,
                      r.refDateFormatted,
                      r.txnTypeLabel,
                      r.debitPaise ? formatINR(r.debitPaise) : '',
                      r.creditPaise ? formatINR(r.creditPaise) : '',
                      r.discPaise ? formatINR(r.discPaise) : '',
                      formatClosingDrCr(r.closingPaise),
                      r.remarks || grp.partyName,
                    ]
              ),
              viewMode === 'BILL_WISE'
                ? ['', '', `${grp.partyName} Closing`, '', '', formatClosingDrCr(grp.closingBalancePaise), '']
                : ['', '', `${grp.partyName} Closing`, '', '', '', formatClosingDrCr(grp.closingBalancePaise), ''],
            ]),
      totalsRow:
        viewMode === 'AMOUNT_WISE'
          ? ['GRAND TOTAL', '', '', `Tax: ${formatINR(ledgerData.grandTotals.taxInvoiceTotalPaise)}`, `Memo: ${formatINR(ledgerData.grandTotals.estimateMemoTotalPaise)}`, formatClosingDrCr(ledgerData.grandTotals.closingBalancePaise)]
          : viewMode === 'BILL_WISE'
          ? ['GRAND TOTAL', '', '', `Tax: ${formatINR(ledgerData.grandTotals.taxInvoiceTotalPaise)}`, `Memo: ${formatINR(ledgerData.grandTotals.estimateMemoTotalPaise)}`, formatClosingDrCr(ledgerData.grandTotals.closingBalancePaise), '']
          : ['GRAND TOTAL', '', '', `Tax: ${formatINR(ledgerData.grandTotals.taxInvoiceTotalPaise)}`, `Memo: ${formatINR(ledgerData.grandTotals.estimateMemoTotalPaise)}`, '', formatClosingDrCr(ledgerData.grandTotals.closingBalancePaise), ''],
    });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `MAS-Master-Ledger-${effectivePaperSize}.pdf`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  };

  const handleConfirmBatchDelete = async (rawPin: string, pinHash: string) => {
    const ids = Array.from(selectedMemoIds);
    if (ids.length === 0 || !activeStoreId) return;
    setIsDeleting(true);
    try {
      const isOnline = typeof navigator === 'undefined' ? true : navigator.onLine;
      for (const id of ids) {
        const invMeta = invoices.find((x) => x.id === id);
        const localOnly = await isUnsyncedLocalMemoInStore(
          activeStoreId,
          id,
          invMeta?.invoice_number
        );
        if (!localOnly && isOnline && isSupabaseConfigured() && supabase) {
          const { data, error } = await supabase.rpc('delete_invoice_with_pin_atomic', {
            p_store_id: activeStoreId,
            p_invoice_id: id,
            p_approval_pin: rawPin,
            p_reason: 'Deleted from Master Ledger',
            p_delete_pin_hash: pinHash,
          });
          const errMessage = String(error?.message || (data as any)?.message || '');
          if (/not found|access denied/i.test(errMessage)) {
            await applyOfflineMemoDelete({
              storeId: activeStoreId,
              invoiceId: id,
              invoiceNumber: invMeta?.invoice_number,
              deletePinHash: pinHash,
              forceLocalOnly: true,
            });
            continue;
          }
          if (error) throw error;
          if (data && typeof data === 'object' && 'success' in data && !(data as any).success) {
            throw new Error((data as any).message || 'Delete failed.');
          }
        } else {
          await applyOfflineMemoDelete({
            storeId: activeStoreId,
            invoiceId: id,
            invoiceNumber: invMeta?.invoice_number,
            deletePinHash: pinHash,
            forceLocalOnly: localOnly,
          });
        }
      }
      await markInvoicesDeletedLocally(activeStoreId, ids);
      await syncAccountingState(queryClient, activeStoreId, { scope: 'VOID_MEMO' });
      setSelectedMemoIds(new Set());
      setPinModalOpen(false);
      setToastMsg(`Deleted ${ids.length} Estimate Memo(s) cleanly.`);
      setTimeout(() => setToastMsg(null), 3500);
    } catch (err) {
      setErrorMsg(formatUserError(err).message);
    } finally {
      setIsDeleting(false);
    }
  };

  const colCount = viewMode === 'AMOUNT_WISE' ? 7 : viewMode === 'BILL_WISE' ? 8 : 9;
  let runningRowIdx = 0;

  return (
    <div
      data-ledger-nav="true"
      onKeyDown={handleLedgerRootKeyDown}
      className="flex-1 min-h-0 w-full overflow-hidden flex flex-col bg-amber-50/80"
    >
      {/* TOP BAR ROW 1: Pickers (Customers -> Areas -> Salespersons) + Quick Search + Right Actions */}
      <div className="bg-amber-100 border-b border-amber-300 px-2.5 py-1.5 shrink-0 flex items-center gap-2 w-full min-w-0">
        <div className="flex items-center gap-1.5 shrink-0">
          <MultiSelectPicker
            label="Customers"
            options={customerOptions}
            selectedIds={selectedCustomerIds}
            onChangeSelectedIds={setSelectedCustomerIds}
            icon={<Users className="w-3.5 h-3.5 text-amber-700" />}
            searchPlaceholder="Search name, area or phone..."
            emptyText="No matching customers found"
            buttonRef={customerBtnRef}
            onTriggerKeyDown={(e) => handleFilterBarKeyDown(0, e)}
            onOpenChange={setAnyPickerOpen}
            onAdvanceFocus={() => areaBtnRef.current?.focus()}
          />
          <MultiSelectPicker
            label="Areas"
            options={areaOptions}
            selectedIds={selectedAreaNames}
            onChangeSelectedIds={setSelectedAreaNames}
            icon={<MapPin className="w-3.5 h-3.5 text-amber-700" />}
            searchPlaceholder="Search areas..."
            emptyText="No matching areas found"
            buttonRef={areaBtnRef}
            onTriggerKeyDown={(e) => handleFilterBarKeyDown(1, e)}
            onOpenChange={setAnyPickerOpen}
            onAdvanceFocus={() => spBtnRef.current?.focus()}
          />
          <MultiSelectPicker
            label="Salespersons"
            options={salespersonOptions}
            selectedIds={selectedSalespersons}
            onChangeSelectedIds={setSelectedSalespersons}
            icon={<UserCheck className="w-3.5 h-3.5 text-amber-700" />}
            searchPlaceholder="Search salesperson..."
            emptyText="No matching salespersons found"
            buttonRef={spBtnRef}
            onTriggerKeyDown={(e) => handleFilterBarKeyDown(2, e)}
            onOpenChange={setAnyPickerOpen}
            onAdvanceFocus={() => quickSearchRef.current?.focus()}
          />
        </div>

        {/* Center Quick Search */}
        <div className="relative flex-1 min-w-[170px]">
          <Search className="w-4 h-4 text-slate-400 absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
          <input
            ref={quickSearchRef}
            type="text"
            value={quickSearch}
            onChange={(e) => {
              setQuickSearch(e.target.value);
              setFocusedRowIdx(-1);
            }}
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                e.preventDefault();
                e.stopPropagation();
                fromDateRef.current?.focus();
                return;
              }
              handleFilterBarKeyDown(3, e, true);
            }}
            placeholder="Search ref no, party, amount, remarks..."
            className="w-full h-9 pl-8 pr-8 bg-white border border-amber-300 rounded-md text-[15px] font-medium text-slate-900 mas-focus-ring"
          />
          {quickSearch.length > 0 && (
            <button
              type="button"
              tabIndex={-1}
              data-enter-skip="true"
              onClick={() => {
                setQuickSearch('');
                quickSearchRef.current?.focus();
              }}
              className="absolute right-2 top-1/2 -translate-y-1/2 w-5 h-5 rounded-full bg-slate-100 hover:bg-slate-200 text-slate-700 inline-flex items-center justify-center text-xs font-bold cursor-pointer"
              aria-label="Clear quick search"
            >
              &times;
            </button>
          )}
        </div>

        {/* Right Pinned Actions */}
        <div className="shrink-0 ml-auto flex items-center gap-1.5">
          <button
            type="button"
            onClick={() => setManualPaperSize(effectivePaperSize === 'A5' ? 'A4' : 'A5')}
            className="h-9 px-2.5 rounded-md bg-white border border-amber-300 hover:border-amber-500 text-[13px] font-extrabold text-slate-900 cursor-pointer whitespace-nowrap"
            title="Auto A5 for 1 customer, A4 for multiple/areas. Click to override."
          >
            {effectivePaperSize}
          </button>
          <button
            type="button"
            onClick={() => void handlePrintLedger()}
            className="h-9 px-3 rounded-md bg-blue-600 hover:bg-blue-700 text-white text-[14px] font-bold inline-flex items-center gap-1.5 cursor-pointer whitespace-nowrap"
          >
            <Printer className="w-4 h-4" />
            <span>Print</span>
          </button>
          <button
            type="button"
            onClick={handleExportPdf}
            className="h-9 px-3 rounded-md bg-white border border-slate-300 hover:bg-slate-50 text-slate-900 text-[14px] font-bold inline-flex items-center gap-1.5 cursor-pointer whitespace-nowrap"
          >
            <FileDown className="w-4 h-4" />
            <span>PDF</span>
          </button>
          <button
            type="button"
            onClick={() => router.push('/')}
            className="h-9 px-3 rounded-md bg-slate-900 hover:bg-slate-800 text-white text-[14px] font-bold inline-flex items-center gap-1 cursor-pointer whitespace-nowrap"
          >
            <X className="w-4 h-4" />
            <span>Close</span>
          </button>
        </div>
      </div>

      {/* TOP BAR ROW 2: Full-Width DD/MM/YY Dates & View Modes */}
      <div className="bg-amber-200/70 border-b-2 border-amber-400 px-2.5 py-1.5 shrink-0 flex items-center gap-2 flex-wrap xl:flex-nowrap">
        <div className="flex items-center gap-1.5 shrink-0">
          <span className="text-[14px] font-bold text-slate-900">From</span>
          <div className="min-w-[138px] w-[142px] shrink-0">
            <DateInputDDMMYY
              inputRef={fromDateRef}
              value={fromDate}
              onChange={setFromDate}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  e.preventDefault();
                  toDateRef.current?.focus();
                  return;
                }
                handleFilterBarKeyDown(4, e, true);
              }}
              className="h-9 w-full pl-2.5 pr-8 bg-white border border-amber-300 rounded-md text-[15px] font-semibold tabular-nums text-slate-900"
            />
          </div>
          <span className="text-[14px] font-bold text-slate-900 ml-1">To</span>
          <div className="min-w-[138px] w-[142px] shrink-0">
            <DateInputDDMMYY
              inputRef={toDateRef}
              value={toDate}
              onChange={setToDate}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  e.preventDefault();
                  docTypeRef.current?.focus();
                  return;
                }
                handleFilterBarKeyDown(5, e, true);
              }}
              className="h-9 w-full pl-2.5 pr-8 bg-white border border-amber-300 rounded-md text-[15px] font-semibold tabular-nums text-slate-900"
            />
          </div>
        </div>

        <select
          ref={docTypeRef}
          value={docType}
          onChange={(e) => setDocType(e.target.value as LedgerDocTypeFilter)}
          onKeyDown={(e) => {
            if (e.key === 'Enter') {
              e.preventDefault();
              billWiseBtnRef.current?.focus();
              return;
            }
            handleFilterBarKeyDown(6, e, true);
          }}
          className="h-9 px-2.5 bg-white border border-amber-300 rounded-md text-[14px] font-bold text-slate-900 mas-focus-ring shrink-0"
        >
          <option value="ALL">All Docs</option>
          <option value="PAKKA_GST">Tax Invoice</option>
          <option value="KACCHA_ESTIMATE">Estimate Memo</option>
        </select>

        <button
          ref={billWiseBtnRef}
          type="button"
          onClick={() => setViewMode((m) => (m === 'BILL_WISE' ? 'STANDARD' : 'BILL_WISE'))}
          onKeyDown={(e) => {
            if (e.key === 'Enter') {
              e.preventDefault();
              setViewMode((m) => (m === 'BILL_WISE' ? 'STANDARD' : 'BILL_WISE'));
              amountWiseBtnRef.current?.focus();
              return;
            }
            handleFilterBarKeyDown(7, e, true);
          }}
          className={`h-9 px-3 rounded-md border text-[14px] font-bold cursor-pointer mas-focus-ring shrink-0 whitespace-nowrap ${
            viewMode === 'BILL_WISE'
              ? 'bg-slate-900 text-white border-slate-900'
              : 'bg-white text-slate-900 border-amber-300 hover:bg-amber-50'
          }`}
        >
          Bill-Wise
        </button>

        <button
          ref={amountWiseBtnRef}
          type="button"
          onClick={() => setViewMode((m) => (m === 'AMOUNT_WISE' ? 'STANDARD' : 'AMOUNT_WISE'))}
          onKeyDown={(e) => {
            if (e.key === 'Enter') {
              e.preventDefault();
              setViewMode((m) => (m === 'AMOUNT_WISE' ? 'STANDARD' : 'AMOUNT_WISE'));
              focusTableFirstRow();
              return;
            }
            handleFilterBarKeyDown(8, e, true);
          }}
          className={`h-9 px-3 rounded-md border text-[14px] font-bold cursor-pointer mas-focus-ring shrink-0 whitespace-nowrap ${
            viewMode === 'AMOUNT_WISE'
              ? 'bg-slate-900 text-white border-slate-900'
              : 'bg-white text-slate-900 border-amber-300 hover:bg-amber-50'
          }`}
        >
          Amount-Wise
        </button>

        {viewMode === 'AMOUNT_WISE' && (
          <button
            type="button"
            onClick={() => setAmountSortDir((d) => (d === 'DESC' ? 'ASC' : 'DESC'))}
            className="h-9 px-2.5 rounded-md bg-white border border-amber-400 text-[13px] font-bold text-slate-900 inline-flex items-center gap-1 cursor-pointer shrink-0 whitespace-nowrap"
          >
            <ArrowUpDown className="w-3.5 h-3.5" />
            <span>{amountSortDir === 'DESC' ? 'High ↓' : 'Low ↑'}</span>
          </button>
        )}

        {hasAnyFilter && (
          <button
            type="button"
            onClick={handleResetFilters}
            className="h-9 px-2.5 rounded-md bg-white border border-amber-400 hover:bg-amber-50 text-[13px] font-bold text-slate-800 inline-flex items-center gap-1 cursor-pointer shrink-0 whitespace-nowrap ml-auto"
          >
            <RotateCcw className="w-3.5 h-3.5" />
            <span>Reset</span>
          </button>
        )}
      </div>

      {errorMsg && (
        <div className="bg-red-100 border-b border-red-300 px-3 py-1.5 text-sm font-semibold text-red-900 flex items-center justify-between shrink-0">
          <span>{errorMsg}</span>
          <button type="button" onClick={() => setErrorMsg(null)} className="cursor-pointer">
            <X className="w-4 h-4" />
          </button>
        </div>
      )}
      {toastMsg && (
        <div className="bg-emerald-100 border-b border-emerald-300 px-3 py-1.5 text-sm font-semibold text-emerald-900 shrink-0">
          {toastMsg}
        </div>
      )}

      {/* ALWAYS-VISIBLE STICKY TABLE GRID */}
      <div
        ref={tableContainerRef}
        tabIndex={0}
        onKeyDown={handleTableKeyDown}
        className="flex-1 min-h-0 bg-white overflow-y-auto overflow-x-auto outline-none focus:ring-2 focus:ring-inset focus:ring-amber-400/70"
      >
        <table className="w-full border-collapse text-left text-[15px]">
          <thead className="sticky top-0 z-10 bg-amber-200 border-b-2 border-amber-400 text-slate-900 text-[15px] font-bold">
            {viewMode === 'AMOUNT_WISE' ? (
              <tr>
                <th className="py-2 px-2.5 w-10 text-center">Sel</th>
                <th className="py-2 px-2.5">Party</th>
                <th className="py-2 px-2.5">RefNo</th>
                <th className="py-2 px-2.5">Date</th>
                <th className="py-2 px-2.5">Type</th>
                <th className="py-2 px-2.5 text-right">Bill Amt</th>
                <th className="py-2 px-2.5 text-right">Pending Amt</th>
              </tr>
            ) : viewMode === 'BILL_WISE' ? (
              <tr>
                <th className="py-2 px-2.5 w-10 text-center">Sel</th>
                <th className="py-2 px-2.5">RefNo</th>
                <th className="py-2 px-2.5">Date</th>
                <th className="py-2 px-2.5">Party / Details</th>
                <th className="py-2 px-2.5">Type</th>
                <th className="py-2 px-2.5 text-right">Bill Amt</th>
                <th className="py-2 px-2.5 text-right">Paid / Adj</th>
                <th className="py-2 px-2.5 text-right">Pending Bal</th>
              </tr>
            ) : (
              <tr>
                <th className="py-2 px-2 w-9 text-center">Sel</th>
                <th className="py-2 px-2.5">RefNo</th>
                <th className="py-2 px-2.5">RefDate</th>
                <th className="py-2 px-2.5">Transaction Type</th>
                <th className="py-2 px-2.5 text-right">DebitAmt</th>
                <th className="py-2 px-2.5 text-right">CreditAmt</th>
                <th className="py-2 px-2.5 text-right">Disc</th>
                <th className="py-2 px-2.5 text-right">Closing</th>
                <th className="py-2 px-2.5">Remarks</th>
              </tr>
            )}
          </thead>

          <tbody ref={tableBodyRef} className="divide-y divide-slate-200">
            {loading ? (
              <tr>
                <td colSpan={colCount} className="py-12 text-center text-slate-600 font-semibold">
                  Loading Master Ledger...
                </td>
              </tr>
            ) : visibleRows.length === 0 ? (
              <tr>
                <td colSpan={colCount} className="py-12 text-center text-slate-500 font-semibold">
                  No transactions match the selected filters
                </td>
              </tr>
            ) : viewMode === 'AMOUNT_WISE' ? (
              visibleRows.map((row, idx) => {
                const isFocused = idx === focusedRowIdx;
                const isChecked = selectedMemoIds.has(row.id);
                return (
                  <tr
                    key={row.id}
                    data-ledger-row-idx={idx}
                    onClick={(e) => handleRowClick(e, row, idx)}
                    className={`cursor-pointer ${
                      row.invoiceType === 'PAKKA_GST'
                        ? 'bg-blue-100/85 hover:bg-blue-100'
                        : 'bg-white hover:bg-amber-50'
                    } ${isFocused ? 'ring-2 ring-inset ring-slate-900' : ''}`}
                  >
                    <td className="py-1.5 px-2.5 text-center">
                      {row.canDeleteMemo && (
                        <input
                          type="checkbox"
                          checked={isChecked}
                          onChange={() => toggleMemoSelection(row.id)}
                          className="w-4 h-4 cursor-pointer"
                        />
                      )}
                    </td>
                    <td className="py-1.5 px-2.5 font-bold text-slate-900">{row.partyName}</td>
                    <td className="py-1.5 px-2.5 font-mono font-semibold">{row.refNo}</td>
                    <td className="py-1.5 px-2.5 font-mono">{row.refDateFormatted}</td>
                    <td className="py-1.5 px-2.5">{row.txnTypeLabel}</td>
                    <td className="py-1.5 px-2.5 text-right font-mono tabular-nums">
                      {formatINR(row.billAmountPaise)}
                    </td>
                    <td className="py-1.5 px-2.5 text-right font-mono font-bold tabular-nums">
                      {formatINR(row.pendingBalancePaise)}
                    </td>
                  </tr>
                );
              })
            ) : (
              visibleGroups.map((grp) => (
                <React.Fragment key={grp.partyId}>
                  <tr className="bg-amber-100/90 border-y border-amber-300">
                    <td colSpan={colCount} className="py-1.5 px-3 font-extrabold text-[15px] text-slate-900">
                      {grp.partyName}
                      {grp.areaName ? ` — ${grp.areaName}` : ''}
                      {grp.phone ? ` (${grp.phone})` : ''}
                    </td>
                  </tr>
                  {grp.rows.map((row) => {
                    const idx = runningRowIdx++;
                    const isFocused = idx === focusedRowIdx;
                    const isChecked = selectedMemoIds.has(row.id);
                    const toneClass = isFocused
                      ? 'bg-sky-600 text-white'
                      : row.rowKind === 'PLACEHOLDER'
                      ? 'bg-slate-50/80 text-slate-500 italic'
                      : row.rowKind === 'OPENING'
                      ? 'bg-slate-50/90 text-slate-700 font-semibold'
                      : row.txnTypeLabel === 'Return'
                      ? 'bg-rose-50/70 hover:bg-rose-100/70 text-slate-900'
                      : row.entityType === 'RECEIPT'
                      ? 'bg-white hover:bg-slate-50 text-slate-900'
                      : row.invoiceType === 'PAKKA_GST'
                      ? 'bg-blue-100/75 hover:bg-blue-100 text-slate-900'
                      : 'bg-amber-50/75 hover:bg-amber-100/70 text-slate-900';

                    return (
                      <tr
                        key={`${row.entityType}-${row.id}`}
                        data-ledger-row-idx={idx}
                        onClick={(e) => handleRowClick(e, row, idx)}
                        className={`${row.canNavigate ? 'cursor-pointer' : 'cursor-default'} ${toneClass}`}
                      >
                        <td className="py-1.5 px-2 text-center">
                          {row.canDeleteMemo && (
                            <input
                              type="checkbox"
                              checked={isChecked}
                              onChange={() => toggleMemoSelection(row.id)}
                              className={`w-4 h-4 cursor-pointer accent-rose-600 ${
                                isFocused ? 'ring-2 ring-white rounded-sm' : ''
                              }`}
                            />
                          )}
                        </td>
                        <td
                          className={`py-1.5 px-2.5 font-mono font-semibold whitespace-nowrap ${
                            isFocused ? 'text-white' : 'text-slate-900'
                          }`}
                        >
                          {row.refNo}
                        </td>
                        <td
                          className={`py-1.5 px-2.5 font-mono whitespace-nowrap ${
                            isFocused ? 'text-white' : 'text-slate-800'
                          }`}
                        >
                          {row.refDateFormatted}
                        </td>
                        {viewMode === 'BILL_WISE' ? (
                          <>
                            <td
                              className={`py-1.5 px-2.5 text-[14px] ${
                                isFocused ? 'text-white' : 'text-slate-700'
                              }`}
                            >
                              <span
                                className={`font-semibold ${
                                  isFocused ? 'text-white' : 'text-slate-900'
                                }`}
                              >
                                {grp.partyName}
                              </span>
                              {row.remarks ? (
                                <span
                                  className={`ml-1.5 ${
                                    isFocused ? 'text-sky-100' : 'text-slate-600'
                                  }`}
                                >
                                  &bull; {row.remarks}
                                </span>
                              ) : null}
                            </td>
                            <td className="py-1.5 px-2.5 whitespace-nowrap">
                              <span>{row.txnTypeLabel}</span>
                            </td>
                            <td className="py-1.5 px-2.5 text-right font-mono tabular-nums whitespace-nowrap">
                              {formatINR(row.billAmountPaise)}
                            </td>
                            <td className="py-1.5 px-2.5 text-right font-mono tabular-nums whitespace-nowrap">
                              {formatINR(row.paidAdjustedPaise)}
                            </td>
                            <td className="py-1.5 px-2.5 text-right font-mono font-bold tabular-nums whitespace-nowrap">
                              {formatINR(row.pendingBalancePaise)}
                            </td>
                          </>
                        ) : (
                          <>
                            <td className="py-1.5 px-2.5 whitespace-nowrap">
                              <span>{row.txnTypeLabel}</span>
                              {row.isConverted && (
                                <span
                                  className={`ml-1.5 text-[11px] font-bold px-1.5 py-0.5 rounded border ${
                                    isFocused
                                      ? 'bg-sky-800 text-white border-sky-200'
                                      : 'bg-emerald-100 text-emerald-800 border-emerald-300'
                                  }`}
                                >
                                  Converted{row.convertedToNumber ? ` -> ${row.convertedToNumber}` : ''}
                                </span>
                              )}
                            </td>
                            <td className="py-1.5 px-2.5 text-right font-mono tabular-nums whitespace-nowrap">
                              {row.debitPaise ? formatINR(row.debitPaise) : ''}
                            </td>
                            <td className="py-1.5 px-2.5 text-right font-mono tabular-nums whitespace-nowrap">
                              {row.creditPaise ? formatINR(row.creditPaise) : ''}
                            </td>
                            <td className="py-1.5 px-2.5 text-right font-mono tabular-nums whitespace-nowrap">
                              {row.discPaise ? formatINR(row.discPaise) : ''}
                            </td>
                            <td className="py-1.5 px-2.5 text-right font-mono font-bold tabular-nums whitespace-nowrap">
                              {formatClosingDrCr(row.closingPaise)}
                            </td>
                            <td
                              title={row.remarks || ''}
                              className={`py-1.5 px-2.5 max-w-[240px] truncate text-[14px] ${
                                isFocused ? 'text-sky-100' : 'text-slate-600'
                              }`}
                            >
                              {row.remarks}
                            </td>
                          </>
                        )}
                      </tr>
                    );
                  })}

                  <tr className="bg-blue-200/80 text-blue-950 font-bold">
                    <td colSpan={colCount - 2} className="py-1 px-3 text-right">
                      Party Tax Invoice Total
                    </td>
                    <td className="py-1 px-2.5 text-right font-mono tabular-nums whitespace-nowrap">
                      {formatINR(grp.taxInvoiceTotalPaise)}
                    </td>
                    <td />
                  </tr>
                  <tr className="bg-amber-200/80 text-amber-950 font-bold">
                    <td colSpan={colCount - 2} className="py-1 px-3 text-right">
                      Party Estimate Memo Total
                    </td>
                    <td className="py-1 px-2.5 text-right font-mono tabular-nums whitespace-nowrap">
                      {formatINR(grp.estimateMemoTotalPaise)}
                    </td>
                    <td />
                  </tr>
                  <tr className="bg-emerald-100/90 border-y border-emerald-400 text-slate-900 font-extrabold">
                    <td colSpan={colCount - 2} className="py-1 px-3 text-right">
                      Party Closing Balance
                    </td>
                    <td className="py-1 px-2.5 text-right font-mono tabular-nums whitespace-nowrap">
                      {formatClosingDrCr(grp.closingBalancePaise)}
                    </td>
                    <td />
                  </tr>
                </React.Fragment>
              ))
            )}
          </tbody>

          <tfoot className="sticky bottom-0 z-20 bg-slate-900 text-white font-extrabold text-[14px]">
            <tr>
              <td colSpan={colCount - 4} className="py-2 px-3">
                GRAND TOTAL
              </td>
              <td className="py-2 px-2.5 text-right font-mono tabular-nums whitespace-nowrap">
                <span className="px-2 py-0.5 rounded bg-blue-600 text-white text-xs">
                  Tax: {formatINR(ledgerData.grandTotals.taxInvoiceTotalPaise)}
                </span>
              </td>
              <td className="py-2 px-2.5 text-right font-mono tabular-nums whitespace-nowrap">
                <span className="px-2 py-0.5 rounded bg-amber-500 text-slate-950 text-xs">
                  Memo: {formatINR(ledgerData.grandTotals.estimateMemoTotalPaise)}
                </span>
              </td>
              <td colSpan={2} className="py-2 px-2.5 text-right font-mono tabular-nums whitespace-nowrap">
                Closing: {formatClosingDrCr(ledgerData.grandTotals.closingBalancePaise)}
              </td>
            </tr>
          </tfoot>
        </table>
      </div>

      {/* SLIM PINNED BOTTOM BAR */}
      <div className="shrink-0 bg-slate-200 border-t-2 border-slate-300 px-3 py-1.5 flex items-center justify-between gap-2">
        <button
          type="button"
          disabled={selectedMemoIds.size === 0 || isDeleting}
          onClick={() => setPinModalOpen(true)}
          className="bg-rose-600 hover:bg-rose-700 disabled:bg-slate-400 text-white font-bold text-[15px] px-3 py-1 rounded-lg whitespace-nowrap inline-flex items-center gap-1.5 cursor-pointer"
        >
          <Trash2 className="w-4 h-4" />
          <span>
            {selectedMemoIds.size > 0
              ? `Delete Selected (${selectedMemoIds.size})`
              : 'Delete Selected'}
          </span>
        </button>

        <div className="text-[13px] xl:text-[14px] font-medium text-slate-700 whitespace-nowrap">
          Enter: Open / Next &bull; Space: Multi-Select &bull; F1: Select All &bull; Esc: Close
        </div>
      </div>

      <MemoPinModal
        open={pinModalOpen}
        action="delete"
        storeId={activeStoreId}
        invoiceIds={Array.from(selectedMemoIds)}
        memoLabel={`${selectedMemoIds.size} Selected Estimate Memo(s)`}
        onClose={() => setPinModalOpen(false)}
        onVerified={(res) => void handleConfirmBatchDelete(res.rawPin, res.pinHash)}
      />
    </div>
  );
}

export default function UnifiedMasterLedgerPage() {
  return (
    <ModuleErrorBoundary moduleName="Master Ledger">
      <Suspense fallback={<div className="p-8 text-center text-slate-600">Loading Master Ledger...</div>}>
        <UnifiedMasterLedgerInner />
      </Suspense>
    </ModuleErrorBoundary>
  );
}
