'use client';

import { ModuleErrorBoundary } from '@/components/ModuleErrorBoundary';
import React, { useState, useEffect, useCallback, useMemo, useRef, Suspense } from 'react';
import { useRouter, useSearchParams } from 'next/navigation';
import { useHotkeys } from 'react-hotkeys-hook';
import { useQueryClient } from '@tanstack/react-query';
import Decimal from 'decimal.js';
import {
  Users,
  Search,
  Plus,
  Printer,
  DollarSign,
  ShieldAlert,
  CheckCircle2,
  AlertTriangle,
  Edit3,
  MapPin,
  Save,
  X,
  CreditCard,
  Share2,
  MessageCircle,
  Lock,
  BookOpen,
  UserCog,
  FileSpreadsheet,
  Mail,
  Phone,
  ArrowLeftRight,
  ArrowLeft,
  Trash2,
} from 'lucide-react';
import { supabase, isSupabaseConfigured } from '@/lib/supabase';
import { CachedParty, PartyOpeningBill, addCachedParty, deletePartyAtomic, saveDuplicateBillingDraft } from '@/lib/offline-store';
import MemoPinModal from '@/components/MemoPinModal';
import { shouldIgnoreRowClick } from '@/lib/row-click';
import { syncAccountingState } from '@/lib/sync-accounting-state';
import { formatUserError } from '@/lib/format-user-error';
import { INITIAL_MOCK_STORE } from '@/lib/mock-data';
import { formatINR, toPaise, toRupees, paiseToDecimalString } from '@/lib/money';
import { dispatchViaEmail, extractPartyPhoneNumbers, formatPartyPhoneList, type PartyPhoneCandidate } from '@/lib/dispatch-utils';
import { printCustomerLedgerStatement } from '@/lib/print-dispatcher';
import { generatePartyStatementPdfBlob } from '@/lib/pdf-blob-generator';
import { sendDocumentOnWhatsApp, sanitizeStorageDocNumber } from '@/lib/whatsapp-share';
import WhatsAppMultiNumberModal from '@/components/modals/WhatsAppMultiNumberModal';
import {
  buildFollowupMessage,
  formatFollowupTimestamp,
  recordFollowupSent,
  resolveFollowupEmailTarget,
  resolveFollowupWhatsAppTarget,
  sanitizeWhatsAppNumber,
} from '@/lib/followup-message';
import { useTenantConfig } from '@/context/TenantConfigContext';
import { useMasterData } from '@/context/MasterDataContext';
import { buildAreaLookupMap, normalizeRouteAreaIds, partyMatchesRoute } from '@/lib/route-area-utils';
import BillSettlementModal from '@/components/modals/BillSettlementModal';
import PartyMasterEditor from '@/components/customers/PartyMasterEditor';
import SkeletonLoader from '@/components/ui/SkeletonLoader';
import EmptyState from '@/components/ui/EmptyState';
import ActiveFilterChips from '@/components/ui/ActiveFilterChips';

export interface LedgerEntry {
  transaction_date: string;
  document_number: string;
  document_type: string;
  ledger_scope: string; // 'TAX_ONLY' | 'MEMO_ONLY' | 'CONSOLIDATED'
  description: string;
  debit_paise: number;
  credit_paise: number;
  running_balance_paise: number;
  status: string;
}

interface RawLedgerRow {
  transaction_date: string;
  document_number: string;
  document_type: string;
  ledger_scope: string;
  description: string;
  debit_paise: number;
  credit_paise: number;
  status: string;
}

export interface OutstandingBillRow {
  id: string;
  source: 'LIVE_INVOICE' | 'OPENING_BILL';
  docNumber: string;
  billDate: string;
  dueDate: string;
  followupDate: string;
  scope: 'TAX' | 'MEMO';
  totalPaise: number;
  paidPaise: number;
  balanceDuePaise: number;
  overdueDays: number;
  status: 'UNPAID' | 'PARTIAL' | 'PAID';
}

function addDaysToIso(isoDate: string, days: number): string {
  if (!isoDate) return '';
  const d = new Date(`${isoDate}T00:00:00Z`);
  if (Number.isNaN(d.getTime())) return isoDate;
  d.setUTCDate(d.getUTCDate() + Math.max(0, days));
  return d.toISOString().split('T')[0];
}

function diffDaysFromToday(isoDate: string): number {
  if (!isoDate) return 0;
  const target = new Date(`${isoDate}T00:00:00Z`).getTime();
  const todayStr = new Date().toISOString().split('T')[0];
  const today = new Date(`${todayStr}T00:00:00Z`).getTime();
  if (Number.isNaN(target)) return 0;
  return Math.max(0, Math.floor((today - target) / (1000 * 60 * 60 * 24)));
}

function CustomersPageContent() {
  const queryClient = useQueryClient();
  const router = useRouter();
  const searchParams = useSearchParams();
  const { activeStore, isReadOnlyLicense, hasFeature } = useTenantConfig();
  const canDispatchWhatsApp = hasFeature('whatsapp_dispatch');
  const { parties, areas, routes, setPartiesState, refreshMasterData, financialVersion } = useMasterData();
  const areaById = useMemo(() => buildAreaLookupMap(areas), [areas]);
  const [ledgerActionError, setLedgerActionError] = useState<string | null>(null);
  const activeStoreId = activeStore?.id || INITIAL_MOCK_STORE.id;
  const activeStoreName = activeStore?.name || INITIAL_MOCK_STORE.name;

  const searchInputRef = useRef<HTMLInputElement>(null);

  // Selection & Workspace Mode ('LEDGER' = Directory + Statement | 'MASTER' = Full-Screen Party Master)
  const [selectedPartyId, setSelectedPartyId] = useState<string | null>(null);
  const [isCreatingNew, setIsCreatingNew] = useState(false);
  const [newAccountNonce, setNewAccountNonce] = useState(1);
  const [workspaceMode, setWorkspaceMode] = useState<'MASTER' | 'LEDGER'>('LEDGER');
  const [ledgerSubView, setLedgerSubView] = useState<'STATEMENT' | 'OUTSTANDING'>('STATEMENT');
  const [masterTab, setMasterTab] = useState<
    'INFO' | 'BANK' | 'OPENING' | 'LOGISTICS' | 'SITES' | 'OTHER_DOCS' | 'VEHICLES_PROMO'
  >('INFO');

  // 200ms Debounced Sidebar Search & Area Filters
  const [searchInput, setSearchInput] = useState('');
  const [debouncedSearch, setDebouncedSearch] = useState('');
  const [selectedMainAreaFilter, setSelectedMainAreaFilter] = useState<string>('ALL');
  const [selectedAreaFilter, setSelectedAreaFilter] = useState<string>('ALL');

  // Ledger Query State
  const [ledgerScope, setLedgerScope] = useState<'CONSOLIDATED' | 'TAX_ONLY' | 'MEMO_ONLY'>('CONSOLIDATED');
  const [fromDate, setFromDate] = useState<string>(
    new Date(Date.now() - 60 * 24 * 60 * 60 * 1000).toISOString().split('T')[0]
  );
  const [toDate, setToDate] = useState<string>(new Date().toISOString().split('T')[0]);
  const [datePreset, setDatePreset] = useState<'30D' | '60D' | 'FY' | 'ALL'>('60D');
  const [priorPeriodDeltaPaise, setPriorPeriodDeltaPaise] = useState<number>(0);
  const [rawLedgerRows, setRawLedgerRows] = useState<RawLedgerRow[]>([]);
  const [allOutstandingBills, setAllOutstandingBills] = useState<OutstandingBillRow[]>([]);
  const [isLoadingLedger, setIsLoadingLedger] = useState(false);
  const [ledgerRefreshNonce, setLedgerRefreshNonce] = useState(0);
  const [showMobileDirectoryDrawer, setShowMobileDirectoryDrawer] = useState(false);

  // Modals
  const [showSettlementModal, setShowSettlementModal] = useState(false);
  const [showEditCreditModal, setShowEditCreditModal] = useState(false);
  const [showShareModal, setShowShareModal] = useState(false);
  const [flashMessage, setFlashMessage] = useState<string | null>(null);
  const [showWhatsappPrompt, setShowWhatsappPrompt] = useState(false);
  const [whatsappPromptInput, setWhatsappPromptInput] = useState('');
  const [isSavingWhatsapp, setIsSavingWhatsapp] = useState(false);

  // Void Estimate Memo State
  const [voidMemoTarget, setVoidMemoTarget] = useState<LedgerEntry | null>(null);
  const [voidReason, setVoidReason] = useState('');
  const [isVoiding, setIsVoiding] = useState(false);

  // Credit Terms Quick Edit State
  const [editLimitRupees, setEditLimitRupees] = useState<string>('');
  const [editCreditDays, setEditCreditDays] = useState<number>(30);
  const [editTier, setEditTier] = useState<
    'RETAILER' | 'SUPER_STOCKIST' | 'WHOLESALER' | 'SEMI_WHOLESALER' | 'SPECIAL'
  >('RETAILER');
  const [editCreditHold, setEditCreditHold] = useState<boolean>(false);
  const [editCreditHoldReason, setEditCreditHoldReason] = useState<string>('');
  const [editBlacklisted, setEditBlacklisted] = useState<boolean>(false);
  const [editBlacklistReason, setEditBlacklistReason] = useState<string>('');
  const [partyToDelete, setPartyToDelete] = useState<CachedParty | null>(null);

  // Debounce search input strictly by 200ms
  useEffect(() => {
    const timer = setTimeout(() => {
      setDebouncedSearch(searchInput.trim().toLowerCase());
    }, 200);
    return () => clearTimeout(timer);
  }, [searchInput]);

  // Handle URL query params (?action=new / ?partyId=...) from top navigation
  const urlAction = searchParams.get('action');
  const urlPartyId = searchParams.get('partyId');
  useEffect(() => {
    if (urlAction === 'new') {
      setIsCreatingNew(true);
      setSelectedPartyId(null);
      setNewAccountNonce((n) => n + 1);
      setWorkspaceMode('MASTER');
      setMasterTab('INFO');
    } else if (urlPartyId && parties.some((p) => p.id === urlPartyId)) {
      setIsCreatingNew(false);
      setSelectedPartyId(urlPartyId);
      setWorkspaceMode('LEDGER');
    }
  }, [urlAction, urlPartyId, parties]);

  // Select first party automatically when catalog loads and not creating a new account
  useEffect(() => {
    if (!isCreatingNew && parties.length > 0) {
      if (!selectedPartyId || !parties.some((p) => p.id === selectedPartyId)) {
        setSelectedPartyId(parties[0].id);
      }
    }
  }, [parties, selectedPartyId, isCreatingNew]);

  const selectedParty = useMemo(() => {
    if (isCreatingNew) return null;
    return parties.find((p) => p.id === selectedPartyId) || null;
  }, [parties, selectedPartyId, isCreatingNew]);

  // Cross-screen real-time event invalidation
  useEffect(() => {
    const handleInvalidation = () => {
      setLedgerRefreshNonce((n) => n + 1);
    };
    if (typeof window !== 'undefined') {
      window.addEventListener('mas-financial-invalidated', handleInvalidation);
      window.addEventListener('mas-party-ledger-invalidated', handleInvalidation);
      window.addEventListener('mas-bill-wise-outstanding-invalidated', handleInvalidation);
      window.addEventListener('mas-sync-updated', handleInvalidation);
      return () => {
        window.removeEventListener('mas-financial-invalidated', handleInvalidation);
        window.removeEventListener('mas-party-ledger-invalidated', handleInvalidation);
        window.removeEventListener('mas-bill-wise-outstanding-invalidated', handleInvalidation);
        window.removeEventListener('mas-sync-updated', handleInvalidation);
      };
    }
  }, []);

  // Derived route & area filter options from real Route Master + legacy party records
  const routeFilterOptions = useMemo(() => {
    const routeNameSet = new Set(routes.map((r) => r.name.trim().toLowerCase()));
    const legacyNames = new Set<string>();
    parties.forEach((p) => {
      const ma = (p.main_area || p.district_name || '').trim();
      if (ma && !routeNameSet.has(ma.toLowerCase())) {
        legacyNames.add(ma);
      }
    });
    const savedOptions = [...routes]
      .sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: 'base' }))
      .map((r) => ({
        value: `route:${r.id}`,
        label: r.name,
        route: r,
      }));
    const legacyOptions = Array.from(legacyNames)
      .sort((a, b) => a.localeCompare(b))
      .map((ma) => ({
        value: `legacy:${ma}`,
        label: ma,
        route: null as (typeof routes)[number] | null,
      }));
    return [...savedOptions, ...legacyOptions];
  }, [routes, parties]);

  const activeRouteOption = useMemo(
    () => routeFilterOptions.find((opt) => opt.value === selectedMainAreaFilter) || null,
    [routeFilterOptions, selectedMainAreaFilter]
  );

  const areaNameOptions = useMemo(() => {
    const s = new Set<string>();
    if (activeRouteOption?.route) {
      for (const id of normalizeRouteAreaIds(activeRouteOption.route)) {
        const area = areaById.get(id.toLowerCase());
        if (area?.name) s.add(area.name);
      }
    }
    parties.forEach((p) => {
      if (activeRouteOption?.route && !partyMatchesRoute(p, activeRouteOption.route, areaById)) {
        return;
      }
      if (selectedMainAreaFilter.startsWith('legacy:')) {
        const target = selectedMainAreaFilter.slice('legacy:'.length);
        const ma = (p.main_area || p.district_name || '').trim();
        if (ma !== target) return;
      }
      const an = (p.area_name || '').trim();
      if (an) s.add(an);
    });
    return Array.from(s).sort((a, b) => a.localeCompare(b));
  }, [parties, selectedMainAreaFilter, activeRouteOption, areaById]);

  // Memoized filtered party list (200ms debounced across all 8 search dimensions)
  const filteredParties = useMemo(() => {
    return parties.filter((p) => {
      const partyMainArea = (p.main_area || p.district_name || '').trim();
      const partyAreaName = (p.area_name || '').trim();

      if (selectedMainAreaFilter !== 'ALL') {
        if (activeRouteOption?.route) {
          if (!partyMatchesRoute(p, activeRouteOption.route, areaById)) {
            return false;
          }
        } else if (selectedMainAreaFilter.startsWith('legacy:')) {
          const target = selectedMainAreaFilter.slice('legacy:'.length);
          if (partyMainArea !== target) return false;
        } else if (partyMainArea !== selectedMainAreaFilter) {
          return false;
        }
      }
      if (selectedAreaFilter !== 'ALL') {
        const matchedAreaObj = p.area_id ? areaById.get(p.area_id.toLowerCase()) : undefined;
        const resolvedAreaName = (partyAreaName || matchedAreaObj?.name || '').trim();
        if (resolvedAreaName.toLowerCase() !== selectedAreaFilter.trim().toLowerCase()) {
          return false;
        }
      }
      if (!debouncedSearch) return true;

      const c = p.contacts_json;
      const haystack = [
        p.name,
        p.display_name,
        p.trade_name,
        p.marname,
        p.gstin,
        p.phone,
        p.whatsapp_no,
        c?.owner?.contact,
        c?.contact_person?.contact,
        c?.accounts_person?.contact,
        p.ac_code,
        p.code,
        p.short_code,
        p.main_area,
        p.district_name,
        p.area_name,
      ]
        .filter(Boolean)
        .join(' ')
        .toLowerCase();

      return haystack.includes(debouncedSearch);
    });
  }, [parties, debouncedSearch, selectedMainAreaFilter, selectedAreaFilter, activeRouteOption, areaById]);

  // Fetch raw ledger transactions + ALL unpaid/partial bills (decoupled from date filter!)
  useEffect(() => {
    let cancelled = false;

    async function fetchLedgerAndOutstanding() {
      if (!selectedParty) {
        setRawLedgerRows([]);
        setPriorPeriodDeltaPaise(0);
        setAllOutstandingBills([]);
        return;
      }

      setIsLoadingLedger(true);
      try {
        if (isSupabaseConfigured() && supabase) {
          // 1. Prior period transactions before fromDate (for Opening B/F calculation)
          let priorDelta = new Decimal(0);
          if (fromDate) {
            let priorQuery = supabase
              .from('view_segregated_ledger')
              .select('debit_paise, credit_paise')
              .eq('party_id', selectedParty.id)
              .lt('transaction_date', fromDate);

            if (ledgerScope === 'TAX_ONLY') {
              priorQuery = priorQuery.in('ledger_scope', ['TAX_ONLY', 'CONSOLIDATED']);
            } else if (ledgerScope === 'MEMO_ONLY') {
              priorQuery = priorQuery.in('ledger_scope', ['MEMO_ONLY', 'CONSOLIDATED']);
            }

            const { data: priorData } = await priorQuery;
            if (priorData) {
              for (const row of priorData) {
                priorDelta = priorDelta
                  .plus(Number(row.debit_paise) || 0)
                  .minus(Number(row.credit_paise) || 0);
              }
            }
          }

          // 2. Period transactions
          let txQuery = supabase
            .from('view_segregated_ledger')
            .select('*')
            .eq('party_id', selectedParty.id)
            .order('transaction_date', { ascending: true })
            .order('created_at', { ascending: true });

          if (fromDate) txQuery = txQuery.gte('transaction_date', fromDate);
          if (toDate) txQuery = txQuery.lte('transaction_date', toDate);

          if (ledgerScope === 'TAX_ONLY') {
            txQuery = txQuery.in('ledger_scope', ['TAX_ONLY', 'CONSOLIDATED']);
          } else if (ledgerScope === 'MEMO_ONLY') {
            txQuery = txQuery.in('ledger_scope', ['MEMO_ONLY', 'CONSOLIDATED']);
          }

          // 3. Bill-Wise Outstanding: Fetch ALL unpaid/partial live invoices & opening bills regardless of date filter!
          const [txRes, openInvoicesRes, openingBillsRes] = await Promise.all([
            txQuery,
            supabase
              .from('invoices')
              .select('id, invoice_number, invoice_date, due_date, invoice_type, total_paise, grand_total_paise, paid_amount_paise, balance_amount_paise, balance_due_paise, payment_status, is_converted, status')
              .eq('store_id', activeStoreId)
              .eq('party_id', selectedParty.id)
              .neq('status', 'VOIDED')
              .neq('status', 'CANCELLED')
              .or('is_converted.is.null,is_converted.eq.false')
              .in('payment_status', ['UNPAID', 'PARTIAL'])
              .order('invoice_date', { ascending: true }),
            supabase
              .from('party_opening_bills')
              .select('*')
              .eq('store_id', activeStoreId)
              .eq('party_id', selectedParty.id)
              .in('status', ['UNPAID', 'PARTIAL'])
              .order('bill_date', { ascending: true }),
          ]);

          if (txRes.error) throw txRes.error;
          if (cancelled) return;

          setPriorPeriodDeltaPaise(priorDelta.toNumber());
          setRawLedgerRows(
            (txRes.data || []).map((row: any) => ({
              transaction_date: row.transaction_date,
              document_number: row.document_number,
              document_type: row.document_type,
              ledger_scope: row.ledger_scope,
              description: row.description,
              debit_paise: Number(row.debit_paise) || 0,
              credit_paise: Number(row.credit_paise) || 0,
              status: row.status || 'ACTIVE',
            }))
          );

          const mergedBills: OutstandingBillRow[] = [];
          const creditDays = selectedParty.credit_days ?? selectedParty.credit_limit_days ?? 30;
          const followupDays = selectedParty.followup_days ?? 0;

          if (openingBillsRes.data) {
            for (const ob of openingBillsRes.data as PartyOpeningBill[]) {
              const total = Number(ob.original_amount_paise || 0);
              const paid = Number(ob.paid_amount_paise || 0);
              const due = Math.max(0, total - paid);
              if (due <= 0) continue;
              const dueDt = ob.due_date || addDaysToIso(ob.bill_date, creditDays);
              mergedBills.push({
                id: ob.id,
                source: 'OPENING_BILL',
                docNumber: ob.bill_no,
                billDate: ob.bill_date,
                dueDate: dueDt,
                followupDate: addDaysToIso(ob.bill_date, followupDays),
                scope: ob.scope === 'MEMO' ? 'MEMO' : 'TAX',
                totalPaise: total,
                paidPaise: paid,
                balanceDuePaise: due,
                overdueDays: diffDaysFromToday(dueDt),
                status: paid > 0 ? 'PARTIAL' : 'UNPAID',
              });
            }
          }

          if (openInvoicesRes.data) {
            for (const inv of openInvoicesRes.data as any[]) {
              const total = Number(inv.grand_total_paise || 0);
              const paid = Number(inv.paid_amount_paise || 0);
              const due = Number(inv.balance_due_paise ?? Math.max(0, total - paid));
              if (due <= 0) continue;
              const dueDt = inv.due_date || addDaysToIso(inv.invoice_date, creditDays);
              mergedBills.push({
                id: inv.id,
                source: 'LIVE_INVOICE',
                docNumber: inv.invoice_number,
                billDate: inv.invoice_date,
                dueDate: dueDt,
                followupDate: addDaysToIso(inv.invoice_date, followupDays),
                scope: inv.invoice_type === 'KACCHA_ESTIMATE' ? 'MEMO' : 'TAX',
                totalPaise: total,
                paidPaise: paid,
                balanceDuePaise: due,
                overdueDays: diffDaysFromToday(dueDt),
                status: paid > 0 ? 'PARTIAL' : 'UNPAID',
              });
            }
          }

          setAllOutstandingBills(
            mergedBills.sort((a, b) => a.billDate.localeCompare(b.billDate))
          );
        } else {
          if (!cancelled) {
            setPriorPeriodDeltaPaise(0);
            setRawLedgerRows([]);
            const localOpening: OutstandingBillRow[] = (selectedParty.opening_bills || [])
              .filter((ob) => (ob.original_amount_paise || 0) - (ob.paid_amount_paise || 0) > 0)
              .map((ob) => ({
                id: ob.id,
                source: 'OPENING_BILL',
                docNumber: ob.bill_no,
                billDate: ob.bill_date,
                dueDate: ob.due_date || ob.bill_date,
                followupDate: addDaysToIso(ob.bill_date, selectedParty.followup_days ?? 0),
                scope: ob.scope,
                totalPaise: ob.original_amount_paise,
                paidPaise: ob.paid_amount_paise,
                balanceDuePaise: Math.max(0, ob.original_amount_paise - ob.paid_amount_paise),
                overdueDays: diffDaysFromToday(ob.due_date || ob.bill_date),
                status: ob.paid_amount_paise > 0 ? 'PARTIAL' : 'UNPAID',
              }));
            setAllOutstandingBills(localOpening);
          }
        }
      } catch (err) {
        console.warn('Error fetching ledger & outstanding:', err);
      } finally {
        if (!cancelled) setIsLoadingLedger(false);
      }
    }

    fetchLedgerAndOutstanding();
    return () => {
      cancelled = true;
    };
  }, [
    selectedParty?.id,
    activeStoreId,
    ledgerScope,
    fromDate,
    toDate,
    financialVersion,
    ledgerRefreshNonce,
  ]);

  // Strictly Memoized Running-Balance Ledger Calculation (2A.2 & 2A.3)
  const { openingBalancePaise, ledgerEntries, totalDebits, totalCredits, closingBalance } = useMemo(() => {
    const basePartyOpening = new Decimal(selectedParty?.opening_balance_paise || 0);
    const startBal = basePartyOpening.plus(priorPeriodDeltaPaise);

    let running = startBal;
    let sumDebits = new Decimal(0);
    let sumCredits = new Decimal(0);

    const rows: LedgerEntry[] = rawLedgerRows.map((row) => {
      const deb = new Decimal(row.debit_paise || 0);
      const cred = new Decimal(row.credit_paise || 0);
      sumDebits = sumDebits.plus(deb);
      sumCredits = sumCredits.plus(cred);
      running = running.plus(deb).minus(cred);
      return {
        ...row,
        running_balance_paise: running.toNumber(),
      };
    });

    // Net Closing Balance stays decoupled from partial date ranges (defaults to true party current balance when full history isn't closed)
    const periodEnd = running.toNumber();
    const currentNet =
      !toDate || ledgerScope === 'CONSOLIDATED'
        ? selectedParty?.current_balance_paise ?? periodEnd
        : periodEnd;

    return {
      openingBalancePaise: startBal.toNumber(),
      ledgerEntries: rows,
      totalDebits: sumDebits.toNumber(),
      totalCredits: sumCredits.toNumber(),
      closingBalance: currentNet,
    };
  }, [selectedParty?.opening_balance_paise, selectedParty?.current_balance_paise, priorPeriodDeltaPaise, rawLedgerRows, toDate, ledgerScope]);

  const totalOutstandingDuePaise = useMemo(() => {
    return allOutstandingBills.reduce((acc, b) => acc + b.balanceDuePaise, 0);
  }, [allOutstandingBills]);

  // Prev / Next navigation index in filteredParties
  const currentIndex = useMemo(() => {
    if (!selectedPartyId) return -1;
    return filteredParties.findIndex((p) => p.id === selectedPartyId);
  }, [filteredParties, selectedPartyId]);

  const handleGoPrev = () => {
    if (currentIndex > 0) {
      setIsCreatingNew(false);
      setSelectedPartyId(filteredParties[currentIndex - 1].id);
    }
  };

  const handleGoNext = () => {
    if (currentIndex >= 0 && currentIndex < filteredParties.length - 1) {
      setIsCreatingNew(false);
      setSelectedPartyId(filteredParties[currentIndex + 1].id);
    }
  };

  const handleNewAccount = () => {
    setIsCreatingNew(true);
    setSelectedPartyId(null);
    setNewAccountNonce((n) => n + 1);
    setWorkspaceMode('MASTER');
  };

  const handleOpenEditCredit = () => {
    if (!selectedParty) return;
    setEditLimitRupees(toRupees(selectedParty.credit_limit_paise || 0).toString());
    setEditCreditDays(selectedParty.credit_days ?? selectedParty.credit_limit_days ?? 30);
    setEditTier(selectedParty.pricing_tier || 'RETAILER');
    setEditCreditHold(Boolean(selectedParty.credit_hold));
    setEditCreditHoldReason(selectedParty.credit_hold_reason || '');
    setEditBlacklisted(Boolean(selectedParty.is_blacklisted || selectedParty.account_status === 'BLACKLISTED'));
    setEditBlacklistReason(selectedParty.blacklist_reason || '');
    setShowEditCreditModal(true);
  };

  const handleSaveCreditTerms = async () => {
    if (!selectedParty || isReadOnlyLicense) return;
    const limitPaise = toPaise(editLimitRupees);

    try {
      const updated: CachedParty = {
        ...selectedParty,
        credit_limit_paise: limitPaise,
        credit_days: editCreditDays,
        credit_limit_days: editCreditDays,
        pricing_tier: editTier,
        credit_hold: editCreditHold,
        credit_hold_reason: editCreditHold ? editCreditHoldReason || 'Payment overdue' : undefined,
        is_blacklisted: editBlacklisted,
        account_status: editBlacklisted ? 'BLACKLISTED' : 'OPEN',
        blacklist_reason: editBlacklisted ? editBlacklistReason || 'Repeated payment failure' : undefined,
      };

      await addCachedParty(updated, activeStoreId);
      await setPartiesState((prev) => prev.map((p) => (p.id === updated.id ? updated : p)));
      queryClient.setQueryData<CachedParty[]>(['parties', activeStoreId], (prev = []) =>
        prev.map((p) => (p.id === updated.id ? updated : p))
      );
      setShowEditCreditModal(false);
      setFlashMessage(`✓ Credit terms updated for ${selectedParty.name}`);
      setTimeout(() => setFlashMessage(null), 3500);
    } catch (err: any) {
      setFlashMessage(`Failed to update credit terms: ${formatUserError(err).message}`);
      setTimeout(() => setFlashMessage(null), 4000);
    }
  };

  const handleExecuteVoidMemo = async () => {
    if (!voidMemoTarget || !voidReason.trim()) {
      setFlashMessage('Please provide a reason for voiding this memo.');
      setTimeout(() => setFlashMessage(null), 4000);
      return;
    }
    setIsVoiding(true);
    try {
      if (isSupabaseConfigured() && supabase) {
        const { data: invData } = await supabase
          .from('invoices')
          .select('id')
          .eq('invoice_number', voidMemoTarget.document_number)
          .single();

        if (invData?.id) {
          const { error } = await supabase.rpc('void_estimate_memo_atomic', {
            p_store_id: activeStoreId,
            p_invoice_id: invData.id,
            p_user_id: null,
            p_reason: voidReason.trim(),
          });
          if (error) throw error;
        }
      }

      setFlashMessage(`✓ Estimate Memo ${voidMemoTarget.document_number} voided and archived to Recycle Bin.`);
      setVoidMemoTarget(null);
      setVoidReason('');
      await syncAccountingState(queryClient, activeStoreId, {
        partyId: selectedParty?.id,
        scope: 'VOID_MEMO',
      });
      setTimeout(() => setFlashMessage(null), 4000);
    } catch (err: any) {
      setFlashMessage(`Error voiding memo: ${formatUserError(err).message}`);
      setTimeout(() => setFlashMessage(null), 4000);
    } finally {
      setIsVoiding(false);
    }
  };

  const handleCloneBill = async (docNumber: string) => {
    try {
      let billItems: any[] = [];
      let invoiceData: any = null;

      if (isSupabaseConfigured() && supabase) {
        const { data: inv } = await supabase
          .from('invoices')
          .select('*, invoice_items(*)')
          .eq('invoice_number', docNumber)
          .maybeSingle();

        if (inv) {
          invoiceData = inv;
          billItems = (inv.invoice_items || []).map((it: any) => ({
            productId: it.product_id,
            variantId: it.variant_id,
            productName: it.description || 'Item',
            sku: it.sku || '',
            hsnCode: it.hsn_code || '8536',
            uomId: it.uom_id || 'uom-1',
            uomCode: it.uom_code || 'PCS',
            tierLevel: it.tier_level || 1,
            conversionMultiplier: it.conversion_multiplier || 1,
            quantity: Number(it.quantity_billed) || 1,
            baseQuantityDeducted: Number(it.base_quantity_deducted) || 1,
            unitRatePaise: Number(it.unit_rate_paise) || 0,
            discountType: it.discount_type || 'PERCENT',
            discountValue: Number(it.discount_value) || 0,
            discountPercent: Number(it.discount_percent) || 0,
            discountPaise: Number(it.discount_amount_paise) || 0,
            taxablePaise: Number(it.taxable_value_paise) || 0,
            gstRate: Number(it.gst_rate) || 0,
            cgstPaise: Number(it.cgst_paise) || 0,
            sgstPaise: Number(it.sgst_paise) || 0,
            igstPaise: Number(it.igst_paise) || 0,
            totalPaise: Number(it.total_item_paise) || 0,
          }));
        }
      }

      const payload = {
        invoiceNumber: docNumber,
        invoiceType: docNumber.startsWith('INV') ? 'PAKKA_GST' : 'KACCHA_ESTIMATE',
        party: selectedParty,
        items: billItems,
        invoiceDiscountType: invoiceData?.additional_discount_type || 'PERCENT',
        invoiceDiscountValue: Number(invoiceData?.additional_discount_value) || 0,
        freightChargesRupees: invoiceData?.freight_charges_paise ? paiseToDecimalString(invoiceData.freight_charges_paise) : '',
        packingChargesRupees: invoiceData?.packing_charges_paise ? paiseToDecimalString(invoiceData.packing_charges_paise) : '',
      };

      await saveDuplicateBillingDraft(payload);
      router.push('/');
    } catch (err) {
      console.error('Failed to clone bill:', err);
    }
  };

  useHotkeys('alt+2', (e) => {
    e.preventDefault();
    const firstInvoice = ledgerEntries.find((r) => r.document_number && (r.document_number.startsWith('INV') || r.document_number.startsWith('EST')));
    if (firstInvoice) {
      handleCloneBill(firstInvoice.document_number);
    }
  });

  const buildSelectedPartyFollowup = useCallback(() => {
    if (!selectedParty) return null;
    const duePaise = totalOutstandingDuePaise > 0 ? totalOutstandingDuePaise : Math.max(0, closingBalance);
    return buildFollowupMessage({
      companyName: activeStoreName,
      partyName: selectedParty.name,
      totalBalanceDuePaise: duePaise,
      creditDays: selectedParty.credit_limit_days ?? selectedParty.credit_days ?? 30,
      followupDays: selectedParty.followup_days ?? 7,
      pendingBills: allOutstandingBills.map((b) => ({
        billNumber: b.docNumber,
        billDate: b.billDate,
        docType: b.scope,
        totalPaise: b.totalPaise,
        balanceDuePaise: b.balanceDuePaise,
        overdueDays: b.overdueDays,
      })),
      bankDetails: activeStore?.bank_details || null,
    });
  }, [selectedParty, totalOutstandingDuePaise, closingBalance, activeStoreName, allOutstandingBills, activeStore?.bank_details]);

  const persistFollowupLog = useCallback(
    async (channel: 'WHATSAPP' | 'EMAIL') => {
      if (!selectedParty) return;
      const invoiceIds = allOutstandingBills
        .filter((b) => b.source !== 'OPENING_BILL' && /^[0-9a-f-]{36}$/i.test(b.id))
        .map((b) => b.id);
      const res = await recordFollowupSent({
        queryClient,
        storeId: activeStoreId,
        partyId: selectedParty.id,
        invoiceIds,
        channel,
      });
      await setPartiesState((prev) =>
        prev.map((p) =>
          p.id === selectedParty.id
            ? {
                ...p,
                last_followup_at: res.followupAt,
                last_followup_channel: channel,
              }
            : p
        )
      );
    },
    [selectedParty, allOutstandingBills, queryClient, activeStoreId, setPartiesState]
  );

  const [isSendingLedgerWhatsapp, setIsSendingLedgerWhatsapp] = useState(false);
  const [waMultiCandidates, setWaMultiCandidates] = useState<PartyPhoneCandidate[]>([]);
  const [showWaMultiModal, setShowWaMultiModal] = useState(false);

  const sendLedgerPdfToSpecificPhone = useCallback(
    async (
      targetPhone: string,
      existingSignedUrl?: string | null
    ): Promise<{ ok: boolean; signedUrl?: string; error?: string; popupBlocked?: boolean }> => {
      if (!selectedParty) return { ok: false, error: 'No party selected.' };
      const cleanPhone = sanitizeWhatsAppNumber(targetPhone);
      if (!cleanPhone) {
        return { ok: false, error: 'Invalid 10-digit WhatsApp mobile number.' };
      }

      const scopeLabelText =
        ledgerScope === 'TAX_ONLY'
          ? 'Tax Invoice Ledger'
          : ledgerScope === 'MEMO_ONLY'
          ? 'Estimate Memo Ledger'
          : 'Consolidated Ledger';
      const duePaise = totalOutstandingDuePaise > 0 ? totalOutstandingDuePaise : Math.max(0, closingBalance);
      const invoiceIds = allOutstandingBills
        .filter((b) => b.source !== 'OPENING_BILL' && /^[0-9a-f-]{36}$/i.test(b.id))
        .map((b) => b.id);

      const summaryLines: string[] = [
        `Scope: ${scopeLabelText} (${fromDate || 'Opening'} to ${toDate || new Date().toISOString().split('T')[0]})`,
        `Closing Balance: ${formatINR(Math.abs(closingBalance))} ${closingBalance >= 0 ? 'Dr' : 'Cr'}`,
      ];
      if (allOutstandingBills.length > 0) {
        summaryLines.push(`Pending Bills (${allOutstandingBills.length}):`);
        for (const b of allOutstandingBills.slice(0, 6)) {
          const docTag = b.scope === 'MEMO' ? 'Estimate Memo' : 'Tax Invoice';
          summaryLines.push(
            `- ${docTag} #${b.docNumber} (${b.billDate}): ${formatINR(b.balanceDuePaise)}${
              b.overdueDays > 0 ? ` (${b.overdueDays}d overdue)` : ''
            }`
          );
        }
        if (allOutstandingBills.length > 6) {
          summaryLines.push(`...and ${allOutstandingBills.length - 6} more pending bill(s).`);
        }
      }

      setIsSendingLedgerWhatsapp(true);
      setFlashMessage(existingSignedUrl ? 'Opening WhatsApp...' : 'Generating & uploading Statement PDF...');
      try {
        const pdfBlob = generatePartyStatementPdfBlob(
          selectedParty,
          activeStore,
          allOutstandingBills.map((b) => ({
            docNumber: b.docNumber,
            billDate: b.billDate,
            dueDate: b.dueDate,
            docType: b.scope,
            totalPaise: b.totalPaise,
            paidPaise: b.paidPaise,
            balanceDuePaise: b.balanceDuePaise,
            overdueDays: b.overdueDays,
          })),
          ledgerEntries,
          {
            scopeLabel: scopeLabelText,
            fromDate: fromDate || 'Opening',
            toDate: toDate || new Date().toISOString().split('T')[0],
            openingBalancePaise,
            closingBalancePaise: closingBalance,
            totalDebitsPaise: totalDebits,
            totalCreditsPaise: totalCredits,
          }
        );

        const docCode = sanitizeStorageDocNumber(selectedParty.ac_code || selectedParty.code || selectedParty.id.slice(0, 8));
        const res = await sendDocumentOnWhatsApp({
          storeId: activeStoreId,
          storeName: activeStoreName,
          phone: cleanPhone,
          partyId: selectedParty.id,
          partyName: selectedParty.name,
          docId: selectedParty.id,
          docNumber: `STMT-${docCode}`,
          docType: 'STATEMENT',
          amountFormatted: `${formatINR(Math.abs(duePaise))} ${closingBalance >= 0 ? 'Dr' : 'Cr'}`,
          invoiceIds,
          summaryLines,
          pdfBlob,
          existingSignedUrl,
          queryClient,
          onProgress: (m) => setFlashMessage(m),
        });

        if (!res.ok) {
          setFlashMessage(res.error || 'Could not upload statement PDF.');
        } else {
          setShowWhatsappPrompt(false);
          setShowShareModal(false);
          await setPartiesState((prev) =>
            prev.map((p) =>
              p.id === selectedParty.id
                ? {
                    ...p,
                    last_followup_at: res.followupAt || new Date().toISOString(),
                    last_followup_channel: 'WHATSAPP',
                  }
                : p
            )
          );
          setFlashMessage(
            res.popupBlocked
              ? `Statement PDF uploaded for ${selectedParty.name} — use Open WhatsApp / Copy PDF Link popup.`
              : `✓ Uploaded Statement PDF & opened WhatsApp for ${selectedParty.name} with 30-day link.`
          );
        }
        setTimeout(() => setFlashMessage(null), 5000);
        return {
          ok: res.ok,
          signedUrl: res.signedUrl,
          error: res.error,
          popupBlocked: res.popupBlocked,
        };
      } finally {
        setIsSendingLedgerWhatsapp(false);
      }
    },
    [
      selectedParty,
      ledgerScope,
      totalOutstandingDuePaise,
      closingBalance,
      allOutstandingBills,
      fromDate,
      toDate,
      activeStore,
      ledgerEntries,
      openingBalancePaise,
      totalDebits,
      totalCredits,
      activeStoreId,
      activeStoreName,
      queryClient,
      setPartiesState,
    ]
  );

  const handleDispatchLedgerWhatsApp = useCallback(
    async (overridePhone?: string) => {
      if (!selectedParty || isSendingLedgerWhatsapp) return;
      if (!canDispatchWhatsApp) {
        setFlashMessage('WhatsApp dispatch is disabled for this store by Platform Admin.');
        setTimeout(() => setFlashMessage(null), 3500);
        return;
      }
      if (!overridePhone) {
        const candidates = extractPartyPhoneNumbers(selectedParty);
        if (candidates.length === 0) {
          setWhatsappPromptInput('');
          setShowWhatsappPrompt(true);
          setFlashMessage('No WhatsApp number on file. Add it below to send the statement PDF & follow-up.');
          setTimeout(() => setFlashMessage(null), 4000);
          return;
        }
        if (candidates.length > 1) {
          setWaMultiCandidates(candidates);
          setShowWaMultiModal(true);
          return;
        }
        await sendLedgerPdfToSpecificPhone(candidates[0].normalized);
        return;
      }

      const cleanPhone = sanitizeWhatsAppNumber(overridePhone);
      if (!cleanPhone) {
        setWhatsappPromptInput('');
        setShowWhatsappPrompt(true);
        setFlashMessage('No WhatsApp number on file. Add it below to send the statement PDF & follow-up.');
        setTimeout(() => setFlashMessage(null), 4000);
        return;
      }
      await sendLedgerPdfToSpecificPhone(cleanPhone);
    },
    [
      selectedParty,
      isSendingLedgerWhatsapp,
      canDispatchWhatsApp,
      sendLedgerPdfToSpecificPhone,
    ]
  );

  const handleSaveInlineWhatsappAndSend = async () => {
    if (!selectedParty) return;
    const digits = whatsappPromptInput.replace(/\D+/g, '').replace(/^0+/, '');
    if (digits.length < 10) {
      setFlashMessage('Enter a valid 10-digit WhatsApp mobile number.');
      setTimeout(() => setFlashMessage(null), 3500);
      return;
    }
    const cleanNumber = digits.length === 10 ? digits : digits;
    setIsSavingWhatsapp(true);
    try {
      const updatedParty: CachedParty = {
        ...selectedParty,
        whatsapp_no: cleanNumber,
        phone: selectedParty.phone || cleanNumber,
      };
      await addCachedParty(updatedParty, activeStoreId);
      await setPartiesState((prev) =>
        prev.map((p) => (p.id === selectedParty.id ? updatedParty : p))
      );
      queryClient.setQueryData<CachedParty[]>(['parties', activeStoreId], (prev = []) =>
        prev.map((p) => (p.id === selectedParty.id ? updatedParty : p))
      );
      await handleDispatchLedgerWhatsApp(cleanNumber);
    } catch (err: any) {
      setFlashMessage(`Failed to save WhatsApp number: ${formatUserError(err).message}`);
      setTimeout(() => setFlashMessage(null), 5000);
    } finally {
      setIsSavingWhatsapp(false);
    }
  };

  const handleDispatchLedgerEmail = useCallback(async () => {
    if (!selectedParty) return;
    const emailTarget = resolveFollowupEmailTarget(selectedParty);
    const payload = buildSelectedPartyFollowup();
    if (!payload) return;
    const res = dispatchViaEmail(emailTarget, payload.subject, payload.body);
    if (res.opened && emailTarget) {
      await persistFollowupLog('EMAIL');
      setFlashMessage(`Opening email draft to ${emailTarget}...`);
    } else {
      setFlashMessage('No Accounts/Contact Email on file — follow-up email copied to clipboard!');
    }
    setTimeout(() => setFlashMessage(null), 3500);
  }, [selectedParty, buildSelectedPartyFollowup, persistFollowupLog]);

  useEffect(() => {
    setShowWhatsappPrompt(false);
    setWhatsappPromptInput('');
  }, [selectedPartyId]);

  useHotkeys('alt+w', (e) => {
    if (selectedParty) {
      e.preventDefault();
      void handleDispatchLedgerWhatsApp();
    }
  });

  useHotkeys('alt+m', (e) => {
    if (selectedParty) {
      e.preventDefault();
      void handleDispatchLedgerEmail();
    }
  });

  const handleSelectPreset = (preset: '30D' | '60D' | 'FY' | 'ALL') => {
    setDatePreset(preset);
    const todayStr = new Date().toISOString().split('T')[0];
    setToDate(todayStr);

    if (preset === '30D') {
      const d = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000);
      setFromDate(d.toISOString().split('T')[0]);
    } else if (preset === '60D') {
      const d = new Date(Date.now() - 60 * 24 * 60 * 60 * 1000);
      setFromDate(d.toISOString().split('T')[0]);
    } else if (preset === 'FY') {
      const now = new Date();
      const currentYear = now.getFullYear();
      const fyStart = now.getMonth() >= 3 ? `${currentYear}-04-01` : `${currentYear - 1}-04-01`;
      setFromDate(fyStart);
    } else if (preset === 'ALL') {
      setFromDate('');
      setToDate('');
    }
  };

  const directoryPanelContent = (
    <>
      <div className="px-3 py-2.5 border-b border-[#E2E8F0] bg-white flex items-center justify-between gap-2">
        <div className="flex items-center space-x-2 min-w-0">
          <Users className="w-4 h-4 text-[#2563EB] shrink-0" />
          <span className="font-semibold text-[#0F172A] text-xs truncate">
            Parties ({filteredParties.length})
          </span>
        </div>
        <div className="flex items-center gap-1.5">
          <button
            type="button"
            disabled={isReadOnlyLicense}
            onClick={() => {
              handleNewAccount();
              setMasterTab('INFO');
              setShowMobileDirectoryDrawer(false);
            }}
            className="min-h-[44px] lg:min-h-[34px] px-2.5 py-1 bg-[#2563EB] text-white rounded-[6px] hover:bg-[#1D4ED8] disabled:opacity-50 transition-colors flex items-center space-x-1 font-semibold text-xs cursor-pointer"
            title={isReadOnlyLicense ? 'Disabled in Read-Only Support / Restricted Mode' : 'Create New Party Account'}
          >
            <Plus className="w-3.5 h-3.5" />
            <span>New</span>
          </button>
          <button
            type="button"
            onClick={() => setShowMobileDirectoryDrawer(false)}
            className="lg:hidden min-h-[44px] min-w-[44px] rounded-[6px] border border-[#E2E8F0] bg-white text-[#475569] flex items-center justify-center cursor-pointer"
            aria-label="Close Party Directory"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
      </div>

      {/* 200ms Debounced Search Input & Area Filter */}
      <div className="p-3 border-b-2 border-violet-300 bg-violet-100 space-y-2">
        <div className="relative">
          <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-slate-600" />
          <input
            ref={searchInputRef}
            type="text"
            value={searchInput}
            onChange={(e) => setSearchInput(e.target.value)}
            placeholder="Search name, code, GSTIN, phone..."
            className="w-full h-[44px] pl-9 pr-3 bg-white border border-violet-300 rounded-lg text-[16px] font-medium text-slate-900 mas-focus-ring"
          />
        </div>
        <div className="flex gap-2">
          <select
            value={selectedMainAreaFilter}
            onChange={(e) => {
              setSelectedMainAreaFilter(e.target.value);
              setSelectedAreaFilter('ALL');
            }}
            className="w-1/2 h-[44px] px-2.5 bg-white border border-violet-300 rounded-lg text-[15px] font-semibold text-slate-900 cursor-pointer mas-focus-ring"
          >
            <option value="ALL">All Routes</option>
            {routeFilterOptions.map((opt) => (
              <option key={opt.value} value={opt.value}>{opt.label}</option>
            ))}
          </select>
          <select
            value={selectedAreaFilter}
            onChange={(e) => setSelectedAreaFilter(e.target.value)}
            className="w-1/2 h-[44px] lg:h-10 px-2.5 bg-white border border-[#E2E8F0] rounded-[6px] text-xs font-semibold text-[#0F172A] cursor-pointer mas-focus-ring"
          >
            <option value="ALL">All Areas</option>
            {areaNameOptions.map((a) => (
              <option key={a} value={a}>{a}</option>
            ))}
          </select>
        </div>
      </div>

      {/* Parties List (56px hairline rows) */}
      <div className="flex-1 overflow-y-auto divide-y divide-[#E2E8F0]">
        {filteredParties.map((party) => {
          const isSelected = !isCreatingNew && selectedParty?.id === party.id;
          const partyArea = party.area_name || party.main_area || party.district_name;
          const isBuiltInCash =
            (party as any).is_system_cash === true ||
            party.name.trim().toUpperCase() === 'CASH';
          return (
            <div
              key={party.id}
              onClick={(e) => {
                if (shouldIgnoreRowClick(e)) return;
                setIsCreatingNew(false);
                setSelectedPartyId(party.id);
                setShowMobileDirectoryDrawer(false);
              }}
              className={`min-h-[56px] px-3 py-2 cursor-pointer transition-colors duration-150 flex items-center justify-between gap-2.5 ${
                isSelected
                  ? 'bg-[#EFF6FF] border-l-2 border-[#2563EB] text-[#0F172A]'
                  : 'hover:bg-[#F1F5F9] text-[#475569]'
              }`}
            >
              <div className="flex items-center gap-2.5 min-w-0 flex-1">
                <div className="min-w-0">
                  <div className="font-semibold text-[#0F172A] flex items-center gap-1.5 text-[14px] lg:text-[13px]">
                    <span className="truncate">{party.name}</span>
                    {isBuiltInCash && (
                      <span className="bg-slate-100 text-slate-600 border border-slate-200 text-[10px] px-1.5 py-0.2 rounded font-bold shrink-0">
                        Built-in
                      </span>
                    )}
                    {(party.is_blacklisted || party.account_status === 'BLACKLISTED') && (
                      <span className="bg-[#FEF2F2] text-[#B91C1C] border border-red-200 text-[10px] px-1.5 py-0.2 rounded font-semibold shrink-0">BL</span>
                    )}
                    {party.credit_hold && !party.is_blacklisted && (
                      <span className="bg-[#FFFBEB] text-[#B45309] border border-amber-200 text-[10px] px-1.5 py-0.2 rounded font-semibold shrink-0">HOLD</span>
                    )}
                  </div>
                  <div className="text-[11px] text-[#475569] truncate mt-0.5">
                    {[
                      party.display_name && party.display_name !== party.name ? party.display_name : null,
                      partyArea || 'General',
                    ]
                      .filter(Boolean)
                      .join(' • ')}
                  </div>
                </div>
              </div>
              <div className="flex items-center gap-1.5 shrink-0">
                <div className="text-right mr-1">
                  <div className="font-mono font-semibold text-xs tabular-nums text-[#0F172A]">
                    {formatINR(Math.abs(party.current_balance_paise || 0))}
                  </div>
                  <div className="text-[10px] text-[#475569] uppercase tracking-wider font-semibold">
                    {(party.current_balance_paise || 0) < 0 ? 'Cr' : 'Dr'}
                  </div>
                </div>
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    setIsCreatingNew(false);
                    setSelectedPartyId(party.id);
                    setWorkspaceMode('MASTER');
                    setShowMobileDirectoryDrawer(false);
                  }}
                  className="h-7 px-2 rounded border border-slate-300 bg-white hover:bg-blue-50 text-blue-700 text-[11px] font-bold inline-flex items-center gap-1 cursor-pointer"
                  title={`Edit ${party.name}`}
                >
                  <Edit3 className="w-3 h-3" />
                  <span>Edit</span>
                </button>
                {!isBuiltInCash && !isReadOnlyLicense && (
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      setPartyToDelete(party);
                    }}
                    className="h-7 px-2 rounded border border-red-200 bg-red-50 hover:bg-red-100 text-red-700 text-[11px] font-bold inline-flex items-center gap-1 cursor-pointer"
                    title={`Delete ${party.name}`}
                  >
                    <Trash2 className="w-3 h-3" />
                    <span>Delete</span>
                  </button>
                )}
              </div>
            </div>
          );
        })}
        {filteredParties.length === 0 && (
          <div className="p-4">
            <EmptyState
              variant="filtered"
              title="No parties match your filter"
              onClearFilters={() => {
                setSearchInput('');
                setSelectedMainAreaFilter('ALL');
                setSelectedAreaFilter('ALL');
              }}
            />
          </div>
        )}
      </div>
    </>
  );

  const isFullScreenMaster = isCreatingNew || workspaceMode === 'MASTER';

  return (
    <div className="w-full flex-1 min-h-0 bg-violet-50/50 flex overflow-hidden text-[15px]">
      {/* DESKTOP (>=1024px) LEFT DIRECTORY SPLIT-PANE (Hidden in Full-Screen Create/Edit Party Master) */}
      {!isFullScreenMaster && (
        <aside className="hidden lg:flex w-[320px] bg-white border-r-2 border-violet-300 flex-col select-none no-print shrink-0">
          {directoryPanelContent}
        </aside>
      )}

      {/* TABLET & MOBILE (<1024px) SLIDE-OVER DIRECTORY DRAWER (150ms) */}
      {!isFullScreenMaster && showMobileDirectoryDrawer && (
        <div
          className="lg:hidden fixed inset-0 z-[70] flex mas-overlay-scrim animate-in fade-in duration-150 ease-out no-print"
          onClick={() => setShowMobileDirectoryDrawer(false)}
        >
          <aside
            onClick={(e) => e.stopPropagation()}
            className="w-[88vw] max-w-sm bg-white h-full border-r border-[#E2E8F0] shadow-2xl flex flex-col select-none animate-in slide-in-from-left-4 duration-150 ease-out"
          >
            {directoryPanelContent}
          </aside>
        </div>
      )}

      {/* RIGHT COLUMN: Top Mode Strip + Party Master Editor OR Segregated Ledger & Bill-Wise Outstanding */}
      <div id="customer-statement-area" className="flex-1 min-h-0 flex flex-col overflow-hidden">

        {/* Flash Notice */}
        {flashMessage && (
          <div className="bg-[#ECFDF5] border-b border-emerald-200 text-[#047857] px-4 py-2 text-xs font-semibold shrink-0 no-print">
            {flashMessage}
          </div>
        )}

        {/* Unified Risk Warnings (Blacklisted / Credit Hold) */}
        {!isCreatingNew && selectedParty && (selectedParty.is_blacklisted || selectedParty.account_status === 'BLACKLISTED') && (
          <div className="bg-[#FEF2F2] border-b border-red-200 text-[#B91C1C] px-4 sm:px-5 py-2 flex items-center justify-between text-xs font-semibold select-none shrink-0">
            <div className="flex items-center space-x-2">
              <ShieldAlert className="w-4 h-4 shrink-0" />
              <span>
                CRITICAL: This party is BLACKLISTED. Invoicing and dispatch are blocked.
                {selectedParty.blacklist_reason && ` Reason: "${selectedParty.blacklist_reason}"`}
              </span>
            </div>
            <button
              type="button"
              onClick={handleOpenEditCredit}
              className="bg-white border border-red-200 text-[#B91C1C] px-2.5 py-1 rounded-[6px] text-[11px] font-semibold hover:bg-red-100 no-print cursor-pointer"
            >
              Adjust Terms
            </button>
          </div>
        )}

        {!isCreatingNew && selectedParty && selectedParty.credit_hold && !selectedParty.is_blacklisted && (
          <div className="bg-[#FFFBEB] border-b border-amber-200 text-[#B45309] px-4 sm:px-5 py-2 flex items-center justify-between text-xs font-semibold select-none shrink-0">
            <div className="flex items-center space-x-2">
              <AlertTriangle className="w-4 h-4 shrink-0" />
              <span>
                CREDIT HOLD ACTIVE: Cash counter payment only.
                {selectedParty.credit_hold_reason && ` Reason: "${selectedParty.credit_hold_reason}"`}
              </span>
            </div>
            <button
              type="button"
              onClick={handleOpenEditCredit}
              className="bg-white border border-amber-200 text-[#B45309] px-2.5 py-1 rounded-[6px] text-[11px] font-semibold hover:bg-amber-100 no-print cursor-pointer"
            >
              Review Hold
            </button>
          </div>
        )}

        {/* UNIFIED RIGHT PROFILE & LEDGER HEADER STRIP */}
        {isCreatingNew ? (
          <div className="bg-white border-b border-[#E2E8F0] px-4 sm:px-6 py-3 flex flex-wrap items-center justify-between gap-2.5 shrink-0 no-print">
            <div className="flex items-center space-x-3 min-w-0">
              <button
                type="button"
                onClick={() => {
                  setIsCreatingNew(false);
                  setWorkspaceMode('LEDGER');
                  if (!selectedPartyId && parties.length > 0) setSelectedPartyId(parties[0].id);
                  if (urlAction === 'new') router.replace('/customers');
                }}
                className="min-h-[40px] px-3 py-1.5 rounded-[6px] bg-white hover:bg-[#F1F5F9] border border-[#E2E8F0] text-[#0F172A] font-semibold text-xs inline-flex items-center gap-1.5 cursor-pointer shrink-0"
              >
                <ArrowLeft className="w-4 h-4 text-[#475569]" />
                <span>All Parties</span>
              </button>
              <span className="bg-[#EFF6FF] text-[#2563EB] border border-[#DBEAFE] px-2.5 py-0.5 rounded text-[11px] font-semibold shrink-0">
                NEW PARTY
              </span>
              <h1 className="text-[17px] font-bold text-[#0F172A] truncate">Create New Party Master</h1>
            </div>
          </div>
        ) : selectedParty ? (
          <>
            <div className="bg-white border-b border-[#E2E8F0] px-4 sm:px-6 py-3.5 shrink-0 select-none">
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div className="flex items-start gap-3 min-w-0">
                  {workspaceMode === 'MASTER' ? (
                    <button
                      type="button"
                      onClick={() => setWorkspaceMode('LEDGER')}
                      className="min-h-[40px] px-3 rounded-[6px] bg-white hover:bg-[#F1F5F9] border border-[#E2E8F0] text-[#0F172A] font-semibold text-xs inline-flex items-center gap-1.5 cursor-pointer shrink-0 no-print"
                    >
                      <ArrowLeft className="w-4 h-4 text-[#475569]" />
                      <span>All Parties</span>
                    </button>
                  ) : (
                    <button
                      type="button"
                      onClick={() => setShowMobileDirectoryDrawer(true)}
                      className="lg:hidden min-h-[44px] min-w-[44px] px-2.5 rounded-[6px] bg-white hover:bg-[#F1F5F9] border border-[#E2E8F0] text-[#0F172A] font-semibold text-xs inline-flex items-center justify-center cursor-pointer shrink-0 no-print"
                      aria-label="Switch Party"
                    >
                      <ArrowLeftRight className="w-4 h-4 text-[#2563EB]" />
                    </button>
                  )}
                  <div className="min-w-0">
                    <div className="flex items-center flex-wrap gap-2">
                      <h1 className="text-[16px] lg:text-[18px] font-semibold text-[#0F172A] truncate">
                        {selectedParty.name}
                      </h1>
                      {selectedParty.display_name && selectedParty.display_name !== selectedParty.name && (
                        <span className="text-xs font-medium text-[#475569] bg-[#F8FAFC] border border-[#E2E8F0] px-2 py-0.5 rounded truncate">
                          {selectedParty.display_name}
                        </span>
                      )}
                      {selectedParty.gstin ? (
                        <span
                          className={`px-2 py-0.5 rounded text-[11px] font-semibold ${
                            /cancel|suspend|inactive/i.test(selectedParty.gst_status || '')
                              ? 'mas-pill-overdue'
                              : 'mas-pill-paid'
                          }`}
                        >
                          GSTIN Verified &bull; {selectedParty.gst_status || 'Active'}
                        </span>
                      ) : (
                        <span className="bg-[#F8FAFC] border border-[#E2E8F0] text-[#475569] px-2 py-0.5 rounded text-[11px] font-semibold">
                          Unregistered
                        </span>
                      )}
                    </div>

                    <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-[#475569] text-xs mt-1">
                      {formatPartyPhoneList(selectedParty).length > 0 && (
                        <span>
                          Ph: <strong className="text-[#0F172A] font-mono">{formatPartyPhoneList(selectedParty).join(', ')}</strong>
                        </span>
                      )}
                      {selectedParty.gstin && (
                        <span>
                          GSTIN: <strong className="font-mono text-[#0F172A]">{selectedParty.gstin}</strong>
                        </span>
                      )}
                      {(selectedParty.main_area || selectedParty.area_name) && (
                        <span>
                          Route:{' '}
                          <strong className="text-[#0F172A]">
                            {[selectedParty.main_area || selectedParty.district_name, selectedParty.area_name]
                              .filter(Boolean)
                              .join(' — ')}
                          </strong>
                        </span>
                      )}
                      {(selectedParty.transport_name || selectedParty.logistics_details?.transporter_name) && (
                        <span>
                          Transport:{' '}
                          <strong className="text-[#0F172A]">
                            {selectedParty.transport_name || selectedParty.logistics_details?.transporter_name}
                          </strong>
                        </span>
                      )}
                      {selectedParty.last_followup_at && (
                        <span
                          className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-[#EFF6FF] border border-[#DBEAFE] text-[#1D4ED8] text-[11px] font-medium"
                          title={selectedParty.last_followup_note || undefined}
                        >
                          Last followed up via{' '}
                          {selectedParty.last_followup_channel === 'EMAIL' ? 'Email' : 'WhatsApp'} &bull;{' '}
                          {formatFollowupTimestamp(selectedParty.last_followup_at)}
                        </span>
                      )}
                    </div>
                  </div>
                </div>

                {/* Quick Dispatch & Settlement Buttons (Uniform 40px Desktop / 44px Mobile) */}
                <div className="flex flex-wrap items-center gap-2 no-print">
                  {(selectedParty.whatsapp_no || selectedParty.phone) && (
                    <a
                      href={`tel:${(selectedParty.whatsapp_no || selectedParty.phone || '').replace(/\s+/g, '')}`}
                      className="min-h-[44px] min-w-[44px] lg:min-h-[40px] lg:min-w-[40px] px-2.5 bg-white hover:bg-[#F1F5F9] border border-[#E2E8F0] text-[#0F172A] rounded-[6px] inline-flex items-center justify-center gap-1.5 font-semibold text-xs transition-colors"
                      title="Call Customer"
                    >
                      <Phone className="w-4 h-4 text-[#2563EB]" />
                      <span className="hidden xl:inline">Call</span>
                    </a>
                  )}

                  {canDispatchWhatsApp && (
                    <button
                      type="button"
                      onClick={() => void handleDispatchLedgerWhatsApp()}
                      className="min-h-[44px] lg:min-h-[40px] px-3 bg-[#ECFDF5] hover:bg-emerald-100 border border-emerald-200 text-[#047857] font-semibold rounded-[6px] text-xs inline-flex items-center gap-1.5 transition-colors cursor-pointer"
                      title="Send Payment Follow-Up via WhatsApp (Alt+W)"
                    >
                      <MessageCircle className="w-4 h-4" />
                      <span>WhatsApp</span>
                    </button>
                  )}

                  <button
                    type="button"
                    onClick={() => void handleDispatchLedgerEmail()}
                    className="min-h-[44px] lg:min-h-[40px] px-3 bg-white hover:bg-[#F1F5F9] border border-[#E2E8F0] text-[#0F172A] font-semibold rounded-[6px] text-xs inline-flex items-center gap-1.5 transition-colors cursor-pointer"
                    title="Send Payment Follow-Up via Accounts Email (Alt+M)"
                  >
                    <Mail className="w-4 h-4 text-[#475569]" />
                    <span className="hidden sm:inline">Email</span>
                  </button>

                  <button
                    type="button"
                    onClick={handleOpenEditCredit}
                    className="min-h-[44px] lg:min-h-[40px] px-3 bg-white hover:bg-[#F1F5F9] border border-[#E2E8F0] text-[#0F172A] font-semibold rounded-[6px] text-xs inline-flex items-center gap-1.5 transition-colors cursor-pointer"
                  >
                    <Edit3 className="w-3.5 h-3.5 text-[#475569]" />
                    <span>Credit Terms</span>
                  </button>

                  <button
                    type="button"
                    onClick={async () => {
                      if (!selectedParty) return;
                      setLedgerActionError(null);
                      try {
                        const englishAddress = [
                          selectedParty.office_address || selectedParty.billing_address || selectedParty.address_line1,
                          selectedParty.address_line2,
                          selectedParty.area_name,
                          selectedParty.main_area,
                          selectedParty.city,
                          selectedParty.state,
                          selectedParty.pincode,
                        ]
                          .filter(Boolean)
                          .join(', ');
                        const res = await printCustomerLedgerStatement(
                          {
                            store: {
                              name: activeStore?.name || INITIAL_MOCK_STORE.name,
                              address:
                                activeStore?.full_address ||
                                `${INITIAL_MOCK_STORE.address_line1}, ${INITIAL_MOCK_STORE.city}, ${INITIAL_MOCK_STORE.state} - ${INITIAL_MOCK_STORE.pincode}`,
                              phone: activeStore?.phone || INITIAL_MOCK_STORE.phone,
                              gstin: activeStore?.gstin || INITIAL_MOCK_STORE.gstin,
                            },
                            partyName: selectedParty.name,
                            partyLegalName: selectedParty.legal_name || undefined,
                            partyAcCode: selectedParty.ac_code || selectedParty.code || undefined,
                            partyPhone: selectedParty.whatsapp_no || selectedParty.phone || undefined,
                            partyGstin: selectedParty.gstin || undefined,
                            partyAddress: englishAddress || undefined,
                            scopeLabel:
                              ledgerScope === 'TAX_ONLY'
                                ? 'Tax Invoice Ledger'
                                : ledgerScope === 'MEMO_ONLY'
                                ? 'Estimate Memo Ledger'
                                : 'Consolidated Ledger',
                            fromDate: fromDate || 'Opening',
                            toDate: toDate || new Date().toISOString().split('T')[0],
                            openingBalancePaise,
                            closingBalancePaise: closingBalance,
                            totalDebitsPaise: totalDebits,
                            totalCreditsPaise: totalCredits,
                            entries: ledgerEntries,
                          },
                          { format: 'A4' }
                        );
                        if (!res.ok) {
                          setLedgerActionError(res.error || 'Unable to open ledger statement print dialog.');
                        }
                      } catch (err) {
                        setLedgerActionError(formatUserError(err).message);
                      }
                    }}
                    className="min-h-[44px] lg:min-h-[40px] px-3 bg-white hover:bg-[#F1F5F9] border border-[#E2E8F0] text-[#0F172A] font-semibold rounded-[6px] text-xs inline-flex items-center gap-1.5 transition-colors cursor-pointer"
                    title="Print / Export Clean English Ledger PDF"
                  >
                    <Printer className="w-3.5 h-3.5 text-[#475569]" />
                    <span>PDF</span>
                  </button>

                  <button
                    type="button"
                    onClick={() => setShowSettlementModal(true)}
                    className="min-h-[44px] lg:min-h-[40px] bg-[#2563EB] hover:bg-[#1D4ED8] text-white font-semibold px-3.5 rounded-[6px] inline-flex items-center gap-1.5 transition-colors cursor-pointer text-xs"
                  >
                    <DollarSign className="w-4 h-4" />
                    <span>Settle Bills (F6)</span>
                  </button>
                </div>
              </div>

              {ledgerActionError && (
                <div className="mt-3 p-2.5 bg-[#FEF2F2] border border-red-200 rounded-[6px] text-xs font-semibold text-[#B91C1C] flex items-center justify-between gap-2 no-print">
                  <span>{ledgerActionError}</span>
                  <button type="button" onClick={() => setLedgerActionError(null)} className="opacity-70 hover:opacity-100 cursor-pointer">
                    <X className="w-3.5 h-3.5" />
                  </button>
                </div>
              )}

              {/* Inline WhatsApp Number Prompt when missing on file */}
              {showWhatsappPrompt && (
                <div className="mt-3 p-2.5 bg-[#FFFBEB] border border-[#FDE68A] rounded-[6px] flex flex-wrap items-center justify-between gap-2 no-print">
                  <span className="text-xs font-medium text-[#92400E]">
                    WhatsApp number is not saved for {selectedParty.name}. Enter mobile number to save &amp; send:
                  </span>
                  <div className="flex items-center gap-2">
                    <input
                      type="tel"
                      value={whatsappPromptInput}
                      onChange={(e) => setWhatsappPromptInput(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter') {
                          e.preventDefault();
                          void handleSaveInlineWhatsappAndSend();
                        }
                      }}
                      placeholder="e.g. 9876543210"
                      className="h-10 w-44 bg-white border border-[#E2E8F0] rounded-[6px] px-3 text-[15px] font-mono text-[#0F172A] mas-focus-ring"
                      autoFocus
                    />
                    <button
                      type="button"
                      disabled={isSavingWhatsapp}
                      onClick={() => void handleSaveInlineWhatsappAndSend()}
                      className="h-10 px-3 bg-[#2563EB] hover:bg-[#1D4ED8] text-white font-semibold rounded-[6px] text-xs cursor-pointer disabled:opacity-50"
                    >
                      {isSavingWhatsapp ? 'Saving...' : 'Save & Send WhatsApp'}
                    </button>
                    <button
                      type="button"
                      onClick={() => setShowWhatsappPrompt(false)}
                      className="h-10 px-2.5 bg-white border border-[#E2E8F0] text-[#475569] rounded-[6px] text-xs cursor-pointer hover:bg-[#F1F5F9]"
                    >
                      Cancel
                    </button>
                  </div>
                </div>
              )}

              {/* 3 CLEAN FLAT HAIRLINE SUMMARY TILES */}
              {(() => {
                const limitPaise = selectedParty.credit_limit_paise || 0;
                const duePaise = Math.max(0, totalOutstandingDuePaise || closingBalance);
                const utilPct = limitPaise > 0 ? Math.min(100, Math.round((duePaise / limitPaise) * 100)) : 0;
                const creditDays = selectedParty.credit_limit_days ?? selectedParty.credit_days ?? 30;
                const followupDays = selectedParty.followup_days ?? 7;

                return (
                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 mt-3 pt-3 border-t border-[#E2E8F0]">
                    <div className="bg-[#F8FAFC] px-3.5 py-2.5 rounded-[6px] border border-[#E2E8F0]">
                      <div className="text-[11px] font-semibold text-[#475569] uppercase tracking-wider">Balance Due</div>
                      <div className="text-[18px] font-bold font-mono tabular-nums text-[#0F172A] mt-0.5">
                        {formatINR(Math.abs(closingBalance))}{' '}
                        <span className="text-xs font-semibold text-[#475569]">
                          {closingBalance >= 0 ? 'Dr' : 'Cr'}
                        </span>
                      </div>
                      <div className="text-[11px] text-[#475569] mt-0.5 tabular-nums">
                        {allOutstandingBills.length} open bill(s) &bull; {formatINR(totalOutstandingDuePaise)} unpaid
                      </div>
                    </div>

                    <div className="bg-[#F8FAFC] px-3.5 py-2.5 rounded-[6px] border border-[#E2E8F0]">
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-[11px] font-semibold text-[#475569] uppercase tracking-wider">Credit Limit</span>
                        <span className="text-[11px] font-semibold text-[#475569] tabular-nums">
                          {selectedParty.is_blacklisted
                            ? 'Blacklisted'
                            : selectedParty.credit_hold
                            ? 'Credit Hold'
                            : limitPaise > 0
                            ? `${utilPct}% Used`
                            : 'Active'}
                        </span>
                      </div>
                      <div className="text-[18px] font-bold font-mono tabular-nums text-[#0F172A] mt-0.5">
                        {limitPaise > 0 ? formatINR(limitPaise) : 'No Limit'}
                      </div>
                      <div className="text-[11px] text-[#475569] mt-0.5">
                        Tier: {selectedParty.pricing_tier || 'RETAILER'} &bull; Open B/F: {formatINR(Math.abs(openingBalancePaise))}
                      </div>
                    </div>

                    <div className="bg-[#F8FAFC] px-3.5 py-2.5 rounded-[6px] border border-[#E2E8F0]">
                      <div className="text-[11px] font-semibold text-[#475569] uppercase tracking-wider">
                        Credit / Follow-Up Days
                      </div>
                      <div className="text-[18px] font-bold font-mono tabular-nums text-[#0F172A] mt-0.5">
                        {creditDays}d <span className="text-[#94A3B8]">/</span> {followupDays}d
                      </div>
                      <div className="text-[11px] text-[#475569] mt-0.5 tabular-nums">
                        Period Dr: {formatINR(totalDebits)} &bull; Cr: {formatINR(totalCredits)}
                      </div>
                    </div>
                  </div>
                );
              })()}
            </div>

            {/* UNIFIED 7-TAB UNDERLINED NAVIGATION BAR */}
            <div className="bg-white border-b border-[#E2E8F0] px-4 sm:px-5 flex items-center gap-5 mas-scroll-x shrink-0 no-print">
              <button
                type="button"
                onClick={() => {
                  setWorkspaceMode('LEDGER');
                  setLedgerSubView('STATEMENT');
                  setLedgerScope('CONSOLIDATED');
                }}
                className={`min-h-[44px] lg:min-h-[40px] py-2 border-b-2 text-xs font-semibold whitespace-nowrap cursor-pointer shrink-0 transition-colors ${
                  workspaceMode === 'LEDGER' && ledgerSubView === 'STATEMENT' && ledgerScope === 'CONSOLIDATED'
                    ? 'border-[#2563EB] text-[#2563EB]'
                    : 'border-transparent text-[#475569] hover:text-[#0F172A]'
                }`}
              >
                Consolidated Ledger
              </button>
              <button
                type="button"
                onClick={() => {
                  setWorkspaceMode('LEDGER');
                  setLedgerSubView('STATEMENT');
                  setLedgerScope('TAX_ONLY');
                }}
                className={`min-h-[44px] lg:min-h-[40px] py-2 border-b-2 text-xs font-semibold whitespace-nowrap cursor-pointer shrink-0 transition-colors ${
                  workspaceMode === 'LEDGER' && ledgerSubView === 'STATEMENT' && ledgerScope === 'TAX_ONLY'
                    ? 'border-[#2563EB] text-[#2563EB]'
                    : 'border-transparent text-[#475569] hover:text-[#0F172A]'
                }`}
              >
                Tax Ledger
              </button>
              <button
                type="button"
                onClick={() => {
                  setWorkspaceMode('LEDGER');
                  setLedgerSubView('STATEMENT');
                  setLedgerScope('MEMO_ONLY');
                }}
                className={`min-h-[44px] lg:min-h-[40px] py-2 border-b-2 text-xs font-semibold whitespace-nowrap cursor-pointer shrink-0 transition-colors ${
                  workspaceMode === 'LEDGER' && ledgerSubView === 'STATEMENT' && ledgerScope === 'MEMO_ONLY'
                    ? 'border-[#2563EB] text-[#2563EB]'
                    : 'border-transparent text-[#475569] hover:text-[#0F172A]'
                }`}
              >
                Estimate Memo Ledger
              </button>
              <button
                type="button"
                onClick={() => {
                  setWorkspaceMode('LEDGER');
                  setLedgerSubView('OUTSTANDING');
                }}
                className={`min-h-[44px] lg:min-h-[40px] py-2 border-b-2 text-xs font-semibold whitespace-nowrap inline-flex items-center gap-1.5 cursor-pointer shrink-0 transition-colors ${
                  workspaceMode === 'LEDGER' && ledgerSubView === 'OUTSTANDING'
                    ? 'border-[#2563EB] text-[#2563EB]'
                    : 'border-transparent text-[#475569] hover:text-[#0F172A]'
                }`}
              >
                <span>Bill-Wise Due</span>
                <span className="px-1.5 py-0.2 rounded text-[11px] font-mono tabular-nums bg-[#F1F5F9] text-[#475569]">
                  {allOutstandingBills.length}
                </span>
              </button>
              <button
                type="button"
                onClick={() => {
                  setWorkspaceMode('MASTER');
                  setMasterTab('INFO');
                }}
                className={`min-h-[44px] lg:min-h-[40px] py-2 border-b-2 text-xs font-semibold whitespace-nowrap cursor-pointer shrink-0 transition-colors ${
                  workspaceMode === 'MASTER' && masterTab === 'INFO'
                    ? 'border-[#2563EB] text-[#2563EB]'
                    : 'border-transparent text-[#475569] hover:text-[#0F172A]'
                }`}
              >
                Profile &amp; GST
              </button>
              <button
                type="button"
                onClick={() => {
                  setWorkspaceMode('MASTER');
                  setMasterTab('OPENING');
                }}
                className={`min-h-[44px] lg:min-h-[40px] py-2 border-b-2 text-xs font-semibold whitespace-nowrap cursor-pointer shrink-0 transition-colors ${
                  workspaceMode === 'MASTER' && masterTab === 'OPENING'
                    ? 'border-[#2563EB] text-[#2563EB]'
                    : 'border-transparent text-[#475569] hover:text-[#0F172A]'
                }`}
              >
                Opening Bills
              </button>
              <button
                type="button"
                onClick={() => {
                  setWorkspaceMode('MASTER');
                  setMasterTab((prev) => (prev === 'LOGISTICS' || prev === 'SITES' ? prev : 'BANK'));
                }}
                className={`min-h-[44px] lg:min-h-[40px] py-2 border-b-2 text-xs font-semibold whitespace-nowrap cursor-pointer shrink-0 transition-colors ${
                  workspaceMode === 'MASTER' && (masterTab === 'BANK' || masterTab === 'LOGISTICS' || masterTab === 'SITES')
                    ? 'border-[#2563EB] text-[#2563EB]'
                    : 'border-transparent text-[#475569] hover:text-[#0F172A]'
                }`}
              >
                Bank &amp; Logistics
              </button>
            </div>
          </>
        ) : (
          <div className="bg-white border-b border-[#E2E8F0] px-4 py-3 text-xs text-[#475569] shrink-0">
            Select or create a party account
          </div>
        )}

        {/* VIEW 1: ISOLATED KEYED PARTY MASTER EDITOR */}
        {(isCreatingNew || workspaceMode === 'MASTER') && (isCreatingNew || selectedParty) ? (
          <PartyMasterEditor
            key={isCreatingNew ? `new-${newAccountNonce}` : selectedParty!.id}
            party={isCreatingNew ? null : selectedParty}
            existingParties={parties}
            storeId={activeStoreId}
            storeName={activeStoreName}
            controlledTab={masterTab}
            onTabChange={setMasterTab}
            hideTabBar={!isCreatingNew}
            canGoPrev={!isCreatingNew && currentIndex > 0}
            canGoNext={!isCreatingNew && currentIndex >= 0 && currentIndex < filteredParties.length - 1}
            onNewAccount={handleNewAccount}
            onSaved={async (saved) => {
              const wasCreating = isCreatingNew;
              await setPartiesState((prev) => {
                const exists = prev.some((p) => p.id === saved.id);
                return exists ? prev.map((p) => (p.id === saved.id ? saved : p)) : [saved, ...prev];
              });
              setFlashMessage('✓ Party saved');
              setTimeout(() => setFlashMessage(null), 3500);
              if (wasCreating) {
                setNewAccountNonce((n) => n + 1);
                setMasterTab('INFO');
              } else {
                setSelectedPartyId(saved.id);
              }
              await refreshMasterData();
            }}
            onDeleted={async (deletedId) => {
              const remaining = parties.filter((p) => p.id !== deletedId);
              await setPartiesState(remaining);
              setIsCreatingNew(false);
              setWorkspaceMode('LEDGER');
              setSelectedPartyId(remaining[0]?.id || '');
              setFlashMessage('✓ Party account removed cleanly.');
              setTimeout(() => setFlashMessage(null), 3500);
              await refreshMasterData();
            }}
            onCancel={() => {
              if (isCreatingNew) {
                setIsCreatingNew(false);
                setWorkspaceMode('LEDGER');
                if (parties.length > 0) setSelectedPartyId(parties[0].id);
                if (urlAction === 'new') router.replace('/customers');
              } else {
                setWorkspaceMode('LEDGER');
              }
            }}
            onFocusSearch={() => {
              searchInputRef.current?.focus();
              searchInputRef.current?.select();
            }}
            onOpenLedger={() => setWorkspaceMode('LEDGER')}
            onPrev={handleGoPrev}
            onNext={handleGoNext}
          />
        ) : selectedParty && workspaceMode === 'LEDGER' ? (
          <div className="flex-1 flex flex-col overflow-y-auto">
            {/* Date Filter / Bill-Wise Subheader Bar */}
            <div className="bg-[#F8FAFC] border-b border-[#E2E8F0] px-4 sm:px-5 py-2.5 flex flex-wrap justify-between items-center gap-3 select-none no-print">
              <div className="text-xs font-semibold text-[#475569]">
                {ledgerSubView === 'STATEMENT'
                  ? ledgerScope === 'CONSOLIDATED'
                    ? 'Showing consolidated Tax Invoice, Estimate Memo & Payment entries'
                    : ledgerScope === 'TAX_ONLY'
                    ? 'Showing Tax Invoice GST entries & linked receipts'
                    : 'Showing Estimate Memo non-GST entries & linked receipts'
                  : 'All unpaid / partial Tax Invoices, Estimate Memos & Historical Opening Bills'}
              </div>

              {ledgerSubView === 'STATEMENT' && (
                <div className="flex flex-wrap items-center gap-2">
                  <div className="inline-flex rounded-[6px] border border-[#E2E8F0] overflow-hidden text-xs font-semibold bg-white">
                    {(['30D', '60D', 'FY', 'ALL'] as const).map((p) => (
                      <button
                        key={p}
                        onClick={() => handleSelectPreset(p)}
                        className={`min-h-[40px] lg:min-h-[36px] px-2.5 border-r border-[#E2E8F0] last:border-r-0 cursor-pointer ${
                          datePreset === p ? 'bg-[#2563EB] text-white' : 'text-[#475569] hover:bg-[#F1F5F9]'
                        }`}
                      >
                        {p}
                      </button>
                    ))}
                  </div>
                  <div className="flex items-center gap-1.5 font-mono text-xs">
                    <input
                      type="date"
                      value={fromDate}
                      onChange={(e) => {
                        setFromDate(e.target.value);
                        setDatePreset('ALL');
                      }}
                      className="h-[44px] lg:h-10 bg-white border border-[#E2E8F0] rounded-[6px] px-2.5 text-xs text-[#0F172A] mas-focus-ring"
                    />
                    <span className="text-[#94A3B8]">&rarr;</span>
                    <input
                      type="date"
                      value={toDate}
                      onChange={(e) => {
                        setToDate(e.target.value);
                        setDatePreset('ALL');
                      }}
                      className="h-[44px] lg:h-10 bg-white border border-[#E2E8F0] rounded-[6px] px-2.5 text-xs text-[#0F172A] mas-focus-ring"
                    />
                  </div>
                </div>
              )}
            </div>

            {/* Active Filter Chips when Ledger Scope or Date Filter is narrowed */}
            {ledgerSubView === 'STATEMENT' && (
              <ActiveFilterChips
                className="mx-4 mt-3 no-print"
                chips={[
                  ...(ledgerScope !== 'CONSOLIDATED'
                    ? [
                        {
                          key: 'scope',
                          label: 'Ledger View',
                          value: ledgerScope === 'TAX_ONLY' ? 'Tax Invoice Ledger' : 'Estimate Memo Ledger',
                          onRemove: () => setLedgerScope('CONSOLIDATED'),
                        },
                      ]
                    : []),
                  ...(datePreset !== 'ALL' || fromDate || toDate
                    ? [
                        {
                          key: 'range',
                          label: 'Period',
                          value: `${fromDate || 'Start'} → ${toDate || 'Today'}`,
                          onRemove: () => handleSelectPreset('ALL'),
                        },
                      ]
                    : []),
                ]}
                onClearAll={() => {
                  setLedgerScope('CONSOLIDATED');
                  handleSelectPreset('ALL');
                }}
                summaryText={`${ledgerEntries.length} entries shown`}
              />
            )}

            {/* TABLE 1: CONSOLIDATED / SEGREGATED RUNNING LEDGER (Desktop 48px Rows + Mobile Stacked Cards) */}
            {ledgerSubView === 'STATEMENT' ? (
              <div className="flex-1 overflow-y-auto bg-[#F8FAFC] md:bg-white p-3 md:p-0">
                {isLoadingLedger ? (
                  <div className="p-4">
                    <SkeletonLoader variant="ledger" rows={6} columns={7} />
                  </div>
                ) : (
                  <>
                    {/* Desktop & Tablet 48px Table */}
                    <div className="hidden md:block overflow-x-auto">
                      <table className="w-full border-collapse text-left">
                        <thead className="sticky top-0 bg-violet-200/70 border-b-2 border-violet-300 text-slate-900 text-[15px] font-bold select-none">
                          <tr>
                            <th className="py-3 px-4 w-28">Date</th>
                            <th className="py-3 px-3 w-36">Voucher / Doc #</th>
                            <th className="py-3 px-3 w-32">Scope</th>
                            <th className="py-3 px-4">Description / Particulars</th>
                            <th className="py-3 px-4 text-right w-32 tabular-nums">Debit (₹)</th>
                            <th className="py-3 px-4 text-right w-32 tabular-nums">Credit (₹)</th>
                            <th className="py-3 px-4 text-right w-36 tabular-nums">Balance (₹)</th>
                            <th className="py-3 px-3 text-center w-24 no-print">Action</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-[#E2E8F0] text-[15px]">
                          {/* Explicit Opening Balance Row */}
                          <tr className="h-[48px] bg-slate-50/90 font-semibold border-b border-[#E2E8F0]">
                            <td className="py-2 px-4 font-mono text-xs text-[#475569]">{fromDate || 'Opening'}</td>
                            <td className="py-2 px-3 font-mono text-xs text-[#0F172A]">OPENING</td>
                            <td className="py-2 px-3">
                              <span className="bg-slate-200 text-[#0F172A] text-[11px] px-2 py-0.5 rounded-full font-semibold">B/F</span>
                            </td>
                            <td className="py-2 px-4 text-[#475569] italic text-sm">Opening Balance / Prior Period Brought Forward</td>
                            <td className="py-2 px-4 num-align font-bold text-[#0F172A]">
                              {openingBalancePaise > 0 ? formatINR(openingBalancePaise) : '-'}
                            </td>
                            <td className="py-2 px-4 num-align font-bold text-[#047857]">
                              {openingBalancePaise < 0 ? formatINR(Math.abs(openingBalancePaise)) : '-'}
                            </td>
                            <td className="py-2 px-4 num-align font-bold text-[#0F172A]">
                              {formatINR(Math.abs(openingBalancePaise))} {openingBalancePaise >= 0 ? 'Dr' : 'Cr'}
                            </td>
                            <td className="py-2 px-3 text-center text-slate-300 font-mono no-print">—</td>
                          </tr>

                          {ledgerEntries.length === 0 ? (
                            <tr>
                              <td colSpan={8} className="p-6">
                                <EmptyState
                                  variant={ledgerScope !== 'CONSOLIDATED' || datePreset !== 'ALL' ? 'filtered' : 'empty'}
                                  title="No transactions found in this period"
                                  description="Clear date range or switch back to Consolidated Statement to inspect all entries."
                                  onClearFilters={() => {
                                    setLedgerScope('CONSOLIDATED');
                                    handleSelectPreset('ALL');
                                  }}
                                />
                              </td>
                            </tr>
                          ) : (
                            ledgerEntries.map((row, idx) => (
                              <tr key={`${row.document_number}-${idx}`} className="h-[44px] hover:bg-[#F1F5F9] transition-colors">
                                <td className="py-2 px-4 font-mono text-xs text-[#475569]">{row.transaction_date}</td>
                                <td className="py-2 px-3 font-mono font-bold text-sm text-[#0F172A]">{row.document_number}</td>
                                <td className="py-2 px-3">
                                  <span
                                    className={`px-2.5 py-0.5 rounded-full text-[11px] font-semibold ${
                                      row.ledger_scope === 'TAX_ONLY'
                                        ? 'bg-[#EFF6FF] text-[#1E40AF]'
                                        : row.ledger_scope === 'MEMO_ONLY'
                                        ? 'mas-pill-partial'
                                        : 'bg-slate-100 text-[#0F172A]'
                                    }`}
                                  >
                                    {row.ledger_scope === 'TAX_ONLY'
                                      ? 'Tax Invoice'
                                      : row.ledger_scope === 'MEMO_ONLY'
                                      ? 'Estimate Memo'
                                      : 'Payment'}
                                  </span>
                                </td>
                                <td className="py-2 px-4 text-sm text-[#0F172A]">{row.description}</td>
                                <td className="py-2 px-4 num-align font-bold text-[#0F172A]">
                                  {row.debit_paise > 0 ? formatINR(row.debit_paise) : '-'}
                                </td>
                                <td className="py-2 px-4 num-align font-bold text-[#047857]">
                                  {row.credit_paise > 0 ? formatINR(row.credit_paise) : '-'}
                                </td>
                                <td className="py-2 px-4 num-align font-bold text-[#0F172A]">
                                  {formatINR(Math.abs(row.running_balance_paise))} {row.running_balance_paise >= 0 ? 'Dr' : 'Cr'}
                                </td>
                                <td className="py-2 px-3 text-center no-print">
                                  <div className="flex items-center justify-center gap-1.5">
                                    {(row.document_number.startsWith('INV') || row.document_number.startsWith('EST')) && (
                                      <button
                                        onClick={() => handleCloneBill(row.document_number)}
                                        className="min-h-[34px] px-2 bg-[#EFF6FF] hover:bg-blue-100 text-[#1E40AF] border border-blue-200 rounded text-[11px] font-bold cursor-pointer"
                                        title="Duplicate this bill into Billing Counter (Alt+2)"
                                      >
                                        Clone
                                      </button>
                                    )}
                                    {(row.ledger_scope === 'MEMO_ONLY' || row.document_number.startsWith('EST')) && (
                                      <button
                                        onClick={() => setVoidMemoTarget(row)}
                                        className="min-h-[34px] px-2 bg-[#FEF2F2] hover:bg-red-100 text-[#B91C1C] border border-red-200 rounded text-[11px] font-bold cursor-pointer"
                                      >
                                        Void
                                      </button>
                                    )}
                                  </div>
                                </td>
                              </tr>
                            ))
                          )}
                        </tbody>
                      </table>
                    </div>

                    {/* Mobile (<768px) Stacked Ledger Entry Cards */}
                    <div className="md:hidden space-y-2.5">
                      <div className="bg-white border border-[#E2E8F0] rounded-xl p-3.5 shadow-[0_1px_3px_rgba(15,23,42,0.04)] flex items-center justify-between gap-2">
                        <div>
                          <div className="text-[12px] font-bold text-[#0F172A]">Opening Balance (B/F)</div>
                          <div className="text-[11px] text-[#475569]">{fromDate || 'Prior Period'}</div>
                        </div>
                        <div className="text-right font-mono font-bold text-[15px] tabular-nums text-[#0F172A]">
                          {formatINR(Math.abs(openingBalancePaise))} {openingBalancePaise >= 0 ? 'Dr' : 'Cr'}
                        </div>
                      </div>

                      {ledgerEntries.length === 0 ? (
                        <EmptyState
                          variant={ledgerScope !== 'CONSOLIDATED' || datePreset !== 'ALL' ? 'filtered' : 'empty'}
                          title="No transactions found in this period"
                          onClearFilters={() => {
                            setLedgerScope('CONSOLIDATED');
                            handleSelectPreset('ALL');
                          }}
                        />
                      ) : (
                        ledgerEntries.map((row, idx) => (
                          <div
                            key={`mob-led-${row.document_number}-${idx}`}
                            className="bg-white border border-[#E2E8F0] rounded-xl p-3.5 shadow-[0_1px_3px_rgba(15,23,42,0.04)] space-y-2"
                          >
                            <div className="flex items-start justify-between gap-2">
                              <div>
                                <div className="font-mono font-bold text-sm text-[#0F172A]">{row.document_number}</div>
                                <div className="text-[12px] text-[#475569]">{row.description}</div>
                              </div>
                              <div className="text-right shrink-0">
                                <div className="font-mono font-bold text-sm tabular-nums text-[#0F172A]">
                                  {formatINR(Math.abs(row.running_balance_paise))} {row.running_balance_paise >= 0 ? 'Dr' : 'Cr'}
                                </div>
                                <div className="text-[11px] font-mono text-[#475569]">{row.transaction_date}</div>
                              </div>
                            </div>
                            <div className="flex flex-wrap items-center gap-1.5 text-[11px] font-semibold">
                              <span
                                className={`px-2.5 py-0.5 rounded-full ${
                                  row.ledger_scope === 'TAX_ONLY'
                                    ? 'bg-[#EFF6FF] text-[#1E40AF]'
                                    : row.ledger_scope === 'MEMO_ONLY'
                                    ? 'mas-pill-partial'
                                    : 'bg-slate-100 text-[#0F172A]'
                                }`}
                              >
                                {row.ledger_scope === 'TAX_ONLY'
                                  ? 'Tax Invoice'
                                  : row.ledger_scope === 'MEMO_ONLY'
                                  ? 'Estimate Memo'
                                  : 'Payment'}
                              </span>
                              {row.debit_paise > 0 && (
                                <span className="bg-slate-100 text-[#0F172A] px-2 py-0.5 rounded-full font-mono tabular-nums">
                                  Dr {formatINR(row.debit_paise)}
                                </span>
                              )}
                              {row.credit_paise > 0 && (
                                <span className="mas-pill-paid px-2 py-0.5 font-mono tabular-nums">
                                  Cr {formatINR(row.credit_paise)}
                                </span>
                              )}
                            </div>
                            {((row.document_number.startsWith('INV') || row.document_number.startsWith('EST')) ||
                              row.ledger_scope === 'MEMO_ONLY') && (
                              <div className="grid grid-cols-2 gap-2 pt-1 no-print">
                                {(row.document_number.startsWith('INV') || row.document_number.startsWith('EST')) && (
                                  <button
                                    type="button"
                                    onClick={() => handleCloneBill(row.document_number)}
                                    className="min-h-[44px] rounded-lg bg-[#EFF6FF] border border-blue-200 text-[#1E40AF] text-xs font-bold cursor-pointer"
                                  >
                                    Clone Bill
                                  </button>
                                )}
                                {(row.ledger_scope === 'MEMO_ONLY' || row.document_number.startsWith('EST')) && (
                                  <button
                                    type="button"
                                    onClick={() => setVoidMemoTarget(row)}
                                    className="min-h-[44px] rounded-lg bg-[#FEF2F2] border border-red-200 text-[#B91C1C] text-xs font-bold cursor-pointer"
                                  >
                                    Void Memo
                                  </button>
                                )}
                              </div>
                            )}
                          </div>
                        ))
                      )}
                    </div>
                  </>
                )}
              </div>
            ) : (
              /* TABLE 2: BILL-WISE OUTSTANDING BREAKDOWN (Desktop 48px Rows + Mobile Stacked Cards) */
              <div className="flex-1 overflow-y-auto bg-[#F8FAFC] md:bg-white p-3 md:p-0">
                {allOutstandingBills.length === 0 ? (
                  <div className="p-6">
                    <EmptyState
                      variant="empty"
                      title={`All bills settled for ${selectedParty.name}`}
                      description="Zero unpaid or partial Tax Invoices, Estimate Memos, or Historical Opening Bills are pending."
                    />
                  </div>
                ) : (
                  <>
                    <div className="hidden md:block overflow-x-auto">
                      <table className="w-full border-collapse text-left">
                        <thead className="sticky top-0 bg-violet-200/70 border-b-2 border-violet-300 text-slate-900 text-[15px] font-bold select-none">
                          <tr>
                            <th className="py-3 px-4">Bill Date</th>
                            <th className="py-3 px-3">Doc #</th>
                            <th className="py-3 px-3">Origin</th>
                            <th className="py-3 px-3">Scope</th>
                            <th className="py-3 px-3 text-right tabular-nums">Bill Total (₹)</th>
                            <th className="py-3 px-3 text-right tabular-nums">Paid (₹)</th>
                            <th className="py-3 px-3 text-right tabular-nums">Balance Due (₹)</th>
                            <th className="py-3 px-3">Due Date</th>
                            <th className="py-3 px-3">Follow-Up</th>
                            <th className="py-3 px-3 text-center">Overdue</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-[#E2E8F0] text-[15px]">
                          {allOutstandingBills.map((b) => (
                            <tr key={b.id} className="h-[44px] hover:bg-[#F1F5F9] transition-colors">
                              <td className="py-2 px-4 font-mono text-xs text-[#475569]">{b.billDate}</td>
                              <td className="py-2 px-3 font-mono font-bold text-sm text-[#0F172A]">{b.docNumber}</td>
                              <td className="py-2 px-3">
                                <span className="text-[11px] font-semibold px-2 py-0.5 rounded-full bg-slate-100 border border-[#E2E8F0] text-[#475569]">
                                  {b.source === 'OPENING_BILL' ? 'Opening' : 'Live Bill'}
                                </span>
                              </td>
                              <td className="py-2 px-3">
                                <span
                                  className={`text-[11px] font-semibold px-2.5 py-0.5 rounded-full ${
                                    b.scope === 'TAX' ? 'bg-[#EFF6FF] text-[#1E40AF]' : 'mas-pill-partial'
                                  }`}
                                >
                                  {b.scope === 'TAX' ? 'Tax Invoice' : 'Estimate Memo'}
                                </span>
                              </td>
                              <td className="py-2 px-3 num-align text-[#0F172A]">{formatINR(b.totalPaise)}</td>
                              <td className="py-2 px-3 num-align text-[#047857]">{formatINR(b.paidPaise)}</td>
                              <td className="py-2 px-3 num-align font-bold text-[#B91C1C]">{formatINR(b.balanceDuePaise)}</td>
                              <td className="py-2 px-3 font-mono text-xs text-[#475569]">{b.dueDate}</td>
                              <td className="py-2 px-3 font-mono text-xs text-[#1E40AF]">{b.followupDate}</td>
                              <td className="py-2 px-3 text-center font-mono">
                                {b.overdueDays > 0 ? (
                                  <span className="mas-pill-overdue px-2 py-0.5">
                                    {b.overdueDays}d
                                  </span>
                                ) : (
                                  <span className="mas-pill-paid px-2 py-0.5">On Time</span>
                                )}
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>

                    {/* Mobile (<768px) Stacked Outstanding Cards */}
                    <div className="md:hidden space-y-2.5">
                      {allOutstandingBills.map((b) => (
                        <div
                          key={`mob-out-${b.id}`}
                          className="bg-white border border-[#E2E8F0] rounded-xl p-3.5 shadow-[0_1px_3px_rgba(15,23,42,0.04)] space-y-2"
                        >
                          <div className="flex items-start justify-between gap-2">
                            <div>
                              <div className="font-mono font-bold text-sm text-[#0F172A]">{b.docNumber}</div>
                              <div className="text-[11px] text-[#475569] font-mono">
                                {b.billDate} &bull; Due {b.dueDate}
                              </div>
                            </div>
                            <div className="text-right">
                              <div className="font-mono font-bold text-base tabular-nums text-[#B91C1C]">
                                {formatINR(b.balanceDuePaise)}
                              </div>
                              <div className="text-[11px] text-[#475569]">Balance Due</div>
                            </div>
                          </div>
                          <div className="flex flex-wrap items-center gap-1.5">
                            <span
                              className={`text-[11px] font-semibold px-2.5 py-0.5 rounded-full ${
                                b.scope === 'TAX' ? 'bg-[#EFF6FF] text-[#1E40AF]' : 'mas-pill-partial'
                              }`}
                            >
                              {b.scope === 'TAX' ? 'Tax Invoice' : 'Estimate Memo'}
                            </span>
                            <span className="text-[11px] font-semibold px-2 py-0.5 rounded-full bg-slate-100 text-[#475569]">
                              Total {formatINR(b.totalPaise)}
                            </span>
                            <span className={b.overdueDays > 0 ? 'mas-pill-overdue px-2 py-0.5' : 'mas-pill-paid px-2 py-0.5'}>
                              {b.overdueDays > 0 ? `${b.overdueDays}d Overdue` : 'On Time'}
                            </span>
                          </div>
                          <button
                            type="button"
                            onClick={() => setShowSettlementModal(true)}
                            className="w-full min-h-[44px] rounded-lg bg-[#1E40AF] hover:bg-[#1D4ED8] text-white text-xs font-bold cursor-pointer no-print"
                          >
                            Settle Payment (F6)
                          </button>
                        </div>
                      ))}
                    </div>
                  </>
                )}
              </div>
            )}

            {/* Bottom Statement Footer */}
            <div className="bg-white border-t border-[#E2E8F0] px-4 sm:px-5 py-2.5 select-none">
              <div className="flex flex-wrap justify-between items-center gap-4 text-xs font-mono">
                <div className="flex flex-wrap items-center gap-x-6 gap-y-1">
                  <div>
                    <span className="text-[#475569]">Opening B/F: </span>
                    <strong className="text-[#0F172A] tabular-nums">{formatINR(Math.abs(openingBalancePaise))} {openingBalancePaise >= 0 ? 'Dr' : 'Cr'}</strong>
                  </div>
                  <div>
                    <span className="text-[#475569]">Period Debits: </span>
                    <strong className="text-[#0F172A] tabular-nums">{formatINR(totalDebits)}</strong>
                  </div>
                  <div>
                    <span className="text-[#475569]">Period Credits: </span>
                    <strong className="text-[#047857] tabular-nums">{formatINR(totalCredits)}</strong>
                  </div>
                </div>
                <div className="bg-[#F8FAFC] border border-[#E2E8F0] px-3 py-1.5 rounded-[6px]">
                  <span className="text-[#475569] font-sans font-semibold mr-1.5">Net Closing Balance:</span>
                  <strong className="text-sm font-bold text-[#0F172A] tabular-nums">
                    {formatINR(Math.abs(closingBalance))} {closingBalance >= 0 ? 'Dr' : 'Cr'}
                  </strong>
                </div>
              </div>
            </div>
          </div>
        ) : (
          <div className="flex-1 flex items-center justify-center text-slate-400">
            Select a party from the left or click New to create an account.
          </div>
        )}
      </div>

      {/* MODAL 1: Bill Settlement Modal */}
      {showSettlementModal && selectedParty && (
        <BillSettlementModal
          partyId={selectedParty.id}
          partyName={selectedParty.name}
          partyBalancePaise={selectedParty.current_balance_paise}
          onClose={() => setShowSettlementModal(false)}
          onSettled={async () => {
            await syncAccountingState(queryClient, activeStoreId, {
              partyId: selectedParty.id,
              scope: 'PAYMENT',
            });
            setFlashMessage(`✓ Payment settlement recorded for ${selectedParty.name}`);
            setTimeout(() => setFlashMessage(null), 3500);
          }}
        />
      )}

      {/* MODAL 2: Edit Credit Terms & Blacklist Modal */}
      {showEditCreditModal && selectedParty && (
        <div className="fixed inset-0 z-50 bg-slate-900/60 backdrop-blur-sm flex items-center justify-center p-4">
          <div className="bg-white rounded-xl shadow-2xl border border-slate-300 w-full max-w-lg overflow-hidden flex flex-col">
            <div className="bg-slate-900 text-white px-5 py-3.5 flex justify-between items-center select-none">
              <div className="flex items-center space-x-2">
                <CreditCard className="w-4 h-4 text-blue-400" />
                <h3 className="text-sm font-bold">Credit Control & Risk Parameters</h3>
              </div>
              <button onClick={() => setShowEditCreditModal(false)} className="text-slate-400 hover:text-white">
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="p-5 space-y-4 text-xs">
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-[11px] font-semibold text-slate-700 mb-1">Credit Limit (₹)</label>
                  <input
                    type="number"
                    min="0"
                    step="any"
                    value={editLimitRupees}
                    onChange={(e) => setEditLimitRupees(e.target.value)}
                    placeholder="0 = Unlimited"
                    className="w-full bg-slate-50 border border-slate-300 rounded px-2.5 py-1.5 font-mono font-bold text-xs"
                  />
                </div>
                <div>
                  <label className="block text-[11px] font-semibold text-slate-700 mb-1">Allowed Credit Days</label>
                  <input
                    type="number"
                    min="0"
                    max="180"
                    value={editCreditDays}
                    onChange={(e) => setEditCreditDays(parseInt(e.target.value, 10) || 0)}
                    className="w-full bg-slate-50 border border-slate-300 rounded px-2.5 py-1.5 font-mono text-xs"
                  />
                </div>
              </div>

              <div>
                <label className="block text-[11px] font-semibold text-slate-700 mb-1">Assigned Pricing Tier</label>
                <select
                  value={editTier}
                  onChange={(e) => setEditTier(e.target.value as any)}
                  className="w-full bg-slate-50 border border-slate-300 rounded px-2 py-1.5 font-semibold text-slate-800"
                >
                  <option value="RETAILER">Retail Customer (Standard)</option>
                  <option value="WHOLESALER">Wholesale Partner</option>
                  <option value="SEMI_WHOLESALER">Semi-Wholesaler</option>
                  <option value="SUPER_STOCKIST">Super Stockist / Master Distributor</option>
                  <option value="SPECIAL">Special Project Contractor</option>
                </select>
              </div>

              <div className="bg-amber-50 p-3 rounded-lg border border-amber-200 space-y-2">
                <label className="flex items-center space-x-2 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={editCreditHold}
                    onChange={(e) => setEditCreditHold(e.target.checked)}
                    className="rounded text-amber-600 focus:ring-amber-500 w-4 h-4"
                  />
                  <span className="font-bold text-amber-900">Put Account on Credit Hold</span>
                </label>
                {editCreditHold && (
                  <input
                    type="text"
                    value={editCreditHoldReason}
                    onChange={(e) => setEditCreditHoldReason(e.target.value)}
                    placeholder="Specify reason for hold..."
                    className="w-full bg-white border border-amber-300 rounded px-2.5 py-1 text-xs"
                  />
                )}
              </div>

              <div className="bg-red-50 p-3 rounded-lg border border-red-200 space-y-2">
                <label className="flex items-center space-x-2 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={editBlacklisted}
                    onChange={(e) => setEditBlacklisted(e.target.checked)}
                    className="rounded text-red-600 focus:ring-red-500 w-4 h-4"
                  />
                  <span className="font-bold text-red-900">Blacklist Party (Hard Block)</span>
                </label>
                {editBlacklisted && (
                  <input
                    type="text"
                    value={editBlacklistReason}
                    onChange={(e) => setEditBlacklistReason(e.target.value)}
                    placeholder="Specify audit reason for blacklisting..."
                    className="w-full bg-white border border-red-300 rounded px-2.5 py-1 text-xs"
                  />
                )}
              </div>
            </div>

            <div className="bg-slate-50 border-t border-slate-200 px-5 py-3 flex justify-between items-center select-none">
              <button
                type="button"
                onClick={() => setShowEditCreditModal(false)}
                className="px-4 py-1.5 bg-white border border-slate-300 text-slate-700 hover:bg-slate-100 rounded text-xs font-semibold"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={handleSaveCreditTerms}
                className="px-5 py-2 bg-blue-600 hover:bg-blue-700 text-white rounded-lg text-xs font-bold flex items-center space-x-1.5 shadow-sm"
              >
                <Save className="w-3.5 h-3.5" />
                <span>Save Parameters</span>
              </button>
            </div>
          </div>
        </div>
      )}

      {/* MODAL 3: Void Estimate Memo & Recycle Bin Archiving */}
      {voidMemoTarget && (
        <div className="fixed inset-0 bg-slate-900/60 backdrop-blur-sm z-50 flex items-center justify-center p-4">
          <div className="bg-white rounded-lg border border-red-300 shadow-2xl w-full max-w-md overflow-hidden">
            <div className="bg-red-600 text-white px-5 py-3 flex items-center justify-between">
              <div className="flex items-center space-x-2">
                <AlertTriangle className="w-5 h-5 text-white" />
                <h3 className="font-bold text-sm">Void Estimate Memo</h3>
              </div>
              <button onClick={() => setVoidMemoTarget(null)} className="text-white/80 hover:text-white">
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="p-5 space-y-4">
              <div className="bg-slate-50 p-3 rounded border border-slate-200 text-xs space-y-1">
                <div>Document: <strong className="font-mono text-slate-900">{voidMemoTarget.document_number}</strong></div>
                <div>Customer: <strong className="text-slate-900">{selectedParty?.name}</strong></div>
                <div>Amount: <strong className="font-mono text-slate-900">{formatINR(voidMemoTarget.debit_paise)}</strong></div>
              </div>

              <div>
                <label className="block text-[11px] font-bold text-slate-700 mb-1">
                  Reason for Voiding <span className="text-red-500">*</span>
                </label>
                <textarea
                  rows={3}
                  value={voidReason}
                  onChange={(e) => setVoidReason(e.target.value)}
                  placeholder="e.g. Client cancelled order before dispatch."
                  className="w-full p-2.5 bg-slate-50 border border-slate-300 rounded text-xs focus:border-red-600 focus:outline-none"
                />
              </div>

              <div className="flex items-center justify-end space-x-2 pt-2 border-t border-slate-200">
                <button
                  type="button"
                  onClick={() => setVoidMemoTarget(null)}
                  className="px-4 py-1.5 border border-slate-300 rounded font-semibold text-slate-700 hover:bg-slate-100"
                >
                  Cancel
                </button>
                <button
                  type="button"
                  disabled={isVoiding || !voidReason.trim()}
                  onClick={handleExecuteVoidMemo}
                  className="px-4 py-1.5 bg-red-600 hover:bg-red-700 text-white rounded font-bold transition-colors disabled:opacity-50"
                >
                  {isVoiding ? 'Voiding...' : 'Confirm Void & Archive'}
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* MODAL 4: Share Statement via WhatsApp */}
      {showShareModal && selectedParty && (
        <div className="fixed inset-0 bg-slate-900/60 z-50 flex items-center justify-center p-4">
          <div className="bg-white rounded-lg border border-slate-300 shadow-2xl w-full max-w-md overflow-hidden">
            <div className="bg-emerald-600 text-white px-4 py-3 flex items-center justify-between">
              <div className="flex items-center space-x-2">
                <Share2 className="w-4 h-4 text-white" />
                <h3 className="font-bold text-sm">Share Party Statement</h3>
              </div>
              <button onClick={() => setShowShareModal(false)} className="text-white hover:opacity-75">
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="p-4 space-y-3">
              <div className="bg-slate-50 p-2.5 rounded border border-slate-200 text-xs space-y-1">
                <div>Party: <strong className="text-slate-900">{selectedParty.name}</strong></div>
                <div>Contact: <strong className="font-mono text-slate-900">{formatPartyPhoneList(selectedParty).join(', ') || 'None on file'}</strong></div>
                <div>Closing Balance: <strong className="font-mono text-amber-700">{formatINR(Math.abs(closingBalance))} {closingBalance >= 0 ? 'Dr' : 'Cr'}</strong></div>
              </div>

              <div className="bg-slate-100 p-2.5 rounded font-mono text-[11px] text-slate-700 whitespace-pre-wrap leading-tight max-h-40 overflow-y-auto">
                {`Dear ${selectedParty.name},\n\nPlease find your Account Statement Summary from ${activeStoreName}:\n\nPeriod: ${fromDate || 'Start'} to ${toDate || 'Today'}\nOpening Balance: ${formatINR(Math.abs(openingBalancePaise))} ${openingBalancePaise >= 0 ? 'Dr' : 'Cr'}\nPeriod Debits: ${formatINR(totalDebits)}\nPeriod Credits: ${formatINR(totalCredits)}\nNet Closing Balance: ${formatINR(Math.abs(closingBalance))} ${closingBalance >= 0 ? 'Dr' : 'Cr'}\n\nThank you,\n${activeStoreName}`}
              </div>

              <div className="flex justify-end space-x-2 pt-2 border-t border-slate-200">
                <button
                  type="button"
                  onClick={() => setShowShareModal(false)}
                  className="px-3 py-1.5 border border-slate-300 rounded font-semibold text-slate-700 hover:bg-slate-100"
                >
                  Close
                </button>
                {canDispatchWhatsApp && (
                  <button
                    type="button"
                    disabled={isSendingLedgerWhatsapp}
                    onClick={() => {
                      void handleDispatchLedgerWhatsApp();
                    }}
                    className="px-4 py-1.5 bg-emerald-600 hover:bg-emerald-700 disabled:opacity-50 text-white rounded font-bold flex items-center space-x-1.5 cursor-pointer"
                  >
                    <MessageCircle className="w-3.5 h-3.5" />
                    <span>{isSendingLedgerWhatsapp ? 'Uploading PDF...' : 'Send Statement PDF on WhatsApp'}</span>
                  </button>
                )}
              </div>
            </div>
          </div>
        </div>
      )}
      {/* MODAL 5: Multi-Number WhatsApp Selector */}
      <WhatsAppMultiNumberModal
        isOpen={showWaMultiModal && Boolean(selectedParty)}
        partyName={selectedParty?.name || 'Customer'}
        docLabel="Account Statement PDF"
        candidates={waMultiCandidates}
        onSendToPhone={(phone, existingSignedUrl) =>
          sendLedgerPdfToSpecificPhone(phone, existingSignedUrl)
        }
        onClose={() => setShowWaMultiModal(false)}
      />

      <MemoPinModal
        open={Boolean(partyToDelete)}
        action="delete"
        entityLabel={partyToDelete ? `Delete Party: ${partyToDelete.name}` : 'Delete Party'}
        storeId={activeStoreId}
        storedHash={activeStore?.memo_delete_pin_hash ?? null}
        isLegacyDeleteBcrypt={Boolean(activeStore?.is_legacy_delete_bcrypt)}
        onClose={() => setPartyToDelete(null)}
        onVerified={async () => {
          if (!partyToDelete) return;
          const res = await deletePartyAtomic(partyToDelete.id, activeStoreId);
          if (!res.success) {
            throw new Error(res.error || 'Could not delete party account. Check balances and permissions.');
          }
          const deletedId = partyToDelete.id;
          setPartyToDelete(null);
          const remaining = parties.filter((p) => p.id !== deletedId);
          await setPartiesState(remaining);
          if (selectedPartyId === deletedId) {
            setSelectedPartyId(remaining[0]?.id || '');
          }
          await syncAccountingState(queryClient, activeStoreId, {
            partyId: deletedId,
            scope: 'PARTY_DELETED',
          });
          setFlashMessage('✓ Party account removed cleanly.');
          setTimeout(() => setFlashMessage(null), 3500);
          await refreshMasterData();
        }}
      />
    </div>
  );
}

export default function CustomersPage() {
  return (
    <ModuleErrorBoundary moduleName="Parties & Ledgers">
      <Suspense fallback={<div className="p-6 text-sm text-[#475569]">Loading Parties...</div>}>
        <CustomersPageContent />
      </Suspense>
    </ModuleErrorBoundary>
  );
}
