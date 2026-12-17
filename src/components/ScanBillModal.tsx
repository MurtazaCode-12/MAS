'use client';

import React, { useState, useRef, useEffect, useMemo, useCallback } from 'react';
import { useRouter } from 'next/navigation';
import { useQueryClient } from '@tanstack/react-query';
import {
  Camera,
  Upload,
  X,
  ZoomIn,
  ZoomOut,
  RotateCcw,
  CheckCircle2,
  AlertTriangle,
  Sparkles,
  UserPlus,
  PackagePlus,
  Search,
  Trash2,
  Plus,
  ArrowRight,
  RefreshCw,
  Loader2,
  ShieldAlert,
  FileText,
} from 'lucide-react';
import {
  CachedParty,
  CachedProduct,
  CachedProductVariant,
  addCachedParty,
  cacheProducts,
  flushPendingSyncQueue,
  generateNextItemCode,
  generateUUID,
  generateVariantCode,
  getUomIdByCode,
  isEntityQueuedInSyncQueue,
  isValidUUID,
  resolveStoreCounterCashPartyId,
  sanitizePartyPayload,
  sanitizeProductPayload,
  sanitizeVariantPayload,
  saveDuplicateBillingDraft,
} from '@/lib/offline-store';
import { INITIAL_MOCK_STORE } from '@/lib/mock-data';
import { supabase, isSupabaseConfigured } from '@/lib/supabase';
import { useMasterData } from '@/context/MasterDataContext';
import { useTenantConfig } from '@/context/TenantConfigContext';
import { useStaffRole } from '@/context/StaffRoleContext';
import { formatINR, rupeesToPaise } from '@/lib/money';
import { formatUserError } from '@/lib/format-user-error';
import { partySchema, itemSchema, formatZodError } from '@/lib/validators';
import { validateGstinDetailed } from '@/lib/gstin-utils';
import { syncAccountingState } from '@/lib/sync-accounting-state';
import { compressBillImageFile } from '@/lib/scan-image-compress';
import {
  DbInvoiceType,
  EditableScanItem,
  ScanVoucherType,
  ScannedBillRaw,
  buildEditableScanItems,
  buildScannedInvoiceRpcPayload,
  computeScannedBillSummary,
  formatVariantLabel,
  mapDbTypeToScanVoucher,
  mapScanVoucherToDbType,
  matchScannedParty,
  normalizeScanItemsForVoucherType,
  validateScannedBillReadyToCommit,
} from '@/lib/scan-bill-utils';
import type { BilledLineItem } from '@/components/billing/BillingScreen';
import AlphabeticalOverlayModal, {
  CustomerOverlayRecord,
  ItemOverlayRecord,
} from '@/components/modals/AlphabeticalOverlayModal';
import BillingCustomerSelector from '@/components/billing/BillingCustomerSelector';

const UNIT_OPTIONS = ['PCS', 'SET', 'BOX', 'KG', 'MTR', 'ROLL', 'LTR', 'CTN', 'NOS', 'PKT'];
const GST_OPTIONS = [0, 5, 12, 18, 28];

export interface ScanBillOpenInBillingPayload {
  party: CachedParty;
  invoiceType: DbInvoiceType;
  invoiceDate: string;
  billNumber?: string | null;
  paymentMode: 'CASH' | 'UPI' | 'CREDIT' | 'BANK_TRANSFER';
  items: BilledLineItem[];
  notes?: string | null;
}

export interface ScanBillSavedResult {
  invoiceId?: string;
  invoiceNumber: string;
  invoiceType: DbInvoiceType;
  partyId: string;
  totalPaise: number;
}

interface ScanBillModalProps {
  isOpen: boolean;
  onClose: () => void;
  defaultVoucherType?: DbInvoiceType;
  onOpenInBilling?: (payload: ScanBillOpenInBillingPayload) => void | Promise<void>;
  onSaved?: (result: ScanBillSavedResult) => void;
}

type ModalStep = 'CAPTURE' | 'SCANNING' | 'REVIEW';

export default function ScanBillModal({
  isOpen,
  onClose,
  defaultVoucherType = 'KACCHA_ESTIMATE',
  onOpenInBilling,
  onSaved,
}: ScanBillModalProps) {
  const router = useRouter();
  const queryClient = useQueryClient();
  const {
    products,
    parties,
    customerOverlayRecords,
    itemOverlayRecords,
    setProductsState,
    setPartiesState,
  } = useMasterData();
  const {
    activeStore,
    isReadOnlyLicense,
    isReadOnlySupportMode,
    isStockTrackingEnabled,
    effectiveLicenseStatus,
  } = useTenantConfig();
  const { activeStaff } = useStaffRole();

  const activeStoreId = activeStore?.id || INITIAL_MOCK_STORE.id;
  const storeStateCode = activeStore?.state_code || INITIAL_MOCK_STORE.state_code;
  const todayIso = useMemo(() => new Date().toISOString().split('T')[0], []);

  const cameraInputRef = useRef<HTMLInputElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const abortControllerRef = useRef<AbortController | null>(null);
  const scanAbortReasonRef = useRef<'USER_CANCEL' | 'TIMEOUT' | null>(null);

  const [step, setStep] = useState<ModalStep>('CAPTURE');
  const [scanStageText, setScanStageText] = useState<string>('Preparing image...');
  const [previewDataUrl, setPreviewDataUrl] = useState<string>('');
  const [imageZoom, setImageZoom] = useState<number>(1);
  const [compressedInfoLabel, setCompressedInfoLabel] = useState<string>('');
  const [errorBanner, setErrorBanner] = useState<string | null>(null);

  // Scanned metadata & editable review state
  const [rawScanData, setRawScanData] = useState<ScannedBillRaw | null>(null);
  const [voucherType, setVoucherType] = useState<ScanVoucherType>(
    mapDbTypeToScanVoucher(defaultVoucherType)
  );
  const [savedTaxGstByKey, setSavedTaxGstByKey] = useState<Record<string, number>>({});
  const [billDate, setBillDate] = useState<string>(todayIso);
  const [billNumber, setBillNumber] = useState<string>('');
  const [paymentMode, setPaymentMode] = useState<'CASH' | 'UPI' | 'CREDIT' | 'BANK_TRANSFER'>('CREDIT');
  const [scanNotes, setScanNotes] = useState<string>('');

  // Matched / created Party state
  const [selectedParty, setSelectedParty] = useState<CachedParty | null>(null);
  const [partyMatchReason, setPartyMatchReason] = useState<string>('NONE');
  const [showPartySelector, setShowPartySelector] = useState<boolean>(false);
  const [showInlineQuickParty, setShowInlineQuickParty] = useState<boolean>(false);
  const [quickPartyName, setQuickPartyName] = useState<string>('');
  const [quickPartyPhone, setQuickPartyPhone] = useState<string>('');
  const [quickPartyGstin, setQuickPartyGstin] = useState<string>('');
  const [isCreatingParty, setIsCreatingParty] = useState<boolean>(false);

  // Line items & per-row catalog pick/create state
  const [items, setItems] = useState<EditableScanItem[]>([]);
  const [pickingItemRowKey, setPickingItemRowKey] = useState<string | null>(null);
  const [creatingItemRowKey, setCreatingItemRowKey] = useState<string | null>(null);

  // Commit state
  const [isSavingBill, setIsSavingBill] = useState<boolean>(false);
  const [isDraggingFile, setIsDraggingFile] = useState<boolean>(false);

  const resetModalState = useCallback(() => {
    abortControllerRef.current?.abort();
    abortControllerRef.current = null;
    setStep('CAPTURE');
    setScanStageText('Preparing image...');
    setPreviewDataUrl('');
    setImageZoom(1);
    setCompressedInfoLabel('');
    setErrorBanner(null);
    setRawScanData(null);
    setVoucherType(mapDbTypeToScanVoucher(defaultVoucherType));
    setSavedTaxGstByKey({});
    setBillDate(todayIso);
    setBillNumber('');
    setPaymentMode('CREDIT');
    setScanNotes('');
    setSelectedParty(null);
    setPartyMatchReason('NONE');
    setShowPartySelector(false);
    setShowInlineQuickParty(false);
    setQuickPartyName('');
    setQuickPartyPhone('');
    setQuickPartyGstin('');
    setItems([]);
    setPickingItemRowKey(null);
    setCreatingItemRowKey(null);
    setIsSavingBill(false);
  }, [defaultVoucherType, todayIso]);

  useEffect(() => {
    if (!isOpen) {
      abortControllerRef.current?.abort();
      abortControllerRef.current = null;
    } else {
      setErrorBanner(null);
    }
  }, [isOpen]);

  useEffect(() => {
    if (!isOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        if (showPartySelector || pickingItemRowKey) return;
        e.preventDefault();
        e.stopPropagation();
        e.stopImmediatePropagation?.();
        abortControllerRef.current?.abort();
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [isOpen, onClose, showPartySelector, pickingItemRowKey]);

  const handleCancelScan = () => {
    scanAbortReasonRef.current = 'USER_CANCEL';
    abortControllerRef.current?.abort();
    abortControllerRef.current = null;
    setStep('CAPTURE');
    setErrorBanner(null);
  };

  const applyExtractedScanResult = useCallback(
    (extracted: ScannedBillRaw) => {
      setRawScanData(extracted);
      const nextVoucherType: ScanVoucherType = extracted.voucher_type || 'ESTIMATE_MEMO';
      setVoucherType(nextVoucherType);
      setBillDate(extracted.bill_date || todayIso);
      setBillNumber(extracted.bill_number || '');
      setScanNotes(extracted.notes || '');

      // Auto-match party against live store catalog
      const pMatch = matchScannedParty(
        {
          party_name: extracted.party_name,
          party_phone: extracted.party_phone,
          party_gstin: extracted.party_gstin,
        },
        parties
      );
      setSelectedParty(pMatch.matchedParty);
      setPartyMatchReason(pMatch.matchReason);
      const isCashParty = Boolean(
        pMatch.matchedParty &&
          (pMatch.matchedParty.is_cash_counter ||
            pMatch.matchedParty.code === 'CASH-COUNTER' ||
            pMatch.matchedParty.code === 'CUST-CASH')
      );
      setPaymentMode(isCashParty ? 'CASH' : 'CREDIT');
      setQuickPartyName(extracted.party_name || '');
      setQuickPartyPhone(extracted.party_phone || '');
      setQuickPartyGstin(extracted.party_gstin || '');
      setShowInlineQuickParty(!pMatch.matchedParty && Boolean(extracted.party_name));

      // Auto-match products + canonical product_variants
      const matchedItems = buildEditableScanItems(extracted, products, nextVoucherType);
      const initialGstMap: Record<string, number> = {};
      extracted.items.forEach((rawIt, idx) => {
        const key = matchedItems[idx]?.localKey;
        if (key) {
          initialGstMap[key] =
            Number(rawIt.gst_percent) > 0
              ? Number(rawIt.gst_percent)
              : Number(matchedItems[idx]?.gst_percent) || 18;
        }
      });
      setSavedTaxGstByKey(initialGstMap);
      setItems(matchedItems);
      setStep('REVIEW');
    },
    [parties, products, todayIso]
  );

  const processSelectedImageFile = async (file: File) => {
    setErrorBanner(null);

    if (isReadOnlyLicense) {
      setErrorBanner(
        isReadOnlySupportMode
          ? 'Read-Only Support Mode cannot scan or create bills.'
          : `Company license is ${effectiveLicenseStatus}. Scanning is disabled.`
      );
      return;
    }

    if (typeof navigator !== 'undefined' && !navigator.onLine) {
      const offlineFormatted = formatUserError(new Error('Failed to fetch'), { log: false });
      void offlineFormatted;
      setErrorBanner('Internet connection is required to scan bills with AI.');
      return;
    }

    if (!isSupabaseConfigured() || !supabase) {
      setErrorBanner('Cloud connection is required to scan bills with AI.');
      return;
    }

    const controller = new AbortController();
    abortControllerRef.current = controller;
    scanAbortReasonRef.current = null;

    setStep('SCANNING');
    setScanStageText('Compressing photo...');

    try {
      const compressed = await compressBillImageFile(file);
      if (controller.signal.aborted) return;

      setPreviewDataUrl(compressed.previewDataUrl);
      setImageZoom(1);
      const kb = Math.max(1, Math.round(compressed.estimatedBytes / 1024));
      setCompressedInfoLabel(`${compressed.width}×${compressed.height}px (${kb} KB)`);
      setScanStageText('Reading bill with AI...');

      const { data: sessionRes } = await supabase.auth.getSession();
      const accessToken = sessionRes?.session?.access_token;
      if (!accessToken) {
        setErrorBanner('Your session expired. Please sign in again before scanning bills.');
        setStep('CAPTURE');
        return;
      }

      const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL || '';
      const supabaseAnonKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY || '';

      const timeoutTimer = window.setTimeout(() => {
        scanAbortReasonRef.current = 'TIMEOUT';
        controller.abort();
      }, 50_000);
      let response: Response;
      try {
        response = await fetch(`${supabaseUrl}/functions/v1/scan-bill-image`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${accessToken}`,
            apikey: supabaseAnonKey,
          },
          body: JSON.stringify({
            imageBase64: compressed.imageBase64,
            mimeType: compressed.mimeType,
            storeId: activeStoreId,
          }),
          signal: controller.signal,
        });
      } finally {
        window.clearTimeout(timeoutTimer);
      }

      const json = await response.json().catch(() => null);
      if (!response.ok || !json?.success || !json?.data) {
        const msg =
          (json && typeof json.error === 'string' && json.error) ||
          'Could not read the bill image. Please try again with a clearer photo.';
        setErrorBanner(msg);
        setStep('CAPTURE');
        return;
      }

      applyExtractedScanResult(json.data as ScannedBillRaw);
    } catch (err: any) {
      if (err?.name === 'AbortError' || controller.signal.aborted) {
        if (scanAbortReasonRef.current === 'TIMEOUT') {
          setErrorBanner(
            'Bill scanning timed out. Please crop closer to the bill table or try again on a faster connection.'
          );
        }
        setStep('CAPTURE');
        return;
      }
      if (typeof navigator !== 'undefined' && !navigator.onLine) {
        setErrorBanner('Internet connection is required to scan bills with AI.');
      } else {
        const formatted = formatUserError(err);
        setErrorBanner(
          formatted.category === 'NETWORK_OFFLINE'
            ? 'Internet connection is required (or request dropped) while scanning with AI. Please try again.'
            : formatted.message
        );
      }
      setStep('CAPTURE');
    } finally {
      if (abortControllerRef.current === controller) {
        abortControllerRef.current = null;
      }
      scanAbortReasonRef.current = null;
    }
  };

  const handleFileInputChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    void processSelectedImageFile(file);
  };

  const handleVoucherTypeSwitch = (nextType: ScanVoucherType) => {
    setVoucherType(nextType);
    if (nextType === 'ESTIMATE_MEMO') {
      setItems((prev) => {
        const backup: Record<string, number> = { ...savedTaxGstByKey };
        for (const r of prev) {
          if (r.gst_percent > 0) backup[r.localKey] = r.gst_percent;
        }
        setSavedTaxGstByKey(backup);
        return normalizeScanItemsForVoucherType(prev, 'ESTIMATE_MEMO');
      });
    } else {
      setItems((prev) =>
        prev.map((row) => {
          const matchedProd = row.product_id
            ? products.find((p) => p.id === row.product_id)
            : undefined;
          const matchedVar =
            matchedProd && row.variant_id
              ? matchedProd.variants?.find((v) => v.id === row.variant_id)
              : undefined;
          const restoredGst =
            savedTaxGstByKey[row.localKey] ??
            matchedVar?.gst_rate ??
            matchedProd?.gst_rate ??
            18;
          return {
            ...row,
            gst_percent: Math.max(0, Math.min(100, Number(restoredGst) || 0)),
          };
        })
      );
    }
  };

  const handleSelectCustomerFromModal = (cust: CustomerOverlayRecord) => {
    setShowPartySelector(false);
    const partyObj = (cust.raw as CachedParty) || parties.find((p) => p.id === cust.id) || null;
    if (partyObj) {
      setSelectedParty(partyObj);
      setPartyMatchReason('MANUAL');
      setShowInlineQuickParty(false);
      const isCash = Boolean(
        partyObj.is_cash_counter ||
          partyObj.code === 'CASH-COUNTER' ||
          partyObj.code === 'CUST-CASH'
      );
      setPaymentMode(isCash ? 'CASH' : 'CREDIT');
    }
  };

  const handleInlineQuickCreateParty = async () => {
    if (isCreatingParty) return;
    setErrorBanner(null);

    if (isReadOnlyLicense) {
      setErrorBanner('Company license or support session is Read-Only.');
      return;
    }

    if (typeof navigator !== 'undefined' && !navigator.onLine) {
      setErrorBanner('Internet connection is required to save new customers to cloud before billing.');
      return;
    }

    const trimmedName = quickPartyName.trim();
    const trimmedPhone = quickPartyPhone.trim();
    const trimmedGstin = quickPartyGstin.trim().toUpperCase();

    if (trimmedGstin.length > 0) {
      const gstCheck = validateGstinDetailed(trimmedGstin);
      if (!gstCheck.valid) {
        setErrorBanner(gstCheck.reason || 'Invalid GSTIN format. Leave blank for Unregistered or correct it.');
        return;
      }
    }

    const zodCheck = partySchema.safeParse({
      name: trimmedName,
      gstin: trimmedGstin || null,
      credit_limit_paise: 0,
      credit_days: 0,
    });
    if (!zodCheck.success) {
      setErrorBanner(formatZodError(zodCheck.error));
      return;
    }

    setIsCreatingParty(true);
    try {
      const newPartyId = generateUUID();
      const gstCheck = trimmedGstin ? validateGstinDetailed(trimmedGstin) : null;
      const partyCode = `CUST-${Date.now().toString().slice(-5)}`;
      const draftParty: CachedParty = {
        id: newPartyId,
        store_id: activeStoreId,
        code: partyCode,
        name: trimmedName,
        display_name: trimmedName,
        legal_name: trimmedName,
        trade_name: trimmedName,
        party_type: 'CUSTOMER',
        account_type: 'CUSTOMER',
        group_name: 'Sundry Debtors',
        phone: trimmedPhone || undefined,
        whatsapp_no: trimmedPhone || undefined,
        gstin: trimmedGstin || undefined,
        gst_type: trimmedGstin ? 'Regular' : 'Unregistered',
        state_code: gstCheck?.valid ? gstCheck.stateCode : storeStateCode || '27',
        state: gstCheck?.valid ? gstCheck.stateName : activeStore?.state || 'Maharashtra',
        opening_balance_paise: 0,
        current_balance_paise: 0,
        credit_limit_paise: 0,
        credit_days: 0,
        credit_limit_days: 0,
        followup_days: 0,
      };

      const cleanPayload = sanitizePartyPayload(draftParty, activeStoreId);

      // DB-First confirmed write so genuine party UUID exists immediately for create_invoice_atomic
      if (isSupabaseConfigured() && supabase) {
        let { error } = await supabase
          .from('parties')
          .upsert(cleanPayload, { onConflict: 'id' });

        if (
          error &&
          (error.code === '42703' ||
            `${error.message || ''}`.toLowerCase().includes('logo_url') ||
            `${error.message || ''}`.toLowerCase().includes('einvoice_enabled'))
        ) {
          const { einvoice_enabled: _e, logo_url: _l, ...fallbackPayload } = cleanPayload;
          const retry = await supabase
            .from('parties')
            .upsert(fallbackPayload, { onConflict: 'id' });
          error = retry.error;
        }

        if (error) {
          throw error;
        }
      }

      await addCachedParty(draftParty, activeStoreId, { syncRemote: false });
      await setPartiesState((prev) =>
        [draftParty, ...prev.filter((p) => p.id !== draftParty.id)].sort((a, b) =>
          a.name.localeCompare(b.name, undefined, { sensitivity: 'base' })
        )
      );
      queryClient.setQueryData<CachedParty[]>(['parties', activeStoreId], (prev = []) =>
        [draftParty, ...prev.filter((p) => p.id !== draftParty.id)].sort((a, b) =>
          a.name.localeCompare(b.name, undefined, { sensitivity: 'base' })
        )
      );

      setSelectedParty(draftParty);
      setPartyMatchReason('CREATED');
      setShowInlineQuickParty(false);
    } catch (err: any) {
      setErrorBanner(formatUserError(err).message);
    } finally {
      setIsCreatingParty(false);
    }
  };

  const handleSelectItemFromOverlay = (itm: ItemOverlayRecord) => {
    const targetRowKey = pickingItemRowKey;
    setPickingItemRowKey(null);
    if (!targetRowKey) return;

    const prod =
      (itm.rawProduct as CachedProduct | undefined) ||
      products.find((p) => p.id === (itm.product_id || itm.id));
    if (!prod) return;

    const pickedVariant: CachedProductVariant | null =
      (itm.rawVariant as CachedProductVariant | undefined) ||
      (itm.variant_id
        ? prod.variants?.find((v) => v.id === itm.variant_id) || null
        : null);

    const isTax = voucherType === 'TAX_INVOICE';
    const nextGst = isTax
      ? Math.max(0, Number(pickedVariant?.gst_rate ?? prod.gst_rate ?? 18) || 0)
      : 0;

    setItems((prev) =>
      prev.map((row) => {
        if (row.localKey !== targetRowKey) return row;
        return {
          ...row,
          product_id: prod.id,
          variant_id: pickedVariant?.id || null,
          item_code: prod.item_code || prod.sku || null,
          variant_code: pickedVariant?.variant_code || pickedVariant?.sku || null,
          matched_product_name: prod.name,
          matched_variant_label: pickedVariant ? formatVariantLabel(pickedVariant) : null,
          size_or_type: pickedVariant
            ? formatVariantLabel(pickedVariant)
            : row.size_or_type,
          unit:
            pickedVariant?.uom ||
            prod.base_uom_code ||
            row.unit ||
            'PCS',
          hsn_code: pickedVariant?.hsn_code || prod.hsn_code || '85390000',
          uom_id: prod.base_uom_id || getUomIdByCode(pickedVariant?.uom || prod.base_uom_code || row.unit),
          gst_percent: nextGst,
          match_confidence: 'exact',
        };
      })
    );
  };

  const handleOneClickCreateItemInCatalog = async (row: EditableScanItem) => {
    if (creatingItemRowKey) return;
    setErrorBanner(null);

    if (isReadOnlyLicense) {
      setErrorBanner('Company license or support session is Read-Only.');
      return;
    }

    if (typeof navigator !== 'undefined' && !navigator.onLine) {
      setErrorBanner('Internet connection is required to create catalog items before saving the bill.');
      return;
    }

    const itemName = row.description.trim();
    if (!itemName) {
      setErrorBanner('Enter an item description before creating it in catalog.');
      return;
    }

    const ratePaise = Math.max(0, rupeesToPaise(row.rate_rupees));
    const gstNum =
      voucherType === 'TAX_INVOICE'
        ? Math.max(0, Math.min(100, Number(row.gst_percent) || 18))
        : 18;

    const zodRes = itemSchema.safeParse({
      name: itemName,
      taxable_rate_paise: ratePaise,
      memo_rate_paise: ratePaise,
      gst_rate: gstNum,
    });
    if (!zodRes.success) {
      setErrorBanner(formatZodError(zodRes.error));
      return;
    }

    setCreatingItemRowKey(row.localKey);
    try {
      const prodId = generateUUID();
      const varId = generateUUID();
      const itemCode = generateNextItemCode(products);
      const varCode = generateVariantCode(itemCode, 0);
      const uomCode = String(row.unit || 'PCS').trim().toUpperCase() || 'PCS';
      const uomId = getUomIdByCode(uomCode);
      const sizeLabel = row.size_or_type.trim() || 'Standard';
      const cleanHsn = row.hsn_code || '85390000';

      const newVariant: CachedProductVariant = {
        id: varId,
        store_id: activeStoreId,
        product_id: prodId,
        variant_code: varCode,
        variant_type: 'Standard',
        size: sizeLabel,
        uom: uomCode,
        sku: varCode,
        hsn_code: cleanHsn,
        gst_rate: gstNum,
        purchase_rate_paise: 0,
        taxable_rate_paise: ratePaise,
        memo_rate_paise: ratePaise,
        current_stock_base_qty: 0,
        is_hidden: false,
        is_active: true,
        deleted_at: null,
      };

      const newProduct: CachedProduct = {
        id: prodId,
        store_id: activeStoreId,
        item_code: itemCode,
        sku: itemCode,
        name: itemName,
        hsn_code: cleanHsn,
        gst_rate: gstNum,
        base_uom_id: uomId,
        base_uom_code: uomCode,
        current_stock_base_qty: 0,
        taxable_rate_paise: ratePaise,
        memo_rate_paise: ratePaise,
        purchase_rate_paise: 0,
        reorder_level_qty: 0,
        is_active: true,
        deleted_at: null,
        sizes: [],
        variants: [newVariant],
        tiers: [
          {
            uom_id: uomId,
            uom_code: uomCode,
            uom_name: uomCode,
            tier_level: 1,
            conversion_multiplier: 1,
            wholesale_price_paise: ratePaise,
            retail_price_paise: ratePaise,
            mrp_paise: ratePaise,
            taxable_rate_paise: ratePaise,
            memo_rate_paise: ratePaise,
            is_default_sales_uom: true,
          },
        ],
      };

      const parentPayload = sanitizeProductPayload(newProduct, [newVariant], activeStoreId);
      const variantPayload = sanitizeVariantPayload(newVariant, parentPayload, activeStoreId, 0);

      // DB-first confirmed parent + canonical variant creation so zero 23502 / FK errors occur
      if (isSupabaseConfigured() && supabase) {
        const { error: prodErr } = await supabase
          .from('products')
          .upsert(parentPayload, { onConflict: 'id' });
        if (prodErr) throw prodErr;

        const { error: varErr } = await supabase
          .from('product_variants')
          .upsert(variantPayload, { onConflict: 'id' });
        if (varErr) throw varErr;
      }

      await cacheProducts([newProduct], { storeId: activeStoreId, syncRemote: false });
      await setProductsState((prev) =>
        [newProduct, ...prev.filter((p) => p.id !== newProduct.id)].sort((a, b) =>
          a.name.localeCompare(b.name, undefined, { sensitivity: 'base' })
        )
      );
      queryClient.setQueryData<CachedProduct[]>(['products', activeStoreId], (prev = []) =>
        [newProduct, ...prev.filter((p) => p.id !== newProduct.id)].sort((a, b) =>
          a.name.localeCompare(b.name, undefined, { sensitivity: 'base' })
        )
      );

      setItems((prev) =>
        prev.map((r) =>
          r.localKey === row.localKey
            ? {
                ...r,
                product_id: prodId,
                variant_id: varId,
                item_code: itemCode,
                variant_code: varCode,
                matched_product_name: itemName,
                matched_variant_label: sizeLabel,
                hsn_code: cleanHsn,
                uom_id: uomId,
                match_confidence: 'exact',
              }
            : r
        )
      );
    } catch (err: any) {
      setErrorBanner(formatUserError(err).message);
    } finally {
      setCreatingItemRowKey(null);
    }
  };

  const handleUpdateRow = (localKey: string, patch: Partial<EditableScanItem>) => {
    setItems((prev) =>
      prev.map((r) => {
        if (r.localKey !== localKey) return r;
        const updated = { ...r, ...patch };
        if (voucherType !== 'TAX_INVOICE') {
          updated.gst_percent = 0;
        }
        if (patch.unit) {
          updated.uom_id = getUomIdByCode(patch.unit);
        }
        return updated;
      })
    );
  };

  const handleAddBlankRow = () => {
    setItems((prev) => [
      ...prev,
      {
        localKey: `scan-row-${prev.length}-${generateUUID().slice(0, 8)}`,
        description: '',
        size_or_type: '',
        qty: 1,
        unit: 'PCS',
        rate_rupees: 0,
        gst_percent: voucherType === 'TAX_INVOICE' ? 18 : 0,
        extracted_amount_rupees: 0,
        product_id: null,
        variant_id: null,
        match_confidence: 'unmatched',
      },
    ]);
  };

  const handleRemoveRow = (localKey: string) => {
    setItems((prev) => prev.filter((r) => r.localKey !== localKey));
  };

  const isInterState = useMemo(() => {
    return Boolean(
      selectedParty?.state_code &&
        storeStateCode &&
        selectedParty.state_code !== storeStateCode
    );
  }, [selectedParty?.state_code, storeStateCode]);

  const mathSummary = useMemo(() => {
    return computeScannedBillSummary({
      voucherType,
      items,
      extractedGrandTotalRupees: rawScanData?.grand_total_rupees ?? 0,
      confidence: rawScanData?.confidence,
      isInterState,
    });
  }, [voucherType, items, rawScanData?.grand_total_rupees, rawScanData?.confidence, isInterState]);

  const unmatchedCount = useMemo(
    () => items.filter((it) => !it.product_id || !isValidUUID(it.product_id)).length,
    [items]
  );

  const ensureCommitParty = useCallback(async (): Promise<CachedParty | null> => {
    if (!selectedParty) return null;
    if (
      selectedParty.id === 'f0000000-0000-0000-0000-000000000003' &&
      activeStoreId !== INITIAL_MOCK_STORE.id
    ) {
      const storeCashId = await resolveStoreCounterCashPartyId(activeStoreId);
      if (storeCashId) {
        return { ...selectedParty, id: storeCashId, store_id: activeStoreId };
      }
      return null;
    }
    return selectedParty;
  }, [selectedParty, activeStoreId]);

  const handleConfirmAndSaveBill = async () => {
    if (isSavingBill) return;
    setErrorBanner(null);

    if (isReadOnlyLicense) {
      setErrorBanner('Company license or support session is Read-Only. Saving is blocked.');
      return;
    }

    if (typeof navigator !== 'undefined' && !navigator.onLine) {
      setErrorBanner('Internet connection is required to commit a scanned invoice.');
      return;
    }

    if (!isSupabaseConfigured() || !supabase) {
      setErrorBanner('Cloud database is not configured.');
      return;
    }

    const effectiveParty = await ensureCommitParty();
    const preCheck = validateScannedBillReadyToCommit({
      storeId: activeStoreId,
      party: effectiveParty,
      items,
    });
    if (!preCheck.valid || !effectiveParty) {
      setErrorBanner(
        preCheck.error || 'Resolve party and unmatched items before saving.'
      );
      return;
    }

    // Flush any queued pending master rows for selected IDs before RPC call
    const productIds = Array.from(
      new Set(items.map((it) => it.product_id).filter((id): id is string => Boolean(id && isValidUUID(id))))
    );
    const variantIds = Array.from(
      new Set(items.map((it) => it.variant_id).filter((id): id is string => Boolean(id && isValidUUID(id))))
    );

    const fkCheck = await isEntityQueuedInSyncQueue(activeStoreId, {
      partyId: effectiveParty.id,
      productIds,
      variantIds,
    });
    if (fkCheck.blocked) {
      await flushPendingSyncQueue(activeStoreId, { silentOfflineToast: true });
      const fkRetry = await isEntityQueuedInSyncQueue(activeStoreId, {
        partyId: effectiveParty.id,
        productIds,
        variantIds,
      });
      if (fkRetry.blocked) {
        setErrorBanner(
          'A newly added customer or item has not finished syncing to cloud yet. Check your connection and retry.'
        );
        return;
      }
    }

    const built = buildScannedInvoiceRpcPayload({
      storeId: activeStoreId,
      storeStateCode,
      party: effectiveParty,
      voucherType,
      billDate: billDate || todayIso,
      billNumber: billNumber || null,
      paymentMode,
      items,
      notes: scanNotes || rawScanData?.notes || null,
      createdBy: activeStaff?.username || activeStaff?.name || 'owner',
      salesmanId: activeStaff?.id || null,
    });

    if (built.validationError) {
      setErrorBanner(built.validationError);
      return;
    }

    setIsSavingBill(true);
    try {
      const { data, error } = await supabase.rpc('create_invoice_atomic', {
        p_payload: built.payload,
      });

      if (error) {
        throw error;
      }

      const savedInvoiceNum =
        (data && typeof data === 'object' && 'invoice_number' in data
          ? String(data.invoice_number)
          : '') ||
        built.payload.invoice_number ||
        'SAVED';

      const savedInvoiceId =
        data && typeof data === 'object' && 'invoice_id' in data
          ? String(data.invoice_id)
          : undefined;

      await syncAccountingState(queryClient, activeStoreId, {
        partyId: effectiveParty.id,
        scope: 'INVOICE_SAVED',
      });

      onSaved?.({
        invoiceId: savedInvoiceId,
        invoiceNumber: savedInvoiceNum,
        invoiceType: mapScanVoucherToDbType(voucherType),
        partyId: effectiveParty.id,
        totalPaise: built.summary.computedGrandTotalPaise,
      });
      resetModalState();
      onClose();
    } catch (err: any) {
      setErrorBanner(formatUserError(err).message);
    } finally {
      setIsSavingBill(false);
    }
  };

  const handleOpenInBilling = async () => {
    setErrorBanner(null);

    const effectiveParty = await ensureCommitParty();
    const preCheck = validateScannedBillReadyToCommit({
      storeId: activeStoreId,
      party: effectiveParty,
      items,
    });
    if (!preCheck.valid || !effectiveParty) {
      setErrorBanner(
        preCheck.error || 'Select a Customer and match or create every item before opening in Billing.'
      );
      return;
    }

    const dbInvoiceType = mapScanVoucherToDbType(voucherType);
    const billedItems: BilledLineItem[] = items.map((row, idx) => {
      const canon = mathSummary.canonical.items[idx];
      const uomCode = String(row.unit || 'PCS').trim().toUpperCase() || 'PCS';
      const uomId = isValidUUID(row.uom_id) ? row.uom_id! : getUomIdByCode(uomCode);
      const matchedProd = products.find((p) => p.id === row.product_id);
      const matchedVar =
        matchedProd && row.variant_id
          ? matchedProd.variants?.find((v) => v.id === row.variant_id)
          : undefined;

      return {
        productId: row.product_id!,
        variantId: row.variant_id || undefined,
        variantType: matchedVar?.variant_type || undefined,
        variantSize: matchedVar?.size || (row.size_or_type || undefined),
        itemCode: row.item_code || matchedProd?.item_code || matchedProd?.sku || undefined,
        variantCode: row.variant_code || matchedVar?.variant_code || undefined,
        productName: row.matched_product_name || row.description,
        sku:
          row.variant_code ||
          row.item_code ||
          matchedVar?.sku ||
          matchedProd?.sku ||
          'SCAN',
        hsnCode: row.hsn_code || matchedVar?.hsn_code || matchedProd?.hsn_code || '85390000',
        uomId,
        uomCode,
        tierLevel: 1,
        conversionMultiplier: 1,
        quantity: Number(row.qty),
        baseQuantityDeducted: Number(row.qty),
        unitRatePaise: canon ? canon.unitRatePaise : rupeesToPaise(row.rate_rupees),
        discountType: 'PERCENT',
        discountValue: 0,
        discountPercent: 0,
        discountPaise: 0,
        taxablePaise: canon ? canon.taxableValuePaise : rupeesToPaise(row.rate_rupees),
        gstRate: dbInvoiceType === 'PAKKA_GST' ? Number(row.gst_percent) || 0 : 0,
        cgstPaise: canon ? canon.cgstPaise : 0,
        sgstPaise: canon ? canon.sgstPaise : 0,
        igstPaise: canon ? canon.igstPaise : 0,
        totalPaise: canon ? canon.totalPaise : rupeesToPaise(row.rate_rupees),
        isRateManuallyEdited: true,
      };
    });

    const draftPayload: ScanBillOpenInBillingPayload = {
      party: effectiveParty,
      invoiceType: dbInvoiceType,
      invoiceDate: billDate || todayIso,
      billNumber: billNumber || null,
      paymentMode,
      items: billedItems,
      notes: scanNotes || null,
    };

    if (onOpenInBilling) {
      await onOpenInBilling(draftPayload);
      resetModalState();
      onClose();
      return;
    }

    await saveDuplicateBillingDraft({
      source: 'AI_SCAN',
      party: effectiveParty,
      invoiceType: dbInvoiceType,
      invoiceDate: billDate || todayIso,
      invoiceNumber: billNumber || 'AI-SCAN',
      paymentMode,
      items: billedItems,
      applyFreightTransportGst: dbInvoiceType === 'PAKKA_GST',
    });

    if (typeof window !== 'undefined') {
      window.dispatchEvent(new CustomEvent('mas-load-billing-draft'));
    }

    resetModalState();
    onClose();
    router.push('/');
  };

  if (!isOpen) return null;

  return (
    <>
      <div
        className="fixed inset-0 z-[70] bg-slate-900/60 flex items-center justify-center p-2 sm:p-4 select-none"
        role="dialog"
        aria-modal="true"
        aria-label="Scan Bill or Estimate Memo with AI"
      >
        <div
          className="bg-white border border-[#E2E8F0] rounded-[6px] w-full max-w-6xl max-h-[94vh] flex flex-col overflow-hidden text-[#0F172A]"
          onClick={(e) => e.stopPropagation()}
        >
          {/* Flat Header */}
          <div className="min-h-[52px] px-4 py-2.5 border-b border-[#E2E8F0] bg-white flex items-center justify-between gap-3 shrink-0">
            <div className="flex items-center gap-2.5 min-w-0">
              <div className="w-8 h-8 rounded-[6px] bg-[#EFF6FF] border border-[#DBEAFE] flex items-center justify-center text-[#2563EB] shrink-0">
                <Sparkles className="w-4 h-4" />
              </div>
              <div className="min-w-0">
                <h2 className="text-[15px] font-semibold text-[#0F172A] truncate">
                  Scan Bill / Memo to Create Invoice
                </h2>
                <p className="text-[11px] text-[#475569] truncate">
                  {step === 'CAPTURE'
                    ? 'Take a photo or upload JPG/PNG/WebP — resized safely before AI extraction'
                    : step === 'SCANNING'
                    ? scanStageText
                    : 'Review extracted items, match party & catalog, then save directly or open in Billing'}
                </p>
              </div>
            </div>

            <div className="flex items-center gap-2 shrink-0">
              {step === 'REVIEW' && (
                <button
                  type="button"
                  onClick={() => resetModalState()}
                  className="h-9 px-3 rounded-[6px] border border-[#E2E8F0] bg-white hover:bg-[#F1F5F9] text-[12px] font-medium text-[#475569] inline-flex items-center gap-1.5 cursor-pointer"
                >
                  <RefreshCw className="w-3.5 h-3.5" />
                  <span>Rescan</span>
                </button>
              )}
              <button
                type="button"
                onClick={() => {
                  resetModalState();
                  onClose();
                }}
                aria-label="Close Scan Modal"
                className="h-9 w-9 rounded-[6px] border border-[#E2E8F0] bg-white hover:bg-[#F1F5F9] text-[#475569] inline-flex items-center justify-center cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
          </div>

          {/* Global Inline Error Banner */}
          {errorBanner && (
            <div className="px-4 py-2.5 bg-[#FEF2F2] border-b border-red-200 text-[#B91C1C] text-[12px] font-medium flex items-center justify-between gap-2 shrink-0">
              <div className="flex items-center gap-2 min-w-0">
                <ShieldAlert className="w-4 h-4 shrink-0" />
                <span className="break-words">{errorBanner}</span>
              </div>
              <button
                type="button"
                onClick={() => setErrorBanner(null)}
                className="text-[#B91C1C] hover:opacity-75 font-bold px-1 cursor-pointer shrink-0"
              >
                &times;
              </button>
            </div>
          )}

          {/* STEP 1: CAPTURE & CLIENT COMPRESSION */}
          {step === 'CAPTURE' && (
            <div className="flex-1 overflow-y-auto p-4 sm:p-6 bg-[#F8FAFC] flex items-center justify-center">
              <div
                onDragOver={(e) => {
                  e.preventDefault();
                  setIsDraggingFile(true);
                }}
                onDragLeave={() => setIsDraggingFile(false)}
                onDrop={(e) => {
                  e.preventDefault();
                  setIsDraggingFile(false);
                  const file = e.dataTransfer.files?.[0];
                  if (file) void processSelectedImageFile(file);
                }}
                className={`w-full max-w-2xl bg-white border-2 border-dashed rounded-[6px] p-6 sm:p-8 text-center transition-colors ${
                  isDraggingFile
                    ? 'border-[#2563EB] bg-[#EFF6FF]/40'
                    : 'border-[#CBD5E1] hover:border-[#94A3B8]'
                }`}
              >
                <div className="w-12 h-12 rounded-[6px] bg-[#EFF6FF] border border-[#DBEAFE] text-[#2563EB] flex items-center justify-center mx-auto mb-3">
                  <Camera className="w-6 h-6" />
                </div>

                <h3 className="text-[16px] font-semibold text-[#0F172A]">
                  Capture Photo or Upload Bill Image
                </h3>
                <p className="text-[13px] text-[#475569] mt-1.5 max-w-md mx-auto">
                  Works on handwritten estimate memos and printed GST invoices. Photos are resized on your device (&le; 1600px, JPEG) for fast shop Wi-Fi uploads.
                </p>

                <input
                  ref={cameraInputRef}
                  type="file"
                  accept="image/*"
                  capture="environment"
                  onChange={handleFileInputChange}
                  className="hidden"
                />
                <input
                  ref={fileInputRef}
                  type="file"
                  accept="image/jpeg,image/png,image/webp"
                  onChange={handleFileInputChange}
                  className="hidden"
                />

                <div className="mt-5 flex flex-wrap items-center justify-center gap-3">
                  <button
                    type="button"
                    disabled={isReadOnlyLicense}
                    onClick={() => cameraInputRef.current?.click()}
                    className="min-h-[44px] px-4 rounded-[6px] bg-[#2563EB] hover:bg-[#1D4ED8] disabled:bg-[#CBD5E1] text-white text-[14px] font-semibold inline-flex items-center gap-2 cursor-pointer"
                  >
                    <Camera className="w-4 h-4" />
                    <span>Take Photo (Camera)</span>
                  </button>

                  <button
                    type="button"
                    disabled={isReadOnlyLicense}
                    onClick={() => fileInputRef.current?.click()}
                    className="min-h-[44px] px-4 rounded-[6px] bg-white hover:bg-[#F1F5F9] border border-[#E2E8F0] disabled:opacity-50 text-[#0F172A] text-[14px] font-semibold inline-flex items-center gap-2 cursor-pointer"
                  >
                    <Upload className="w-4 h-4 text-[#475569]" />
                    <span>Upload JPG / PNG / WebP</span>
                  </button>
                </div>

                <div className="mt-5 pt-4 border-t border-[#E2E8F0] grid grid-cols-1 sm:grid-cols-3 gap-2 text-left text-[11px] text-[#475569]">
                  <div className="bg-[#F8FAFC] border border-[#E2E8F0] rounded-[6px] px-3 py-2">
                    <span className="font-semibold text-[#0F172A] block">1. Auto-Classify</span>
                    Detects Tax Invoice vs Estimate Memo &amp; forces 0% GST on memos.
                  </div>
                  <div className="bg-[#F8FAFC] border border-[#E2E8F0] rounded-[6px] px-3 py-2">
                    <span className="font-semibold text-[#0F172A] block">2. Catalog Match</span>
                    Matches GSTIN, phone, name &amp; variants to live store UUIDs.
                  </div>
                  <div className="bg-[#F8FAFC] border border-[#E2E8F0] rounded-[6px] px-3 py-2">
                    <span className="font-semibold text-[#0F172A] block">3. Atomic Commit</span>
                    Saves cleanly via server RPC with stock deduction &amp; ledger sync.
                  </div>
                </div>
              </div>
            </div>
          )}

          {/* STEP 1B: PROGRESS STATE */}
          {step === 'SCANNING' && (
            <div className="flex-1 p-8 bg-[#F8FAFC] flex flex-col items-center justify-center text-center space-y-4">
              {previewDataUrl && (
                <div className="w-44 h-44 rounded-[6px] border border-[#E2E8F0] bg-white overflow-hidden p-1">
                  {/* eslint-disable-next-line @next/next/no-img-element */}
                  <img
                    src={previewDataUrl}
                    alt="Compressed bill preview"
                    className="w-full h-full object-contain"
                  />
                </div>
              )}
              <div className="flex items-center gap-2.5 text-[15px] font-semibold text-[#0F172A]">
                <Loader2 className="w-5 h-5 text-[#2563EB] animate-spin" />
                <span>{scanStageText}</span>
              </div>
              {compressedInfoLabel && (
                <p className="text-[12px] font-mono text-[#475569]">
                  Optimized upload: {compressedInfoLabel}
                </p>
              )}
              <button
                type="button"
                onClick={handleCancelScan}
                className="min-h-[40px] px-4 rounded-[6px] bg-white hover:bg-[#F1F5F9] border border-[#E2E8F0] text-[13px] font-semibold text-[#475569] cursor-pointer"
              >
                Cancel
              </button>
            </div>
          )}

          {/* STEP 2: SIDE-BY-SIDE IMAGE + REVIEW & AUTO-MATCH FORM */}
          {step === 'REVIEW' && (
            <div className="flex-1 min-h-0 flex flex-col lg:grid lg:grid-cols-[360px_minmax(0,1fr)] xl:grid-cols-[420px_minmax(0,1fr)] overflow-hidden">
              {/* LEFT / TOP: Zoomable Bill Photo Preview */}
              <div className="bg-[#F8FAFC] border-b lg:border-b-0 lg:border-r border-[#E2E8F0] flex flex-col min-h-[210px] max-h-[34vh] lg:max-h-none lg:min-h-0">
                <div className="px-3 py-2 border-b border-[#E2E8F0] bg-white flex items-center justify-between gap-2 shrink-0">
                  <div className="flex items-center gap-1.5 text-[12px] font-semibold text-[#0F172A]">
                    <FileText className="w-3.5 h-3.5 text-[#2563EB]" />
                    <span>Captured Image</span>
                    {compressedInfoLabel && (
                      <span className="text-[10px] font-mono text-[#64748B] hidden sm:inline">
                        ({compressedInfoLabel})
                      </span>
                    )}
                  </div>
                  <div className="flex items-center gap-1">
                    <button
                      type="button"
                      onClick={() => setImageZoom((z) => Math.max(0.75, Number((z - 0.25).toFixed(2))))}
                      title="Zoom Out"
                      className="h-7 w-7 rounded-[6px] border border-[#E2E8F0] bg-white hover:bg-[#F1F5F9] inline-flex items-center justify-center text-[#475569] cursor-pointer"
                    >
                      <ZoomOut className="w-3.5 h-3.5" />
                    </button>
                    <span className="text-[11px] font-mono tabular-nums px-1.5 text-[#475569]">
                      {Math.round(imageZoom * 100)}%
                    </span>
                    <button
                      type="button"
                      onClick={() => setImageZoom((z) => Math.min(3, Number((z + 0.25).toFixed(2))))}
                      title="Zoom In"
                      className="h-7 w-7 rounded-[6px] border border-[#E2E8F0] bg-white hover:bg-[#F1F5F9] inline-flex items-center justify-center text-[#475569] cursor-pointer"
                    >
                      <ZoomIn className="w-3.5 h-3.5" />
                    </button>
                    <button
                      type="button"
                      onClick={() => setImageZoom(1)}
                      title="Reset Zoom"
                      className="h-7 px-2 rounded-[6px] border border-[#E2E8F0] bg-white hover:bg-[#F1F5F9] text-[11px] font-medium text-[#475569] cursor-pointer"
                    >
                      <RotateCcw className="w-3 h-3" />
                    </button>
                  </div>
                </div>

                <div className="flex-1 overflow-auto p-3 flex items-start justify-center bg-[#F1F5F9]">
                  {previewDataUrl ? (
                    // eslint-disable-next-line @next/next/no-img-element
                    <img
                      src={previewDataUrl}
                      alt="Scanned bill reference"
                      style={{
                        width: `${Math.round(imageZoom * 100)}%`,
                        maxWidth: 'none',
                      }}
                      className="rounded-[6px] border border-[#E2E8F0] bg-white object-contain"
                    />
                  ) : (
                    <div className="text-[12px] text-[#64748B] py-8">No preview available</div>
                  )}
                </div>
              </div>

              {/* RIGHT / BOTTOM: Editable Structured Review & Matching */}
              <div className="flex-1 min-h-0 overflow-y-auto bg-white p-3.5 sm:p-4 space-y-3.5">
                {/* Discrepancy or Low-Confidence Amber Banner */}
                {(mathSummary.needsVerificationBanner || scanNotes) && (
                  <div className="bg-[#FFFBEB] border border-amber-200 rounded-[6px] px-3.5 py-2.5 text-[12px] text-[#92400E] space-y-1">
                    {mathSummary.verificationBannerText && (
                      <div className="flex items-start gap-2 font-semibold">
                        <AlertTriangle className="w-4 h-4 text-[#B45309] shrink-0 mt-0.5" />
                        <span>{mathSummary.verificationBannerText}</span>
                      </div>
                    )}
                    {scanNotes && (
                      <div className="text-[11px] text-[#B45309] pl-6">
                        AI Note: {scanNotes}
                      </div>
                    )}
                  </div>
                )}

                {/* Voucher Type, Date, Ref #, Payment Mode */}
                <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-2.5">
                  <div>
                    <label className="block text-[11px] font-semibold text-[#475569] mb-1">
                      Document Type
                    </label>
                    <div className="grid grid-cols-2 bg-[#F8FAFC] p-0.5 rounded-[6px] border border-[#E2E8F0] h-10">
                      <button
                        type="button"
                        onClick={() => handleVoucherTypeSwitch('TAX_INVOICE')}
                        className={`rounded-[4px] text-[12px] font-semibold cursor-pointer ${
                          voucherType === 'TAX_INVOICE'
                            ? 'bg-[#2563EB] text-white'
                            : 'text-[#475569] hover:text-[#0F172A]'
                        }`}
                      >
                        Tax Invoice
                      </button>
                      <button
                        type="button"
                        onClick={() => handleVoucherTypeSwitch('ESTIMATE_MEMO')}
                        className={`rounded-[4px] text-[12px] font-semibold cursor-pointer ${
                          voucherType === 'ESTIMATE_MEMO'
                            ? 'bg-white border border-[#E2E8F0] text-[#2563EB]'
                            : 'text-[#475569] hover:text-[#0F172A]'
                        }`}
                      >
                        Estimate Memo
                      </button>
                    </div>
                  </div>

                  <div>
                    <label className="block text-[11px] font-semibold text-[#475569] mb-1">
                      Bill Date
                    </label>
                    <input
                      type="date"
                      value={billDate}
                      onChange={(e) => setBillDate(e.target.value)}
                      className="w-full h-10 px-2.5 bg-white border border-[#E2E8F0] rounded-[6px] font-mono text-[13px] text-[#0F172A] mas-focus-ring"
                    />
                  </div>

                  <div>
                    <label className="block text-[11px] font-semibold text-[#475569] mb-1">
                      Scanned Ref #
                    </label>
                    <input
                      type="text"
                      value={billNumber}
                      onChange={(e) => setBillNumber(e.target.value)}
                      placeholder="Auto-assigned on save"
                      className="w-full h-10 px-2.5 bg-white border border-[#E2E8F0] rounded-[6px] font-mono text-[13px] text-[#0F172A] mas-focus-ring"
                    />
                  </div>

                  <div>
                    <label className="block text-[11px] font-semibold text-[#475569] mb-1">
                      Payment Mode
                    </label>
                    <select
                      value={paymentMode}
                      onChange={(e) => setPaymentMode(e.target.value as any)}
                      className="w-full h-10 px-2.5 bg-white border border-[#E2E8F0] rounded-[6px] text-[13px] font-medium text-[#0F172A] mas-focus-ring cursor-pointer"
                    >
                      <option value="CREDIT">Credit Ledger</option>
                      <option value="CASH">Cash Counter</option>
                      <option value="UPI">UPI / QR Code</option>
                      <option value="BANK_TRANSFER">Bank Transfer</option>
                    </select>
                  </div>
                </div>

                {/* Party Auto-Match Card */}
                <div className="border border-[#E2E8F0] rounded-[6px] p-3 bg-[#F8FAFC] space-y-2.5">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex flex-wrap items-center gap-2 min-w-0">
                      {selectedParty ? (
                        <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-[#ECFDF5] border border-emerald-200 text-[#047857] text-[11px] font-semibold">
                          <CheckCircle2 className="w-3 h-3" />
                          <span>
                            Matched Party
                            {partyMatchReason === 'GSTIN'
                              ? ' (GSTIN)'
                              : partyMatchReason === 'PHONE'
                              ? ' (Phone)'
                              : partyMatchReason === 'CREATED'
                              ? ' (New)'
                              : ''}
                          </span>
                        </span>
                      ) : (
                        <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-[#FFFBEB] border border-amber-200 text-[#B45309] text-[11px] font-semibold">
                          <AlertTriangle className="w-3 h-3" />
                          <span>Unmatched Party — Action Needed</span>
                        </span>
                      )}

                      <span className="text-[14px] font-semibold text-[#0F172A] truncate">
                        {selectedParty?.name || rawScanData?.party_name || 'No customer selected'}
                      </span>
                      {selectedParty?.gstin && (
                        <span className="text-[11px] font-mono text-[#475569] bg-white border border-[#E2E8F0] px-1.5 py-0.5 rounded">
                          {selectedParty.gstin}
                        </span>
                      )}
                      {selectedParty?.phone && (
                        <span className="text-[11px] font-mono text-[#475569]">
                          {selectedParty.phone}
                        </span>
                      )}
                    </div>

                    <div className="flex items-center gap-1.5 shrink-0">
                      <button
                        type="button"
                        onClick={() => setShowPartySelector(true)}
                        className="h-9 px-3 rounded-[6px] bg-white hover:bg-[#F1F5F9] border border-[#E2E8F0] text-[12px] font-semibold text-[#0F172A] inline-flex items-center gap-1.5 cursor-pointer"
                      >
                        <Search className="w-3.5 h-3.5 text-[#475569]" />
                        <span>{selectedParty ? 'Switch Party' : 'Select Party'}</span>
                      </button>

                      <button
                        type="button"
                        disabled={isReadOnlyLicense}
                        onClick={() => setShowInlineQuickParty((prev) => !prev)}
                        className="h-9 px-3 rounded-[6px] bg-white hover:bg-[#EFF6FF] border border-[#2563EB]/40 text-[12px] font-semibold text-[#2563EB] inline-flex items-center gap-1 cursor-pointer disabled:opacity-50"
                      >
                        <UserPlus className="w-3.5 h-3.5" />
                        <span>+ Quick Create Party</span>
                      </button>
                    </div>
                  </div>

                  {!selectedParty && rawScanData && (
                    <div className="text-[11px] text-[#475569]">
                      Scanned text: <strong className="text-[#0F172A]">{rawScanData.party_name}</strong>
                      {rawScanData.party_phone ? ` • ${rawScanData.party_phone}` : ''}
                      {rawScanData.party_gstin ? ` • GSTIN ${rawScanData.party_gstin}` : ''}
                    </div>
                  )}

                  {showInlineQuickParty && (
                    <div className="pt-2.5 border-t border-[#E2E8F0] grid grid-cols-1 sm:grid-cols-[minmax(0,1.4fr)_minmax(0,1fr)_minmax(0,1fr)_auto] gap-2 items-end">
                      <div>
                        <label className="block text-[11px] font-semibold text-[#475569] mb-1">
                          Party Name *
                        </label>
                        <input
                          type="text"
                          value={quickPartyName}
                          onChange={(e) => setQuickPartyName(e.target.value)}
                          placeholder="Customer Legal / Shop Name"
                          className="w-full h-10 px-2.5 bg-white border border-[#E2E8F0] rounded-[6px] text-[13px] font-medium text-[#0F172A] mas-focus-ring"
                        />
                      </div>
                      <div>
                        <label className="block text-[11px] font-semibold text-[#475569] mb-1">
                          Phone / WhatsApp
                        </label>
                        <input
                          type="text"
                          value={quickPartyPhone}
                          onChange={(e) => setQuickPartyPhone(e.target.value)}
                          placeholder="10-digit mobile"
                          className="w-full h-10 px-2.5 bg-white border border-[#E2E8F0] rounded-[6px] font-mono text-[13px] text-[#0F172A] mas-focus-ring"
                        />
                      </div>
                      <div>
                        <label className="block text-[11px] font-semibold text-[#475569] mb-1">
                          GSTIN (Optional)
                        </label>
                        <input
                          type="text"
                          value={quickPartyGstin}
                          onChange={(e) => setQuickPartyGstin(e.target.value.toUpperCase())}
                          placeholder="27AAAAA0000A1Z5"
                          maxLength={15}
                          className="w-full h-10 px-2.5 bg-white border border-[#E2E8F0] rounded-[6px] font-mono text-[13px] uppercase text-[#0F172A] mas-focus-ring"
                        />
                      </div>
                      <button
                        type="button"
                        disabled={isCreatingParty || isReadOnlyLicense}
                        onClick={handleInlineQuickCreateParty}
                        className="h-10 px-3.5 rounded-[6px] bg-[#2563EB] hover:bg-[#1D4ED8] disabled:opacity-50 text-white text-[12px] font-semibold inline-flex items-center justify-center gap-1.5 cursor-pointer shrink-0"
                      >
                        {isCreatingParty ? (
                          <Loader2 className="w-3.5 h-3.5 animate-spin" />
                        ) : (
                          <CheckCircle2 className="w-3.5 h-3.5" />
                        )}
                        <span>{isCreatingParty ? 'Saving...' : 'Save Party'}</span>
                      </button>
                    </div>
                  )}
                </div>

                {/* Extracted Items Table + Auto-Match Controls */}
                <div className="border border-[#E2E8F0] rounded-[6px] overflow-hidden">
                  <div className="px-3 py-2 bg-[#F8FAFC] border-b border-[#E2E8F0] flex items-center justify-between gap-2">
                    <div className="flex items-center gap-2">
                      <span className="text-[12px] font-semibold text-[#0F172A]">
                        Line Items ({items.length})
                      </span>
                      {unmatchedCount > 0 ? (
                        <span className="px-2 py-0.5 rounded-full bg-[#FFFBEB] border border-amber-200 text-[#B45309] text-[11px] font-semibold">
                          {unmatchedCount} Unmatched
                        </span>
                      ) : (
                        <span className="px-2 py-0.5 rounded-full bg-[#ECFDF5] border border-emerald-200 text-[#047857] text-[11px] font-semibold">
                          All Matched
                        </span>
                      )}
                    </div>
                    <button
                      type="button"
                      onClick={handleAddBlankRow}
                      className="h-8 px-2.5 rounded-[6px] bg-white hover:bg-[#F1F5F9] border border-[#E2E8F0] text-[12px] font-semibold text-[#0F172A] inline-flex items-center gap-1 cursor-pointer"
                    >
                      <Plus className="w-3.5 h-3.5" />
                      <span>Add Line</span>
                    </button>
                  </div>

                  <div className="overflow-x-auto">
                    <table className="w-full border-collapse text-[13px] min-w-[680px]">
                      <thead>
                        <tr className="bg-[#F8FAFC] border-b border-[#E2E8F0] text-[11px] font-semibold text-[#475569] uppercase tracking-wider">
                          <th className="py-2 px-2.5 text-center w-9 border-r border-[#E2E8F0]">#</th>
                          <th className="py-2 px-2.5 text-left border-r border-[#E2E8F0]">
                            Item / Type &amp; Catalog Match
                          </th>
                          <th className="py-2 px-2 text-right w-20 border-r border-[#E2E8F0]">Qty</th>
                          <th className="py-2 px-2 text-center w-20 border-r border-[#E2E8F0]">Unit</th>
                          <th className="py-2 px-2 text-right w-28 border-r border-[#E2E8F0]">Rate (₹)</th>
                          {voucherType === 'TAX_INVOICE' && (
                            <th className="py-2 px-2 text-right w-20 border-r border-[#E2E8F0]">GST %</th>
                          )}
                          <th className="py-2 px-2.5 text-right w-28 border-r border-[#E2E8F0]">
                            Amount (₹)
                          </th>
                          <th className="py-2 px-2 text-center w-10">Del</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-[#E2E8F0]">
                        {items.map((row, idx) => {
                          const computedLinePaise = mathSummary.lineTotalsPaise[idx] ?? 0;
                          const extractedLinePaise = rupeesToPaise(row.extracted_amount_rupees);
                          const hasRowDiff =
                            extractedLinePaise > 0 && computedLinePaise !== extractedLinePaise;
                          const isMatched = Boolean(row.product_id && isValidUUID(row.product_id));
                          const isCreatingThis = creatingItemRowKey === row.localKey;

                          return (
                            <tr
                              key={row.localKey}
                              className={hasRowDiff ? 'bg-[#FFFBEB]/60' : 'bg-white hover:bg-[#F8FAFC]'}
                            >
                              <td className="py-2 px-2 text-center font-mono text-[12px] text-[#64748B] border-r border-[#E2E8F0] align-top">
                                {idx + 1}
                              </td>
                              <td className="py-2 px-2.5 border-r border-[#E2E8F0] align-top space-y-1.5">
                                <div className="grid grid-cols-1 sm:grid-cols-[minmax(0,1fr)_120px] gap-1.5">
                                  <input
                                    type="text"
                                    value={row.description}
                                    onChange={(e) =>
                                      handleUpdateRow(row.localKey, {
                                        description: e.target.value,
                                      })
                                    }
                                    placeholder="Item name..."
                                    aria-label={`Row ${idx + 1} description`}
                                    className="h-9 px-2 bg-white border border-[#E2E8F0] rounded-[6px] text-[13px] font-medium text-[#0F172A] mas-focus-ring"
                                  />
                                  <input
                                    type="text"
                                    value={row.size_or_type}
                                    onChange={(e) =>
                                      handleUpdateRow(row.localKey, {
                                        size_or_type: e.target.value,
                                      })
                                    }
                                    placeholder="Size / Type"
                                    aria-label={`Row ${idx + 1} size or type`}
                                    className="h-9 px-2 bg-white border border-[#E2E8F0] rounded-[6px] text-[12px] text-[#475569] mas-focus-ring"
                                  />
                                </div>

                                <div className="flex flex-wrap items-center gap-1.5">
                                  {isMatched ? (
                                    <>
                                      <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-[#ECFDF5] border border-emerald-200 text-[#047857] text-[11px] font-semibold">
                                        <CheckCircle2 className="w-3 h-3" />
                                        <span>
                                          Matched: {row.matched_product_name}
                                          {row.matched_variant_label
                                            ? ` (${row.matched_variant_label})`
                                            : ''}
                                        </span>
                                      </span>
                                      <button
                                        type="button"
                                        onClick={() => setPickingItemRowKey(row.localKey)}
                                        className="text-[11px] font-semibold text-[#2563EB] hover:underline cursor-pointer px-1"
                                      >
                                        Swap Item
                                      </button>
                                    </>
                                  ) : (
                                    <>
                                      <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-[#FFFBEB] border border-amber-200 text-[#B45309] text-[11px] font-semibold">
                                        <AlertTriangle className="w-3 h-3" />
                                        <span>Unmatched — Action Needed</span>
                                      </span>
                                      <button
                                        type="button"
                                        onClick={() => setPickingItemRowKey(row.localKey)}
                                        className="h-7 px-2 rounded-[6px] bg-white hover:bg-[#F1F5F9] border border-[#E2E8F0] text-[11px] font-semibold text-[#0F172A] cursor-pointer"
                                      >
                                        Pick Existing Item
                                      </button>
                                      <button
                                        type="button"
                                        disabled={isCreatingThis || isReadOnlyLicense}
                                        onClick={() => handleOneClickCreateItemInCatalog(row)}
                                        className="h-7 px-2 rounded-[6px] bg-[#EFF6FF] hover:bg-blue-100 border border-[#2563EB]/30 text-[11px] font-semibold text-[#2563EB] inline-flex items-center gap-1 cursor-pointer disabled:opacity-50"
                                      >
                                        {isCreatingThis ? (
                                          <Loader2 className="w-3 h-3 animate-spin" />
                                        ) : (
                                          <PackagePlus className="w-3 h-3" />
                                        )}
                                        <span>
                                          {isCreatingThis ? 'Creating...' : '+ Create in Catalog'}
                                        </span>
                                      </button>
                                    </>
                                  )}
                                </div>
                              </td>

                              <td className="py-2 px-1.5 border-r border-[#E2E8F0] align-top">
                                <input
                                  type="number"
                                  step="any"
                                  min="0.001"
                                  value={row.qty}
                                  onChange={(e) =>
                                    handleUpdateRow(row.localKey, {
                                      qty: Math.max(0, parseFloat(e.target.value) || 0),
                                    })
                                  }
                                  aria-label={`Row ${idx + 1} qty`}
                                  className={`w-full h-9 px-2 rounded-[6px] border font-mono tabular-nums text-right font-semibold text-[13px] mas-focus-ring ${
                                    hasRowDiff
                                      ? 'border-amber-400 bg-white'
                                      : 'border-[#E2E8F0] bg-white'
                                  }`}
                                />
                              </td>

                              <td className="py-2 px-1.5 border-r border-[#E2E8F0] align-top">
                                <select
                                  value={row.unit}
                                  onChange={(e) =>
                                    handleUpdateRow(row.localKey, { unit: e.target.value })
                                  }
                                  aria-label={`Row ${idx + 1} unit`}
                                  className="w-full h-9 px-1.5 rounded-[6px] border border-[#E2E8F0] bg-white text-[12px] font-medium mas-focus-ring cursor-pointer"
                                >
                                  {UNIT_OPTIONS.map((u) => (
                                    <option key={u} value={u}>
                                      {u}
                                    </option>
                                  ))}
                                </select>
                              </td>

                              <td className="py-2 px-1.5 border-r border-[#E2E8F0] align-top">
                                <input
                                  type="number"
                                  step="any"
                                  min="0"
                                  value={row.rate_rupees}
                                  onChange={(e) =>
                                    handleUpdateRow(row.localKey, {
                                      rate_rupees: Math.max(0, parseFloat(e.target.value) || 0),
                                    })
                                  }
                                  aria-label={`Row ${idx + 1} rate`}
                                  className={`w-full h-9 px-2 rounded-[6px] border font-mono tabular-nums text-right font-semibold text-[13px] mas-focus-ring ${
                                    hasRowDiff
                                      ? 'border-amber-400 bg-white'
                                      : 'border-[#E2E8F0] bg-white'
                                  }`}
                                />
                              </td>

                              {voucherType === 'TAX_INVOICE' && (
                                <td className="py-2 px-1.5 border-r border-[#E2E8F0] align-top">
                                  <select
                                    value={row.gst_percent}
                                    onChange={(e) =>
                                      handleUpdateRow(row.localKey, {
                                        gst_percent: Number(e.target.value) || 0,
                                      })
                                    }
                                    aria-label={`Row ${idx + 1} GST percent`}
                                    className="w-full h-9 px-1.5 rounded-[6px] border border-[#E2E8F0] bg-white font-mono tabular-nums text-right text-[12px] mas-focus-ring cursor-pointer"
                                  >
                                    {GST_OPTIONS.map((g) => (
                                      <option key={g} value={g}>
                                        {g}%
                                      </option>
                                    ))}
                                  </select>
                                </td>
                              )}

                              <td className="py-2 px-2.5 border-r border-[#E2E8F0] align-top text-right font-mono tabular-nums">
                                <div className="font-bold text-[#0F172A]">
                                  {formatINR(computedLinePaise)}
                                </div>
                                {hasRowDiff && (
                                  <div className="text-[10px] text-[#B45309]">
                                    Photo: {formatINR(extractedLinePaise)}
                                  </div>
                                )}
                              </td>

                              <td className="py-2 px-1.5 text-center align-top">
                                <button
                                  type="button"
                                  onClick={() => handleRemoveRow(row.localKey)}
                                  title="Remove line item"
                                  className="h-9 w-8 rounded-[6px] text-[#94A3B8] hover:text-[#B91C1C] hover:bg-[#FEF2F2] inline-flex items-center justify-center cursor-pointer"
                                >
                                  <Trash2 className="w-4 h-4" />
                                </button>
                              </td>
                            </tr>
                          );
                        })}
                        {items.length === 0 && (
                          <tr>
                            <td
                              colSpan={voucherType === 'TAX_INVOICE' ? 8 : 7}
                              className="py-6 text-center text-[13px] text-[#64748B]"
                            >
                              No line items remaining. Click <strong>Add Line</strong> or{' '}
                              <strong>Rescan</strong>.
                            </td>
                          </tr>
                        )}
                      </tbody>
                    </table>
                  </div>
                </div>
              </div>
            </div>
          )}

          {/* STICKY FOOTER SUMMARY + ACTION BUTTONS (STEP 3) */}
          {step === 'REVIEW' && (
            <div className="border-t border-[#E2E8F0] bg-[#F8FAFC] px-4 py-3 flex flex-wrap items-center justify-between gap-3 shrink-0">
              <div className="flex flex-wrap items-center gap-4 text-[12px] font-mono tabular-nums">
                <div>
                  <span className="text-[#475569] font-sans">
                    {voucherType === 'TAX_INVOICE' ? 'Taxable:' : 'Subtotal:'}{' '}
                  </span>
                  <strong className="text-[#0F172A]">
                    {formatINR(mathSummary.canonical.taxableValuePaise)}
                  </strong>
                </div>

                {voucherType === 'TAX_INVOICE' && (
                  <div>
                    <span className="text-[#475569] font-sans">
                      {isInterState ? 'IGST:' : 'CGST+SGST:'}{' '}
                    </span>
                    <strong className="text-[#0F172A]">
                      {formatINR(mathSummary.canonical.totalTaxPaise)}
                    </strong>
                  </div>
                )}

                {mathSummary.canonical.roundOffPaise !== 0 && (
                  <div>
                    <span className="text-[#475569] font-sans">Round Off: </span>
                    <strong className="text-[#0F172A]">
                      {mathSummary.canonical.roundOffPaise > 0 ? '+' : ''}
                      {formatINR(mathSummary.canonical.roundOffPaise)}
                    </strong>
                  </div>
                )}

                <div className="pl-3 border-l border-[#E2E8F0]">
                  <span className="text-[#475569] font-sans font-semibold">Grand Total: </span>
                  <strong className="text-[16px] text-[#0F172A]">
                    {formatINR(mathSummary.computedGrandTotalPaise)}
                  </strong>
                </div>
              </div>

              <div className="flex flex-wrap items-center gap-2 ml-auto">
                <button
                  type="button"
                  disabled={isSavingBill}
                  onClick={handleOpenInBilling}
                  className="min-h-[40px] px-3.5 rounded-[6px] bg-white hover:bg-[#F1F5F9] border border-[#E2E8F0] text-[#0F172A] text-[13px] font-semibold inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
                >
                  <span>Open in Billing Screen</span>
                  <ArrowRight className="w-4 h-4 text-[#475569]" />
                </button>

                <button
                  type="button"
                  disabled={isSavingBill || isReadOnlyLicense}
                  onClick={handleConfirmAndSaveBill}
                  className="min-h-[40px] px-4 rounded-[6px] bg-[#2563EB] hover:bg-[#1D4ED8] disabled:bg-[#94A3B8] text-white text-[13px] font-semibold inline-flex items-center gap-2 cursor-pointer"
                >
                  {isSavingBill ? (
                    <Loader2 className="w-4 h-4 animate-spin" />
                  ) : (
                    <CheckCircle2 className="w-4 h-4" />
                  )}
                  <span>{isSavingBill ? 'Saving Bill...' : 'Confirm & Save Bill'}</span>
                </button>
              </div>
            </div>
          )}
        </div>
      </div>

      {/* Reusable Customer Selector Overlay */}
      <BillingCustomerSelector
        isOpen={showPartySelector}
        initialQuery={rawScanData?.party_name || ''}
        activeVoucherType={mapScanVoucherToDbType(voucherType)}
        customers={customerOverlayRecords}
        onSelectCustomer={handleSelectCustomerFromModal}
        onCreateNew={() => {
          setShowPartySelector(false);
          setShowInlineQuickParty(true);
        }}
        onClose={() => setShowPartySelector(false)}
      />

      {/* Reusable 2-Step Parent -> Variant Catalog Selector */}
      <AlphabeticalOverlayModal
        type="ITEM"
        isOpen={Boolean(pickingItemRowKey)}
        title="Pick Existing Item & Variant"
        initialQuery={
          pickingItemRowKey
            ? items.find((r) => r.localKey === pickingItemRowKey)?.description || ''
            : ''
        }
        activeVoucherType={mapScanVoucherToDbType(voucherType)}
        trackStock={isStockTrackingEnabled}
        items={itemOverlayRecords}
        onSelectItem={handleSelectItemFromOverlay}
        onClose={() => setPickingItemRowKey(null)}
      />
    </>
  );
}
