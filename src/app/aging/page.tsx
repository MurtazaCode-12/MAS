'use client';

import { ModuleErrorBoundary } from '@/components/ModuleErrorBoundary';
import React, { useState, useEffect, useCallback, useMemo } from 'react';
import Link from 'next/link';
import {
  Search,
  AlertTriangle,
  Clock,
  ArrowRight,
  Printer,
  MessageCircle,
  Mail,
  DollarSign,
} from 'lucide-react';
import { supabase, isSupabaseConfigured } from '@/lib/supabase';
import { isValidUUID } from '@/lib/offline-store';
import { INITIAL_MOCK_PARTIES, INITIAL_MOCK_STORE } from '@/lib/mock-data';
import { formatINR } from '@/lib/money';
import { useTenantConfig } from '@/context/TenantConfigContext';
import { useMasterData, invalidateFinancialState } from '@/context/MasterDataContext';
import {
  resolvePartyDispatchContacts,
  extractPartyPhoneNumbers,
  formatBillDispatchMessage,
  dispatchViaEmail,
  type PartyPhoneCandidate,
} from '@/lib/dispatch-utils';
import { generateInvoicePdfBlob, type FlexibleInvoicePdfInput } from '@/lib/pdf-blob-generator';
import { sendDocumentOnWhatsApp } from '@/lib/whatsapp-share';
import { printHtmlDocument } from '@/lib/print-engine';
import { buildAgingReportHtml } from '@/lib/invoice-templates';
import BillSettlementModal from '@/components/modals/BillSettlementModal';
import WhatsAppMultiNumberModal from '@/components/modals/WhatsAppMultiNumberModal';

export interface AgingRecord {
  party_id: string;
  party_code: string;
  party_name: string;
  phone?: string;
  credit_limit_paise: number;
  credit_days: number;
  credit_hold: boolean;
  is_blacklisted: boolean;
  total_outstanding_paise: number;
  bucket_0_30_paise: number;
  bucket_31_60_paise: number;
  bucket_61_90_paise: number;
  bucket_90_plus_paise: number;
}

export interface FollowupBillQueueItem {
  id: string;
  source: 'LIVE_INVOICE' | 'OPENING_BILL';
  docNumber: string;
  billDate: string;
  dueDate: string;
  followupDate: string;
  docType: 'PAKKA_GST' | 'KACCHA_ESTIMATE';
  partyId: string;
  partyName: string;
  whatsappNo: string;
  phoneCandidates?: PartyPhoneCandidate[];
  accountsEmail: string;
  totalPaise: number;
  paidPaise: number;
  balanceDuePaise: number;
  overdueDays: number;
  invoicePayload?: FlexibleInvoicePdfInput;
}

function addDaysIso(isoDate: string, days: number): string {
  if (!isoDate) return '';
  const d = new Date(`${isoDate}T00:00:00Z`);
  if (Number.isNaN(d.getTime())) return isoDate;
  d.setUTCDate(d.getUTCDate() + Math.max(0, days));
  return d.toISOString().split('T')[0];
}

function diffDays(targetIso: string, todayIso: string): number {
  if (!targetIso) return 0;
  const a = new Date(`${targetIso}T00:00:00Z`).getTime();
  const b = new Date(`${todayIso}T00:00:00Z`).getTime();
  if (Number.isNaN(a) || Number.isNaN(b)) return 0;
  return Math.max(0, Math.floor((b - a) / (1000 * 60 * 60 * 24)));
}

function AgingAnalysisPageContent() {
  const { activeStore } = useTenantConfig();
  const { parties, financialVersion } = useMasterData();
  const activeStoreId = activeStore?.id || INITIAL_MOCK_STORE.id;
  const activeStoreName = activeStore?.name || INITIAL_MOCK_STORE.name;

  const [agingData, setAgingData] = useState<AgingRecord[]>([]);
  const [followupBills, setFollowupBills] = useState<FollowupBillQueueItem[]>([]);
  const [searchQuery, setSearchQuery] = useState('');
  const [activeBucketFilter, setActiveBucketFilter] = useState<
    'ALL' | 'FOLLOWUP_TODAY' | 'OVER_90' | 'OVER_60' | 'ON_HOLD'
  >('FOLLOWUP_TODAY');
  const [settlementParty, setSettlementParty] = useState<{
    party_id: string;
    party_name: string;
    total_outstanding_paise: number;
  } | null>(null);
  const [flashMessage, setFlashMessage] = useState<string | null>(null);

  const loadData = useCallback(async () => {
    const todayStr = new Date().toISOString().split('T')[0];
    const partyMap = new Map(parties.map((p) => [p.id, p]));

    try {
      if (isSupabaseConfigured() && supabase) {
        const [agingRes, openInvRes, openBillsRes] = await Promise.all([
          supabase.from('view_customer_aging').select('*').order('total_outstanding_paise', { ascending: false }),
          supabase
            .from('invoices')
            .select('id, invoice_number, invoice_date, due_date, invoice_type, party_id, subtotal_paise, discount_paise, taxable_paise, cgst_paise, sgst_paise, igst_paise, round_off_paise, freight_charges_paise, packing_charges_paise, grand_total_paise, total_paise, paid_amount_paise, balance_amount_paise, balance_due_paise, payment_status, party:parties(id, name, legal_name, gstin, office_address, billing_address, address_line1, city, state, state_code, pincode, code, ac_code, phone, whatsapp_no, email, contacts_json, followup_days, credit_days, credit_limit_days), invoice_items(*)')
            .eq('store_id', activeStoreId)
            .neq('status', 'VOIDED')
            .neq('status', 'CANCELLED')
            .or('is_converted.is.null,is_converted.eq.false')
            .gt('balance_amount_paise', 0)
            .order('invoice_date', { ascending: true }),
          supabase
            .from('party_opening_bills')
            .select('*, party:parties(id, name, code, ac_code, phone, whatsapp_no, email, contacts_json, followup_days, credit_days, credit_limit_days)')
            .eq('store_id', activeStoreId)
            .in('status', ['UNPAID', 'PARTIAL'])
            .order('bill_date', { ascending: true }),
        ]);

        if (!agingRes.error && agingRes.data && agingRes.data.length > 0) {
          setAgingData(
            agingRes.data.map((d: any) => ({
              party_id: d.party_id,
              party_code: d.party_code,
              party_name: d.party_name,
              phone: d.phone,
              credit_limit_paise: Number(d.credit_limit_paise || 0),
              credit_days: Number(d.credit_days || 30),
              credit_hold: Boolean(d.credit_hold),
              is_blacklisted: Boolean(d.is_blacklisted),
              total_outstanding_paise: Number(d.total_outstanding_paise || 0),
              bucket_0_30_paise: Number(d.bucket_0_30_paise || 0),
              bucket_31_60_paise: Number(d.bucket_31_60_paise || 0),
              bucket_61_90_paise: Number(d.bucket_61_90_paise || 0),
              bucket_90_plus_paise: Number(d.bucket_90_plus_paise || 0),
            }))
          );
        }

        const queue: FollowupBillQueueItem[] = [];

        if (!openInvRes.error && openInvRes.data) {
          for (const inv of openInvRes.data as any[]) {
            const p = { ...(partyMap.get(inv.party_id) || {}), ...(inv.party || {}) };
            const fDays = Number(p?.followup_days ?? 0);
            const cDays = Number(p?.credit_days ?? p?.credit_limit_days ?? 30);
            const fDate = addDaysIso(inv.invoice_date, fDays);
            if (todayStr < fDate) continue;
            const contacts = resolvePartyDispatchContacts(p);
            const total = Number(inv.grand_total_paise || inv.total_paise || 0);
            const paid = Number(inv.paid_amount_paise || 0);
            const bal = Number(inv.balance_amount_paise ?? inv.balance_due_paise ?? Math.max(0, total - paid));
            if (bal <= 0) continue;
            const dueDt = inv.due_date || addDaysIso(inv.invoice_date, cDays);
            queue.push({
              id: inv.id,
              source: 'LIVE_INVOICE',
              docNumber: inv.invoice_number,
              billDate: inv.invoice_date,
              dueDate: dueDt,
              followupDate: fDate,
              docType: inv.invoice_type === 'KACCHA_ESTIMATE' ? 'KACCHA_ESTIMATE' : 'PAKKA_GST',
              partyId: inv.party_id,
              partyName: p?.name || 'Party',
              whatsappNo: contacts.whatsappNo,
              phoneCandidates: extractPartyPhoneNumbers(p, contacts.whatsappNo),
              accountsEmail: contacts.accountsEmail,
              totalPaise: total,
              paidPaise: paid,
              balanceDuePaise: bal,
              overdueDays: diffDays(dueDt, todayStr),
              invoicePayload: {
                id: inv.id,
                invoice_number: inv.invoice_number,
                invoice_date: inv.invoice_date,
                invoice_type: inv.invoice_type === 'KACCHA_ESTIMATE' ? 'KACCHA_ESTIMATE' : 'PAKKA_GST',
                party_name: p?.name || 'Party',
                customerLegalName: p?.legal_name || undefined,
                customerGstin: p?.gstin || undefined,
                customerAddress: p?.office_address || p?.billing_address || p?.address_line1 || undefined,
                customerState: p?.state || undefined,
                customerStateCode: p?.state_code || undefined,
                party_whatsapp: contacts.whatsappNo || p?.phone || undefined,
                party_phone: p?.phone || undefined,
                party_email: contacts.accountsEmail || undefined,
                subtotal_paise: Number(inv.subtotal_paise || total),
                discount_paise: Number(inv.discount_paise || 0),
                packing_charges_paise: Number(inv.packing_charges_paise || 0),
                freight_charges_paise: Number(inv.freight_charges_paise || 0),
                taxable_paise: Number(inv.taxable_paise || 0),
                cgst_paise: Number(inv.cgst_paise || 0),
                sgst_paise: Number(inv.sgst_paise || 0),
                igst_paise: Number(inv.igst_paise || 0),
                round_off_paise: Number(inv.round_off_paise || 0),
                total_paise: total,
                balance_amount_paise: bal,
                payment_status: inv.payment_status,
                invoice_items: Array.isArray(inv.invoice_items) ? inv.invoice_items : [],
              },
            });
          }
        }

        if (!openBillsRes.error && openBillsRes.data) {
          for (const ob of openBillsRes.data as any[]) {
            const p = { ...(partyMap.get(ob.party_id) || {}), ...(ob.party || {}) };
            const fDays = Number(p?.followup_days ?? 0);
            const cDays = Number(p?.credit_days ?? p?.credit_limit_days ?? 30);
            const fDate = addDaysIso(ob.bill_date, fDays);
            if (todayStr < fDate) continue;
            const contacts = resolvePartyDispatchContacts(p);
            const total = Number(ob.original_amount_paise || 0);
            const paid = Number(ob.paid_amount_paise || 0);
            const bal = Math.max(0, total - paid);
            if (bal <= 0) continue;
            const dueDt = ob.due_date || addDaysIso(ob.bill_date, cDays);
            queue.push({
              id: ob.id,
              source: 'OPENING_BILL',
              docNumber: ob.bill_no,
              billDate: ob.bill_date,
              dueDate: dueDt,
              followupDate: fDate,
              docType: ob.scope === 'MEMO' ? 'KACCHA_ESTIMATE' : 'PAKKA_GST',
              partyId: ob.party_id,
              partyName: p?.name || 'Party',
              whatsappNo: contacts.whatsappNo,
              phoneCandidates: extractPartyPhoneNumbers(p, contacts.whatsappNo),
              accountsEmail: contacts.accountsEmail,
              totalPaise: total,
              paidPaise: paid,
              balanceDuePaise: bal,
              overdueDays: diffDays(dueDt, todayStr),
              invoicePayload: {
                id: ob.id,
                invoice_number: ob.bill_no,
                invoice_date: ob.bill_date,
                invoice_type: ob.scope === 'MEMO' ? 'KACCHA_ESTIMATE' : 'PAKKA_GST',
                party_name: p?.name || 'Party',
                customerLegalName: p?.legal_name || undefined,
                customerGstin: p?.gstin || undefined,
                customerAddress: p?.office_address || p?.billing_address || p?.address_line1 || undefined,
                customerState: p?.state || undefined,
                customerStateCode: p?.state_code || undefined,
                party_whatsapp: contacts.whatsappNo || p?.phone || undefined,
                party_phone: p?.phone || undefined,
                party_email: contacts.accountsEmail || undefined,
                subtotal_paise: total,
                total_paise: total,
                balance_amount_paise: bal,
                is_opening_bill: true,
              },
            });
          }
        }

        setFollowupBills(queue.sort((a, b) => a.followupDate.localeCompare(b.followupDate)));
      }
    } catch (err) {
      console.warn('Error loading aging/follow-up data:', err);
    }
  }, [activeStoreId, parties]);

  useEffect(() => {
    loadData();
  }, [loadData, financialVersion]);

  const showFlash = (msg: string) => {
    setFlashMessage(msg);
    setTimeout(() => setFlashMessage(null), 3500);
  };

  const [waMultiState, setWaMultiState] = useState<{
    row: FollowupBillQueueItem;
    candidates: PartyPhoneCandidate[];
  } | null>(null);

  const sendFollowupRowToPhone = async (
    row: FollowupBillQueueItem,
    phoneNormalized: string,
    existingSignedUrl?: string | null
  ): Promise<{ ok: boolean; signedUrl?: string; error?: string; popupBlocked?: boolean }> => {
    showFlash(existingSignedUrl ? 'Opening WhatsApp...' : 'Generating & uploading PDF...');
    const pdfBlob = generateInvoicePdfBlob(
      row.invoicePayload || {
        id: row.id,
        invoiceNumber: row.docNumber,
        invoiceDate: row.billDate,
        invoiceType: row.docType,
        customerName: row.partyName,
        customerWhatsapp: phoneNormalized || row.whatsappNo || undefined,
        totalPaise: row.totalPaise,
        balanceDuePaise: row.balanceDuePaise,
        is_opening_bill: row.source === 'OPENING_BILL',
      },
      activeStore
    );

    const summaryLines = [
      `Bill Date: ${row.billDate}`,
      `Bill Total: ${formatINR(row.totalPaise)}`,
      `Paid Amount: ${formatINR(row.paidPaise)}`,
      `Balance Due: ${formatINR(row.balanceDuePaise)}`,
      row.dueDate ? `Due Date: ${row.dueDate}` : '',
      row.overdueDays > 0 ? `Overdue: ${row.overdueDays} day(s)` : '',
    ].filter(Boolean);

    const res = await sendDocumentOnWhatsApp({
      storeId: activeStoreId,
      storeName: activeStoreName,
      phone: phoneNormalized,
      partyId: row.partyId,
      partyName: row.partyName,
      docId: row.id,
      docNumber: row.docNumber,
      docType: row.docType,
      amountFormatted: formatINR(row.balanceDuePaise),
      invoiceIds: row.source === 'LIVE_INVOICE' && isValidUUID(row.id) ? [row.id] : [],
      summaryLines,
      pdfBlob,
      existingSignedUrl,
      onProgress: (m) => showFlash(m),
    });

    if (!res.ok) {
      showFlash(res.error || 'Could not dispatch WhatsApp follow-up.');
      return { ok: false, error: res.error };
    }
    showFlash(
      res.popupBlocked
        ? `PDF uploaded for ${row.partyName} — click Open WhatsApp or Copy PDF Link in the popup banner.`
        : `✓ Uploaded PDF & opened WhatsApp reminder for ${row.partyName} with 30-day link.`
    );
    return {
      ok: true,
      signedUrl: res.signedUrl,
      popupBlocked: res.popupBlocked,
    };
  };

  const handleDispatchFollowupWhatsApp = async (row: FollowupBillQueueItem) => {
    const candidates =
      row.phoneCandidates && row.phoneCandidates.length > 0
        ? row.phoneCandidates
        : extractPartyPhoneNumbers({ whatsapp_no: row.whatsappNo });
    if (candidates.length > 1) {
      setWaMultiState({ row, candidates });
      return;
    }
    await sendFollowupRowToPhone(row, candidates[0]?.normalized || row.whatsappNo);
  };

  const handleDispatchFollowupEmail = (row: FollowupBillQueueItem) => {
    const { subject, body } = formatBillDispatchMessage({
      storeName: activeStoreName,
      partyName: row.partyName,
      docNumber: row.docNumber,
      docDate: row.billDate,
      docType: row.docType,
      totalPaise: row.totalPaise,
      paidPaise: row.paidPaise,
      balanceDuePaise: row.balanceDuePaise,
      dueDate: row.dueDate,
      isReminder: true,
    });
    const res = dispatchViaEmail(row.accountsEmail, subject, body);
    showFlash(res.opened ? `Opening email draft to ${row.accountsEmail}...` : 'Email text copied to clipboard!');
  };

  const totalMarketOutstanding = agingData.reduce((acc, a) => acc + a.total_outstanding_paise, 0);
  const totalBucket030 = agingData.reduce((acc, a) => acc + a.bucket_0_30_paise, 0);
  const totalBucket3160 = agingData.reduce((acc, a) => acc + a.bucket_31_60_paise, 0);
  const totalBucket6190 = agingData.reduce((acc, a) => acc + a.bucket_61_90_paise, 0);
  const totalBucket90Plus = agingData.reduce((acc, a) => acc + a.bucket_90_plus_paise, 0);

  const filteredAging = useMemo(() => {
    return agingData.filter((a) => {
      if (searchQuery) {
        const q = searchQuery.toLowerCase();
        if (!a.party_name.toLowerCase().includes(q) && !a.party_code.toLowerCase().includes(q)) {
          return false;
        }
      }
      if (activeBucketFilter === 'OVER_90') return a.bucket_90_plus_paise > 0;
      if (activeBucketFilter === 'OVER_60') return a.bucket_61_90_paise > 0 || a.bucket_90_plus_paise > 0;
      if (activeBucketFilter === 'ON_HOLD') return a.credit_hold || a.is_blacklisted;
      return true;
    });
  }, [agingData, searchQuery, activeBucketFilter]);

  const filteredFollowups = useMemo(() => {
    if (!searchQuery.trim()) return followupBills;
    const q = searchQuery.toLowerCase().trim();
    return followupBills.filter(
      (b) =>
        b.partyName.toLowerCase().includes(q) ||
        b.docNumber.toLowerCase().includes(q)
    );
  }, [followupBills, searchQuery]);

  return (
    <div className="flex-1 bg-slate-50 p-6 flex flex-col overflow-y-auto text-xs">
      {flashMessage && (
        <div className="bg-emerald-600 text-white px-4 py-2 rounded-lg mb-3 font-bold text-xs shadow">
          {flashMessage}
        </div>
      )}

      {/* Header */}
      <div className="bg-white border border-slate-300 rounded-lg p-4 mb-4 shadow-flat-sm flex flex-wrap justify-between items-center gap-4 select-none">
        <div>
          <div className="flex items-center space-x-2">
            <Clock className="w-5 h-5 text-blue-600" />
            <h1 className="text-base font-bold text-slate-900">Recovery Desk, Follow-Up Queue &amp; Receivables Aging</h1>
          </div>
          <p className="text-slate-500 mt-1">
            Automated daily collection queue (where Today &ge; Bill Date + Follow-Up Days) alongside 0–90+ day delinquency buckets.
          </p>
        </div>

        <div className="flex items-center space-x-2">
          <button
            onClick={() => {
              const html = buildAgingReportHtml({
                storeName: activeStoreName,
                totalMarketOutstandingPaise: totalMarketOutstanding,
                bucket030Paise: totalBucket030,
                bucket3160Paise: totalBucket3160,
                bucket6190PlusPaise: totalBucket6190 + totalBucket90Plus,
                rows: filteredAging.map((r) => ({
                  partyName: r.party_name,
                  phone: r.phone,
                  totalDuePaise: r.total_outstanding_paise,
                  bucket030Paise: r.bucket_0_30_paise,
                  bucket3160Paise: r.bucket_31_60_paise,
                  bucket6190Paise: r.bucket_61_90_paise,
                  bucket90PlusPaise: r.bucket_90_plus_paise,
                })),
              });
              void printHtmlDocument(html, 'A4', 'Receivables-Aging-Report').catch((err) => {
                showFlash(err instanceof Error ? err.message : 'Unable to open print preview.');
              });
            }}
            className="bg-white hover:bg-slate-100 border border-slate-300 text-slate-700 font-semibold px-3 py-1.5 rounded flex items-center space-x-1 cursor-pointer"
          >
            <Printer className="w-3.5 h-3.5" />
            <span>Print Report</span>
          </button>
        </div>
      </div>

      {/* 5 Financial Aging Bucket Cards */}
      <div className="grid grid-cols-1 sm:grid-cols-5 gap-3 mb-4 select-none">
        <div className="bg-white border border-slate-300 p-3.5 rounded-lg shadow-flat-sm">
          <span className="text-[10px] text-slate-500 uppercase font-semibold">Total Market Due</span>
          <div className="font-mono font-bold text-base text-slate-900 mt-1">{formatINR(totalMarketOutstanding)}</div>
          <div className="text-[10px] text-slate-400 mt-0.5">{agingData.length} Accounts</div>
        </div>
        <div className="bg-white border border-amber-300 p-3.5 rounded-lg shadow-flat-sm bg-amber-50/40">
          <span className="text-[10px] text-amber-900 uppercase font-bold">Today&apos;s Follow-Up Queue</span>
          <div className="font-mono font-bold text-base text-amber-800 mt-1">
            {formatINR(followupBills.reduce((acc, b) => acc + b.balanceDuePaise, 0))}
          </div>
          <div className="text-[10px] text-amber-700 mt-0.5">{followupBills.length} Due Bills</div>
        </div>
        <div className="bg-white border border-emerald-300 p-3.5 rounded-lg shadow-flat-sm bg-emerald-50/30">
          <span className="text-[10px] text-emerald-800 uppercase font-bold">Current (0-30 Days)</span>
          <div className="font-mono font-bold text-base text-emerald-700 mt-1">{formatINR(totalBucket030)}</div>
          <div className="text-[10px] text-emerald-600 mt-0.5">Healthy credit cycle</div>
        </div>
        <div className="bg-white border border-blue-200 p-3.5 rounded-lg shadow-flat-sm bg-blue-50/30">
          <span className="text-[10px] text-blue-800 uppercase font-semibold">31-60 Days</span>
          <div className="font-mono font-bold text-base text-blue-700 mt-1">{formatINR(totalBucket3160)}</div>
          <div className="text-[10px] text-slate-500 mt-0.5">Collection follow-up</div>
        </div>
        <div className="bg-white border border-red-300 p-3.5 rounded-lg shadow-flat-sm bg-red-50/30">
          <span className="text-[10px] text-red-800 uppercase font-bold">Over 60 / 90+ Days</span>
          <div className="font-mono font-bold text-base text-red-700 mt-1">{formatINR(totalBucket6190 + totalBucket90Plus)}</div>
          <div className="text-[10px] text-red-600 mt-0.5">Credit Hold / Escalated</div>
        </div>
      </div>

      {/* Filter and Search Bar */}
      <div className="bg-white border border-slate-300 rounded-t-lg p-3 border-b-0 flex flex-wrap justify-between items-center gap-3 select-none">
        <div className="flex flex-wrap gap-1.5">
          <button
            onClick={() => setActiveBucketFilter('FOLLOWUP_TODAY')}
            className={`px-3 py-1 rounded font-bold text-xs transition-colors flex items-center space-x-1 cursor-pointer ${
              activeBucketFilter === 'FOLLOWUP_TODAY'
                ? 'bg-amber-600 text-white'
                : 'bg-amber-50 text-amber-900 border border-amber-300 hover:bg-amber-100'
            }`}
          >
            <Clock className="w-3.5 h-3.5" />
            <span>Today&apos;s Follow-Up Queue ({followupBills.length})</span>
          </button>
          <button
            onClick={() => setActiveBucketFilter('ALL')}
            className={`px-3 py-1 rounded font-semibold text-xs transition-colors cursor-pointer ${
              activeBucketFilter === 'ALL' ? 'bg-slate-800 text-white' : 'bg-slate-100 text-slate-700 hover:bg-slate-200'
            }`}
          >
            All Aging Accounts ({agingData.length})
          </button>
          <button
            onClick={() => setActiveBucketFilter('OVER_90')}
            className={`px-3 py-1 rounded font-semibold text-xs transition-colors cursor-pointer ${
              activeBucketFilter === 'OVER_90' ? 'bg-red-600 text-white' : 'bg-red-50 text-red-800 hover:bg-red-100'
            }`}
          >
            Over 90 Days Critical
          </button>
          <button
            onClick={() => setActiveBucketFilter('OVER_60')}
            className={`px-3 py-1 rounded font-semibold text-xs transition-colors cursor-pointer ${
              activeBucketFilter === 'OVER_60' ? 'bg-orange-600 text-white' : 'bg-orange-50 text-orange-800 hover:bg-orange-100'
            }`}
          >
            Over 60 Days
          </button>
          <button
            onClick={() => setActiveBucketFilter('ON_HOLD')}
            className={`px-3 py-1 rounded font-semibold text-xs transition-colors cursor-pointer ${
              activeBucketFilter === 'ON_HOLD' ? 'bg-slate-700 text-white' : 'bg-slate-100 text-slate-700 hover:bg-slate-200'
            }`}
          >
            Credit Hold / Blacklist
          </button>
        </div>

        <div className="relative">
          <Search className="absolute left-2.5 top-2 w-3.5 h-3.5 text-slate-400" />
          <input
            type="text"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder="Search party or Doc #..."
            className="pl-8 pr-3 py-1 bg-slate-50 border border-slate-300 rounded text-xs w-60 focus:bg-white focus:border-blue-600"
          />
        </div>
      </div>

      {/* Main Content Table */}
      {activeBucketFilter === 'FOLLOWUP_TODAY' ? (
        <div className="bg-white border border-slate-300 rounded-b-lg overflow-hidden shadow-flat-sm">
          <table className="w-full border-collapse text-left">
            <thead className="bg-slate-100 border-b border-slate-300 text-slate-700 text-[11px] font-semibold select-none">
              <tr>
                <th className="py-2.5 px-4">Bill Date</th>
                <th className="py-2.5 px-3">Doc #</th>
                <th className="py-2.5 px-3">Scope</th>
                <th className="py-2.5 px-4">Customer / Party</th>
                <th className="py-2.5 px-3 text-right">Bill Total (₹)</th>
                <th className="py-2.5 px-3 text-right">Balance Due (₹)</th>
                <th className="py-2.5 px-3">Follow-Up Date</th>
                <th className="py-2.5 px-3 text-center">Overdue</th>
                <th className="py-2.5 px-4 text-center">1-Click Dispatch &amp; Settle</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 text-xs">
              {filteredFollowups.length === 0 ? (
                <tr>
                  <td colSpan={9} className="py-12 text-center text-slate-400">
                    Zero open bills due for follow-up today.
                  </td>
                </tr>
              ) : (
                filteredFollowups.map((row) => (
                  <tr key={row.id} className="hover:bg-slate-50">
                    <td className="py-2.5 px-4 font-mono text-slate-600">{row.billDate}</td>
                    <td className="py-2.5 px-3 font-mono font-bold text-slate-900">
                      {row.docNumber}
                      {row.source === 'OPENING_BILL' && (
                        <span className="ml-1.5 text-[9px] bg-slate-200 text-slate-700 px-1 rounded">OPENING</span>
                      )}
                    </td>
                    <td className="py-2.5 px-3">
                      <span
                        className={`px-1.5 py-0.5 rounded text-[10px] font-bold ${
                          row.docType === 'PAKKA_GST' ? 'bg-blue-100 text-blue-800' : 'bg-amber-100 text-amber-800'
                        }`}
                      >
                        {row.docType === 'PAKKA_GST' ? 'Tax Invoice' : 'Estimate Memo'}
                      </span>
                    </td>
                    <td className="py-2.5 px-4 font-bold text-slate-900">{row.partyName}</td>
                    <td className="py-2.5 px-3 text-right font-mono text-slate-700">{formatINR(row.totalPaise)}</td>
                    <td className="py-2.5 px-3 text-right font-mono font-bold text-red-700">{formatINR(row.balanceDuePaise)}</td>
                    <td className="py-2.5 px-3 font-mono text-amber-800 font-semibold">{row.followupDate}</td>
                    <td className="py-2.5 px-3 text-center font-mono">
                      {row.overdueDays > 0 ? (
                        <span className="bg-red-100 text-red-800 px-1.5 py-0.5 rounded font-bold text-[10px]">
                          {row.overdueDays}d
                        </span>
                      ) : (
                        <span className="text-emerald-700 font-semibold text-[10px]">Due</span>
                      )}
                    </td>
                    <td className="py-2.5 px-4 text-center">
                      <div className="flex items-center justify-center space-x-1.5">
                        <button
                          type="button"
                          onClick={() => handleDispatchFollowupWhatsApp(row)}
                          className="bg-emerald-50 hover:bg-emerald-100 text-emerald-700 border border-emerald-200 px-2 py-1 rounded text-[11px] font-bold flex items-center space-x-1 cursor-pointer"
                          title="Send WhatsApp Reminder"
                        >
                          <MessageCircle className="w-3 h-3" />
                          <span>WhatsApp</span>
                        </button>
                        <button
                          type="button"
                          onClick={() => handleDispatchFollowupEmail(row)}
                          className="bg-indigo-50 hover:bg-indigo-100 text-indigo-700 border border-indigo-200 px-2 py-1 rounded text-[11px] font-bold flex items-center space-x-1 cursor-pointer"
                          title="Send Accounts Email Reminder"
                        >
                          <Mail className="w-3 h-3" />
                          <span>Email</span>
                        </button>
                        <button
                          type="button"
                          onClick={() =>
                            setSettlementParty({
                              party_id: row.partyId,
                              party_name: row.partyName,
                              total_outstanding_paise: row.balanceDuePaise,
                            })
                          }
                          className="bg-slate-800 hover:bg-slate-900 text-white px-2 py-1 rounded text-[11px] font-bold flex items-center space-x-1 cursor-pointer"
                          title="Settle Against Reference (F6)"
                        >
                          <DollarSign className="w-3 h-3" />
                          <span>Settle</span>
                        </button>
                      </div>
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      ) : (
        <div className="bg-white border border-slate-300 rounded-b-lg overflow-hidden shadow-flat-sm">
          <table className="w-full border-collapse text-left">
            <thead className="bg-slate-100 border-b border-slate-300 text-slate-700 text-[11px] font-semibold select-none">
              <tr>
                <th className="py-2.5 px-4">Customer Name</th>
                <th className="py-2.5 px-3 w-28 text-right">Credit Limit</th>
                <th className="py-2.5 px-4 text-right w-36">Total Due (₹)</th>
                <th className="py-2.5 px-3 text-right w-28">0-30 Days</th>
                <th className="py-2.5 px-3 text-right w-28">31-60 Days</th>
                <th className="py-2.5 px-3 text-right w-28">61-90 Days</th>
                <th className="py-2.5 px-3 text-right w-28">90+ Days</th>
                <th className="py-2.5 px-4 text-center w-36">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 text-xs">
              {filteredAging.length === 0 ? (
                <tr>
                  <td colSpan={8} className="py-12 text-center text-slate-400">
                    No customer balances match this aging filter.
                  </td>
                </tr>
              ) : (
                filteredAging.map((row) => (
                  <tr key={row.party_id} className="hover:bg-slate-50 transition-colors">
                    <td className="py-2.5 px-4 font-medium text-slate-900">
                      <div className="flex items-center space-x-1.5 font-bold">
                        <span>{row.party_name}</span>
                        {row.is_blacklisted && (
                          <span className="bg-red-600 text-white text-[9px] px-1 rounded font-bold">BL</span>
                        )}
                        {row.credit_hold && !row.is_blacklisted && (
                          <span className="bg-amber-500 text-slate-900 text-[9px] px-1 rounded font-bold">HOLD</span>
                        )}
                      </div>
                      <div className="text-[10px] text-slate-500 font-mono">
                        <span>Code: {row.party_code}</span>
                        {row.phone && <span> &bull; {row.phone}</span>}
                      </div>
                    </td>
                    <td className="py-2.5 px-3 text-right font-mono text-slate-600">
                      {row.credit_limit_paise > 0 ? formatINR(row.credit_limit_paise) : 'Unlimited'}
                    </td>
                    <td className="py-2.5 px-4 text-right font-mono font-bold text-slate-900 text-sm">
                      {formatINR(row.total_outstanding_paise)}
                    </td>
                    <td className="py-2.5 px-3 text-right font-mono text-emerald-700 font-medium">
                      {row.bucket_0_30_paise > 0 ? formatINR(row.bucket_0_30_paise) : '-'}
                    </td>
                    <td className="py-2.5 px-3 text-right font-mono text-blue-700 font-medium">
                      {row.bucket_31_60_paise > 0 ? formatINR(row.bucket_31_60_paise) : '-'}
                    </td>
                    <td className="py-2.5 px-3 text-right font-mono text-amber-700 font-bold">
                      {row.bucket_61_90_paise > 0 ? formatINR(row.bucket_61_90_paise) : '-'}
                    </td>
                    <td className="py-2.5 px-3 text-right font-mono text-red-700 font-bold">
                      {row.bucket_90_plus_paise > 0 ? formatINR(row.bucket_90_plus_paise) : '-'}
                    </td>
                    <td className="py-2.5 px-4 text-center">
                      <div className="flex items-center justify-center space-x-1.5">
                        <button
                          onClick={() => setSettlementParty(row)}
                          className="bg-emerald-50 hover:bg-emerald-100 text-emerald-700 border border-emerald-200 px-2 py-1 rounded text-[11px] font-semibold cursor-pointer"
                          title="Record Payment & Settle Bills"
                        >
                          Settle
                        </button>
                        <Link
                          href="/customers"
                          className="bg-slate-100 hover:bg-slate-200 text-slate-700 border border-slate-300 px-2 py-1 rounded text-[11px] font-semibold flex items-center space-x-0.5"
                          title="Open Customer Statement"
                        >
                          <span>Ledger</span>
                          <ArrowRight className="w-3 h-3 text-slate-500" />
                        </Link>
                      </div>
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      )}

      {/* Bill Settlement Modal (F6 Agst Ref across Live & Opening Bills) */}
      {settlementParty && (
        <BillSettlementModal
          partyId={settlementParty.party_id}
          partyName={settlementParty.party_name}
          partyBalancePaise={settlementParty.total_outstanding_paise}
          onClose={() => setSettlementParty(null)}
          onSettled={async () => {
            await invalidateFinancialState('PAYMENT');
            setSettlementParty(null);
            await loadData();
          }}
        />
      )}
      <WhatsAppMultiNumberModal
        isOpen={Boolean(waMultiState)}
        partyName={waMultiState?.row.partyName || 'Customer'}
        docLabel={
          waMultiState
            ? `${waMultiState.row.docType === 'PAKKA_GST' ? 'Tax Invoice' : 'Estimate Memo'} #${waMultiState.row.docNumber}`
            : 'Document'
        }
        candidates={waMultiState?.candidates || []}
        onSendToPhone={(phone, existingSignedUrl) =>
          waMultiState
            ? sendFollowupRowToPhone(waMultiState.row, phone, existingSignedUrl)
            : Promise.resolve({ ok: false, error: 'Missing row' })
        }
        onClose={() => setWaMultiState(null)}
      />
    </div>
  );
}

export default function AgingAnalysisPage() {
  return (
    <ModuleErrorBoundary moduleName="Receivables Aging">
      <AgingAnalysisPageContent />
    </ModuleErrorBoundary>
  );
}
