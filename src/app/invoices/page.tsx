'use client';

import React, { useState, useEffect, useRef, useMemo, useCallback } from 'react';
import { useRouter, useSearchParams } from 'next/navigation';
import { useHotkeys } from 'react-hotkeys-hook';
import { useQueryClient } from '@tanstack/react-query';
import Decimal from 'decimal.js';
import { 
  FileText, 
  Search, 
  Filter, 
  Printer, 
  DollarSign, 
  AlertTriangle, 
  CheckCircle2, 
  Clock, 
  Phone, 
  Share2, 
  Trash2, 
  X, 
  Calendar, 
  ChevronRight, 
  Building2, 
  Layers, 
  RefreshCw, 
  ArrowUpDown,
  Lock,
  Tag,
  MessageCircle,
  Mail,
  Eye,
  ShieldAlert,
  ArrowRight,
  AlertCircle,
  Camera,
  ArrowRightLeft,
  ExternalLink,
  Pencil,
} from 'lucide-react';
import { supabase, isSupabaseConfigured } from '@/lib/supabase';
import { formatINR, toPaise, toRupees } from '@/lib/money';
import { formatUserError } from '@/lib/format-user-error';
import { INITIAL_MOCK_STORE } from '@/lib/mock-data';
import { syncAccountingState } from '@/lib/sync-accounting-state';
import { paymentPayloadSchema, formatZodError } from '@/lib/validators';
import { BillPrintData } from '@/lib/printer';
import {
  dispatchViaEmail,
  extractPartyPhoneNumbers,
  formatPartyPhoneList,
  resolvePartyDispatchContacts,
  type PartyPhoneCandidate,
} from '@/lib/dispatch-utils';
import { generateInvoicePdfBlob } from '@/lib/pdf-blob-generator';
import { sendDocumentOnWhatsApp } from '@/lib/whatsapp-share';
import {
  buildFollowupMessage,
  formatFollowupTimestamp,
  recordFollowupSent,
  sanitizeWhatsAppNumber,
} from '@/lib/followup-message';
import PakkaGSTInvoiceModal from '@/components/modals/PakkaGSTInvoiceModal';
import ScanBillModal from '@/components/ScanBillModal';
import WhatsAppMultiNumberModal from '@/components/modals/WhatsAppMultiNumberModal';
import {
  isValidUUID,
  isNetworkOfflineError,
  getAllOfflineInvoices,
  getCachedParties,
  getCachedProducts,
  cacheServerInvoicesForOffline,
  getCachedServerInvoicesForOffline,
  retrySyncOfflineInvoice,
  discardOfflineInvoice,
  repairAndRetryAllOfflineInvoices,
  discardAllFailedOfflineInvoices,
  applyOfflineMemoDelete,
} from '@/lib/offline-store';
import { useTenantConfig } from '@/context/TenantConfigContext';
import { useStaffRole } from '@/context/StaffRoleContext';
import OwnerPinModal from '@/components/modals/OwnerPinModal';
import MemoPinModal from '@/components/MemoPinModal';
import { setInMemoryMemoModifyUnlock } from '@/lib/memo-pin';
import { ModuleErrorBoundary } from '@/components/ModuleErrorBoundary';
import SkeletonLoader from '@/components/ui/SkeletonLoader';
import EmptyState from '@/components/ui/EmptyState';
import ActiveFilterChips, { FilterChipItem } from '@/components/ui/ActiveFilterChips';

export interface InvoiceItemRecord {
  id?: string;
  product_id?: string;
  variant_id?: string;
  size_id?: string;
  description: string;
  sku?: string;
  hsn_code?: string;
  uom_code: string;
  quantity_billed: number;
  unit_rate_paise: number;
  discount_type?: string;
  discount_value?: number;
  discount_amount_paise: number;
  taxable_value_paise: number;
  gst_rate: number;
  cgst_paise: number;
  sgst_paise: number;
  igst_paise: number;
  total_item_paise: number;
}

export interface BillPaymentAuditRecord {
  id: string;
  payment_number: string;
  payment_date: string;
  amount_paise: number;
  payment_mode: string;
  reference_number?: string;
  notes?: string;
  created_at: string;
}

export interface MasterInvoiceRecord {
  id: string;
  store_id: string;
  invoice_number: string;
  invoice_type: 'PAKKA_GST' | 'KACCHA_ESTIMATE';
  invoice_date: string;
  due_date?: string;
  party_id: string;
  party_name: string;
  party_display_name?: string;
  party_code?: string;
  party_phone?: string;
  party_whatsapp?: string;
  party_phones?: string[];
  party_phone_candidates?: PartyPhoneCandidate[];
  party_email?: string;
  party_followup_days?: number;
  party_credit_days?: number;
  computed_followup_date?: string;
  is_followup_due_today?: boolean;
  is_opening_bill?: boolean;
  last_followup_at?: string | null;
  last_followup_channel?: string | null;
  last_followup_note?: string | null;
  party_district?: string;
  party_area?: string;
  party_transport_name?: string;
  party_balance_paise?: number;
  subtotal_paise: number;
  discount_paise: number;
  taxable_paise: number;
  cgst_paise: number;
  sgst_paise: number;
  igst_paise: number;
  round_off_paise: number;
  total_paise: number;
  paid_amount_paise: number;
  balance_amount_paise: number;
  payment_status: 'UNPAID' | 'PARTIAL' | 'PAID';
  is_recovery_priority: boolean;
  recovery_followup_date?: string;
  recovery_remark?: string;
  recovery_flagged_at?: string;
  print_count: number;
  last_printed_at?: string;
  status: 'ACTIVE' | 'VOIDED' | 'CANCELLED';
  is_converted?: boolean;
  converted_invoice_id?: string | null;
  salesperson_id?: string;
  salesperson_name?: string;
  transporter_name?: string;
  transport_name?: string;
  packed_by?: string;
  lr_number?: string;
  vehicle_number?: string;
  freight_charges_paise?: number;
  packing_charges_paise?: number;
  created_by?: string;
  created_at: string;
  is_pending_sync?: boolean;
  sync_status?: 'PENDING' | 'SYNCED' | 'FAILED';
  sync_error?: string;
  invoice_items?: InvoiceItemRecord[];
  bill_payments?: BillPaymentAuditRecord[];
}

function getLocalISODate(d: Date = new Date()): string {
  const year = d.getFullYear();
  const month = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

function addDaysISO(isoDate: string, days: number): string {
  if (!isoDate) return getLocalISODate();
  const d = new Date(`${isoDate}T00:00:00Z`);
  if (Number.isNaN(d.getTime())) return isoDate;
  d.setUTCDate(d.getUTCDate() + Math.max(0, days));
  return d.toISOString().split('T')[0];
}

function mapRowToMasterInvoice(row: any, partyMap?: Map<string, any>): MasterInvoiceRecord {
  const embeddedParty = row.party;
  const cachedParty = partyMap && row.party_id ? partyMap.get(row.party_id) : null;
  const party = { ...(cachedParty || {}), ...(embeddedParty || {}) };
  const contacts = resolvePartyDispatchContacts(party);
  const followupDays = Number(party?.followup_days ?? 0);
  const invDate = row.invoice_date;
  const computedFollowup = addDaysISO(invDate, followupDays);
  const balPaise = Number(row.balance_amount_paise ?? row.balance_due_paise) || 0;
  const todayStr = getLocalISODate();

  const phoneList = formatPartyPhoneList(party);
  const phoneCandidates = extractPartyPhoneNumbers(party);

  return {
    id: row.id,
    store_id: row.store_id,
    invoice_number: row.invoice_number,
    invoice_type: row.invoice_type,
    invoice_date: invDate,
    due_date: row.due_date,
    party_id: row.party_id,
    party_name: party?.name || (row.party_id ? 'Party' : 'Counter Cash'),
    party_display_name: party?.display_name || undefined,
    party_code: party?.ac_code || party?.code,
    party_phone: contacts.whatsappNo || party?.phone,
    party_whatsapp: contacts.whatsappNo || undefined,
    party_phones: phoneList,
    party_phone_candidates: phoneCandidates,
    party_email: contacts.accountsEmail || undefined,
    party_followup_days: followupDays,
    party_credit_days: Number(party?.credit_limit_days ?? party?.credit_days ?? 30),
    computed_followup_date: computedFollowup,
    is_followup_due_today:
      balPaise > 0 &&
      (row.status || 'ACTIVE') === 'ACTIVE' &&
      !Boolean(row.is_converted) &&
      todayStr >= computedFollowup,
    last_followup_at: row.last_followup_at || party?.last_followup_at || null,
    last_followup_channel: row.last_followup_channel || party?.last_followup_channel || null,
    last_followup_note: row.last_followup_note || null,
    party_district: party?.main_area || party?.district_name,
    party_area: party?.area_name,
    party_transport_name: party?.transport_name || party?.logistics_details?.transporter_name || undefined,
    party_balance_paise: party?.current_balance_paise || 0,
    subtotal_paise: Number(row.subtotal_paise) || Number(row.total_paise) || 0,
    discount_paise: Number(row.discount_paise) || 0,
    taxable_paise: Number(row.taxable_paise) || Number(row.total_paise) || 0,
    cgst_paise: Number(row.cgst_paise) || 0,
    sgst_paise: Number(row.sgst_paise) || 0,
    igst_paise: Number(row.igst_paise) || 0,
    round_off_paise: Number(row.round_off_paise) || 0,
    total_paise: Number(row.total_paise) || 0,
    paid_amount_paise: Number(row.paid_amount_paise) || 0,
    balance_amount_paise: Number(row.balance_amount_paise) || 0,
    payment_status: row.payment_status || (row.balance_amount_paise <= 0 ? 'PAID' : row.paid_amount_paise > 0 ? 'PARTIAL' : 'UNPAID'),
    is_recovery_priority: Boolean(row.is_recovery_priority),
    recovery_followup_date: row.recovery_followup_date,
    recovery_remark: row.recovery_remark,
    recovery_flagged_at: row.recovery_flagged_at,
    print_count: Number(row.print_count) || 0,
    last_printed_at: row.last_printed_at,
    status: row.status || 'ACTIVE',
    is_converted: Boolean(row.is_converted),
    converted_invoice_id: row.converted_invoice_id || null,
    salesperson_id: row.salesperson_id || party?.salesperson_id || undefined,
    salesperson_name: row.salesperson_name || party?.salesperson_name || undefined,
    transporter_name: row.transport_name || row.transporter_name || party?.transport_name || undefined,
    transport_name: row.transport_name || row.transporter_name || party?.transport_name || undefined,
    packed_by: row.packed_by || undefined,
    lr_number: row.lr_number,
    vehicle_number: row.vehicle_number,
    freight_charges_paise: Number(row.freight_charges_paise) || 0,
    packing_charges_paise: Number(row.packing_charges_paise) || 0,
    created_by: row.created_by,
    created_at: row.created_at,
    is_pending_sync: false,
    sync_status: 'SYNCED',
    invoice_items: (row.invoice_items || []).map((it: any) => ({
      id: it.id,
      product_id: it.product_id,
      variant_id: it.variant_id || undefined,
      size_id: it.size_id || undefined,
      description: it.description || 'Item',
      sku: it.sku,
      hsn_code: it.hsn_code,
      uom_code: it.uom_code || 'PCS',
      quantity_billed: Number(it.quantity_billed) || 1,
      unit_rate_paise: Number(it.unit_rate_paise) || 0,
      discount_type: it.discount_type,
      discount_value: Number(it.discount_value) || 0,
      discount_amount_paise: Number(it.discount_amount_paise) || 0,
      taxable_value_paise: Number(it.taxable_value_paise) || 0,
      gst_rate: Number(it.gst_rate) || 0,
      cgst_paise: Number(it.cgst_paise) || 0,
      sgst_paise: Number(it.sgst_paise) || 0,
      igst_paise: Number(it.igst_paise) || 0,
      total_item_paise: Number(it.total_item_paise) || 0,
    })),
    bill_payments: (row.bill_payments || []).map((bp: any) => ({
      id: bp.id,
      payment_number: bp.payment_number,
      payment_date: bp.payment_date,
      amount_paise: Number(bp.amount_paise) || 0,
      payment_mode: bp.payment_mode,
      reference_number: bp.reference_number,
      notes: bp.notes,
      created_at: bp.created_at,
    })),
  };
}

function InvoicesPageContent() {
  const queryClient = useQueryClient();
  const router = useRouter();
  const searchParams = useSearchParams();
  const { isReadOnlyLicense, activeStore } = useTenantConfig();
  const { activeStaff, hasPermission, canUsePaymentMode } = useStaffRole();
  const [showOwnerPinModal, setShowOwnerPinModal] = useState(false);
  const [pendingPinAction, setPendingPinAction] = useState<{
    reason: string;
    actionType?: string;
    referenceId?: string;
    callback: () => void;
  } | null>(null);

  // Primary Data State
  const [invoices, setInvoices] = useState<MasterInvoiceRecord[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [selectedIndex, setSelectedIndex] = useState<number>(0);

  // Filters & Tabs
  const [docScope, setDocScope] = useState<'ALL' | 'PAKKA_GST' | 'KACCHA_ESTIMATE'>('ALL');
  const [paymentStatusFilter, setPaymentStatusFilter] = useState<'ALL' | 'UNPAID' | 'PARTIAL' | 'UNPAID_OR_PARTIAL' | 'PAID' | 'OVERDUE'>('ALL');
  const [isRecoveryQueue, setIsRecoveryQueue] = useState<boolean>(() => {
    return searchParams.get('recovery') === 'true';
  });
  const [isFollowupQueue, setIsFollowupQueue] = useState<boolean>(() => {
    return searchParams.get('followup') === 'true';
  });
  const [followupOpeningBills, setFollowupOpeningBills] = useState<MasterInvoiceRecord[]>([]);
  const [searchQuery, setSearchQuery] = useState('');
  const [datePreset, setDatePreset] = useState<'ALL' | 'TODAY' | '7D' | '30D' | 'FY'>('30D');
  const [fromDate, setFromDate] = useState<string>(() => {
    const d = new Date();
    d.setDate(d.getDate() - 30);
    return getLocalISODate(d);
  });
  const [toDate, setToDate] = useState<string>(() => getLocalISODate());

  // Flash Notification
  const [flashNotice, setFlashNotice] = useState<{ message: string; type: 'success' | 'error' | 'warning' } | null>(null);

  // Modal / Drawer States
  const [detailInvoice, setDetailInvoice] = useState<MasterInvoiceRecord | null>(null);
  const [printData, setPrintData] = useState<BillPrintData | null>(null);
  const [printInvoiceMeta, setPrintInvoiceMeta] = useState<{ storeId: string; partyId: string; invoiceId: string } | null>(null);
  const [showDuplicatePrompt, setShowDuplicatePrompt] = useState<{ invoice: MasterInvoiceRecord } | null>(null);
  const [paymentModalInvoice, setPaymentModalInvoice] = useState<MasterInvoiceRecord | null>(null);
  const [recoveryModalInvoice, setRecoveryModalInvoice] = useState<MasterInvoiceRecord | null>(null);
  const [reminderModalInvoice, setReminderModalInvoice] = useState<MasterInvoiceRecord | null>(null);
  const [voidMemoModalInvoice, setVoidMemoModalInvoice] = useState<MasterInvoiceRecord | null>(null);
  const [memoPinPrompt, setMemoPinPrompt] = useState<{
    action: 'modify' | 'delete';
    invoice: MasterInvoiceRecord;
  } | null>(null);
  const [taxInvoiceBlockNotice, setTaxInvoiceBlockNotice] = useState<MasterInvoiceRecord | null>(null);
  const [showScanBillModal, setShowScanBillModal] = useState<boolean>(false);
  const [convertModalInvoice, setConvertModalInvoice] = useState<MasterInvoiceRecord | null>(null);
  const [convertPreviewState, setConvertPreviewState] = useState<{
    loading: boolean;
    isInterstate: boolean;
    subtotalPaise: number;
    cgstPaise: number;
    sgstPaise: number;
    igstPaise: number;
    totalTaxPaise: number;
    newTotalPaise: number;
    carriedPaidPaise: number;
    newBalancePaise: number;
    error: string | null;
    lines: Array<{
      description: string;
      qty: number;
      uom: string;
      taxablePaise: number;
      gstRate: number;
      taxPaise: number;
      lineTotalPaise: number;
    }>;
  } | null>(null);
  const [isConvertingMemo, setIsConvertingMemo] = useState(false);

  // Payment Form State
  const [payAmountRupees, setPayAmountRupees] = useState('');
  const [payMode, setPayMode] = useState<'CASH' | 'UPI' | 'BANK_TRANSFER' | 'CHEQUE'>('CASH');
  const [payDate, setPayDate] = useState(() => getLocalISODate());
  const [payReference, setPayReference] = useState('');
  const [payNotes, setPayNotes] = useState('');
  const [isSubmittingPayment, setIsSubmittingPayment] = useState(false);

  // Recovery Form State
  const [recoveryFollowupDate, setRecoveryFollowupDate] = useState('');
  const [recoveryRemark, setRecoveryRemark] = useState('');
  const [recoveryIsPriority, setRecoveryIsPriority] = useState(true);
  const [isSubmittingRecovery, setIsSubmittingRecovery] = useState(false);

  // Void Memo State
  const [voidReason, setVoidReason] = useState('');
  const [isSubmittingVoid, setIsSubmittingVoid] = useState(false);

  // Sync Error & Draft Recovery Modal State
  const [syncErrorModalInvoice, setSyncErrorModalInvoice] = useState<MasterInvoiceRecord | null>(null);
  const [isRetryingSync, setIsRetryingSync] = useState(false);
  const [isDiscardingDraft, setIsDiscardingDraft] = useState(false);
  const suppressSyncEventRef = useRef(false);
  const [reminderWhatsappInput, setReminderWhatsappInput] = useState('');
  const [isSavingReminderWhatsapp, setIsSavingReminderWhatsapp] = useState(false);

  const tableContainerRef = useRef<HTMLDivElement>(null);

  const showFlash = (message: string, type: 'success' | 'error' | 'warning' = 'success') => {
    setFlashNotice({ message, type });
    setTimeout(() => setFlashNotice(null), 4000);
  };

  // --------------------------------------------------------------------------
  // Data Fetching: Supabase Cloud + IndexedDB Offline Synchronization
  // --------------------------------------------------------------------------
  const fetchInvoices = useCallback(async () => {
    setIsLoading(true);
    try {
      let cloudInvoices: MasterInvoiceRecord[] = [];
      let partyMap = new Map<string, any>();
      try {
        const cachedParties = await getCachedParties();
        partyMap = new Map(cachedParties.map((p) => [p.id, p]));
        if (partyMap.size === 0 && isSupabaseConfigured() && supabase) {
          const { data: pData } = await supabase
            .from('parties')
            .select('id, name, code, phone, district_name, area_name, current_balance_paise')
            .eq('is_active', true);
          if (pData) {
            partyMap = new Map(pData.map((p: any) => [p.id, p]));
          }
        }
      } catch (cpErr) {
        console.warn('Could not read cached parties:', cpErr);
      }

      // 1. Fetch from Supabase if online & configured; otherwise load from IndexedDB cached_invoices
      const isOnlineNow = typeof navigator === 'undefined' ? true : navigator.onLine;
      let loadedCloudSuccessfully = false;
      if (isOnlineNow && isSupabaseConfigured() && supabase) {
        try {
          let query = supabase
            .from('invoices')
            .select(`
              *,
              party:parties(id, name, display_name, code, ac_code, phone, whatsapp_no, email, contacts_json, main_area, district_name, area_name, transport_name, state_code, salesperson_id, salesperson_name, followup_days, credit_days, credit_limit_days, last_followup_at, last_followup_channel, current_balance_paise),
              invoice_items(*),
              bill_payments(*)
            `)
            .order('invoice_date', { ascending: false })
            .order('created_at', { ascending: false });

          if (activeStore?.id) query = query.eq('store_id', activeStore.id);
          if (fromDate) query = query.gte('invoice_date', fromDate);
          if (toDate) query = query.lte('invoice_date', toDate);

          let openingQuery = supabase
            .from('party_opening_bills')
            .select('*, party:parties(id, name, code, ac_code, phone, whatsapp_no, email, contacts_json, main_area, district_name, area_name, followup_days, credit_days, credit_limit_days, last_followup_at, last_followup_channel, current_balance_paise)')
            .in('status', ['UNPAID', 'PARTIAL'])
            .order('bill_date', { ascending: true });
          if (activeStore?.id) openingQuery = openingQuery.eq('store_id', activeStore.id);

          const [invRes, openingRes] = await Promise.all([query, openingQuery]);

          const { data, error } = invRes;
          if (error) {
            if (!isNetworkOfflineError(error)) {
              console.warn('Primary query failed, trying resilient fallback without embedded party:', error);
              let fallbackQuery = supabase
                .from('invoices')
                .select('*, invoice_items(*), bill_payments(*)')
                .order('invoice_date', { ascending: false })
                .order('created_at', { ascending: false });
              if (activeStore?.id) fallbackQuery = fallbackQuery.eq('store_id', activeStore.id);
              if (fromDate) fallbackQuery = fallbackQuery.gte('invoice_date', fromDate);
              if (toDate) fallbackQuery = fallbackQuery.lte('invoice_date', toDate);
              const fbRes = await fallbackQuery;
              if (fbRes.error) {
                console.warn('Fallback query notice:', fbRes.error);
              } else {
                loadedCloudSuccessfully = true;
                const fbRows = fbRes.data || [];
                cloudInvoices = fbRows.map((row: any) => mapRowToMasterInvoice(row, partyMap));
                if (activeStore?.id && fbRows.length > 0) {
                  void cacheServerInvoicesForOffline(activeStore.id, fbRows);
                }
              }
            }
          } else {
            loadedCloudSuccessfully = true;
            const rows = data || [];
            cloudInvoices = rows.map((row: any) => mapRowToMasterInvoice(row, partyMap));
            if (activeStore?.id && rows.length > 0) {
              void cacheServerInvoicesForOffline(activeStore.id, rows);
            }
          }

          // Map open historical party_opening_bills for Today's Follow-Up Queue
          if (!openingRes.error && openingRes.data) {
            const todayStr = getLocalISODate();
            const mappedOpening: MasterInvoiceRecord[] = (openingRes.data as any[])
              .map((ob) => {
                const p = ob.party || partyMap.get(ob.party_id) || {};
                const contacts = resolvePartyDispatchContacts(p);
                const fDays = Number(p?.followup_days ?? 0);
                const computedFDate = addDaysISO(ob.bill_date, fDays);
                const totalP = Number(ob.original_amount_paise || 0);
                const paidP = Number(ob.paid_amount_paise || 0);
                const balP = Math.max(0, totalP - paidP);
                const mappedScope: 'PAKKA_GST' | 'KACCHA_ESTIMATE' =
                  ob.scope === 'MEMO' ? 'KACCHA_ESTIMATE' : 'PAKKA_GST';
                const mappedPayStatus: 'UNPAID' | 'PARTIAL' = paidP > 0 ? 'PARTIAL' : 'UNPAID';
                return {
                  id: ob.id,
                  store_id: ob.store_id,
                  invoice_number: ob.bill_no,
                  invoice_type: mappedScope,
                  invoice_date: ob.bill_date,
                  due_date: ob.due_date || ob.bill_date,
                  party_id: ob.party_id,
                  party_name: p?.name || 'Party',
                  party_display_name: p?.display_name || undefined,
                  party_code: p?.ac_code || p?.code,
                  party_phone: contacts.whatsappNo || p?.phone,
                  party_whatsapp: contacts.whatsappNo || undefined,
                  party_phones: formatPartyPhoneList(p),
                  party_phone_candidates: extractPartyPhoneNumbers(p),
                  party_email: contacts.accountsEmail || undefined,
                  party_followup_days: fDays,
                  party_credit_days: Number(p?.credit_limit_days ?? p?.credit_days ?? 30),
                  computed_followup_date: computedFDate,
                  is_followup_due_today: balP > 0 && todayStr >= computedFDate,
                  is_opening_bill: true,
                  last_followup_at: p?.last_followup_at || null,
                  last_followup_channel: p?.last_followup_channel || null,
                  party_district: p?.main_area || p?.district_name,
                  party_area: p?.area_name,
                  party_balance_paise: p?.current_balance_paise || 0,
                  subtotal_paise: totalP,
                  discount_paise: 0,
                  taxable_paise: totalP,
                  cgst_paise: 0,
                  sgst_paise: 0,
                  igst_paise: 0,
                  round_off_paise: 0,
                  total_paise: totalP,
                  paid_amount_paise: paidP,
                  balance_amount_paise: balP,
                  payment_status: mappedPayStatus,
                  is_recovery_priority: false,
                  print_count: 1,
                  status: 'ACTIVE' as const,
                  created_at: ob.created_at || new Date().toISOString(),
                };
              })
              .filter((r) => r.balance_amount_paise > 0);
            setFollowupOpeningBills(mappedOpening);
          } else {
            setFollowupOpeningBills([]);
          }
        } catch (dbErr: any) {
          console.warn('Supabase fetch notice:', dbErr);
          // Non-blocking warning so offline records still display cleanly
        }
      }

      if (!loadedCloudSuccessfully && activeStore?.id) {
        try {
          const cachedRows = await getCachedServerInvoicesForOffline(activeStore.id);
          const filteredCached = cachedRows.filter((r: any) => {
            const invDate = String(r?.invoice_date || '').slice(0, 10);
            if (fromDate && invDate && invDate < fromDate) return false;
            if (toDate && invDate && invDate > toDate) return false;
            return true;
          });
          cloudInvoices = filteredCached.map((row: any) => mapRowToMasterInvoice(row, partyMap));
        } catch (cacheErr) {
          console.warn('Could not read cached server invoices offline:', cacheErr);
        }
      }

      // 2. Fetch offline and pending invoices from IndexedDB (strictly scoped to active store)
      let offlineInvoices: MasterInvoiceRecord[] = [];
      try {
        const offlineRecords = await getAllOfflineInvoices(activeStore?.id || undefined);

        offlineInvoices = offlineRecords.map((off) => {
          const p = off.payload || {};
          const party = partyMap.get(p.party_id);
          const invDate = p.invoice_date || (off.created_at ? off.created_at.split('T')[0] : getLocalISODate());
          let totalPaise = Number(p.grand_total_paise ?? p.total_paise) || 0;
          if (totalPaise <= 0 && Array.isArray(p.items) && p.items.length > 0) {
            totalPaise = p.items.reduce((acc: number, it: any) => {
              const itemTotal = Number(it.total_item_paise ?? it.total_paise);
              if (!isNaN(itemTotal) && itemTotal > 0) return acc + itemTotal;
              const qty = Number(it.quantity_billed ?? it.quantity) || 1;
              const rate = Number(it.unit_rate_paise ?? it.rate_paise) || 0;
              return acc + new Decimal(qty).mul(rate).toDecimalPlaces(0, Decimal.ROUND_HALF_UP).toNumber();
            }, 0);
          }
          const isCredit = p.payment_mode === 'CREDIT';
          const rawPaid = Number(p.paid_amount_paise ?? (isCredit ? 0 : totalPaise));
          const paidPaise = Math.min(Math.max(0, rawPaid), totalPaise);
          const balPaise = Math.max(0, totalPaise - paidPaise);
          const paymentStatus = p.payment_status || (balPaise <= 0 ? 'PAID' : paidPaise > 0 ? 'PARTIAL' : 'UNPAID');

          const syncErrMsg = off.last_sync_error
            ? `${off.last_sync_error.code ? `[${off.last_sync_error.code}] ` : ''}${off.last_sync_error.message}`
            : (off.error_message || 'Sync failed');

          const rec: MasterInvoiceRecord = {
            id: off.local_id,
            store_id: p.store_id || INITIAL_MOCK_STORE.id,
            invoice_number: p.invoice_number || off.local_id,
            invoice_type: p.invoice_type || 'PAKKA_GST',
            invoice_date: invDate,
            due_date: p.due_date,
            party_id: p.party_id || 'counter-cash',
            party_name: p.party_name || party?.name || 'Counter Cash',
            party_code: party?.code,
            party_phone: p.party_phone || party?.phone,
            party_district: party?.district_name,
            party_area: party?.area_name,
            party_balance_paise: party?.current_balance_paise || 0,
            subtotal_paise: Number(p.subtotal_paise) || totalPaise,
            discount_paise: Number(p.discount_paise) || 0,
            taxable_paise: Number(p.taxable_paise) || totalPaise,
            cgst_paise: Number(p.cgst_paise) || 0,
            sgst_paise: Number(p.sgst_paise) || 0,
            igst_paise: Number(p.igst_paise) || 0,
            round_off_paise: Number(p.round_off_paise) || 0,
            total_paise: totalPaise,
            paid_amount_paise: paidPaise,
            balance_amount_paise: balPaise,
            payment_status: paymentStatus,
            is_recovery_priority: false,
            print_count: 1,
            status: 'ACTIVE',
            created_by: p.created_by,
            created_at: off.created_at || new Date().toISOString(),
            is_pending_sync: off.sync_status !== 'SYNCED',
            sync_status: off.sync_status,
            sync_error: syncErrMsg,
            invoice_items: (p.items || []).map((it: any) => ({
              description: it.product_name || it.description || 'Item',
              sku: it.sku,
              hsn_code: it.hsn_code,
              uom_code: it.uom_code || 'PCS',
              quantity_billed: Number(it.quantity_billed || it.quantity) || 1,
              unit_rate_paise: Number(it.unit_rate_paise) || 0,
              discount_amount_paise: Number(it.discount_amount_paise || it.discount_paise) || 0,
              taxable_value_paise: Number(it.taxable_value_paise || it.taxable_paise) || 0,
              gst_rate: Number(it.gst_rate) || 0,
              cgst_paise: Number(it.cgst_paise) || 0,
              sgst_paise: Number(it.sgst_paise) || 0,
              igst_paise: Number(it.igst_paise) || 0,
              total_item_paise: Number(it.total_item_paise || it.total_paise) || 0,
            })),
            bill_payments: [],
          };
          return rec;
        });
      } catch (offErr) {
        console.warn('Could not read offline invoices:', offErr);
      }

      // 3. Merge: Prioritize Cloud records, and append pending/failed offline records
      const cloudNumbers = new Set(cloudInvoices.map((inv) => inv.invoice_number));
      const pendingOffline = offlineInvoices.filter((inv) => !cloudNumbers.has(inv.invoice_number));

      // Filter offline records by date range if specified
      const filteredOffline = pendingOffline.filter((inv) => {
        if (fromDate && inv.invoice_date < fromDate) return false;
        if (toDate && inv.invoice_date > toDate) return false;
        return true;
      });

      const merged = [...filteredOffline, ...cloudInvoices].sort((a, b) => {
        const dateCmp = b.invoice_date.localeCompare(a.invoice_date);
        if (dateCmp !== 0) return dateCmp;
        return (b.created_at || '').localeCompare(a.created_at || '');
      });

      if (merged.length > 0) {
        setInvoices(merged);
      } else {
        setInvoices([]);
      }

      // URL IDOR defense: if ?id= or ?invoiceId= is supplied, only open if owned by active store; else show generic access denied message
      const requestedId = searchParams.get('invoiceId') || searchParams.get('id');
      if (requestedId) {
        const matched = merged.find((inv) => inv.id === requestedId);
        if (matched) {
          setDetailInvoice(matched);
        } else {
          showFlash('Record not found or access denied.', 'error');
        }
      }
    } catch (err: any) {
      console.warn('Error fetching master invoices:', err);
      setInvoices((prev) => {
        if (prev.length === 0) {
          showFlash(`Notice: Could not load bills: ${err.message}`, 'error');
        }
        return prev;
      });
    } finally {
      setIsLoading(false);
    }
  }, [activeStore?.id, fromDate, toDate, searchParams]);

  useEffect(() => {
    fetchInvoices();
  }, [fetchInvoices]);

  // Real-time synchronization event listeners
  useEffect(() => {
    const handleSync = () => {
      if (suppressSyncEventRef.current) return;
      fetchInvoices();
    };
    if (typeof window !== 'undefined') {
      window.addEventListener('mas-sync-updated', handleSync);
      window.addEventListener('mas-invoice-created', handleSync);
      window.addEventListener('mas-financial-invalidated', handleSync);
      return () => {
        window.removeEventListener('mas-sync-updated', handleSync);
        window.removeEventListener('mas-invoice-created', handleSync);
        window.removeEventListener('mas-financial-invalidated', handleSync);
      };
    }
  }, [fetchInvoices]);

  // Quick Period Presets using Local Calendar Dates (IST-Safe)
  const handleSelectPreset = (preset: 'ALL' | 'TODAY' | '7D' | '30D' | 'FY') => {
    setDatePreset(preset);
    const todayStr = getLocalISODate();
    setToDate(todayStr);

    if (preset === 'TODAY') {
      setFromDate(todayStr);
    } else if (preset === '7D') {
      const d = new Date();
      d.setDate(d.getDate() - 7);
      setFromDate(getLocalISODate(d));
    } else if (preset === '30D') {
      const d = new Date();
      d.setDate(d.getDate() - 30);
      setFromDate(getLocalISODate(d));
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

  // --------------------------------------------------------------------------
  // Filtered List & Metrics Computations via decimal.js
  // --------------------------------------------------------------------------
  const allCombinedBillsForQueue = useMemo(() => {
    const existingIds = new Set(invoices.map((i) => i.id));
    return [...invoices, ...followupOpeningBills.filter((ob) => !existingIds.has(ob.id))];
  }, [invoices, followupOpeningBills]);

  const followupTodayCount = useMemo(() => {
    return allCombinedBillsForQueue.filter((inv) => inv.is_followup_due_today).length;
  }, [allCombinedBillsForQueue]);

  const filteredInvoices = useMemo(() => {
    const baseList = isFollowupQueue ? allCombinedBillsForQueue : invoices;
    return baseList.filter((inv) => {
      // 0. Staff Permission Filter: If cannot view all bills, restrict to own bills
      if (!hasPermission('can_view_all_bills')) {
        const isOwn =
          !inv.created_by ||
          inv.created_by === activeStaff.username ||
          inv.created_by === activeStaff.name ||
          inv.created_by === activeStaff.id;
        if (!isOwn) return false;
      }

      // 1a. Today's Follow-Up Queue Isolation (TODAY >= Bill Date + party.followup_days)
      if (isFollowupQueue && !inv.is_followup_due_today) return false;

      // 1b. Recovery Queue Isolation
      if (isRecoveryQueue && !inv.is_recovery_priority) return false;

      // 2. Document Scope Filter
      if (docScope !== 'ALL' && inv.invoice_type !== docScope) return false;

      // 3. Payment Status Filter
      if (paymentStatusFilter !== 'ALL') {
        if (paymentStatusFilter === 'OVERDUE') {
          const isOverdue = inv.balance_amount_paise > 0 && inv.due_date && new Date(inv.due_date) < new Date();
          if (!isOverdue) return false;
        } else if (paymentStatusFilter === 'UNPAID_OR_PARTIAL') {
          if (inv.payment_status !== 'UNPAID' && inv.payment_status !== 'PARTIAL') return false;
        } else if (inv.payment_status !== paymentStatusFilter) {
          return false;
        }
      }

      // 4. Search Filter
      if (searchQuery.trim()) {
        const q = searchQuery.toLowerCase().trim();
        const numMatch = inv.invoice_number.toLowerCase().includes(q);
        const partyMatch = inv.party_name.toLowerCase().includes(q) || (inv.party_code && inv.party_code.toLowerCase().includes(q));
        const areaMatch = (inv.party_area && inv.party_area.toLowerCase().includes(q)) || (inv.party_district && inv.party_district.toLowerCase().includes(q));
        const phoneMatch = inv.party_phone && inv.party_phone.includes(q);
        if (!numMatch && !partyMatch && !areaMatch && !phoneMatch) return false;
      }

      return true;
    }).sort((a, b) => {
      if (isRecoveryQueue || isFollowupQueue) {
        if (a.computed_followup_date && b.computed_followup_date) {
          return a.computed_followup_date.localeCompare(b.computed_followup_date);
        }
        if (a.recovery_followup_date && b.recovery_followup_date) {
          return a.recovery_followup_date.localeCompare(b.recovery_followup_date);
        }
      }
      return b.invoice_date.localeCompare(a.invoice_date);
    });
  }, [invoices, allCombinedBillsForQueue, isFollowupQueue, isRecoveryQueue, docScope, paymentStatusFilter, searchQuery, activeStaff, hasPermission]);

  // Aggregate Metrics
  const metrics = useMemo(() => {
    let billed = new Decimal(0);
    let collected = new Decimal(0);
    let balance = new Decimal(0);
    let recoveryCount = 0;
    let recoveryPaise = new Decimal(0);
    let overdueCount = 0;
    let overduePaise = new Decimal(0);
    const today = new Date();

    for (const inv of filteredInvoices) {
      if (String(inv.status || 'ACTIVE').toUpperCase() === 'VOIDED' || (inv.invoice_type === 'KACCHA_ESTIMATE' && inv.is_converted)) {
        continue;
      }
      billed = billed.plus(inv.total_paise);
      collected = collected.plus(inv.paid_amount_paise);
      balance = balance.plus(inv.balance_amount_paise);

      if (inv.is_recovery_priority && inv.balance_amount_paise > 0) {
        recoveryCount++;
        recoveryPaise = recoveryPaise.plus(inv.balance_amount_paise);
      }

      if (inv.balance_amount_paise > 0 && inv.due_date && new Date(inv.due_date) < today) {
        overdueCount++;
        overduePaise = overduePaise.plus(inv.balance_amount_paise);
      }
    }

    return {
      totalBilledPaise: billed.toNumber(),
      totalCollectedPaise: collected.toNumber(),
      totalBalancePaise: balance.toNumber(),
      recoveryCount,
      recoveryPaise: recoveryPaise.toNumber(),
      overdueCount,
      overduePaise: overduePaise.toNumber(),
    };
  }, [filteredInvoices]);

  // Keep selected index in bounds
  useEffect(() => {
    if (selectedIndex >= filteredInvoices.length) {
      setSelectedIndex(Math.max(0, filteredInvoices.length - 1));
    }
  }, [filteredInvoices.length, selectedIndex]);

  // Scroll active row into view
  useEffect(() => {
    const activeEl = document.getElementById(`invoice-row-${selectedIndex}`);
    if (activeEl && tableContainerRef.current) {
      activeEl.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
    }
  }, [selectedIndex]);

  // Active highlighted invoice
  const currentInvoice = filteredInvoices[selectedIndex] || null;

  // --------------------------------------------------------------------------
  // Keyboard Action Matrix
  // --------------------------------------------------------------------------
  // F2 — Refresh Master Bill Register & Recovery Desk
  useHotkeys('f2', (e) => {
    e.preventDefault();
    fetchInvoices();
    showFlash('Refreshed bills from cloud & local storage', 'success');
  });

  useHotkeys('up', (e) => {
    e.preventDefault();
    setSelectedIndex((prev) => Math.max(0, prev - 1));
  }, { enableOnFormTags: false });

  useHotkeys('down', (e) => {
    e.preventDefault();
    setSelectedIndex((prev) => Math.min(filteredInvoices.length - 1, prev + 1));
  }, { enableOnFormTags: false });

  // Enter — Open Bill Detail Drawer
  useHotkeys('enter', (e) => {
    if (currentInvoice && !detailInvoice && !paymentModalInvoice && !recoveryModalInvoice && !reminderModalInvoice && !voidMemoModalInvoice && !taxInvoiceBlockNotice) {
      e.preventDefault();
      setDetailInvoice(currentInvoice);
    }
  }, { enableOnFormTags: false });

  // Ctrl+P — Print / Reprint with Duplicate copy handling
  useHotkeys('ctrl+p', (e) => {
    e.preventDefault();
    if (!currentInvoice) return;
    executePrintCheck(currentInvoice);
  }, { enableOnFormTags: false });

  // F6 — Log Part Payment
  useHotkeys('f6', (e) => {
    e.preventDefault();
    if (!currentInvoice) return;
    openPaymentModal(currentInvoice);
  }, { enableOnFormTags: false });

  // Alt+R — Mark for Recovery
  useHotkeys('alt+r', (e) => {
    e.preventDefault();
    if (!currentInvoice) return;
    openRecoveryModal(currentInvoice);
  }, { enableOnFormTags: false });

  // Alt+W — Send WhatsApp Reminder
  useHotkeys('alt+w', (e) => {
    e.preventDefault();
    if (!currentInvoice) return;
    setReminderModalInvoice(currentInvoice);
  }, { enableOnFormTags: false });

  // Alt+M — Send Email Reminder (Accounts Person Email)
  useHotkeys('alt+m', (e) => {
    e.preventDefault();
    if (!currentInvoice) return;
    handleSendEmailReminder(currentInvoice);
  }, { enableOnFormTags: false });

  // Alt+D — Delete / Void Bill
  useHotkeys('alt+d', (e) => {
    e.preventDefault();
    if (!currentInvoice) return;
    handleInitiateVoid(currentInvoice);
  }, { enableOnFormTags: false });

  // --------------------------------------------------------------------------
  // Action Handlers
  // --------------------------------------------------------------------------
  const executePrintCheck = async (inv: MasterInvoiceRecord) => {
    if (inv.print_count >= 1) {
      setShowDuplicatePrompt({ invoice: inv });
    } else {
      await recordAndOpenPrint(inv, false);
    }
  };

  const buildMasterInvoicePrintData = useCallback(
    (inv: MasterInvoiceRecord, opts?: { isDuplicate?: boolean; printCount?: number }): BillPrintData => {
      const isTax = inv.invoice_type === 'PAKKA_GST';
      const fallbackAddress = `${INITIAL_MOCK_STORE.address_line1}, ${INITIAL_MOCK_STORE.city}, ${INITIAL_MOCK_STORE.state} - ${INITIAL_MOCK_STORE.pincode}`;
      const lineItems =
        inv.invoice_items && inv.invoice_items.length > 0
          ? inv.invoice_items.map((it) => ({
              name: it.description,
              uom: it.uom_code || 'PCS',
              qty: it.quantity_billed,
              unitRatePaise: it.unit_rate_paise,
              discountPaise: it.discount_amount_paise,
              taxablePaise: it.taxable_value_paise,
              gstRate: isTax ? it.gst_rate : 0,
              totalPaise: it.total_item_paise,
              hsn: isTax ? it.hsn_code : undefined,
            }))
          : [
              {
                name: inv.is_opening_bill
                  ? `Opening Balance B/F (#${inv.invoice_number})`
                  : `${isTax ? 'Tax Invoice' : 'Estimate Memo'} #${inv.invoice_number}`,
                uom: 'PCS',
                qty: 1,
                unitRatePaise: inv.total_paise,
                discountPaise: 0,
                taxablePaise: isTax ? inv.taxable_paise : inv.total_paise,
                gstRate: 0,
                totalPaise: inv.total_paise,
              },
            ];

      const resolvedTransport =
        inv.transport_name || inv.transporter_name || inv.party_transport_name || undefined;
      const invoiceTimeStr = inv.created_at
        ? new Date(inv.created_at).toLocaleTimeString('en-IN', {
            hour: '2-digit',
            minute: '2-digit',
            hour12: true,
          })
        : undefined;

      return {
        invoiceNumber: inv.invoice_number,
        invoiceType: inv.invoice_type,
        invoiceDate: inv.invoice_date,
        invoiceTime: invoiceTimeStr,
        storeName: activeStore?.trade_name || activeStore?.name || INITIAL_MOCK_STORE.name,
        storeAddress: activeStore?.full_address || fallbackAddress,
        storePhone: activeStore?.phone || INITIAL_MOCK_STORE.phone,
        storeGstin: isTax ? activeStore?.gstin || INITIAL_MOCK_STORE.gstin : undefined,
        customerName: inv.party_name,
        customerPhone: inv.party_phone,
        customerWhatsapp: inv.party_whatsapp || inv.party_phone,
        customerPhones: inv.party_phones,
        customerArea: inv.party_area || inv.party_district,
        customerEmail: inv.party_email,
        isDuplicate: opts?.isDuplicate ?? false,
        printCount: opts?.printCount ?? inv.print_count,
        items: lineItems,
        subtotalPaise: inv.subtotal_paise,
        discountPaise: inv.discount_paise,
        packingChargesPaise: inv.packing_charges_paise || 0,
        freightChargesPaise: inv.freight_charges_paise || 0,
        taxablePaise: isTax ? inv.taxable_paise : 0,
        cgstPaise: isTax ? inv.cgst_paise : 0,
        sgstPaise: isTax ? inv.sgst_paise : 0,
        igstPaise: isTax ? inv.igst_paise : 0,
        roundOffPaise: 0,
        totalPaise: inv.total_paise,
        paymentMode: inv.payment_status === 'PAID' ? 'PAID' : 'CREDIT',
        paidPaise: inv.paid_amount_paise || 0,
        balanceDuePaise: inv.balance_amount_paise,
        transporterName: resolvedTransport,
        transportName: resolvedTransport,
        packedBy: inv.packed_by,
        lrNumber: inv.lr_number,
        vehicleNumber: inv.vehicle_number,
      };
    },
    [activeStore]
  );

  const recordAndOpenPrint = async (inv: MasterInvoiceRecord, isDuplicate: boolean) => {
    try {
      if (isSupabaseConfigured() && supabase) {
        await supabase.rpc('record_invoice_print_atomic', { p_invoice_id: inv.id });
      }

      // Update local invoice state
      setInvoices((prev) =>
        prev.map((item) =>
          item.id === inv.id
            ? { ...item, print_count: item.print_count + 1, last_printed_at: new Date().toISOString() }
            : item
        )
      );

      const printPayload = buildMasterInvoicePrintData(inv, {
        isDuplicate,
        printCount: inv.print_count + 1,
      });

      setShowDuplicatePrompt(null);
      setPrintInvoiceMeta({
        storeId: inv.store_id || activeStore?.id || INITIAL_MOCK_STORE.id,
        partyId: inv.party_id,
        invoiceId: inv.id,
      });
      setPrintData(printPayload);
    } catch (err: any) {
      showFlash(`Error preparing print: ${err.message}`, 'error');
    }
  };

  const openPaymentModal = (inv: MasterInvoiceRecord) => {
    if (isReadOnlyLicense) {
      showFlash('Organization license is suspended/expired. Operating in Read-Only Mode.', 'error');
      return;
    }
    if (inv.invoice_type === 'KACCHA_ESTIMATE' && inv.is_converted) {
      showFlash('This Estimate Memo has already been converted. Please log payments on the generated Tax Invoice.', 'warning');
      return;
    }
    if (!hasPermission('can_log_payments')) {
      showFlash('Permission denied: Your staff role is not authorized to log payments.', 'error');
      return;
    }
    if (inv.balance_amount_paise <= 0) {
      showFlash(`Bill #${inv.invoice_number} is already fully paid.`, 'warning');
      return;
    }
    setPaymentModalInvoice(inv);
    setPayAmountRupees(toRupees(inv.balance_amount_paise).toString());
    setPayMode('CASH');
    setPayDate(new Date().toISOString().split('T')[0]);
    setPayReference('');
    setPayNotes('');
  };

  const handleExecutePayment = async () => {
    if (isReadOnlyLicense) {
      showFlash('Organization license is suspended/expired. Operating in Read-Only Mode.', 'error');
      return;
    }
    if (!paymentModalInvoice) return;
    const amountPaise = toPaise(payAmountRupees);

    const parsedPay = paymentPayloadSchema.safeParse({
      invoice_id: paymentModalInvoice.id,
      amount_paise: amountPaise,
      payment_mode: payMode,
      payment_date: payDate,
    });
    if (!parsedPay.success) {
      showFlash(formatZodError(parsedPay.error), 'error');
      return;
    }
    if (amountPaise > paymentModalInvoice.balance_amount_paise) {
      showFlash(`Amount cannot exceed remaining balance of ${formatINR(paymentModalInvoice.balance_amount_paise)}.`, 'error');
      return;
    }

    setIsSubmittingPayment(true);
    try {
      if (isSupabaseConfigured() && supabase) {
        const { data, error } = await supabase.rpc('log_bill_payment_atomic', {
          p_invoice_id: paymentModalInvoice.id,
          p_amount_paise: amountPaise,
          p_payment_mode: payMode,
          p_payment_date: payDate,
          p_reference_number: payReference.trim() || null,
          p_notes: payNotes.trim() || null,
          p_user_id: null,
        });

        if (error) throw error;
      }

      // Optimistic update
      const newPaid = paymentModalInvoice.paid_amount_paise + amountPaise;
      const newBal = paymentModalInvoice.total_paise - newPaid;
      const newStatus = newBal <= 0 ? 'PAID' : 'PARTIAL';

      const auditEntry: BillPaymentAuditRecord = {
        id: `local-bp-${Date.now()}`,
        payment_number: `RCPT-${Date.now().toString().slice(-4)}`,
        payment_date: payDate,
        amount_paise: amountPaise,
        payment_mode: payMode,
        reference_number: payReference,
        notes: payNotes,
        created_at: new Date().toISOString(),
      };

      setInvoices((prev) =>
        prev.map((item) =>
          item.id === paymentModalInvoice.id
            ? {
                ...item,
                paid_amount_paise: newPaid,
                balance_amount_paise: newBal,
                payment_status: newStatus,
                bill_payments: [auditEntry, ...(item.bill_payments || [])],
              }
            : item
        )
      );

      showFlash(`✓ Payment of ${formatINR(amountPaise)} logged for #${paymentModalInvoice.invoice_number}`);
      const settledPartyId = paymentModalInvoice.party_id;
      setPaymentModalInvoice(null);
      await syncAccountingState(queryClient, activeStore?.id || INITIAL_MOCK_STORE.id, {
        partyId: settledPartyId,
        scope: 'PAYMENT',
      });
    } catch (err: any) {
      showFlash(`Payment logging failed: ${err.message}`, 'error');
    } finally {
      setIsSubmittingPayment(false);
    }
  };

  const openRecoveryModal = (inv: MasterInvoiceRecord) => {
    setRecoveryModalInvoice(inv);
    setRecoveryIsPriority(inv.is_recovery_priority ? !inv.is_recovery_priority : true);
    setRecoveryFollowupDate(
      inv.recovery_followup_date || new Date(Date.now() + 3 * 24 * 60 * 60 * 1000).toISOString().split('T')[0]
    );
    setRecoveryRemark(inv.recovery_remark || '');
  };

  const handleSaveRecovery = async () => {
    if (!recoveryModalInvoice) return;
    setIsSubmittingRecovery(true);
    try {
      if (isSupabaseConfigured() && supabase) {
        const { error } = await supabase.rpc('update_invoice_recovery_atomic', {
          p_invoice_id: recoveryModalInvoice.id,
          p_is_priority: recoveryIsPriority,
          p_followup_date: recoveryIsPriority ? recoveryFollowupDate : null,
          p_remark: recoveryIsPriority ? recoveryRemark.trim() : null,
        });

        if (error) throw error;
      }

      setInvoices((prev) =>
        prev.map((item) =>
          item.id === recoveryModalInvoice.id
            ? {
                ...item,
                is_recovery_priority: recoveryIsPriority,
                recovery_followup_date: recoveryIsPriority ? recoveryFollowupDate : undefined,
                recovery_remark: recoveryIsPriority ? recoveryRemark.trim() : undefined,
                recovery_flagged_at: recoveryIsPriority ? new Date().toISOString() : undefined,
              }
            : item
        )
      );

      showFlash(
        recoveryIsPriority
          ? `✓ Flagged #${recoveryModalInvoice.invoice_number} for collection recovery follow-up.`
          : `✓ Removed #${recoveryModalInvoice.invoice_number} from recovery queue.`
      );
      setRecoveryModalInvoice(null);
      await syncAccountingState(queryClient, recoveryModalInvoice.store_id || activeStore?.id || INITIAL_MOCK_STORE.id, {
        partyId: recoveryModalInvoice.party_id,
        scope: 'RECOVERY_UPDATED',
      });
    } catch (err: any) {
      showFlash(`Failed to update recovery flag: ${err.message}`, 'error');
    } finally {
      setIsSubmittingRecovery(false);
    }
  };

  const handleEditInvoiceClick = (inv: MasterInvoiceRecord) => {
    if (isReadOnlyLicense) {
      showFlash('Organization license is suspended/expired. Operating in Read-Only Mode.', 'error');
      return;
    }
    if (inv.is_converted) {
      showFlash('Converted Estimate Memos are read-only.', 'warning');
      return;
    }
    if (inv.invoice_type === 'KACCHA_ESTIMATE') {
      setMemoPinPrompt({ action: 'modify', invoice: inv });
      return;
    }
    setDetailInvoice(null);
    router.push(`/?edit=${encodeURIComponent(inv.id)}`);
  };

  const handleInitiateVoid = (inv: MasterInvoiceRecord) => {
    if (isReadOnlyLicense) {
      showFlash('Organization license is suspended/expired. Operating in Read-Only Mode.', 'error');
      return;
    }
    if (inv.invoice_type === 'PAKKA_GST') {
      setTaxInvoiceBlockNotice(inv);
      return;
    }
    if (inv.is_converted) {
      showFlash('Converted Estimate Memos cannot be voided independently. Issue a Credit Note against the converted Tax Invoice.', 'warning');
      return;
    }

    setMemoPinPrompt({ action: 'delete', invoice: inv });
  };

  const openConvertedTargetInvoice = async (memoInv: MasterInvoiceRecord) => {
    if (!memoInv.converted_invoice_id) return;
    const localMatch = invoices.find((i) => i.id === memoInv.converted_invoice_id);
    if (localMatch) {
      setDocScope('ALL');
      setDetailInvoice(localMatch);
      return;
    }
    if (isSupabaseConfigured() && supabase && (activeStore?.id || memoInv.store_id)) {
      try {
        const targetStoreId = activeStore?.id || memoInv.store_id;
        const { data, error } = await supabase
          .from('invoices')
          .select(`
            *,
            party:parties(id, name, display_name, code, ac_code, phone, whatsapp_no, email, contacts_json, main_area, district_name, area_name, transport_name, state_code, salesperson_id, salesperson_name, followup_days, credit_days, credit_limit_days, last_followup_at, last_followup_channel, current_balance_paise),
            invoice_items(*),
            bill_payments(*)
          `)
          .eq('store_id', targetStoreId)
          .eq('id', memoInv.converted_invoice_id)
          .maybeSingle();
        if (error) throw error;
        if (data) {
          const mapped = mapRowToMasterInvoice(data);
          setDocScope('ALL');
          setDetailInvoice(mapped);
          return;
        }
      } catch (err) {
        showFlash(formatUserError(err).message, 'error');
        return;
      }
    }
    showFlash('Converted Tax Invoice is outside the current date filter. Click ALL dates to view it.', 'warning');
  };

  const openConvertMemoModal = async (inv: MasterInvoiceRecord) => {
    if (isReadOnlyLicense) {
      showFlash('Organization license is suspended/expired. Operating in Read-Only Mode.', 'error');
      return;
    }
    if (inv.invoice_type !== 'KACCHA_ESTIMATE') {
      showFlash('Only Estimate Memos can be converted to Tax Invoices.', 'warning');
      return;
    }
    if (inv.status !== 'ACTIVE' || inv.is_converted) {
      showFlash('This Estimate Memo is already converted or voided.', 'warning');
      return;
    }
    if (inv.is_pending_sync || !isValidUUID(inv.id)) {
      showFlash('Please sync this Estimate Memo to the cloud before converting to a Tax Invoice.', 'warning');
      return;
    }
    if (!hasPermission('can_create_bills')) {
      showFlash('Permission denied: Your staff role cannot issue Tax Invoices.', 'error');
      return;
    }

    setConvertModalInvoice(inv);
    setConvertPreviewState({
      loading: true,
      isInterstate: false,
      subtotalPaise: inv.subtotal_paise || inv.total_paise,
      cgstPaise: 0,
      sgstPaise: 0,
      igstPaise: 0,
      totalTaxPaise: 0,
      newTotalPaise: inv.total_paise,
      carriedPaidPaise: inv.paid_amount_paise || 0,
      newBalancePaise: Math.max(0, inv.total_paise - (inv.paid_amount_paise || 0)),
      error: null,
      lines: [],
    });

    try {
      const targetStoreId = inv.store_id || activeStore?.id || INITIAL_MOCK_STORE.id;
      const [cachedProds, cachedParties] = await Promise.all([
        getCachedProducts(),
        getCachedParties(),
      ]);
      const prodById = new Map(cachedProds.map((p) => [p.id, p]));
      const variantGstById = new Map<string, number>();
      for (const p of cachedProds) {
        for (const v of p.variants || []) {
          variantGstById.set(v.id, Number(v.gst_rate ?? p.gst_rate ?? 0));
        }
        for (const s of p.sizes || []) {
          variantGstById.set(s.id, Number(s.gst_rate ?? p.gst_rate ?? 0));
        }
      }

      const matchedParty = cachedParties.find((p) => p.id === inv.party_id);
      const storeState = (activeStore?.state_code || '').trim().toUpperCase();
      const partyState = (matchedParty?.state_code || '').trim().toUpperCase();
      const isInterstate = Boolean(storeState && partyState && storeState !== partyState);

      let sumTaxable = new Decimal(0);
      let sumCgst = new Decimal(0);
      let sumSgst = new Decimal(0);
      let sumIgst = new Decimal(0);

      const previewLines = (inv.invoice_items || []).map((it) => {
        const prod = it.product_id ? prodById.get(it.product_id) : undefined;
        const resolvedGstRate = Number(
          (it.variant_id && variantGstById.get(it.variant_id)) ??
            (it.size_id && variantGstById.get(it.size_id)) ??
            prod?.gst_rate ??
            it.gst_rate ??
            0
        );
        const taxableVal = new Decimal(Math.max(0, Math.trunc(it.taxable_value_paise || it.total_item_paise || 0)));
        let lineCgst = new Decimal(0);
        let lineSgst = new Decimal(0);
        let lineIgst = new Decimal(0);

        if (resolvedGstRate > 0 && taxableVal.gt(0)) {
          if (isInterstate) {
            lineIgst = taxableVal.mul(resolvedGstRate).div(100).toDecimalPlaces(0, Decimal.ROUND_HALF_UP);
          } else {
            lineCgst = taxableVal.mul(resolvedGstRate).div(200).toDecimalPlaces(0, Decimal.ROUND_HALF_UP);
            lineSgst = lineCgst;
          }
        }

        const lineTax = lineCgst.plus(lineSgst).plus(lineIgst);
        sumTaxable = sumTaxable.plus(taxableVal);
        sumCgst = sumCgst.plus(lineCgst);
        sumSgst = sumSgst.plus(lineSgst);
        sumIgst = sumIgst.plus(lineIgst);

        return {
          description: it.description,
          qty: it.quantity_billed,
          uom: it.uom_code || 'PCS',
          taxablePaise: taxableVal.toNumber(),
          gstRate: resolvedGstRate,
          taxPaise: lineTax.toNumber(),
          lineTotalPaise: taxableVal.plus(lineTax).toNumber(),
        };
      });

      const totalTaxDec = sumCgst.plus(sumSgst).plus(sumIgst);
      const nonTaxAdditions = new Decimal(inv.packing_charges_paise || 0).plus(inv.freight_charges_paise || 0);
      const estTotal =
        sumTaxable.eq(0) && previewLines.length === 0
          ? new Decimal(inv.total_paise)
          : sumTaxable.plus(nonTaxAdditions).plus(totalTaxDec);
      const carriedPaid = new Decimal(Math.max(0, inv.paid_amount_paise || 0));
      const newBal = Decimal.max(0, estTotal.minus(carriedPaid));

      setConvertPreviewState({
        loading: false,
        isInterstate,
        subtotalPaise: sumTaxable.toNumber() || inv.total_paise,
        cgstPaise: sumCgst.toNumber(),
        sgstPaise: sumSgst.toNumber(),
        igstPaise: sumIgst.toNumber(),
        totalTaxPaise: totalTaxDec.toNumber(),
        newTotalPaise: estTotal.toNumber(),
        carriedPaidPaise: carriedPaid.toNumber(),
        newBalancePaise: newBal.toNumber(),
        error: null,
        lines: previewLines,
      });
    } catch (err) {
      setConvertPreviewState((prev) =>
        prev
          ? { ...prev, loading: false, error: formatUserError(err).message }
          : null
      );
    }
  };

  const handleExecuteConvertMemo = async () => {
    if (!convertModalInvoice || isConvertingMemo) return;
    if (isReadOnlyLicense) {
      showFlash('Organization license is suspended/expired. Operating in Read-Only Mode.', 'error');
      return;
    }
    if (!isSupabaseConfigured() || !supabase) {
      showFlash('Supabase connection required to convert an Estimate Memo.', 'error');
      return;
    }

    setIsConvertingMemo(true);
    setConvertPreviewState((prev) => (prev ? { ...prev, error: null } : prev));
    try {
      const targetStoreId = convertModalInvoice.store_id || activeStore?.id || INITIAL_MOCK_STORE.id;
      const { data, error } = await supabase.rpc('convert_memo_to_tax_invoice_atomic', {
        p_store_id: targetStoreId,
        p_memo_id: convertModalInvoice.id,
      });
      if (error) throw error;

      const convResult = (data || {}) as {
        source_memo_id?: string;
        source_memo_number?: string;
        new_invoice_id?: string;
        new_invoice_number?: string;
      };

      await syncAccountingState(queryClient, targetStoreId, {
        partyId: convertModalInvoice.party_id,
        scope: 'INVOICE_SAVED',
      });
      await fetchInvoices();

      showFlash(
        `✓ Estimate Memo #${convResult.source_memo_number || convertModalInvoice.invoice_number} converted to Tax Invoice #${convResult.new_invoice_number || ''}`
      );
      setConvertModalInvoice(null);
      setConvertPreviewState(null);

      if (convResult.new_invoice_id && isSupabaseConfigured() && supabase) {
        const { data: newInvRow } = await supabase
          .from('invoices')
          .select(`
            *,
            party:parties(id, name, display_name, code, ac_code, phone, whatsapp_no, email, contacts_json, main_area, district_name, area_name, transport_name, state_code, salesperson_id, salesperson_name, followup_days, credit_days, credit_limit_days, last_followup_at, last_followup_channel, current_balance_paise),
            invoice_items(*),
            bill_payments(*)
          `)
          .eq('store_id', targetStoreId)
          .eq('id', convResult.new_invoice_id)
          .maybeSingle();
        if (newInvRow) {
          setDocScope('ALL');
          setDetailInvoice(mapRowToMasterInvoice(newInvRow));
        } else {
          setDetailInvoice(null);
        }
      } else {
        setDetailInvoice(null);
      }
    } catch (err) {
      const cleanMsg = formatUserError(err).message;
      setConvertPreviewState((prev) => (prev ? { ...prev, error: cleanMsg } : prev));
    } finally {
      setIsConvertingMemo(false);
    }
  };

  const handleExecuteVoidMemo = async () => {
    if (isReadOnlyLicense) {
      showFlash('Organization license is suspended/expired. Operating in Read-Only Mode.', 'error');
      return;
    }
    if (!voidMemoModalInvoice || !voidReason.trim()) {
      showFlash('Please enter a reason for voiding this Estimate Memo.', 'error');
      return;
    }

    setIsSubmittingVoid(true);
    try {
      if (isSupabaseConfigured() && supabase) {
        const { error } = await supabase.rpc('void_estimate_memo_atomic', {
          p_store_id: voidMemoModalInvoice.store_id || INITIAL_MOCK_STORE.id,
          p_invoice_id: voidMemoModalInvoice.id,
          p_user_id: null,
          p_reason: voidReason.trim(),
        });

        if (error) throw error;
      }

      setInvoices((prev) => prev.filter((item) => item.id !== voidMemoModalInvoice.id));
      showFlash(`✓ Estimate Memo #${voidMemoModalInvoice.invoice_number} voided and archived.`);
      const voidPartyId = voidMemoModalInvoice.party_id;
      const voidStoreId = voidMemoModalInvoice.store_id || activeStore?.id || INITIAL_MOCK_STORE.id;
      setVoidMemoModalInvoice(null);
      await syncAccountingState(queryClient, voidStoreId, { partyId: voidPartyId, scope: 'VOID_MEMO' });
    } catch (err: any) {
      showFlash(`Error voiding memo: ${err.message}`, 'error');
    } finally {
      setIsSubmittingVoid(false);
    }
  };

  const buildInvoiceFollowupPayload = useCallback(
    (inv: MasterInvoiceRecord) => {
      const storeName = activeStore?.name || INITIAL_MOCK_STORE.name;
      const partyBills = [...invoices, ...followupOpeningBills].filter(
        (b) => b.party_id === inv.party_id && b.balance_amount_paise > 0 && b.status === 'ACTIVE' && !b.is_converted
      );
      const uniqueBillsMap = new Map<string, MasterInvoiceRecord>();
      uniqueBillsMap.set(inv.id, inv);
      partyBills.forEach((b) => uniqueBillsMap.set(b.id, b));
      const allPending = Array.from(uniqueBillsMap.values());
      const todayMs = new Date(`${getLocalISODate()}T00:00:00Z`).getTime();

      const pendingBills = allPending.map((b) => {
        const refDate = b.due_date || b.computed_followup_date || b.invoice_date;
        const refMs = refDate ? new Date(`${refDate}T00:00:00Z`).getTime() : todayMs;
        const overdueDays = Number.isNaN(refMs) ? 0 : Math.max(0, Math.floor((todayMs - refMs) / 86400000));
        return {
          billNumber: b.invoice_number,
          billDate: b.invoice_date,
          docType: b.invoice_type,
          totalPaise: b.total_paise,
          balanceDuePaise: b.balance_amount_paise,
          overdueDays,
        };
      });

      const totalBalanceDuePaise = allPending.reduce((acc, b) => acc + Math.max(0, b.balance_amount_paise || 0), 0);

      return {
        ...buildFollowupMessage({
          companyName: storeName,
          partyName: inv.party_name,
          totalBalanceDuePaise: Math.max(totalBalanceDuePaise, inv.balance_amount_paise),
          creditDays: inv.party_credit_days ?? 30,
          followupDays: inv.party_followup_days ?? 7,
          pendingBills,
          bankDetails: activeStore?.bank_details || null,
        }),
        invoiceIds: allPending
          .filter((b) => !b.is_opening_bill && /^[0-9a-f-]{36}$/i.test(b.id))
          .map((b) => b.id),
      };
    },
    [activeStore?.name, activeStore?.bank_details, invoices, followupOpeningBills]
  );

  const applyFollowupBadgeUpdate = useCallback(
    (partyId: string, followupAt: string, channel: 'WHATSAPP' | 'EMAIL') => {
      setInvoices((prev) =>
        prev.map((row) =>
          row.party_id === partyId ? { ...row, last_followup_at: followupAt, last_followup_channel: channel } : row
        )
      );
      setFollowupOpeningBills((prev) =>
        prev.map((row) =>
          row.party_id === partyId ? { ...row, last_followup_at: followupAt, last_followup_channel: channel } : row
        )
      );
      setReminderModalInvoice((prev) =>
        prev && prev.party_id === partyId
          ? { ...prev, last_followup_at: followupAt, last_followup_channel: channel }
          : prev
      );
    },
    []
  );

  const [waMultiModalState, setWaMultiModalState] = useState<{
    inv: MasterInvoiceRecord;
    candidates: PartyPhoneCandidate[];
  } | null>(null);

  const dispatchInvoicePdfToPhone = async (
    inv: MasterInvoiceRecord,
    cleanPhone: string,
    existingSignedUrl?: string | null
  ): Promise<{ ok: boolean; signedUrl?: string; error?: string; popupBlocked?: boolean }> => {
    const storeId = inv.store_id || activeStore?.id || INITIAL_MOCK_STORE.id;
    const storeName = activeStore?.trade_name || activeStore?.name || INITIAL_MOCK_STORE.name;
    const billPrintData = buildMasterInvoicePrintData(inv);
    const pdfBlob = generateInvoicePdfBlob(billPrintData, activeStore);
    const isUnpaid = inv.balance_amount_paise > 0;
    const followupPayload = isUnpaid ? buildInvoiceFollowupPayload(inv) : null;

    const summaryLines: string[] = [
      `Bill Date: ${inv.invoice_date}`,
      `Bill Total: ${formatINR(inv.total_paise)}`,
      isUnpaid
        ? `Balance Due: ${formatINR(inv.balance_amount_paise)}`
        : 'Payment Status: PAID',
    ];
    if (inv.due_date && isUnpaid) {
      summaryLines.push(`Due Date: ${inv.due_date}`);
    }

    showFlash(existingSignedUrl ? 'Opening WhatsApp...' : 'Generating & uploading PDF...');
    const res = await sendDocumentOnWhatsApp({
      storeId,
      storeName,
      phone: cleanPhone,
      partyId: inv.party_id,
      partyName: inv.party_name,
      docId: inv.id || inv.invoice_number,
      docNumber: inv.invoice_number,
      docType: inv.invoice_type,
      amountFormatted: formatINR(isUnpaid ? inv.balance_amount_paise : inv.total_paise),
      invoiceIds: followupPayload?.invoiceIds || (!inv.is_opening_bill && isValidUUID(inv.id) ? [inv.id] : []),
      summaryLines,
      pdfBlob,
      existingSignedUrl,
      queryClient,
      onProgress: (m) => showFlash(m),
    });

    if (!res.ok) {
      showFlash(res.error || 'Could not upload PDF or open WhatsApp.', 'error');
      return { ok: false, error: res.error };
    }

    applyFollowupBadgeUpdate(inv.party_id, res.followupAt || new Date().toISOString(), 'WHATSAPP');
    setReminderModalInvoice(null);
    if (res.popupBlocked) {
      showFlash('PDF uploaded! Use the Open WhatsApp / Copy PDF Link popup banner.', 'warning');
    } else {
      showFlash(`✓ Uploaded PDF & opened WhatsApp for ${inv.party_name} with 30-day link.`);
    }
    return {
      ok: true,
      signedUrl: res.signedUrl,
      popupBlocked: res.popupBlocked,
    };
  };

  const handleSendWhatsAppReminder = async (inv: MasterInvoiceRecord, overridePhone?: string) => {
    if (!overridePhone) {
      const candidates =
        inv.party_phone_candidates && inv.party_phone_candidates.length > 0
          ? inv.party_phone_candidates
          : extractPartyPhoneNumbers({
              whatsapp_no: inv.party_whatsapp,
              phone: inv.party_phone,
            });
      if (candidates.length === 0) {
        setReminderWhatsappInput('');
        setReminderModalInvoice(inv);
        showFlash('No WhatsApp number on file — enter it inside the reminder dialog to send.', 'warning');
        return;
      }
      if (candidates.length > 1) {
        setWaMultiModalState({ inv, candidates });
        return;
      }
      await dispatchInvoicePdfToPhone(inv, candidates[0].normalized);
      return;
    }

    const cleanPhone = sanitizeWhatsAppNumber(overridePhone);
    if (!cleanPhone) {
      setReminderWhatsappInput('');
      setReminderModalInvoice(inv);
      showFlash('No WhatsApp number on file — enter it inside the reminder dialog to send.', 'warning');
      return;
    }
    await dispatchInvoicePdfToPhone(inv, cleanPhone);
  };

  const handleSaveReminderWhatsappAndSend = async (inv: MasterInvoiceRecord) => {
    const digits = reminderWhatsappInput.replace(/\D+/g, '').replace(/^0+/, '');
    if (digits.length < 10) {
      showFlash('Enter a valid 10-digit WhatsApp mobile number.', 'error');
      return;
    }
    const storeId = inv.store_id || activeStore?.id || INITIAL_MOCK_STORE.id;
    setIsSavingReminderWhatsapp(true);
    try {
      if (isSupabaseConfigured() && supabase && inv.party_id) {
        await supabase
          .from('parties')
          .update({
            whatsapp_no: digits,
            phone: inv.party_phone || digits,
            updated_at: new Date().toISOString(),
          })
          .eq('id', inv.party_id)
          .eq('store_id', storeId);
      }
      setInvoices((prev) =>
        prev.map((row) =>
          row.party_id === inv.party_id
            ? { ...row, party_whatsapp: digits, party_phone: row.party_phone || digits }
            : row
        )
      );
      setFollowupOpeningBills((prev) =>
        prev.map((row) =>
          row.party_id === inv.party_id
            ? { ...row, party_whatsapp: digits, party_phone: row.party_phone || digits }
            : row
        )
      );
      await handleSendWhatsAppReminder({ ...inv, party_whatsapp: digits }, digits);
    } finally {
      setIsSavingReminderWhatsapp(false);
    }
  };

  const handleSendEmailReminder = async (inv: MasterInvoiceRecord) => {
    const { subject, body, invoiceIds } = buildInvoiceFollowupPayload(inv);
    const res = dispatchViaEmail(inv.party_email, subject, body);
    if (res.opened && inv.party_email) {
      const storeId = inv.store_id || activeStore?.id || INITIAL_MOCK_STORE.id;
      const logged = await recordFollowupSent({
        queryClient,
        storeId,
        partyId: inv.party_id,
        invoiceIds,
        channel: 'EMAIL',
      });
      applyFollowupBadgeUpdate(inv.party_id, logged.followupAt, 'EMAIL');
      setReminderModalInvoice(null);
      showFlash(`Opening Accounts email draft (${inv.party_email})...`);
    } else {
      showFlash('No Accounts/Contact Email on file — email summary copied to clipboard!', 'warning');
    }
  };

  // Sync Recovery Handlers
  const handleRetrySync = async (inv: MasterInvoiceRecord) => {
    setIsRetryingSync(true);
    try {
      const res = await retrySyncOfflineInvoice(inv.id);
      if (res.success) {
        const assignedLabel = res.server_invoice_number || inv.invoice_number;
        showFlash(`✓ Bill synced to cloud as #${assignedLabel}!`);
        setSyncErrorModalInvoice(null);
        await syncAccountingState(queryClient, inv.store_id || activeStore?.id || INITIAL_MOCK_STORE.id, {
          partyId: inv.party_id,
          scope: 'OFFLINE_SYNC_RECOVERED',
        });
        await fetchInvoices();
      } else {
        const errMsg = res.error || 'Sync retry failed. Please check error details.';
        showFlash(`Sync retry failed for #${inv.invoice_number}: ${errMsg}`, 'error');
        setSyncErrorModalInvoice((prev) =>
          prev && prev.id === inv.id ? { ...prev, sync_error: errMsg } : prev
        );
        await fetchInvoices();
      }
    } catch (err: any) {
      showFlash(`Retry failed: ${err.message}`, 'error');
    } finally {
      setIsRetryingSync(false);
    }
  };

  const handleDiscardDraft = async (inv: MasterInvoiceRecord) => {
    if (!window.confirm(`Are you sure you want to discard stuck draft #${inv.invoice_number}? This cannot be undone.`)) {
      return;
    }
    setIsDiscardingDraft(true);
    try {
      await discardOfflineInvoice(inv.id);
      showFlash(`Draft #${inv.invoice_number} discarded.`);
      setSyncErrorModalInvoice(null);
      await fetchInvoices();
    } catch (err: any) {
      showFlash(`Error discarding draft: ${err.message}`, 'error');
    } finally {
      setIsDiscardingDraft(false);
    }
  };

  const handleRetryAllFailed = async () => {
    setIsRetryingSync(true);
    suppressSyncEventRef.current = true;
    try {
      const storeId = activeStore?.id || INITIAL_MOCK_STORE.id;
      const res = await repairAndRetryAllOfflineInvoices(storeId);
      if (res.synced > 0) {
        await syncAccountingState(queryClient, storeId, {
          scope: 'OFFLINE_SYNC_RECOVERED',
        });
        const syncedNums = res.syncedInvoices?.map((s) => s.server_invoice_number).filter(Boolean).join(', ');
        showFlash(
          syncedNums
            ? `✓ Repaired & Synced ${res.synced} bill(s) to cloud (${syncedNums})!`
            : `✓ Repaired & Synced ${res.synced} offline bill(s) to cloud!`
        );
      }
      if (res.failed > 0) {
        showFlash(
          `⚠️ ${res.failed} bill(s) failed sync: ${res.errors.join(' | ')}`,
          res.synced > 0 ? 'warning' : 'error'
        );
      } else if (res.synced === 0) {
        showFlash('No pending or failed offline bills found for this store.', 'warning');
      }
      await fetchInvoices();
    } catch (err: any) {
      showFlash(`Sync failed: ${err.message}`, 'error');
    } finally {
      suppressSyncEventRef.current = false;
      setIsRetryingSync(false);
    }
  };

  const handleDiscardAllFailed = async () => {
    if (!window.confirm(`Discard all ${failedSyncCount} failed local draft bills for ${activeStore?.name || 'this store'}? This cannot be undone.`)) {
      return;
    }
    setIsRetryingSync(true);
    suppressSyncEventRef.current = true;
    try {
      const count = await discardAllFailedOfflineInvoices(activeStore?.id || INITIAL_MOCK_STORE.id);
      showFlash(`Cleared ${count} failed draft bill(s) for this store.`);
      await fetchInvoices();
    } catch (err: any) {
      showFlash(`Error clearing drafts: ${err.message}`, 'error');
    } finally {
      suppressSyncEventRef.current = false;
      setIsRetryingSync(false);
    }
  };

  const failedSyncCount = useMemo(() => invoices.filter((inv) => inv.sync_status === 'FAILED').length, [invoices]);

  // --------------------------------------------------------------------------
  // Render
  // --------------------------------------------------------------------------
  return (
    <div className="flex-1 flex flex-col bg-slate-50 text-slate-800 text-xs overflow-hidden select-none">
      {/* Flash Alert Banner */}
      {flashNotice && (
        <div
          className={`px-4 py-2 text-xs font-semibold flex items-start justify-between gap-3 border-b max-h-28 overflow-y-auto ${
            flashNotice.type === 'error'
              ? 'bg-red-600 text-white border-red-700'
              : flashNotice.type === 'warning'
              ? 'bg-amber-500 text-slate-900 border-amber-600'
              : 'bg-emerald-600 text-white border-emerald-700'
          }`}
        >
          <div className="flex-1 min-w-0 leading-snug break-words">
            {flashNotice.message}
          </div>
          <div className="flex items-center gap-2 shrink-0">
            {failedSyncCount > 0 && flashNotice.type === 'error' && (
              <button
                type="button"
                onClick={handleDiscardAllFailed}
                disabled={isRetryingSync}
                className="px-2 py-0.5 rounded bg-white/20 hover:bg-white/30 text-white text-[11px] font-bold cursor-pointer whitespace-nowrap"
              >
                Discard Stuck Drafts ({failedSyncCount})
              </button>
            )}
            <button onClick={() => setFlashNotice(null)} className="hover:opacity-75 cursor-pointer p-0.5">
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>
      )}

      {/* TOP HEADER, UNDERLINED TABS & FILTER STRIP */}
      <div className="bg-white border-b border-[#E2E8F0] px-4 pt-3 pb-0">
        <div className="flex flex-wrap items-center justify-between gap-3">
          {/* Title & Queue Action Buttons */}
          <div className="flex flex-wrap items-center gap-2.5 min-w-0">
            <div className="flex items-center space-x-2 min-w-0">
              <FileText className="w-5 h-5 text-[#2563EB] shrink-0" />
              <div className="min-w-0">
                <h1 className="text-[15px] font-semibold text-[#0F172A] leading-tight truncate">
                  Master Bill Register &amp; Recovery Desk
                </h1>
                <span className="text-[11px] text-[#475569] hidden sm:inline">
                  Audit repository of Tax Invoices, Estimate Memos, settlements &amp; follow-ups
                </span>
              </div>
            </div>

            {/* SCAN BILL / MEMO (AI VISION) */}
            <button
              type="button"
              disabled={isReadOnlyLicense}
              onClick={() => setShowScanBillModal(true)}
              className="min-h-[40px] lg:h-9 px-3 rounded-[6px] font-semibold text-xs flex items-center space-x-1.5 border border-[#E2E8F0] bg-white hover:bg-[#F1F5F9] text-[#0F172A] disabled:opacity-45 disabled:cursor-not-allowed transition-colors cursor-pointer"
              title={
                isReadOnlyLicense
                  ? 'Scan Bill / Memo disabled in Read-Only Support Mode or Restricted license'
                  : 'Scan handwritten memo or printed Tax Invoice photo with AI'
              }
            >
              <Camera className="w-3.5 h-3.5 text-[#2563EB]" />
              <span>Scan Bill / Memo</span>
            </button>

            {/* TODAY'S FOLLOW-UP QUEUE TOGGLE */}
            <button
              onClick={() => {
                const next = !isFollowupQueue;
                setIsFollowupQueue(next);
                if (next) setIsRecoveryQueue(false);
              }}
              className={`min-h-[40px] lg:h-9 px-3 rounded-[6px] font-semibold text-xs flex items-center space-x-1.5 border transition-colors cursor-pointer ${
                isFollowupQueue
                  ? 'bg-[#B45309] text-white border-[#B45309]'
                  : 'bg-[#FFFBEB] hover:bg-amber-100 text-[#B45309] border-amber-200'
              }`}
              title="Open bills where TODAY >= Bill Date + party follow-up days"
            >
              <Clock className="w-3.5 h-3.5" />
              <span>Follow-Up Queue ({followupTodayCount})</span>
            </button>

            {/* FAILED CLOUD SYNC RECOVERY BUTTONS */}
            {failedSyncCount > 0 && (
              <div className="flex items-center space-x-1.5">
                <button
                  type="button"
                  onClick={handleRetryAllFailed}
                  disabled={isRetryingSync}
                  className="min-h-[40px] lg:h-9 px-3 rounded-[6px] font-semibold text-xs flex items-center space-x-1.5 bg-[#B91C1C] hover:bg-red-800 text-white cursor-pointer"
                  title="Click to repair payment math and retry syncing all failed bills to Supabase cloud"
                >
                  <AlertCircle className={`w-3.5 h-3.5 ${isRetryingSync ? 'animate-spin' : ''}`} />
                  <span>{isRetryingSync ? 'Syncing...' : `Sync Failed (${failedSyncCount})`}</span>
                </button>
                <button
                  type="button"
                  onClick={handleDiscardAllFailed}
                  disabled={isRetryingSync}
                  className="min-h-[40px] lg:h-9 px-2.5 rounded-[6px] font-semibold text-xs flex items-center space-x-1 bg-white hover:bg-[#F1F5F9] border border-[#E2E8F0] text-[#475569] cursor-pointer"
                  title="Discard all stuck failed drafts"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                  <span>Discard</span>
                </button>
              </div>
            )}
          </div>

          {/* Search, Period Presets & Date Pickers (Uniform 40px / 44px rounded-[6px]) */}
          <div className="flex flex-wrap items-center gap-2">
            <div className="relative w-56 sm:w-64">
              <Search className="w-3.5 h-3.5 text-[#94A3B8] absolute left-3 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Search Doc #, Party, Area..."
                className="w-full h-[44px] lg:h-10 pl-8 pr-3 bg-white border border-[#E2E8F0] rounded-[6px] text-[16px] lg:text-xs text-[#0F172A] mas-focus-ring"
              />
            </div>

            <div className="inline-flex rounded-[6px] border border-[#E2E8F0] overflow-hidden text-xs font-semibold bg-white">
              {(['TODAY', '7D', '30D', 'FY', 'ALL'] as const).map((preset) => (
                <button
                  key={preset}
                  onClick={() => handleSelectPreset(preset)}
                  className={`h-[44px] lg:h-10 px-2.5 border-r border-[#E2E8F0] last:border-r-0 transition-colors cursor-pointer ${
                    datePreset === preset ? 'bg-[#2563EB] text-white' : 'text-[#475569] hover:bg-[#F1F5F9]'
                  }`}
                >
                  {preset}
                </button>
              ))}
            </div>

            <div className="flex items-center space-x-1 font-mono text-xs">
              <input
                type="date"
                value={fromDate}
                onChange={(e) => {
                  setFromDate(e.target.value);
                  setDatePreset('ALL');
                }}
                className="h-[44px] lg:h-10 bg-white border border-[#E2E8F0] rounded-[6px] px-2 text-xs text-[#0F172A] mas-focus-ring"
              />
              <span className="text-[#94A3B8]">&rarr;</span>
              <input
                type="date"
                value={toDate}
                onChange={(e) => {
                  setToDate(e.target.value);
                  setDatePreset('ALL');
                }}
                className="h-[44px] lg:h-10 bg-white border border-[#E2E8F0] rounded-[6px] px-2 text-xs text-[#0F172A] mas-focus-ring"
              />
            </div>

            <button
              onClick={fetchInvoices}
              className="h-[44px] w-[44px] lg:h-10 lg:w-10 bg-white hover:bg-[#F1F5F9] border border-[#E2E8F0] rounded-[6px] text-[#475569] inline-flex items-center justify-center cursor-pointer"
              title="Refresh Register (F2)"
            >
              <RefreshCw className={`w-4 h-4 ${isLoading ? 'animate-spin text-[#2563EB]' : ''}`} />
            </button>
          </div>
        </div>

        {/* FLAT 5-PART FINANCIAL SUMMARY STRIP */}
        <div className="grid grid-cols-2 sm:grid-cols-5 gap-2.5 mt-3 pt-3 border-t border-[#E2E8F0] text-xs">
          <div className="bg-[#F8FAFC] px-3 py-2 rounded-[6px] border border-[#E2E8F0]">
            <div className="text-[11px] text-[#475569] font-semibold">Total Billed</div>
            <div className="font-mono font-bold text-sm text-[#0F172A] mt-0.5 tabular-nums">
              {formatINR(metrics.totalBilledPaise)}
            </div>
          </div>

          <div className="bg-[#F8FAFC] px-3 py-2 rounded-[6px] border border-[#E2E8F0]">
            <div className="text-[11px] text-[#475569] font-semibold">Total Collected</div>
            <div className="font-mono font-bold text-sm text-[#047857] mt-0.5 tabular-nums">
              {formatINR(metrics.totalCollectedPaise)}
            </div>
          </div>

          <div className="bg-[#F8FAFC] px-3 py-2 rounded-[6px] border border-[#E2E8F0]">
            <div className="text-[11px] text-[#475569] font-semibold">Balance Due</div>
            <div className="font-mono font-bold text-sm text-[#B45309] mt-0.5 tabular-nums">
              {formatINR(metrics.totalBalancePaise)}
            </div>
          </div>

          <div className={`px-3 py-2 rounded-[6px] border ${metrics.recoveryCount > 0 ? 'bg-[#FEF2F2] border-red-200' : 'bg-[#F8FAFC] border-[#E2E8F0]'}`}>
            <div className="text-[11px] text-[#B91C1C] font-semibold flex items-center justify-between">
              <span>Recovery Queue</span>
              <span className="font-mono font-bold">{metrics.recoveryCount}</span>
            </div>
            <div className="font-mono font-bold text-sm text-[#B91C1C] mt-0.5 tabular-nums">
              {formatINR(metrics.recoveryPaise)}
            </div>
          </div>

          <div className={`px-3 py-2 rounded-[6px] border ${metrics.overdueCount > 0 ? 'bg-[#FFFBEB] border-amber-200' : 'bg-[#F8FAFC] border-[#E2E8F0]'}`}>
            <div className="text-[11px] text-[#B45309] font-semibold flex items-center justify-between">
              <span>Overdue Bills</span>
              <span className="font-mono font-bold">{metrics.overdueCount}</span>
            </div>
            <div className="font-mono font-bold text-sm text-[#B45309] mt-0.5 tabular-nums">
              {formatINR(metrics.overduePaise)}
            </div>
          </div>
        </div>

        {/* CLEAN UNDERLINED TOP FILTER TABS */}
        <div className="flex flex-wrap items-center justify-between gap-3 mt-3 pt-1 border-t border-[#E2E8F0]">
          <div className="flex items-center gap-5 mas-scroll-x max-w-full">
            <button
              type="button"
              onClick={() => {
                setIsRecoveryQueue(false);
                setIsFollowupQueue(false);
                setDocScope('ALL');
                setPaymentStatusFilter('ALL');
              }}
              className={`min-h-[44px] lg:min-h-[40px] py-2 border-b-2 text-xs font-semibold whitespace-nowrap cursor-pointer shrink-0 transition-colors ${
                !isRecoveryQueue && docScope === 'ALL' && paymentStatusFilter === 'ALL'
                  ? 'border-[#2563EB] text-[#2563EB]'
                  : 'border-transparent text-[#475569] hover:text-[#0F172A]'
              }`}
            >
              All Bills
            </button>
            <button
              type="button"
              onClick={() => {
                setIsRecoveryQueue(false);
                setIsFollowupQueue(false);
                setDocScope('PAKKA_GST');
                setPaymentStatusFilter('ALL');
              }}
              className={`min-h-[44px] lg:min-h-[40px] py-2 border-b-2 text-xs font-semibold whitespace-nowrap cursor-pointer shrink-0 transition-colors ${
                !isRecoveryQueue && docScope === 'PAKKA_GST' && paymentStatusFilter === 'ALL'
                  ? 'border-[#2563EB] text-[#2563EB]'
                  : 'border-transparent text-[#475569] hover:text-[#0F172A]'
              }`}
            >
              Tax Invoices
            </button>
            <button
              type="button"
              onClick={() => {
                setIsRecoveryQueue(false);
                setIsFollowupQueue(false);
                setDocScope('KACCHA_ESTIMATE');
                setPaymentStatusFilter('ALL');
              }}
              className={`min-h-[44px] lg:min-h-[40px] py-2 border-b-2 text-xs font-semibold whitespace-nowrap cursor-pointer shrink-0 transition-colors ${
                !isRecoveryQueue && docScope === 'KACCHA_ESTIMATE' && paymentStatusFilter === 'ALL'
                  ? 'border-[#2563EB] text-[#2563EB]'
                  : 'border-transparent text-[#475569] hover:text-[#0F172A]'
              }`}
            >
              Estimate Memos
            </button>
            <button
              type="button"
              onClick={() => {
                setIsRecoveryQueue(false);
                setIsFollowupQueue(false);
                setDocScope('ALL');
                setPaymentStatusFilter('UNPAID_OR_PARTIAL');
              }}
              className={`min-h-[44px] lg:min-h-[40px] py-2 border-b-2 text-xs font-semibold whitespace-nowrap cursor-pointer shrink-0 transition-colors ${
                !isRecoveryQueue && paymentStatusFilter === 'UNPAID_OR_PARTIAL'
                  ? 'border-[#2563EB] text-[#2563EB]'
                  : 'border-transparent text-[#475569] hover:text-[#0F172A]'
              }`}
            >
              Unpaid / Partial
            </button>
            <button
              type="button"
              onClick={() => {
                setIsFollowupQueue(false);
                setIsRecoveryQueue(true);
                setDocScope('ALL');
                setPaymentStatusFilter('ALL');
              }}
              className={`min-h-[44px] lg:min-h-[40px] py-2 border-b-2 text-xs font-semibold whitespace-nowrap inline-flex items-center gap-1.5 cursor-pointer shrink-0 transition-colors ${
                isRecoveryQueue
                  ? 'border-[#2563EB] text-[#2563EB]'
                  : 'border-transparent text-[#475569] hover:text-[#0F172A]'
              }`}
            >
              <span>Recovery Queue</span>
              <span className="px-1.5 py-0.2 rounded text-[11px] font-mono tabular-nums bg-[#F1F5F9] text-[#475569]">
                {metrics.recoveryCount}
              </span>
            </button>
          </div>

          {/* Fine Status Refine Select */}
          <div className="pb-1.5 flex items-center gap-2">
            <label className="text-[11px] font-semibold text-[#475569]">Status:</label>
            <select
              value={paymentStatusFilter}
              onChange={(e) => setPaymentStatusFilter(e.target.value as any)}
              className="h-9 px-2.5 bg-white border border-[#E2E8F0] rounded-[6px] text-xs font-semibold text-[#0F172A] cursor-pointer mas-focus-ring"
            >
              <option value="ALL">All Statuses</option>
              <option value="UNPAID_OR_PARTIAL">Unpaid / Partial</option>
              <option value="UNPAID">Unpaid Only</option>
              <option value="PARTIAL">Partial Only</option>
              <option value="PAID">Paid Only</option>
              <option value="OVERDUE">Overdue Only</option>
            </select>
          </div>
        </div>
      </div>

      {/* FLAT KEYBOARD SHORTCUTS HINT STRIP */}
      <div className="hidden md:flex bg-[#F8FAFC] text-[#475569] px-4 py-1.5 flex-wrap items-center justify-between text-[11px] font-mono border-b border-[#E2E8F0]">
        <div className="flex items-center flex-wrap gap-x-3 gap-y-1">
          <span><kbd className="bg-white border border-[#E2E8F0] px-1.5 py-0.2 rounded text-[#0F172A] font-semibold">F2</kbd> Refresh</span>
          <span><kbd className="bg-white border border-[#E2E8F0] px-1.5 py-0.2 rounded text-[#0F172A] font-semibold">&uarr;/&darr;</kbd> Navigate</span>
          <span><kbd className="bg-white border border-[#E2E8F0] px-1.5 py-0.2 rounded text-[#0F172A] font-semibold">Enter</kbd> Open Bill</span>
          <span><kbd className="bg-white border border-[#E2E8F0] px-1.5 py-0.2 rounded text-[#0F172A] font-semibold">Ctrl+P</kbd> Print</span>
          <span><kbd className="bg-white border border-[#E2E8F0] px-1.5 py-0.2 rounded text-[#0F172A] font-semibold">F6</kbd> Part Payment</span>
          <span><kbd className="bg-white border border-[#E2E8F0] px-1.5 py-0.2 rounded text-[#0F172A] font-semibold">Alt+R</kbd> Recovery</span>
          <span><kbd className="bg-white border border-[#E2E8F0] px-1.5 py-0.2 rounded text-[#0F172A] font-semibold">Alt+W</kbd> WhatsApp</span>
          <span><kbd className="bg-white border border-[#E2E8F0] px-1.5 py-0.2 rounded text-[#0F172A] font-semibold">Alt+M</kbd> Email</span>
          <span><kbd className="bg-white border border-[#E2E8F0] px-1.5 py-0.2 rounded text-[#0F172A] font-semibold">Alt+D</kbd> Void Memo</span>
        </div>
        <div className="text-[#475569] text-[11px] font-semibold">
          Showing {filteredInvoices.length} of {invoices.length} bills
        </div>
      </div>

      {/* ACTIVE FILTER INDICATOR CHIPS */}
      {(() => {
        const activeChips: FilterChipItem[] = [];
        if (docScope !== 'ALL') {
          activeChips.push({
            key: 'scope',
            label: 'Document',
            value: docScope === 'PAKKA_GST' ? 'Tax Invoices' : 'Estimate Memos',
            onRemove: () => setDocScope('ALL'),
          });
        }
        if (paymentStatusFilter !== 'ALL') {
          activeChips.push({
            key: 'status',
            label: 'Status',
            value: paymentStatusFilter === 'UNPAID_OR_PARTIAL' ? 'Unpaid / Partial' : paymentStatusFilter,
            onRemove: () => setPaymentStatusFilter('ALL'),
          });
        }
        if (isRecoveryQueue) {
          activeChips.push({
            key: 'recovery',
            label: 'Queue',
            value: 'Recovery Desk',
            onRemove: () => setIsRecoveryQueue(false),
          });
        }
        if (isFollowupQueue) {
          activeChips.push({
            key: 'followup',
            label: 'Queue',
            value: 'Follow-Up Due',
            onRemove: () => setIsFollowupQueue(false),
          });
        }
        if (datePreset !== 'ALL' || fromDate || toDate) {
          activeChips.push({
            key: 'period',
            label: 'Period',
            value: datePreset !== 'ALL' ? datePreset : `${fromDate || 'Start'} → ${toDate || 'Today'}`,
            onRemove: () => handleSelectPreset('ALL'),
          });
        }
        if (searchQuery.trim()) {
          activeChips.push({
            key: 'search',
            label: 'Search',
            value: searchQuery.trim(),
            onRemove: () => setSearchQuery(''),
          });
        }
        const clearAll = () => {
          setDocScope('ALL');
          setPaymentStatusFilter('ALL');
          setIsRecoveryQueue(false);
          setIsFollowupQueue(false);
          setSearchQuery('');
          handleSelectPreset('ALL');
        };
        return (
          <ActiveFilterChips
            className="mx-3 sm:mx-4 mt-3"
            chips={activeChips}
            onClearAll={clearAll}
            summaryText={`${filteredInvoices.length} of ${invoices.length} bills`}
          />
        );
      })()}

      {/* MAIN DATA GRID (Desktop/Tablet >=768px Table + Mobile <768px Stacked Cards) */}
      <div ref={tableContainerRef} className="flex-1 overflow-y-auto bg-[#F8FAFC] md:bg-white p-3 md:p-0">
        {isLoading && invoices.length === 0 ? (
          <div className="p-4">
            <SkeletonLoader variant="table" rows={7} columns={8} />
          </div>
        ) : filteredInvoices.length === 0 ? (
          <div className="p-6">
            <EmptyState
              variant={
                docScope !== 'ALL' ||
                paymentStatusFilter !== 'ALL' ||
                isRecoveryQueue ||
                isFollowupQueue ||
                searchQuery.trim() ||
                datePreset !== 'ALL'
                  ? 'filtered'
                  : 'empty'
              }
              title={
                invoices.length === 0
                  ? 'No bills created yet'
                  : 'No results match your filter'
              }
              description={
                invoices.length === 0
                  ? 'Create your first Tax Invoice or Estimate Memo at the billing counter.'
                  : 'Clear active document, status, date, or search filters to view all bills.'
              }
              onClearFilters={() => {
                setDocScope('ALL');
                setPaymentStatusFilter('ALL');
                setIsRecoveryQueue(false);
                setIsFollowupQueue(false);
                setSearchQuery('');
                handleSelectPreset('ALL');
              }}
              actionLabel="Create Your First Bill"
              onAction={() => router.push('/')}
            />
          </div>
        ) : (
          <>
            {/* Desktop / Tablet Full-Bleed Hairline Table (>=768px) */}
            <div className="hidden md:block overflow-x-auto bg-white border-y border-[#E2E8F0]">
              <table className="w-full border-collapse text-left">
                <thead className="sticky top-0 bg-[#F8FAFC] border-b border-[#E2E8F0] text-[#475569] text-[12px] font-semibold select-none z-10">
                  <tr>
                    <th className="py-2.5 px-3 w-10 text-center">#</th>
                    <th className="py-2.5 px-3 w-24 xl:w-28">Date</th>
                    <th className="py-2.5 px-3 w-32 xl:w-36">Doc #</th>
                    <th className="py-2.5 px-3 w-28 xl:w-32">Type</th>
                    <th className="py-2.5 px-3 xl:px-4">Customer Name &amp; Route</th>
                    <th className="py-2.5 px-3 text-right w-28 tabular-nums">Bill Total (₹)</th>
                    <th className="py-2.5 px-3 text-right w-28 tabular-nums">Paid (₹)</th>
                    <th className="py-2.5 px-3 text-right w-28 tabular-nums">Balance (₹)</th>
                    <th className="py-2.5 px-3 text-center w-36">Payment / Progress</th>
                    <th className="py-2.5 px-3 text-center w-24">Print</th>
                    <th className="py-2.5 px-3 text-center w-28">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#E2E8F0] text-[13px] xl:text-[14px]">
                  {filteredInvoices.map((inv, idx) => {
                    const isActive = idx === selectedIndex;
                    const isOverdue = inv.balance_amount_paise > 0 && inv.due_date && new Date(inv.due_date) < new Date();
                    const paidPct =
                      inv.total_paise > 0
                        ? Math.min(100, Math.max(0, Math.round((inv.paid_amount_paise / inv.total_paise) * 100)))
                        : inv.payment_status === 'PAID'
                        ? 100
                        : 0;

                    return (
                      <tr
                        id={`invoice-row-${idx}`}
                        key={inv.id}
                        onClick={() => setSelectedIndex(idx)}
                        onDoubleClick={() => setDetailInvoice(inv)}
                        className={`h-[44px] transition-colors cursor-pointer select-none ${
                          isActive
                            ? 'bg-[#EFF6FF] border-l-2 border-[#2563EB] font-medium text-[#0F172A]'
                            : inv.is_recovery_priority
                            ? 'bg-[#FEF2F2]/40 hover:bg-[#F1F5F9]'
                            : 'hover:bg-[#F1F5F9] text-[#0F172A]'
                        }`}
                      >
                        <td className="py-1.5 px-3 text-center font-mono text-[#94A3B8] text-xs">{idx + 1}</td>
                        <td className="py-1.5 px-3 font-mono text-xs text-[#475569]">{inv.invoice_date}</td>
                        <td className="py-1.5 px-3 font-mono font-semibold text-xs xl:text-sm text-[#0F172A]">
                          <div className="flex items-center space-x-1.5 flex-wrap gap-y-1">
                            <span>{inv.invoice_number}</span>
                            {inv.status === 'VOIDED' && (
                              <span className="mas-pill-overdue px-1.5 py-0.2 text-[10px]">VOID</span>
                            )}
                            {inv.invoice_type === 'KACCHA_ESTIMATE' && inv.is_converted && (
                              <button
                                type="button"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  void openConvertedTargetInvoice(inv);
                                }}
                                className="px-2 py-0.5 rounded-full text-[10px] font-semibold bg-[#ECFDF5] border border-emerald-200 text-[#047857] hover:bg-emerald-100 inline-flex items-center gap-1 cursor-pointer"
                                title="Converted to Tax Invoice — Click to open generated Tax Invoice"
                              >
                                <span>Converted</span>
                                <ExternalLink className="w-2.5 h-2.5" />
                              </button>
                            )}
                            {inv.is_pending_sync && inv.sync_status === 'PENDING' && (
                              <span
                                className="mas-pill-partial px-1.5 py-0.2 text-[10px] inline-flex items-center gap-1"
                                title="Stored locally in IndexedDB, pending cloud sync"
                              >
                                Pending Sync
                              </span>
                            )}
                            {inv.sync_status === 'FAILED' && (
                              <button
                                type="button"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  setSyncErrorModalInvoice(inv);
                                }}
                                className="mas-pill-overdue px-1.5 py-0.2 text-[10px] inline-flex items-center gap-1 cursor-pointer"
                                title="Click to view error details, retry sync, or discard draft"
                              >
                                <AlertCircle className="w-3 h-3" />
                                <span>Sync Failed</span>
                              </button>
                            )}
                          </div>
                        </td>
                        <td className="py-1.5 px-3">
                          <span
                            className={`px-2 py-0.5 rounded text-[11px] font-semibold whitespace-nowrap ${
                              inv.invoice_type === 'PAKKA_GST'
                                ? 'bg-[#EFF6FF] text-[#2563EB] border border-[#DBEAFE]'
                                : 'bg-[#F8FAFC] text-[#475569] border border-[#E2E8F0]'
                            }`}
                          >
                            {inv.invoice_type === 'PAKKA_GST' ? 'Tax Invoice' : 'Estimate Memo'}
                          </span>
                        </td>
                        <td className="py-1.5 px-3 xl:px-4">
                          <div className="font-semibold text-[#0F172A] flex items-center space-x-1.5">
                            <span className="truncate max-w-[200px] xl:max-w-[260px]">{inv.party_name}</span>
                            {inv.party_code && (
                              <span className="text-[11px] font-mono text-[#475569]">({inv.party_code})</span>
                            )}
                          </div>
                          <div className="text-[11px] text-[#475569] space-x-1.5 flex items-center">
                            {inv.party_district && (
                              <span className="text-[#2563EB] font-medium">{inv.party_district}</span>
                            )}
                            {inv.party_area && <span>&bull; {inv.party_area}</span>}
                            {inv.party_phone && <span>&bull; {inv.party_phone}</span>}
                          </div>
                        </td>
                        <td className="py-1.5 px-3 num-align font-semibold text-[#0F172A]">
                          {formatINR(inv.total_paise)}
                        </td>
                        <td className="py-1.5 px-3 num-align font-semibold text-[#047857]">
                          {inv.paid_amount_paise > 0 ? formatINR(inv.paid_amount_paise) : '-'}
                        </td>
                        <td className="py-1.5 px-3 num-align font-semibold">
                          <span className={inv.balance_amount_paise > 0 ? 'text-[#B45309]' : 'text-[#94A3B8]'}>
                            {inv.balance_amount_paise > 0 ? formatINR(inv.balance_amount_paise) : '0.00'}
                          </span>
                        </td>
                        <td className="py-1.5 px-3 text-center">
                          <div className="flex flex-col items-center gap-1">
                            <div className="flex items-center space-x-1">
                              <span
                                className={`px-2 py-0.5 text-[11px] ${
                                  inv.payment_status === 'PAID'
                                    ? 'mas-pill-paid'
                                    : inv.payment_status === 'PARTIAL'
                                    ? 'mas-pill-partial'
                                    : isOverdue
                                    ? 'mas-pill-overdue'
                                    : 'bg-[#F1F5F9] text-[#475569] rounded-full font-semibold'
                                }`}
                              >
                                {inv.payment_status}
                              </span>
                              {isOverdue && (
                                <span className="mas-pill-overdue px-1.5 py-0.5 text-[10px]">
                                  OVERDUE
                                </span>
                              )}
                            </div>

                            {/* Subtle Inline Payment Progress Bar */}
                            <div
                              className="w-24 h-1 bg-[#E2E8F0] rounded-full overflow-hidden"
                              title={`${paidPct}% collected`}
                            >
                              <div
                                className={`h-full transition-all duration-150 ${
                                  inv.payment_status === 'PAID'
                                    ? 'bg-[#047857]'
                                    : inv.payment_status === 'PARTIAL'
                                    ? 'bg-[#2563EB]'
                                    : 'bg-[#CBD5E1]'
                                }`}
                                style={{ width: `${paidPct}%` }}
                              />
                            </div>

                            {inv.is_followup_due_today && (
                              <span
                                className="mas-pill-partial px-1.5 py-0.2 text-[10px]"
                                title={`Follow-Up Scheduled: ${inv.computed_followup_date}`}
                              >
                                FOLLOW-UP {inv.is_opening_bill ? '(OPENING)' : ''}
                              </span>
                            )}

                            {inv.last_followup_at && (
                              <span
                                className="px-1.5 py-0.5 rounded-full bg-[#EFF6FF] border border-[#DBEAFE] text-[#1D4ED8] text-[10px] font-medium"
                                title={inv.last_followup_note || undefined}
                              >
                                Followed up via {inv.last_followup_channel === 'EMAIL' ? 'Email' : 'WhatsApp'} &bull;{' '}
                                {formatFollowupTimestamp(inv.last_followup_at)}
                              </span>
                            )}

                            {inv.is_recovery_priority && (
                              <span
                                className="mas-pill-overdue px-1.5 py-0.2 text-[10px] inline-flex items-center gap-1 cursor-pointer"
                                title={`Follow-Up: ${inv.recovery_followup_date || 'N/A'}${inv.recovery_remark ? ` — ${inv.recovery_remark}` : ''}`}
                                onClick={(e) => {
                                  e.stopPropagation();
                                  openRecoveryModal(inv);
                                }}
                              >
                                <AlertTriangle className="w-3 h-3" />
                                <span>RECOVERY</span>
                              </span>
                            )}
                          </div>
                        </td>
                        <td className="py-2 px-3 text-center">
                          <span
                            className={`px-2 py-0.5 rounded-full text-[11px] font-semibold ${
                              inv.print_count >= 1
                                ? 'bg-slate-100 text-[#475569]'
                                : 'mas-pill-partial'
                            }`}
                          >
                            {inv.print_count >= 1 ? `Printed (${inv.print_count})` : 'Not Printed'}
                          </span>
                        </td>
                        <td className="py-2 px-3 text-center">
                          <div className="flex items-center justify-center gap-1">
                            <button
                              onClick={(e) => {
                                e.stopPropagation();
                                setDetailInvoice(inv);
                              }}
                              className="min-h-[44px] min-w-[44px] lg:min-h-[32px] lg:min-w-[32px] inline-flex items-center justify-center hover:bg-slate-100 rounded-lg text-[#475569] cursor-pointer"
                              title="View Bill Details (Enter)"
                            >
                              <Eye className="w-4 h-4" />
                            </button>
                            <button
                              onClick={(e) => {
                                e.stopPropagation();
                                executePrintCheck(inv);
                              }}
                              className="min-h-[44px] min-w-[44px] lg:min-h-[32px] lg:min-w-[32px] inline-flex items-center justify-center hover:bg-slate-100 rounded-lg text-[#1E40AF] cursor-pointer"
                              title="Print / Reprint (Ctrl+P)"
                            >
                              <Printer className="w-4 h-4" />
                            </button>
                            {inv.status === 'ACTIVE' && !inv.is_converted && !inv.is_pending_sync && (
                              <button
                                type="button"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  handleEditInvoiceClick(inv);
                                }}
                                className="min-h-[44px] lg:min-h-[32px] px-2 inline-flex items-center justify-center gap-1 bg-white hover:bg-[#EFF6FF] border border-blue-200 rounded-[6px] text-[#1D4ED8] text-[11px] font-semibold cursor-pointer whitespace-nowrap"
                                title="Edit / Modify saved bill in Billing"
                              >
                                <Pencil className="w-3.5 h-3.5" />
                                <span className="hidden xl:inline">Edit</span>
                              </button>
                            )}
                            {inv.invoice_type === 'KACCHA_ESTIMATE' && !inv.is_converted && inv.status === 'ACTIVE' && !inv.is_pending_sync && (
                              <button
                                type="button"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  void openConvertMemoModal(inv);
                                }}
                                className="min-h-[44px] lg:min-h-[32px] px-2 inline-flex items-center justify-center gap-1 bg-[#EFF6FF] hover:bg-blue-100 border border-blue-200 rounded-[6px] text-[#1D4ED8] text-[11px] font-semibold cursor-pointer whitespace-nowrap"
                                title="Convert Estimate Memo to statutory Tax Invoice"
                              >
                                <ArrowRightLeft className="w-3.5 h-3.5" />
                                <span className="hidden xl:inline">Convert to Tax</span>
                              </button>
                            )}
                            {inv.sync_status === 'FAILED' && (
                              <button
                                onClick={(e) => {
                                  e.stopPropagation();
                                  handleRetrySync(inv);
                                }}
                                className="min-h-[44px] min-w-[44px] lg:min-h-[32px] lg:min-w-[32px] inline-flex items-center justify-center hover:bg-amber-100 rounded-lg text-[#B45309] cursor-pointer"
                                title="Retry Cloud Sync"
                              >
                                <RefreshCw className="w-4 h-4" />
                              </button>
                            )}
                            <button
                              onClick={(e) => {
                                e.stopPropagation();
                                void handleSendWhatsAppReminder(inv);
                              }}
                              className="min-h-[44px] min-w-[44px] lg:min-h-[32px] lg:min-w-[32px] inline-flex items-center justify-center hover:bg-[#ECFDF5] rounded-lg text-[#047857] cursor-pointer"
                              title="Send Bill PDF & Message via WhatsApp (Alt+W)"
                            >
                              <MessageCircle className="w-4 h-4" />
                            </button>
                            {inv.balance_amount_paise > 0 && (
                              <>
                                <button
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    handleSendEmailReminder(inv);
                                  }}
                                  className="min-h-[44px] min-w-[44px] lg:min-h-[32px] lg:min-w-[32px] hidden xl:inline-flex items-center justify-center hover:bg-indigo-50 rounded-lg text-indigo-700 cursor-pointer"
                                  title="Send Accounts Email Reminder (Alt+M)"
                                >
                                  <Mail className="w-4 h-4" />
                                </button>
                                <button
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    openPaymentModal(inv);
                                  }}
                                  className="min-h-[44px] min-w-[44px] lg:min-h-[32px] lg:min-w-[32px] inline-flex items-center justify-center hover:bg-[#ECFDF5] rounded-lg text-[#047857] cursor-pointer"
                                  title="Log Part Payment (F6)"
                                >
                                  <DollarSign className="w-4 h-4" />
                                </button>
                              </>
                            )}
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>

            {/* Mobile (<768px) Stacked Responsive Bill Cards */}
            <div className="md:hidden space-y-2.5">
              {filteredInvoices.map((inv) => {
                const isOverdue = inv.balance_amount_paise > 0 && inv.due_date && new Date(inv.due_date) < new Date();
                const statusClass =
                  inv.payment_status === 'PAID'
                    ? 'mas-pill-paid'
                    : isOverdue
                    ? 'mas-pill-overdue'
                    : inv.payment_status === 'PARTIAL'
                    ? 'mas-pill-partial'
                    : 'bg-slate-100 text-[#475569] rounded-full text-[12px] font-semibold';

                return (
                  <div
                    key={`mob-inv-${inv.id}`}
                    className="bg-white border border-[#E2E8F0] rounded-[6px] p-3.5 space-y-2.5"
                  >
                    {/* Top Row: Customer Name left + Net Total & Balance right */}
                    <div className="flex items-start justify-between gap-2.5">
                      <div className="min-w-0">
                        <div className="font-semibold text-[15px] text-[#0F172A] truncate">
                          {inv.party_name}
                        </div>
                        <div className="text-[11px] font-mono text-[#475569] mt-0.5">
                          {inv.invoice_date} &bull; {inv.invoice_number}
                        </div>
                      </div>
                      <div className="text-right shrink-0">
                        <div className="font-mono font-bold text-[16px] tabular-nums text-[#0F172A]">
                          {formatINR(inv.total_paise)}
                        </div>
                        {inv.balance_amount_paise > 0 && (
                          <div className="text-[11px] font-mono font-semibold tabular-nums text-[#B45309]">
                            Due {formatINR(inv.balance_amount_paise)}
                          </div>
                        )}
                      </div>
                    </div>

                    {/* Subtle Mobile Payment Progress */}
                    {inv.total_paise > 0 && (
                      <div className="w-full h-1 bg-[#E2E8F0] rounded-full overflow-hidden">
                        <div
                          className={`h-full ${
                            inv.payment_status === 'PAID'
                              ? 'bg-[#047857]'
                              : inv.payment_status === 'PARTIAL'
                              ? 'bg-[#2563EB]'
                              : 'bg-[#CBD5E1]'
                          }`}
                          style={{
                            width: `${Math.min(100, Math.max(0, Math.round((inv.paid_amount_paise / inv.total_paise) * 100)))}%`,
                          }}
                        />
                      </div>
                    )}

                    {/* Middle Row: Doc #, Voucher Badge, Area, Status Pill */}
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span
                        className={`px-2 py-0.5 rounded text-[11px] font-semibold ${
                          inv.invoice_type === 'PAKKA_GST'
                            ? 'bg-[#EFF6FF] text-[#2563EB] border border-[#DBEAFE]'
                            : 'bg-[#F8FAFC] text-[#475569] border border-[#E2E8F0]'
                        }`}
                      >
                        {inv.invoice_type === 'PAKKA_GST' ? 'Tax Invoice' : 'Estimate Memo'}
                      </span>
                      {inv.invoice_type === 'KACCHA_ESTIMATE' && inv.is_converted && (
                        <button
                          type="button"
                          onClick={() => void openConvertedTargetInvoice(inv)}
                          className="px-2 py-0.5 rounded-full text-[11px] font-semibold bg-[#ECFDF5] border border-emerald-200 text-[#047857] inline-flex items-center gap-1 cursor-pointer"
                        >
                          <span>Converted</span>
                          <ExternalLink className="w-3 h-3" />
                        </button>
                      )}
                      {(inv.party_district || inv.party_area) && (
                        <span className="bg-slate-100 text-[#475569] px-2.5 py-0.5 rounded-full text-[11px] font-medium">
                          {[inv.party_district, inv.party_area].filter(Boolean).join(' — ')}
                        </span>
                      )}
                      <span className={`px-2.5 py-0.5 ${statusClass}`}>
                        {isOverdue ? 'Overdue' : inv.payment_status}
                      </span>
                      {inv.last_followup_at && (
                        <span className="px-2 py-0.5 rounded-full bg-[#EFF6FF] border border-[#DBEAFE] text-[#1D4ED8] text-[10px] font-medium">
                          {inv.last_followup_channel === 'EMAIL' ? 'Email' : 'WhatsApp'} &bull;{' '}
                          {formatFollowupTimestamp(inv.last_followup_at)}
                        </span>
                      )}
                    </div>

                    {/* Bottom Action Strip: 44px tap targets (Open, Part Payment, WhatsApp, Email, PDF, Convert) */}
                    <div className={`grid gap-2 pt-1 ${inv.balance_amount_paise > 0 ? 'grid-cols-2 sm:grid-cols-5' : 'grid-cols-3'}`}>
                      <button
                        type="button"
                        onClick={() => setDetailInvoice(inv)}
                        className="min-h-[44px] px-3 rounded-lg border border-[#E2E8F0] bg-[#F8FAFC] hover:bg-slate-100 text-[#0F172A] text-xs font-semibold inline-flex items-center justify-center gap-1.5 cursor-pointer"
                      >
                        <Eye className="w-4 h-4 text-[#1E40AF]" />
                        <span>Open</span>
                      </button>

                      {inv.status === 'ACTIVE' && !inv.is_converted && !inv.is_pending_sync && (
                        <button
                          type="button"
                          onClick={() => handleEditInvoiceClick(inv)}
                          className="min-h-[44px] px-3 rounded-lg border border-blue-200 bg-white hover:bg-[#EFF6FF] text-[#1D4ED8] text-xs font-semibold inline-flex items-center justify-center gap-1.5 cursor-pointer"
                        >
                          <Pencil className="w-4 h-4" />
                          <span>Edit / Modify</span>
                        </button>
                      )}

                      {inv.invoice_type === 'KACCHA_ESTIMATE' && !inv.is_converted && inv.status === 'ACTIVE' && !inv.is_pending_sync && (
                        <button
                          type="button"
                          onClick={() => void openConvertMemoModal(inv)}
                          className="min-h-[44px] px-3 rounded-lg border border-blue-200 bg-[#EFF6FF] hover:bg-blue-100 text-[#1D4ED8] text-xs font-semibold inline-flex items-center justify-center gap-1.5 cursor-pointer"
                        >
                          <ArrowRightLeft className="w-4 h-4" />
                          <span>Convert to Tax</span>
                        </button>
                      )}

                      {inv.balance_amount_paise > 0 && !inv.is_converted && (
                        <button
                          type="button"
                          onClick={() => openPaymentModal(inv)}
                          className="min-h-[44px] px-3 rounded-lg bg-[#1E40AF] hover:bg-[#1D4ED8] text-white text-xs font-semibold inline-flex items-center justify-center gap-1.5 cursor-pointer"
                        >
                          <DollarSign className="w-4 h-4" />
                          <span>Part Payment</span>
                        </button>
                      )}

                      <button
                        type="button"
                        onClick={() => void handleSendWhatsAppReminder(inv)}
                        className="min-h-[44px] px-3 rounded-lg border border-emerald-200 bg-[#ECFDF5] text-[#047857] text-xs font-semibold inline-flex items-center justify-center gap-1.5 cursor-pointer"
                      >
                        <MessageCircle className="w-4 h-4" />
                        <span>WhatsApp</span>
                      </button>

                      {inv.balance_amount_paise > 0 && (
                        <button
                          type="button"
                          onClick={() => void handleSendEmailReminder(inv)}
                          className="min-h-[44px] px-3 rounded-lg border border-[#E2E8F0] bg-white text-[#0F172A] text-xs font-semibold inline-flex items-center justify-center gap-1.5 cursor-pointer"
                        >
                          <Mail className="w-4 h-4 text-[#475569]" />
                          <span>Email</span>
                        </button>
                      )}

                      <button
                        type="button"
                        onClick={() => executePrintCheck(inv)}
                        className="min-h-[44px] px-3 rounded-lg border border-[#E2E8F0] bg-white text-[#0F172A] text-xs font-semibold inline-flex items-center justify-center gap-1.5 cursor-pointer"
                      >
                        <Printer className="w-4 h-4 text-[#1E40AF]" />
                        <span>PDF</span>
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          </>
        )}
      </div>

      {/* FOOTER BAR WITH COUNTS & TOTALS */}
      <div className="bg-slate-100 border-t border-slate-300 px-4 py-2 flex flex-wrap justify-between items-center text-xs font-mono">
        <div className="space-x-4">
          <span className="text-slate-500">Filtered Bills:</span>
          <strong className="text-slate-900">{filteredInvoices.length}</strong>
        </div>
        <div className="flex items-center space-x-6">
          <div>
            <span className="text-slate-500">Total Billed: </span>
            <strong className="text-slate-900">{formatINR(metrics.totalBilledPaise)}</strong>
          </div>
          <div>
            <span className="text-slate-500">Total Collected: </span>
            <strong className="text-emerald-700">{formatINR(metrics.totalCollectedPaise)}</strong>
          </div>
          <div className="bg-white border border-slate-300 px-2.5 py-0.5 rounded font-bold text-amber-700">
            <span>Outstanding Due: </span>
            <span>{formatINR(metrics.totalBalancePaise)}</span>
          </div>
        </div>
      </div>

      {/* ===================================================================== */}
      {/* MODAL 1: DUPLICATE PRINT PROMPT */}
      {/* ===================================================================== */}
      {showDuplicatePrompt && (
        <div className="fixed inset-0 bg-slate-900/60 z-50 flex items-center justify-center p-4">
          <div className="bg-white rounded-lg border border-slate-300 shadow-2xl w-full max-w-md overflow-hidden">
            <div className="bg-amber-600 text-white px-4 py-3 flex items-center justify-between">
              <div className="flex items-center space-x-2">
                <Printer className="w-4 h-4 text-white" />
                <h3 className="font-bold text-sm">Duplicate Print Confirmation</h3>
              </div>
              <button onClick={() => setShowDuplicatePrompt(null)} className="text-white hover:opacity-75">
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="p-4 space-y-3">
              <p className="text-slate-700 text-xs">
                This bill was already printed{' '}
                <strong>{showDuplicatePrompt.invoice.print_count} time(s)</strong>, most recently on{' '}
                <span className="font-mono font-bold text-slate-900">
                  {showDuplicatePrompt.invoice.last_printed_at
                    ? new Date(showDuplicatePrompt.invoice.last_printed_at).toLocaleString()
                    : 'previous date'}
                </span>.
              </p>
              <div className="bg-amber-50 border border-amber-200 p-2.5 rounded text-amber-900 text-xs">
                Do you want to print a stamped <strong>DUPLICATE COPY</strong> for audit records?
              </div>
              <div className="flex justify-end space-x-2 pt-2">
                <button
                  type="button"
                  onClick={() => setShowDuplicatePrompt(null)}
                  className="px-3 py-1.5 border border-slate-300 rounded font-semibold text-slate-700 hover:bg-slate-100"
                >
                  Cancel
                </button>
                <button
                  type="button"
                  onClick={() => recordAndOpenPrint(showDuplicatePrompt.invoice, true)}
                  className="px-4 py-1.5 bg-blue-600 hover:bg-blue-700 text-white rounded font-bold"
                >
                  Yes, Print Duplicate Copy
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* ===================================================================== */}
      {/* MODAL 2: LOG PART PAYMENT MODAL (F6) */}
      {/* ===================================================================== */}
      {paymentModalInvoice && (
        <div className="fixed inset-0 bg-slate-900/60 z-50 flex items-center justify-center p-4">
          <div className="bg-white rounded-lg border border-slate-300 shadow-2xl w-full max-w-lg overflow-hidden">
            <div className="bg-slate-900 text-white px-5 py-3 flex items-center justify-between">
              <div className="flex items-center space-x-2">
                <DollarSign className="w-4 h-4 text-emerald-400" />
                <h3 className="font-bold text-sm">
                  Log Bill Payment — #{paymentModalInvoice.invoice_number}
                </h3>
              </div>
              <button onClick={() => setPaymentModalInvoice(null)} className="text-slate-400 hover:text-white">
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="p-5 space-y-4">
              {/* Financial Status Summary */}
              <div className="grid grid-cols-3 gap-2 bg-slate-50 p-3 rounded border border-slate-200 font-mono text-center">
                <div>
                  <div className="text-[10px] text-slate-500 uppercase font-sans font-semibold">Bill Total</div>
                  <div className="font-bold text-slate-900">{formatINR(paymentModalInvoice.total_paise)}</div>
                </div>
                <div>
                  <div className="text-[10px] text-slate-500 uppercase font-sans font-semibold">Paid So Far</div>
                  <div className="font-bold text-emerald-700">{formatINR(paymentModalInvoice.paid_amount_paise)}</div>
                </div>
                <div>
                  <div className="text-[10px] text-slate-500 uppercase font-sans font-semibold">Balance Due</div>
                  <div className="font-bold text-amber-700">{formatINR(paymentModalInvoice.balance_amount_paise)}</div>
                </div>
              </div>

              {/* Payment Fields */}
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-[11px] font-bold text-slate-700 mb-1">
                    Payment Amount (₹) <span className="text-red-500">*</span>
                  </label>
                  <input
                    type="number"
                    step="any"
                    min="1"
                    max={toRupees(paymentModalInvoice.balance_amount_paise)}
                    value={payAmountRupees}
                    onChange={(e) => setPayAmountRupees(e.target.value)}
                    className="w-full bg-slate-50 border border-slate-300 rounded p-2 font-mono font-bold text-slate-900 text-sm focus:bg-white focus:border-blue-600"
                    placeholder="Enter amount..."
                    autoFocus
                  />
                </div>

                <div>
                  <label className="block text-[11px] font-bold text-slate-700 mb-1">
                    Payment Mode <span className="text-red-500">*</span>
                  </label>
                  <select
                    value={payMode}
                    onChange={(e) => setPayMode(e.target.value as any)}
                    className="w-full bg-slate-50 border border-slate-300 rounded p-2 text-xs font-semibold focus:bg-white focus:border-blue-600"
                  >
                    {canUsePaymentMode('CASH') && <option value="CASH">Cash Counter</option>}
                    {canUsePaymentMode('UPI') && <option value="UPI">UPI (GPay / PhonePe / QR)</option>}
                    {canUsePaymentMode('BANK_TRANSFER') && <option value="BANK_TRANSFER">Bank Transfer (NEFT / RTGS / IMPS)</option>}
                    {canUsePaymentMode('BANK_TRANSFER') && <option value="CHEQUE">Cheque Deposit</option>}
                  </select>
                </div>
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-[11px] font-bold text-slate-700 mb-1">Payment Date</label>
                  <input
                    type="date"
                    value={payDate}
                    onChange={(e) => setPayDate(e.target.value)}
                    className="w-full bg-slate-50 border border-slate-300 rounded p-1.5 font-mono text-xs"
                  />
                </div>

                <div>
                  <label className="block text-[11px] font-bold text-slate-700 mb-1">
                    Reference / UTR / Cheque #
                  </label>
                  <input
                    type="text"
                    value={payReference}
                    onChange={(e) => setPayReference(e.target.value)}
                    placeholder="e.g. UTR12345678"
                    className="w-full bg-slate-50 border border-slate-300 rounded p-1.5 text-xs font-mono"
                  />
                </div>
              </div>

              <div>
                <label className="block text-[11px] font-bold text-slate-700 mb-1">Payment Narration / Notes</label>
                <input
                  type="text"
                  value={payNotes}
                  onChange={(e) => setPayNotes(e.target.value)}
                  placeholder="e.g. Part payment received via PhonePe on counter"
                  className="w-full bg-slate-50 border border-slate-300 rounded p-1.5 text-xs"
                />
              </div>

              <div className="flex justify-end space-x-2 pt-2 border-t border-slate-200">
                <button
                  type="button"
                  onClick={() => setPaymentModalInvoice(null)}
                  className="px-4 py-1.5 border border-slate-300 rounded font-semibold text-slate-700 hover:bg-slate-100"
                >
                  Cancel
                </button>
                <button
                  type="button"
                  disabled={isSubmittingPayment}
                  onClick={handleExecutePayment}
                  className="px-5 py-1.5 bg-emerald-600 hover:bg-emerald-700 text-white rounded font-bold shadow-sm transition-colors disabled:opacity-50"
                >
                  {isSubmittingPayment ? 'Recording...' : 'Log & Confirm Settlement'}
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* ===================================================================== */}
      {/* MODAL 3: MARK / EDIT RECOVERY DESK (Alt+R) */}
      {/* ===================================================================== */}
      {recoveryModalInvoice && (
        <div className="fixed inset-0 bg-slate-900/60 z-50 flex items-center justify-center p-4">
          <div className="bg-white rounded-lg border border-rose-300 shadow-2xl w-full max-w-md overflow-hidden">
            <div className="bg-rose-600 text-white px-4 py-3 flex items-center justify-between">
              <div className="flex items-center space-x-2">
                <AlertTriangle className="w-4 h-4 text-white" />
                <h3 className="font-bold text-sm">Collection & Recovery Follow-Up</h3>
              </div>
              <button onClick={() => setRecoveryModalInvoice(null)} className="text-white hover:opacity-75">
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="p-4 space-y-3">
              <div className="bg-slate-50 p-2.5 rounded border border-slate-200 text-xs space-y-1">
                <div>Document: <strong className="font-mono text-slate-900">{recoveryModalInvoice.invoice_number}</strong></div>
                <div>Customer: <strong className="text-slate-900">{recoveryModalInvoice.party_name}</strong></div>
                <div>Outstanding Balance: <strong className="font-mono text-amber-700">{formatINR(recoveryModalInvoice.balance_amount_paise)}</strong></div>
              </div>

              <div className="bg-rose-50 p-2.5 rounded border border-rose-200">
                <label className="flex items-center space-x-2 cursor-pointer font-bold text-rose-900">
                  <input
                    type="checkbox"
                    checked={recoveryIsPriority}
                    onChange={(e) => setRecoveryIsPriority(e.target.checked)}
                    className="w-4 h-4 rounded text-rose-600 focus:ring-rose-500"
                  />
                  <span>Flag as Recovery Priority (Highlight in Call Queue)</span>
                </label>
              </div>

              {recoveryIsPriority && (
                <>
                  <div>
                    <label className="block text-[11px] font-bold text-slate-700 mb-1">
                      Next Follow-Up Date <span className="text-red-500">*</span>
                    </label>
                    <input
                      type="date"
                      value={recoveryFollowupDate}
                      onChange={(e) => setRecoveryFollowupDate(e.target.value)}
                      className="w-full bg-slate-50 border border-slate-300 rounded p-1.5 font-mono text-xs"
                    />
                  </div>

                  <div>
                    <label className="block text-[11px] font-bold text-slate-700 mb-1">
                      Action Plan / Collection Remark
                    </label>
                    <textarea
                      rows={3}
                      value={recoveryRemark}
                      onChange={(e) => setRecoveryRemark(e.target.value)}
                      placeholder="e.g. Spoke to party accountant. Cheque promised for Friday dispatch."
                      className="w-full bg-slate-50 border border-slate-300 rounded p-2 text-xs focus:bg-white focus:border-rose-600"
                    />
                  </div>
                </>
              )}

              <div className="flex justify-end space-x-2 pt-2 border-t border-slate-200">
                <button
                  type="button"
                  onClick={() => setRecoveryModalInvoice(null)}
                  className="px-3 py-1.5 border border-slate-300 rounded font-semibold text-slate-700 hover:bg-slate-100"
                >
                  Cancel
                </button>
                <button
                  type="button"
                  disabled={isSubmittingRecovery}
                  onClick={handleSaveRecovery}
                  className="px-4 py-1.5 bg-rose-600 hover:bg-rose-700 text-white rounded font-bold disabled:opacity-50"
                >
                  {isSubmittingRecovery ? 'Saving...' : 'Save Recovery State'}
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* ===================================================================== */}
      {/* MODAL 4: SEND REMINDER MODAL (Alt+W) */}
      {/* ===================================================================== */}
      {reminderModalInvoice && (() => {
        const preview = buildInvoiceFollowupPayload(reminderModalInvoice);
        const hasWaNumber = Boolean(sanitizeWhatsAppNumber(reminderModalInvoice.party_whatsapp || reminderModalInvoice.party_phone));
        return (
          <div className="fixed inset-0 bg-slate-900/60 z-50 flex items-center justify-center p-4">
            <div className="bg-white rounded-[6px] border border-[#E2E8F0] shadow-lg w-full max-w-lg overflow-hidden">
              <div className="bg-white border-b border-[#E2E8F0] px-4 py-3 flex items-center justify-between">
                <div className="flex items-center space-x-2">
                  <Share2 className="w-4 h-4 text-[#2563EB]" />
                  <h3 className="font-semibold text-sm text-[#0F172A]">Payment Follow-Up Dispatch</h3>
                </div>
                <button
                  type="button"
                  onClick={() => setReminderModalInvoice(null)}
                  className="text-[#475569] hover:text-[#0F172A] cursor-pointer"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>

              <div className="p-4 space-y-3">
                <div className="bg-[#F8FAFC] p-3 rounded-[6px] border border-[#E2E8F0] text-xs space-y-1">
                  <div>Customer: <strong className="text-[#0F172A]">{reminderModalInvoice.party_name}</strong></div>
                  <div>
                    WhatsApp / Ph:{' '}
                    <strong className="font-mono text-[#0F172A]">
                      {reminderModalInvoice.party_whatsapp || reminderModalInvoice.party_phone || 'Not saved on file'}
                    </strong>
                  </div>
                  <div>
                    Accounts Email:{' '}
                    <strong className="font-mono text-[#0F172A]">
                      {reminderModalInvoice.party_email || 'Not saved on file'}
                    </strong>
                  </div>
                  <div>
                    Selected Bill: <strong className="font-mono text-[#0F172A]">{reminderModalInvoice.invoice_number}</strong> &bull;
                    Bill Due: <strong className="font-mono text-[#B45309]">{formatINR(reminderModalInvoice.balance_amount_paise)}</strong>
                  </div>
                  {reminderModalInvoice.last_followup_at && (
                    <div className="text-[11px] text-[#1D4ED8] font-medium pt-0.5">
                      Last followed up via {reminderModalInvoice.last_followup_channel === 'EMAIL' ? 'Email' : 'WhatsApp'} &bull;{' '}
                      {formatFollowupTimestamp(reminderModalInvoice.last_followup_at)}
                    </div>
                  )}
                </div>

                {!hasWaNumber && (
                  <div className="bg-[#FFFBEB] border border-[#FDE68A] rounded-[6px] p-2.5 space-y-2">
                    <div className="text-xs font-medium text-[#92400E]">
                      Add WhatsApp number for {reminderModalInvoice.party_name} to open WhatsApp directly:
                    </div>
                    <div className="flex items-center gap-2">
                      <input
                        type="tel"
                        value={reminderWhatsappInput}
                        onChange={(e) => setReminderWhatsappInput(e.target.value)}
                        placeholder="e.g. 9876543210"
                        className="h-10 flex-1 bg-white border border-[#E2E8F0] rounded-[6px] px-3 text-[15px] font-mono text-[#0F172A] mas-focus-ring"
                      />
                      <button
                        type="button"
                        disabled={isSavingReminderWhatsapp}
                        onClick={() => void handleSaveReminderWhatsappAndSend(reminderModalInvoice)}
                        className="h-10 px-3 bg-[#047857] hover:bg-emerald-800 text-white rounded-[6px] text-xs font-semibold cursor-pointer disabled:opacity-50"
                      >
                        {isSavingReminderWhatsapp ? 'Saving...' : 'Save & Send'}
                      </button>
                    </div>
                  </div>
                )}

                <div className="bg-[#F8FAFC] border border-[#E2E8F0] p-3 rounded-[6px] font-mono text-[11px] text-[#0F172A] whitespace-pre-wrap leading-relaxed max-h-48 overflow-y-auto">
                  {preview.body}
                </div>

                <div className="flex flex-wrap justify-between items-center gap-2 pt-2 border-t border-[#E2E8F0]">
                  <button
                    type="button"
                    onClick={() => executePrintCheck(reminderModalInvoice)}
                    className="h-10 px-3 border border-[#E2E8F0] bg-white hover:bg-[#F1F5F9] rounded-[6px] text-xs font-semibold text-[#0F172A] inline-flex items-center gap-1.5 cursor-pointer"
                    title="Download / Print PDF Copy to attach"
                  >
                    <Printer className="w-3.5 h-3.5 text-[#2563EB]" />
                    <span>Print / PDF</span>
                  </button>

                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={() => setReminderModalInvoice(null)}
                      className="h-10 px-3 border border-[#E2E8F0] rounded-[6px] text-xs font-semibold text-[#475569] hover:bg-[#F1F5F9] cursor-pointer"
                    >
                      Close
                    </button>
                    <button
                      type="button"
                      onClick={() => void handleSendEmailReminder(reminderModalInvoice)}
                      className="h-10 px-3.5 bg-white hover:bg-[#F1F5F9] border border-[#E2E8F0] text-[#0F172A] rounded-[6px] text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer"
                    >
                      <Mail className="w-3.5 h-3.5 text-[#475569]" />
                      <span>Email (Alt+M)</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => void handleSendWhatsAppReminder(reminderModalInvoice)}
                      className="h-10 px-4 bg-[#047857] hover:bg-emerald-800 text-white rounded-[6px] text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer"
                    >
                      <MessageCircle className="w-3.5 h-3.5" />
                      <span>WhatsApp (Alt+W)</span>
                    </button>
                  </div>
                </div>
              </div>
            </div>
          </div>
        );
      })()}

      {/* ===================================================================== */}
      {/* MODAL 5: VOID ESTIMATE MEMO MODAL (Alt+D for KACCHA_ESTIMATE) */}
      {/* ===================================================================== */}
      {voidMemoModalInvoice && (
        <div className="fixed inset-0 bg-slate-900/60 z-50 flex items-center justify-center p-4">
          <div className="bg-white rounded-lg border border-red-300 shadow-2xl w-full max-w-md overflow-hidden">
            <div className="bg-red-600 text-white px-4 py-3 flex items-center justify-between">
              <div className="flex items-center space-x-2">
                <Trash2 className="w-4 h-4 text-white" />
                <h3 className="font-bold text-sm">Void Estimate Memo #{voidMemoModalInvoice.invoice_number}</h3>
              </div>
              <button onClick={() => setVoidMemoModalInvoice(null)} className="text-white hover:opacity-75">
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="p-4 space-y-3">
              <p className="text-xs text-slate-700">
                Voiding this Estimate Memo will:
              </p>
              <ul className="list-disc list-inside text-xs text-slate-600 space-y-0.5">
                <li>Restore physical stock to inventory automatically</li>
                <li>Post reversing double-entry rows to Memo Ledger</li>
                <li>Deduct <strong>{formatINR(voidMemoModalInvoice.balance_amount_paise)}</strong> from party balance</li>
                <li>Archive document to Recycle Bin</li>
              </ul>

              <div>
                <label className="block text-[11px] font-bold text-slate-700 mb-1">
                  Reason for Voiding <span className="text-red-500">*</span>
                </label>
                <textarea
                  rows={2}
                  value={voidReason}
                  onChange={(e) => setVoidReason(e.target.value)}
                  placeholder="e.g. Customer cancelled order before dispatch"
                  className="w-full bg-slate-50 border border-slate-300 rounded p-2 text-xs focus:bg-white focus:border-red-600"
                />
              </div>

              <div className="flex justify-end space-x-2 pt-2 border-t border-slate-200">
                <button
                  type="button"
                  onClick={() => setVoidMemoModalInvoice(null)}
                  className="px-3 py-1.5 border border-slate-300 rounded font-semibold text-slate-700 hover:bg-slate-100"
                >
                  Cancel
                </button>
                <button
                  type="button"
                  disabled={isSubmittingVoid || !voidReason.trim()}
                  onClick={handleExecuteVoidMemo}
                  className="px-4 py-1.5 bg-red-600 hover:bg-red-700 text-white rounded font-bold disabled:opacity-50"
                >
                  {isSubmittingVoid ? 'Voiding...' : 'Confirm Void & Archive'}
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* ===================================================================== */}
      {/* MODAL 6: TAX INVOICE DELETION BLOCK NOTICE */}
      {/* ===================================================================== */}
      {taxInvoiceBlockNotice && (
        <div className="fixed inset-0 bg-slate-900/60 z-50 flex items-center justify-center p-4">
          <div className="bg-white rounded-lg border border-red-300 shadow-2xl w-full max-w-md overflow-hidden">
            <div className="bg-slate-900 text-white px-4 py-3 flex items-center justify-between">
              <div className="flex items-center space-x-2">
                <ShieldAlert className="w-4 h-4 text-red-500" />
                <h3 className="font-bold text-sm">Tax Invoice Statutory Protection</h3>
              </div>
              <button onClick={() => setTaxInvoiceBlockNotice(null)} className="text-slate-400 hover:text-white">
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="p-4 space-y-3">
              <div className="bg-red-50 border border-red-200 p-3 rounded text-red-900 text-xs">
                <strong>Statutory Tax Invoice #{taxInvoiceBlockNotice.invoice_number} cannot be deleted or purged.</strong>
                <p className="mt-1 text-slate-700">
                  Under Section 31 of the CGST Act, statutory tax invoices maintain an immutable, sequential audit trail.
                </p>
              </div>

              <div className="space-y-2">
                <p className="text-xs font-semibold text-slate-800">To reverse this transaction legally:</p>
                <div className="flex flex-col space-y-1.5">
                  <button
                    onClick={() => {
                      setTaxInvoiceBlockNotice(null);
                      router.push('/credit-notes');
                    }}
                    className="w-full py-2 bg-blue-600 hover:bg-blue-700 text-white rounded font-bold text-xs flex items-center justify-center space-x-1"
                  >
                    <span>Issue Credit Note (Alt+F6)</span>
                    <ArrowRight className="w-3.5 h-3.5" />
                  </button>
                  <button
                    onClick={() => setTaxInvoiceBlockNotice(null)}
                    className="w-full py-1.5 border border-slate-300 rounded font-semibold text-slate-700 hover:bg-slate-100 text-xs"
                  >
                    Keep Invoice As Is
                  </button>
                </div>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* ===================================================================== */}
      {/* MODAL 7: CONVERT ESTIMATE MEMO -> TAX INVOICE GST PREVIEW MODAL       */}
      {/* ===================================================================== */}
      {convertModalInvoice && convertPreviewState && (
        <div className="fixed inset-0 bg-slate-900/60 z-[60] flex items-center justify-center p-4">
          <div className="bg-white rounded-[8px] border border-[#E2E8F0] shadow-2xl w-full max-w-2xl overflow-hidden flex flex-col max-h-[90vh]">
            <div className="bg-white border-b border-[#E2E8F0] px-5 py-3.5 flex items-center justify-between shrink-0">
              <div className="flex items-center gap-2.5 min-w-0">
                <div className="w-9 h-9 rounded-[6px] bg-[#EFF6FF] border border-blue-200 flex items-center justify-center shrink-0">
                  <ArrowRightLeft className="w-4 h-4 text-[#2563EB]" />
                </div>
                <div className="min-w-0">
                  <h3 className="font-bold text-[15px] text-[#0F172A] truncate">
                    Convert Estimate Memo #{convertModalInvoice.invoice_number} to Tax Invoice
                  </h3>
                  <p className="text-[11px] text-[#64748B] truncate">
                    Party: {convertModalInvoice.party_name} &bull; Reverses memo ledger &amp; creates statutory GST invoice without deducting stock twice
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => {
                  if (!isConvertingMemo) {
                    setConvertModalInvoice(null);
                    setConvertPreviewState(null);
                  }
                }}
                className="p-1.5 text-[#64785B] hover:text-[#0F172A] rounded cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="p-5 overflow-y-auto space-y-4 text-xs flex-1">
              {convertPreviewState.error && (
                <div className="bg-[#FEF2F2] border border-red-200 text-[#B91C1C] px-3.5 py-2.5 rounded-[6px] font-medium">
                  {convertPreviewState.error}
                </div>
              )}

              {convertPreviewState.loading ? (
                <div className="py-8 text-center text-[#64748B]">Calculating GST slab breakup...</div>
              ) : (
                <>
                  {convertPreviewState.lines.length > 0 && (
                    <div className="border border-[#E2E8F0] rounded-[6px] overflow-hidden">
                      <table className="w-full text-left border-collapse">
                        <thead>
                          <tr className="bg-[#F8FAFC] border-b border-[#E2E8F0] text-[11px] font-semibold uppercase tracking-wider text-[#475569]">
                            <th className="py-2 px-3">Item Description</th>
                            <th className="py-2 px-2 text-right">Qty</th>
                            <th className="py-2 px-2 text-right">Taxable</th>
                            <th className="py-2 px-2 text-right">GST %</th>
                            <th className="py-2 px-2 text-right">Tax</th>
                            <th className="py-2 px-3 text-right">Total</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-[#E2E8F0] font-mono tabular-nums">
                          {convertPreviewState.lines.map((ln, idx) => (
                            <tr key={idx}>
                              <td className="py-1.5 px-3 font-sans font-medium text-[#0F172A]">
                                {ln.description}
                              </td>
                              <td className="py-1.5 px-2 text-right text-[#475569]">
                                {ln.qty} {ln.uom}
                              </td>
                              <td className="py-1.5 px-2 text-right text-[#0F172A]">
                                {formatINR(ln.taxablePaise)}
                              </td>
                              <td className="py-1.5 px-2 text-right text-[#2563EB] font-semibold">
                                {ln.gstRate}%
                              </td>
                              <td className="py-1.5 px-2 text-right text-[#475569]">
                                {formatINR(ln.taxPaise)}
                              </td>
                              <td className="py-1.5 px-3 text-right font-bold text-[#0F172A]">
                                {formatINR(ln.lineTotalPaise)}
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  )}

                  <div className="bg-[#F8FAFC] border border-[#E2E8F0] rounded-[6px] p-3.5 space-y-1.5 font-mono tabular-nums">
                    <div className="flex justify-between text-[#475569]">
                      <span>Original Estimate Memo Total:</span>
                      <span>{formatINR(convertModalInvoice.total_paise)}</span>
                    </div>
                    <div className="flex justify-between text-[#475569]">
                      <span>Estimated Taxable Value:</span>
                      <span>{formatINR(convertPreviewState.subtotalPaise)}</span>
                    </div>
                    {convertPreviewState.isInterstate ? (
                      <div className="flex justify-between text-[#1D4ED8]">
                        <span>Estimated IGST (Inter-state):</span>
                        <span>+{formatINR(convertPreviewState.igstPaise)}</span>
                      </div>
                    ) : (
                      <>
                        <div className="flex justify-between text-[#1D4ED8]">
                          <span>Estimated CGST:</span>
                          <span>+{formatINR(convertPreviewState.cgstPaise)}</span>
                        </div>
                        <div className="flex justify-between text-[#1D4ED8]">
                          <span>Estimated SGST:</span>
                          <span>+{formatINR(convertPreviewState.sgstPaise)}</span>
                        </div>
                      </>
                    )}
                    <div className="flex justify-between pt-2 border-t border-[#E2E8F0] text-sm font-bold text-[#0F172A]">
                      <span>Estimated Tax Invoice Total:</span>
                      <span>{formatINR(convertPreviewState.newTotalPaise)}</span>
                    </div>
                    {convertPreviewState.carriedPaidPaise > 0 && (
                      <div className="flex justify-between text-[#047857]">
                        <span>Already Paid (Carried Over):</span>
                        <span>-{formatINR(convertPreviewState.carriedPaidPaise)}</span>
                      </div>
                    )}
                    <div className="flex justify-between font-bold text-[#B45309]">
                      <span>Balance Due After Conversion:</span>
                      <span>{formatINR(convertPreviewState.newBalancePaise)}</span>
                    </div>
                  </div>
                </>
              )}
            </div>

            <div className="bg-[#F8FAFC] border-t border-[#E2E8F0] px-5 py-3 flex items-center justify-end gap-2.5 shrink-0">
              <button
                type="button"
                disabled={isConvertingMemo}
                onClick={() => {
                  setConvertModalInvoice(null);
                  setConvertPreviewState(null);
                }}
                className="h-10 px-4 border border-[#E2E8F0] bg-white hover:bg-[#F1F5F9] rounded-[6px] text-xs font-semibold text-[#475569] cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={convertPreviewState.loading || isConvertingMemo}
                onClick={() => void handleExecuteConvertMemo()}
                className="h-10 px-4 bg-[#2563EB] hover:bg-[#1D4ED8] text-white rounded-[6px] text-xs font-semibold inline-flex items-center gap-1.5 disabled:opacity-50 cursor-pointer"
              >
                <ArrowRightLeft className="w-3.5 h-3.5" />
                <span>{isConvertingMemo ? 'Converting...' : 'Confirm & Generate Tax Invoice'}</span>
              </button>
            </div>
          </div>
        </div>
      )}

      {/* ===================================================================== */}
      {/* DRAWER / MODAL: ITEMIZED BILL DETAIL DRAWER (Enter) */}
      {/* ===================================================================== */}
      {detailInvoice && (
        <div className="fixed inset-0 bg-slate-900/60 z-50 flex justify-end">
          <div className="bg-white w-full max-w-2xl h-full shadow-2xl flex flex-col overflow-hidden animate-in slide-in-from-right duration-200">
            {/* Drawer Header */}
            <div className="bg-slate-900 text-white p-4 flex items-center justify-between select-none">
              <div>
                <div className="flex items-center space-x-2 flex-wrap gap-y-1">
                  <h2 className="text-base font-bold font-mono">{detailInvoice.invoice_number}</h2>
                  <span
                    className={`px-1.5 py-0.2 rounded text-[10px] font-bold ${
                      detailInvoice.invoice_type === 'PAKKA_GST' ? 'bg-blue-600 text-white' : 'bg-amber-600 text-white'
                    }`}
                  >
                    {detailInvoice.invoice_type === 'PAKKA_GST' ? 'Tax Invoice' : 'Estimate Memo'}
                  </span>
                  {detailInvoice.invoice_type === 'KACCHA_ESTIMATE' && detailInvoice.is_converted && (
                    <button
                      type="button"
                      onClick={() => void openConvertedTargetInvoice(detailInvoice)}
                      className="bg-emerald-600 hover:bg-emerald-500 text-white text-[10px] px-2 py-0.5 rounded-full font-bold inline-flex items-center gap-1 cursor-pointer"
                    >
                      <span>Converted</span>
                      <ExternalLink className="w-2.5 h-2.5" />
                    </button>
                  )}
                  {detailInvoice.is_pending_sync && (
                    <span className="bg-amber-500 text-white text-[10px] px-1.5 py-0.2 rounded font-bold flex items-center gap-1">
                      <RefreshCw className="w-2.5 h-2.5 animate-spin" />
                      Pending Cloud Sync
                    </span>
                  )}
                  {detailInvoice.sync_status === 'FAILED' && (
                    <span className="bg-rose-600 text-white text-[10px] px-1.5 py-0.2 rounded font-bold" title={detailInvoice.sync_error}>
                      Sync Failed
                    </span>
                  )}
                </div>
                <div className="text-[11px] text-slate-400 mt-0.5">
                  Issued on {detailInvoice.invoice_date} &bull; Party: {detailInvoice.party_name}
                </div>
              </div>
              <div className="flex items-center space-x-2">
                <button
                  onClick={() => executePrintCheck(detailInvoice)}
                  className="bg-blue-600 hover:bg-blue-700 text-white px-2.5 py-1 rounded text-xs font-bold flex items-center space-x-1"
                >
                  <Printer className="w-3.5 h-3.5" />
                  <span>Print</span>
                </button>
                <button onClick={() => setDetailInvoice(null)} className="text-slate-400 hover:text-white p-1">
                  <X className="w-5 h-5" />
                </button>
              </div>
            </div>

            {/* Drawer Body */}
            <div className="flex-1 overflow-y-auto p-4 space-y-4 text-xs">
              {/* Failed Sync Banner inside Drawer */}
              {detailInvoice.sync_status === 'FAILED' && (
                <div className="bg-rose-50 border border-rose-300 rounded p-3 space-y-2">
                  <div className="flex items-center justify-between text-rose-900 font-bold">
                    <span className="flex items-center gap-1.5">
                      <AlertCircle className="w-4 h-4 text-rose-600" />
                      Cloud Sync Failed
                    </span>
                    <div className="flex items-center space-x-2">
                      <button
                        onClick={() => handleRetrySync(detailInvoice)}
                        disabled={isRetryingSync}
                        className="bg-rose-600 hover:bg-rose-700 text-white px-2 py-0.5 rounded text-[11px] font-bold flex items-center gap-1 transition-colors disabled:opacity-50"
                      >
                        <RefreshCw className={`w-3 h-3 ${isRetryingSync ? 'animate-spin' : ''}`} />
                        <span>{isRetryingSync ? 'Retrying...' : 'Retry'}</span>
                      </button>
                      <button
                        onClick={() => handleDiscardDraft(detailInvoice)}
                        disabled={isDiscardingDraft}
                        className="bg-white border border-rose-300 hover:bg-rose-100 text-rose-800 px-2 py-0.5 rounded text-[11px] font-bold transition-colors disabled:opacity-50"
                      >
                        {isDiscardingDraft ? 'Discarding...' : 'Discard'}
                      </button>
                    </div>
                  </div>
                  <div className="font-mono text-[11px] text-rose-800 break-words bg-white/70 p-2 rounded border border-rose-200">
                    {detailInvoice.sync_error || 'RPC invocation failed'}
                  </div>
                </div>
              )}

              {/* Financial Snapshot */}
              <div className="grid grid-cols-4 gap-2 bg-slate-50 p-3 rounded border border-slate-200 text-center font-mono">
                <div>
                  <div className="text-[10px] text-slate-500 font-sans font-semibold">Total Amount</div>
                  <div className="font-bold text-slate-900">{formatINR(detailInvoice.total_paise)}</div>
                </div>
                <div>
                  <div className="text-[10px] text-slate-500 font-sans font-semibold">Paid</div>
                  <div className="font-bold text-emerald-700">{formatINR(detailInvoice.paid_amount_paise)}</div>
                </div>
                <div>
                  <div className="text-[10px] text-slate-500 font-sans font-semibold">Balance Due</div>
                  <div className="font-bold text-amber-700">{formatINR(detailInvoice.balance_amount_paise)}</div>
                </div>
                <div>
                  <div className="text-[10px] text-slate-500 font-sans font-semibold">Payment Status</div>
                  <div className="font-bold">{detailInvoice.payment_status}</div>
                </div>
              </div>

              {/* Recovery Status */}
              {detailInvoice.is_recovery_priority && (
                <div className="bg-rose-50 border border-rose-200 p-3 rounded text-rose-900">
                  <div className="font-bold flex items-center space-x-1.5">
                    <AlertTriangle className="w-4 h-4 text-rose-600" />
                    <span>Active Recovery Follow-Up Priority</span>
                  </div>
                  <div className="mt-1 text-xs">
                    <div>Follow-Up Due: <strong className="font-mono">{detailInvoice.recovery_followup_date || 'Immediate'}</strong></div>
                    {detailInvoice.recovery_remark && <div>Remark: <em>&ldquo;{detailInvoice.recovery_remark}&rdquo;</em></div>}
                  </div>
                </div>
              )}

              {/* Line Items Table */}
              <div>
                <h3 className="font-bold text-slate-800 mb-1.5 flex items-center space-x-1">
                  <Layers className="w-3.5 h-3.5 text-blue-600" />
                  <span>Itemized Line Items</span>
                </h3>
                <div className="border border-slate-300 rounded overflow-hidden">
                  <table className="w-full border-collapse text-left text-xs">
                    <thead className="bg-slate-100 text-[10px] text-slate-600 font-semibold border-b border-slate-300">
                      <tr>
                        <th className="py-1.5 px-2">Item</th>
                        <th className="py-1.5 px-2 text-center">HSN</th>
                        <th className="py-1.5 px-2 text-right">Qty</th>
                        <th className="py-1.5 px-2 text-right">Rate</th>
                        <th className="py-1.5 px-2 text-right">Taxable</th>
                        <th className="py-1.5 px-2 text-right">Total</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100 font-mono text-[11px]">
                      {(detailInvoice.invoice_items || []).map((it, idx) => (
                        <tr key={idx} className="hover:bg-slate-50">
                          <td className="py-1.5 px-2 font-sans font-medium text-slate-800">{it.description}</td>
                          <td className="py-1.5 px-2 text-center text-slate-500">{it.hsn_code || '-'}</td>
                          <td className="py-1.5 px-2 text-right font-bold">{it.quantity_billed} {it.uom_code}</td>
                          <td className="py-1.5 px-2 text-right">{formatINR(it.unit_rate_paise)}</td>
                          <td className="py-1.5 px-2 text-right">{formatINR(it.taxable_value_paise)}</td>
                          <td className="py-1.5 px-2 text-right font-bold text-slate-900">{formatINR(it.total_item_paise)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>

              {/* Settlement History */}
              <div>
                <h3 className="font-bold text-slate-800 mb-1.5 flex items-center space-x-1">
                  <DollarSign className="w-3.5 h-3.5 text-emerald-600" />
                  <span>Settlement & Payment Audit Trail</span>
                </h3>
                {detailInvoice.bill_payments && detailInvoice.bill_payments.length > 0 ? (
                  <div className="border border-slate-300 rounded overflow-hidden">
                    <table className="w-full border-collapse text-left text-xs">
                      <thead className="bg-slate-100 text-[10px] text-slate-600 font-semibold border-b border-slate-300">
                        <tr>
                          <th className="py-1.5 px-2">Date</th>
                          <th className="py-1.5 px-2">Receipt #</th>
                          <th className="py-1.5 px-2">Mode</th>
                          <th className="py-1.5 px-2">Ref #</th>
                          <th className="py-1.5 px-2 text-right">Amount (₹)</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100 font-mono text-[11px]">
                        {detailInvoice.bill_payments.map((bp) => (
                          <tr key={bp.id} className="hover:bg-slate-50">
                            <td className="py-1.5 px-2">{bp.payment_date}</td>
                            <td className="py-1.5 px-2 font-bold text-slate-900">{bp.payment_number}</td>
                            <td className="py-1.5 px-2 text-slate-600 font-sans">{bp.payment_mode}</td>
                            <td className="py-1.5 px-2 text-slate-500">{bp.reference_number || '-'}</td>
                            <td className="py-1.5 px-2 text-right font-bold text-emerald-700">{formatINR(bp.amount_paise)}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                ) : (
                  <div className="bg-slate-50 border border-slate-200 p-3 rounded text-center text-slate-400">
                    No payment receipts logged against this bill yet.
                  </div>
                )}
              </div>
            </div>

            {/* Drawer Footer Actions */}
            <div className="bg-slate-50 border-t border-slate-300 p-3 flex flex-wrap justify-between items-center gap-2 select-none">
              <div className="flex items-center gap-2">
                {detailInvoice.status === 'ACTIVE' && !detailInvoice.is_converted && !detailInvoice.is_pending_sync && (
                  <button
                    type="button"
                    onClick={() => handleEditInvoiceClick(detailInvoice)}
                    className="px-3 py-1.5 bg-white hover:bg-[#EFF6FF] border border-blue-300 text-[#1D4ED8] rounded font-bold text-xs flex items-center space-x-1 cursor-pointer"
                  >
                    <Pencil className="w-3.5 h-3.5" />
                    <span>Edit / Modify</span>
                  </button>
                )}
                {!detailInvoice.is_converted && (
                  <button
                    onClick={() => handleInitiateVoid(detailInvoice)}
                    className="px-3 py-1.5 bg-red-50 hover:bg-red-100 border border-red-300 text-red-700 rounded font-bold text-xs flex items-center space-x-1 cursor-pointer"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                    <span>Void / Delete Bill (Alt+D)</span>
                  </button>
                )}
                {detailInvoice.invoice_type === 'KACCHA_ESTIMATE' &&
                  !detailInvoice.is_converted &&
                  detailInvoice.status === 'ACTIVE' &&
                  !detailInvoice.is_pending_sync && (
                    <button
                      type="button"
                      onClick={() => void openConvertMemoModal(detailInvoice)}
                      className="px-3 py-1.5 bg-[#2563EB] hover:bg-[#1D4ED8] text-white rounded font-bold text-xs flex items-center space-x-1 cursor-pointer"
                    >
                      <ArrowRightLeft className="w-3.5 h-3.5" />
                      <span>Convert to Tax Invoice</span>
                    </button>
                  )}
                {detailInvoice.invoice_type === 'KACCHA_ESTIMATE' && detailInvoice.is_converted && (
                  <button
                    type="button"
                    onClick={() => void openConvertedTargetInvoice(detailInvoice)}
                    className="px-3 py-1.5 bg-[#ECFDF5] hover:bg-emerald-100 border border-emerald-200 text-[#047857] rounded font-bold text-xs flex items-center space-x-1 cursor-pointer"
                  >
                    <ExternalLink className="w-3.5 h-3.5" />
                    <span>Open Converted Tax Invoice</span>
                  </button>
                )}
              </div>

              <div className="flex items-center space-x-2">
                <button
                  type="button"
                  onClick={() => void handleSendWhatsAppReminder(detailInvoice)}
                  className="px-3 py-1.5 bg-[#ECFDF5] hover:bg-emerald-100 border border-emerald-300 text-[#047857] rounded font-semibold text-xs flex items-center space-x-1 cursor-pointer"
                  title="Download PDF & Send via WhatsApp (Alt+W)"
                >
                  <MessageCircle className="w-3.5 h-3.5" />
                  <span>WhatsApp PDF</span>
                </button>
                <button
                  onClick={() => openRecoveryModal(detailInvoice)}
                  className="px-3 py-1.5 bg-white hover:bg-slate-100 border border-slate-300 text-slate-700 rounded font-semibold text-xs"
                >
                  Adjust Recovery Flag (Alt+R)
                </button>
                {detailInvoice.balance_amount_paise > 0 && !detailInvoice.is_converted && (
                  <button
                    onClick={() => openPaymentModal(detailInvoice)}
                    className="px-4 py-1.5 bg-emerald-600 hover:bg-emerald-700 text-white rounded font-bold text-xs flex items-center space-x-1"
                  >
                    <DollarSign className="w-3.5 h-3.5" />
                    <span>Log Payment (F6)</span>
                  </button>
                )}
              </div>
            </div>
          </div>
        </div>
      )}

      {/* ===================================================================== */}
      {/* PAKKA / ESTIMATE PRINT MODAL */}
      {/* ===================================================================== */}
      {printData && (
        <PakkaGSTInvoiceModal
          data={printData}
          storeId={printInvoiceMeta?.storeId}
          partyId={printInvoiceMeta?.partyId}
          invoiceId={printInvoiceMeta?.invoiceId}
          onClose={() => {
            setPrintData(null);
            setPrintInvoiceMeta(null);
          }}
        />
      )}

      {/* ===================================================================== */}
      {/* MODAL: SYNC ERROR & DRAFT RECOVERY */}
      {/* ===================================================================== */}
      {syncErrorModalInvoice && (
        <div className="fixed inset-0 bg-slate-900/60 z-50 flex items-center justify-center p-4">
          <div className="bg-white rounded-lg border border-slate-300 shadow-2xl w-full max-w-lg overflow-hidden animate-in fade-in duration-150">
            <div className="bg-rose-700 text-white px-4 py-3 flex items-center justify-between">
              <div className="flex items-center space-x-2">
                <AlertCircle className="w-5 h-5 text-white" />
                <div>
                  <h3 className="font-bold text-sm">Cloud Synchronization Failure</h3>
                  <p className="text-[10px] text-rose-200">
                    Bill #{syncErrorModalInvoice.invoice_number} ({syncErrorModalInvoice.invoice_type === 'PAKKA_GST' ? 'Tax Invoice' : 'Estimate Memo'})
                  </p>
                </div>
              </div>
              <button
                onClick={() => setSyncErrorModalInvoice(null)}
                className="text-white hover:opacity-75 p-1"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="p-4 space-y-4">
              <div className="bg-slate-50 border border-slate-200 rounded p-3 text-xs grid grid-cols-2 gap-2">
                <div>
                  <span className="text-slate-500 block text-[10px]">Party Name:</span>
                  <span className="font-bold text-slate-800">{syncErrorModalInvoice.party_name}</span>
                </div>
                <div>
                  <span className="text-slate-500 block text-[10px]">Invoice Total:</span>
                  <span className="font-bold text-slate-900 font-mono">{formatINR(syncErrorModalInvoice.total_paise)}</span>
                </div>
                <div>
                  <span className="text-slate-500 block text-[10px]">Date:</span>
                  <span className="text-slate-700">{syncErrorModalInvoice.invoice_date}</span>
                </div>
                <div>
                  <span className="text-slate-500 block text-[10px]">Payment Status:</span>
                  <span className="font-semibold text-slate-700">{syncErrorModalInvoice.payment_status}</span>
                </div>
              </div>

              <div className="bg-rose-50 border border-rose-200 rounded p-3 text-xs space-y-1">
                <div className="text-[11px] font-bold text-rose-900 flex items-center gap-1.5">
                  <AlertCircle className="w-3.5 h-3.5 text-rose-600" />
                  <span>Supabase Database Error Details</span>
                </div>
                <div className="font-mono text-[11px] text-rose-800 break-words bg-white/70 p-2 rounded border border-rose-200">
                  {syncErrorModalInvoice.sync_error || 'Unknown error occurred during atomic RPC execution.'}
                </div>
                <p className="text-[10px] text-slate-500 pt-1">
                  This bill is safely preserved in local IndexedDB storage. You can retry syncing to Supabase or discard it if it was a test draft.
                </p>
              </div>

              <div className="flex items-center justify-between pt-2 border-t border-slate-200">
                <button
                  type="button"
                  onClick={() => handleDiscardDraft(syncErrorModalInvoice)}
                  disabled={isDiscardingDraft || isRetryingSync}
                  className="px-3 py-1.5 border border-rose-300 text-rose-700 hover:bg-rose-50 rounded text-xs font-semibold flex items-center gap-1.5 transition-colors disabled:opacity-50 cursor-pointer"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                  <span>{isDiscardingDraft ? 'Discarding...' : 'Discard Stuck Draft'}</span>
                </button>

                <div className="flex items-center space-x-2">
                  <button
                    type="button"
                    onClick={() => setSyncErrorModalInvoice(null)}
                    className="px-3 py-1.5 border border-slate-300 text-slate-700 hover:bg-slate-100 rounded text-xs transition-colors cursor-pointer"
                  >
                    Close
                  </button>
                  <button
                    type="button"
                    onClick={() => handleRetrySync(syncErrorModalInvoice)}
                    disabled={isRetryingSync || isDiscardingDraft}
                    className="px-4 py-1.5 bg-blue-700 hover:bg-blue-800 text-white rounded text-xs font-bold flex items-center gap-1.5 transition-colors disabled:opacity-50 shadow-sm cursor-pointer"
                  >
                    <RefreshCw className={`w-3.5 h-3.5 ${isRetryingSync ? 'animate-spin' : ''}`} />
                    <span>{isRetryingSync ? 'Retrying...' : 'Retry Sync Now'}</span>
                  </button>
                </div>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Owner Authorization PIN Modal */}
      <OwnerPinModal
        isOpen={showOwnerPinModal}
        reason={pendingPinAction?.reason || ''}
        actionType={pendingPinAction?.actionType || 'VOID_ESTIMATE_MEMO'}
        referenceId={pendingPinAction?.referenceId}
        onSuccess={() => {
          const cb = pendingPinAction?.callback;
          setPendingPinAction(null);
          setShowOwnerPinModal(false);
          if (cb) cb();
        }}
        onCancel={() => {
          setPendingPinAction(null);
          setShowOwnerPinModal(false);
        }}
      />

      {memoPinPrompt && (
        <MemoPinModal
          open={true}
          action={memoPinPrompt.action}
          memoLabel={`Estimate Memo #${memoPinPrompt.invoice.invoice_number}`}
          storeId={memoPinPrompt.invoice.store_id || activeStore?.id || INITIAL_MOCK_STORE.id}
          invoiceIds={memoPinPrompt.action === 'delete' ? [memoPinPrompt.invoice.id] : undefined}
          storedHash={
            memoPinPrompt.action === 'modify'
              ? activeStore?.memo_modify_pin_hash ?? null
              : activeStore?.memo_delete_pin_hash ?? null
          }
          isLegacyDeleteBcrypt={
            memoPinPrompt.action === 'delete' ? Boolean(activeStore?.is_legacy_delete_bcrypt) : false
          }
          onVerified={async ({ rawPin, pinHash, deferredToServerBcrypt }) => {
            const target = memoPinPrompt.invoice;
            const targetStoreId = target.store_id || activeStore?.id || INITIAL_MOCK_STORE.id;
            if (memoPinPrompt.action === 'modify') {
              setInMemoryMemoModifyUnlock(target.id, { rawPin, pinHash });
              setMemoPinPrompt(null);
              setDetailInvoice(null);
              router.push(`/?edit=${encodeURIComponent(target.id)}`);
              return;
            }

            const isOnline =
              typeof navigator === 'undefined' ? true : navigator.onLine && isSupabaseConfigured();
            if (isOnline && supabase) {
              const { data, error } = await supabase.rpc('delete_invoice_with_pin_atomic', {
                p_store_id: targetStoreId,
                p_invoice_id: target.id,
                p_approval_pin: rawPin,
                p_reason: 'Estimate Memo deleted from Bill Register with Delete PIN',
                p_delete_pin_hash: deferredToServerBcrypt ? null : pinHash,
              });
              if (error) {
                throw new Error(formatUserError(error).message);
              }
              if (data && typeof data === 'object' && 'success' in data && !(data as any).success) {
                throw new Error((data as any).message || 'Could not delete Estimate Memo.');
              }
            } else {
              await applyOfflineMemoDelete({
                storeId: targetStoreId,
                invoiceId: target.id,
                invoiceNumber: target.invoice_number,
                reason: 'Estimate Memo deleted offline from Bill Register with Delete PIN',
                deletePinHash: pinHash,
              });
            }

            setInvoices((prev) => prev.filter((item) => item.id !== target.id));
            if (detailInvoice?.id === target.id) {
              setDetailInvoice(null);
            }
            setMemoPinPrompt(null);
            showFlash(
              `✓ Estimate Memo #${target.invoice_number} deleted${isOnline ? '' : ' (queued for sync)'}.`,
              'success'
            );
            await syncAccountingState(queryClient, targetStoreId, {
              partyId: target.party_id,
              scope: 'VOID_MEMO',
            });
          }}
          onClose={() => setMemoPinPrompt(null)}
        />
      )}

      {/* AI Bill / Memo Scanner Modal */}
      <ScanBillModal
        isOpen={showScanBillModal}
        defaultVoucherType={docScope === 'PAKKA_GST' ? 'PAKKA_GST' : 'KACCHA_ESTIMATE'}
        onClose={() => setShowScanBillModal(false)}
        onSaved={(res) => {
          showFlash(
            `Scanned ${res.invoiceType === 'PAKKA_GST' ? 'Tax Invoice' : 'Estimate Memo'} saved (${res.invoiceNumber}).`,
            'success'
          );
          void fetchInvoices();
        }}
      />
      {/* Multi-Number WhatsApp Picker Modal */}
      <WhatsAppMultiNumberModal
        isOpen={Boolean(waMultiModalState)}
        partyName={waMultiModalState?.inv.party_name || 'Customer'}
        docLabel={
          waMultiModalState
            ? `${waMultiModalState.inv.invoice_type === 'PAKKA_GST' ? 'Tax Invoice' : 'Estimate Memo'} #${waMultiModalState.inv.invoice_number}`
            : 'Document'
        }
        candidates={waMultiModalState?.candidates || []}
        onSendToPhone={(phone, existingSignedUrl) =>
          waMultiModalState
            ? dispatchInvoicePdfToPhone(waMultiModalState.inv, phone, existingSignedUrl)
            : Promise.resolve({ ok: false, error: 'Missing invoice' })
        }
        onClose={() => setWaMultiModalState(null)}
      />
    </div>
  );
}

export default function MasterInvoicesPage() {
  return (
    <ModuleErrorBoundary moduleName="Master Bill Register">
      <React.Suspense fallback={
        <div className="flex-1 flex items-center justify-center bg-slate-50 text-slate-400">
          <div className="flex flex-col items-center space-y-2">
            <FileText className="w-8 h-8 text-slate-300 animate-pulse" />
            <span className="text-xs font-semibold">Loading Master Bill Register...</span>
          </div>
        </div>
      }>
        <InvoicesPageContent />
      </React.Suspense>
    </ModuleErrorBoundary>
  );
}
