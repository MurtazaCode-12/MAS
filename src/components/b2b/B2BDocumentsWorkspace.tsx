'use client';

import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { useRouter } from 'next/navigation';
import Decimal from 'decimal.js';
import {
  FileText,
  Plus,
  Search,
  Printer,
  MessageCircle,
  Pencil,
  ArrowRightLeft,
  ArrowLeft,
  Save,
  Trash2,
  Loader2,
  CheckCircle2,
  AlertTriangle,
} from 'lucide-react';
import { supabase, isSupabaseConfigured } from '@/lib/supabase';
import { useTenantConfig } from '@/context/TenantConfigContext';
import { useMasterData } from '@/context/MasterDataContext';
import { computeFreightGstBreakupPaise } from '@/lib/profile-config';
import { useProfileConfig } from '@/hooks/useProfileConfig';
import { formatFullItemName } from '@/lib/item-display';
import { formatINR, toPaise, toRupees } from '@/lib/money';
import { formatUserError } from '@/lib/format-user-error';
import {
  CachedParty,
  generateUUID,
  getCachedB2BDocuments,
  saveCachedB2BDocuments,
  queueOfflineB2BDocument,
} from '@/lib/offline-store';
import { buildB2BDocumentHtml, type B2BDocType } from '@/lib/invoice-templates';
import { printHtmlDocument } from '@/lib/print-engine';
import { generateInvoicePdfBlob } from '@/lib/pdf-blob-generator';
import { sendDocumentOnWhatsApp } from '@/lib/whatsapp-share';
import BillingCustomerSelector from '@/components/billing/BillingCustomerSelector';
import DateInputDDMMYY from '@/components/DateInputDDMMYY';
import MemoPinModal from '@/components/MemoPinModal';
import AlphabeticalOverlayModal, {
  CustomerOverlayRecord,
  ItemOverlayRecord,
} from '@/components/modals/AlphabeticalOverlayModal';
import ModuleComingSoon from '@/components/layout/ModuleComingSoon';

interface B2BDocItem {
  product_id: string | null;
  variant_id: string | null;
  product_name: string;
  sku: string;
  hsn_code: string;
  uom_code: string;
  quantity: number;
  list_price_paise: number;
  unit_rate_paise: number;
  discount_percent: number;
  discount_paise: number;
  taxable_amount_paise: number;
  gst_rate: number;
  cgst_paise: number;
  sgst_paise: number;
  igst_paise: number;
  total_paise: number;
}

const DOC_META: Record<
  B2BDocType,
  { title: string; singular: string; prefix: string; convertible: boolean; subtitle: string }
> = {
  QUOTATION: {
    title: 'Quotations',
    singular: 'Quotation',
    prefix: 'QTN',
    convertible: true,
    subtitle: 'Non-posting customer price quotes with 1-click Tax Invoice conversion.',
  },
  PROFORMA_INVOICE: {
    title: 'Proforma Invoices',
    singular: 'Proforma Invoice',
    prefix: 'PI',
    convertible: true,
    subtitle: 'Non-statutory proforma invoices with zero stock or ledger impact.',
  },
  PURCHASE_ORDER: {
    title: 'Purchase Orders',
    singular: 'Purchase Order',
    prefix: 'PO',
    convertible: false,
    subtitle: 'Supplier purchase orders (non-posting commercial orders).',
  },
  CUSTOMER_PO: {
    title: 'Received Customer POs',
    singular: 'Customer PO',
    prefix: 'CPO',
    convertible: true,
    subtitle: 'Record incoming buyer POs and convert to Tax Invoice in 1 click.',
  },
};

export default function B2BDocumentsWorkspace({ docType }: { docType: B2BDocType }) {
  const router = useRouter();
  const { activeStore, isReadOnlyLicense } = useTenantConfig();
  const { parties, products } = useMasterData();
  const { enable_b2b_documents, enable_extended_pricing } = useProfileConfig();
  const meta = DOC_META[docType];

  const [docs, setDocs] = useState<Array<Record<string, any>>>([]);
  const [loading, setLoading] = useState(true);
  const [searchQuery, setSearchQuery] = useState('');
  const [flash, setFlash] = useState<{ type: 'success' | 'error'; text: string } | null>(null);
  const [docToDelete, setDocToDelete] = useState<Record<string, any> | null>(null);

  // Editor state
  const [isEditing, setIsEditing] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [docNumber, setDocNumber] = useState<string>('');
  const [docDate, setDocDate] = useState<string>(() => new Date().toISOString().split('T')[0]);
  const [selectedParty, setSelectedParty] = useState<CachedParty | null>(null);
  const [billToAddress, setBillToAddress] = useState('');
  const [shipToAddress, setShipToAddress] = useState('');
  const [shipSameAsBillTo, setShipSameAsBillTo] = useState(true);
  const [customerPoNo, setCustomerPoNo] = useState('');
  const [customerPoDate, setCustomerPoDate] = useState('');
  const [transportName, setTransportName] = useState('');
  const [ewayBillNo, setEwayBillNo] = useState('');
  const [freightRupees, setFreightRupees] = useState('');
  const [freightGstPercent, setFreightGstPercent] = useState(18);
  const [discountPercent, setDiscountPercent] = useState(0);
  const [termsConditions, setTermsConditions] = useState('');
  const hasStoreBankDetails = Boolean(
    activeStore?.bank_name ||
      activeStore?.bank_account_no ||
      activeStore?.bank_ifsc ||
      activeStore?.bank_branch ||
      activeStore?.upi_id
  );
  const [showStampSignature, setShowStampSignature] = useState(true);
  const [showBankDetails, setShowBankDetails] = useState(() => hasStoreBankDetails);
  const [remarks, setRemarks] = useState('');
  const [items, setItems] = useState<B2BDocItem[]>([]);
  const [saving, setSaving] = useState(false);

  const [showCustomerModal, setShowCustomerModal] = useState(false);
  const [showItemModal, setShowItemModal] = useState(false);

  const loadDocuments = useCallback(async () => {
    if (!activeStore?.id) return;
    setLoading(true);
    try {
      const isOnline =
        typeof navigator !== 'undefined' && navigator.onLine && isSupabaseConfigured() && supabase;
      if (isOnline && supabase) {
        const { data, error } = await supabase
          .from('b2b_documents')
          .select('*, b2b_document_items(*)')
          .eq('store_id', activeStore.id)
          .eq('doc_type', docType)
          .order('doc_date', { ascending: false })
          .order('created_at', { ascending: false });
        if (error) throw error;
        const rows = Array.isArray(data) ? data : [];
        setDocs(rows);
        await saveCachedB2BDocuments(rows);
      } else {
        const cached = await getCachedB2BDocuments(activeStore.id, docType);
        setDocs(cached);
      }
    } catch (err) {
      setFlash({ type: 'error', text: formatUserError(err).message });
      const cached = await getCachedB2BDocuments(activeStore.id, docType);
      setDocs(cached);
    } finally {
      setLoading(false);
    }
  }, [activeStore?.id, docType]);

  useEffect(() => {
    if (enable_b2b_documents) {
      void loadDocuments();
    }
  }, [enable_b2b_documents, loadDocuments]);

  const customerOverlayRecords = useMemo<CustomerOverlayRecord[]>(
    () =>
      parties.map((p) => ({
        id: p.id,
        name: p.name,
        phone: p.phone,
        area_name: p.area_name,
        district_name: p.district_name,
        current_balance_paise: Number(p.current_balance_paise || 0),
        raw: p,
      })),
    [parties]
  );

  const itemOverlayRecords = useMemo<ItemOverlayRecord[]>(() => {
    const out: ItemOverlayRecord[] = [];
    for (const p of products) {
      if (p.deleted_at || p.is_active === false) continue;
      const activeVars = (p.variants || []).filter((v) => !v.deleted_at && !v.is_hidden && v.is_active !== false);
      if (activeVars.length > 0) {
        for (const v of activeVars) {
          out.push({
            id: v.id,
            product_id: p.id,
            size_id: v.id,
            variant_id: v.id,
            name: `${p.name}${v.variant_type && v.variant_type !== 'Standard' ? ` - ${v.variant_type}` : ''}${v.size && v.size !== 'Standard' ? ` (${v.size})` : ''}`,
            product_name: p.name,
            variant_type: v.variant_type || 'Standard',
            size_name: v.size || 'Standard',
            item_code: p.item_code || p.sku || '',
            variant_code: v.variant_code || v.sku || '',
            uom_code: v.uom || p.base_uom_code || 'PCS',
            taxable_rate_paise: Number(v.taxable_rate_paise || p.taxable_rate_paise || 0),
            memo_rate_paise: Number(v.memo_rate_paise || p.memo_rate_paise || 0),
            gst_rate: Number(v.gst_rate ?? p.gst_rate ?? 18),
            available_stock: Number(v.current_stock_base_qty ?? 0),
            hsn_code: v.hsn_code || p.hsn_code || '8536',
            rawProduct: p,
            rawVariant: v,
          });
        }
      } else {
        out.push({
          id: p.id,
          product_id: p.id,
          size_id: null,
          variant_id: null,
          name: p.name,
          product_name: p.name,
          item_code: p.item_code || p.sku || '',
          uom_code: p.base_uom_code || 'PCS',
          taxable_rate_paise: Number(p.taxable_rate_paise || 0),
          memo_rate_paise: Number(p.memo_rate_paise || 0),
          gst_rate: Number(p.gst_rate ?? 18),
          available_stock: Number(p.current_stock_base_qty ?? 0),
          hsn_code: p.hsn_code || '8536',
          rawProduct: p,
        });
      }
    }
    return out;
  }, [products]);

  const isInterstate = Boolean(
    selectedParty?.state_code &&
      activeStore?.state_code &&
      selectedParty.state_code !== activeStore.state_code
  );

  const recalcItem = useCallback(
    (it: B2BDocItem): B2BDocItem => {
      const gross = new Decimal(it.quantity || 0)
        .mul(it.unit_rate_paise || 0)
        .toDecimalPlaces(0, Decimal.ROUND_HALF_UP)
        .toNumber();
      const disc = new Decimal(gross)
        .mul(it.discount_percent || 0)
        .div(100)
        .toDecimalPlaces(0, Decimal.ROUND_HALF_UP)
        .toNumber();
      const taxable = Math.max(0, gross - disc);
      const gst = Number(it.gst_rate || 0);
      let cgst = 0;
      let sgst = 0;
      let igst = 0;
      if (gst > 0 && taxable > 0) {
        if (isInterstate) {
          igst = new Decimal(taxable).mul(gst).div(100).toDecimalPlaces(0, Decimal.ROUND_HALF_UP).toNumber();
        } else {
          const half = new Decimal(taxable).mul(gst).div(200).toDecimalPlaces(0, Decimal.ROUND_HALF_UP).toNumber();
          cgst = half;
          sgst = half;
        }
      }
      return {
        ...it,
        discount_paise: disc,
        taxable_amount_paise: taxable,
        cgst_paise: cgst,
        sgst_paise: sgst,
        igst_paise: igst,
        total_paise: taxable + cgst + sgst + igst,
      };
    },
    [isInterstate]
  );

  const totals = useMemo(() => {
    const grossSubtotal = items.reduce(
      (s, it) =>
        s +
        new Decimal(it.quantity || 0)
          .mul(it.unit_rate_paise || 0)
          .toDecimalPlaces(0, Decimal.ROUND_HALF_UP)
          .toNumber(),
      0
    );
    const itemsTaxable = items.reduce((s, it) => s + it.taxable_amount_paise, 0);
    const docDiscountPaise = new Decimal(itemsTaxable)
      .mul(discountPercent || 0)
      .div(100)
      .toDecimalPlaces(0, Decimal.ROUND_HALF_UP)
      .toNumber();
    const taxableAfterDocDisc = Math.max(0, itemsTaxable - docDiscountPaise);
    const itemsCgst = items.reduce((s, it) => s + it.cgst_paise, 0);
    const itemsSgst = items.reduce((s, it) => s + it.sgst_paise, 0);
    const itemsIgst = items.reduce((s, it) => s + it.igst_paise, 0);
    const freightPaise = toPaise(freightRupees || 0);
    const fBreakup = computeFreightGstBreakupPaise(freightPaise, freightGstPercent, isInterstate);
    const cgstPaise = itemsCgst + fBreakup.cgstPaise;
    const sgstPaise = itemsSgst + fBreakup.sgstPaise;
    const igstPaise = itemsIgst + fBreakup.igstPaise;
    const grandTotalPaise = taxableAfterDocDisc + freightPaise + cgstPaise + sgstPaise + igstPaise;
    return {
      grossSubtotal,
      docDiscountPaise,
      taxableAmountPaise: taxableAfterDocDisc,
      freightPaise,
      freightGstPaise: fBreakup.freightGstPaise,
      cgstPaise,
      sgstPaise,
      igstPaise,
      grandTotalPaise,
    };
  }, [items, discountPercent, freightRupees, freightGstPercent, isInterstate]);

  const startNewDoc = () => {
    setEditingId(null);
    setDocNumber(`${meta.prefix}/AUTO`);
    setDocDate(new Date().toISOString().split('T')[0]);
    setSelectedParty(null);
    setBillToAddress('');
    setShipToAddress('');
    setShipSameAsBillTo(true);
    setCustomerPoNo('');
    setCustomerPoDate('');
    setTransportName('');
    setEwayBillNo('');
    setFreightRupees('');
    setFreightGstPercent(18);
    setDiscountPercent(0);
    setTermsConditions(activeStore?.default_terms_conditions || '');
    setShowStampSignature(true);
    setShowBankDetails(hasStoreBankDetails);
    setRemarks('');
    setItems([]);
    setIsEditing(true);
  };

  const openExistingDoc = (doc: Record<string, any>) => {
    const matchedParty = parties.find((p) => p.id === doc.party_id) || null;
    setEditingId(doc.id);
    setDocNumber(doc.doc_number || '');
    setDocDate(String(doc.doc_date || '').slice(0, 10) || new Date().toISOString().split('T')[0]);
    setSelectedParty(
      matchedParty ||
        ({
          id: doc.party_id || '',
          name: doc.party_name || 'Party',
          gstin: doc.party_gstin || '',
          state_code: doc.party_state_code || '27',
        } as CachedParty)
    );
    setBillToAddress(doc.bill_to_address || '');
    setShipToAddress(doc.ship_to_address || '');
    setShipSameAsBillTo(!doc.ship_to_address || doc.ship_to_address === doc.bill_to_address);
    setCustomerPoNo(doc.customer_po_no || '');
    setCustomerPoDate(doc.customer_po_date || '');
    setTransportName(doc.transport_name || '');
    setEwayBillNo(doc.eway_bill_no || '');
    setFreightRupees(Number(doc.freight_paise || 0) > 0 ? toRupees(Number(doc.freight_paise)) : '');
    setFreightGstPercent(Number(doc.freight_gst_percent || 0));
    setDiscountPercent(Number(doc.discount_percent || 0));
    setTermsConditions(doc.terms_conditions || '');
    setShowStampSignature(doc.show_stamp_signature !== false);
    setShowBankDetails(doc.show_bank_details !== false && hasStoreBankDetails);
    setRemarks(doc.remarks || '');
    const rawItems = Array.isArray(doc.b2b_document_items) ? doc.b2b_document_items : [];
    setItems(
      rawItems.map((it: any) => ({
        product_id: it.product_id || null,
        variant_id: it.variant_id || null,
        product_name: it.product_name || 'Item',
        sku: it.sku || '',
        hsn_code: it.hsn_code || '8536',
        uom_code: it.uom_code || 'PCS',
        quantity: Number(it.quantity || 1),
        list_price_paise: Number(it.list_price_paise || 0),
        unit_rate_paise: Number(it.unit_rate_paise || 0),
        discount_percent: Number(it.discount_percent || 0),
        discount_paise: Number(it.discount_paise || 0),
        taxable_amount_paise: Number(it.taxable_amount_paise || 0),
        gst_rate: Number(it.gst_rate || 0),
        cgst_paise: Number(it.cgst_paise || 0),
        sgst_paise: Number(it.sgst_paise || 0),
        igst_paise: Number(it.igst_paise || 0),
        total_paise: Number(it.total_paise || 0),
      }))
    );
    setIsEditing(true);
  };

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!activeStore?.id || isReadOnlyLicense) return;
    if (!selectedParty?.name) {
      setFlash({ type: 'error', text: 'Select a Party before saving.' });
      return;
    }
    if (items.length === 0) {
      setFlash({ type: 'error', text: 'Add at least one item before saving.' });
      return;
    }

    setSaving(true);
    setFlash(null);
    const idemp = generateUUID();
    const payload: Record<string, any> = {
      id: editingId || undefined,
      store_id: activeStore.id,
      doc_type: docType,
      doc_number: editingId ? docNumber : undefined,
      doc_date: docDate,
      party_id: selectedParty.id || null,
      party_name: selectedParty.name,
      party_gstin: selectedParty.gstin || null,
      party_state_code: selectedParty.state_code || activeStore.state_code || '27',
      bill_to_address: billToAddress.trim() || null,
      ship_to_address: shipToAddress.trim() || null,
      customer_po_no: customerPoNo.trim() || null,
      customer_po_date: customerPoDate.trim() || null,
      transport_name: transportName.trim() || null,
      eway_bill_no: ewayBillNo.trim() || null,
      subtotal_paise: totals.grossSubtotal,
      discount_paise: totals.docDiscountPaise,
      discount_percent: discountPercent,
      taxable_amount_paise: totals.taxableAmountPaise,
      cgst_paise: totals.cgstPaise,
      sgst_paise: totals.sgstPaise,
      igst_paise: totals.igstPaise,
      freight_paise: totals.freightPaise,
      freight_gst_percent: freightGstPercent,
      freight_gst_paise: totals.freightGstPaise,
      grand_total_paise: totals.grandTotalPaise,
      terms_conditions: termsConditions.trim() || null,
      show_stamp_signature: showStampSignature,
      show_bank_details: showBankDetails,
      remarks: remarks.trim() || null,
      idempotency_key: idemp,
      items,
    };

    try {
      const isOnline =
        typeof navigator !== 'undefined' && navigator.onLine && isSupabaseConfigured() && supabase;
      if (isOnline && supabase) {
        const { data, error } = await supabase.rpc('save_b2b_document_atomic', {
          p_payload: payload,
        });
        if (error) throw error;
        const savedNo = (data as any)?.doc_number || docNumber;
        setFlash({ type: 'success', text: `Saved ${meta.singular} ${savedNo}` });
      } else {
        await queueOfflineB2BDocument(activeStore.id, {
          ...payload,
          doc_number: editingId ? docNumber : `OFFLINE-${meta.prefix}-${Date.now().toString().slice(-4)}`,
          b2b_document_items: items,
        });
        setFlash({ type: 'success', text: `Saved ${meta.singular} offline (queued for sync).` });
      }
      setIsEditing(false);
      await loadDocuments();
    } catch (err) {
      setFlash({ type: 'error', text: formatUserError(err).message });
    } finally {
      setSaving(false);
    }
  };

  const toPrintPayload = (doc: Record<string, any>) => {
    const docItems = Array.isArray(doc.b2b_document_items) ? doc.b2b_document_items : [];
    return {
      docType,
      invoiceNumber: doc.doc_number,
      invoiceType: 'PAKKA_GST' as const,
      invoiceDate: doc.doc_date,
      customerName: doc.party_name,
      customerGstin: doc.party_gstin,
      customerAddress: doc.bill_to_address,
      customerShippingAddress: doc.ship_to_address,
      billToAddress: doc.bill_to_address,
      shipToAddress: doc.ship_to_address,
      ewayBillNo: doc.eway_bill_no,
      customerPoNo: doc.customer_po_no,
      customerPoDate: doc.customer_po_date,
      transporterName: doc.transport_name,
      freightChargesPaise: Number(doc.freight_paise || 0),
      freightGstPercent: Number(doc.freight_gst_percent || 0),
      freightGstPaise: Number(doc.freight_gst_paise || 0),
      subtotalPaise: Number(doc.subtotal_paise || 0),
      discountPaise: Number(doc.discount_paise || 0),
      taxablePaise: Number(doc.taxable_amount_paise || 0),
      cgstPaise: Number(doc.cgst_paise || 0),
      sgstPaise: Number(doc.sgst_paise || 0),
      igstPaise: Number(doc.igst_paise || 0),
      roundOffPaise: 0,
      totalPaise: Number(doc.grand_total_paise || 0),
      paymentMode: 'CREDIT',
      termsConditions: doc.terms_conditions,
      showStampSignature: doc.show_stamp_signature !== false,
      showBankDetails: doc.show_bank_details !== false,
      items: docItems.map((it: any) => ({
        name: it.product_name,
        uom: it.uom_code || 'PCS',
        qty: Number(it.quantity || 1),
        unitRatePaise: Number(it.unit_rate_paise || 0),
        discountType: 'PERCENT' as const,
        discountValue: Number(it.discount_percent || 0),
        discountPaise: Number(it.discount_paise || 0),
        taxablePaise: Number(it.taxable_amount_paise || 0),
        gstRate: Number(it.gst_rate || 0),
        totalPaise: Number(it.total_paise || 0),
        hsn: it.hsn_code || '8536',
      })),
    };
  };

  const handlePrintDoc = async (doc: Record<string, any>) => {
    const html = buildB2BDocumentHtml(toPrintPayload(doc), activeStore || {});
    await printHtmlDocument(html, 'A4', doc.doc_number || meta.singular);
  };

  const handleWhatsAppDoc = async (doc: Record<string, any>) => {
    const party = parties.find((p) => p.id === doc.party_id) || null;
    const phone = party?.whatsapp_no || party?.phone || '';
    const payload = toPrintPayload(doc);
    const blob = generateInvoicePdfBlob(payload, activeStore, party, 'A4');
    await sendDocumentOnWhatsApp({
      storeId: activeStore.id,
      storeName: activeStore.trade_name || activeStore.name || 'MAS',
      partyId: party?.id,
      partyName: doc.party_name,
      docId: doc.id,
      docNumber: doc.doc_number,
      docType: docType,
      phone,
      amountFormatted: formatINR(Number(doc.grand_total_paise || 0)),
      pdfBlob: blob,
    });
  };

  if (!enable_b2b_documents) {
    return (
      <ModuleComingSoon
        moduleName={meta.title}
        description="B2B Documents Pack is not enabled for this store profile."
      />
    );
  }

  const filteredDocs = docs.filter((d) => {
    const q = searchQuery.trim().toLowerCase();
    if (!q) return true;
    return (
      String(d.doc_number || '').toLowerCase().includes(q) ||
      String(d.party_name || '').toLowerCase().includes(q) ||
      String(d.customer_po_no || '').toLowerCase().includes(q)
    );
  });

  if (isEditing) {
    return (
      <div className="flex-1 bg-teal-50/50 p-4 lg:p-6 overflow-y-auto text-[15px]">
        <div className="max-w-6xl mx-auto bg-white border-2 border-teal-300 rounded-xl overflow-hidden">
          <div className="px-5 py-3.5 border-b-2 border-teal-300 bg-teal-100 flex items-center justify-between">
            <div className="flex items-center gap-3">
              <button
                type="button"
                onClick={() => setIsEditing(false)}
                className="h-9 px-3 rounded-[6px] border border-[#CBD5E1] bg-white hover:bg-[#F1F5F9] text-xs font-semibold text-[#0F172A] inline-flex items-center gap-1.5 cursor-pointer"
              >
                <ArrowLeft className="w-3.5 h-3.5" />
                <span>Back</span>
              </button>
              <div>
                <h1 className="text-base font-bold text-[#0F172A]">
                  {editingId ? `Edit ${meta.singular} ${docNumber}` : `New ${meta.singular}`}
                </h1>
                <p className="text-[11px] text-[#64748B]">Non-posting commercial document (zero stock &amp; ledger impact)</p>
              </div>
            </div>
          </div>

          <form onSubmit={handleSave} className="p-5 space-y-4">
            {flash && (
              <div
                className={`px-3.5 py-2 rounded-[6px] border text-xs font-medium flex items-center gap-2 ${
                  flash.type === 'success'
                    ? 'bg-[#ECFDF5] border-emerald-200 text-[#047857]'
                    : 'bg-[#FEF2F2] border-red-200 text-[#B91C1C]'
                }`}
              >
                {flash.type === 'success' ? <CheckCircle2 className="w-4 h-4" /> : <AlertTriangle className="w-4 h-4" />}
                <span>{flash.text}</span>
              </div>
            )}

            <div className="grid grid-cols-1 md:grid-cols-4 gap-3">
              <div className="md:col-span-2">
                <label className="block text-xs font-semibold text-[#0F172A] mb-1">Party / Customer *</label>
                <button
                  type="button"
                  onClick={() => setShowCustomerModal(true)}
                  className="w-full h-10 px-3 border border-[#CBD5E1] rounded-[6px] bg-white text-left text-sm font-semibold text-[#0F172A] flex items-center justify-between cursor-pointer"
                >
                  <span>{selectedParty?.name || 'Select Party...'}</span>
                  <span className="text-xs text-[#2563EB]">Choose</span>
                </button>
              </div>
              <div>
                <label className="block text-xs font-semibold text-[#0F172A] mb-1">Document Date</label>
                <DateInputDDMMYY
                  value={docDate}
                  onChange={(nextIso) => setDocDate(nextIso)}
                  className="w-full h-10 bg-white border border-[#CBD5E1] rounded-[6px]"
                />
              </div>
              <div>
                <label className="block text-xs font-semibold text-[#0F172A] mb-1">Customer PO No.</label>
                <input
                  type="text"
                  value={customerPoNo}
                  onChange={(e) => setCustomerPoNo(e.target.value)}
                  placeholder="Optional"
                  className="w-full h-10 px-3 border border-[#CBD5E1] rounded-[6px] text-sm text-[#0F172A]"
                />
              </div>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
              <div>
                <label className="block text-xs font-semibold text-[#0F172A] mb-1">Bill To Address</label>
                <textarea
                  rows={2}
                  value={billToAddress}
                  onChange={(e) => {
                    setBillToAddress(e.target.value);
                    if (shipSameAsBillTo) setShipToAddress(e.target.value);
                  }}
                  className="w-full px-3 py-1.5 border border-[#CBD5E1] rounded-[6px] text-xs text-[#0F172A]"
                />
              </div>
              <div>
                <div className="flex items-center justify-between mb-1">
                  <label className="text-xs font-semibold text-[#0F172A]">Ship To Address</label>
                  <label className="inline-flex items-center gap-1 text-[11px] text-[#475569] cursor-pointer">
                    <input
                      type="checkbox"
                      checked={shipSameAsBillTo}
                      onChange={(e) => {
                        setShipSameAsBillTo(e.target.checked);
                        if (e.target.checked) setShipToAddress(billToAddress);
                      }}
                      className="accent-[#2563EB]"
                    />
                    <span>Same as Bill To</span>
                  </label>
                </div>
                <textarea
                  rows={2}
                  disabled={shipSameAsBillTo}
                  value={shipToAddress}
                  onChange={(e) => setShipToAddress(e.target.value)}
                  className="w-full px-3 py-1.5 border border-[#CBD5E1] rounded-[6px] text-xs text-[#0F172A] disabled:bg-[#F8FAFC]"
                />
              </div>
              <div className="grid grid-cols-2 gap-2">
                <div>
                  <label className="block text-xs font-semibold text-[#0F172A] mb-1">Customer PO Date</label>
                  <DateInputDDMMYY
                    value={customerPoDate}
                    onChange={(nextIso) => setCustomerPoDate(nextIso)}
                    className="w-full h-10 bg-white border border-[#CBD5E1] rounded-[6px]"
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-[#0F172A] mb-1">Transport</label>
                  <input
                    type="text"
                    value={transportName}
                    onChange={(e) => setTransportName(e.target.value)}
                    placeholder="Optional"
                    className="w-full h-10 px-2 border border-[#CBD5E1] rounded-[6px] text-xs text-[#0F172A]"
                  />
                </div>
              </div>
            </div>

            {/* Line Items Table */}
            <div className="border border-[#E2E8F0] rounded-[6px] overflow-x-auto">
              <div className="px-3 py-2 bg-[#F8FAFC] border-b border-[#E2E8F0] flex items-center justify-between">
                <span className="text-xs font-bold text-[#0F172A]">Line Items ({items.length})</span>
                <button
                  type="button"
                  onClick={() => setShowItemModal(true)}
                  className="h-8 px-3 rounded-[6px] bg-[#2563EB] hover:bg-[#1D4ED8] text-white text-xs font-semibold inline-flex items-center gap-1 cursor-pointer"
                >
                  <Plus className="w-3.5 h-3.5" />
                  <span>Add Item</span>
                </button>
              </div>
              <table className="w-full text-left border-collapse text-xs">
                <thead className="bg-teal-200/70 border-b-2 border-teal-300 text-slate-900 text-[15px] font-bold">
                  <tr>
                    <th className="py-2 px-3">#</th>
                    <th className="py-2 px-3">Product</th>
                    <th className="py-2 px-2 text-right">Qty</th>
                    <th className="py-2 px-2 text-right">Rate ₹</th>
                    <th className="py-2 px-2 text-right">Disc %</th>
                    <th className="py-2 px-2 text-right">GST %</th>
                    <th className="py-2 px-3 text-right">Total</th>
                    <th className="py-2 px-2 text-center">Del</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#E2E8F0]">
                  {items.map((it, idx) => (
                    <tr key={idx}>
                      <td className="py-2 px-3 font-mono">{idx + 1}</td>
                      <td className="py-2 px-3 font-semibold text-[#0F172A]">{it.product_name}</td>
                      <td className="py-2 px-2 text-right">
                        <input
                          type="number"
                          step="any"
                          min="0.001"
                          value={it.quantity}
                          onChange={(e) => {
                            const qty = Math.max(0.001, Number(e.target.value || 1));
                            setItems((prev) =>
                              prev.map((row, i) => (i === idx ? recalcItem({ ...row, quantity: qty }) : row))
                            );
                          }}
                          className="w-20 h-8 px-2 border border-[#CBD5E1] rounded text-right font-mono tabular-nums"
                        />
                      </td>
                      <td className="py-2 px-2 text-right">
                        <input
                          type="number"
                          step="any"
                          min="0"
                          value={toRupees(it.unit_rate_paise)}
                          onChange={(e) => {
                            const ratePaise = toPaise(e.target.value);
                            setItems((prev) =>
                              prev.map((row, i) =>
                                i === idx ? recalcItem({ ...row, unit_rate_paise: ratePaise }) : row
                              )
                            );
                          }}
                          className="w-24 h-8 px-2 border border-[#CBD5E1] rounded text-right font-mono tabular-nums"
                        />
                      </td>
                      <td className="py-2 px-2 text-right">
                        <input
                          type="number"
                          step="any"
                          min="0"
                          max="100"
                          value={it.discount_percent}
                          onChange={(e) => {
                            const dp = Math.min(100, Math.max(0, Number(e.target.value || 0)));
                            setItems((prev) =>
                              prev.map((row, i) =>
                                i === idx ? recalcItem({ ...row, discount_percent: dp }) : row
                              )
                            );
                          }}
                          className="w-16 h-8 px-2 border border-[#CBD5E1] rounded text-right font-mono tabular-nums"
                        />
                        {enable_extended_pricing && it.discount_paise > 0 && (
                          <div className="text-[10px] font-mono text-[#B45309] tabular-nums">
                            {it.discount_percent}% ({formatINR(it.discount_paise)})
                          </div>
                        )}
                      </td>
                      <td className="py-2 px-2 text-right font-mono">{it.gst_rate}%</td>
                      <td className="py-2 px-3 text-right font-mono font-bold tabular-nums">
                        {formatINR(it.total_paise)}
                      </td>
                      <td className="py-2 px-2 text-center">
                        <button
                          type="button"
                          onClick={() => setItems((prev) => prev.filter((_, i) => i !== idx))}
                          className="p-1 text-[#94A3B8] hover:text-[#B91C1C] cursor-pointer"
                        >
                          <Trash2 className="w-4 h-4" />
                        </button>
                      </td>
                    </tr>
                  ))}
                  {items.length === 0 && (
                    <tr>
                      <td colSpan={8} className="py-6 text-center text-xs text-[#64748B]">
                        No items added yet. Click &ldquo;Add Item&rdquo; above.
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>

            {/* Footer Totals */}
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4 pt-2">
              <div className="space-y-2">
                <div className="grid grid-cols-3 gap-2">
                  <div>
                    <label className="block text-[11px] font-semibold text-[#334155] mb-1">Doc Disc %</label>
                    <input
                      type="number"
                      step="any"
                      min="0"
                      max="100"
                      value={discountPercent}
                      onChange={(e) => setDiscountPercent(Math.min(100, Math.max(0, Number(e.target.value || 0))))}
                      className="w-full h-9 px-2 border border-[#CBD5E1] rounded-[6px] text-right font-mono text-xs"
                    />
                  </div>
                  <div>
                    <label className="block text-[11px] font-semibold text-[#334155] mb-1">Freight ₹</label>
                    <input
                      type="number"
                      step="any"
                      min="0"
                      value={freightRupees}
                      onChange={(e) => setFreightRupees(e.target.value)}
                      className="w-full h-9 px-2 border border-[#CBD5E1] rounded-[6px] text-right font-mono text-xs"
                    />
                  </div>
                  <div>
                    <label className="block text-[11px] font-semibold text-[#334155] mb-1">Freight GST %</label>
                    <select
                      value={String(freightGstPercent)}
                      onChange={(e) => setFreightGstPercent(Number(e.target.value || 0))}
                      className="w-full h-9 px-2 border border-[#CBD5E1] rounded-[6px] font-mono text-xs"
                    >
                      {[0, 5, 12, 18, 28].map((s) => (
                        <option key={s} value={String(s)}>
                          {s}%
                        </option>
                      ))}
                    </select>
                  </div>
                </div>
                <div>
                  <label className="block text-[11px] font-semibold text-[#334155] mb-1">Terms &amp; Conditions</label>
                  <textarea
                    rows={2}
                    value={termsConditions}
                    onChange={(e) => setTermsConditions(e.target.value)}
                    className="w-full px-2.5 py-1.5 border border-[#CBD5E1] rounded-[6px] text-xs"
                  />
                </div>
                <div className="flex flex-wrap items-center gap-4">
                  <label className="inline-flex items-center gap-2 text-xs font-semibold text-[#0F172A] cursor-pointer">
                    <input
                      type="checkbox"
                      checked={showStampSignature}
                      onChange={(e) => setShowStampSignature(e.target.checked)}
                      className="accent-[#2563EB]"
                    />
                    <span>Include Stamp &amp; Signature on A4 Print</span>
                  </label>
                  <label className="inline-flex items-center gap-2 text-xs font-semibold text-[#0F172A] cursor-pointer">
                    <input
                      type="checkbox"
                      checked={showBankDetails}
                      onChange={(e) => setShowBankDetails(e.target.checked)}
                      className="accent-[#2563EB]"
                    />
                    <span>Show Bank Details</span>
                  </label>
                </div>
              </div>

              <div className="bg-[#F8FAFC] border border-[#E2E8F0] rounded-[6px] p-4 space-y-1.5 text-xs">
                <div className="flex justify-between">
                  <span className="text-[#475569]">Taxable Amount</span>
                  <span className="font-mono font-semibold tabular-nums">{formatINR(totals.taxableAmountPaise)}</span>
                </div>
                <div className="flex justify-between">
                  <span className="text-[#475569]">Total GST (incl. Freight GST)</span>
                  <span className="font-mono font-semibold tabular-nums">
                    {formatINR(totals.cgstPaise + totals.sgstPaise + totals.igstPaise)}
                  </span>
                </div>
                <div className="flex justify-between border-t border-[#CBD5E1] pt-2 text-base font-extrabold text-[#0F172A]">
                  <span>Grand Total</span>
                  <span className="font-mono tabular-nums">{formatINR(totals.grandTotalPaise)}</span>
                </div>
                <div className="pt-3 flex justify-end gap-2">
                  <button
                    type="button"
                    onClick={() => setIsEditing(false)}
                    className="h-10 px-4 rounded-[6px] border border-[#CBD5E1] bg-white text-xs font-semibold text-[#475569] cursor-pointer"
                  >
                    Cancel
                  </button>
                  <button
                    type="submit"
                    disabled={saving || isReadOnlyLicense}
                    className="h-10 px-5 rounded-[6px] bg-[#2563EB] hover:bg-[#1D4ED8] disabled:opacity-50 text-white text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer"
                  >
                    {saving ? <Loader2 className="w-4 h-4 animate-spin" /> : <Save className="w-4 h-4" />}
                    <span>{saving ? 'Saving...' : `Save ${meta.singular}`}</span>
                  </button>
                </div>
              </div>
            </div>
          </form>
        </div>

        <BillingCustomerSelector
          isOpen={showCustomerModal}
          initialQuery=""
          activeVoucherType="PAKKA_GST"
          customers={customerOverlayRecords}
          onSelectCustomer={(c) => {
            const p = c.raw as CachedParty;
            setSelectedParty(p);
            const addr =
              p.office_address ||
              p.billing_address ||
              [p.address_line1, p.city, p.state].filter(Boolean).join(', ');
            setBillToAddress(addr);
            if (shipSameAsBillTo) setShipToAddress(p.shipping_address || addr);
            setShowCustomerModal(false);
          }}
          onCreateNew={() => setShowCustomerModal(false)}
          onClose={() => setShowCustomerModal(false)}
        />

        <AlphabeticalOverlayModal
          type="ITEM"
          isOpen={showItemModal}
          title="Select Item / Product"
          initialQuery=""
          activeVoucherType="PAKKA_GST"
          trackStock={false}
          items={itemOverlayRecords}
          onSelectItem={(rec) => {
            const newItem = recalcItem({
              product_id: rec.product_id || null,
              variant_id: rec.variant_id || rec.size_id || null,
              product_name: formatFullItemName(rec.product_name, rec.variant_type, rec.size_name),
              sku: rec.variant_code || rec.item_code || '',
              hsn_code: rec.hsn_code || '8536',
              uom_code: rec.uom_code || 'PCS',
              quantity: 1,
              list_price_paise: Number((rec.rawVariant as any)?.list_price_paise || (rec.rawProduct as any)?.list_price_paise || 0),
              unit_rate_paise: rec.taxable_rate_paise,
              discount_percent: 0,
              discount_paise: 0,
              taxable_amount_paise: rec.taxable_rate_paise,
              gst_rate: rec.gst_rate ?? 18,
              cgst_paise: 0,
              sgst_paise: 0,
              igst_paise: 0,
              total_paise: rec.taxable_rate_paise,
            });
            setItems((prev) => [...prev, newItem]);
            setShowItemModal(false);
          }}
          onClose={() => setShowItemModal(false)}
        />
      </div>
    );
  }

  return (
    <div className="flex-1 bg-teal-50/50 p-4 lg:p-6 overflow-y-auto text-[15px]">
      <div className="max-w-6xl mx-auto space-y-4">
        <div className="bg-teal-100 border-2 border-teal-300 rounded-xl p-4 flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2.5">
            <FileText className="w-5 h-5 text-teal-900" />
            <div>
              <h1 className="text-[18px] font-bold text-slate-900">{meta.title}</h1>
              <p className="text-[14px] text-slate-700 font-medium">{meta.subtitle}</p>
            </div>
          </div>

          <div className="flex items-center gap-2">
            <div className="relative">
              <Search className="w-3.5 h-3.5 text-[#64748B] absolute left-3 top-3" />
              <input
                type="text"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Search doc #, party, PO #..."
                className="h-9 pl-8 pr-3 border border-[#CBD5E1] rounded-[6px] text-xs bg-white text-[#0F172A]"
              />
            </div>
            <button
              type="button"
              disabled={isReadOnlyLicense}
              onClick={startNewDoc}
              className="h-9 px-4 rounded-[6px] bg-[#2563EB] hover:bg-[#1D4ED8] disabled:opacity-50 text-white text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer"
            >
              <Plus className="w-3.5 h-3.5" />
              <span>New {meta.singular}</span>
            </button>
          </div>
        </div>

        {flash && (
          <div
            className={`px-3.5 py-2.5 rounded-[6px] border text-xs font-medium flex items-center gap-2 ${
              flash.type === 'success'
                ? 'bg-[#ECFDF5] border-emerald-200 text-[#047857]'
                : 'bg-[#FEF2F2] border-red-200 text-[#B91C1C]'
            }`}
          >
            {flash.type === 'success' ? <CheckCircle2 className="w-4 h-4" /> : <AlertTriangle className="w-4 h-4" />}
            <span>{flash.text}</span>
          </div>
        )}

        <div className="bg-white border-2 border-teal-300 rounded-xl overflow-x-auto">
          <table className="w-full text-left border-collapse text-[15px]">
            <thead className="bg-teal-200/70 border-b-2 border-teal-300 text-slate-900 font-bold text-[15px]">
              <tr>
                <th className="py-2.5 px-4">Doc #</th>
                <th className="py-2.5 px-3">Date</th>
                <th className="py-2.5 px-3">Party</th>
                <th className="py-2.5 px-3">Customer PO</th>
                <th className="py-2.5 px-3 text-right">Total</th>
                <th className="py-2.5 px-4 text-right">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#E2E8F0]">
              {loading ? (
                <tr>
                  <td colSpan={6} className="py-10 text-center text-[#64748B]">
                    <Loader2 className="w-5 h-5 animate-spin inline mr-2 text-[#2563EB]" />
                    Loading {meta.title}...
                  </td>
                </tr>
              ) : filteredDocs.length === 0 ? (
                <tr>
                  <td colSpan={6} className="py-10 text-center text-[#64748B]">
                    No {meta.title.toLowerCase()} found.
                  </td>
                </tr>
              ) : (
                filteredDocs.map((doc) => (
                  <tr key={doc.id} className="hover:bg-[#F8FAFC]">
                    <td className="py-2.5 px-4 font-mono font-bold text-[#0F172A]">
                      {doc.doc_number}
                      {doc.is_converted && (
                        <span className="ml-2 px-1.5 py-0.5 rounded bg-[#ECFDF5] border border-emerald-200 text-[#047857] text-[10px] font-semibold">
                          Converted
                        </span>
                      )}
                    </td>
                    <td className="py-2.5 px-3 font-mono text-[#475569]">{doc.doc_date}</td>
                    <td className="py-2.5 px-3 font-semibold text-[#0F172A]">{doc.party_name}</td>
                    <td className="py-2.5 px-3 font-mono text-[#475569]">
                      {doc.customer_po_no ? `${doc.customer_po_no}${doc.customer_po_date ? ` (${doc.customer_po_date})` : ''}` : '—'}
                    </td>
                    <td className="py-2.5 px-3 text-right font-mono font-bold tabular-nums text-[#0F172A]">
                      {formatINR(Number(doc.grand_total_paise || 0))}
                    </td>
                    <td className="py-2.5 px-4 text-right">
                      <div className="inline-flex items-center gap-1.5">
                        <button
                          type="button"
                          onClick={() => void handlePrintDoc(doc)}
                          className="h-8 px-2.5 rounded-[5px] border border-[#CBD5E1] bg-white hover:bg-[#F1F5F9] text-[#0F172A] inline-flex items-center gap-1 cursor-pointer"
                          title="Print A4"
                        >
                          <Printer className="w-3.5 h-3.5" />
                          <span>Print</span>
                        </button>
                        <button
                          type="button"
                          onClick={() => void handleWhatsAppDoc(doc)}
                          className="h-8 px-2.5 rounded-[5px] border border-emerald-200 bg-[#ECFDF5] text-[#047857] inline-flex items-center gap-1 cursor-pointer"
                          title="Share PDF on WhatsApp"
                        >
                          <MessageCircle className="w-3.5 h-3.5" />
                        </button>
                        {!doc.is_converted && (
                          <button
                            type="button"
                            onClick={() => openExistingDoc(doc)}
                            className="h-8 px-2.5 rounded-[5px] border border-[#CBD5E1] bg-white hover:bg-[#F1F5F9] text-[#0F172A] inline-flex items-center gap-1 cursor-pointer"
                          >
                            <Pencil className="w-3.5 h-3.5" />
                            <span>Edit</span>
                          </button>
                        )}
                        {meta.convertible && !doc.is_converted && doc.status === 'ACTIVE' && (
                          <button
                            type="button"
                            onClick={() => router.push(`/?convertB2b=${encodeURIComponent(doc.id)}`)}
                            className="h-8 px-2.5 rounded-[5px] bg-[#2563EB] hover:bg-[#1D4ED8] text-white font-semibold inline-flex items-center gap-1 cursor-pointer"
                          >
                            <ArrowRightLeft className="w-3.5 h-3.5" />
                            <span>Convert to Tax Invoice</span>
                          </button>
                        )}
                        {!doc.is_converted && doc.status === 'ACTIVE' && !isReadOnlyLicense && (
                          <button
                            type="button"
                            onClick={() => setDocToDelete(doc)}
                            className="h-8 px-2 rounded-[5px] border border-red-200 bg-red-50 hover:bg-red-100 text-red-700 inline-flex items-center cursor-pointer"
                            title={`Delete ${doc.doc_number}`}
                          >
                            <Trash2 className="w-3.5 h-3.5" />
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
      </div>
      <MemoPinModal
        open={Boolean(docToDelete)}
        action="delete"
        entityLabel={docToDelete ? `Delete ${docToDelete.doc_type} #${docToDelete.doc_number}` : 'Delete Document'}
        storeId={activeStore?.id || ''}
        storedHash={activeStore?.memo_delete_pin_hash ?? null}
        isLegacyDeleteBcrypt={Boolean(activeStore?.is_legacy_delete_bcrypt)}
        onClose={() => setDocToDelete(null)}
        onVerified={async () => {
          if (!docToDelete || !activeStore?.id) return;
          if (supabase && isSupabaseConfigured() && navigator.onLine) {
            const { error } = await supabase
              .from('b2b_documents')
              .update({ status: 'CANCELLED', updated_at: new Date().toISOString() })
              .eq('id', docToDelete.id)
              .eq('store_id', activeStore.id);
            if (error) throw new Error(formatUserError(error).message);
            await supabase.from('audit_logs').insert({
              store_id: activeStore.id,
              entity_name: 'b2b_documents',
              entity_id: docToDelete.id,
              table_name: 'b2b_documents',
              record_id: docToDelete.id,
              action: 'B2B_DOC_DELETED_WITH_PIN',
              new_state: { doc_number: docToDelete.doc_number, doc_type: docToDelete.doc_type },
              timestamp: new Date().toISOString(),
            });
          }
          setDocs((prev) => prev.filter((d) => d.id !== docToDelete.id));
          setDocToDelete(null);
        }}
      />
    </div>
  );
}
