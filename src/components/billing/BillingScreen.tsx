'use client';

import React, { useState, useEffect, useRef, useMemo, useCallback } from 'react';
import { useRouter, useSearchParams } from 'next/navigation';
import Decimal from 'decimal.js';
import { useHotkeys } from 'react-hotkeys-hook';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { 
  Plus, 
  PlusCircle,
  Trash2, 
  Printer, 
  FileText, 
  Search, 
  User, 
  CreditCard, 
  Tag, 
  RotateCcw,
  Layers,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  CheckCircle2,
  UserPlus,
  Clock,
  Truck,
  Percent,
  ShieldAlert,
  AlertTriangle,
  ShoppingBag,
  Boxes,
  X,
  Pencil,
  MessageCircle,
  Mail,
  LayoutGrid,
  List as ListIcon,
  Camera,
  Eye,
  Save,
  Download,
  BookOpen,
  Lock,
} from 'lucide-react';
import { 
  toPaise, 
  toRupees, 
  formatINR, 
  calculateItemFinancials, 
  splitIntraStateGstPaise
} from '@/lib/money';
import {
  calculateCanonicalInvoice,
  getIndianFinancialYear,
  generateVoucherNumberPreview,
  parseLiveNumericInput,
} from '@/lib/invoice-math';
import { 
  CachedProduct, 
  CachedProductVariant,
  CachedProductSize,
  CachedProductCategory,
  CachedParty, 
  getCachedProducts, 
  getCachedParties, 
  cacheProducts, 
  cacheParties, 
  addCachedParty,
  syncMasterDataFromSupabase,
  generateNextOfflineInvoiceNumber,
  queueOfflineInvoice,
  syncPendingInvoices,
  discardOfflineInvoice,
  isPermanentSyncRejection,
  flushPendingSyncQueue,
  isEntityQueuedInSyncQueue,
  resolveStoreCounterCashPartyId,
  generateUUID,
  isValidUUID,
  getUomIdByCode,
  saveActiveBillingDraft,
  getActiveBillingDraft,
  clearActiveBillingDraft,
  getDuplicateBillingDraft,
  clearDuplicateBillingDraft,
  getCachedServerInvoicesForOffline,
  getAllOfflineInvoices,
  applyOfflineMemoUpdate,
  sanitizeInvoiceSyncPayload,
  logMasSyncError,
} from '@/lib/offline-store';
import { syncAccountingState } from '@/lib/sync-accounting-state';
import { handleFormEnterNavigation, hasActiveNavigationOverlay } from '@/lib/enter-navigation';
import { formatUserError } from '@/lib/format-user-error';
import { invoicePayloadSchema, filterCommittedInvoiceItems, formatZodError } from '@/lib/validators';
import { supabase, isSupabaseConfigured } from '@/lib/supabase';
import { COUNTER_CASH_PARTY, INITIAL_MOCK_CATEGORIES, INITIAL_MOCK_STORE } from '@/lib/mock-data';
import type { BillPrintData } from '@/lib/printer';
import { PrintPaperFormat, loadWorkstationPrinterConfig } from '@/lib/printer-config';
import { printVoucher, downloadVoucherPdf } from '@/lib/print-dispatcher';
import {
  resolvePartyDispatchContacts,
  formatBillPrintDataMessage,
  dispatchViaEmail,
  extractPartyPhoneNumbers,
  formatPartyPhoneList,
  type PartyPhoneCandidate,
} from '@/lib/dispatch-utils';
import { generateInvoicePdfBlob } from '@/lib/pdf-blob-generator';
import { sendDocumentOnWhatsApp } from '@/lib/whatsapp-share';
import { getBusinessIdentity } from '@/config/business-identity';
import CustomerSelectModal from '@/components/modals/CustomerSelectModal';
import AlphabeticalOverlayModal, {
  CustomerOverlayRecord,
  ItemOverlayRecord,
  PartyLastRateMap,
  lookupPartyLastRate,
  formatShortPrevDate,
} from '@/components/modals/AlphabeticalOverlayModal';
import BillingCustomerSelector, { CUSTOMER_VIEW_STORAGE_KEY, CustomerViewMode } from '@/components/billing/BillingCustomerSelector';
import QuickCreateCustomerModal from '@/components/modals/QuickCreateCustomerModal';
import WhatsAppMultiNumberModal from '@/components/modals/WhatsAppMultiNumberModal';
import { useMasterData } from '@/context/MasterDataContext';
import { useTenantConfig } from '@/context/TenantConfigContext';
import { useProfileConfig } from '@/hooks/useProfileConfig';
import { formatBillingItemLabel, formatFullItemName } from '@/lib/item-display';
import { useAuth } from '@/context/AuthContext';
import BillSearchModal, { LoadedBillingInvoiceRecord } from '@/components/billing/BillSearchModal';
import PinDeleteBillModal from '@/components/billing/PinDeleteBillModal';
import MemoPinModal from '@/components/MemoPinModal';
import { consumeInMemoryMemoModifyUnlock } from '@/lib/memo-pin';
import CheckoutBillModal from '@/components/modals/CheckoutBillModal';
import PakkaGSTInvoiceModal from '@/components/modals/PakkaGSTInvoiceModal';
import KacchaReceiptModal from '@/components/modals/KacchaReceiptModal';
import LoadSalesOrderModal, { SalesOrderSummary } from '@/components/modals/LoadSalesOrderModal';
import { isSystemCashParty } from '@/lib/offline-store';
import QuickCreateProductModal from '@/components/modals/QuickCreateProductModal';
import SaveConfirmModal from '@/components/modals/SaveConfirmModal';
import DiscardConfirmModal from '@/components/modals/DiscardConfirmModal';
import HotkeysHelpModal from '@/components/modals/HotkeysHelpModal';
import ScanBillModal, { ScanBillOpenInBillingPayload } from '@/components/ScanBillModal';
import { useStaffRole } from '@/context/StaffRoleContext';
import OwnerPinModal from '@/components/modals/OwnerPinModal';
import AutoCompleteInput, { AutoCompleteOption } from '@/components/AutoCompleteInput';

export interface BilledLineItem {
  productId: string;
  sizeId?: string;
  sizeName?: string;
  variantId?: string;
  variantType?: string;
  variantSize?: string;
  itemCode?: string;
  variantCode?: string;
  productName: string;
  sku: string;
  hsnCode: string;
  uomId: string;
  uomCode: string;
  tierLevel: number;
  conversionMultiplier: number;
  quantity: number;
  baseQuantityDeducted: number;
  unitRatePaise: number;
  discountType: 'PERCENT' | 'FLAT';
  discountValue: number;
  discountPercent: number;
  discountPaise: number;
  taxablePaise: number;
  gstRate: number;
  cgstPaise: number;
  sgstPaise: number;
  igstPaise: number;
  totalPaise: number;
  isRateManuallyEdited?: boolean;
}

export interface CatalogDropdownItem {
  key: string;
  kind: 'CATEGORY' | 'PRODUCT' | 'SIZE';
  category?: CachedProductCategory;
  product?: CachedProduct;
  size?: CachedProductSize;
  title: string;
  subtitle?: string;
  badge?: string;
  ratePaise?: number;
  stockQty?: number;
  uomCode?: string;
}

type BillingGridField = 'qty' | 'rate' | 'disc';

interface BillingLineRowProps {
  item: BilledLineItem;
  index: number;
  isTaxInvoice: boolean;
  isLocked?: boolean;
  showExtendedDiscount?: boolean;
  onRemove: (index: number) => void;
  onUpdateRate?: (index: number, newRatePaise: number) => void;
  onUpdateQty?: (index: number, newQty: number) => void;
  onUpdateDiscount?: (index: number, newDiscVal: number) => void;
  registerCellRef?: (rowIndex: number, field: BillingGridField, el: HTMLInputElement | null) => void;
  onFocusCell?: (rowIndex: number, field: BillingGridField) => void;
}

export const BillingLineRow = React.memo(function BillingLineRow({
  item,
  index,
  isTaxInvoice,
  isLocked = false,
  showExtendedDiscount = false,
  onRemove,
  onUpdateRate,
  onUpdateQty,
  onUpdateDiscount,
  registerCellRef,
  onFocusCell,
}: BillingLineRowProps) {
  const itemTaxPaise = (item.cgstPaise || 0) + (item.sgstPaise || 0) + (item.igstPaise || 0);
  const isReturnRow = item.quantity < 0 || item.unitRatePaise < 0;
  const fullItemName = formatFullItemName(
    item.productName,
    item.variantType,
    item.variantSize || item.sizeName
  );
  const [qtyDraft, setQtyDraft] = useState<string>(String(item.quantity));
  const [isEditingQty, setIsEditingQty] = useState(false);
  const [rateDraft, setRateDraft] = useState<string>((Number(item.unitRatePaise || 0) / 100).toFixed(2));
  const [isEditingRate, setIsEditingRate] = useState(false);

  useEffect(() => {
    if (!isEditingQty) {
      setQtyDraft(String(item.quantity));
    }
  }, [item.quantity, isEditingQty]);

  useEffect(() => {
    if (!isEditingRate) {
      setRateDraft((Number(item.unitRatePaise || 0) / 100).toFixed(2));
    }
  }, [item.unitRatePaise, isEditingRate]);

  return (
    <tr
      className={`min-h-[48px] border-b border-sky-200 text-[16px] transition-none ${
        isReturnRow ? 'bg-rose-100 hover:bg-rose-200/70' : 'even:bg-sky-50/70 hover:bg-sky-100/60'
      }`}
    >
      <td className="py-2 px-2 text-center text-slate-700 font-mono tabular-nums text-[15px] font-bold border-r border-sky-200">
        {index + 1}
      </td>
      <td className="py-2 px-3 font-semibold text-slate-900 text-left border-r border-sky-200">
        <div className="flex items-start flex-wrap gap-1.5 leading-snug">
          <span className="font-bold text-[16px] lg:text-[17px] text-slate-900 break-words leading-snug">
            {fullItemName}
          </span>
          {isReturnRow && (
            <span className="bg-rose-200 text-rose-950 border border-rose-400 text-[13px] font-bold px-2 py-0.5 rounded-full uppercase tracking-wider">
              RETURN
            </span>
          )}
          {item.isRateManuallyEdited && (
            <span
              className="bg-amber-200 text-amber-950 border border-amber-400 text-[13px] font-bold px-2 py-0.5 rounded-full"
              title="Rate manually overridden by cashier"
            >
              Custom
            </span>
          )}
        </div>
        {isTaxInvoice && item.hsnCode && (
          <div className="text-[13px] text-slate-700 font-mono">
            <span>HSN: {item.hsnCode}</span>
          </div>
        )}
      </td>
      <td className="py-2 px-2 text-center border-r border-sky-200">
        <span className="bg-slate-100 border border-slate-300 text-slate-900 px-2 py-0.5 rounded-md font-bold text-[15px]">
          {item.uomCode}
        </span>
      </td>
      <td className="py-1 px-1.5 num-align font-bold font-mono text-[16px] tabular-nums text-right border-r border-[#E2E8F0]">
        {onUpdateQty && !isLocked ? (
          <input
            ref={(el) => registerCellRef?.(index, 'qty', el)}
            type="text"
            inputMode="decimal"
            value={isEditingQty ? qtyDraft : String(item.quantity)}
            onChange={(e) => {
              const raw = e.target.value;
              if (raw !== '' && raw !== '-' && !/^-?\d*\.?\d*$/.test(raw)) return;
              setQtyDraft(raw);
              onUpdateQty(index, parseLiveNumericInput(raw));
            }}
            onFocus={(e) => {
              setIsEditingQty(true);
              setQtyDraft(String(item.quantity));
              e.currentTarget.select();
            }}
            onBlur={() => {
              setIsEditingQty(false);
              const parsed = parseLiveNumericInput(qtyDraft);
              if (parsed === 0) {
                setQtyDraft('1');
                onUpdateQty(index, 1);
              }
            }}
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                e.preventDefault();
                e.stopPropagation();
                if (e.shiftKey) {
                  if (index > 0) onFocusCell?.(index - 1, 'disc');
                } else {
                  onFocusCell?.(index, 'rate');
                }
              }
            }}
            aria-label={`Row ${index + 1} Qty`}
            className="w-full max-w-[82px] h-9 text-right bg-transparent hover:bg-white focus:bg-white rounded-[6px] px-1.5 border border-transparent hover:border-[#94A3B8] font-mono text-[16px] tabular-nums font-bold text-[#0F172A] mas-focus-ring"
          />
        ) : (
          item.quantity
        )}
      </td>
      <td className="py-1 px-1.5 num-align font-mono font-bold text-[#0F172A] text-[16px] tabular-nums text-right border-r border-[#E2E8F0]">
        {onUpdateRate && !isLocked ? (
          <input
            ref={(el) => registerCellRef?.(index, 'rate', el)}
            type="text"
            inputMode="decimal"
            value={isEditingRate ? rateDraft : (Number(item.unitRatePaise || 0) / 100).toFixed(2)}
            onChange={(e) => {
              const raw = e.target.value;
              if (raw !== '' && !/^\d*\.?\d*$/.test(raw)) return;
              setRateDraft(raw);
              onUpdateRate(index, Math.max(0, toPaise(raw || '0')));
            }}
            onFocus={(e) => {
              setIsEditingRate(true);
              setRateDraft((Number(item.unitRatePaise || 0) / 100).toFixed(2));
              const input = e.currentTarget;
              requestAnimationFrame(() => {
                if (input && document.activeElement === input) input.select();
              });
            }}
            onBlur={() => {
              setIsEditingRate(false);
              setRateDraft((Number(item.unitRatePaise || 0) / 100).toFixed(2));
            }}
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                e.preventDefault();
                e.stopPropagation();
                onFocusCell?.(index, e.shiftKey ? 'qty' : 'disc');
              }
            }}
            aria-label={`Row ${index + 1} Rate`}
            className="w-full max-w-[106px] h-9 text-right bg-transparent hover:bg-white focus:bg-white rounded-[6px] px-2 border border-transparent hover:border-[#94A3B8] font-mono text-[16px] tabular-nums font-bold text-[#0F172A] mas-focus-ring"
            title="Click or Enter to edit rate directly"
          />
        ) : (
          formatINR(item.unitRatePaise)
        )}
      </td>
      <td className="py-1 px-1.5 num-align font-mono text-[16px] tabular-nums text-right border-r border-[#E2E8F0]">
        {onUpdateDiscount ? (
          <div className="flex flex-col items-end">
            <input
              ref={(el) => registerCellRef?.(index, 'disc', el)}
              type="number"
              step="any"
              min="0"
              max={item.discountType === 'PERCENT' ? 100 : undefined}
              value={item.discountValue}
              onChange={(e) => onUpdateDiscount(index, parseFloat(e.target.value) || 0)}
              onFocus={(e) => e.target.select()}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  e.preventDefault();
                  e.stopPropagation();
                  if (e.shiftKey) {
                    onFocusCell?.(index, 'rate');
                  } else {
                    onFocusCell?.(index + 1, 'qty');
                  }
                }
              }}
              aria-label={`Row ${index + 1} Discount`}
              className="w-full max-w-[76px] h-9 text-right bg-transparent hover:bg-white focus:bg-white rounded-[6px] px-1.5 border border-transparent hover:border-[#94A3B8] font-mono text-[16px] tabular-nums font-bold text-[#B45309] mas-focus-ring"
            />
            {showExtendedDiscount && item.discountPaise > 0 && (
              <span className="text-[10px] font-mono text-[#B45309] tabular-nums whitespace-nowrap">
                {item.discountValue}% ({formatINR(item.discountPaise)})
              </span>
            )}
          </div>
        ) : item.discountPaise > 0 ? (
          <span className="text-[#B45309] font-bold tabular-nums">
            {showExtendedDiscount
              ? `${item.discountValue}% (${formatINR(item.discountPaise)})`
              : item.discountType === 'FLAT'
                ? `₹${toRupees(item.discountPaise)}`
                : `${item.discountValue}%`}
          </span>
        ) : (
          <span className="text-[#94A3B8]">0%</span>
        )}
      </td>
      {isTaxInvoice && (
        <td className="py-1.5 px-2.5 num-align font-mono text-[15px] tabular-nums text-right text-[#475569] border-r border-[#E2E8F0]">
          <div className="font-bold text-[#0F172A] tabular-nums">{formatINR(itemTaxPaise, false)}</div>
          <div className="text-xs text-[#64748B] tabular-nums">{item.gstRate}%</div>
        </td>
      )}
      <td className="py-1.5 px-3 num-align font-mono font-extrabold text-[#0F172A] text-[17px] tabular-nums text-right border-r border-[#E2E8F0]">
        {formatINR(item.totalPaise)}
      </td>
      <td className="py-1.5 pl-2 pr-4 text-center">
        <button
          type="button"
          tabIndex={-1}
          data-enter-skip="true"
          onClick={() => onRemove(index)}
          className="min-h-[44px] min-w-[44px] lg:min-h-[32px] lg:min-w-[32px] inline-flex items-center justify-center rounded-[6px] text-[#94A3B8] hover:text-[#B91C1C] hover:bg-[#FEF2F2] cursor-pointer transition-colors duration-150"
          title="Remove item"
        >
          <Trash2 className="w-4 h-4" />
        </button>
      </td>
    </tr>
  );
});

const MobileLineItemCard = React.memo(function MobileLineItemCard({
  item,
  index,
  isTaxInvoice,
  onRemove,
  onUpdateRate,
  onUpdateQty,
}: BillingLineRowProps) {
  const [isEditing, setIsEditing] = useState(false);
  const itemTaxPaise = (item.cgstPaise || 0) + (item.sgstPaise || 0) + (item.igstPaise || 0);
  const fullItemName = formatFullItemName(
    item.productName,
    item.variantType,
    item.variantSize || item.sizeName
  );

  const isReturn = item.quantity < 0 || Number(item.unitRatePaise || 0) < 0;

  return (
    <div
      className={`border rounded-[6px] p-3 space-y-2.5 ${
        isReturn
          ? 'bg-[#FEF2F2]/60 border-[#FECACA]'
          : 'bg-white border-[#E2E8F0]'
      }`}
    >
      <div className="flex items-start justify-between gap-2.5">
        <div className="min-w-0 flex-1 text-left">
          <div className="flex items-start gap-1.5 flex-wrap">
            <span className="text-[11px] font-mono font-semibold text-[#475569] bg-[#F8FAFC] border border-[#E2E8F0] px-1.5 py-0.5 rounded-[4px]">
              #{index + 1}
            </span>
            {isReturn && (
              <span className="text-[10px] font-bold uppercase tracking-wider px-1.5 py-0.5 rounded-[4px] bg-[#FEE2E2] text-[#B91C1C] border border-[#FCA5A5]">
                RETURN
              </span>
            )}
            <span className="text-[15px] font-semibold text-[#0F172A] leading-snug break-words">
              {fullItemName}
            </span>
          </div>
          {isTaxInvoice && item.hsnCode && (
            <div className="text-[11px] font-mono text-[#475569]">HSN: {item.hsnCode}</div>
          )}
        </div>
        <div className="text-right shrink-0">
          <div
            className={`text-[16px] font-bold font-mono tabular-nums ${
              isReturn ? 'text-[#B91C1C]' : 'text-[#0F172A]'
            }`}
          >
            {formatINR(item.totalPaise)}
          </div>
        </div>
      </div>

      <div className="flex flex-wrap items-center gap-1.5 text-[12px] font-medium">
        <span className="bg-[#F8FAFC] border border-[#E2E8F0] text-[#0F172A] px-2.5 py-0.5 rounded-full font-mono tabular-nums">
          {item.quantity} {item.uomCode} &times; {formatINR(item.unitRatePaise)}
        </span>
        {item.discountPaise > 0 && (
          <span className="mas-pill-partial px-2.5 py-0.5 tabular-nums">
            Disc: {item.discountType === 'FLAT' ? formatINR(item.discountPaise) : `${item.discountValue}%`}
          </span>
        )}
        {isTaxInvoice && (
          <span className="bg-[#EFF6FF] text-[#2563EB] px-2.5 py-0.5 rounded-full font-semibold tabular-nums">
            GST {item.gstRate}% ({formatINR(itemTaxPaise)})
          </span>
        )}
      </div>

      {isEditing && (
        <div className="grid grid-cols-2 gap-2 pt-2 border-t border-[#E2E8F0]">
          <div>
            <label className="block mas-label mb-1">Qty ({item.uomCode})</label>
            <input
              type="number"
              step="any"
              min="0.001"
              value={item.quantity}
              onChange={(e) => onUpdateQty?.(index, Math.max(0.001, parseFloat(e.target.value) || 1))}
              className="w-full min-h-[44px] px-3 rounded-[6px] border border-[#E2E8F0] bg-white text-[16px] font-mono font-semibold text-right tabular-nums mas-focus-ring"
            />
          </div>
          <div>
            <label className="block mas-label mb-1">Rate (₹)</label>
            <input
              type="number"
              step="any"
              value={toRupees(item.unitRatePaise)}
              onChange={(e) => onUpdateRate?.(index, toPaise(e.target.value))}
              className="w-full min-h-[44px] px-3 rounded-[6px] border border-[#E2E8F0] bg-white text-[16px] font-mono font-semibold text-right tabular-nums mas-focus-ring"
            />
          </div>
        </div>
      )}

      <div className="grid grid-cols-2 gap-2 pt-1">
        <button
          type="button"
          tabIndex={-1}
          data-enter-skip="true"
          onClick={() => setIsEditing((prev) => !prev)}
          className={`min-h-[44px] rounded-[6px] border text-sm font-medium inline-flex items-center justify-center gap-1.5 cursor-pointer transition-colors duration-150 ${
            isEditing
              ? 'bg-[#EFF6FF] border-[#2563EB] text-[#2563EB]'
              : 'bg-white border-[#E2E8F0] text-[#0F172A] hover:bg-[#F1F5F9]'
          }`}
        >
          <Pencil className="w-4 h-4" />
          <span>{isEditing ? 'Done' : 'Edit'}</span>
        </button>

        <button
          type="button"
          tabIndex={-1}
          data-enter-skip="true"
          onClick={() => onRemove(index)}
          className="min-h-[44px] rounded-[6px] border border-[#E2E8F0] bg-[#FEF2F2] hover:bg-red-100 text-[#B91C1C] text-sm font-medium inline-flex items-center justify-center gap-1.5 cursor-pointer transition-colors duration-150"
        >
          <Trash2 className="w-4 h-4" />
          <span>Remove</span>
        </button>
      </div>
    </div>
  );
});

export default function BillingScreen() {
  const queryClient = useQueryClient();
  const router = useRouter();
  const searchParams = useSearchParams();
  const { profile, user } = useAuth();
  // Master Catalog Data (Global In-Memory Cache with Zero-Wait)
  const {
    products,
    parties,
    customerOverlayRecords,
    itemOverlayRecords,
    setProductsState: setProducts,
    setPartiesState: setParties,
  } = useMasterData();

  // Multi-Tenant & Licensing Configuration
  const { activeStore, isReadOnlyLicense, isModuleEnabled, isStockTrackingEnabled, hasFeature } = useTenantConfig();

  // Staff Role & Permissions (RBAC)
  const { activeStaff, staffMembers, switchActiveStaff, hasPermission, hasModularPermission, canUsePaymentMode } = useStaffRole();
  const operatorDisplayName = useMemo(
    () =>
      (
        profile?.full_name ||
        profile?.username ||
        activeStaff?.name ||
        user?.email?.split('@')[0] ||
        ''
      ).trim(),
    [profile?.full_name, profile?.username, activeStaff?.name, user?.email]
  );
  const [showOwnerPinModal, setShowOwnerPinModal] = useState(false);
  const [pendingPinAction, setPendingPinAction] = useState<{
    reason: string;
    actionType?: string;
    referenceId?: string;
    callback: () => void;
  } | null>(null);

  // Bill Header State
  const [invoiceType, setInvoiceType] = useState<'KACCHA_ESTIMATE' | 'PAKKA_GST'>('KACCHA_ESTIMATE');
  const canCreateCurrentVoucher =
    hasModularPermission('vouchers.create') &&
    (invoiceType !== 'PAKKA_GST' || hasModularPermission('invoices.issue'));
  const canIssueTaxInvoice = hasModularPermission('invoices.issue');
  const canUseTaxInvoiceFeature = hasFeature('invoicing');
  const canUseEstimateMemoFeature = hasFeature('estimate_memo_mode');
  const canThermalPrint = hasFeature('thermal_printing');
  const canDispatchWhatsApp = hasFeature('whatsapp_dispatch');
  const [posMode, setPosMode] = useState<'RETAIL' | 'WHOLESALE'>('RETAIL');
  const [invoiceNumber, setInvoiceNumber] = useState<string>('');
  const getLocalTodayIso = useCallback(() => {
    const d = new Date();
    const y = d.getFullYear();
    const m = String(d.getMonth() + 1).padStart(2, '0');
    const day = String(d.getDate()).padStart(2, '0');
    return `${y}-${m}-${day}`;
  }, []);
  const [invoiceDate, setInvoiceDate] = useState<string>(() => getLocalTodayIso());
  const [paymentMode, setPaymentMode] = useState<'CASH' | 'UPI' | 'CREDIT' | 'BANK_TRANSFER'>('CASH');
  const [selectedParty, setSelectedParty] = useState<CachedParty | null>(null);

  // Line Items State
  const [items, setItems] = useState<BilledLineItem[]>([]);

  // Current Fast Entry Line State
  const [searchQuery, setSearchQuery] = useState('');
  const [matchedProduct, setMatchedProduct] = useState<CachedProduct | null>(null);
  const [selectedSize, setSelectedSize] = useState<CachedProductSize | null>(null);
  const [selectedVariant, setSelectedVariant] = useState<CachedProductVariant | null>(null);
  const [showVariantModal, setShowVariantModal] = useState(false);
  const [variantStep, setVariantStep] = useState<'TYPE' | 'SIZE'>('TYPE');
  const [selectedVariantType, setSelectedVariantType] = useState<string | null>(null);
  const [variantTypeIndex, setVariantTypeIndex] = useState(0);
  const [variantSizeIndex, setVariantSizeIndex] = useState(0);

  // 3-Level Catalog Drill-Down State (Category -> Product -> Size)
  const [drilldownStep, setDrilldownStep] = useState<'NONE' | 'CATEGORY' | 'PRODUCT' | 'SIZE'>('NONE');
  const [drilldownCategory, setDrilldownCategory] = useState<CachedProductCategory | null>(null);
  const [drilldownProduct, setDrilldownProduct] = useState<CachedProduct | null>(null);

  const [selectedTierLevel, setSelectedTierLevel] = useState<number>(1);
  const [entryQty, setEntryQty] = useState<string>('1');
  const [entryRatePaise, setEntryRatePaise] = useState<number>(0);
  const [entryRateStr, setEntryRateStr] = useState<string>('0.00');
  const [isEditingEntryRate, setIsEditingEntryRate] = useState<boolean>(false);
  const [isEntryRateManuallyEdited, setIsEntryRateManuallyEdited] = useState<boolean>(false);

  useEffect(() => {
    if (!isEditingEntryRate) {
      setEntryRateStr((Number(entryRatePaise || 0) / 100).toFixed(2));
    }
  }, [entryRatePaise, isEditingEntryRate]);
  const [entryDiscType, setEntryDiscType] = useState<'PERCENT' | 'FLAT'>('PERCENT');
  const [entryDiscValue, setEntryDiscValue] = useState<string>('0');
  const [entryDiscPct, setEntryDiscPct] = useState<string>('0');
  const [lastAddedItem, setLastAddedItem] = useState<{ productId: string; variantId?: string | null } | null>(null);
  const [showProductDropdown, setShowProductDropdown] = useState(false);
  const [dropdownIndex, setDropdownIndex] = useState(0);

  // Modals state
  const [showCustomerModal, setShowCustomerModal] = useState(false);
  const [showQuickCreateCustomerModal, setShowQuickCreateCustomerModal] = useState(false);
  const [quickCreateCustomerName, setQuickCreateCustomerName] = useState('');
  const [showCheckoutModal, setShowCheckoutModal] = useState(false);
  const [showPakkaModal, setShowPakkaModal] = useState(false);
  const [showKacchaModal, setShowKacchaModal] = useState(false);
  const [showRestoredDraftBanner, setShowRestoredDraftBanner] = useState(false);
  const [showSaveConfirmDialog, setShowSaveConfirmDialog] = useState(false);
  const [showDiscardConfirmDialog, setShowDiscardConfirmDialog] = useState(false);
  const [showQuickAddProductModal, setShowQuickAddProductModal] = useState(false);
  const [showHotkeysHelp, setShowHotkeysHelp] = useState(false);
  const [showScanBillModal, setShowScanBillModal] = useState(false);
  const [editingInvoiceId, setEditingInvoiceId] = useState<string | null>(null);
  const [editingInvoiceStatus, setEditingInvoiceStatus] = useState<string>('ACTIVE');
  const [editingInvoiceIsConverted, setEditingInvoiceIsConverted] = useState<boolean>(false);
  const [isSavedOnScreen, setIsSavedOnScreen] = useState<boolean>(false);
  const [showPrintPromptModal, setShowPrintPromptModal] = useState<boolean>(false);
  const [pendingPromptPrintData, setPendingPromptPrintData] = useState<BillPrintData | null>(null);
  const [savedCycleTick, setSavedCycleTick] = useState<number>(0);
  const newButtonRef = useRef<HTMLButtonElement>(null);
  const printPromptYesRef = useRef<HTMLButtonElement>(null);
  const focusNewButton = useCallback(() => {
    requestAnimationFrame(() => {
      requestAnimationFrame(() => {
        newButtonRef.current?.focus();
      });
    });
    if (typeof window !== 'undefined') {
      const refocusOnReturn = () => {
        requestAnimationFrame(() => {
          newButtonRef.current?.focus();
        });
        window.removeEventListener('focus', refocusOnReturn);
        window.removeEventListener('afterprint', refocusOnReturn);
      };
      window.addEventListener('focus', refocusOnReturn, { once: true });
      window.addEventListener('afterprint', refocusOnReturn, { once: true });
    }
  }, []);
  const [showBillSearchModal, setShowBillSearchModal] = useState<boolean>(false);
  const [showPinDeleteModal, setShowPinDeleteModal] = useState<boolean>(false);
  const [billSearchDeleteTarget, setBillSearchDeleteTarget] =
    useState<LoadedBillingInvoiceRecord | null>(null);
  const [modifyPinUnlock, setModifyPinUnlock] = useState<{
    invoiceId: string;
    rawPin: string;
    pinHash: string;
  } | null>(null);
  const [pendingModifyPinOpen, setPendingModifyPinOpen] = useState<boolean>(false);
  const [pendingUpdateAfterPin, setPendingUpdateAfterPin] = useState<{
    mode: 'CASH' | 'UPI' | 'CREDIT' | 'BANK_TRANSFER';
    tenderedPaise: number;
    target: PrintPaperFormat;
    options?: { skipPrint?: boolean; openPreviewAfterSave?: boolean };
  } | null>(null);
  const [navLoading, setNavLoading] = useState<boolean>(false);
  const justHydratedSavedRef = useRef<boolean>(false);
  const hydratedEditQueryRef = useRef<string | null>(null);
  const operatorInitRef = useRef<boolean>(false);
  const [waMultiModalData, setWaMultiModalData] = useState<{
    bill: BillPrintData;
    resolvedPartyId?: string;
    resolvedDocId: string;
    isSavedBill: boolean;
    candidates: PartyPhoneCandidate[];
  } | null>(null);
  const [alertMessage, setAlertMessage] = useState<string | null>(null);
  const [activePrintData, setActivePrintData] = useState<BillPrintData | null>(null);
  const [lastSavedBillData, setLastSavedBillData] = useState<BillPrintData | null>(null);
  const [lastSavedBillMeta, setLastSavedBillMeta] = useState<{ partyId?: string; invoiceId?: string } | null>(null);
  const [failedPrintFallback, setFailedPrintFallback] = useState<{
    data: BillPrintData;
    format: PrintPaperFormat;
    message: string;
  } | null>(null);

  // Customer inline search & keyboard state
  const [customerSearchQuery, setCustomerSearchQuery] = useState('');
  const [showCustomerDropdown, setShowCustomerDropdown] = useState(false);
  const [customerDropdownIdx, setCustomerDropdownIdx] = useState(0);

  // Full-Width Tally-Style Alphabetical Overlay Box State (Customers & Items)
  const [showCustomerOverlay, setShowCustomerOverlay] = useState(false);
  const [showItemOverlay, setShowItemOverlay] = useState(false);
  const [customerViewMode, setCustomerViewMode] = useState<CustomerViewMode>(() => {
    if (typeof window !== 'undefined') {
      const saved = window.localStorage.getItem(CUSTOMER_VIEW_STORAGE_KEY);
      if (saved === 'TILES' || saved === 'LIST') return saved;
    }
    return 'LIST';
  });

  const handleToggleCustomerViewMode = useCallback(() => {
    setCustomerViewMode((prev) => {
      const next: CustomerViewMode = prev === 'LIST' ? 'TILES' : 'LIST';
      if (typeof window !== 'undefined') {
        window.localStorage.setItem(CUSTOMER_VIEW_STORAGE_KEY, next);
      }
      return next;
    });
  }, []);

  const isCounterCashParty = useMemo(() => {
    if (!selectedParty) return false;
    if ((selectedParty as any)?.is_system_cash || (selectedParty as any)?.is_cash_counter) return true;
    const code = (selectedParty.ac_code || selectedParty.code || '').trim();
    const name = (selectedParty.name || '').trim();
    return (
      selectedParty.id === 'party-cash' ||
      selectedParty.id === 'f0000000-0000-0000-0000-000000000003' ||
      /^(CASH|COUNTER|CASH-COUNTER|CUST-CASH)$/i.test(code) ||
      /^cash$/i.test(name) ||
      /counter\s*cash/i.test(name)
    );
  }, [selectedParty]);

  const activeStoreId = activeStore?.id || INITIAL_MOCK_STORE.id;

  const resolvedCounterCashParty = useMemo(() => {
    const match = parties.find(
      (p) =>
        (!p.store_id || p.store_id === activeStoreId) &&
        ((p as any).is_system_cash ||
          (p as any).is_cash_counter ||
          /^(CASH-COUNTER|CUST-CASH)$/i.test((p.code || '').trim()) ||
          /^cash$/i.test((p.name || '').trim()) ||
          /^counter\s+cash(\s+customer)?$/i.test((p.name || '').trim()) ||
          /^walk-?in\s+counter\s+customer$/i.test((p.name || '').trim()))
    );
    return match || COUNTER_CASH_PARTY;
  }, [parties, activeStoreId]);

  useEffect(() => {
    if (!selectedParty) return;
    const belongsToDifferentStore =
      Boolean(selectedParty.store_id) && selectedParty.store_id !== activeStoreId;
    const isPlaceholderCash =
      selectedParty.id === 'f0000000-0000-0000-0000-000000000003' &&
      resolvedCounterCashParty.id !== 'f0000000-0000-0000-0000-000000000003';
    if (belongsToDifferentStore || isPlaceholderCash) {
      setSelectedParty(null);
      setCustomerSearchQuery('');
    }
  }, [activeStoreId, resolvedCounterCashParty, selectedParty]);

  // Automatic Customer-Specific Previous Rate Memory (TanStack Query, 5-min staleTime, invalidated on save)
  const partyLastRatesQuery = useQuery<PartyLastRateMap>({
    queryKey: ['party-last-rates', activeStoreId, selectedParty?.id || '', invoiceType],
    enabled: Boolean(!isCounterCashParty && isSupabaseConfigured() && supabase && activeStoreId && selectedParty?.id),
    staleTime: 5 * 60 * 1000,
    gcTime: 1000 * 60 * 60,
    queryFn: async () => {
      if (!supabase || !activeStoreId || !selectedParty?.id) return {};
      const { data, error } = await supabase.rpc('get_party_last_rates', {
        p_store_id: activeStoreId,
        p_party_id: selectedParty.id,
        p_invoice_type: invoiceType,
      });
      if (error || !Array.isArray(data)) return {};
      const map: PartyLastRateMap = {};
      for (const row of data) {
        const entry = {
          product_id: row.product_id,
          size_id: row.size_id || null,
          variant_id: row.variant_id || null,
          rate_paise: Number(row.rate_paise || 0),
          invoice_date: row.invoice_date || '',
          invoice_number: row.invoice_number || '',
        };
        const specId = entry.size_id || entry.variant_id;
        if (specId) {
          map[`${entry.product_id}:${specId}`] = entry;
        } else {
          map[`${entry.product_id}:BASE`] = entry;
        }
        if (!map[entry.product_id]) {
          map[entry.product_id] = entry;
        }
      }
      return map;
    },
  });

  const partyLastRates = useMemo(
    () => (isCounterCashParty ? {} : partyLastRatesQuery.data || {}),
    [isCounterCashParty, partyLastRatesQuery.data]
  );

  const [isMobileViewport, setIsMobileViewport] = useState(false);
  useEffect(() => {
    const updateViewport = () => setIsMobileViewport(window.innerWidth < 768);
    updateViewport();
    window.addEventListener('resize', updateViewport);
    return () => window.removeEventListener('resize', updateViewport);
  }, []);

  const activeEntryPreview = useMemo(() => {
    const q = parseLiveNumericInput(entryQty);
    const r = entryRatePaise || 0;
    const v = parseLiveNumericInput(entryDiscValue);
    const rawGstRate = selectedSize?.gst_rate ?? selectedVariant?.gst_rate ?? matchedProduct?.gst_rate ?? 0;
    const gstRate = invoiceType === 'PAKKA_GST' ? rawGstRate : 0;
    if (!matchedProduct || q === 0) {
      return { gstRate, taxPaise: 0, totalPaise: 0 };
    }
    const calc = calculateItemFinancials({
      quantity: q,
      unitRatePaise: r,
      discountType: entryDiscType,
      discountValue: v,
      gstRate,
      isInterState: Boolean(
        selectedParty?.state_code &&
          selectedParty.state_code !== (activeStore?.state_code || INITIAL_MOCK_STORE.state_code)
      ),
    });
    const taxPaise = invoiceType === 'PAKKA_GST' ? calc.cgstPaise + calc.sgstPaise + calc.igstPaise : 0;
    const totalPaise = invoiceType === 'PAKKA_GST' ? calc.totalPaise : calc.taxableValuePaise;
    return { gstRate, taxPaise, totalPaise };
  }, [matchedProduct, selectedSize, selectedVariant, entryQty, entryRatePaise, entryDiscType, entryDiscValue, invoiceType, selectedParty?.state_code, activeStore?.state_code]);

  // Wholesale & Logistics State (Module 1, 2, 3)
  const [invoiceDiscountType, setInvoiceDiscountType] = useState<'PERCENT' | 'FLAT_RUPEES'>('PERCENT');
  const [invoiceDiscountValue, setInvoiceDiscountValue] = useState<number>(0);
  const [discountPercentText, setDiscountPercentText] = useState<string>('');
  const [discountRupeesText, setDiscountRupeesText] = useState<string>('');
  const [freightChargesRupees, setFreightChargesRupees] = useState<string>('');
  const savedTaxFreightGstRateRef = useRef<number>(18);
  const savedTaxTransportGstRateRef = useRef<number>(18);
  const [freightGstRate, setFreightGstRate] = useState<number>(0);
  const [transportChargesRupees, setTransportChargesRupees] = useState<string>('');
  const [transportGstRate, setTransportGstRate] = useState<number>(0);
  const [applyFreightTransportGst, setApplyFreightTransportGst] = useState<boolean>(false);
  const [packingChargesRupees, setPackingChargesRupees] = useState<string>('');
  const [transporterName, setTransporterName] = useState<string>('');
  const [lrNumber, setLrNumber] = useState<string>('');
  const [vehicleNumber, setVehicleNumber] = useState<string>('');
  const [bookingStation, setBookingStation] = useState<string>('');
  const [dispatchMode, setDispatchMode] = useState<'ROAD' | 'COURIER' | 'TEMPO' | 'SELF_PICKUP'>('ROAD');
  const [packedBy, setPackedBy] = useState<string>('');
  const [billRemarks, setBillRemarks] = useState<string>('');
  const profileConfig = useProfileConfig();
  const [billToAddress, setBillToAddress] = useState<string>('');
  const [shipToAddress, setShipToAddress] = useState<string>('');
  const [shipSameAsBillTo, setShipSameAsBillTo] = useState<boolean>(true);
  const [ewayBillNo, setEwayBillNo] = useState<string>('');
  const [termsConditions, setTermsConditions] = useState<string>('');
  const hasStoreBankDetails = Boolean(
    activeStore?.bank_name ||
      activeStore?.bank_account_no ||
      activeStore?.bank_ifsc ||
      activeStore?.bank_branch ||
      activeStore?.upi_id
  );
  const [showStampSignature, setShowStampSignature] = useState<boolean>(true);
  const [showBankDetails, setShowBankDetails] = useState<boolean>(() => hasStoreBankDetails);
  const [customerPoNo, setCustomerPoNo] = useState<string>('');
  const [customerPoDate, setCustomerPoDate] = useState<string>('');
  const [sourceB2bDocumentId, setSourceB2bDocumentId] = useState<string | null>(null);
  const [showBillToPopover, setShowBillToPopover] = useState<boolean>(false);
  const hydratedB2bQueryRef = useRef<string | null>(null);
  const [showLoadOrderModal, setShowLoadOrderModal] = useState<boolean>(false);
  const [salesOrderId, setSalesOrderId] = useState<string | undefined>(undefined);
  const [salesOrderNumber, setSalesOrderNumber] = useState<string | undefined>(undefined);
  const [lastSoldInfo, setLastSoldInfo] = useState<{
    ratePaise: number;
    invoiceNumber: string;
    invoiceDate: string;
    documentType: string;
  } | null>(null);

  // Focus Chain Refs for 100% Keyboard Operation (Tally-Style Enter-First Engine)
  const billingRootRef = useRef<HTMLDivElement>(null);
  const refCustomer = useRef<HTMLInputElement>(null);
  const refDate = useRef<HTMLInputElement>(null);
  const refSearch = useRef<HTMLInputElement>(null);
  const refQty = useRef<HTMLInputElement>(null);
  const refUom = useRef<HTMLInputElement>(null);
  const refRate = useRef<HTMLInputElement>(null);
  const refDisc = useRef<HTMLInputElement>(null);
  const refAdditionalDiscount = useRef<HTMLInputElement>(null);
  const refDiscountRupees = useRef<HTMLInputElement>(null);
  const refFreight = useRef<HTMLInputElement>(null);
  const refPackedByInput = useRef<HTMLInputElement>(null);
  const refTransporterName = useRef<HTMLInputElement>(null);
  const refCheckoutBtn = useRef<HTMLButtonElement>(null);
  const refPrintBtn = useRef<HTMLButtonElement>(null);

  // Synchronous Ref-Map for Desktop-Speed Row & Cell Focus (keyed by `${rowIndex}-${field}`)
  const inputRefs = useRef<Map<string, HTMLInputElement>>(new Map());
  const isSubmittingCheckoutRef = useRef<boolean>(false);
  const handleSaveOnlyRef = useRef<() => void>(() => {});

  const registerCellRef = useCallback(
    (rowIndex: number, field: BillingGridField, el: HTMLInputElement | null) => {
      const key = `${rowIndex}-${field}`;
      if (el) {
        inputRefs.current.set(key, el);
      } else {
        inputRefs.current.delete(key);
      }
    },
    []
  );

  const focusGridCell = useCallback((rowIndex: number, field: BillingGridField) => {
    const el = inputRefs.current.get(`${rowIndex}-${field}`);
    if (el) {
      el.focus();
      el.select();
      return;
    }
    // Past last row -> jump synchronously to active inline entry row
    refSearch.current?.focus();
    refSearch.current?.select();
  }, []);

  // Product-Bar Keystroke State Machine Refs (Single Enter = Overlay, Double Enter = Footer Exit)
  const lastEmptyEnterTimeRef = useRef<number | null>(null);
  const exitArmedRef = useRef<boolean>(false);
  const invoicePreviewSeqRef = useRef<number>(0);

  const focusDiscountPercent = useCallback(() => {
    if (refAdditionalDiscount.current) {
      refAdditionalDiscount.current.scrollIntoView({ block: 'nearest' });
      refAdditionalDiscount.current.focus();
      refAdditionalDiscount.current.select();
      return true;
    }
    return false;
  }, []);

  const focusDiscountRupees = useCallback(() => {
    if (refDiscountRupees.current) {
      refDiscountRupees.current.scrollIntoView({ block: 'nearest' });
      refDiscountRupees.current.focus();
      refDiscountRupees.current.select();
      return true;
    }
    return false;
  }, []);

  const focusFreight = useCallback(() => {
    if (refFreight.current) {
      refFreight.current.scrollIntoView({ block: 'nearest' });
      refFreight.current.focus();
      refFreight.current.select();
      return true;
    }
    return false;
  }, []);

  const focusPackedBy = useCallback(() => {
    if (refPackedByInput.current) {
      refPackedByInput.current.scrollIntoView({ block: 'nearest' });
      refPackedByInput.current.focus();
      refPackedByInput.current.select();
      return true;
    }
    return false;
  }, []);

  const focusTransporterName = useCallback(() => {
    if (refTransporterName.current) {
      refTransporterName.current.scrollIntoView({ block: 'nearest' });
      refTransporterName.current.focus();
      refTransporterName.current.select();
      return true;
    }
    return false;
  }, []);

  const focusPrimarySaveOrPrint = useCallback(() => {
    if (!isSavedOnScreen && refCheckoutBtn.current && !refCheckoutBtn.current.disabled) {
      refCheckoutBtn.current.focus();
      return;
    }
    if (refPrintBtn.current && !refPrintBtn.current.disabled) {
      refPrintBtn.current.focus();
      return;
    }
    refCheckoutBtn.current?.focus();
  }, [isSavedOnScreen]);

  const focusPackedByOrNext = useCallback(() => {
    if (focusPackedBy()) return;
    if (focusTransporterName()) return;
    focusPrimarySaveOrPrint();
  }, [focusPackedBy, focusTransporterName, focusPrimarySaveOrPrint]);

  const focusFooterStart = useCallback(() => {
    if (focusDiscountPercent()) return;
    if (focusDiscountRupees()) return;
    if (focusFreight()) return;
    focusPackedByOrNext();
  }, [focusDiscountPercent, focusDiscountRupees, focusFreight, focusPackedByOrNext]);

  const handleDoubleEnterExit = useCallback(() => {
    // Minimum One Item Guard: If bill has 0 items, disable Double-Enter exit to footer completely
    if (items.length === 0) {
      lastEmptyEnterTimeRef.current = null;
      exitArmedRef.current = false;
      return;
    }

    lastEmptyEnterTimeRef.current = null;
    exitArmedRef.current = false;
    setShowItemOverlay(false);
    focusFooterStart();
  }, [items.length, focusFooterStart]);

  const paymentModeOptions: AutoCompleteOption[] = useMemo(() => {
    const opts: AutoCompleteOption[] = [];
    if (canUsePaymentMode('CASH')) opts.push({ value: 'CASH', label: 'Cash Counter', keywords: 'cash' });
    if (canUsePaymentMode('UPI')) opts.push({ value: 'UPI', label: 'UPI / QR Code', keywords: 'upi qr online' });
    if (canUsePaymentMode('BANK_TRANSFER')) {
      opts.push({ value: 'BANK_TRANSFER', label: 'Bank Transfer', keywords: 'bank neft rtgs imps' });
    }
    if (canUsePaymentMode('CREDIT')) opts.push({ value: 'CREDIT', label: 'Credit Ledger', keywords: 'credit udhaar' });
    return opts;
  }, [canUsePaymentMode]);

  const packedByOptions: AutoCompleteOption[] = useMemo(() => {
    const map = new Map<string, AutoCompleteOption>();
    if (operatorDisplayName) {
      map.set(operatorDisplayName.toLowerCase(), {
        value: operatorDisplayName,
        label: operatorDisplayName,
        sublabel: 'Logged-in User',
        keywords: `${operatorDisplayName} current user`,
      });
    }
    for (const s of staffMembers) {
      if (!s.name) continue;
      const key = s.name.toLowerCase();
      if (!map.has(key)) {
        map.set(key, {
          value: s.name,
          label: s.name,
          sublabel: s.role.replace('_', ' '),
          keywords: `${s.name} ${s.role}`,
        });
      }
    }
    return Array.from(map.values());
  }, [staffMembers, operatorDisplayName]);

  const activeProductUomOptions: AutoCompleteOption[] = useMemo(() => {
    if (!matchedProduct || !matchedProduct.tiers?.length) {
      return [{ value: '1', label: 'PCS' }];
    }
    return matchedProduct.tiers.map((tier) => ({
      value: String(tier.tier_level),
      label: tier.uom_code || tier.uom_name || 'PCS',
    }));
  }, [matchedProduct]);

  // Dropdown Scroll Container Refs (Container-constrained scrolling without scrolling window)
  const customerDropdownRef = useRef<HTMLDivElement>(null);
  const productDropdownRef = useRef<HTMLDivElement>(null);

  // Auto-scroll customer dropdown item into view when navigating with Arrow Up / Down
  useEffect(() => {
    if (showCustomerDropdown && customerDropdownRef.current) {
      const container = customerDropdownRef.current;
      const el = document.getElementById(`customer-item-${customerDropdownIdx}`);
      if (el) {
        const cTop = container.scrollTop;
        const cBottom = cTop + container.clientHeight;
        const eTop = el.offsetTop;
        const eBottom = eTop + el.offsetHeight;
        if (eTop < cTop) {
          container.scrollTop = eTop;
        } else if (eBottom > cBottom) {
          container.scrollTop = eBottom - container.clientHeight;
        }
      }
    }
  }, [customerDropdownIdx, showCustomerDropdown]);

  // Auto-scroll product dropdown item into view when navigating with Arrow Up / Down
  useEffect(() => {
    if (showProductDropdown && productDropdownRef.current) {
      const container = productDropdownRef.current;
      const el = document.getElementById(`product-dropdown-item-${dropdownIndex}`);
      if (el) {
        const cTop = container.scrollTop;
        const cBottom = cTop + container.clientHeight;
        const eTop = el.offsetTop;
        const eBottom = eTop + el.offsetHeight;
        if (eTop < cTop) {
          container.scrollTop = eTop;
        } else if (eBottom > cBottom) {
          container.scrollTop = eBottom - container.clientHeight;
        }
      }
    }
  }, [dropdownIndex, showProductDropdown]);

  const repairCartLineItems = useCallback(
    (rawItems: BilledLineItem[], catalog: CachedProduct[], dropCorrupt = false): BilledLineItem[] => {
      const committed = filterCommittedInvoiceItems(rawItems);
      const out: BilledLineItem[] = [];

      for (const it of committed) {
        const directProd = catalog.find((p) => p.id === it.productId && isValidUUID(p.id));
        const baseName = (it.productName || '').split(' — ')[0].trim().toLowerCase();
        const codeProd =
          directProd ||
          catalog.find(
            (p) =>
              isValidUUID(p.id) &&
              ((it.itemCode && (p.item_code === it.itemCode || p.sku === it.itemCode)) ||
                (it.sku && (p.item_code === it.sku || p.sku === it.sku)) ||
                (it.productId && (p.item_code === it.productId || p.sku === it.productId)) ||
                (baseName.length > 0 && p.name.trim().toLowerCase() === baseName))
          );

        const resolvedProdId = isValidUUID(it.productId)
          ? it.productId
          : codeProd?.id && isValidUUID(codeProd.id)
          ? codeProd.id
          : '';

        if (!resolvedProdId) {
          if (!dropCorrupt) out.push(it);
          continue;
        }

        const matchedVar =
          codeProd?.variants?.find((v) => v.id === it.variantId && isValidUUID(v.id)) ||
          (it.variantId ? undefined : codeProd?.variants?.find((v) => v.id === it.sizeId && isValidUUID(v.id))) ||
          (it.variantCode
            ? codeProd?.variants?.find(
                (v) => (v.variant_code === it.variantCode || v.sku === it.variantCode) && isValidUUID(v.id)
              )
            : undefined);

        out.push({
          ...it,
          productId: resolvedProdId,
          sizeId: undefined,
          variantId: isValidUUID(it.variantId)
            ? it.variantId
            : matchedVar?.id && isValidUUID(matchedVar.id)
            ? matchedVar.id
            : undefined,
          itemCode: it.itemCode || codeProd?.item_code || codeProd?.sku || undefined,
          variantCode: it.variantCode || matchedVar?.variant_code || undefined,
          uomId: isValidUUID(it.uomId) ? it.uomId : getUomIdByCode(it.uomCode),
        });
      }

      return out;
    },
    []
  );

  // Auto-heal any hydrated draft items once catalog products load from TanStack Query
  useEffect(() => {
    if (products.length === 0) return;
    setItems((prev) => {
      if (prev.length === 0) return prev;
      const needsRepair = prev.some((it) => !isValidUUID(it.productId) || !isValidUUID(it.uomId));
      if (!needsRepair) return prev;
      return repairCartLineItems(prev, products, true);
    });
  }, [products, repairCartLineItems]);

  // Load Initial Data & Active Draft (Strictly via IndexedDB — zero business entities in localStorage)
  useEffect(() => {
    async function init() {
      // Generate invoice number
      generateNewInvoiceNumber('KACCHA_ESTIMATE');

      // Check for bill duplication request (Alt+2 or Command Bar)
      if (typeof window !== 'undefined') {
        const parsedDup = await getDuplicateBillingDraft();
        if (parsedDup && parsedDup.items && parsedDup.items.length > 0) {
          const initialCatalog = products.length > 0 ? products : await getCachedProducts();
          const repairedDupItems = repairCartLineItems(parsedDup.items, initialCatalog, initialCatalog.length > 0);
          setItems(repairedDupItems);
          if (parsedDup.party) {
            setSelectedParty(parsedDup.party);
            setCustomerSearchQuery(parsedDup.party.name);
            setTransporterName(
              parsedDup.party.transport_name || parsedDup.party.logistics_details?.transporter_name || ''
            );
          }
          if (parsedDup.invoiceType) {
            setInvoiceType(parsedDup.invoiceType);
            void generateNewInvoiceNumber(parsedDup.invoiceType);
            if (parsedDup.invoiceType === 'PAKKA_GST') {
              setFreightGstRate(savedTaxFreightGstRateRef.current || 18);
              setTransportGstRate(savedTaxTransportGstRateRef.current || 18);
              setApplyFreightTransportGst(parsedDup.applyFreightTransportGst ?? true);
            } else {
              setFreightGstRate(0);
              setTransportGstRate(0);
              setApplyFreightTransportGst(false);
            }
          }
          if (parsedDup.invoiceDate) setInvoiceDate(parsedDup.invoiceDate);
          if (parsedDup.paymentMode) setPaymentMode(parsedDup.paymentMode);
          if (parsedDup.invoiceDiscountType) setInvoiceDiscountType(parsedDup.invoiceDiscountType);
          if (parsedDup.invoiceDiscountValue) setInvoiceDiscountValue(parsedDup.invoiceDiscountValue);
          if (parsedDup.freightChargesRupees) setFreightChargesRupees(parsedDup.freightChargesRupees);
          if (parsedDup.transportChargesRupees) setTransportChargesRupees(parsedDup.transportChargesRupees);
          if (parsedDup.packingChargesRupees) setPackingChargesRupees(parsedDup.packingChargesRupees);
          setAlertMessage(
            parsedDup.source === 'AI_SCAN'
              ? `✓ Loaded scanned ${parsedDup.invoiceType === 'PAKKA_GST' ? 'Tax Invoice' : 'Estimate Memo'} (${repairedDupItems.length} item${repairedDupItems.length === 1 ? '' : 's'}) into Billing. Press Ctrl+A to save & print.`
              : `✓ Cloned ${parsedDup.invoiceNumber || 'bill'} as new draft. Adjust quantities and press Ctrl+A to save.`
          );
          setTimeout(() => setAlertMessage(null), 4000);
          await clearDuplicateBillingDraft();
        } else {
          // Check for auto-draft recovery via IndexedDB (Power / Wi-Fi Drop Protection)
          const chosenDraft = await getActiveBillingDraft();
          if (chosenDraft && chosenDraft.items && chosenDraft.items.length > 0) {
            const initialCatalog = products.length > 0 ? products : await getCachedProducts();
            const repairedDraftItems = repairCartLineItems(chosenDraft.items, initialCatalog, initialCatalog.length > 0);
            if (repairedDraftItems.length > 0) {
              setItems(repairedDraftItems);
              if (chosenDraft.party) {
                setSelectedParty(chosenDraft.party);
                setCustomerSearchQuery(chosenDraft.party.name);
              }
              if (chosenDraft.invoiceType) {
                setInvoiceType(chosenDraft.invoiceType);
                if (chosenDraft.invoiceType === 'PAKKA_GST') {
                  setFreightGstRate(savedTaxFreightGstRateRef.current || 18);
                  setTransportGstRate(savedTaxTransportGstRateRef.current || 18);
                  setApplyFreightTransportGst(chosenDraft.applyFreightTransportGst ?? true);
                } else {
                  setFreightGstRate(0);
                  setTransportGstRate(0);
                  setApplyFreightTransportGst(false);
                }
              }
              if (chosenDraft.invoiceDate) setInvoiceDate(chosenDraft.invoiceDate);
              if (chosenDraft.invoiceDiscountType) setInvoiceDiscountType(chosenDraft.invoiceDiscountType);
              if (chosenDraft.invoiceDiscountValue) setInvoiceDiscountValue(chosenDraft.invoiceDiscountValue);
              if (chosenDraft.freightChargesRupees) setFreightChargesRupees(chosenDraft.freightChargesRupees);
              if (chosenDraft.transportChargesRupees) setTransportChargesRupees(chosenDraft.transportChargesRupees);
              if (chosenDraft.packingChargesRupees) setPackingChargesRupees(chosenDraft.packingChargesRupees);
              if (chosenDraft.transporterName) setTransporterName(chosenDraft.transporterName);
              if (chosenDraft.lrNumber) setLrNumber(chosenDraft.lrNumber);
              if (chosenDraft.vehicleNumber) setVehicleNumber(chosenDraft.vehicleNumber);
              if (chosenDraft.bookingStation) setBookingStation(chosenDraft.bookingStation);
              if (chosenDraft.billRemarks) setBillRemarks(chosenDraft.billRemarks);
              setShowRestoredDraftBanner(true);
            } else {
              await clearActiveBillingDraft();
            }
          }
        }
      }

      // Check for quick-open AI Scan request via URL query (?open_scan=1)
      if (typeof window !== 'undefined') {
        const sp = new URLSearchParams(window.location.search);
        if (sp.get('open_scan') === '1') {
          setShowScanBillModal(true);
          sp.delete('open_scan');
          const nextSearch = sp.toString();
          window.history.replaceState(null, '', `${window.location.pathname}${nextSearch ? `?${nextSearch}` : ''}`);
        }
      }

      // Initial focus on Customer Name input, selected so Enter advances to items or typing searches
      setTimeout(() => {
        refCustomer.current?.focus();
        refCustomer.current?.select();
      }, 80);
    }
    init();
  }, []);

  useEffect(() => {
    if (typeof window === 'undefined') return;
    const handleOpenScanEvent = () => {
      if (!isReadOnlyLicense) {
        setShowScanBillModal(true);
      }
    };
    window.addEventListener('mas-open-scan-bill', handleOpenScanEvent);
    return () => window.removeEventListener('mas-open-scan-bill', handleOpenScanEvent);
  }, [isReadOnlyLicense]);

  // Non-Blocking IndexedDB Draft Auto-Save (1000ms debounce + change check)
  const lastSerializedDraftRef = useRef<string>('');

  useEffect(() => {
    if (items.length === 0) return;

    const timer = setTimeout(() => {
      try {
        const payload = {
          items,
          party: selectedParty,
          customerSearchQuery,
          invoiceDate,
          invoiceType,
          posMode,
          invoiceDiscountType,
          invoiceDiscountValue,
          freightChargesRupees,
          transportChargesRupees,
          applyFreightTransportGst,
          packingChargesRupees,
          transporterName,
          lrNumber,
          vehicleNumber,
          bookingStation,
          billRemarks,
        };
        const serialized = JSON.stringify(payload);
        if (serialized !== lastSerializedDraftRef.current) {
          lastSerializedDraftRef.current = serialized;
          saveActiveBillingDraft({ ...payload, savedAt: Date.now() });
        }
      } catch (e) {
        // Ignore
      }
    }, 1000);

    return () => clearTimeout(timer);
  }, [items, selectedParty, customerSearchQuery, invoiceDate, invoiceType, posMode, invoiceDiscountType, invoiceDiscountValue, freightChargesRupees, transportChargesRupees, applyFreightTransportGst, packingChargesRupees, transporterName, lrNumber, vehicleNumber, bookingStation, billRemarks]);

  const activeMasterRatePaise = useMemo(() => {
    if (!matchedProduct) return 0;
    const defaultTier = matchedProduct.tiers?.find((t) => t.is_default_sales_uom) || matchedProduct.tiers?.[0];
    if (selectedSize) {
      const szRate = invoiceType === 'PAKKA_GST' ? selectedSize.taxable_rate_paise : selectedSize.memo_rate_paise;
      if (szRate > 0) return szRate;
    }
    if (selectedVariant) {
      const vrRate = invoiceType === 'PAKKA_GST' ? selectedVariant.taxable_rate_paise : selectedVariant.memo_rate_paise;
      if (vrRate > 0) return vrRate;
    }
    if (invoiceType === 'PAKKA_GST' && (matchedProduct.taxable_rate_paise ?? 0) > 0) {
      return matchedProduct.taxable_rate_paise!;
    }
    if (invoiceType === 'KACCHA_ESTIMATE' && (matchedProduct.memo_rate_paise ?? 0) > 0) {
      return matchedProduct.memo_rate_paise!;
    }
    return defaultTier
      ? posMode === 'WHOLESALE'
        ? defaultTier.wholesale_price_paise
        : defaultTier.retail_price_paise
      : 0;
  }, [matchedProduct, selectedSize, selectedVariant, invoiceType, posMode]);

  const activePrevRateInfo = useMemo(() => {
    if (isCounterCashParty || !matchedProduct) return null;
    const prev = lookupPartyLastRate(
      partyLastRates,
      matchedProduct.id,
      selectedSize?.id,
      selectedVariant?.id
    );
    if (!prev || prev.rate_paise <= 0 || prev.rate_paise === activeMasterRatePaise) return null;
    return prev;
  }, [isCounterCashParty, matchedProduct, selectedSize?.id, selectedVariant?.id, partyLastRates, activeMasterRatePaise]);

  const handleApplyPrevRate = useCallback(() => {
    if (!activePrevRateInfo) return;
    setEntryRatePaise(activePrevRateInfo.rate_paise);
    setIsEntryRateManuallyEdited(true);
  }, [activePrevRateInfo]);

  // Sync legacy lastSoldInfo indicator from cached partyLastRates (zero duplicate RPC per keypress)
  useEffect(() => {
    if (activePrevRateInfo) {
      setLastSoldInfo({
        ratePaise: activePrevRateInfo.rate_paise,
        invoiceNumber: activePrevRateInfo.invoice_number,
        invoiceDate: activePrevRateInfo.invoice_date,
        documentType: invoiceType,
      });
    } else {
      setLastSoldInfo(null);
    }
  }, [activePrevRateInfo, invoiceType]);

  // Dynamic check for recovery priority bills on the selected party
  useEffect(() => {
    let isMounted = true;
    async function checkRecovery() {
      if (!selectedParty?.id) return;
      if (isSupabaseConfigured() && supabase) {
        try {
          const { data } = await supabase
            .from('invoices')
            .select('id, is_recovery_priority, recovery_remark, recovery_followup_date')
            .eq('party_id', selectedParty.id)
            .eq('is_recovery_priority', true)
            .neq('status', 'VOIDED')
            .gt('balance_amount_paise', 0)
            .limit(1);

          if (isMounted && data && data.length > 0) {
            setSelectedParty((prev) =>
              prev
                ? {
                    ...prev,
                    has_recovery_priority: true,
                    recovery_remark: data[0].recovery_remark,
                    recovery_followup_date: data[0].recovery_followup_date,
                  }
                : null
            );
          }
        } catch (e) {
          // ignore error
        }
      }
    }
    checkRecovery();
    return () => {
      isMounted = false;
    };
  }, [selectedParty?.id]);

  const generateNewInvoiceNumber = useCallback(
    async (type: 'KACCHA_ESTIMATE' | 'PAKKA_GST', targetDate?: string) => {
      const seq = ++invoicePreviewSeqRef.current;
      const dateVal = (targetDate || invoiceDate || getLocalTodayIso()).trim();
      const isOnline = typeof navigator === 'undefined' ? true : navigator.onLine;

      if (!isOnline || !isSupabaseConfigured() || !supabase || !isValidUUID(activeStoreId)) {
        const offlineRef = await generateNextOfflineInvoiceNumber(activeStoreId, type);
        if (invoicePreviewSeqRef.current === seq) {
          setInvoiceNumber(offlineRef);
        }
        return;
      }

      const optimisticPreview = generateVoucherNumberPreview(type, 1, dateVal);
      setInvoiceNumber(optimisticPreview);

      try {
        const { data, error } = await supabase.rpc('get_next_voucher_preview', {
          p_store_id: activeStoreId,
          p_voucher_type: type,
          p_date: dateVal,
        });
        if (!error && data && invoicePreviewSeqRef.current === seq) {
          setInvoiceNumber(String(data));
        } else if (error && invoicePreviewSeqRef.current === seq) {
          const offlineRef = await generateNextOfflineInvoiceNumber(activeStoreId, type);
          setInvoiceNumber(offlineRef);
        }
      } catch {
        if (invoicePreviewSeqRef.current === seq) {
          const offlineRef = await generateNextOfflineInvoiceNumber(activeStoreId, type);
          setInvoiceNumber(offlineRef);
        }
      }
    },
    [activeStoreId, invoiceDate]
  );

  // Keep monthly plain Estimate Memo / Tax Invoice preview aligned once store loads on empty draft
  useEffect(() => {
    if (!isValidUUID(activeStoreId)) return;
    if (items.length > 0 || isSavedOnScreen || editingInvoiceId) return;
    void generateNewInvoiceNumber(invoiceType, invoiceDate);
  }, [activeStoreId, invoiceType, invoiceDate, items.length, isSavedOnScreen, editingInvoiceId, generateNewInvoiceNumber]);

  // --------------------------------------------------------------------------
  // Financial Computations for whole bill (using canonical invoice math engine)
  // --------------------------------------------------------------------------
  const isTaxInvoice = invoiceType === 'PAKKA_GST';

  const canonicalBill = calculateCanonicalInvoice({
    documentType: invoiceType,
    items: items.map((it) => ({
      productId: it.productId,
      sizeId: it.sizeId,
      variantId: it.variantId,
      productName: it.productName,
      sku: it.sku,
      hsnCode: it.hsnCode,
      uomId: it.uomId,
      uomCode: it.uomCode,
      quantity: it.quantity,
      unitRatePaise: it.unitRatePaise,
      discountType: it.discountType,
      discountValue: it.discountValue,
      gstRate: isTaxInvoice ? (it.gstRate || 0) : 0,
      isRateManuallyEdited: it.isRateManuallyEdited,
    })),
    overallDiscountType: invoiceDiscountType,
    overallDiscountValue: Number(invoiceDiscountValue) || 0,
    packingChargesPaise: toPaise(packingChargesRupees),
    freightChargesPaise: toPaise(freightChargesRupees),
    freightGstRate: isTaxInvoice && applyFreightTransportGst ? Number(freightGstRate || 0) : 0,
    transportChargesPaise: toPaise(transportChargesRupees),
    transportGstRate: isTaxInvoice && applyFreightTransportGst ? Number(transportGstRate || 0) : 0,
    applyFreightTransportGst: isTaxInvoice && applyFreightTransportGst,
    isInterState: Boolean(selectedParty?.state_code && selectedParty.state_code !== (activeStore?.state_code || INITIAL_MOCK_STORE.state_code)),
  });

  const subtotalPaise = canonicalBill.grossItemsSubtotalPaise;
  const totalDiscountPaise = canonicalBill.totalLineDiscountPaise;
  const itemsNetSubtotalPaise = canonicalBill.itemsNetSubtotalPaise;
  const taxablePaise = canonicalBill.taxableValuePaise;
  const roundedTotalPaise = canonicalBill.roundedTotalPaise;
  const roundOffPaise = canonicalBill.roundOffPaise;
  const cgstPaise = canonicalBill.cgstPaise;
  const sgstPaise = canonicalBill.sgstPaise;
  const igstPaise = canonicalBill.igstPaise;
  const grossTotalPaise = canonicalBill.grossPayablePaise;

  const billFinancials = {
    invoiceDiscountPaise: canonicalBill.overallDiscountPaise,
    additionalDiscountPaise: canonicalBill.overallDiscountPaise,
    totalSavingsPaise: canonicalBill.totalSavingsPaise,
    effectiveTaxablePaise: canonicalBill.taxableValuePaise,
    packingChargesPaise: canonicalBill.packingChargesPaise,
    handlingChargesPaise: canonicalBill.handlingChargesPaise,
    freightChargesPaise: canonicalBill.freightChargesPaise,
    freightGstPaise: canonicalBill.freightGstPaise,
    transportChargesPaise: canonicalBill.transportChargesPaise,
    transportGstPaise: canonicalBill.transportGstPaise,
    cgstPaise: canonicalBill.cgstPaise,
    sgstPaise: canonicalBill.sgstPaise,
    igstPaise: canonicalBill.igstPaise,
    totalTaxPaise: canonicalBill.totalTaxPaise,
    grossTotalPaise: canonicalBill.grossPayablePaise,
    roundedTotalPaise: canonicalBill.roundedTotalPaise,
    roundOffPaise: canonicalBill.roundOffPaise,
  };

  const effectiveBillingPaidPaise = paymentMode === 'CREDIT' ? 0 : roundedTotalPaise;
  const balanceDuePaise = Math.max(0, roundedTotalPaise - effectiveBillingPaidPaise);

  const isPartyNearOrOverCreditLimit = useMemo(() => {
    if (isCounterCashParty || !selectedParty) return false;
    const limit = selectedParty.credit_limit_paise || 0;
    if (limit <= 0) return false;
    const projectedBalance =
      (selectedParty.current_balance_paise || 0) + (paymentMode === 'CREDIT' ? roundedTotalPaise : 0);
    return projectedBalance >= limit * 0.85;
  }, [isCounterCashParty, selectedParty, paymentMode, roundedTotalPaise]);

  // --------------------------------------------------------------------------
  // Hotkeys Hooks (react-hotkeys-hook) — Tally-Style 100% Keyboard Engine
  // --------------------------------------------------------------------------
  useHotkeys('f1', (e) => {
    e.preventDefault();
    lastEmptyEnterTimeRef.current = null;
    exitArmedRef.current = false;
    setShowHotkeysHelp(true);
  });

  useHotkeys('f2', (e) => {
    e.preventDefault();
    lastEmptyEnterTimeRef.current = null;
    exitArmedRef.current = false;
    router.push('/invoices');
  });

  useHotkeys(
    'f4',
    (e) => {
      e.preventDefault();
      lastEmptyEnterTimeRef.current = null;
      exitArmedRef.current = false;
      handleSaveOnlyRef.current();
    },
    { enableOnFormTags: true }
  );

  useHotkeys('alt+v', (e) => {
    if (!showCustomerOverlay && !showItemOverlay) {
      e.preventDefault();
      handleToggleCustomerViewMode();
    }
  });

  useHotkeys(
    'alt+p',
    (e) => {
      if (activePrevRateInfo && !showCustomerOverlay && !showItemOverlay) {
        e.preventDefault();
        handleApplyPrevRate();
      }
    },
    { enableOnFormTags: true },
    [activePrevRateInfo, handleApplyPrevRate, showCustomerOverlay, showItemOverlay]
  );

  useHotkeys('f5', (e) => {
    e.preventDefault();
    lastEmptyEnterTimeRef.current = null;
    exitArmedRef.current = false;
    setShowLoadOrderModal(true);
  });

  useHotkeys('f6', (e) => {
    e.preventDefault();
    refAdditionalDiscount.current?.focus();
    refAdditionalDiscount.current?.select();
  });

  useHotkeys('f7', (e) => {
    e.preventDefault();
    cycleUomTier();
  });

  useHotkeys('f8', (e) => {
    e.preventDefault();
    handleSwitchInvoiceType('PAKKA_GST');
  });

  useHotkeys('shift+f8', (e) => {
    e.preventDefault();
    handleSwitchInvoiceType('KACCHA_ESTIMATE');
  });

  useHotkeys('f9', (e) => {
    e.preventDefault();
    if (items.length === 0) {
      setAlertMessage('Please add at least one item before printing Estimate Memo.');
      setTimeout(() => setAlertMessage(null), 3000);
      return;
    }
    handlePrintKaccha();
  });

  useHotkeys('f10', (e) => {
    e.preventDefault();
    if (items.length === 0) {
      setAlertMessage('Please add at least one item before previewing.');
      setTimeout(() => setAlertMessage(null), 3000);
      return;
    }
    setActivePrintData(null);
    setShowPakkaModal(true);
  });

  useHotkeys('f11', (e) => {
    e.preventDefault();
    handleTogglePosMode();
  });

  useHotkeys('ctrl+a, ctrl+s', (e) => {
    e.preventDefault();
    if (isReadOnlyLicense) {
      setAlertMessage('⚠️ Organization license is suspended/restricted. Operating in Read-Only Mode.');
      setTimeout(() => setAlertMessage(null), 4000);
      return;
    }
    if (invoiceType === 'PAKKA_GST' && !canUseTaxInvoiceFeature) {
      setAlertMessage('⚠️ Tax Invoice (F2 / PAKKA_GST) module is disabled for this company by Platform Admin.');
      setTimeout(() => setAlertMessage(null), 4000);
      return;
    }
    if (invoiceType === 'KACCHA_ESTIMATE' && !canUseEstimateMemoFeature) {
      setAlertMessage('⚠️ Estimate Memo module is disabled for this company by Platform Admin.');
      setTimeout(() => setAlertMessage(null), 4000);
      return;
    }
    if (!canCreateCurrentVoucher) {
      setAlertMessage(
        invoiceType === 'PAKKA_GST' && !canIssueTaxInvoice
          ? '⚠️ Your role cannot issue Tax Invoices. Switch to Estimate Memo or request permissions.'
          : '⚠️ Your role does not have permission to create vouchers.'
      );
      setTimeout(() => setAlertMessage(null), 4000);
      return;
    }
    if (items.length === 0) {
      setAlertMessage('Please add at least one item before saving.');
      setTimeout(() => setAlertMessage(null), 3000);
      return;
    }
    if (isSavedOnScreen) {
      setAlertMessage('Already saved. Edit any field to update, or click New for a fresh bill.');
      setTimeout(() => setAlertMessage(null), 3500);
      return;
    }
    setShowSaveConfirmDialog(true);
  });

  useHotkeys('ctrl+p', (e) => {
    e.preventDefault();
    if (items.length === 0) {
      setAlertMessage('Please add at least one item before printing.');
      setTimeout(() => setAlertMessage(null), 3000);
      return;
    }
    if (invoiceType === 'PAKKA_GST') {
      setActivePrintData(null);
      setShowPakkaModal(true);
    } else {
      handlePrintKaccha();
    }
  });

  const dispatchBillWhatsAppToPhone = async (
    bill: BillPrintData,
    options: {
      targetPhone?: string;
      resolvedPartyId?: string;
      resolvedDocId: string;
      isSavedBill: boolean;
      existingSignedUrl?: string | null;
    }
  ): Promise<{ ok: boolean; signedUrl?: string; error?: string; popupBlocked?: boolean }> => {
    setAlertMessage(
      options.existingSignedUrl ? 'Opening WhatsApp...' : 'Generating & uploading PDF...'
    );
    const pdfBlob = generateInvoicePdfBlob(
      bill,
      activeStore,
      options.isSavedBill ? null : selectedParty
    );
    const res = await sendDocumentOnWhatsApp({
      storeId: activeStoreId,
      storeName: activeStore?.trade_name || activeStore?.name || bill.storeName,
      phone: options.targetPhone ?? bill.customerWhatsapp ?? bill.customerPhone,
      partyId: options.resolvedPartyId,
      partyName: bill.customerName,
      docId: options.resolvedDocId,
      docNumber: bill.invoiceNumber,
      docType: bill.invoiceType,
      amountFormatted: formatINR(bill.totalPaise),
      invoiceIds:
        options.resolvedDocId && /^[0-9a-f-]{36}$/i.test(options.resolvedDocId)
          ? [options.resolvedDocId]
          : [],
      summaryLines: [
        `Bill Date: ${bill.invoiceDate}`,
        `Bill Total: ${formatINR(bill.totalPaise)}`,
        Number(bill.balanceDuePaise || 0) > 0
          ? `Balance Due: ${formatINR(bill.balanceDuePaise)}`
          : 'Payment Status: PAID',
      ],
      pdfBlob,
      existingSignedUrl: options.existingSignedUrl,
      queryClient,
      onProgress: (msg) => setAlertMessage(msg),
    });

    if (!res.ok) {
      setAlertMessage(res.error || 'Could not dispatch bill via WhatsApp.');
      setTimeout(() => setAlertMessage(null), 5000);
      return { ok: false, error: res.error };
    }

    if (res.popupBlocked) {
      setAlertMessage(
        `PDF uploaded for #${bill.invoiceNumber} — use the Open WhatsApp / Copy PDF Link banner to send.`
      );
    } else {
      setAlertMessage(
        `✓ PDF uploaded & opened WhatsApp for #${bill.invoiceNumber} (${bill.customerName}) with 30-day link.`
      );
    }
    setTimeout(() => setAlertMessage(null), 5500);
    return {
      ok: true,
      signedUrl: res.signedUrl,
      popupBlocked: res.popupBlocked,
    };
  };

  const handleDispatchBillWhatsApp = async (targetBill?: BillPrintData | null) => {
    const bill = targetBill || lastSavedBillData || (items.length > 0 ? buildPrintData() : null);
    if (!bill) {
      setAlertMessage('Save or add items to a bill before sending via WhatsApp.');
      setTimeout(() => setAlertMessage(null), 3000);
      return;
    }

    const isSavedBill = Boolean(lastSavedBillData && bill === lastSavedBillData);
    const resolvedPartyId = isSavedBill ? lastSavedBillMeta?.partyId : selectedParty?.id;
    const resolvedDocId = (isSavedBill ? lastSavedBillMeta?.invoiceId : undefined) || bill.invoiceNumber;

    const candidates = extractPartyPhoneNumbers(
      isSavedBill ? bill : selectedParty || bill,
      bill.customerWhatsapp || bill.customerPhone
    );
    if (candidates.length > 1) {
      setWaMultiModalData({
        bill,
        resolvedPartyId,
        resolvedDocId,
        isSavedBill,
        candidates,
      });
      return;
    }

    await dispatchBillWhatsAppToPhone(bill, {
      targetPhone: candidates[0]?.normalized || bill.customerWhatsapp || bill.customerPhone,
      resolvedPartyId,
      resolvedDocId,
      isSavedBill,
    });
  };

  const handleDispatchBillEmail = (targetBill?: BillPrintData | null) => {
    const bill = targetBill || lastSavedBillData || (items.length > 0 ? buildPrintData() : null);
    if (!bill) {
      setAlertMessage('Save or add items to a bill before sending via Email.');
      setTimeout(() => setAlertMessage(null), 3000);
      return;
    }
    const { subject, body } = formatBillPrintDataMessage(bill);
    const res = dispatchViaEmail(bill.customerEmail, subject, body);
    setAlertMessage(
      res.opened
        ? `Opened Accounts email draft for #${bill.invoiceNumber} (${bill.customerEmail})`
        : 'No Accounts Email on file — email summary copied to clipboard!'
    );
    setTimeout(() => setAlertMessage(null), 3500);
  };

  useHotkeys('alt+w', (e) => {
    if (!showPakkaModal && !showKacchaModal) {
      e.preventDefault();
      handleDispatchBillWhatsApp();
    }
  });

  useHotkeys('alt+m', (e) => {
    if (!showPakkaModal && !showKacchaModal) {
      e.preventDefault();
      handleDispatchBillEmail();
    }
  });

  useHotkeys('alt+c', (e) => {
    e.preventDefault();
    if (document.activeElement === refCustomer.current || showCustomerDropdown) {
      handleOpenQuickCreateCustomer(customerSearchQuery);
    } else {
      setShowQuickAddProductModal(true);
    }
  });

  useHotkeys('alt+2', (e) => {
    e.preventDefault();
    handleCloneRecentBill();
  });

  useHotkeys(
    'escape',
    (e) => {
      if (showSaveConfirmDialog) {
        e.preventDefault();
        setShowSaveConfirmDialog(false);
        return;
      }
      if (showDiscardConfirmDialog) {
        e.preventDefault();
        setShowDiscardConfirmDialog(false);
        return;
      }
      if (waMultiModalData) {
        e.preventDefault();
        setWaMultiModalData(null);
        return;
      }
      if (
        showCustomerOverlay ||
        showItemOverlay ||
        showCustomerModal ||
        showQuickCreateCustomerModal ||
        showCheckoutModal ||
        showPakkaModal ||
        showKacchaModal ||
        showVariantModal ||
        showLoadOrderModal ||
        showQuickAddProductModal ||
        showHotkeysHelp ||
        showScanBillModal ||
        showOwnerPinModal ||
        showBillSearchModal ||
        showPinDeleteModal ||
        showPrintPromptModal ||
        isSavedOnScreen
      ) {
        return;
      }
      if (showCustomerDropdown) {
        e.preventDefault();
        setShowCustomerDropdown(false);
        return;
      }
      if (showProductDropdown) {
        e.preventDefault();
        setShowProductDropdown(false);
        return;
      }

      const activeEl = typeof document !== 'undefined' ? (document.activeElement as HTMLElement | null) : null;
      if (hasActiveNavigationOverlay(activeEl, billingRootRef.current)) {
        return;
      }

      e.preventDefault();
      lastEmptyEnterTimeRef.current = null;
      exitArmedRef.current = false;
      focusFooterStart();
    },
    { enableOnFormTags: true }
  );

  // --------------------------------------------------------------------------
  // Action Handlers
  // --------------------------------------------------------------------------
  const handleTogglePosMode = () => {
    const nextMode = posMode === 'RETAIL' ? 'WHOLESALE' : 'RETAIL';
    setPosMode(nextMode);

    // Update active entry rate if product selected
    if (matchedProduct) {
      const tier = matchedProduct.tiers.find((t) => t.tier_level === selectedTierLevel);
      if (tier) {
        setEntryRatePaise(nextMode === 'WHOLESALE' ? tier.wholesale_price_paise : tier.retail_price_paise);
      }
    }

    // Refresh existing items' rates according to new pricing tier
    setItems((prev) =>
      prev.map((item) => {
        const prod = products.find((p) => p.id === item.productId);
        if (!prod) return item;
        const tier = prod.tiers.find((t) => t.tier_level === item.tierLevel);
        if (!tier) return item;
        const newRatePaise = nextMode === 'WHOLESALE' ? tier.wholesale_price_paise : tier.retail_price_paise;
        const financials = calculateItemFinancials({
          quantity: item.quantity,
          unitRatePaise: newRatePaise,
          discountPercent: item.discountPercent,
          gstRate: item.gstRate,
        });
        return {
          ...item,
          unitRatePaise: newRatePaise,
          ...financials,
        };
      })
    );
  };

  const cycleUomTier = () => {
    if (!matchedProduct || matchedProduct.tiers.length <= 1) return;
    const tierLevels = matchedProduct.tiers.map((t) => t.tier_level).sort((a, b) => a - b);
    const currIdx = tierLevels.indexOf(selectedTierLevel);
    const nextTierLevel = tierLevels[(currIdx + 1) % tierLevels.length];
    handleSelectTier(nextTierLevel);
  };

  const handleSelectTier = (tierLevel: number) => {
    setSelectedTierLevel(tierLevel);
    if (matchedProduct) {
      const tier = matchedProduct.tiers.find((t) => t.tier_level === tierLevel);
      if (tier) {
        setEntryRatePaise(posMode === 'WHOLESALE' ? tier.wholesale_price_paise : tier.retail_price_paise);
      }
    }
  };

  const applySimpleProduct = (prod: CachedProduct, focusQty = true) => {
    setMatchedProduct(prod);
    setSelectedVariant(null);
    setSelectedSize(null);
    setShowProductDropdown(false);
    setShowVariantModal(false);
    setDrilldownStep('NONE');
    setDrilldownCategory(null);
    setDrilldownProduct(null);
    setSearchQuery(formatBillingItemLabel(prod.name));
    setIsEntryRateManuallyEdited(false);
    lastEmptyEnterTimeRef.current = null;
    exitArmedRef.current = false;

    const defaultTier = prod.tiers?.find((t) => t.is_default_sales_uom) || prod.tiers?.[0];
    if (defaultTier) {
      setSelectedTierLevel(defaultTier.tier_level);
      let initialRatePaise = posMode === 'WHOLESALE' ? defaultTier.wholesale_price_paise : defaultTier.retail_price_paise;
      // Dual Rate structure (Module 1)
      if (invoiceType === 'PAKKA_GST' && (prod.taxable_rate_paise ?? 0) > 0) {
        initialRatePaise = prod.taxable_rate_paise!;
      } else if (invoiceType === 'KACCHA_ESTIMATE' && (prod.memo_rate_paise ?? 0) > 0) {
        initialRatePaise = prod.memo_rate_paise!;
      }
      setEntryRatePaise(initialRatePaise);
    }
    setEntryQty('1');
    setEntryDiscValue('0');
    setEntryDiscPct('0');

    if (focusQty) {
      // Move focus directly to Quantity input (Smart Bypass)
      setTimeout(() => {
        refQty.current?.focus();
        refQty.current?.select();
      }, 40);
    }
  };

  const applySelectedSize = (prod: CachedProduct, size: CachedProductSize, focusQty = true) => {
    setMatchedProduct(prod);
    setSelectedSize(size);
    setSelectedVariant(null);
    setShowProductDropdown(false);
    setShowVariantModal(false);
    setDrilldownStep('NONE');
    setDrilldownCategory(null);
    setDrilldownProduct(null);
    setSearchQuery(formatBillingItemLabel(prod.name, null, size.size));
    setIsEntryRateManuallyEdited(false);
    lastEmptyEnterTimeRef.current = null;
    exitArmedRef.current = false;

    const defaultTier = prod.tiers?.find((t) => t.is_default_sales_uom) || prod.tiers?.[0];
    if (defaultTier) {
      setSelectedTierLevel(defaultTier.tier_level);
    }

    let initialRatePaise = invoiceType === 'PAKKA_GST' ? size.taxable_rate_paise : size.memo_rate_paise;
    if (!initialRatePaise || initialRatePaise <= 0) {
      if (invoiceType === 'PAKKA_GST' && (prod.taxable_rate_paise ?? 0) > 0) {
        initialRatePaise = prod.taxable_rate_paise!;
      } else if (invoiceType === 'KACCHA_ESTIMATE' && (prod.memo_rate_paise ?? 0) > 0) {
        initialRatePaise = prod.memo_rate_paise!;
      } else if (defaultTier) {
        initialRatePaise = posMode === 'WHOLESALE' ? defaultTier.wholesale_price_paise : defaultTier.retail_price_paise;
      }
    }
    setEntryRatePaise(initialRatePaise || 0);
    setEntryQty('1');
    setEntryDiscValue('0');
    setEntryDiscPct('0');

    if (focusQty) {
      setTimeout(() => {
        refQty.current?.focus();
        refQty.current?.select();
      }, 40);
    }
  };

  const applySelectedVariant = (prod: CachedProduct, variant: CachedProductVariant, focusQty = true) => {
    setMatchedProduct(prod);
    setSelectedVariant(variant);
    setSelectedSize(null);
    setShowProductDropdown(false);
    setShowVariantModal(false);
    setDrilldownStep('NONE');
    setDrilldownCategory(null);
    setDrilldownProduct(null);
    setSearchQuery(formatBillingItemLabel(prod.name, variant.variant_type, variant.size));
    setIsEntryRateManuallyEdited(false);
    lastEmptyEnterTimeRef.current = null;
    exitArmedRef.current = false;

    const defaultTier = prod.tiers?.find((t) => t.is_default_sales_uom) || prod.tiers?.[0];
    if (defaultTier) {
      setSelectedTierLevel(defaultTier.tier_level);
    }

    // Dual Rate for Variant
    let initialRatePaise = invoiceType === 'PAKKA_GST' ? variant.taxable_rate_paise : variant.memo_rate_paise;
    if (!initialRatePaise || initialRatePaise <= 0) {
      if (invoiceType === 'PAKKA_GST' && (prod.taxable_rate_paise ?? 0) > 0) {
        initialRatePaise = prod.taxable_rate_paise!;
      } else if (invoiceType === 'KACCHA_ESTIMATE' && (prod.memo_rate_paise ?? 0) > 0) {
        initialRatePaise = prod.memo_rate_paise!;
      } else if (defaultTier) {
        initialRatePaise = posMode === 'WHOLESALE' ? defaultTier.wholesale_price_paise : defaultTier.retail_price_paise;
      }
    }
    setEntryRatePaise(initialRatePaise || 0);
    setEntryQty('1');
    setEntryDiscValue('0');
    setEntryDiscPct('0');

    if (focusQty) {
      // Return to Billing Line: focus lands automatically on Qty
      setTimeout(() => {
        refQty.current?.focus();
        refQty.current?.select();
      }, 40);
    }
  };

  const handleSelectProduct = (prod: CachedProduct) => {
    setMatchedProduct(prod);
    setShowProductDropdown(false);

    const activeVars = (prod.variants || []).filter(
      (v) => v.is_hidden !== true && v.is_active !== false && !v.deleted_at
    );

    // Smart Bypass: If product has NO active variants, skip selector and jump directly to Qty
    if (activeVars.length === 0) {
      const activeSizes = (prod.sizes || []).filter(
        (s) => s.is_hidden !== true && s.is_active !== false && !s.deleted_at
      );
      if (activeSizes.length === 1) {
        applySelectedSize(prod, activeSizes[0]);
        return;
      }
      if (activeSizes.length > 1) {
        setSearchQuery(prod.name);
        setShowItemOverlay(true);
        return;
      }
      applySimpleProduct(prod);
      return;
    }

    if (activeVars.length === 1) {
      applySelectedVariant(prod, activeVars[0]);
      return;
    }

    // Check if search query matches a variant's code or SKU directly
    const q = searchQuery.trim().toLowerCase();
    const directVariant = activeVars.find(
      (v) =>
        (v.variant_code && v.variant_code.toLowerCase() === q) ||
        (v.sku && v.sku.toLowerCase() === q)
    );
    if (directVariant) {
      applySelectedVariant(prod, directVariant);
      return;
    }

    // Open 2-Step Variant Selector Modal (Step A: Select Type)
    setSelectedVariant(null);
    setSelectedVariantType(null);
    setVariantStep('TYPE');
    setVariantTypeIndex(0);
    setVariantSizeIndex(0);
    setShowVariantModal(true);
  };

  const handleUpdateItemRate = useCallback((index: number, newRatePaise: number) => {
    const applyRate = () => {
      setItems((prev) => {
        const target = prev[index];
        if (!target) return prev;

        const isTax = invoiceType === 'PAKKA_GST';
        const effectiveGstRate = isTax ? target.gstRate : 0;
        const financials = calculateItemFinancials({
          quantity: target.quantity,
          unitRatePaise: newRatePaise,
          discountType: target.discountType,
          discountValue: target.discountValue,
          discountPercent: target.discountPercent,
          gstRate: effectiveGstRate,
          isInterState: Boolean(selectedParty?.state_code && selectedParty.state_code !== (activeStore?.state_code || INITIAL_MOCK_STORE.state_code)),
        });

        const updated = [...prev];
        updated[index] = {
          ...target,
          unitRatePaise: newRatePaise,
          isRateManuallyEdited: true,
          gstRate: effectiveGstRate,
          taxablePaise: financials.taxableValuePaise,
          discountPaise: financials.discountPaise,
          cgstPaise: isTax ? financials.cgstPaise : 0,
          sgstPaise: isTax ? financials.sgstPaise : 0,
          igstPaise: isTax ? financials.igstPaise : 0,
          totalPaise: isTax ? financials.totalPaise : financials.taxableValuePaise,
        };
        return updated;
      });
    };

    if (!hasPermission('can_override_rates')) {
      setPendingPinAction({
        reason: 'Line item rate override requires Manager authorization PIN.',
        actionType: 'RATE_OVERRIDE',
        callback: applyRate,
      });
      setShowOwnerPinModal(true);
      return;
    }

    applyRate();
  }, [invoiceType, selectedParty, activeStore?.state_code, hasPermission]);

  const handleUpdateItemQty = useCallback((index: number, newQty: number) => {
    const cleanQty = Number.isFinite(newQty) && newQty !== 0 ? newQty : 1;
    setItems((prev) => {
      const target = prev[index];
      if (!target) return prev;
      const isTax = invoiceType === 'PAKKA_GST';
      const effectiveGstRate = isTax ? target.gstRate : 0;
      const financials = calculateItemFinancials({
        quantity: cleanQty,
        unitRatePaise: target.unitRatePaise,
        discountType: target.discountType,
        discountValue: target.discountValue,
        discountPercent: target.discountPercent,
        gstRate: effectiveGstRate,
        isInterState: Boolean(selectedParty?.state_code && selectedParty.state_code !== (activeStore?.state_code || INITIAL_MOCK_STORE.state_code)),
      });
      const updated = [...prev];
      updated[index] = {
        ...target,
        quantity: cleanQty,
        baseQuantityDeducted: cleanQty * (target.conversionMultiplier || 1),
        taxablePaise: financials.taxableValuePaise,
        discountPaise: financials.discountPaise,
        cgstPaise: isTax ? financials.cgstPaise : 0,
        sgstPaise: isTax ? financials.sgstPaise : 0,
        igstPaise: isTax ? financials.igstPaise : 0,
        totalPaise: isTax ? financials.totalPaise : financials.taxableValuePaise,
      };
      return updated;
    });
  }, [invoiceType, selectedParty, activeStore?.state_code]);

  const handleUpdateItemDiscount = useCallback((index: number, newDiscVal: number) => {
    const cleanVal = Number.isFinite(newDiscVal) && newDiscVal >= 0 ? newDiscVal : 0;
    setItems((prev) => {
      const target = prev[index];
      if (!target) return prev;
      const clampedVal = target.discountType === 'PERCENT' ? Math.min(100, cleanVal) : cleanVal;
      const isTax = invoiceType === 'PAKKA_GST';
      const effectiveGstRate = isTax ? target.gstRate : 0;
      const financials = calculateItemFinancials({
        quantity: target.quantity,
        unitRatePaise: target.unitRatePaise,
        discountType: target.discountType,
        discountValue: clampedVal,
        discountPercent: target.discountType === 'PERCENT' ? clampedVal : 0,
        gstRate: effectiveGstRate,
        isInterState: Boolean(selectedParty?.state_code && selectedParty.state_code !== (activeStore?.state_code || INITIAL_MOCK_STORE.state_code)),
      });
      const updated = [...prev];
      updated[index] = {
        ...target,
        discountValue: clampedVal,
        discountPercent: target.discountType === 'PERCENT' ? clampedVal : target.discountPercent,
        taxablePaise: financials.taxableValuePaise,
        discountPaise: financials.discountPaise,
        cgstPaise: isTax ? financials.cgstPaise : 0,
        sgstPaise: isTax ? financials.sgstPaise : 0,
        igstPaise: isTax ? financials.igstPaise : 0,
        totalPaise: isTax ? financials.totalPaise : financials.taxableValuePaise,
      };
      return updated;
    });
  }, [invoiceType, selectedParty, activeStore?.state_code]);

  const handleSwitchInvoiceType = (nextType: 'KACCHA_ESTIMATE' | 'PAKKA_GST') => {
    lastEmptyEnterTimeRef.current = null;
    exitArmedRef.current = false;
    if (invoiceType === nextType) return;
    if (editingInvoiceId) {
      setAlertMessage(
        'Cannot change document type while editing a saved bill. Click Create New for a new bill, or convert Estimate Memos from All Bills.'
      );
      setTimeout(() => setAlertMessage(null), 4500);
      return;
    }
    if (nextType === 'KACCHA_ESTIMATE' && !isModuleEnabled('estimate_memos')) {
      setAlertMessage('⚠️ Estimate Memo module is disabled for this organization.');
      setTimeout(() => setAlertMessage(null), 3500);
      return;
    }
    if (nextType === 'PAKKA_GST' && !isModuleEnabled('tax_invoices')) {
      setAlertMessage('⚠️ Tax Invoice module is disabled for this organization.');
      setTimeout(() => setAlertMessage(null), 3500);
      return;
    }
    if (nextType === 'PAKKA_GST' && !canIssueTaxInvoice) {
      setAlertMessage('⚠️ Your account role does not have permission to issue statutory Tax Invoices.');
      setTimeout(() => setAlertMessage(null), 3500);
      return;
    }
    setInvoiceType(nextType);
    generateNewInvoiceNumber(nextType);

    const isNextTaxInvoice = nextType === 'PAKKA_GST';

    // Sync Freight GST rates strictly with voucher mode
    if (isNextTaxInvoice) {
      setFreightGstRate(savedTaxFreightGstRateRef.current || 18);
      setTransportGstRate(savedTaxTransportGstRateRef.current || 18);
      setApplyFreightTransportGst(true);
    } else {
      if (Number(freightGstRate) > 0) savedTaxFreightGstRateRef.current = Number(freightGstRate);
      if (Number(transportGstRate) > 0) savedTaxTransportGstRateRef.current = Number(transportGstRate);
      setFreightGstRate(0);
      setTransportGstRate(0);
      setApplyFreightTransportGst(false);
    }

    // Live Mode-Switching Recalculation Pass
    setItems((prev) =>
      prev.map((item) => {
        const prod = products.find((p) => p.id === item.productId);
        let newRatePaise = item.unitRatePaise;

        // Rate Re-Mapping (Preserve Manual Edits):
        // If isRateManuallyEdited === false, swap rates between taxable_rate_paise and memo_rate_paise
        if (!item.isRateManuallyEdited && prod) {
          const targetVarId = item.variantId || item.sizeId;
          if (targetVarId && prod.variants) {
            const v = prod.variants.find((vr) => vr.id === targetVarId);
            if (v) {
              newRatePaise = isNextTaxInvoice ? v.taxable_rate_paise : v.memo_rate_paise;
            }
          } else if (isNextTaxInvoice && (prod.taxable_rate_paise ?? 0) > 0) {
            newRatePaise = prod.taxable_rate_paise!;
          } else if (!isNextTaxInvoice && (prod.memo_rate_paise ?? 0) > 0) {
            newRatePaise = prod.memo_rate_paise!;
          }
        }

        // Tax Purge / Activation:
        // In Estimate Memo, strictly purge all taxes to 0
        let effectiveGstRate = 0;
        if (isNextTaxInvoice) {
          const targetVarId = item.variantId || item.sizeId;
          if (targetVarId && prod?.variants) {
            const matchedVar = prod.variants.find((vr) => vr.id === targetVarId);
            effectiveGstRate = matchedVar?.gst_rate ?? prod.gst_rate ?? 18;
          } else {
            effectiveGstRate = prod?.gst_rate ?? item.gstRate ?? 18;
          }
        }

        const financials = calculateItemFinancials({
          quantity: item.quantity,
          unitRatePaise: newRatePaise,
          discountType: item.discountType,
          discountValue: item.discountValue,
          discountPercent: item.discountPercent,
          gstRate: effectiveGstRate,
          isInterState: Boolean(selectedParty?.state_code && selectedParty.state_code !== (activeStore?.state_code || INITIAL_MOCK_STORE.state_code)),
        });

        return {
          ...item,
          unitRatePaise: newRatePaise,
          gstRate: effectiveGstRate,
          taxablePaise: financials.taxableValuePaise,
          discountPaise: financials.discountPaise,
          cgstPaise: isNextTaxInvoice ? financials.cgstPaise : 0,
          sgstPaise: isNextTaxInvoice ? financials.sgstPaise : 0,
          igstPaise: isNextTaxInvoice ? financials.igstPaise : 0,
          // In Estimate Memo mode, totalPaise strictly equals post-discount Line Net Value
          totalPaise: isNextTaxInvoice ? financials.totalPaise : financials.taxableValuePaise,
        };
      })
    );

    // Also update fast-entry rate if a product is selected and was not manually edited
    if (matchedProduct && !isEntryRateManuallyEdited) {
      if (selectedSize) {
        setEntryRatePaise(isNextTaxInvoice ? selectedSize.taxable_rate_paise : selectedSize.memo_rate_paise);
      } else if (selectedVariant) {
        setEntryRatePaise(isNextTaxInvoice ? selectedVariant.taxable_rate_paise : selectedVariant.memo_rate_paise);
      } else if (isNextTaxInvoice && (matchedProduct.taxable_rate_paise ?? 0) > 0) {
        setEntryRatePaise(matchedProduct.taxable_rate_paise!);
      } else if (!isNextTaxInvoice && (matchedProduct.memo_rate_paise ?? 0) > 0) {
        setEntryRatePaise(matchedProduct.memo_rate_paise!);
      }
    }
  };

  const handleLoadSalesOrder = (order: SalesOrderSummary) => {
    // 1. Match party
    const matchingParty = parties.find((p) => p.id === order.party_id);
    if (matchingParty) {
      handleSelectParty(matchingParty);
    } else {
      setSelectedParty({
        ...COUNTER_CASH_PARTY,
        id: order.party_id,
        name: order.party_name,
      });
      setCustomerSearchQuery(order.party_name);
    }

    setSalesOrderId(order.id);
    setSalesOrderNumber(order.order_number);

    // 2. Load unfulfilled items into cart
    const unfulfilled = order.items.filter((oi) => oi.remaining_qty > 0);
    if (unfulfilled.length === 0) {
      setAlertMessage(`Sales Order ${order.order_number} has already been completely fulfilled.`);
      setTimeout(() => setAlertMessage(null), 4000);
      setShowLoadOrderModal(false);
      return;
    }

    const loadedLines: BilledLineItem[] = unfulfilled.map((oi) => {
      const prod = products.find((p) => p.id === oi.product_id);
      const tier = prod ? prod.tiers.find((t) => t.is_default_sales_uom) || prod.tiers[0] : null;
      const uomCode = tier?.uom_code || 'PCS';
      const tierLevel = tier?.tier_level || 1;
      const conversionMultiplier = tier?.conversion_multiplier || 1;
      const baseQuantityDeducted = oi.remaining_qty * conversionMultiplier;

      const financials = calculateItemFinancials({
        quantity: oi.remaining_qty,
        unitRatePaise: oi.unit_rate_paise,
        discountPercent: 0,
        gstRate: oi.gst_rate || 18,
        isInterState: Boolean(selectedParty?.state_code && selectedParty.state_code !== (activeStore?.state_code || INITIAL_MOCK_STORE.state_code)),
      });

      return {
        productId: oi.product_id,
        productName: oi.product_name,
        sku: oi.sku,
        hsnCode: prod?.hsn_code || '8536',
        uomId: oi.uom_id || tier?.uom_id || 'uom-pcs',
        uomCode,
        tierLevel,
        conversionMultiplier,
        quantity: oi.remaining_qty,
        baseQuantityDeducted,
        unitRatePaise: oi.unit_rate_paise,
        discountType: 'PERCENT',
        discountValue: 0,
        discountPercent: 0,
        discountPaise: financials.discountPaise,
        taxablePaise: financials.taxableValuePaise,
        gstRate: oi.gst_rate || 18,
        cgstPaise: financials.cgstPaise,
        sgstPaise: financials.sgstPaise,
        igstPaise: financials.igstPaise,
        totalPaise: financials.totalPaise,
      };
    });

    setItems(loadedLines);
    setShowLoadOrderModal(false);
    setAlertMessage(`✓ Loaded ${loadedLines.length} items from Sales Order ${order.order_number}!`);
    setTimeout(() => setAlertMessage(null), 4000);
  };

  const handleAddItem = () => {
    if (!matchedProduct) {
      refSearch.current?.focus();
      refSearch.current?.select();
      return;
    }
    const qtyNum = parseFloat(entryQty);
    if (isNaN(qtyNum) || qtyNum === 0) {
      refQty.current?.focus();
      refQty.current?.select();
      return;
    }
    const ratePaise = Math.max(0, entryRatePaise ?? 0);
    if (isNaN(ratePaise)) {
      refRate.current?.focus();
      refRate.current?.select();
      return;
    }

    const doAdd = () => {
      const tier =
        matchedProduct.tiers?.find((t) => t.tier_level === selectedTierLevel) ||
        matchedProduct.tiers?.find((t) => t.is_default_sales_uom) ||
        matchedProduct.tiers?.[0] || {
          uom_id: 'uom-pcs',
          uom_code: matchedProduct.base_uom_code || 'PCS',
          tier_level: 1,
          conversion_multiplier: 1,
          wholesale_price_paise: ratePaise,
          retail_price_paise: ratePaise,
          mrp_paise: ratePaise,
          is_default_sales_uom: true,
        };
      const baseMultiplier = tier ? tier.conversion_multiplier : 1;
      const baseQuantityDeducted = qtyNum * baseMultiplier;

      // Check inventory availability (Out of Stock alert — only when global stock tracking is enabled)
      const availableStock = selectedSize
        ? selectedSize.current_stock_base_qty
        : (selectedVariant ? selectedVariant.current_stock_base_qty : matchedProduct.current_stock_base_qty);
      if (isStockTrackingEnabled && baseQuantityDeducted > 0 && baseQuantityDeducted > availableStock) {
        setAlertMessage(
          `Warning: Insufficient stock for ${
            selectedSize
              ? `${matchedProduct.name} (${selectedSize.size})`
              : selectedVariant
              ? `${matchedProduct.name} (${selectedVariant.size})`
              : matchedProduct.name
          }. In stock: ${availableStock} ${selectedVariant?.uom || selectedSize?.uom || matchedProduct.base_uom_code}.`
        );
        setTimeout(() => setAlertMessage(null), 4000);
      }

      const discVal = parseFloat(entryDiscValue) || 0;
      const rawGstRate =
        selectedSize?.gst_rate ?? selectedVariant?.gst_rate ?? matchedProduct.gst_rate ?? 0;
      // Statutory Tax Gate: Force GST to 0 in Estimate Memo mode
      const itemGstRate = invoiceType === 'PAKKA_GST' ? rawGstRate : 0;
      const itemHsnCode =
        selectedSize?.hsn_code || selectedVariant?.hsn_code || matchedProduct.hsn_code;
      const effectiveUomCode =
        selectedVariant?.uom || selectedSize?.uom || tier.uom_code;

      const financials = calculateItemFinancials({
        quantity: qtyNum,
        unitRatePaise: ratePaise,
        discountType: entryDiscType,
        discountValue: discVal,
        gstRate: itemGstRate,
        isInterState: Boolean(selectedParty?.state_code && selectedParty.state_code !== (activeStore?.state_code || INITIAL_MOCK_STORE.state_code)),
      });

      const newItem: BilledLineItem = {
        productId: matchedProduct.id,
        sizeId: selectedSize?.id && isValidUUID(selectedSize.id) ? selectedSize.id : undefined,
        sizeName: selectedSize?.size,
        variantId: selectedVariant?.id && isValidUUID(selectedVariant.id) ? selectedVariant.id : undefined,
        variantType: selectedVariant?.variant_type,
        variantSize: selectedVariant?.size,
        itemCode: matchedProduct.item_code || matchedProduct.sku || undefined,
        variantCode:
          selectedSize?.variant_code ||
          selectedSize?.sku ||
          selectedVariant?.variant_code ||
          selectedVariant?.sku ||
          undefined,
        productName: matchedProduct.name,
        sku:
          selectedSize?.variant_code ||
          selectedSize?.sku ||
          selectedVariant?.variant_code ||
          selectedVariant?.sku ||
          matchedProduct.item_code ||
          matchedProduct.sku,
        hsnCode: itemHsnCode,
        uomId: isValidUUID(tier.uom_id) ? tier.uom_id : getUomIdByCode(effectiveUomCode),
        uomCode: effectiveUomCode,
        tierLevel: tier.tier_level,
        conversionMultiplier: baseMultiplier,
        quantity: qtyNum,
        baseQuantityDeducted,
        unitRatePaise: ratePaise,
        discountType: entryDiscType,
        discountValue: discVal,
        discountPercent: entryDiscType === 'PERCENT' ? discVal : 0,
        discountPaise: financials.discountPaise,
        taxablePaise: financials.taxableValuePaise,
        gstRate: itemGstRate,
        cgstPaise: invoiceType === 'PAKKA_GST' ? financials.cgstPaise : 0,
        sgstPaise: invoiceType === 'PAKKA_GST' ? financials.sgstPaise : 0,
        igstPaise: invoiceType === 'PAKKA_GST' ? financials.igstPaise : 0,
        totalPaise: invoiceType === 'PAKKA_GST' ? financials.totalPaise : financials.taxableValuePaise,
        isRateManuallyEdited: isEntryRateManuallyEdited,
      };

      setItems((prev) => [...prev, newItem]);
      setLastAddedItem({
        productId: matchedProduct.id,
        variantId: selectedVariant?.id || selectedSize?.id || null,
      });

      // Clear active line and reset focus straight back to Search Item
      setSearchQuery('');
      setMatchedProduct(null);
      setSelectedSize(null);
      setSelectedVariant(null);
      setDrilldownStep('NONE');
      setDrilldownCategory(null);
      setDrilldownProduct(null);
      setEntryQty('1');
      setEntryDiscValue('0');
      setEntryDiscPct('0');
      setEntryRatePaise(0);
      setIsEntryRateManuallyEdited(false);
      lastEmptyEnterTimeRef.current = null;
      exitArmedRef.current = false;
      setTimeout(() => {
        refSearch.current?.focus();
        refSearch.current?.select();
      }, 50);
    };

    if (isEntryRateManuallyEdited && !hasPermission('can_override_rates')) {
      setPendingPinAction({
        reason: `Manual rate override on "${matchedProduct.name}" requires Manager authorization PIN.`,
        actionType: 'RATE_OVERRIDE',
        referenceId: matchedProduct.id,
        callback: doAdd,
      });
      setShowOwnerPinModal(true);
      return;
    }

    doAdd();
  };

  const handleRemoveItem = useCallback((index: number) => {
    setItems((prev) => prev.filter((_, i) => i !== index));
  }, []);

  const isWalkInParty = useCallback(
    (party?: CachedParty | null) => {
      if (!party) return true;
      if ((party as any).is_cash_counter) return true;
      const code = (party.ac_code || party.code || '').trim();
      const name = (party.name || '').trim();
      return (
        party.id === 'party-cash' ||
        party.id === 'f0000000-0000-0000-0000-000000000003' ||
        /^(CASH|COUNTER|CASH-COUNTER|CUST-CASH)$/i.test(code) ||
        /counter\s*cash/i.test(name) ||
        /^walk-?in\s+counter\s+customer$/i.test(name)
      );
    },
    []
  );

  const applyPartySelectionState = (party: CachedParty) => {
    setSelectedParty(party);
    setCustomerSearchQuery(party.name);
    setTransporterName(party.transport_name || party.logistics_details?.transporter_name || '');
    setBookingStation(party.booking_station || party.logistics_details?.booking_station || '');
    if (!editingInvoiceId) {
      if (isWalkInParty(party)) {
        setPaymentMode('CASH');
      } else if (canUsePaymentMode('CREDIT')) {
        setPaymentMode('CREDIT');
      }
    }
    setShowCustomerDropdown(false);
    setShowCustomerModal(false);
  };

  const handleSelectParty = (party: CachedParty) => {
    applyPartySelectionState(party);
    setTimeout(() => {
      refSearch.current?.focus();
      refSearch.current?.select();
    }, 50);
  };

  // Initialize Packed By from currently logged-in profile/staff dynamically
  useEffect(() => {
    if (!operatorInitRef.current && operatorDisplayName) {
      operatorInitRef.current = true;
      setPackedBy((prev) => (prev.trim() ? prev : operatorDisplayName));
    }
  }, [operatorDisplayName]);

  // Flip "Saved" badge -> "Editing: DocNo" if user edits any field on an already-saved bill
  useEffect(() => {
    if (!editingInvoiceId && savedCycleTick === 0) return;
    if (justHydratedSavedRef.current) {
      justHydratedSavedRef.current = false;
      return;
    }
    setIsSavedOnScreen(false);
  }, [
    editingInvoiceId,
    savedCycleTick,
    items,
    selectedParty?.id,
    invoiceDate,
    paymentMode,
    invoiceDiscountType,
    invoiceDiscountValue,
    freightChargesRupees,
    transportChargesRupees,
    packingChargesRupees,
    transporterName,
    packedBy,
    billRemarks,
  ]);

  const loadSavedInvoiceIntoBilling = useCallback(
    (bill: LoadedBillingInvoiceRecord, bannerMsg?: string) => {
      const targetParty =
        parties.find((p) => p.id === bill.party_id) ||
        (bill.party?.id
          ? ({
              ...COUNTER_CASH_PARTY,
              id: bill.party.id,
              store_id: bill.store_id,
              name: bill.party.name || bill.party_name || 'Customer',
              area_name: bill.party.area || undefined,
              district_name: bill.party.district || undefined,
              phone: bill.party.phone || undefined,
              gstin: bill.party.gstin || undefined,
              is_cash_counter: false,
            } as CachedParty)
          : resolvedCounterCashParty);

      const isTax = bill.invoice_type === 'PAKKA_GST';
      const rawItems = Array.isArray(bill.invoice_items) ? bill.invoice_items : [];
      const mappedItems: BilledLineItem[] = rawItems.map((it: any) => {
        const qty = Number(it.quantity_billed ?? it.quantity ?? 1) || 1;
        const unitRate = Number(it.unit_rate_paise ?? 0);
        const gstRate = isTax ? Number(it.gst_rate ?? 0) : 0;
        const discType: 'PERCENT' | 'FLAT' = it.discount_type === 'FLAT' ? 'FLAT' : 'PERCENT';
        const discVal =
          discType === 'FLAT'
            ? Number(it.discount_value ?? (it.discount_paise ? toRupees(it.discount_paise) : 0))
            : Number(it.discount_value ?? it.discount_percent ?? 0);
        const fin = calculateItemFinancials({
          quantity: qty,
          unitRatePaise: unitRate,
          discountType: discType,
          discountValue: discVal,
          gstRate,
          isInterState: Boolean((it.igst_paise || 0) > 0),
        });
        return {
          productId: String(it.product_id || ''),
          sizeId: it.size_id || undefined,
          variantId: it.variant_id || undefined,
          itemCode: it.item_code || undefined,
          variantCode: it.variant_code || undefined,
          productName: String(it.product_name || it.description || 'Item'),
          sku: String(it.sku || it.variant_code || it.item_code || ''),
          hsnCode: it.hsn_code || undefined,
          uomId: String(it.uom_id || getUomIdByCode('PCS')),
          uomCode: String(it.uom_code || 'PCS'),
          tierLevel: Number(it.tier_level || 1),
          conversionMultiplier: Number(it.conversion_multiplier || 1),
          quantity: qty,
          baseQuantityDeducted: Number(it.base_quantity_deducted ?? qty * Number(it.conversion_multiplier || 1)),
          unitRatePaise: unitRate,
          discountType: discType,
          discountValue: discVal,
          discountPercent: discType === 'PERCENT' ? discVal : 0,
          discountPaise: fin.discountPaise,
          taxablePaise: isTax ? Number(it.taxable_value_paise ?? fin.taxableValuePaise) : fin.taxableValuePaise,
          gstRate,
          cgstPaise: isTax ? Number(it.cgst_paise ?? fin.cgstPaise) : 0,
          sgstPaise: isTax ? Number(it.sgst_paise ?? fin.sgstPaise) : 0,
          igstPaise: isTax ? Number(it.igst_paise ?? fin.igstPaise) : 0,
          totalPaise: Number(it.total_item_paise ?? it.total_paise ?? fin.totalPaise),
        };
      });

      const repaired = repairCartLineItems(mappedItems, products, false);

      const preUnlocked =
        !isTax && !bill.is_converted ? consumeInMemoryMemoModifyUnlock(bill.id) : null;

      justHydratedSavedRef.current = true;
      setSavedCycleTick((t) => t + 1);
      setEditingInvoiceId(bill.id);
      setEditingInvoiceStatus(bill.status || 'ACTIVE');
      setEditingInvoiceIsConverted(Boolean(bill.is_converted));
      setModifyPinUnlock(
        preUnlocked
          ? { invoiceId: bill.id, rawPin: preUnlocked.rawPin, pinHash: preUnlocked.pinHash }
          : null
      );
      setPendingModifyPinOpen(false);
      setPendingUpdateAfterPin(null);
      setIsSavedOnScreen(!preUnlocked);
      setLastSavedBillData(null);

      setInvoiceType(isTax ? 'PAKKA_GST' : 'KACCHA_ESTIMATE');
      setInvoiceNumber(bill.invoice_number);
      setInvoiceDate(String(bill.invoice_date || '').slice(0, 10) || getLocalTodayIso());
      setPaymentMode((bill.payment_mode as any) || (isWalkInParty(targetParty) ? 'CASH' : 'CREDIT'));
      setPosMode((bill.billing_mode as any) || 'RETAIL');
      setSelectedParty(targetParty);
      setCustomerSearchQuery(targetParty.name);

      const discType = bill.additional_discount_type === 'FLAT' ? 'FLAT_RUPEES' : 'PERCENT';
      setInvoiceDiscountType(discType);
      setInvoiceDiscountValue(
        discType === 'FLAT_RUPEES'
          ? Number(bill.additional_discount_value || (bill.additional_discount_paise ? toRupees(bill.additional_discount_paise) : 0))
          : Number(bill.additional_discount_value || 0)
      );
      setFreightChargesRupees(
        bill.freight_charges_paise && Number(bill.freight_charges_paise) > 0
          ? String(toRupees(Number(bill.freight_charges_paise)))
          : ''
      );
      setTransportChargesRupees(
        bill.transport_charges_paise && Number(bill.transport_charges_paise) > 0
          ? String(toRupees(Number(bill.transport_charges_paise)))
          : ''
      );
      setPackingChargesRupees(
        bill.packing_charges_paise && Number(bill.packing_charges_paise) > 0
          ? String(toRupees(Number(bill.packing_charges_paise)))
          : ''
      );
      if (isTax) {
        const fGst = Number(bill.freight_gst_rate ?? 0);
        const tGst = Number(bill.transport_gst_rate ?? 0);
        setFreightGstRate(fGst);
        setTransportGstRate(tGst);
        setApplyFreightTransportGst(fGst > 0 || tGst > 0);
      } else {
        setFreightGstRate(0);
        setTransportGstRate(0);
        setApplyFreightTransportGst(false);
      }
      setTransporterName(bill.transport_name || bill.transporter_name || targetParty.transport_name || '');
      setBookingStation(bill.booking_station || targetParty.booking_station || '');
      setLrNumber(bill.lr_number || '');
      setPackedBy(bill.packed_by || operatorDisplayName);
      setBillRemarks(bill.notes || '');
      setItems(repaired);
      setShowBillSearchModal(false);
      setLastSavedBillMeta({ partyId: targetParty.id, invoiceId: bill.id });

      if (bannerMsg) {
        setAlertMessage(bannerMsg);
        setTimeout(() => setAlertMessage(null), 3500);
      }
    },
    [parties, products, resolvedCounterCashParty, operatorDisplayName, isWalkInParty]
  );

  const handleNavigateSavedBill = async (direction: 'PREV' | 'NEXT') => {
    if (navLoading || !activeStoreId) return;
    setNavLoading(true);
    try {
      const isOnline = typeof navigator === 'undefined' ? true : navigator.onLine && isSupabaseConfigured();
      let targetBill: LoadedBillingInvoiceRecord | null = null;

      // Merge online Supabase rows + local IndexedDB/pending offline bills, deduplicated by id
      const mergedMap = new Map<string, { id: string; invoice_date: string; created_at: string; isLocalOnly?: boolean; localRecord?: any }>();

      if (isOnline && supabase) {
        const { data: listRows, error } = await supabase
          .from('invoices')
          .select('id, invoice_number, invoice_date, created_at')
          .eq('store_id', activeStoreId)
          .neq('status', 'CANCELLED')
          .neq('status', 'VOIDED')
          .order('invoice_date', { ascending: true })
          .order('created_at', { ascending: true })
          .order('id', { ascending: true })
          .limit(2000);

        if (!error && Array.isArray(listRows)) {
          for (const row of listRows as any[]) {
            if (row?.id) {
              mergedMap.set(row.id, {
                id: row.id,
                invoice_date: String(row.invoice_date || ''),
                created_at: String(row.created_at || ''),
              });
            }
          }
        }
      }

      const [cachedServer, offlineList] = await Promise.all([
        getCachedServerInvoicesForOffline(activeStoreId).catch(() => []),
        getAllOfflineInvoices(activeStoreId).catch(() => []),
      ]);
      for (const inv of cachedServer || []) {
        if (inv?.id && inv?.status !== 'CANCELLED' && inv?.status !== 'VOIDED' && !mergedMap.has(inv.id)) {
          mergedMap.set(inv.id, {
            id: inv.id,
            invoice_date: String(inv.invoice_date || ''),
            created_at: String(inv.created_at || ''),
            isLocalOnly: true,
            localRecord: inv,
          });
        }
      }
      for (const off of offlineList || []) {
        const offId = off?.server_response?.invoice_id || off?.local_id;
        if (offId && !mergedMap.has(offId)) {
          mergedMap.set(offId, {
            id: offId,
            invoice_date: String(off?.payload?.invoice_date || ''),
            created_at: String(off?.created_at || ''),
            isLocalOnly: true,
            localRecord: {
              ...(off?.payload || {}),
              id: offId,
              invoice_items: off?.payload?.items || [],
              status: 'ACTIVE',
            },
          });
        }
      }

      const sortedList = Array.from(mergedMap.values()).sort((a, b) => {
        const dCmp = a.invoice_date.localeCompare(b.invoice_date);
        if (dCmp !== 0) return dCmp;
        const cCmp = a.created_at.localeCompare(b.created_at);
        if (cCmp !== 0) return cCmp;
        return a.id.localeCompare(b.id);
      });

      if (sortedList.length === 0) {
        setAlertMessage('No saved bills available yet.');
        setTimeout(() => setAlertMessage(null), 2500);
        return;
      }

      let targetIdx = -1;
      if (!editingInvoiceId) {
        targetIdx = direction === 'PREV' ? sortedList.length - 1 : -1;
      } else {
        const curIdx = sortedList.findIndex((r) => r.id === editingInvoiceId);
        targetIdx =
          curIdx === -1
            ? direction === 'PREV'
              ? sortedList.length - 1
              : -1
            : direction === 'PREV'
              ? curIdx - 1
              : curIdx + 1;
      }

      if (targetIdx < 0 || targetIdx >= sortedList.length) {
        setAlertMessage(
          direction === 'PREV' ? 'Reached the oldest saved bill.' : 'Already on the newest saved bill.'
        );
        setTimeout(() => setAlertMessage(null), 2500);
        return;
      }

      const picked = sortedList[targetIdx];
      if (!picked.isLocalOnly && isOnline && supabase) {
        const { data: fullBill, error: detailErr } = await supabase
          .from('invoices')
          .select('*, party:parties(id, name, area_name, district_name, phone, gstin), invoice_items(*)')
          .eq('store_id', activeStoreId)
          .eq('id', picked.id)
          .maybeSingle();

        if (detailErr || !fullBill) {
          setAlertMessage(detailErr ? formatUserError(detailErr).message : 'Could not load saved bill.');
          setTimeout(() => setAlertMessage(null), 3500);
          return;
        }
        targetBill = fullBill as unknown as LoadedBillingInvoiceRecord;
      } else {
        targetBill = picked.localRecord as LoadedBillingInvoiceRecord;
      }

      if (targetBill) {
        loadSavedInvoiceIntoBilling(
          targetBill,
          `Loaded ${targetBill.invoice_type === 'PAKKA_GST' ? 'Tax Invoice' : 'Estimate Memo'} #${targetBill.invoice_number}`
        );
      }
    } catch (err) {
      setAlertMessage(formatUserError(err).message);
      setTimeout(() => setAlertMessage(null), 3500);
    } finally {
      setNavLoading(false);
    }
  };

  // Support /?edit=<invoiceId> navigation from /invoices
  useEffect(() => {
    const editId =
      searchParams?.get('edit') ||
      (typeof window !== 'undefined' ? new URLSearchParams(window.location.search).get('edit') : null);
    if (!editId || !activeStoreId || hydratedEditQueryRef.current === editId) return;
    hydratedEditQueryRef.current = editId;

    let cancelled = false;
    const loadForEdit = async () => {
      setNavLoading(true);
      try {
        const isOnline = typeof navigator === 'undefined' ? true : navigator.onLine && isSupabaseConfigured();
        if (isOnline && supabase) {
          const { data: fullBill, error } = await supabase
            .from('invoices')
            .select(
              '*, party:parties(id, name, area_name, district_name, phone, gstin), invoice_items(*)'
            )
            .eq('store_id', activeStoreId)
            .eq('id', editId)
            .maybeSingle();
          if (!error && fullBill && !cancelled) {
            loadSavedInvoiceIntoBilling(
              fullBill as unknown as LoadedBillingInvoiceRecord,
              `Editing ${(fullBill as any).invoice_type === 'PAKKA_GST' ? 'Tax Invoice' : 'Estimate Memo'} #${(fullBill as any).invoice_number}`
            );
            return;
          }
        }
        const cached = await getCachedServerInvoicesForOffline(activeStoreId);
        const found = (cached || []).find((inv: any) => inv?.id === editId);
        if (found && !cancelled) {
          loadSavedInvoiceIntoBilling(found as LoadedBillingInvoiceRecord);
        }
      } catch (err) {
        if (!cancelled) {
          setAlertMessage(formatUserError(err).message);
          setTimeout(() => setAlertMessage(null), 4000);
        }
      } finally {
        if (!cancelled) setNavLoading(false);
      }
    };
    void loadForEdit();
    return () => {
      cancelled = true;
    };
  }, [searchParams, activeStoreId, loadSavedInvoiceIntoBilling]);

  useEffect(() => {
    return () => {
      setModifyPinUnlock(null);
    };
  }, []);

  useEffect(() => {
    if (activeStore?.default_terms_conditions && !termsConditions && !editingInvoiceId) {
      setTermsConditions(activeStore.default_terms_conditions);
    }
  }, [activeStore?.default_terms_conditions, editingInvoiceId, termsConditions]);

  useEffect(() => {
    if (!selectedParty || editingInvoiceId || sourceB2bDocumentId) return;
    const partyAddr =
      selectedParty.office_address ||
      selectedParty.billing_address ||
      [selectedParty.address_line1, selectedParty.address_line2, selectedParty.city, selectedParty.state]
        .filter(Boolean)
        .join(', ');
    if (partyAddr) {
      setBillToAddress(partyAddr);
      if (shipSameAsBillTo) {
        setShipToAddress(selectedParty.shipping_address || partyAddr);
      }
    }
  }, [selectedParty, editingInvoiceId, sourceB2bDocumentId, shipSameAsBillTo]);

  useEffect(() => {
    const b2bId =
      searchParams?.get('convertB2b') ||
      (typeof window !== 'undefined' ? new URLSearchParams(window.location.search).get('convertB2b') : null);
    if (!b2bId || !activeStoreId || hydratedB2bQueryRef.current === b2bId) return;
    hydratedB2bQueryRef.current = b2bId;

    let cancelled = false;
    const loadB2bForConversion = async () => {
      try {
        let doc: any = null;
        if (typeof navigator !== 'undefined' && navigator.onLine && isSupabaseConfigured() && supabase) {
          const { data } = await supabase
            .from('b2b_documents')
            .select('*, b2b_document_items(*)')
            .eq('store_id', activeStoreId)
            .eq('id', b2bId)
            .maybeSingle();
          if (data) doc = data;
        }
        if (!doc && !cancelled) return;
        if (doc.is_converted) {
          setAlertMessage('This B2B document has already been converted to a Tax Invoice.');
          setTimeout(() => setAlertMessage(null), 4000);
          return;
        }

        const targetParty =
          parties.find((p) => p.id === doc.party_id) ||
          ({
            id: doc.party_id || generateUUID(),
            name: doc.party_name || 'Customer',
            gstin: doc.party_gstin || '',
            state_code: doc.party_state_code || '27',
          } as CachedParty);

        const rawItems = Array.isArray(doc.b2b_document_items) ? doc.b2b_document_items : [];
        const mapped: BilledLineItem[] = rawItems.map((it: any) => ({
          productId: it.product_id || generateUUID(),
          variantId: it.variant_id || null,
          sizeId: it.variant_id || null,
          productName: it.product_name || 'Item',
          sku: it.sku || undefined,
          hsnCode: it.hsn_code || '8536',
          uomId: getUomIdByCode(it.uom_code || 'PCS'),
          uomCode: it.uom_code || 'PCS',
          tierLevel: 1,
          conversionMultiplier: 1,
          quantity: Number(it.quantity || 1),
          unitRatePaise: Number(it.unit_rate_paise || 0),
          discountType: 'PERCENT',
          discountValue: Number(it.discount_percent || 0),
          discountPercent: Number(it.discount_percent || 0),
          discountPaise: Number(it.discount_paise || 0),
          taxablePaise: Number(it.taxable_amount_paise || 0),
          gstRate: Number(it.gst_rate ?? 18),
          cgstPaise: Number(it.cgst_paise || 0),
          sgstPaise: Number(it.sgst_paise || 0),
          igstPaise: Number(it.igst_paise || 0),
          totalPaise: Number(it.total_paise || 0),
        }));

        setInvoiceType('PAKKA_GST');
        setSelectedParty(targetParty);
        setCustomerSearchQuery(targetParty.name);
        setItems(repairCartLineItems(mapped, products, false));
        setBillToAddress(doc.bill_to_address || '');
        setShipToAddress(doc.ship_to_address || '');
        setShipSameAsBillTo(!doc.ship_to_address || doc.ship_to_address === doc.bill_to_address);
        setCustomerPoNo(doc.customer_po_no || '');
        setCustomerPoDate(doc.customer_po_date || '');
        setEwayBillNo(doc.eway_bill_no || '');
        setTermsConditions(doc.terms_conditions || activeStore?.default_terms_conditions || '');
        setShowStampSignature(doc.show_stamp_signature !== false);
        setShowBankDetails(doc.show_bank_details !== false && hasStoreBankDetails);
        setTransporterName(doc.transport_name || '');
        if (Number(doc.freight_paise || 0) > 0) {
          setFreightChargesRupees(toRupees(Number(doc.freight_paise)));
        }
        const fGst = Number(doc.freight_gst_percent || 0);
        setFreightGstRate(fGst);
        setApplyFreightTransportGst(fGst > 0);
        setSourceB2bDocumentId(doc.id);
        void generateNewInvoiceNumber('PAKKA_GST');
        setAlertMessage(`Loaded ${doc.doc_number} into Tax Invoice for 1-click conversion.`);
        setTimeout(() => setAlertMessage(null), 5000);
      } catch (err) {
        if (!cancelled) {
          setAlertMessage(formatUserError(err).message);
          setTimeout(() => setAlertMessage(null), 4000);
        }
      }
    };
    void loadB2bForConversion();
    return () => {
      cancelled = true;
    };
  }, [searchParams, activeStoreId, parties, products, activeStore?.default_terms_conditions, generateNewInvoiceNumber]);

  const handleResetBill = async () => {
    setEditingInvoiceId(null);
    setEditingInvoiceStatus('ACTIVE');
    setEditingInvoiceIsConverted(false);
    setModifyPinUnlock(null);
    setPendingModifyPinOpen(false);
    setPendingUpdateAfterPin(null);
    setIsSavedOnScreen(false);
    setSavedCycleTick(0);
    justHydratedSavedRef.current = false;
    setShowPakkaModal(false);
    setShowKacchaModal(false);
    setShowCheckoutModal(false);
    setShowCustomerOverlay(false);
    setShowItemOverlay(false);
    setActivePrintData(null);
    setLastSavedBillData(null);
    setLastSavedBillMeta(null);
    setItems([]);
    setLastAddedItem(null);
    setSearchQuery('');
    setMatchedProduct(null);
    setSelectedSize(null);
    setSelectedVariant(null);
    setDrilldownStep('NONE');
    setDrilldownCategory(null);
    setDrilldownProduct(null);
    setEntryQty('1');
    setEntryRatePaise(0);
    setIsEntryRateManuallyEdited(false);
    setEntryDiscType('PERCENT');
    setEntryDiscValue('0');
    setEntryDiscPct('0');
    setPaymentMode('CASH');
    void generateNewInvoiceNumber(invoiceType);
    setSelectedParty(null);
    setCustomerSearchQuery('');
    setShowCustomerDropdown(false);
    requestAnimationFrame(() => {
      refCustomer.current?.focus();
    });
    setInvoiceDiscountType('PERCENT');
    setInvoiceDiscountValue(0);
    setDiscountPercentText('');
    setDiscountRupeesText('');
    setFreightChargesRupees('');
    setTransportChargesRupees('');
    setPackingChargesRupees('');
    if (invoiceType === 'PAKKA_GST') {
      setFreightGstRate(savedTaxFreightGstRateRef.current || 18);
      setTransportGstRate(savedTaxTransportGstRateRef.current || 18);
      setApplyFreightTransportGst(true);
    } else {
      setFreightGstRate(0);
      setTransportGstRate(0);
      setApplyFreightTransportGst(false);
    }
    setTransporterName('');
    setLrNumber('');
    setVehicleNumber('');
    setBookingStation('');
    setDispatchMode('ROAD');
    setPackedBy('');
    setBillRemarks('');
    setBillToAddress('');
    setShipToAddress('');
    setShipSameAsBillTo(true);
    setEwayBillNo('');
    setTermsConditions(activeStore?.default_terms_conditions || '');
    setShowStampSignature(true);
    setShowBankDetails(hasStoreBankDetails);
    setCustomerPoNo('');
    setCustomerPoDate('');
    setSourceB2bDocumentId(null);
    setShowBillToPopover(false);
    setSalesOrderId(undefined);
    setSalesOrderNumber(undefined);
    setLastSoldInfo(null);
    await clearActiveBillingDraft();
    setShowRestoredDraftBanner(false);
    if (typeof window !== 'undefined' && window.location.search.includes('edit=')) {
      router.replace('/');
    }
    setTimeout(() => {
      refCustomer.current?.focus();
      refCustomer.current?.select();
    }, 50);
  };

  const handleDiscardDraft = async () => {
    await clearActiveBillingDraft();
    setShowRestoredDraftBanner(false);
    setShowDiscardConfirmDialog(false);
    await handleResetBill();
    setAlertMessage('Unsaved draft discarded.');
    setTimeout(() => setAlertMessage(null), 3000);
  };

  const handleConfirmSaveFromPrompt = () => {
    setShowSaveConfirmDialog(false);
    handleOpenCheckout();
  };

  const handleCloneRecentBill = async () => {
    try {
      let recentItems: BilledLineItem[] = [];
      let recentParty: CachedParty | null = null;
      let invDoc = '';
      let invType: 'KACCHA_ESTIMATE' | 'PAKKA_GST' = invoiceType;

      if (isSupabaseConfigured() && supabase) {
        const { data: inv } = await supabase
          .from('invoices')
          .select('*, invoice_items(*), parties(*)')
          .eq('store_id', activeStore?.id || INITIAL_MOCK_STORE.id)
          .order('created_at', { ascending: false })
          .limit(1)
          .maybeSingle();

        if (inv && inv.invoice_items && inv.invoice_items.length > 0) {
          invDoc = inv.invoice_number;
          invType = inv.invoice_type || invoiceType;
          if (inv.parties) {
            recentParty = {
              id: inv.parties.id,
              name: inv.parties.name,
              code: inv.parties.code || '',
              party_type: (inv.parties.party_type as any) || 'CUSTOMER',
              phone: inv.parties.phone || '',
              gstin: inv.parties.gstin || '',
              area_name: inv.parties.area_name || '',
              state_code: inv.parties.state_code || '27',
              credit_limit_paise: Number(inv.parties.credit_limit_paise) || 0,
              current_balance_paise: Number(inv.parties.current_balance_paise) || 0,
              is_blacklisted: Boolean(inv.parties.is_blacklisted),
              credit_hold: Boolean(inv.parties.credit_hold),
            };
          }
          recentItems = inv.invoice_items.map((it: any) => ({
            productId: it.product_id,
            variantId: it.variant_id || undefined,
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
            discountType: (it.discount_type as any) || 'PERCENT',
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

      if (recentItems.length === 0) {
        const defaultProd = products[0];
        if (!defaultProd || !defaultProd.tiers?.length) {
          setAlertMessage('No recent bill found in history to duplicate.');
          setTimeout(() => setAlertMessage(null), 3500);
          return;
        }
        const tier = defaultProd.tiers[0];
        const rate = invoiceType === 'PAKKA_GST' ? (defaultProd.taxable_rate_paise || tier.retail_price_paise) : (defaultProd.memo_rate_paise || tier.retail_price_paise);
        recentItems = [
          {
            productId: defaultProd.id,
            productName: defaultProd.name,
            sku: defaultProd.sku,
            hsnCode: defaultProd.hsn_code,
            uomId: tier.uom_id,
            uomCode: tier.uom_code,
            tierLevel: tier.tier_level,
            conversionMultiplier: tier.conversion_multiplier,
            quantity: 2,
            baseQuantityDeducted: 2,
            unitRatePaise: rate,
            discountType: 'PERCENT',
            discountValue: 0,
            discountPercent: 0,
            discountPaise: 0,
            taxablePaise: rate * 2,
            gstRate: defaultProd.gst_rate,
            ...(() => {
              const split = splitIntraStateGstPaise(rate * 2, defaultProd.gst_rate || 0);
              return {
                cgstPaise: split.cgstPaise,
                sgstPaise: split.sgstPaise,
                igstPaise: 0,
                totalPaise: rate * 2 + split.totalTaxPaise,
              };
            })(),
          }
        ];
        invDoc = 'Sample Bill';
      }

      setItems(recentItems);
      if (recentParty) {
        setSelectedParty(recentParty);
        setCustomerSearchQuery(recentParty.name);
        setTransporterName(recentParty.transport_name || recentParty.logistics_details?.transporter_name || '');
        setBookingStation(recentParty.booking_station || recentParty.logistics_details?.booking_station || '');
      }
      setInvoiceType(invType);
      generateNewInvoiceNumber(invType);
      setAlertMessage(`✓ Duplicated ${invDoc || 'bill'} into fresh draft. Press Ctrl+A to save.`);
      setTimeout(() => setAlertMessage(null), 4000);
    } catch (e) {
      console.warn('Bill duplication error:', e);
    }
  };

  const buildPrintData = (): BillPrintData => {
    const biz = getBusinessIdentity();
    const isTax = invoiceType === 'PAKKA_GST';
    const { whatsappNo, accountsEmail } = resolvePartyDispatchContacts(selectedParty);
    const partyPhoneCandidates = extractPartyPhoneNumbers(selectedParty);
    const allCustomerPhones = partyPhoneCandidates.map((c) => c.raw);
    const currentTimeLabel = new Date().toLocaleTimeString('en-IN', {
      hour: '2-digit',
      minute: '2-digit',
      hour12: true,
    });
    const englishAddress =
      selectedParty?.office_address ||
      selectedParty?.billing_address ||
      (selectedParty?.address_line1
        ? [selectedParty?.address_line1, selectedParty?.address_line2, selectedParty?.city, selectedParty?.state]
            .filter(Boolean)
            .join(', ')
        : selectedParty?.area_name);

    const effectiveTransportName = transporterName.trim() || undefined;
    const effectivePaidPaise = paymentMode === 'CREDIT' ? 0 : roundedTotalPaise;

    return {
      invoiceNumber,
      invoiceType,
      invoiceDate,
      invoiceTime: currentTimeLabel,
      storeName: activeStore.trade_name || activeStore.name || biz.tradeName || INITIAL_MOCK_STORE.name,
      storeAddress: activeStore.full_address || `${biz.address.line1}, ${biz.address.city}, ${biz.address.state} - ${biz.address.pincode}`,
      storePhone: activeStore.phone || biz.phone || INITIAL_MOCK_STORE.phone,
      storeGstin: isTax ? (activeStore.gstin || biz.gstin || INITIAL_MOCK_STORE.gstin) : undefined,
      customerName: selectedParty?.name || 'Cash Customer',
      customerLegalName: isTax ? selectedParty?.legal_name : undefined,
      customerPhone: whatsappNo || selectedParty?.phone,
      customerPhones: allCustomerPhones.length > 0 ? allCustomerPhones : undefined,
      customerWhatsapp: whatsappNo || undefined,
      customerEmail: accountsEmail || undefined,
      customerArea: selectedParty?.area_name || selectedParty?.district_name || undefined,
      customerGstin: isTax ? selectedParty?.gstin : undefined,
      customerAddress: englishAddress,
      customerShippingAddress: selectedParty?.shipping_address,
      customerState: selectedParty?.state || (selectedParty?.state_code === '27' ? 'Maharashtra' : selectedParty?.area_name || 'Maharashtra'),
      customerStateCode: selectedParty?.state_code || '27',
      placeOfSupply: isTax ? `${selectedParty?.state || 'Maharashtra'} (${selectedParty?.state_code || '27'})` : undefined,
      items: items.map((it, idx) => {
        const canon = canonicalBill.items[idx];
        return {
          name: it.productName,
          variantType: it.variantType,
          variantSize: it.variantSize || it.sizeName,
          uom: it.uomCode,
          qty: it.quantity,
          unitRatePaise: it.unitRatePaise,
          discountType: it.discountType,
          discountValue: it.discountValue,
          discountPaise: canon ? canon.discountPaise : it.discountPaise,
          taxablePaise: isTax ? (canon ? canon.taxableValuePaise : it.taxablePaise) : (canon ? canon.lineNetPaise : it.totalPaise),
          gstRate: isTax ? it.gstRate : 0,
          totalPaise: canon ? canon.totalPaise : it.totalPaise,
          hsn: isTax ? it.hsnCode : undefined,
        };
      }),
      subtotalPaise,
      discountPaise: totalDiscountPaise,
      invoiceDiscountPaise: billFinancials.invoiceDiscountPaise,
      additionalDiscountType: invoiceDiscountType === 'PERCENT' ? 'PERCENT' : 'FLAT',
      additionalDiscountValue: Number(invoiceDiscountValue) || 0,
      additionalDiscountPaise: billFinancials.invoiceDiscountPaise,
      totalSavingsPaise: billFinancials.totalSavingsPaise,
      packingChargesPaise: billFinancials.packingChargesPaise,
      freightChargesPaise: billFinancials.freightChargesPaise,
      transportChargesPaise: billFinancials.transportChargesPaise,
      taxablePaise: isTax ? billFinancials.effectiveTaxablePaise : 0,
      cgstPaise: isTax ? cgstPaise : 0,
      sgstPaise: isTax ? sgstPaise : 0,
      igstPaise: isTax ? igstPaise : 0,
      roundOffPaise: 0,
      totalPaise: roundedTotalPaise,
      paymentMode,
      paidPaise: effectivePaidPaise,
      balanceDuePaise,
      transporterName: effectiveTransportName,
      transportName: effectiveTransportName,
      lrNumber: lrNumber || undefined,
      vehicleNumber: vehicleNumber || undefined,
      dispatchMode: dispatchMode || undefined,
      packedBy: packedBy || operatorDisplayName || undefined,
      billToAddress: billToAddress.trim() || undefined,
      shipToAddress: shipToAddress.trim() || undefined,
      ewayBillNo: isTax ? ewayBillNo.trim() || undefined : undefined,
      freightGstPercent: isTax && applyFreightTransportGst ? Number(freightGstRate || 0) : 0,
      freightGstPaise: isTax ? billFinancials.freightGstPaise : 0,
      termsConditions: isTax ? termsConditions.trim() || undefined : undefined,
      showStampSignature: isTax ? showStampSignature : true,
      showBankDetails: isTax ? showBankDetails : false,
      customerPoNo: isTax ? customerPoNo.trim() || undefined : undefined,
      customerPoDate: isTax ? customerPoDate.trim() || undefined : undefined,
      profileConfig,
    };
  };

  const dispatchBillPrint = async (
    printData: BillPrintData,
    formatOverride?: PrintPaperFormat,
    forceBrowserFallback = false
  ) => {
    const res = await printVoucher(printData, {
      formatOverride,
      forceBrowserFallback,
    });
    if (res.ok) {
      setFailedPrintFallback(null);
      setAlertMessage(res.usedFallback ? `⚠️ ${res.message}` : res.message);
      setTimeout(() => setAlertMessage(null), res.usedFallback ? 5500 : 3500);
      return true;
    }
    setFailedPrintFallback({
      data: printData,
      format: res.format,
      message: res.message || res.error || 'Printer could not complete job.',
    });
    return false;
  };

  const handlePrintKaccha = async () => {
    if (!canThermalPrint) {
      setAlertMessage('⚠️ Thermal ESC/POS printing is disabled for this company. Use A4/A5 PDF printing instead.');
      setTimeout(() => setAlertMessage(null), 3500);
      return;
    }
    if (items.length === 0) {
      setAlertMessage('Please add at least one item before printing.');
      setTimeout(() => setAlertMessage(null), 3500);
      return;
    }
    const cfg = loadWorkstationPrinterConfig();
    const thermalFormat: PrintPaperFormat =
      cfg.estimateMemoFormat === 'THERMAL_58MM' ? 'THERMAL_58MM' : 'THERMAL_80MM';
    const printData = buildPrintData();
    const ok = await dispatchBillPrint(printData, thermalFormat);
    if (!ok) {
      setActivePrintData(printData);
      setShowKacchaModal(true);
    }
  };

  const handleOpenQuickCreateCustomer = (initialName: string = '') => {
    setShowCustomerDropdown(false);
    const trimmed = (initialName || '').trim();
    const isExistingOrDefault =
      /^counter\s+cash(\s+customer)?$/i.test(trimmed) ||
      (selectedParty?.name && trimmed.toLowerCase() === selectedParty.name.trim().toLowerCase());
    setQuickCreateCustomerName(isExistingOrDefault ? '' : trimmed);
    setShowQuickCreateCustomerModal(true);
  };

  const validateBeforeBillAction = useCallback(
    (onAuthorized: () => void) => {
      if (!selectedParty) {
        setAlertMessage('Please select a party before saving.');
        setTimeout(() => setAlertMessage(null), 3500);
        refCustomer.current?.focus();
        return;
      }
      if (selectedParty?.is_blacklisted) {
        setAlertMessage(`⛔ Invoicing Blocked: Customer "${selectedParty.name}" is BLACKLISTED.`);
        setTimeout(() => setAlertMessage(null), 5000);
        return;
      }
      if (selectedParty?.credit_hold && paymentMode === 'CREDIT') {
        if (!hasPermission('can_override_credit_lock')) {
          setPendingPinAction({
            reason: `Credit Lock Override: Customer "${selectedParty.name}" is on CREDIT HOLD.`,
            actionType: 'CREDIT_LOCK_OVERRIDE',
            referenceId: selectedParty.id,
            callback: onAuthorized,
          });
          setShowOwnerPinModal(true);
          return;
        }
      }
      if (isReadOnlyLicense) {
        setAlertMessage('⚠️ Organization license is suspended/restricted. Operating in Read-Only Mode.');
        setTimeout(() => setAlertMessage(null), 4000);
        return;
      }
      if (invoiceType === 'PAKKA_GST' && !canUseTaxInvoiceFeature) {
        setAlertMessage('⚠️ Tax Invoice (F2 / PAKKA_GST) module is disabled for this company by Platform Admin.');
        setTimeout(() => setAlertMessage(null), 4000);
        return;
      }
      if (invoiceType === 'KACCHA_ESTIMATE' && !canUseEstimateMemoFeature) {
        setAlertMessage('⚠️ Estimate Memo module is disabled for this company by Platform Admin.');
        setTimeout(() => setAlertMessage(null), 4000);
        return;
      }
      if (!canCreateCurrentVoucher) {
        setAlertMessage(
          invoiceType === 'PAKKA_GST' && !canIssueTaxInvoice
            ? '⚠️ Your role cannot issue Tax Invoices. Switch to Estimate Memo or request permissions.'
            : '⚠️ Your role does not have permission to create vouchers.'
        );
        setTimeout(() => setAlertMessage(null), 4000);
        return;
      }
      const committedItems = filterCommittedInvoiceItems(items);
      if (committedItems.length === 0) {
        setAlertMessage('Add at least one item before saving.');
        setTimeout(() => setAlertMessage(null), 3500);
        refSearch.current?.focus();
        return;
      }
      onAuthorized();
    },
    [
      selectedParty,
      paymentMode,
      hasPermission,
      isReadOnlyLicense,
      invoiceType,
      canUseTaxInvoiceFeature,
      canUseEstimateMemoFeature,
      canCreateCurrentVoucher,
      canIssueTaxInvoice,
      items,
    ]
  );

  const handleOpenPreview = () => {
    const committedItems = filterCommittedInvoiceItems(items);
    if (committedItems.length === 0) {
      setAlertMessage('Please add at least one item before previewing.');
      setTimeout(() => setAlertMessage(null), 3500);
      refSearch.current?.focus();
      return;
    }
    setActivePrintData(isSavedOnScreen && lastSavedBillData ? lastSavedBillData : null);
    setShowPakkaModal(true);
  };

  const handleOpenCheckout = () => {
    validateBeforeBillAction(() => {
      const printData = buildPrintData();
      setActivePrintData(printData);
      setShowCheckoutModal(true);
    });
  };

  useEffect(() => {
    if (!invoiceDiscountValue || invoiceDiscountValue <= 0) {
      setDiscountPercentText('');
      setDiscountRupeesText('');
      return;
    }
    if (invoiceDiscountType === 'PERCENT') {
      const pctStr = new Decimal(invoiceDiscountValue).toDecimalPlaces(2, Decimal.ROUND_HALF_UP).toString();
      const rsStr =
        itemsNetSubtotalPaise > 0
          ? new Decimal(itemsNetSubtotalPaise)
              .mul(invoiceDiscountValue)
              .div(10000)
              .toDecimalPlaces(2, Decimal.ROUND_HALF_UP)
              .toFixed(2)
          : '';
      setDiscountPercentText(pctStr);
      setDiscountRupeesText(rsStr);
    } else {
      const rsStr = new Decimal(invoiceDiscountValue).toDecimalPlaces(2, Decimal.ROUND_HALF_UP).toString();
      const pctStr =
        itemsNetSubtotalPaise > 0
          ? new Decimal(invoiceDiscountValue)
              .mul(10000)
              .div(itemsNetSubtotalPaise)
              .toDecimalPlaces(2, Decimal.ROUND_HALF_UP)
              .toString()
          : '';
      setDiscountRupeesText(rsStr);
      setDiscountPercentText(pctStr);
    }
  }, [invoiceDiscountType, invoiceDiscountValue, itemsNetSubtotalPaise]);

  const handleDiscountPercentChange = (raw: string) => {
    setDiscountPercentText(raw);
    const trimmed = raw.trim();
    if (!trimmed) {
      setInvoiceDiscountType('PERCENT');
      setInvoiceDiscountValue(0);
      setDiscountRupeesText('');
      return;
    }
    try {
      const dec = new Decimal(trimmed);
      const clamped = Decimal.max(0, Decimal.min(100, dec)).toDecimalPlaces(4, Decimal.ROUND_HALF_UP);
      const pctNum = clamped.toNumber();
      setInvoiceDiscountType('PERCENT');
      setInvoiceDiscountValue(pctNum);
      if (itemsNetSubtotalPaise > 0 && pctNum > 0) {
        setDiscountRupeesText(
          new Decimal(itemsNetSubtotalPaise)
            .mul(clamped)
            .div(10000)
            .toDecimalPlaces(2, Decimal.ROUND_HALF_UP)
            .toFixed(2)
        );
      } else {
        setDiscountRupeesText('');
      }
    } catch {
      // Ignore intermediate invalid keystroke
    }
  };

  const handleDiscountRupeesChange = (raw: string) => {
    setDiscountRupeesText(raw);
    const trimmed = raw.trim();
    if (!trimmed) {
      setInvoiceDiscountType('FLAT_RUPEES');
      setInvoiceDiscountValue(0);
      setDiscountPercentText('');
      return;
    }
    try {
      const dec = new Decimal(trimmed);
      const clamped = Decimal.max(0, dec).toDecimalPlaces(2, Decimal.ROUND_HALF_UP);
      const rsNum = clamped.toNumber();
      setInvoiceDiscountType('FLAT_RUPEES');
      setInvoiceDiscountValue(rsNum);
      if (itemsNetSubtotalPaise > 0 && rsNum > 0) {
        setDiscountPercentText(
          clamped.mul(10000).div(itemsNetSubtotalPaise).toDecimalPlaces(2, Decimal.ROUND_HALF_UP).toString()
        );
      } else {
        setDiscountPercentText('');
      }
    } catch {
      // Ignore intermediate invalid keystroke
    }
  };

  const handleDownloadDirectPdf = () => {
    const targetBill =
      (isSavedOnScreen || items.length === 0) && lastSavedBillData
        ? lastSavedBillData
        : items.length > 0
          ? buildPrintData()
          : null;
    if (!targetBill) {
      setAlertMessage('Add at least one item before downloading PDF.');
      setTimeout(() => setAlertMessage(null), 3500);
      refSearch.current?.focus();
      return;
    }
    const pdfFormat = targetBill.invoiceType === 'PAKKA_GST' ? 'A4' : 'MEMO_100x148';
    const blob = generateInvoicePdfBlob(targetBill, activeStore, selectedParty, pdfFormat);
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    const prefix = targetBill.invoiceType === 'PAKKA_GST' ? 'TaxInvoice' : 'EstimateMemo';
    const safeNo = String(targetBill.invoiceNumber || 'Document').replace(/[^A-Za-z0-9_-]/g, '_');
    a.download = `${prefix}_${safeNo}.pdf`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 10_000);
    setAlertMessage(`✓ Downloaded ${prefix}_${safeNo}.pdf`);
    setTimeout(() => setAlertMessage(null), 3000);
  };

  const handlePrintCurrentAction = () => {
    const cfg = loadWorkstationPrinterConfig();
    const targetFormat: PrintPaperFormat =
      invoiceType === 'PAKKA_GST' ? cfg.taxInvoiceFormat : cfg.estimateMemoFormat;
    if ((isSavedOnScreen || items.length === 0) && lastSavedBillData) {
      void dispatchBillPrint(lastSavedBillData, targetFormat, true);
      return;
    }
    validateBeforeBillAction(() => {
      const autoPaid = paymentMode === 'CREDIT' ? 0 : roundedTotalPaise;
      void handleConfirmAndPrint(paymentMode, autoPaid, targetFormat);
    });
  };

  const handleModifyAction = () => {
    if (editingInvoiceId) {
      if (editingInvoiceIsConverted) {
        setAlertMessage('Converted Estimate Memos are read-only.');
        setTimeout(() => setAlertMessage(null), 4000);
        return;
      }
      if (
        invoiceType === 'KACCHA_ESTIMATE' &&
        (!modifyPinUnlock || modifyPinUnlock.invoiceId !== editingInvoiceId)
      ) {
        setPendingUpdateAfterPin(null);
        setPendingModifyPinOpen(true);
        return;
      }
      setIsSavedOnScreen(false);
      if (items.length > 0) {
        focusGridCell(0, 'qty');
      } else {
        refSearch.current?.focus();
      }
      setAlertMessage(`Editing ${invoiceType === 'PAKKA_GST' ? 'Tax Invoice' : 'Estimate Memo'} #${invoiceNumber}`);
      setTimeout(() => setAlertMessage(null), 3000);
      return;
    }
    setShowBillSearchModal(true);
  };

  const handleOpenSelectedPartyLedger = () => {
    const path =
      !isCounterCashParty && selectedParty?.id
        ? `/ledgers/customer?party=${encodeURIComponent(selectedParty.id)}`
        : '/ledgers/customer';
    router.push(path);
  };

  const handleSaveOnly = () => {
    if (isSavedOnScreen) {
      setAlertMessage('Already saved. Edit any field to update, or click New for a fresh bill.');
      setTimeout(() => setAlertMessage(null), 3500);
      return;
    }
    validateBeforeBillAction(() => {
      const cfg = loadWorkstationPrinterConfig();
      const defaultTarget: PrintPaperFormat =
        invoiceType === 'PAKKA_GST' ? cfg.taxInvoiceFormat : cfg.estimateMemoFormat;
      const autoPaid = paymentMode === 'CREDIT' ? 0 : roundedTotalPaise;
      void handleConfirmAndPrint(paymentMode, autoPaid, defaultTarget, {
        skipPrint: true,
        openPreviewAfterSave: true,
      });
    });
  };
  handleSaveOnlyRef.current = handleSaveOnly;

  const handleConfirmAndPrint = async (
    mode: 'CASH' | 'UPI' | 'CREDIT' | 'BANK_TRANSFER',
    tenderedPaise: number,
    target: PrintPaperFormat,
    options?: {
      skipPrint?: boolean;
      openPreviewAfterSave?: boolean;
      modifyUnlockOverride?: { invoiceId: string; rawPin: string; pinHash: string };
    }
  ) => {
    if (isSubmittingCheckoutRef.current) return;
    isSubmittingCheckoutRef.current = true;
    try {
      if (isSavedOnScreen) {
        setAlertMessage('Already saved. Edit any field to update, or click New for a fresh bill.');
        setTimeout(() => setAlertMessage(null), 3500);
        return;
      }
      if (isReadOnlyLicense) {
        setAlertMessage('⚠️ Organization license is suspended/expired. Operating in Read-Only Mode.');
        setTimeout(() => setAlertMessage(null), 4000);
        return;
      }
      const committedItems = repairCartLineItems(items, products, false);
      if (committedItems.length === 0) {
        setAlertMessage('Add at least one item before saving.');
        setTimeout(() => setAlertMessage(null), 3500);
        refSearch.current?.focus();
        return;
      }
      setPaymentMode(mode);

    const isTax = invoiceType === 'PAKKA_GST';
    const canonicalCommitted = calculateCanonicalInvoice({
      documentType: invoiceType,
      items: committedItems.map((it) => ({
        productId: it.productId,
        sizeId: it.sizeId,
        variantId: it.variantId,
        productName: it.productName,
        sku: it.sku,
        hsnCode: it.hsnCode,
        uomId: it.uomId,
        uomCode: it.uomCode,
        quantity: it.quantity,
        unitRatePaise: it.unitRatePaise,
        discountType: it.discountType,
        discountValue: it.discountValue,
        gstRate: isTax ? (it.gstRate || 0) : 0,
        isRateManuallyEdited: it.isRateManuallyEdited,
      })),
      overallDiscountType: invoiceDiscountType,
      overallDiscountValue: Number(invoiceDiscountValue) || 0,
      packingChargesPaise: toPaise(packingChargesRupees),
      freightChargesPaise: toPaise(freightChargesRupees),
      freightGstRate: isTax && applyFreightTransportGst ? Number(freightGstRate || 0) : 0,
      transportChargesPaise: toPaise(transportChargesRupees),
      transportGstRate: isTax && applyFreightTransportGst ? Number(transportGstRate || 0) : 0,
      applyFreightTransportGst: isTax && applyFreightTransportGst,
      isInterState: Boolean(selectedParty?.state_code && selectedParty.state_code !== (activeStore?.state_code || INITIAL_MOCK_STORE.state_code)),
    });
    const commitTotalPaise = canonicalCommitted.roundedTotalPaise;
    const isNamedParty = !isCounterCashParty;

    // Resolve genuine store-scoped Counter Cash UUID before queuing / calling RPC
    let effectiveParty = selectedParty || resolvedCounterCashParty;
    if (
      effectiveParty.id === 'f0000000-0000-0000-0000-000000000003' &&
      activeStoreId !== INITIAL_MOCK_STORE.id
    ) {
      if (resolvedCounterCashParty.id !== 'f0000000-0000-0000-0000-000000000003') {
        effectiveParty = resolvedCounterCashParty;
      } else {
        const fetchedCashId = await resolveStoreCounterCashPartyId(activeStoreId);
        if (fetchedCashId) {
          effectiveParty = { ...resolvedCounterCashParty, id: fetchedCashId, store_id: activeStoreId };
          setSelectedParty(effectiveParty);
        } else {
          setAlertMessage(
            '⛔ Counter Cash Customer is not initialized for this store yet. Select a customer or refresh first.'
          );
          setTimeout(() => setAlertMessage(null), 5500);
          return;
        }
      }
    }

    // Exact tendered cash handed over
    const rawTendered = mode === 'CREDIT' ? 0 : (Number(tenderedPaise) || 0);
    const actualTendered = Math.max(0, rawTendered);

    // Strict payment math:
    // 1. CREDIT: always paid = 0, balance = roundedTotalPaise, UNPAID
    // 2. CASH on named party with 0 / blank tendered: default to paid = 0, UNPAID
    // 3. CASH / UPI / BANK with tendered: clamped to Math.min(actualTendered, roundedTotalPaise)
    // 4. CASH on walk-in counter customer with 0 entered: default to full payment (exact cash)
    let actualPaidPaise = 0;
    if (mode === 'CREDIT') {
      actualPaidPaise = 0;
    } else if (mode === 'CASH') {
      if (actualTendered > 0) {
        actualPaidPaise = Math.min(actualTendered, commitTotalPaise);
      } else if (isNamedParty) {
        actualPaidPaise = 0; // Blank / 0 on named account saves as UNPAID credit bill
      } else {
        actualPaidPaise = commitTotalPaise; // Walk-in counter cash customer
      }
    } else {
      // UPI / BANK_TRANSFER
      actualPaidPaise = actualTendered > 0 ? Math.min(actualTendered, commitTotalPaise) : commitTotalPaise;
    }

    // Clamp paid_amount_paise so it can NEVER exceed commitTotalPaise
    actualPaidPaise = Math.min(Math.max(0, actualPaidPaise), commitTotalPaise);
    const actualBalPaise = Math.max(0, commitTotalPaise - actualPaidPaise);
    const actualStatus: 'PAID' | 'PARTIAL' | 'UNPAID' = 
      actualBalPaise === 0 ? 'PAID' : actualPaidPaise > 0 ? 'PARTIAL' : 'UNPAID';
    const changePaise = mode === 'CREDIT' ? 0 : Math.max(0, actualTendered - commitTotalPaise);

    // Create atomic invoice payload with stable idempotency keys & client preview reference
    const idempotencyKey = generateUUID();
    const rawPayload = {
      idempotency_key: idempotencyKey,
      client_bill_id: idempotencyKey,
      client_ref: invoiceNumber,
      store_id: activeStore.id || INITIAL_MOCK_STORE.id,
      party_id: effectiveParty.id,
      party_name: effectiveParty.name,
      party_phone: effectiveParty.phone || null,
      party_code: effectiveParty.code || null,
      customer_name: effectiveParty.name,
      invoice_type: invoiceType,
      pos_mode: posMode,
      invoice_number: invoiceNumber,
      invoice_date: invoiceDate,
      payment_mode: mode,
      subtotal_paise: canonicalCommitted.grossItemsSubtotalPaise,
      taxable_paise: isTax ? canonicalCommitted.taxableValuePaise : 0,
      taxable_value_paise: isTax ? canonicalCommitted.taxableValuePaise : 0,
      cgst_paise: isTax ? canonicalCommitted.cgstPaise : 0,
      sgst_paise: isTax ? canonicalCommitted.sgstPaise : 0,
      igst_paise: isTax ? canonicalCommitted.igstPaise : 0,
      round_off_paise: 0,
      total_paise: commitTotalPaise,
      grand_total_paise: commitTotalPaise,
      amount_received_paise: actualPaidPaise,
      paid_amount_paise: actualPaidPaise,
      paid_paise: actualPaidPaise,
      balance_amount_paise: actualBalPaise,
      balance_due_paise: actualBalPaise,
      payment_status: actualStatus,
      cash_tendered_paise: mode === 'CREDIT' ? 0 : (actualTendered || actualPaidPaise),
      change_returned_paise: changePaise,
      additional_discount_type: invoiceDiscountType === 'PERCENT' ? 'PERCENT' : 'FLAT',
      additional_discount_value: Number(invoiceDiscountValue) || 0,
      additional_discount_paise: canonicalCommitted.overallDiscountPaise,
      invoice_discount_type: invoiceDiscountType,
      invoice_discount_value: Number(invoiceDiscountValue) || 0,
      bill_to_address: isTax ? billToAddress.trim() || null : null,
      ship_to_address: isTax ? shipToAddress.trim() || null : null,
      eway_bill_no: isTax ? ewayBillNo.trim() || null : null,
      freight_gst_percent: isTax && applyFreightTransportGst ? Number(freightGstRate || 0) : 0,
      terms_conditions: isTax ? termsConditions.trim() || null : null,
      show_stamp_signature: isTax ? showStampSignature : true,
      show_bank_details: isTax ? showBankDetails : false,
      customer_po_no: isTax ? customerPoNo.trim() || null : null,
      customer_po_date: isTax ? customerPoDate.trim() || null : null,
      source_b2b_document_id: isTax ? sourceB2bDocumentId : null,
      invoice_discount_paise: canonicalCommitted.overallDiscountPaise,
      packing_charges_paise: canonicalCommitted.packingChargesPaise,
      packing_gst_rate: 0,
      freight_charges_paise: canonicalCommitted.freightChargesPaise,
      freight_gst_rate: isTax && applyFreightTransportGst ? Number(freightGstRate || 0) : 0,
      freight_gst_paise: isTax ? Number(canonicalCommitted.freightGstPaise || 0) : 0,
      freight_tax_paise: isTax ? Number(canonicalCommitted.freightGstPaise || 0) : 0,
      transport_charges_paise: canonicalCommitted.transportChargesPaise,
      transport_gst_rate: isTax && applyFreightTransportGst ? Number(transportGstRate || 0) : 0,
      transport_gst_paise: isTax ? Number(canonicalCommitted.transportGstPaise || 0) : 0,
      transport_tax_paise: isTax ? Number(canonicalCommitted.transportGstPaise || 0) : 0,
      transporter_name: transporterName.trim() || null,
      transport_name: transporterName.trim() || null,
      lr_number: lrNumber || null,
      vehicle_number: vehicleNumber || null,
      dispatch_mode: dispatchMode || 'ROAD',
      packed_by: packedBy || operatorDisplayName || null,
      notes: billRemarks.trim(),
      sales_order_id: salesOrderId || null,
      created_by: operatorDisplayName || 'Staff',
      salesman_id: activeStaff?.id || null,
      salesperson_id: selectedParty?.salesperson_id || selectedParty?.default_salesman_id || null,
      salesperson_name: selectedParty?.salesperson_name || null,
      items: committedItems.map((it, idx) => {
        const canonItem = canonicalCommitted.items[idx];
        // Resolve genuine Supabase PostgreSQL UUIDs for products & canonical product_variants
        const baseName = (it.productName || '').split(' — ')[0].trim().toLowerCase();
        const matchedCatalogProd =
          products.find((p) => p.id === it.productId && isValidUUID(p.id)) ||
          products.find(
            (p) =>
              isValidUUID(p.id) &&
              ((it.itemCode && (p.item_code === it.itemCode || p.sku === it.itemCode)) ||
                (it.sku && (p.item_code === it.sku || p.sku === it.sku)) ||
                (it.productId && (p.item_code === it.productId || p.sku === it.productId)) ||
                (baseName.length > 0 && p.name.trim().toLowerCase() === baseName))
          ) ||
          products.find(
            (p) =>
              p.id === it.productId ||
              (it.itemCode && (p.item_code === it.itemCode || p.sku === it.itemCode)) ||
              (it.sku && (p.item_code === it.sku || p.sku === it.sku)) ||
              (baseName.length > 0 && p.name.trim().toLowerCase() === baseName)
          );

        let resolvedProductId = isValidUUID(it.productId)
          ? it.productId
          : matchedCatalogProd && isValidUUID(matchedCatalogProd.id)
          ? matchedCatalogProd.id
          : '';

        if (!resolvedProductId) {
          resolvedProductId = generateUUID();
          if (matchedCatalogProd) {
            const repairedProd = { ...matchedCatalogProd, id: resolvedProductId };
            void cacheProducts([repairedProd], { storeId: activeStore?.id, syncRemote: false });
          }
        }

        const resolvedVariant =
          matchedCatalogProd?.variants?.find((v) => v.id === (it.variantId || it.sizeId) && isValidUUID(v.id)) ||
          (it.variantCode
            ? matchedCatalogProd?.variants?.find(
                (v) => (v.variant_code === it.variantCode || v.sku === it.variantCode) && isValidUUID(v.id)
              )
            : undefined);

        const resolvedVariantId = isValidUUID(it.variantId)
          ? it.variantId!
          : resolvedVariant?.id && isValidUUID(resolvedVariant.id)
          ? resolvedVariant.id
          : null;

        return {
          product_id: resolvedProductId,
          variant_id: resolvedVariantId,
          size_id: null,
          item_code: it.itemCode || matchedCatalogProd?.item_code || matchedCatalogProd?.sku || null,
          variant_code: it.variantCode || resolvedVariant?.variant_code || null,
          product_name: it.productName,
          description: it.productName,
          sku: it.sku || it.variantCode || it.itemCode || null,
          hsn_code: it.hsnCode || null,
          uom_id: isValidUUID(it.uomId) ? it.uomId : getUomIdByCode(it.uomCode),
          tier_level: it.tierLevel,
          conversion_multiplier: it.conversionMultiplier,
          quantity_billed: it.quantity,
          unit_rate_paise: it.unitRatePaise,
          discount_type: it.discountType || 'PERCENT',
          discount_value: it.discountValue || 0,
          discount_percent: it.discountPercent || 0,
          discount_amount_paise: canonItem ? canonItem.discountPaise : (it.discountPaise || 0),
          discount_paise: canonItem ? canonItem.discountPaise : (it.discountPaise || 0),
          taxable_value_paise: isTax
            ? (canonItem ? canonItem.taxableValuePaise : it.taxablePaise)
            : (canonItem ? canonItem.lineNetPaise : it.totalPaise),
          gst_rate: isTax ? it.gstRate : 0,
          cgst_paise: isTax ? (canonItem ? canonItem.cgstPaise : it.cgstPaise) : 0,
          sgst_paise: isTax ? (canonItem ? canonItem.sgstPaise : it.sgstPaise) : 0,
          igst_paise: isTax ? (canonItem ? canonItem.igstPaise : it.igstPaise) : 0,
          total_item_paise: canonItem ? canonItem.totalPaise : it.totalPaise,
        };
      }),
    };

    const payload = sanitizeInvoiceSyncPayload(
      rawPayload,
      activeStore.id || INITIAL_MOCK_STORE.id
    );

    // Pre-flight Zod validation before queuing / calling create_invoice_atomic RPC
    const parsedInvoice = invoicePayloadSchema.safeParse(payload);
    if (!parsedInvoice.success) {
      setAlertMessage(`⛔ ${formatZodError(parsedInvoice.error, payload)}`);
      setTimeout(() => setAlertMessage(null), 7000);
      return;
    }

    // Pre-submit FK safety guard: never submit an invoice referencing a locally queued/unsynced Party or Item
    const referencedProductIds = Array.from(
      new Set(
        (payload.items || [])
          .map((it: any) => it.product_id)
          .filter((id: string) => isValidUUID(id))
      )
    );
    const referencedVariantIds = Array.from(
      new Set(
        (payload.items || [])
          .map((it: any) => it.variant_id || it.size_id)
          .filter((id: string | null) => Boolean(id && isValidUUID(id)))
      )
    ) as string[];

    const isOnline = typeof navigator !== 'undefined' && navigator.onLine && isSupabaseConfigured();

    // If editing an existing saved bill on server, invoke update_invoice_atomic instead of creating a duplicate
    if (editingInvoiceId) {
      if (editingInvoiceIsConverted) {
        setShowCheckoutModal(false);
        setAlertMessage('Cannot modify an Estimate Memo that has already been converted to a Tax Invoice.');
        setTimeout(() => setAlertMessage(null), 5000);
        return;
      }

      const activeUnlock =
        options?.modifyUnlockOverride && options.modifyUnlockOverride.invoiceId === editingInvoiceId
          ? options.modifyUnlockOverride
          : modifyPinUnlock && modifyPinUnlock.invoiceId === editingInvoiceId
            ? modifyPinUnlock
            : null;

      if (!isTax && !activeUnlock) {
        setShowCheckoutModal(false);
        setPendingUpdateAfterPin({ mode, tenderedPaise, target, options });
        setPendingModifyPinOpen(true);
        return;
      }

      if (!isOnline || !supabase) {
        if (isTax) {
          setShowCheckoutModal(false);
          setAlertMessage('Internet connection required to update an already-saved Tax Invoice.');
          setTimeout(() => setAlertMessage(null), 5000);
          return;
        }

        const offlineUpdatePayload = sanitizeInvoiceSyncPayload(
          {
            ...payload,
            invoice_id: editingInvoiceId,
            id: editingInvoiceId,
          },
          payload.store_id
        );
        await applyOfflineMemoUpdate({
          storeId: payload.store_id,
          invoiceId: editingInvoiceId,
          payload: offlineUpdatePayload,
          modifyPinHash: activeUnlock!.pinHash,
        });

        await syncAccountingState(queryClient, payload.store_id, {
          partyId: payload.party_id,
          scope: 'INVOICE_SAVED',
        });

        const printData: BillPrintData = {
          ...buildPrintData(),
          invoiceNumber,
          totalPaise: commitTotalPaise,
          paidPaise: actualPaidPaise,
          balanceDuePaise: Math.max(0, commitTotalPaise - actualPaidPaise),
        };
        await clearActiveBillingDraft();

        justHydratedSavedRef.current = true;
        setSavedCycleTick((t) => t + 1);
        setModifyPinUnlock(null);
        setPendingUpdateAfterPin(null);
        setIsSavedOnScreen(true);
        setActivePrintData(printData);
        setLastSavedBillData(printData);
        setLastSavedBillMeta({
          partyId: effectiveParty.id,
          invoiceId: editingInvoiceId,
        });
        setShowCheckoutModal(false);
        setShowRestoredDraftBanner(false);
        setAlertMessage(`✓ Updated Estimate Memo #${invoiceNumber} (queued for sync)`);
        setTimeout(() => setAlertMessage(null), 4000);

        if (options?.openPreviewAfterSave) {
          setActivePrintData(printData);
          setShowPakkaModal(true);
        }

        if (!options?.skipPrint) {
          const printed = await dispatchBillPrint(printData, target);
          if (!printed && (target === 'THERMAL_80MM' || target === 'THERMAL_58MM')) {
            setShowKacchaModal(true);
          }
        }
        return;
      }

      const updatePayload: Record<string, any> = sanitizeInvoiceSyncPayload(
        {
          ...payload,
          invoice_id: editingInvoiceId,
          id: editingInvoiceId,
        },
        payload.store_id
      );
      if (!isTax && activeUnlock) {
        updatePayload.modify_pin = activeUnlock.rawPin;
        updatePayload.modify_pin_hash = activeUnlock.pinHash;
      }
      const { data: updData, error: updErr } = await supabase.rpc('update_invoice_atomic', {
        p_payload: updatePayload,
      });
      if (updErr) {
        logMasSyncError('invoice_update', invoiceNumber, updErr);
        setShowCheckoutModal(false);
        setAlertMessage(`⛔ ${formatUserError(updErr).message}`);
        setTimeout(() => setAlertMessage(null), 7000);
        return;
      }
      if (updData && typeof updData === 'object' && 'success' in updData && !(updData as any).success) {
        setShowCheckoutModal(false);
        setAlertMessage(`⛔ ${(updData as any).message || 'Failed to update saved bill.'}`);
        setTimeout(() => setAlertMessage(null), 6500);
        return;
      }

      const updNumber = (updData as any)?.invoice_number || invoiceNumber;
      const updTotalPaise = Number((updData as any)?.total_paise ?? commitTotalPaise);
      const updPaidPaise = Number((updData as any)?.paid_amount_paise ?? actualPaidPaise);
      const updBalPaise = Number((updData as any)?.balance_amount_paise ?? Math.max(0, updTotalPaise - updPaidPaise));

      await syncAccountingState(queryClient, payload.store_id, {
        partyId: payload.party_id,
        scope: 'INVOICE_SAVED',
      });

      const printData: BillPrintData = {
        ...buildPrintData(),
        invoiceNumber: updNumber,
        totalPaise: updTotalPaise,
        paidPaise: updPaidPaise,
        balanceDuePaise: updBalPaise,
      };
      await clearActiveBillingDraft();

      justHydratedSavedRef.current = true;
      setSavedCycleTick((t) => t + 1);
      setModifyPinUnlock(null);
      setPendingUpdateAfterPin(null);
      setInvoiceNumber(updNumber);
      setIsSavedOnScreen(true);
      setActivePrintData(printData);
      setLastSavedBillData(printData);
      setLastSavedBillMeta({
        partyId: effectiveParty.id,
        invoiceId: editingInvoiceId,
      });
      setShowCheckoutModal(false);
      setShowRestoredDraftBanner(false);
      setAlertMessage(`✓ Updated ${isTax ? 'Tax Invoice' : 'Estimate Memo'} #${updNumber}`);
      setTimeout(() => setAlertMessage(null), 4000);

      if (options?.openPreviewAfterSave) {
        setActivePrintData(printData);
        setShowPakkaModal(true);
      }

      if (!options?.skipPrint) {
        const printed = await dispatchBillPrint(printData, target);
        if (!printed && (target === 'THERMAL_80MM' || target === 'THERMAL_58MM')) {
          setShowKacchaModal(true);
        }
      }
      return;
    }

    let fkCheck = await isEntityQueuedInSyncQueue(payload.store_id, {
      partyId: isValidUUID(payload.party_id) ? payload.party_id : undefined,
      productIds: referencedProductIds,
      variantIds: referencedVariantIds,
    });

    if (fkCheck.blocked && isOnline) {
      await flushPendingSyncQueue(payload.store_id, { silentOfflineToast: true });
      fkCheck = await isEntityQueuedInSyncQueue(payload.store_id, {
        partyId: isValidUUID(payload.party_id) ? payload.party_id : undefined,
        productIds: referencedProductIds,
        variantIds: referencedVariantIds,
      });
    }

    if (fkCheck.hasFailed || (isOnline && fkCheck.blocked)) {
      setShowCheckoutModal(false);
      setAlertMessage(
        fkCheck.hasFailed
          ? 'A newly added customer or item on this bill failed to sync. Resolve the sync error in the top Sync menu before saving.'
          : 'This new customer or item is still waiting to sync. Reconnect and click Sync Now before saving the invoice.'
      );
      setTimeout(() => setAlertMessage(null), 8000);
      return;
    }

    if (!isOnline && !String(payload.invoice_number || '').startsWith('OFFLINE-')) {
      const offlineRef = await generateNextOfflineInvoiceNumber(payload.store_id, payload.invoice_type);
      payload.invoice_number = offlineRef;
      payload.client_ref = offlineRef;
    }

    // Queue in offline store (works offline; defer autoSync when online so immediate await below runs cleanly)
    const queuedLocalId = await queueOfflineInvoice(payload, !isOnline);

    // If online, immediately sync to Supabase so it surfaces in Master Register, Daily Pulse and Customer Ledger
    let finalSyncedNumber = payload.invoice_number;
    let finalSyncedInvoiceId: string | null = null;
    if (isOnline) {
      try {
        const syncResult = await syncPendingInvoices(true, payload.store_id);
        if (syncResult.failed > 0 && syncResult.errors?.length > 0) {
          const errMsg = syncResult.errors[0];
          const cleanErrMsg = formatUserError(errMsg).message;
          if (isPermanentSyncRejection(errMsg)) {
            // Do not pollute /invoices or IndexedDB with rejected validation/security errors while online
            await discardOfflineInvoice(queuedLocalId);
            setShowCheckoutModal(false);
            setAlertMessage(`⛔ ${cleanErrMsg}`);
            setTimeout(() => setAlertMessage(null), 6500);
            return;
          }
          console.warn('Sync pending warning:', syncResult);
          setAlertMessage(`⚠️ Bill saved locally, but cloud sync failed: ${cleanErrMsg}`);
          setTimeout(() => setAlertMessage(null), 6000);
        } else if (syncResult.synced > 0) {
          const matchedSynced = syncResult.syncedInvoices?.[0];
          finalSyncedNumber = matchedSynced?.server_invoice_number || payload.invoice_number;
          if (matchedSynced?.invoice_id && isValidUUID(matchedSynced.invoice_id)) {
            finalSyncedInvoiceId = matchedSynced.invoice_id;
          } else if (supabase && payload.idempotency_key) {
            const { data: lookupInv } = await supabase
              .from('invoices')
              .select('id')
              .eq('store_id', payload.store_id)
              .eq('idempotency_key', payload.idempotency_key)
              .maybeSingle();
            if (lookupInv?.id && isValidUUID(lookupInv.id)) {
              finalSyncedInvoiceId = lookupInv.id;
            }
          }
          await syncAccountingState(queryClient, payload.store_id, {
            partyId: payload.party_id,
            scope: 'INVOICE_SAVED',
          });
          setAlertMessage(`✓ Bill saved and synced to cloud (${finalSyncedNumber})`);
          setTimeout(() => setAlertMessage(null), 4000);
        }
      } catch (syncErr: any) {
        logMasSyncError('invoice', payload.invoice_number || queuedLocalId, syncErr);
        const errMsg = syncErr?.message || String(syncErr);
        const cleanErrMsg = formatUserError(syncErr).message;
        if (isPermanentSyncRejection(errMsg)) {
          await discardOfflineInvoice(queuedLocalId);
          setShowCheckoutModal(false);
          setAlertMessage(`⛔ ${cleanErrMsg}`);
          setTimeout(() => setAlertMessage(null), 6500);
          return;
        }
        console.warn('Immediate sync error caught:', syncErr);
        setAlertMessage(`⚠️ Bill saved locally, but cloud sync error: ${cleanErrMsg}`);
        setTimeout(() => setAlertMessage(null), 6000);
      }
    } else {
      await syncAccountingState(queryClient, payload.store_id, {
        partyId: payload.party_id,
        scope: 'INVOICE_SAVED',
      });
      setAlertMessage(`✓ Saved locally as ${finalSyncedNumber} — will sync automatically when online`);
      setTimeout(() => setAlertMessage(null), 5000);
    }

    // Sync real-time inventory deduction in IndexedDB and memory strictly when track_stock is enabled
    if (isStockTrackingEnabled) {
      const updatedProds = products.map((prod) => {
        const billedItems = items.filter((it) => it.productId === prod.id);
        if (billedItems.length > 0) {
          const totalSignedDelta = billedItems.reduce(
            (acc, it) => acc + (it.unitRatePaise < 0 ? it.baseQuantityDeducted : -it.baseQuantityDeducted),
            0
          );
          let updatedVariants = prod.variants;
          if (prod.variants && prod.variants.length > 0) {
            updatedVariants = prod.variants.map((v) => {
              const bVar = billedItems.find((it) => (it.variantId || it.sizeId) === v.id);
              if (bVar) {
                const delta = bVar.unitRatePaise < 0 ? bVar.baseQuantityDeducted : -bVar.baseQuantityDeducted;
                return {
                  ...v,
                  current_stock_base_qty: Math.max(0, v.current_stock_base_qty + delta),
                };
              }
              return v;
            });
          }
          return {
            ...prod,
            current_stock_base_qty: Math.max(0, prod.current_stock_base_qty + totalSignedDelta),
            sizes: [],
            variants: updatedVariants,
          };
        }
        return prod;
      });
      setProducts(updatedProds);
      await cacheProducts(updatedProds, { storeId: activeStore?.id, syncRemote: false });
    }

    // If invoice has an unpaid balance on a customer, sync customer balance in IndexedDB (server RPC already updated parties)
    if (actualBalPaise > 0 && selectedParty?.id) {
      const updatedParty: CachedParty = {
        ...selectedParty,
        current_balance_paise: (selectedParty.current_balance_paise || 0) + actualBalPaise,
      };
      setSelectedParty(updatedParty);
      setParties((prev) => prev.map((p) => (p.id === updatedParty.id ? updatedParty : p)));
      await addCachedParty(updatedParty, activeStore?.id, { syncRemote: false });
    }

    const printData: BillPrintData = {
      ...buildPrintData(),
      invoiceNumber: finalSyncedNumber,
      balanceDuePaise: actualBalPaise,
      paidPaise: actualPaidPaise,
    };
    await clearActiveBillingDraft();

    // Keep the saved bill visible on screen (do NOT auto-reset); switch into Saved state
    justHydratedSavedRef.current = true;
    setSavedCycleTick((t) => t + 1);
    setActivePrintData(printData);
    setLastSavedBillData(printData);
    setLastSavedBillMeta({
      partyId: effectiveParty.id,
      invoiceId: finalSyncedInvoiceId || idempotencyKey,
    });
    setShowCheckoutModal(false);
    setInvoiceNumber(finalSyncedNumber);
    setEditingInvoiceId(finalSyncedInvoiceId || queuedLocalId);
    setEditingInvoiceStatus('ACTIVE');
    setEditingInvoiceIsConverted(false);
    setIsSavedOnScreen(true);
    setShowRestoredDraftBanner(false);

    if (options?.openPreviewAfterSave) {
      setActivePrintData(printData);
      setShowPakkaModal(true);
    }

    if (options?.skipPrint) {
      return;
    }

    const printed = await dispatchBillPrint(printData, target);
    if (!printed && (target === 'THERMAL_80MM' || target === 'THERMAL_58MM')) {
      setShowKacchaModal(true);
    }
    } finally {
      isSubmittingCheckoutRef.current = false;
    }
  };

  const handleQuickCashCheckout = () => {
    handleOpenCheckout();
  };

  // 3-Level Catalog: Extract & Sort Categories (Level 1)
  const categories: CachedProductCategory[] = useMemo(() => {
    const cats = [...INITIAL_MOCK_CATEGORIES];
    const catMap = new Map<string, CachedProductCategory>(cats.map((c) => [c.id, c]));
    for (const p of products) {
      if (p.category_id && p.category_name && !catMap.has(p.category_id)) {
        const newCat: CachedProductCategory = {
          id: p.category_id,
          code: p.category_id,
          name: p.category_name,
        };
        catMap.set(p.category_id, newCat);
        cats.push(newCat);
      }
    }
    return cats.sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: 'base' }));
  }, [products]);

  // Catalog Dropdown Items: 3-Level Drilldown & Real-Time Prefix-Ranked Rapid Search
  const catalogDropdownItems: CatalogDropdownItem[] = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();

    // MODE 1: Active 3-Level Drilldown when not searching with free text
    if (!q) {
      if (drilldownStep === 'SIZE' && drilldownProduct) {
        const sizes = drilldownProduct.sizes || [];
        return sizes.map((s) => {
          const rate = invoiceType === 'PAKKA_GST' ? s.taxable_rate_paise : s.memo_rate_paise;
          return {
            key: `size-${s.id}`,
            kind: 'SIZE',
            product: drilldownProduct,
            size: s,
            title: s.size,
            subtitle: `GST: ${s.gst_rate ?? drilldownProduct.gst_rate}% | HSN: ${s.hsn_code || drilldownProduct.hsn_code || '—'}`,
            ratePaise: rate,
            stockQty: s.current_stock_base_qty,
            uomCode: s.uom || drilldownProduct.base_uom_code,
          };
        });
      }

      if (drilldownStep === 'PRODUCT' && drilldownCategory) {
        const prods = products
          .filter(
            (p) =>
              p.category_id === drilldownCategory.id ||
              (p.category_name && p.category_name.toLowerCase() === drilldownCategory.name.toLowerCase())
          )
          .sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: 'base' }));

        return prods.map((p) => {
          const defaultTier = p.tiers.find((t) => t.is_default_sales_uom) || p.tiers[0];
          const rate =
            invoiceType === 'PAKKA_GST'
              ? p.taxable_rate_paise || defaultTier?.wholesale_price_paise || 0
              : p.memo_rate_paise || defaultTier?.retail_price_paise || 0;
          return {
            key: `prod-${p.id}`,
            kind: 'PRODUCT',
            product: p,
            title: p.name,
            subtitle: p.variants?.length
              ? `${p.variants.length} variant(s) available (Press Enter to view)`
              : isStockTrackingEnabled
              ? `Stock: ${p.current_stock_base_qty} ${p.base_uom_code}`
              : `Unit: ${p.base_uom_code}`,
            badge: p.variants?.length ? `${p.variants.length} Variants` : undefined,
            ratePaise: rate,
            stockQty: p.current_stock_base_qty,
            uomCode: p.base_uom_code,
          };
        });
      }

      // Initial state: Level 1 Categories, followed by all Products A->Z
      const catItems: CatalogDropdownItem[] = categories.map((cat) => ({
        key: `cat-${cat.id}`,
        kind: 'CATEGORY',
        category: cat,
        title: cat.name,
        subtitle: cat.description || 'Level 1: Press Enter to drill into products',
        badge: 'Category',
      }));

      const prodItems: CatalogDropdownItem[] = [...products]
        .sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: 'base' }))
        .map((p) => {
          const defaultTier = p.tiers.find((t) => t.is_default_sales_uom) || p.tiers[0];
          const rate =
            invoiceType === 'PAKKA_GST'
              ? p.taxable_rate_paise || defaultTier?.wholesale_price_paise || 0
              : p.memo_rate_paise || defaultTier?.retail_price_paise || 0;
          return {
            key: `prod-${p.id}`,
            kind: 'PRODUCT',
            product: p,
            title: p.name,
            subtitle: p.variants?.length
              ? `${p.variants.length} variant(s) available`
              : isStockTrackingEnabled
              ? `Stock: ${p.current_stock_base_qty} ${p.base_uom_code}`
              : `Unit: ${p.base_uom_code}`,
            badge: p.variants?.length ? `${p.variants.length} Variants` : p.category_name || undefined,
            ratePaise: rate,
            stockQty: p.current_stock_base_qty,
            uomCode: p.base_uom_code,
          };
        });

      return [...catItems, ...prodItems];
    }

    // MODE 2: Real-time Rapid Search with Prefix Priority Ranking (Starts-With first, then Contains)
    const startsWithList: CatalogDropdownItem[] = [];
    const containsList: CatalogDropdownItem[] = [];

    for (const p of products) {
      const defaultTier = p.tiers.find((t) => t.is_default_sales_uom) || p.tiers[0];
      const prodRate =
        invoiceType === 'PAKKA_GST'
          ? p.taxable_rate_paise || defaultTier?.wholesale_price_paise || 0
          : p.memo_rate_paise || defaultTier?.retail_price_paise || 0;

      // 1. Check Canonical Product Variants (direct match)
      if (p.variants && p.variants.length > 0) {
        for (const v of p.variants) {
          if (v.is_hidden === true || v.is_active === false || v.deleted_at) continue;
          const varRate = invoiceType === 'PAKKA_GST' ? v.taxable_rate_paise : v.memo_rate_paise;
          const typeLabel = v.variant_type && v.variant_type !== 'Standard' ? v.variant_type : '';
          const sizeLabel = [typeLabel, v.size].filter(Boolean).join(' ').trim() || 'Standard';
          const fullName = `${p.name} — ${sizeLabel}`;
          const varCode = (v.variant_code || v.sku || '').toLowerCase();
          const isPrefix =
            fullName.toLowerCase().startsWith(q) ||
            sizeLabel.toLowerCase().startsWith(q) ||
            varCode.startsWith(q);
          const isContains =
            !isPrefix &&
            (fullName.toLowerCase().includes(q) ||
              sizeLabel.toLowerCase().includes(q) ||
              varCode.includes(q) ||
              (v.hsn_code && v.hsn_code.toLowerCase().includes(q)) ||
              (p.category_name && p.category_name.toLowerCase().includes(q)));

          const varSubtitle = `[${p.category_name || 'Item'}] ${sizeLabel} | GST: ${v.gst_rate ?? p.gst_rate}%${
            isStockTrackingEnabled ? ` | Stock: ${v.current_stock_base_qty}` : ''
          }`;

          if (isPrefix) {
            startsWithList.push({
              key: `variant-${v.id}`,
              kind: 'PRODUCT',
              product: p,
              title: fullName,
              subtitle: varSubtitle,
              badge: sizeLabel,
              ratePaise: varRate,
              stockQty: v.current_stock_base_qty,
              uomCode: v.uom || p.base_uom_code,
            });
          } else if (isContains) {
            containsList.push({
              key: `variant-${v.id}`,
              kind: 'PRODUCT',
              product: p,
              title: fullName,
              subtitle: varSubtitle,
              badge: sizeLabel,
              ratePaise: varRate,
              stockQty: v.current_stock_base_qty,
              uomCode: v.uom || p.base_uom_code,
            });
          }
        }
      }

      // 2. Check Parent Product
      const prodCode = (p.item_code || p.sku || '').toLowerCase();
      const isProdPrefix =
        p.name.toLowerCase().startsWith(q) || prodCode.startsWith(q);
      const isProdContains =
        !isProdPrefix &&
        (p.name.toLowerCase().includes(q) ||
          prodCode.includes(q) ||
          (p.hsn_code && p.hsn_code.toLowerCase().includes(q)) ||
          (p.category_name && p.category_name.toLowerCase().includes(q)));

      const prodSubtitle = p.variants?.length
        ? `${p.variants.length} variant(s) available (Press Enter to view)`
        : isStockTrackingEnabled
        ? `Stock: ${p.current_stock_base_qty} ${p.base_uom_code}`
        : `HSN: ${p.hsn_code || '—'}`;

      if (isProdPrefix) {
        startsWithList.push({
          key: `prod-${p.id}`,
          kind: 'PRODUCT',
          product: p,
          title: p.name,
          subtitle: prodSubtitle,
          badge: p.variants?.length ? `${p.variants.length} Variants` : p.category_name || undefined,
          ratePaise: prodRate,
          stockQty: p.current_stock_base_qty,
          uomCode: p.base_uom_code,
        });
      } else if (isProdContains) {
        containsList.push({
          key: `prod-${p.id}`,
          kind: 'PRODUCT',
          product: p,
          title: p.name,
          subtitle: prodSubtitle,
          badge: p.variants?.length ? `${p.variants.length} Variants` : p.category_name || undefined,
          ratePaise: prodRate,
          stockQty: p.current_stock_base_qty,
          uomCode: p.base_uom_code,
        });
      }
    }

    startsWithList.sort((a, b) => a.title.localeCompare(b.title, undefined, { sensitivity: 'base' }));
    containsList.sort((a, b) => a.title.localeCompare(b.title, undefined, { sensitivity: 'base' }));

    return [...startsWithList, ...containsList];
  }, [products, searchQuery, drilldownStep, drilldownCategory, drilldownProduct, categories, invoiceType, isStockTrackingEnabled]);

  const handleSelectCatalogItem = (item: CatalogDropdownItem) => {
    if (item.kind === 'CATEGORY' && item.category) {
      setDrilldownCategory(item.category);
      setDrilldownStep('PRODUCT');
      setDropdownIndex(0);
      return;
    }
    if (item.kind === 'PRODUCT' && item.product) {
      const prod = item.product;
      if (prod.variants && prod.variants.length > 0) {
        handleSelectProduct(prod);
        return;
      }
      applySimpleProduct(prod);
      setShowProductDropdown(false);
      setDrilldownStep('NONE');
      return;
    }
    if (item.kind === 'SIZE' && item.product && item.size) {
      applySelectedSize(item.product, item.size);
      return;
    }
  };

  // Filter parties for customer dropdown with starts-with priority & A->Z sort
  const filteredParties = useMemo(() => {
    const q = customerSearchQuery.trim().toLowerCase();
    const list = [...parties];
    if (!q) {
      return list.sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: 'base' }));
    }
    const startsWithList: CachedParty[] = [];
    const containsList: CachedParty[] = [];
    for (const p of list) {
      const nameMatch = p.name.toLowerCase().startsWith(q) || (p.code && p.code.toLowerCase().startsWith(q));
      const tradeMatch = p.trade_name && p.trade_name.toLowerCase().startsWith(q);
      const phoneMatch = p.phone && p.phone.startsWith(q);
      if (nameMatch || tradeMatch || phoneMatch) {
        startsWithList.push(p);
      } else if (
        p.name.toLowerCase().includes(q) ||
        (p.code && p.code.toLowerCase().includes(q)) ||
        (p.phone && p.phone.includes(q)) ||
        (p.area_name && p.area_name.toLowerCase().includes(q)) ||
        (p.district_name && p.district_name.toLowerCase().includes(q)) ||
        (p.trade_name && p.trade_name.toLowerCase().includes(q))
      ) {
        containsList.push(p);
      }
    }
    startsWithList.sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: 'base' }));
    containsList.sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: 'base' }));
    return [...startsWithList, ...containsList];
  }, [parties, customerSearchQuery]);

  const handleSelectCustomerFromOverlay = (cust: CustomerOverlayRecord) => {
    setShowCustomerOverlay(false);
    handleSelectParty(cust.raw as CachedParty);
  };

  const handleSelectItemFromOverlay = (
    itm: ItemOverlayRecord,
    options?: { applyPrevRate?: boolean; overrideRatePaise?: number }
  ) => {
    setShowItemOverlay(false);
    const prod: CachedProduct | null =
      (itm.rawProduct as CachedProduct | undefined) ||
      products.find((p) => p.id === (itm.product_id || itm.id)) ||
      null;
    if (!prod) {
      setAlertMessage('Unable to locate product master record for selected item.');
      setTimeout(() => setAlertMessage(null), 3500);
      return;
    }
    setMatchedProduct(prod);
    if (itm.rawSize) {
      applySelectedSize(prod, itm.rawSize);
    } else if (itm.size_id && prod.sizes?.length) {
      const sz = prod.sizes.find((s) => s.id === itm.size_id);
      if (sz) applySelectedSize(prod, sz);
      else applySimpleProduct(prod);
    } else if (itm.rawVariant) {
      applySelectedVariant(prod, itm.rawVariant);
    } else if (itm.variant_id && prod.variants?.length) {
      const vr = prod.variants.find((v) => v.id === itm.variant_id);
      if (vr) applySelectedVariant(prod, vr);
      else applySimpleProduct(prod);
    } else {
      applySimpleProduct(prod);
    }

    if (options?.overrideRatePaise !== undefined && options.overrideRatePaise > 0) {
      setEntryRatePaise(options.overrideRatePaise);
      setIsEntryRateManuallyEdited(true);
    }
  };

  const isAddItemReady = Boolean(
    matchedProduct &&
    parseFloat(entryQty) > 0 &&
    !isNaN(parseFloat(entryQty)) &&
    !isNaN(entryRatePaise)
  );

  return (
    <div
      ref={billingRootRef}
      data-enter-container="true"
      onKeyDown={(e) => {
        if ((e.target as HTMLElement)?.closest?.('[data-billing-footer="true"]')) return;
        handleFormEnterNavigation(e, billingRootRef.current, {
          hasOpenOverlay: Boolean(
            showCustomerOverlay ||
              showItemOverlay ||
              showCustomerModal ||
              showQuickCreateCustomerModal ||
              showCheckoutModal ||
              showPakkaModal ||
              showKacchaModal ||
              showVariantModal ||
              showLoadOrderModal ||
              showQuickAddProductModal ||
              showHotkeysHelp ||
              showScanBillModal ||
              showOwnerPinModal ||
              showSaveConfirmDialog ||
              showDiscardConfirmDialog ||
              waMultiModalData ||
              showCustomerDropdown ||
              showProductDropdown
          ),
        });
      }}
      className="flex-1 min-h-0 flex flex-col overflow-hidden bg-sky-50 text-slate-900 w-full max-w-full text-[15px]"
    >
      {/* Auto-Draft Restored Banner */}
      {showRestoredDraftBanner && (
        <div className="bg-amber-500 text-slate-900 px-4 py-2 flex items-center justify-between text-xs font-bold shadow-sm select-none border-b border-amber-600">
          <div className="flex items-center space-x-2">
            <Clock className="w-4 h-4 text-slate-900 animate-spin" />
            <span>Unsaved draft restored from previous session ({items.length} items) — Click Discard or continue billing.</span>
          </div>
          <div className="flex items-center space-x-2">
            <button
              type="button"
              tabIndex={-1}
              data-enter-skip="true"
              onClick={() => setShowRestoredDraftBanner(false)}
              className="bg-amber-600 hover:bg-amber-700 text-white px-2.5 py-0.5 rounded text-[11px] font-semibold cursor-pointer"
            >
              Keep Draft
            </button>
            <button
              type="button"
              tabIndex={-1}
              data-enter-skip="true"
              onClick={handleDiscardDraft}
              className="bg-slate-900 hover:bg-slate-800 text-white px-2.5 py-0.5 rounded text-[11px] font-semibold cursor-pointer"
            >
              Discard (Esc)
            </button>
          </div>
        </div>
      )}

      {/* Customer Risk Banners */}
      {selectedParty?.is_blacklisted && (
        <div className="bg-red-600 text-white px-4 py-2 flex items-center justify-between text-xs font-bold select-none">
          <div className="flex items-center space-x-2">
            <ShieldAlert className="w-4 h-4 text-white animate-bounce" />
            <span>⛔ CRITICAL: Customer &ldquo;{selectedParty.name}&rdquo; is BLACKLISTED. Invoicing and dispatch are blocked.</span>
          </div>
        </div>
      )}
      {selectedParty?.credit_hold && !selectedParty?.is_blacklisted && (
        <div className="bg-amber-500 text-slate-900 px-4 py-1.5 flex items-center justify-between text-xs font-bold select-none">
          <div className="flex items-center space-x-2">
            <ShieldAlert className="w-4 h-4 text-slate-900" />
            <span>⚠️ CREDIT HOLD: Customer &ldquo;{selectedParty.name}&rdquo; is on credit hold. Only Cash Counter payment is permitted.</span>
          </div>
        </div>
      )}
      {selectedParty?.has_recovery_priority && !selectedParty?.is_blacklisted && (
        <div className="bg-rose-600 text-white px-4 py-1.5 flex items-center justify-between text-xs font-bold select-none shadow-sm animate-pulse">
          <div className="flex items-center space-x-2">
            <AlertTriangle className="w-4 h-4 text-white" />
            <span>
              🚨 RECOVERY PRIORITY: Customer &ldquo;{selectedParty.name}&rdquo; has overdue bills marked for collection follow-up!
              {selectedParty.recovery_remark && ` [Remark: ${selectedParty.recovery_remark}]`}
            </span>
          </div>
          <button
            type="button"
            tabIndex={-1}
            data-enter-skip="true"
            onClick={() => router.push('/invoices')}
            className="bg-white text-rose-700 hover:bg-rose-50 px-2 py-0.5 rounded text-[11px] font-bold cursor-pointer"
          >
            Open Recovery Desk
          </button>
        </div>
      )}

      {/* Alert banner */}
      {alertMessage && (
        <div className="bg-amber-100 border-b border-amber-300 text-amber-900 px-4 py-1.5 flex items-center justify-between text-xs font-medium">
          <span>{alertMessage}</span>
          <button type="button" tabIndex={-1} data-enter-skip="true" onClick={() => setAlertMessage(null)} className="text-amber-700 hover:text-amber-900">
            &times;
          </button>
        </div>
      )}

      {/* Offline Printer Fallback Banner */}
      {failedPrintFallback && (
        <div className="bg-amber-50 border-b border-amber-300 text-amber-950 px-4 py-2 flex flex-wrap items-center justify-between gap-2 text-xs no-print">
          <div className="flex items-center gap-2 font-medium">
            <AlertTriangle className="w-4 h-4 text-amber-600 shrink-0" />
            <span>{failedPrintFallback.message}</span>
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              tabIndex={-1}
              data-enter-skip="true"
              onClick={() => void dispatchBillPrint(failedPrintFallback.data, failedPrintFallback.format, true)}
              className="px-2.5 py-1 bg-white border border-amber-300 hover:bg-amber-100 text-amber-900 font-semibold rounded cursor-pointer"
            >
              Browser Print Fallback
            </button>
            <button
              type="button"
              tabIndex={-1}
              data-enter-skip="true"
              onClick={() => {
                downloadVoucherPdf(
                  failedPrintFallback.data,
                  failedPrintFallback.format === 'A5' ? 'A5' : 'A4'
                );
                setFailedPrintFallback(null);
              }}
              className="px-2.5 py-1 bg-blue-600 hover:bg-blue-700 text-white font-semibold rounded cursor-pointer"
            >
              Download PDF
            </button>
            <button
              type="button"
              tabIndex={-1}
              data-enter-skip="true"
              onClick={() => setFailedPrintFallback(null)}
              className="px-1.5 py-0.5 text-amber-700 hover:text-amber-950 font-bold cursor-pointer"
              aria-label="Dismiss print fallback"
            >
              &times;
            </button>
          </div>
        </div>
      )}

      {/* Full-Width Zero-Scroll Billing Workspace + Compact Horizontal Summary & Action Strip */}
      <div className="flex-1 min-h-0 w-full max-w-full min-w-0 overflow-hidden flex flex-col bg-sky-50 border-t border-sky-300">
        {/* MAIN WORKSPACE */}
        <section aria-label="Billing Entry Workspace" className="flex-1 min-w-0 min-h-0 flex flex-col overflow-hidden bg-white">
          {/* Zone 1: Customer & Memo Header */}
          <div className="min-h-[58px] bg-sky-100 border-b-2 border-sky-300 px-3 lg:px-4 py-2 flex flex-wrap lg:flex-nowrap items-center justify-between gap-2 shrink-0">
            {/* Status Badge + High-Contrast Customer Selection Bar */}
            <div className="min-w-0 flex-1 w-full lg:w-auto flex items-center gap-2">
              {isSavedOnScreen ? (
                <span className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-[14px] font-bold bg-emerald-200 border border-emerald-400 text-emerald-950 shrink-0 whitespace-nowrap">
                  <Lock className="w-3.5 h-3.5" />
                  <span>
                    Saved &bull; Locked &bull; {invoiceType === 'PAKKA_GST' ? 'Tax Invoice' : 'Memo'} #{invoiceNumber}
                  </span>
                </span>
              ) : editingInvoiceId ? (
                <span className="inline-flex items-center gap-1 px-3 py-1 rounded-full text-[14px] font-bold bg-amber-200 border border-amber-400 text-amber-950 shrink-0 whitespace-nowrap">
                  <Pencil className="w-3.5 h-3.5" />
                  <span>Modifying &bull; #{invoiceNumber}</span>
                </span>
              ) : (
                <span className="inline-flex items-center px-3 py-1 rounded-full text-[14px] font-bold bg-slate-200 border border-slate-300 text-slate-900 shrink-0">
                  Draft
                </span>
              )}
              {editingInvoiceIsConverted && (
                <span className="inline-flex items-center px-2.5 py-1 rounded-full text-[13px] font-bold bg-amber-200 border border-amber-400 text-amber-950 shrink-0">
                  Locked (Tax Invoice Issued)
                </span>
              )}

              <div className="relative w-full min-w-0 flex-1 lg:max-w-[440px] flex items-center min-h-[46px] bg-white hover:bg-sky-50/40 border-2 border-sky-300 rounded-lg mas-focus-ring transition-colors duration-150">
                <div className="pl-3 pr-2 flex items-center shrink-0">
                  <User className="w-4 h-4 text-[#1D4ED8]" />
                </div>
                <input
                  ref={refCustomer}
                  type="text"
                  disabled={isSavedOnScreen}
                  aria-label="Customer Selector"
                  value={customerSearchQuery}
                  onChange={(e) => setCustomerSearchQuery(e.target.value)}
                  onClick={() => {
                    if (!isSavedOnScreen) setShowCustomerOverlay(true);
                  }}
                  onFocus={() => refCustomer.current?.select()}
                  onKeyDown={(e) => {
                    if (isSavedOnScreen) return;
                    if (e.key === 'Enter' || e.key === 'ArrowDown') {
                      e.preventDefault();
                      e.stopPropagation();
                      setShowCustomerOverlay(true);
                    }
                  }}
                  placeholder="Select Customer (Enter)..."
                  title={
                    [selectedParty?.name, selectedParty?.district_name, selectedParty?.area_name]
                      .filter(Boolean)
                      .join(' • ') || 'Select Customer'
                  }
                  className="bg-transparent text-[17px] font-bold text-[#0F172A] w-full min-w-0 focus:outline-none !shadow-none !border-none leading-tight cursor-pointer disabled:cursor-not-allowed disabled:text-slate-600 truncate"
                />
                <button
                  type="button"
                  tabIndex={-1}
                  data-enter-skip="true"
                  onClick={handleToggleCustomerViewMode}
                  title={`Customer Selector View: ${customerViewMode === 'TILES' ? 'Tiles' : 'List'} (Alt+V)`}
                  aria-label="Toggle Customer View Mode"
                  className={`h-[44px] w-9 border-l border-[#CBD5E1] flex items-center justify-center transition-colors shrink-0 cursor-pointer ${
                    customerViewMode === 'TILES'
                      ? 'text-[#2563EB] bg-[#EFF6FF]'
                      : 'text-[#475569] hover:text-[#2563EB] hover:bg-[#F1F5F9]'
                  }`}
                >
                  {customerViewMode === 'TILES' ? (
                    <LayoutGrid className="w-4 h-4" />
                  ) : (
                    <ListIcon className="w-4 h-4" />
                  )}
                </button>
                <button
                  type="button"
                  tabIndex={-1}
                  data-enter-skip="true"
                  disabled={isSavedOnScreen}
                  onClick={() => handleOpenQuickCreateCustomer(customerSearchQuery)}
                  title="Quick Add Customer (+)"
                  className="h-[44px] w-9 text-[#475569] hover:text-[#047857] hover:bg-[#ECFDF5] disabled:opacity-45 disabled:cursor-not-allowed border-l border-[#CBD5E1] flex items-center justify-center transition-colors shrink-0 cursor-pointer"
                >
                  <UserPlus className="w-4 h-4" />
                </button>
                <button
                  type="button"
                  tabIndex={-1}
                  data-enter-skip="true"
                  disabled={isSavedOnScreen}
                  onClick={() => setShowCustomerOverlay(true)}
                  title="Open Full Customer Directory"
                  className="h-[44px] px-2.5 text-[#334155] hover:text-[#1D4ED8] disabled:opacity-45 disabled:cursor-not-allowed border-l border-[#CBD5E1] text-xs font-semibold flex items-center justify-center hover:bg-[#F1F5F9] transition-colors shrink-0 cursor-pointer rounded-r-[6px]"
                >
                  List
                </button>
              </div>
              {profileConfig.enable_advanced_tax_invoice && invoiceType === 'PAKKA_GST' && (
                <div className="relative shrink-0">
                  <button
                    type="button"
                    tabIndex={-1}
                    data-enter-skip="true"
                    onClick={() => setShowBillToPopover((v) => !v)}
                    className="h-[44px] px-2.5 rounded-[6px] border border-[#CBD5E1] bg-white hover:bg-[#F8FAFC] text-xs font-semibold text-[#0F172A] inline-flex items-center gap-1.5 cursor-pointer whitespace-nowrap"
                  >
                    <span>Bill To / Ship To / T&amp;C</span>
                    {(customerPoNo || (shipToAddress && shipToAddress !== billToAddress)) && (
                      <span className="px-1.5 py-0.5 rounded bg-[#EFF6FF] text-[#1D4ED8] text-[10px] font-bold">
                        {customerPoNo ? `PO #${customerPoNo}` : 'Ship To'}
                      </span>
                    )}
                  </button>
                  {showBillToPopover && (
                    <div className="absolute left-0 top-12 z-40 w-[340px] sm:w-[400px] bg-white border border-[#CBD5E1] rounded-[8px] shadow-xl p-3.5 space-y-2.5">
                      <div className="flex items-center justify-between border-b border-[#E2E8F0] pb-2">
                        <span className="text-xs font-bold text-[#0F172A]">Bill To, Ship To &amp; Customer PO</span>
                        <button
                          type="button"
                          onClick={() => setShowBillToPopover(false)}
                          className="text-[#64748B] hover:text-[#0F172A] cursor-pointer"
                        >
                          <X className="w-4 h-4" />
                        </button>
                      </div>
                      <div>
                        <label className="block text-[11px] font-semibold text-[#334155] mb-1">Bill To Address</label>
                        <textarea
                          rows={2}
                          value={billToAddress}
                          onChange={(e) => {
                            const val = e.target.value;
                            setBillToAddress(val);
                            if (shipSameAsBillTo) setShipToAddress(val);
                          }}
                          className="w-full px-2.5 py-1.5 border border-[#CBD5E1] rounded-[6px] text-xs text-[#0F172A]"
                        />
                      </div>
                      <div>
                        <div className="flex items-center justify-between mb-1">
                          <label className="text-[11px] font-semibold text-[#334155]">Ship To Address</label>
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
                          className="w-full px-2.5 py-1.5 border border-[#CBD5E1] rounded-[6px] text-xs text-[#0F172A] disabled:bg-[#F8FAFC]"
                        />
                      </div>
                      <div className="grid grid-cols-2 gap-2">
                        <div>
                          <label className="block text-[11px] font-semibold text-[#334155] mb-1">Customer PO No.</label>
                          <input
                            type="text"
                            value={customerPoNo}
                            onChange={(e) => setCustomerPoNo(e.target.value)}
                            placeholder="Optional"
                            className="w-full h-8 px-2 border border-[#CBD5E1] rounded-[6px] text-xs text-[#0F172A]"
                          />
                        </div>
                        <div>
                          <label className="block text-[11px] font-semibold text-[#334155] mb-1">Customer PO Date</label>
                          <input
                            type="date"
                            value={customerPoDate}
                            onChange={(e) => setCustomerPoDate(e.target.value)}
                            className="w-full h-8 px-2 border border-[#CBD5E1] rounded-[6px] text-xs text-[#0F172A]"
                          />
                        </div>
                      </div>
                      <div>
                        <label className="block text-[11px] font-semibold text-[#334155] mb-1">Terms &amp; Conditions</label>
                        <textarea
                          rows={2}
                          value={termsConditions}
                          onChange={(e) => setTermsConditions(e.target.value)}
                          placeholder="Default store terms..."
                          className="w-full px-2.5 py-1.5 border border-[#CBD5E1] rounded-[6px] text-xs text-[#0F172A]"
                        />
                      </div>
                    </div>
                  )}
                </div>
              )}
            </div>

            {/* Voucher Mode Segmented Toggle + Doc # + Date + Price Tier + Order */}
            <div className="flex flex-wrap sm:flex-nowrap items-center gap-1.5 min-w-0 shrink-0 w-full lg:w-auto justify-between lg:justify-end">
              {/* Scan Bill / Memo (AI Vision) */}
              <button
                type="button"
                tabIndex={-1}
                data-enter-skip="true"
                disabled={isReadOnlyLicense}
                onClick={() => setShowScanBillModal(true)}
                title={
                  isReadOnlyLicense
                    ? 'Scan Bill / Memo disabled in Read-Only Support Mode or Restricted license'
                    : 'Scan handwritten memo or printed Tax Invoice photo with AI'
                }
                className="min-h-[42px] px-2.5 bg-white hover:bg-[#F1F5F9] border border-[#CBD5E1] rounded-[6px] text-[#0F172A] text-sm font-semibold inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-45 disabled:cursor-not-allowed transition-colors duration-150 shrink-0"
              >
                <Camera className="w-4 h-4 text-[#2563EB] shrink-0" />
                <span className="whitespace-nowrap hidden xl:inline">Scan Bill</span>
              </button>

              {/* Segmented Voucher Mode Toggle (locked when editing an existing saved bill) */}
              <div
                className="inline-flex items-center bg-[#F8FAFC] p-0.5 rounded-[6px] border border-[#CBD5E1] min-h-[42px] shrink-0"
                title={editingInvoiceId ? 'Document type is fixed on saved bills (New to switch)' : 'Switch Document Type (F8 / Shift+F8)'}
              >
                <button
                  type="button"
                  tabIndex={-1}
                  data-enter-skip="true"
                  disabled={Boolean(editingInvoiceId && invoiceType !== 'PAKKA_GST')}
                  onClick={() => handleSwitchInvoiceType('PAKKA_GST')}
                  className={`h-[34px] px-2.5 rounded-[4px] font-bold text-sm whitespace-nowrap transition-colors duration-150 cursor-pointer disabled:opacity-45 disabled:cursor-not-allowed ${
                    invoiceType === 'PAKKA_GST'
                      ? 'bg-[#2563EB] text-white'
                      : 'bg-transparent text-[#475569] hover:text-[#0F172A]'
                  }`}
                  title="Switch to Tax Invoice (F8)"
                >
                  Tax Invoice
                </button>
                <button
                  type="button"
                  tabIndex={-1}
                  data-enter-skip="true"
                  disabled={Boolean(editingInvoiceId && invoiceType !== 'KACCHA_ESTIMATE')}
                  onClick={() => handleSwitchInvoiceType('KACCHA_ESTIMATE')}
                  className={`h-[34px] px-2.5 rounded-[4px] font-bold text-sm whitespace-nowrap transition-colors duration-150 cursor-pointer disabled:opacity-45 disabled:cursor-not-allowed ${
                    invoiceType === 'KACCHA_ESTIMATE'
                      ? 'bg-[#0F172A] text-white'
                      : 'bg-transparent text-[#475569] hover:text-[#0F172A]'
                  }`}
                  title="Switch to Estimate Memo (Shift+F8)"
                >
                  Estimate Memo
                </button>
              </div>

              {/* Doc # */}
              <input
                type="text"
                disabled={isSavedOnScreen}
                aria-label="Document Number"
                value={invoiceNumber}
                onChange={(e) => setInvoiceNumber(e.target.value)}
                title="Document Number"
                className="min-h-[42px] w-24 xl:w-28 bg-white border border-[#CBD5E1] rounded-[6px] px-2.5 font-mono font-bold text-[#0F172A] text-[15px] disabled:bg-slate-100 disabled:text-slate-600 mas-focus-ring shrink-0"
              />

              {/* Date */}
              <input
                ref={refDate}
                type="date"
                disabled={isSavedOnScreen}
                aria-label="Invoice Date"
                value={invoiceDate}
                onChange={(e) => {
                  const nextDate = e.target.value;
                  setInvoiceDate(nextDate);
                  if (items.length === 0) {
                    void generateNewInvoiceNumber(invoiceType, nextDate);
                  }
                }}
                onFocus={(e) => e.target.select()}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    e.preventDefault();
                    e.stopPropagation();
                    if (e.shiftKey) {
                      refCustomer.current?.focus();
                      refCustomer.current?.select();
                    } else {
                      refSearch.current?.focus();
                      refSearch.current?.select();
                    }
                  } else if (e.key === 'Backspace' && e.shiftKey) {
                    e.preventDefault();
                    e.stopPropagation();
                    refCustomer.current?.focus();
                    refCustomer.current?.select();
                  }
                }}
                className="min-h-[42px] w-[142px] bg-white border border-[#CBD5E1] rounded-[6px] px-2 font-mono font-bold text-[#0F172A] text-sm mas-focus-ring shrink-0"
              />

              <button
                type="button"
                tabIndex={-1}
                data-enter-skip="true"
                onClick={handleTogglePosMode}
                title="Toggle Pricing Tier (F11)"
                className="min-h-[42px] hidden xl:inline-flex items-center gap-1 bg-white hover:bg-[#F1F5F9] border border-[#CBD5E1] text-[#0F172A] px-2 rounded-[6px] font-semibold text-xs cursor-pointer shrink-0"
              >
                <Layers className="w-3.5 h-3.5 text-[#2563EB]" />
                <span>{posMode}</span>
              </button>

              <button
                type="button"
                tabIndex={-1}
                data-enter-skip="true"
                onClick={() => setShowLoadOrderModal(true)}
                className={`min-h-[42px] hidden xl:inline-flex items-center gap-1 border px-2 rounded-[6px] font-semibold text-xs cursor-pointer shrink-0 ${
                  salesOrderId
                    ? 'bg-[#ECFDF5] border-emerald-200 text-[#047857]'
                    : 'bg-white hover:bg-[#F1F5F9] border-[#CBD5E1] text-[#0F172A]'
                }`}
                title="Load Sales Order (F5)"
              >
                <ShoppingBag className="w-3.5 h-3.5 text-[#047857]" />
                <span>{salesOrderNumber || 'Order'}</span>
              </button>
            </div>
          </div>

          {/* Slim Inline Last Balance & Credit Notice Strip (Hidden for Counter Cash Customer) */}
          {!isCounterCashParty && (
            <div
              className={`border-b border-sky-300 px-3 lg:px-4 py-1.5 flex flex-wrap items-center justify-between gap-2 text-[15px] shrink-0 ${
                selectedParty?.is_blacklisted || selectedParty?.has_recovery_priority
                  ? 'bg-rose-100 text-rose-950'
                  : selectedParty?.credit_hold || isPartyNearOrOverCreditLimit
                  ? 'bg-amber-100 text-amber-950'
                  : 'bg-sky-100/80 text-slate-800'
              }`}
            >
              <div className="flex items-center gap-2 min-w-0">
                <span className="font-semibold text-[#0F172A] truncate">
                  {selectedParty?.name || selectedParty?.display_name}
                </span>
                {(selectedParty?.district_name || selectedParty?.area_name) && (
                  <span className="hidden sm:inline text-[#64748B] truncate">
                    ({[selectedParty.district_name, selectedParty.area_name].filter(Boolean).join(' — ')})
                  </span>
                )}
              </div>
              <div className="flex items-center gap-2.5 font-mono tabular-nums shrink-0">
                <span>
                  Last Balance:{' '}
                  <strong className="text-[#0F172A]">
                    {formatINR(Math.abs(selectedParty?.current_balance_paise || 0))}
                  </strong>{' '}
                  {(selectedParty?.current_balance_paise || 0) < 0 ? 'Cr' : 'Dr'}
                </span>
                {(selectedParty?.credit_limit_paise || 0) > 0 && (
                  <span className="text-[#64748B]">
                    / Limit {formatINR(selectedParty?.credit_limit_paise || 0)}
                  </span>
                )}
                <span
                  className={`px-2 py-0.5 rounded-full text-xs font-semibold ${
                    selectedParty?.is_blacklisted
                      ? 'mas-pill-overdue'
                      : selectedParty?.credit_hold || selectedParty?.has_recovery_priority || isPartyNearOrOverCreditLimit
                      ? 'mas-pill-partial'
                      : 'mas-pill-paid'
                  }`}
                >
                  {selectedParty?.is_blacklisted
                    ? 'LOCKED'
                    : selectedParty?.credit_hold
                    ? 'HOLD'
                    : selectedParty?.has_recovery_priority
                    ? 'RECOVERY'
                    : isPartyNearOrOverCreditLimit
                    ? 'NEAR LIMIT'
                    : 'CREDIT OK'}
                </span>
              </div>
            </div>
          )}

          {/* Zone 2: FULL-HEIGHT TRUE SPREADSHEET LINE-ITEM GRID (Desktop & Tablet >=768px — Embedded Active Row) */}
          <div className="hidden md:flex flex-1 min-h-0 flex-col overflow-y-auto overflow-x-hidden bg-white">
            <table className="w-full table-fixed border-collapse text-left">
              <thead className="sticky top-0 z-10 bg-sky-200/80 border-b-2 border-sky-300 text-slate-900 text-[15px] font-bold select-none">
                <tr className="h-11">
                  <th className="py-2 px-1.5 w-[4%] text-center border-r border-sky-300">#</th>
                  <th className={`py-2 px-2 ${invoiceType === 'PAKKA_GST' ? 'w-[38%]' : 'w-[43%]'} border-r border-sky-300`}>
                    Product &mdash; Type (Size)
                  </th>
                  <th className="py-2 px-1.5 w-[7%] text-center border-r border-sky-300">Unit</th>
                  <th className="py-2 px-1.5 w-[9%] text-right tabular-nums border-r border-sky-300">Qty</th>
                  <th className="py-2 px-1.5 w-[12%] text-right tabular-nums border-r border-sky-300">Rate (₹)</th>
                  <th className="py-2 px-1.5 w-[8%] text-right tabular-nums border-r border-sky-300">Disc %</th>
                  {invoiceType === 'PAKKA_GST' && (
                    <th className="py-2 px-1.5 w-[8%] text-right tabular-nums border-r border-sky-300">Tax</th>
                  )}
                  <th className={`py-2 px-2 ${invoiceType === 'PAKKA_GST' ? 'w-[10%]' : 'w-[13%]'} text-right tabular-nums border-r border-sky-300`}>Amount</th>
                  <th className="py-2 px-1 w-[4%] text-center">Del</th>
                </tr>
              </thead>
              <tbody className="text-[16px]">
                {items.map((item, idx) => (
                  <BillingLineRow
                    key={`${item.productId}-${item.sizeId || ''}-${item.variantId || ''}-${idx}`}
                    item={item}
                    index={idx}
                    isTaxInvoice={invoiceType === 'PAKKA_GST'}
                    isLocked={isSavedOnScreen}
                    showExtendedDiscount={profileConfig.enable_extended_pricing}
                    onRemove={handleRemoveItem}
                    onUpdateRate={handleUpdateItemRate}
                    onUpdateQty={handleUpdateItemQty}
                    onUpdateDiscount={handleUpdateItemDiscount}
                    registerCellRef={registerCellRef}
                    onFocusCell={focusGridCell}
                  />
                ))}

                {/* Embedded Active Enter-Driven Entry Row directly inside the Spreadsheet Table */}
                <tr className="bg-[#EFF6FF]/50 border-b border-[#CBD5E1] min-h-[48px] h-[48px]">
                  <td className="py-1 px-2 text-center font-mono font-bold text-[#2563EB] text-[13px] border-r border-[#E2E8F0]">
                    +
                  </td>
                  <td className="py-1 px-2 border-r border-sky-200">
                    <div className="flex items-center gap-2 min-w-0 w-full">
                      <div className="relative flex items-center flex-1 min-w-0 w-full">
                        <Search className="w-4 h-4 text-slate-600 absolute left-2.5 pointer-events-none" />
                        <input
                          ref={!isMobileViewport ? refSearch : undefined}
                          type="text"
                          disabled={isSavedOnScreen}
                          value={searchQuery}
                          onChange={(e) => {
                            const nextVal = e.target.value;
                            setSearchQuery(nextVal);
                            if (matchedProduct) {
                              setMatchedProduct(null);
                              setSelectedVariant(null);
                              setSelectedSize(null);
                              setEntryRatePaise(0);
                              setIsEntryRateManuallyEdited(false);
                              setShowItemOverlay(true);
                            }
                            lastEmptyEnterTimeRef.current = null;
                            exitArmedRef.current = false;
                          }}
                          onClick={() => {
                            lastEmptyEnterTimeRef.current = null;
                            exitArmedRef.current = false;
                            setShowItemOverlay(true);
                          }}
                          onFocus={(e) => e.currentTarget.select()}
                          onBlur={() => {
                            if (!showItemOverlay) {
                              exitArmedRef.current = false;
                            }
                          }}
                          onKeyDown={(e) => {
                            if (e.key === 'ArrowDown') {
                              e.preventDefault();
                              e.stopPropagation();
                              lastEmptyEnterTimeRef.current = null;
                              exitArmedRef.current = false;
                              setShowItemOverlay(true);
                            } else if (e.key === 'Enter') {
                              e.preventDefault();
                              e.stopPropagation();
                              if (e.shiftKey) {
                                lastEmptyEnterTimeRef.current = null;
                                exitArmedRef.current = false;
                                refDate.current?.focus();
                                refDate.current?.select();
                                return;
                              }

                              if (matchedProduct) {
                                lastEmptyEnterTimeRef.current = null;
                                exitArmedRef.current = false;
                                refQty.current?.focus();
                                refQty.current?.select();
                                return;
                              }

                              if (searchQuery.trim() === '') {
                                const now = Date.now();
                                if (
                                  items.length > 0 &&
                                  (exitArmedRef.current ||
                                    (lastEmptyEnterTimeRef.current !== null &&
                                      now - lastEmptyEnterTimeRef.current <= 700))
                                ) {
                                  exitArmedRef.current = false;
                                  lastEmptyEnterTimeRef.current = null;
                                  focusFooterStart();
                                  return;
                                }
                                exitArmedRef.current = false;
                                lastEmptyEnterTimeRef.current = now;
                                setShowItemOverlay(true);
                                return;
                              }

                              lastEmptyEnterTimeRef.current = null;
                              exitArmedRef.current = false;

                              const q = searchQuery.trim().toLowerCase();
                              const exactCodeMatch = products.find(
                                (p) =>
                                  !p.deleted_at &&
                                  p.is_active !== false &&
                                  ((p.item_code && p.item_code.toLowerCase() === q) ||
                                    (p.sku && p.sku.toLowerCase() === q))
                              );
                              if (exactCodeMatch) {
                                const activeVars = (exactCodeMatch.variants || []).filter(
                                  (v) => v.is_hidden !== true && v.is_active !== false && !v.deleted_at
                                );
                                const activeSizes = (exactCodeMatch.sizes || []).filter(
                                  (s) => s.is_hidden !== true && s.is_active !== false && !s.deleted_at
                                );
                                if (activeVars.length === 1) {
                                  applySelectedVariant(exactCodeMatch, activeVars[0]);
                                  return;
                                }
                                if (activeVars.length > 1 || activeSizes.length > 1) {
                                  setShowItemOverlay(true);
                                  return;
                                }
                                if (activeSizes.length === 1) {
                                  applySelectedSize(exactCodeMatch, activeSizes[0]);
                                  return;
                                }
                                applySimpleProduct(exactCodeMatch);
                                return;
                              }

                              setShowItemOverlay(true);
                            } else if (e.key === 'Backspace' && searchQuery === '') {
                              e.preventDefault();
                              e.stopPropagation();
                              lastEmptyEnterTimeRef.current = null;
                              exitArmedRef.current = false;
                              refDate.current?.focus();
                              refDate.current?.select();
                            }
                          }}
                          placeholder={
                            items.length === 0
                              ? 'Enter to browse items or type product name...'
                              : 'Next item (Enter: Catalog | 2x Enter: Discount)'
                          }
                          aria-label="Product Search Entry Cell"
                          className="w-full h-10 pl-8 pr-2 bg-white border border-slate-400 rounded-lg text-[16px] lg:text-[17px] font-bold text-slate-900 mas-focus-ring"
                        />
                      </div>
                      {matchedProduct && entryRatePaise < 0 && (
                        <span className="shrink-0 bg-rose-200 text-rose-950 border border-rose-400 text-[13px] font-bold px-2 py-0.5 rounded-full uppercase tracking-wider whitespace-nowrap">
                          RETURN
                        </span>
                      )}
                    </div>
                  </td>

                  <td className="py-1 px-1.5 border-r border-[#E2E8F0]">
                    <AutoCompleteInput
                      inputRef={!isMobileViewport ? refUom : undefined}
                      ariaLabel="Unit of Measure"
                      value={String(selectedTierLevel)}
                      options={activeProductUomOptions}
                      allowCustom={false}
                      disabled={!matchedProduct || activeProductUomOptions.length <= 1}
                      minDropdownWidth={110}
                      className="w-full h-10 px-1.5 bg-white border border-[#E2E8F0] rounded-[6px] text-sm font-medium text-[#0F172A] disabled:bg-[#F8FAFC] mas-focus-ring"
                      onChange={(val) => handleSelectTier(parseInt(val, 10) || 1)}
                      onSelectAndAdvance={() => {
                        requestAnimationFrame(() => {
                          refQty.current?.focus();
                          refQty.current?.select();
                        });
                      }}
                    />
                  </td>

                  <td className="py-1 px-1.5 border-r border-[#E2E8F0]">
                    <input
                      ref={!isMobileViewport ? refQty : undefined}
                      type="text"
                      inputMode="decimal"
                      disabled={isSavedOnScreen}
                      value={entryQty}
                      onChange={(e) => {
                        const raw = e.target.value;
                        if (raw !== '' && raw !== '-' && !/^-?\d*\.?\d*$/.test(raw)) return;
                        setEntryQty(raw);
                      }}
                      onFocus={(e) => e.currentTarget.select()}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter') {
                          e.preventDefault();
                          e.stopPropagation();
                          if (e.shiftKey) {
                            refSearch.current?.focus();
                            refSearch.current?.select();
                          } else {
                            refRate.current?.focus();
                            refRate.current?.select();
                          }
                        } else if (e.key === 'Backspace' && (entryQty === '' || entryQty === '0')) {
                          e.preventDefault();
                          e.stopPropagation();
                          refSearch.current?.focus();
                          refSearch.current?.select();
                        }
                      }}
                      aria-label="Entry Quantity"
                      className="w-full h-10 px-2 bg-white border border-[#94A3B8] rounded-[6px] text-[16px] font-mono tabular-nums font-bold text-right text-[#0F172A] disabled:bg-slate-100 disabled:text-slate-500 mas-focus-ring"
                    />
                  </td>

                  <td className="py-1 px-1.5 border-r border-[#E2E8F0]">
                    <div className="flex flex-col items-end gap-0.5">
                      <input
                        ref={!isMobileViewport ? refRate : undefined}
                        type="text"
                        inputMode="decimal"
                        disabled={isSavedOnScreen}
                        value={entryRateStr}
                        onChange={(e) => {
                          const raw = e.target.value;
                          if (raw !== '' && !/^\d*\.?\d*$/.test(raw)) return;
                          setEntryRateStr(raw);
                          setEntryRatePaise(Math.max(0, toPaise(raw || '0')));
                          setIsEntryRateManuallyEdited(true);
                        }}
                        onFocus={(e) => {
                          setIsEditingEntryRate(true);
                          setEntryRateStr((Number(entryRatePaise || 0) / 100).toFixed(2));
                          const input = e.currentTarget;
                          requestAnimationFrame(() => {
                            if (input && document.activeElement === input) input.select();
                          });
                        }}
                        onBlur={() => {
                          setIsEditingEntryRate(false);
                          setEntryRateStr((Number(entryRatePaise || 0) / 100).toFixed(2));
                        }}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter') {
                            e.preventDefault();
                            e.stopPropagation();
                            if (e.shiftKey) {
                              refQty.current?.focus();
                              refQty.current?.select();
                            } else {
                              refDisc.current?.focus();
                              refDisc.current?.select();
                            }
                          } else if (e.key === 'Backspace' && entryRateStr === '') {
                            e.preventDefault();
                            e.stopPropagation();
                            refQty.current?.focus();
                            refQty.current?.select();
                          }
                        }}
                        aria-label="Entry Unit Rate"
                        className="w-full h-9 px-2 bg-white border border-[#E2E8F0] rounded-[6px] text-[15px] font-mono tabular-nums font-semibold text-right text-[#0F172A] disabled:bg-slate-100 disabled:text-slate-500 mas-focus-ring"
                      />
                      {activePrevRateInfo && (
                        <button
                          type="button"
                          tabIndex={-1}
                          data-enter-skip="true"
                          onClick={handleApplyPrevRate}
                          className={`text-[10px] font-mono tabular-nums px-1.5 py-0.5 rounded-full border cursor-pointer transition-colors ${
                            entryRatePaise === activePrevRateInfo.rate_paise
                              ? 'bg-[#EFF6FF] border-[#2563EB]/40 text-[#1D4ED8] font-semibold'
                              : 'bg-amber-50 border-amber-200 text-amber-800 hover:bg-amber-100 font-semibold'
                          }`}
                          title="Apply Customer Previous Rate (Alt+P)"
                        >
                          Prev Rate: {formatINR(activePrevRateInfo.rate_paise)} ({formatShortPrevDate(activePrevRateInfo.invoice_date)})
                        </button>
                      )}
                    </div>
                  </td>

                  <td className="py-1 px-1.5 border-r border-[#E2E8F0]">
                    <div className="flex items-center gap-1">
                      <input
                        ref={!isMobileViewport ? refDisc : undefined}
                        type="number"
                        step="any"
                        min="0"
                        value={entryDiscValue}
                        onChange={(e) => {
                          setEntryDiscValue(e.target.value);
                          setEntryDiscPct(e.target.value);
                        }}
                        onFocus={(e) => e.target.select()}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter') {
                            e.preventDefault();
                            e.stopPropagation();
                            if (e.shiftKey) {
                              refRate.current?.focus();
                              refRate.current?.select();
                            } else {
                              handleAddItem();
                            }
                          } else if (e.key === 'Backspace' && (entryDiscValue === '' || entryDiscValue === '0')) {
                            e.preventDefault();
                            e.stopPropagation();
                            refRate.current?.focus();
                            refRate.current?.select();
                          }
                        }}
                        placeholder="0"
                        aria-label="Entry Discount"
                        className="w-full min-w-[44px] h-9 px-1.5 bg-white border border-[#E2E8F0] rounded-[6px] text-[15px] font-mono tabular-nums font-semibold text-[#B45309] text-right mas-focus-ring"
                      />
                      <button
                        type="button"
                        tabIndex={-1}
                        data-enter-skip="true"
                        onClick={() => setEntryDiscType((prev) => (prev === 'PERCENT' ? 'FLAT' : 'PERCENT'))}
                        className="h-9 px-1.5 rounded-[6px] bg-[#F8FAFC] hover:bg-[#F1F5F9] border border-[#E2E8F0] text-[11px] font-semibold text-[#475569] cursor-pointer shrink-0"
                        title="Toggle Discount Mode (% / ₹)"
                      >
                        {entryDiscType === 'PERCENT' ? '%' : '₹'}
                      </button>
                    </div>
                  </td>

                  {invoiceType === 'PAKKA_GST' && (
                    <td className="py-1 px-2.5 text-right font-mono tabular-nums text-[12px] text-[#475569] border-r border-[#E2E8F0]">
                      {matchedProduct ? (
                        <div>
                          <div className="text-[#0F172A] font-medium">{formatINR(activeEntryPreview.taxPaise, false)}</div>
                          <div className="text-[10px] text-[#64748B]">{activeEntryPreview.gstRate}%</div>
                        </div>
                      ) : (
                        <span className="text-[#94A3B8]">&mdash;</span>
                      )}
                    </td>
                  )}

                  <td className="py-1 px-3 text-right font-mono tabular-nums font-semibold text-[14px] text-[#0F172A] border-r border-[#E2E8F0]">
                    {matchedProduct ? formatINR(activeEntryPreview.totalPaise) : <span className="text-[#94A3B8]">&mdash;</span>}
                  </td>

                  <td className="py-1 pl-2 pr-4 text-center">
                    <button
                      type="button"
                      tabIndex={-1}
                      data-enter-skip="true"
                      onClick={handleAddItem}
                      disabled={!isAddItemReady}
                      className="h-9 w-9 inline-flex items-center justify-center rounded-[6px] bg-[#2563EB] hover:bg-[#1D4ED8] disabled:bg-[#E2E8F0] disabled:text-[#94A3B8] text-white cursor-pointer transition-colors duration-150"
                      title={isAddItemReady ? 'Commit Row (Enter)' : 'Select product to commit'}
                    >
                      <Plus className="w-4 h-4" />
                    </button>
                  </td>
                </tr>

                {items.length === 0 && (
                  <tr>
                    <td
                      colSpan={invoiceType === 'PAKKA_GST' ? 9 : 8}
                      className="py-10 px-4 text-center text-[#475569]"
                    >
                      <p className="font-semibold text-[15px] text-[#0F172A]">Billing Counter is Empty</p>
                      <p className="text-[13px] mt-1 text-[#64748B]">
                        Press <kbd className="bg-[#F8FAFC] border border-[#E2E8F0] px-1.5 py-0.5 rounded font-mono text-[11px] text-[#0F172A]">Enter</kbd> inside the active Product row above to browse items, then advance{' '}
                        <span className="font-mono text-[#0F172A]">Qty &rarr; Rate &rarr; Disc % &rarr; Enter</span>.
                      </p>
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>

          {/* MOBILE (<768px) Inline Add Card + Stacked Line-Item Cards (only central area scrolls) */}
          <div className="md:hidden flex-1 min-h-0 overflow-y-auto p-3 space-y-2.5 bg-[#F8FAFC]">
            {/* Mobile Inline Entry Card */}
            <div className="bg-white border border-[#E2E8F0] rounded-[6px] p-3 space-y-2">
              <div className="relative">
                <Search className="w-4 h-4 text-[#64748B] absolute left-3 top-3.5 pointer-events-none" />
                <input
                  ref={isMobileViewport ? refSearch : undefined}
                  type="text"
                  aria-label="Mobile Product Search Entry Cell"
                  value={searchQuery}
                  onChange={(e) => {
                    const nextVal = e.target.value;
                    setSearchQuery(nextVal);
                    if (matchedProduct) {
                      setMatchedProduct(null);
                      setSelectedVariant(null);
                      setSelectedSize(null);
                      setEntryRatePaise(0);
                      setIsEntryRateManuallyEdited(false);
                      setShowItemOverlay(true);
                    }
                    lastEmptyEnterTimeRef.current = null;
                    exitArmedRef.current = false;
                  }}
                  onFocus={(e) => e.currentTarget.select()}
                  onClick={() => {
                    lastEmptyEnterTimeRef.current = null;
                    exitArmedRef.current = false;
                    setShowItemOverlay(true);
                  }}
                  placeholder="Tap to browse or type product name..."
                  className="w-full min-h-[44px] pl-9 pr-3 bg-white border border-slate-400 rounded-lg text-[16px] font-bold text-slate-900 mas-focus-ring"
                />
              </div>

              {matchedProduct && entryRatePaise < 0 && (
                <div>
                  <span className="inline-flex items-center bg-rose-200 text-rose-950 border border-rose-400 text-[13px] font-bold px-2.5 py-0.5 rounded-full uppercase tracking-wider">
                    RETURN
                  </span>
                </div>
              )}

              <div className="grid grid-cols-3 gap-2">
                <div>
                  <label className="block mas-label mb-1">Unit</label>
                  <AutoCompleteInput
                    inputRef={isMobileViewport ? refUom : undefined}
                    ariaLabel="Mobile Unit of Measure"
                    value={String(selectedTierLevel)}
                    options={activeProductUomOptions}
                    allowCustom={false}
                    disabled={!matchedProduct || activeProductUomOptions.length <= 1}
                    minDropdownWidth={110}
                    className="w-full min-h-[44px] px-2 bg-white border border-[#E2E8F0] rounded-[6px] text-[15px] font-medium text-[#0F172A] disabled:bg-[#F8FAFC]"
                    onChange={(val) => handleSelectTier(parseInt(val, 10) || 1)}
                    onSelectAndAdvance={() => {
                      requestAnimationFrame(() => {
                        refQty.current?.focus();
                        refQty.current?.select();
                      });
                    }}
                  />
                </div>
                <div>
                  <label className="block mas-label mb-1">Qty</label>
                  <input
                    ref={isMobileViewport ? refQty : undefined}
                    type="text"
                    inputMode="decimal"
                    disabled={isSavedOnScreen}
                    value={entryQty}
                    onChange={(e) => {
                      const raw = e.target.value;
                      if (raw !== '' && raw !== '-' && !/^-?\d*\.?\d*$/.test(raw)) return;
                      setEntryQty(raw);
                    }}
                    onFocus={(e) => e.currentTarget.select()}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') {
                        e.preventDefault();
                        e.stopPropagation();
                        refRate.current?.focus();
                        refRate.current?.select();
                      }
                    }}
                    className="w-full min-h-[44px] px-2.5 bg-white border border-[#E2E8F0] rounded-[6px] text-[16px] font-mono tabular-nums font-semibold text-right text-[#0F172A] disabled:bg-slate-100 disabled:text-slate-500"
                  />
                </div>
                <div>
                  <label className="block mas-label mb-1">Rate (₹)</label>
                  <input
                    ref={isMobileViewport ? refRate : undefined}
                    type="text"
                    inputMode="decimal"
                    disabled={isSavedOnScreen}
                    value={entryRateStr}
                    onChange={(e) => {
                      const raw = e.target.value;
                      if (raw !== '' && !/^\d*\.?\d*$/.test(raw)) return;
                      setEntryRateStr(raw);
                      setEntryRatePaise(Math.max(0, toPaise(raw || '0')));
                      setIsEntryRateManuallyEdited(true);
                    }}
                    onFocus={(e) => {
                      setIsEditingEntryRate(true);
                      setEntryRateStr((Number(entryRatePaise || 0) / 100).toFixed(2));
                      const input = e.currentTarget;
                      requestAnimationFrame(() => {
                        if (input && document.activeElement === input) input.select();
                      });
                    }}
                    onBlur={() => {
                      setIsEditingEntryRate(false);
                      setEntryRateStr((Number(entryRatePaise || 0) / 100).toFixed(2));
                    }}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') {
                        e.preventDefault();
                        e.stopPropagation();
                        refDisc.current?.focus();
                        refDisc.current?.select();
                      }
                    }}
                    className="w-full min-h-[44px] px-2.5 bg-white border border-[#E2E8F0] rounded-[6px] text-[16px] font-mono tabular-nums font-semibold text-right text-[#0F172A] disabled:bg-slate-100 disabled:text-slate-500"
                  />
                  {activePrevRateInfo && (
                    <button
                      type="button"
                      tabIndex={-1}
                      data-enter-skip="true"
                      onClick={handleApplyPrevRate}
                      className={`mt-1 w-full text-center text-[11px] font-mono tabular-nums px-2 py-0.5 rounded-full border cursor-pointer ${
                        entryRatePaise === activePrevRateInfo.rate_paise
                          ? 'bg-[#EFF6FF] border-[#2563EB]/40 text-[#1D4ED8] font-semibold'
                          : 'bg-amber-50 border-amber-200 text-amber-800 font-semibold'
                      }`}
                    >
                      Prev Rate: {formatINR(activePrevRateInfo.rate_paise)} ({formatShortPrevDate(activePrevRateInfo.invoice_date)})
                    </button>
                  )}
                </div>
              </div>

              <div className="flex items-end gap-2">
                <div className="flex-1">
                  <label className="block mas-label mb-1">Disc ({entryDiscType === 'PERCENT' ? '%' : '₹'})</label>
                  <div className="flex gap-1">
                    <input
                      ref={isMobileViewport ? refDisc : undefined}
                      type="number"
                      step="any"
                      min="0"
                      value={entryDiscValue}
                      onChange={(e) => {
                        setEntryDiscValue(e.target.value);
                        setEntryDiscPct(e.target.value);
                      }}
                      onFocus={(e) => e.target.select()}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter') {
                          e.preventDefault();
                          e.stopPropagation();
                          handleAddItem();
                        }
                      }}
                      className="w-full min-h-[44px] px-2.5 bg-white border border-[#E2E8F0] rounded-[6px] text-[16px] font-mono tabular-nums font-semibold text-right text-[#B45309]"
                    />
                    <button
                      type="button"
                      tabIndex={-1}
                      data-enter-skip="true"
                      onClick={() => setEntryDiscType((prev) => (prev === 'PERCENT' ? 'FLAT' : 'PERCENT'))}
                      className="min-h-[44px] min-w-[44px] rounded-[6px] border border-[#E2E8F0] bg-[#F8FAFC] text-[#475569] font-semibold"
                    >
                      {entryDiscType === 'PERCENT' ? '%' : '₹'}
                    </button>
                  </div>
                </div>
                <button
                  type="button"
                  tabIndex={-1}
                  data-enter-skip="true"
                  onClick={handleAddItem}
                  disabled={!isAddItemReady}
                  className="min-h-[44px] px-4 rounded-[6px] bg-[#2563EB] hover:bg-[#1D4ED8] disabled:bg-[#E2E8F0] disabled:text-[#94A3B8] text-white font-semibold text-sm inline-flex items-center gap-1.5 cursor-pointer"
                >
                  <Plus className="w-4 h-4" />
                  <span>Add Item</span>
                </button>
              </div>
            </div>

            {items.length === 0 ? (
              <div className="bg-white border border-[#E2E8F0] rounded-[6px] p-6 text-center">
                <p className="font-semibold text-[15px] text-[#0F172A]">Billing Counter is Empty</p>
                <p className="text-[13px] text-[#475569] mt-1">
                  Tap the item search bar above to browse the A&ndash;Z catalog.
                </p>
              </div>
            ) : (
              items.map((item, idx) => (
                <MobileLineItemCard
                  key={`mob-${item.productId}-${item.sizeId || ''}-${item.variantId || ''}-${idx}`}
                  item={item}
                  index={idx}
                  isTaxInvoice={invoiceType === 'PAKKA_GST'}
                  onRemove={handleRemoveItem}
                  onUpdateRate={handleUpdateItemRate}
                  onUpdateQty={handleUpdateItemQty}
                />
              ))
            )}

            {/* Mobile Summary, Adjustments & Flat Logistics Card (<768px) */}
            <div className="bg-white border border-[#E2E8F0] rounded-[6px] p-3 space-y-2.5">
              <div className="flex items-center justify-between text-sm">
                <span className="font-medium text-[#475569]">Subtotal</span>
                <span className="font-mono font-semibold tabular-nums text-[#0F172A]">
                  {formatINR(itemsNetSubtotalPaise)}
                </span>
              </div>

              <div className="grid grid-cols-2 gap-2">
                <div>
                  <div className="flex items-center justify-between mb-1">
                    <label className="mas-label">Discount</label>
                    <button
                      type="button"
                      tabIndex={-1}
                      data-enter-skip="true"
                      onClick={() => setInvoiceDiscountType((prev) => (prev === 'PERCENT' ? 'FLAT_RUPEES' : 'PERCENT'))}
                      className="h-5 px-1.5 rounded border border-[#E2E8F0] bg-[#FFFBEB] text-[#B45309] text-[11px] font-semibold"
                    >
                      {invoiceDiscountType === 'PERCENT' ? '%' : '₹'}
                    </button>
                  </div>
                  <input
                    ref={isMobileViewport ? refAdditionalDiscount : undefined}
                    type="number"
                    step="any"
                    min="0"
                    value={invoiceDiscountValue || ''}
                    onChange={(e) => setInvoiceDiscountValue(parseFloat(e.target.value) || 0)}
                    onFocus={(e) => e.target.select()}
                    placeholder="0"
                    className="w-full min-h-[42px] px-2.5 bg-white border border-[#E2E8F0] rounded-[6px] text-right font-mono tabular-nums font-semibold text-base text-[#B45309] mas-focus-ring"
                  />
                </div>
                <div>
                  <label className="block mas-label mb-1">Freight (₹)</label>
                  <input
                    ref={isMobileViewport ? refFreight : undefined}
                    type="number"
                    step="any"
                    min="0"
                    value={freightChargesRupees}
                    onChange={(e) => setFreightChargesRupees(e.target.value)}
                    onFocus={(e) => e.target.select()}
                    placeholder="0"
                    className="w-full min-h-[42px] px-2.5 bg-white border border-[#E2E8F0] rounded-[6px] text-right font-mono tabular-nums font-semibold text-base text-[#0F172A] mas-focus-ring"
                  />
                </div>
              </div>

              <div>
                <label className="block mas-label mb-1">Packed By</label>
                <AutoCompleteInput
                  inputRef={isMobileViewport ? refPackedByInput : undefined}
                  ariaLabel="Mobile Packed By Staff"
                  value={packedBy}
                  options={packedByOptions}
                  allowCustom={true}
                  maxVisible={40}
                  placeholder="Select or type..."
                  className="w-full min-h-[42px] px-2.5 bg-white border border-[#E2E8F0] rounded-[6px] text-sm font-medium text-[#0F172A] mas-focus-ring"
                  onChange={(val) => setPackedBy(val)}
                />
              </div>

              <div>
                <label className="block mas-label mb-1">Transporter Name</label>
                <input
                  ref={isMobileViewport ? refTransporterName : undefined}
                  type="text"
                  data-enter-skip="true"
                  data-enter-ignore="true"
                  value={transporterName}
                  onChange={(e) => setTransporterName(e.target.value)}
                  placeholder="Transporter name (Optional)"
                  className="w-full min-h-[42px] px-2.5 bg-white border border-[#E2E8F0] rounded-[6px] text-sm font-medium text-[#0F172A] mas-focus-ring"
                />
              </div>

              <div>
                <label className="block mas-label mb-1">Remarks</label>
                <input
                  type="text"
                  data-enter-skip="true"
                  data-enter-ignore="true"
                  value={billRemarks}
                  onChange={(e) => setBillRemarks(e.target.value)}
                  placeholder="Remarks / Notes (Optional)"
                  className="w-full min-h-[42px] px-2.5 bg-white border border-[#E2E8F0] rounded-[6px] text-sm font-medium text-[#0F172A] mas-focus-ring"
                />
              </div>

              {invoiceType === 'PAKKA_GST' && (
                <div className="flex items-center justify-between text-sm pt-1 border-t border-[#E2E8F0]">
                  <span className="text-[#475569]">Tax (GST)</span>
                  <span className="font-mono font-semibold tabular-nums text-[#0F172A]">
                    {formatINR(billFinancials.totalTaxPaise)}
                  </span>
                </div>
              )}
            </div>
          </div>
        </section>

        {/* DESKTOP & TABLET (>=768px): COMPACT HORIZONTAL BOTTOM SUMMARY + CLASSIC SINGLE-ROW ACTION STRIP */}
        <div
          data-final-billing-panel="true"
          data-billing-footer="true"
          aria-label="Billing Summary and Action Strip"
          className="hidden md:flex flex-col shrink-0 bg-white border-t border-[#CBD5E1] select-none w-full min-w-0"
        >
          {/* Zone 3: Bottom Details & Totals Strip (2 Distinct Pastel Cards, Zero Page Scroll) */}
          <div className="px-3 lg:px-4 py-2 bg-sky-50 border-t-2 border-sky-300 flex flex-wrap xl:flex-nowrap items-stretch justify-between gap-2.5 min-w-0">
            {/* Left Card: Teal Metadata & Logistics Grid */}
            <div className="grid grid-cols-3 lg:grid-cols-6 xl:grid-cols-3 gap-x-2 gap-y-1.5 flex-1 min-w-0 xl:max-w-[590px] bg-teal-100/85 border border-teal-300 rounded-xl p-2">
              <div className="flex items-center justify-between px-2.5 h-10 bg-white border border-teal-300 rounded-lg">
                <span className="text-[14px] font-bold text-slate-800">Items</span>
                <span className="font-mono font-extrabold text-[16px] tabular-nums text-slate-900">
                  {items.length}
                </span>
              </div>

              <div className="flex items-center justify-between px-2.5 h-10 bg-white border border-teal-300 rounded-lg">
                <span className="text-[14px] font-bold text-slate-800">Qty</span>
                <span className="font-mono font-extrabold text-[16px] tabular-nums text-slate-900">
                  {items.reduce((acc, it) => acc + it.quantity, 0)}
                </span>
              </div>

              <div className="flex items-center gap-1 min-w-0">
                <AutoCompleteInput
                  ariaLabel="Payment Mode"
                  data-enter-skip="true"
                  value={paymentMode}
                  options={paymentModeOptions}
                  allowCustom={false}
                  maxVisible={40}
                  minDropdownWidth={165}
                  containerClassName="w-full min-w-0"
                  className="h-10 w-full bg-white border border-teal-300 px-2.5 rounded-lg font-bold text-slate-900 text-[15px] mas-focus-ring"
                  onChange={(val) => {
                    if (val) setPaymentMode(val as any);
                  }}
                  onSelectAndAdvance={() => {
                    requestAnimationFrame(() => {
                      focusDiscountPercent();
                    });
                  }}
                />
              </div>

              <AutoCompleteInput
                inputRef={!isMobileViewport ? refPackedByInput : undefined}
                data-bill-summary="packed-by"
                data-enter-skip="true"
                ariaLabel="Packed By Staff"
                value={packedBy}
                options={packedByOptions}
                allowCustom={true}
                maxVisible={40}
                minDropdownWidth={210}
                placeholder="Packed By..."
                title="Packed By"
                containerClassName="w-full min-w-0"
                disabled={isSavedOnScreen}
                className="w-full min-w-0 h-10 bg-white border border-teal-300 rounded-lg px-2.5 text-[15px] font-semibold text-slate-900 disabled:bg-slate-100 disabled:text-slate-500 mas-focus-ring truncate"
                onChange={(val) => setPackedBy(val)}
                onSelectAndAdvance={() => {
                  requestAnimationFrame(() => {
                    if (!focusTransporterName()) {
                      focusPrimarySaveOrPrint();
                    }
                  });
                }}
                onShiftEnter={() => {
                  if (!focusFreight()) {
                    if (!focusDiscountRupees()) {
                      focusDiscountPercent();
                    }
                  }
                }}
              />

              <input
                id="billing-transporter-name"
                ref={!isMobileViewport ? refTransporterName : undefined}
                data-bill-summary="transporter"
                type="text"
                disabled={isSavedOnScreen}
                aria-label="Transport Name"
                data-enter-skip="true"
                data-enter-ignore="true"
                value={transporterName}
                onChange={(e) => setTransporterName(e.target.value)}
                onFocus={(e) => e.target.select()}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    e.preventDefault();
                    e.stopPropagation();
                    if (e.shiftKey) {
                      focusPackedBy();
                    } else {
                      focusPrimarySaveOrPrint();
                    }
                  } else if (e.key === 'Backspace' && !transporterName) {
                    e.preventDefault();
                    e.stopPropagation();
                    focusPackedBy();
                  }
                }}
                placeholder="Transport..."
                title="Transporter Name"
                className="w-full h-9 bg-white border border-[#CBD5E1] rounded-[6px] px-2.5 text-sm font-semibold text-[#0F172A] mas-focus-ring"
              />

              <input
                id="billing-summary-remarks"
                type="text"
                disabled={isSavedOnScreen}
                aria-label="Remarks"
                data-enter-skip="true"
                data-enter-ignore="true"
                value={billRemarks}
                onChange={(e) => setBillRemarks(e.target.value)}
                onFocus={(e) => e.target.select()}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    e.preventDefault();
                    e.stopPropagation();
                    if (e.shiftKey) {
                      if (!focusTransporterName()) {
                        focusPackedBy();
                      }
                    } else {
                      focusPrimarySaveOrPrint();
                    }
                  }
                }}
                placeholder="Remarks..."
                title="Bill Remarks / Notes"
                className="w-full h-9 bg-white border border-[#CBD5E1] rounded-[6px] px-2.5 text-sm font-semibold text-[#0F172A] mas-focus-ring"
              />
            </div>

            {/* Right Card: Amber Financial Summary + Standout Emerald Net Total */}
            <div className="flex flex-wrap lg:flex-nowrap items-end justify-end gap-3 shrink-0 ml-auto bg-amber-100 border border-amber-300 rounded-xl p-2">
              {/* Total Amount (Subtotal) */}
              <div className="shrink-0 px-1">
                <div className="text-[14px] font-bold text-slate-800 leading-tight">
                  Subtotal
                </div>
                <div className="h-10 flex items-center text-[18px] font-mono font-extrabold tabular-nums text-slate-900 whitespace-nowrap">
                  {formatINR(itemsNetSubtotalPaise)}
                </div>
              </div>

              {/* Discount (% and ₹ synced via decimal.js) */}
              <div className="shrink-0">
                <div className="flex items-center justify-between gap-1.5 mb-0.5">
                  <label
                    htmlFor="billing-summary-discount"
                    className="text-[11px] font-bold uppercase tracking-wide text-[#475569] cursor-pointer"
                    title="Discount (F6)"
                  >
                    Discount
                  </label>
                  {billFinancials.invoiceDiscountPaise > 0 && (
                    <span className="text-xs font-mono tabular-nums font-bold text-[#B45309] whitespace-nowrap">
                      -{formatINR(billFinancials.invoiceDiscountPaise, false)}
                    </span>
                  )}
                </div>
                <div className="flex items-center gap-1">
                  <div className="relative flex items-center">
                    <input
                      id="billing-summary-discount"
                      ref={!isMobileViewport ? refAdditionalDiscount : undefined}
                      data-bill-summary="discount"
                      data-enter-ignore="true"
                      type="number"
                      step="any"
                      min="0"
                      max="100"
                      disabled={isSavedOnScreen}
                      value={discountPercentText}
                      onChange={(e) => handleDiscountPercentChange(e.target.value)}
                      onFocus={(e) => e.target.select()}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter') {
                          e.preventDefault();
                          e.stopPropagation();
                          if (e.shiftKey) {
                            refSearch.current?.focus();
                            refSearch.current?.select();
                          } else if (!focusDiscountRupees()) {
                            if (!focusFreight()) {
                              focusPackedByOrNext();
                            }
                          }
                        } else if (e.key === 'Backspace' && !discountPercentText) {
                          e.preventDefault();
                          e.stopPropagation();
                          refSearch.current?.focus();
                          refSearch.current?.select();
                        }
                      }}
                      placeholder="%"
                      aria-label="Discount Percent"
                      className="w-16 h-9 bg-white border border-[#CBD5E1] rounded-[6px] pl-1.5 pr-4 text-right font-mono tabular-nums font-bold text-[15px] text-[#B45309] mas-focus-ring"
                    />
                    <span className="absolute right-1.5 text-[11px] font-bold text-[#B45309] pointer-events-none">%</span>
                  </div>
                  <div className="relative flex items-center">
                    <span className="absolute left-1.5 text-[11px] font-bold text-[#B45309] pointer-events-none">₹</span>
                    <input
                      id="billing-summary-discount-rs"
                      ref={!isMobileViewport ? refDiscountRupees : undefined}
                      data-bill-summary="discount-rs"
                      data-enter-ignore="true"
                      type="number"
                      step="any"
                      min="0"
                      disabled={isSavedOnScreen}
                      value={discountRupeesText}
                      onChange={(e) => handleDiscountRupeesChange(e.target.value)}
                      onFocus={(e) => e.target.select()}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter') {
                          e.preventDefault();
                          e.stopPropagation();
                          if (e.shiftKey) {
                            focusDiscountPercent();
                          } else if (!focusFreight()) {
                            focusPackedByOrNext();
                          }
                        } else if (e.key === 'Backspace' && !discountRupeesText) {
                          e.preventDefault();
                          e.stopPropagation();
                          focusDiscountPercent();
                        }
                      }}
                      placeholder="₹"
                      aria-label="Discount Rupees"
                      className="w-20 h-9 bg-white border border-[#CBD5E1] rounded-[6px] pl-4 pr-1.5 text-right font-mono tabular-nums font-bold text-[15px] text-[#B45309] mas-focus-ring"
                    />
                  </div>
                </div>
              </div>

              {/* Tax (GST) — strictly ONLY in Tax Invoice (PAKKA_GST) mode */}
              {invoiceType === 'PAKKA_GST' && (
                <div className="shrink-0">
                  <label className="flex items-center gap-1 mb-0.5 text-[11px] font-bold uppercase tracking-wide text-[#475569] cursor-pointer hover:text-[#0F172A]">
                    <input
                      type="checkbox"
                      tabIndex={-1}
                      data-enter-skip="true"
                      checked={applyFreightTransportGst}
                      onChange={(e) => setApplyFreightTransportGst(e.target.checked)}
                      className="w-3.5 h-3.5 text-[#2563EB] rounded cursor-pointer"
                      title="Include GST on Freight"
                    />
                    <span>Tax (GST)</span>
                  </label>
                  <div
                    className="h-9 flex items-center gap-1 text-base font-mono font-bold tabular-nums text-[#0F172A] whitespace-nowrap"
                    title={
                      igstPaise > 0
                        ? `Taxable ${formatINR(billFinancials.effectiveTaxablePaise)} • IGST ${formatINR(igstPaise)}`
                        : `Taxable ${formatINR(billFinancials.effectiveTaxablePaise)} • CGST ${formatINR(cgstPaise)} + SGST ${formatINR(sgstPaise)}`
                    }
                  >
                    <span>{formatINR(billFinancials.totalTaxPaise)}</span>
                    <span className="text-[11px] font-semibold text-[#64748B]">
                      {igstPaise > 0 ? '(I)' : '(C+S)'}
                    </span>
                  </div>
                </div>
              )}

              {/* Other Charges / Freight */}
              <div className="shrink-0">
                <label
                  htmlFor="billing-summary-freight"
                  className="block mb-0.5 text-[11px] font-bold uppercase tracking-wide text-[#475569] whitespace-nowrap"
                >
                  Other Charges / Freight
                </label>
                <input
                  id="billing-summary-freight"
                  ref={!isMobileViewport ? refFreight : undefined}
                  data-bill-summary="freight"
                  data-enter-ignore="true"
                  type="number"
                  step="any"
                  min="0"
                  disabled={isSavedOnScreen}
                  value={freightChargesRupees}
                  onChange={(e) => setFreightChargesRupees(e.target.value)}
                  onFocus={(e) => e.target.select()}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') {
                      e.preventDefault();
                      e.stopPropagation();
                      if (e.shiftKey) {
                        if (!focusDiscountRupees()) {
                          focusDiscountPercent();
                        }
                      } else {
                        focusPackedByOrNext();
                      }
                    } else if (e.key === 'Backspace' && (!freightChargesRupees || freightChargesRupees === '')) {
                      e.preventDefault();
                      e.stopPropagation();
                      if (!focusDiscountRupees()) {
                        focusDiscountPercent();
                      }
                    }
                  }}
                  placeholder="0"
                  className="w-24 h-9 bg-white border border-[#CBD5E1] rounded-[6px] px-2 text-right font-mono tabular-nums font-bold text-[15px] text-[#0F172A] mas-focus-ring"
                />
              </div>

              {profileConfig.enable_advanced_tax_invoice && invoiceType === 'PAKKA_GST' && (
                <>
                  <div className="shrink-0">
                    <label className="block mb-0.5 text-[11px] font-bold uppercase tracking-wide text-[#475569] whitespace-nowrap">
                      Freight GST %
                    </label>
                    <div className="inline-flex h-9 rounded-[6px] border border-[#CBD5E1] bg-white overflow-hidden">
                      {[0, 5, 12, 18, 28].map((slab) => {
                        const active = (applyFreightTransportGst ? Number(freightGstRate) : 0) === slab;
                        return (
                          <button
                            key={slab}
                            type="button"
                            data-enter-ignore="true"
                            onClick={() => {
                              setFreightGstRate(slab);
                              savedTaxFreightGstRateRef.current = slab;
                              setApplyFreightTransportGst(slab > 0);
                            }}
                            className={`px-2 font-mono text-xs font-bold cursor-pointer transition-colors ${
                              active
                                ? 'bg-[#2563EB] text-white'
                                : 'bg-white text-[#0F172A] hover:bg-[#F8FAFC]'
                            }`}
                          >
                            {slab}%
                          </button>
                        );
                      })}
                    </div>
                  </div>
                  <div className="shrink-0">
                    <label className="block mb-0.5 text-[11px] font-bold uppercase tracking-wide text-[#475569] whitespace-nowrap">
                      E-Way Bill No.
                    </label>
                    <input
                      data-enter-ignore="true"
                      type="text"
                      value={ewayBillNo}
                      onChange={(e) => setEwayBillNo(e.target.value)}
                      placeholder="12-digit EWB"
                      className="w-28 h-9 bg-white border border-[#CBD5E1] rounded-[6px] px-2 font-mono text-xs font-semibold text-[#0F172A]"
                    />
                  </div>
                  <label className="shrink-0 inline-flex items-center gap-1.5 h-9 px-2.5 mt-4 rounded-[6px] border border-[#CBD5E1] bg-white text-xs font-semibold text-[#0F172A] cursor-pointer whitespace-nowrap">
                    <input
                      type="checkbox"
                      checked={showStampSignature}
                      onChange={(e) => setShowStampSignature(e.target.checked)}
                      className="accent-[#2563EB]"
                    />
                    <span>Stamp &amp; Sign</span>
                  </label>
                  <label className="shrink-0 inline-flex items-center gap-1.5 h-9 px-2.5 mt-4 rounded-[6px] border border-[#CBD5E1] bg-white text-xs font-semibold text-[#0F172A] cursor-pointer whitespace-nowrap">
                    <input
                      type="checkbox"
                      checked={showBankDetails}
                      onChange={(e) => setShowBankDetails(e.target.checked)}
                      className="accent-[#2563EB]"
                    />
                    <span>Show Bank Details</span>
                  </label>
                </>
              )}

              {/* Highlighted Net Total Box */}
              <div className="shrink-0 text-right px-4 py-1.5 rounded-xl bg-emerald-200 border-2 border-emerald-500 text-emerald-950 min-w-[175px]">
                <div className="flex items-center justify-end gap-1.5">
                  <span className="text-[14px] font-extrabold uppercase tracking-wider text-emerald-950">
                    Net Total
                  </span>
                  <span
                    className={`px-2 py-0.5 rounded-full text-[13px] font-bold border ${
                      invoiceType === 'PAKKA_GST'
                        ? 'bg-blue-200 text-blue-950 border-blue-400'
                        : 'bg-amber-200 text-amber-950 border-amber-400'
                    }`}
                  >
                    {invoiceType === 'PAKKA_GST' ? 'Tax Invoice' : 'Estimate Memo'}
                  </span>
                </div>
                <div className="text-[26px] font-extrabold font-mono tabular-nums text-emerald-950 leading-tight mt-0.5 whitespace-nowrap">
                  {formatINR(roundedTotalPaise)}
                </div>
              </div>
            </div>
          </div>

          {/* Zone 4: Single-Row Bottom Action Bar */}
          <div className="px-2.5 py-2 bg-slate-200 border-t-2 border-slate-300 flex items-center justify-between gap-1.5 min-w-0 w-full overflow-hidden">
            <div className="flex items-center gap-1 xl:gap-1.5 overflow-hidden min-w-0 w-full py-0.5">
              <button
                ref={!isMobileViewport ? refCheckoutBtn : undefined}
                type="button"
                data-enter-ignore="true"
                onClick={handleSaveOnly}
                disabled={isSavedOnScreen || items.length === 0 || isReadOnlyLicense || !canCreateCurrentVoucher || editingInvoiceIsConverted}
                onKeyDown={(e) => {
                  if (e.shiftKey && e.key === 'Enter') {
                    e.preventDefault();
                    e.stopPropagation();
                    if (!focusTransporterName()) {
                      if (!focusPackedBy()) {
                        focusFreight();
                      }
                    }
                  } else if (e.key === 'Enter') {
                    e.preventDefault();
                    e.stopPropagation();
                    if (!isSavedOnScreen && items.length > 0 && !isReadOnlyLicense && canCreateCurrentVoucher && !editingInvoiceIsConverted) {
                      handleSaveOnly();
                    } else if (isSavedOnScreen) {
                      refPrintBtn.current?.focus();
                    }
                  }
                }}
                className="px-2.5 xl:px-3.5 py-2 bg-emerald-600 hover:bg-emerald-700 disabled:bg-slate-300 disabled:text-slate-500 disabled:cursor-not-allowed text-white font-bold rounded-lg inline-flex items-center gap-1.5 text-[15px] cursor-pointer transition-colors whitespace-nowrap shrink-0"
                title={
                  isReadOnlyLicense
                    ? 'Operating in Read-Only Mode'
                    : editingInvoiceIsConverted
                      ? 'Converted Estimate Memos are read-only'
                      : isSavedOnScreen
                        ? 'Already saved — edit any field to update or click New for a fresh bill'
                        : editingInvoiceId
                          ? 'Update Saved Document (F4)'
                          : 'Save Document (F4)'
                }
              >
                <Save className="w-4 h-4" />
                <span>{isSavedOnScreen ? 'Saved' : editingInvoiceId ? 'Update (F4)' : 'Save (F4)'}</span>
              </button>

              <button
                ref={newButtonRef}
                type="button"
                tabIndex={-1}
                data-enter-skip="true"
                onClick={() => void handleResetBill()}
                className="px-2.5 xl:px-3.5 py-2 bg-blue-600 hover:bg-blue-700 text-white font-bold rounded-lg inline-flex items-center gap-1 text-[15px] cursor-pointer whitespace-nowrap shrink-0 focus:outline-none focus:ring-4 focus:ring-slate-900 focus:ring-offset-2"
                title="Reset Screen for a New Bill"
              >
                <PlusCircle className="w-4 h-4" />
                <span>New</span>
              </button>

              {editingInvoiceId && !isSavedOnScreen && (
                <button
                  type="button"
                  tabIndex={-1}
                  data-enter-skip="true"
                  onClick={() => {
                    setIsSavedOnScreen(true);
                    setModifyPinUnlock(null);
                    setPendingUpdateAfterPin(null);
                    setAlertMessage(`Locked Memo #${invoiceNumber} (edit cancelled).`);
                    setTimeout(() => setAlertMessage(null), 3000);
                  }}
                  className="px-2.5 xl:px-3 py-2 bg-amber-100 hover:bg-amber-200 border border-amber-400 text-amber-950 font-bold rounded-lg inline-flex items-center gap-1 text-[14px] cursor-pointer whitespace-nowrap shrink-0"
                  title="Cancel Edit & Re-Lock Read-Only Mode"
                >
                  <X className="w-4 h-4" />
                  <span>Cancel Edit</span>
                </button>
              )}

              <button
                type="button"
                tabIndex={-1}
                data-enter-skip="true"
                disabled={Boolean(editingInvoiceId && editingInvoiceIsConverted)}
                onClick={handleModifyAction}
                className="px-2.5 xl:px-3 py-2 bg-white hover:bg-slate-100 border border-slate-400 disabled:opacity-45 text-slate-900 font-bold rounded-lg inline-flex items-center gap-1 text-[15px] cursor-pointer whitespace-nowrap shrink-0"
                title={editingInvoiceId ? 'Edit Loaded Document' : 'Pick Saved Document to Modify'}
              >
                <Pencil className="w-4 h-4 text-slate-700" />
                <span>Modify</span>
              </button>

              <button
                type="button"
                tabIndex={-1}
                data-enter-skip="true"
                onClick={() => setShowBillSearchModal(true)}
                className="px-2.5 xl:px-3 py-2 bg-white hover:bg-slate-100 border border-slate-400 text-slate-900 font-bold rounded-lg inline-flex items-center gap-1 text-[15px] cursor-pointer whitespace-nowrap shrink-0"
                title="Search & Load Saved Bills / Memos"
              >
                <Search className="w-4 h-4 text-blue-700" />
                <span>Search</span>
              </button>

              <button
                ref={!isMobileViewport ? refPrintBtn : undefined}
                type="button"
                tabIndex={-1}
                data-enter-skip="true"
                data-enter-ignore="true"
                onClick={handlePrintCurrentAction}
                onKeyDown={(e) => {
                  if (e.shiftKey && e.key === 'Enter') {
                    e.preventDefault();
                    e.stopPropagation();
                    if (!focusTransporterName()) {
                      focusPackedBy();
                    }
                  } else if (e.key === 'Enter') {
                    e.preventDefault();
                    e.stopPropagation();
                    handlePrintCurrentAction();
                  }
                }}
                disabled={items.length === 0 && !lastSavedBillData}
                className="px-2.5 xl:px-3.5 py-2 bg-slate-800 hover:bg-slate-900 disabled:bg-slate-300 disabled:text-slate-500 text-white font-bold rounded-lg inline-flex items-center gap-1 text-[15px] cursor-pointer whitespace-nowrap shrink-0"
                title="Print Document"
              >
                <Printer className="w-4 h-4" />
                <span>Print</span>
              </button>

              <button
                type="button"
                tabIndex={-1}
                data-enter-skip="true"
                onClick={handleOpenPreview}
                disabled={items.length === 0}
                className="px-2.5 xl:px-3 py-2 bg-white hover:bg-slate-100 border border-slate-400 disabled:opacity-45 text-slate-900 font-bold rounded-lg inline-flex items-center gap-1 text-[15px] cursor-pointer whitespace-nowrap shrink-0"
                title="Preview Document (F10)"
              >
                <Eye className="w-4 h-4 text-slate-700" />
                <span>Preview</span>
              </button>

              <button
                type="button"
                tabIndex={-1}
                data-enter-skip="true"
                onClick={handleOpenSelectedPartyLedger}
                className="px-2.5 xl:px-3 py-2 bg-white hover:bg-slate-100 border border-slate-400 text-slate-900 font-bold rounded-lg inline-flex items-center gap-1 text-[15px] cursor-pointer whitespace-nowrap shrink-0"
                title="Open Selected Customer Ledger"
              >
                <BookOpen className="w-4 h-4 text-amber-700" />
                <span>Ledger</span>
              </button>

              <button
                type="button"
                tabIndex={-1}
                data-enter-skip="true"
                onClick={() => handleDispatchBillWhatsApp()}
                disabled={!canDispatchWhatsApp || (items.length === 0 && !lastSavedBillData)}
                className="px-2.5 xl:px-3.5 py-2 bg-emerald-200 hover:bg-emerald-300 border border-emerald-400 disabled:opacity-45 text-emerald-950 font-bold rounded-lg inline-flex items-center gap-1 text-[15px] cursor-pointer whitespace-nowrap shrink-0"
                title="Send PDF & Message via WhatsApp (Alt+W)"
              >
                <MessageCircle className="w-4 h-4" />
                <span>WhatsApp</span>
              </button>

              <button
                type="button"
                tabIndex={-1}
                data-enter-skip="true"
                onClick={handleDownloadDirectPdf}
                disabled={items.length === 0 && !lastSavedBillData}
                className="px-2.5 xl:px-3 py-2 bg-white hover:bg-slate-100 border border-slate-400 disabled:opacity-45 text-slate-900 font-bold rounded-lg inline-flex items-center gap-1 text-[15px] cursor-pointer whitespace-nowrap shrink-0"
                title="Download PDF"
              >
                <Download className="w-4 h-4 text-blue-700" />
                <span>PDF</span>
              </button>

              <button
                type="button"
                tabIndex={-1}
                data-enter-skip="true"
                disabled={navLoading}
                onClick={() => void handleNavigateSavedBill('PREV')}
                className="px-2 xl:px-2.5 py-2 bg-white hover:bg-slate-100 border border-slate-400 rounded-lg text-[15px] font-bold text-slate-900 inline-flex items-center gap-0.5 cursor-pointer disabled:opacity-50 whitespace-nowrap shrink-0"
                title="Load Previous Saved Bill"
              >
                <ChevronLeft className="w-4 h-4" />
                <span>Prev</span>
              </button>

              <button
                type="button"
                tabIndex={-1}
                data-enter-skip="true"
                disabled={navLoading}
                onClick={() => void handleNavigateSavedBill('NEXT')}
                className="px-2 xl:px-2.5 py-2 bg-white hover:bg-slate-100 border border-slate-400 rounded-lg text-[15px] font-bold text-slate-900 inline-flex items-center gap-0.5 cursor-pointer disabled:opacity-50 whitespace-nowrap shrink-0"
                title="Load Next Saved Bill"
              >
                <span>Next</span>
                <ChevronRight className="w-4 h-4" />
              </button>

              <button
                type="button"
                tabIndex={-1}
                data-enter-skip="true"
                disabled={!editingInvoiceId || editingInvoiceIsConverted || editingInvoiceStatus !== 'ACTIVE' || isReadOnlyLicense}
                onClick={() => setShowPinDeleteModal(true)}
                className="ml-auto px-2 xl:px-3 py-1.5 bg-rose-600 hover:bg-rose-700 disabled:bg-slate-300 disabled:text-slate-500 disabled:cursor-not-allowed rounded-lg text-[14px] xl:text-[15px] font-bold text-white inline-flex items-center gap-1 cursor-pointer whitespace-nowrap shrink-0"
                title="Delete Saved Document (Requires Owner Approval PIN)"
              >
                <Trash2 className="w-4 h-4" />
                <span>Delete</span>
              </button>

              <button
                type="button"
                tabIndex={-1}
                data-enter-skip="true"
                onClick={() => {
                  if (!isSavedOnScreen && items.length > 0) {
                    if (!window.confirm('Discard unsaved bill changes and close?')) {
                      return;
                    }
                  }
                  router.push('/');
                }}
                className="px-2 xl:px-3 py-1.5 bg-white hover:bg-rose-50 border-2 border-slate-400 hover:border-rose-400 text-slate-900 hover:text-rose-900 rounded-lg text-[14px] xl:text-[15px] font-bold inline-flex items-center gap-1 cursor-pointer whitespace-nowrap shrink-0"
                title="Close Billing and return to MAS home"
              >
                <X className="w-4 h-4" />
                <span>Close</span>
              </button>
            </div>
          </div>
        </div>

        {/* MOBILE (<768px) COMPACT BOTTOM SUMMARY & ACTION STRIP (Inside zero-scroll flex shell) */}
        <div
          data-billing-footer="true"
          className="md:hidden shrink-0 bg-white border-t border-[#CBD5E1] px-3 py-2 flex flex-col gap-1.5 no-print"
        >
          <div className="flex items-center justify-between gap-2">
            <div className="min-w-0 flex items-center gap-1.5">
              <span
                className={`text-[10px] font-bold px-2 py-0.5 rounded-full ${
                  invoiceType === 'PAKKA_GST'
                    ? 'bg-[#EFF6FF] text-[#2563EB]'
                    : 'bg-[#F1F5F9] text-[#0F172A]'
                }`}
              >
                {invoiceType === 'PAKKA_GST' ? 'Tax Invoice' : 'Estimate Memo'}
              </span>
              <span className="text-xs text-[#475569] font-semibold">
                {items.length} items &bull; Qty {items.reduce((acc, it) => acc + it.quantity, 0)}
              </span>
            </div>
            <div className="text-lg font-extrabold font-mono tabular-nums text-[#0F172A]">
              Net: {formatINR(roundedTotalPaise)}
            </div>
          </div>
          <div className="flex items-center gap-1.5 overflow-x-auto pb-0.5">
            <button
              type="button"
              onClick={handleSaveOnly}
              disabled={isSavedOnScreen || items.length === 0 || isReadOnlyLicense || !canCreateCurrentVoucher || editingInvoiceIsConverted}
              className="min-h-[38px] px-3 rounded-[6px] bg-[#2563EB] disabled:bg-[#E2E8F0] disabled:text-[#94A3B8] text-white font-bold text-xs inline-flex items-center gap-1 shrink-0"
            >
              <Save className="w-3.5 h-3.5" />
              <span>{isSavedOnScreen ? 'Saved' : editingInvoiceId ? 'Update (F4)' : 'Save (F4)'}</span>
            </button>
            <button
              type="button"
              tabIndex={-1}
              data-enter-skip="true"
              onClick={() => void handleResetBill()}
              className="min-h-[38px] px-2.5 rounded-[6px] bg-white border border-[#CBD5E1] text-[#1D4ED8] font-semibold text-xs inline-flex items-center gap-1 shrink-0"
            >
              <PlusCircle className="w-3.5 h-3.5" />
              <span>New</span>
            </button>
            <button
              type="button"
              tabIndex={-1}
              data-enter-skip="true"
              onClick={() => setShowBillSearchModal(true)}
              className="min-h-[38px] px-2.5 rounded-[6px] bg-white border border-[#CBD5E1] text-[#0F172A] font-semibold text-xs inline-flex items-center gap-1 shrink-0"
            >
              <Search className="w-3.5 h-3.5" />
              <span>Search</span>
            </button>
            <button
              type="button"
              tabIndex={-1}
              data-enter-skip="true"
              onClick={handlePrintCurrentAction}
              disabled={items.length === 0 && !lastSavedBillData}
              className="min-h-[38px] px-2.5 rounded-[6px] bg-[#0F172A] disabled:opacity-45 text-white font-semibold text-xs inline-flex items-center gap-1 shrink-0"
            >
              <Printer className="w-3.5 h-3.5" />
              <span>Print</span>
            </button>
            <button
              type="button"
              tabIndex={-1}
              data-enter-skip="true"
              onClick={handleOpenPreview}
              disabled={items.length === 0}
              className="min-h-[38px] px-2.5 rounded-[6px] bg-white border border-[#CBD5E1] disabled:opacity-45 text-[#0F172A] font-semibold text-xs inline-flex items-center gap-1 shrink-0"
            >
              <Eye className="w-3.5 h-3.5" />
              <span>Preview</span>
            </button>
            <button
              type="button"
              tabIndex={-1}
              data-enter-skip="true"
              onClick={handleDownloadDirectPdf}
              disabled={items.length === 0 && !lastSavedBillData}
              className="min-h-[38px] px-2.5 rounded-[6px] bg-white border border-[#CBD5E1] disabled:opacity-45 text-[#0F172A] font-semibold text-xs inline-flex items-center gap-1 shrink-0"
            >
              <Download className="w-3.5 h-3.5" />
              <span>PDF</span>
            </button>
            <button
              type="button"
              tabIndex={-1}
              data-enter-skip="true"
              onClick={() => handleDispatchBillWhatsApp()}
              disabled={!canDispatchWhatsApp || (items.length === 0 && !lastSavedBillData)}
              className="min-h-[38px] px-2.5 rounded-[6px] bg-white border border-[#CBD5E1] disabled:opacity-45 text-[#047857] font-semibold text-xs inline-flex items-center gap-1 shrink-0"
            >
              <MessageCircle className="w-3.5 h-3.5" />
              <span>WhatsApp</span>
            </button>
            <button
              type="button"
              tabIndex={-1}
              data-enter-skip="true"
              onClick={handleOpenSelectedPartyLedger}
              className="min-h-[38px] px-2.5 rounded-[6px] bg-white border border-[#CBD5E1] text-[#0F172A] font-semibold text-xs inline-flex items-center gap-1 shrink-0"
            >
              <BookOpen className="w-3.5 h-3.5" />
              <span>Ledger</span>
            </button>
          </div>
        </div>
      </div>

      {/* Compact Post-Save "Print Memo?" Prompt -> Auto-Focuses New Button */}
      {showPrintPromptModal && pendingPromptPrintData && (
        <div
          className="fixed inset-0 z-[75] flex items-center justify-center bg-slate-900/55 p-4"
          onKeyDown={(e) => {
            if (e.key === 'Escape') {
              e.preventDefault();
              e.stopPropagation();
              setShowPrintPromptModal(false);
              setPendingPromptPrintData(null);
              focusNewButton();
            } else if (e.key === 'Enter') {
              e.preventDefault();
              e.stopPropagation();
              const dataToPrint = pendingPromptPrintData;
              const cfg = loadWorkstationPrinterConfig();
              const defaultTarget: PrintPaperFormat =
                dataToPrint.invoiceType === 'PAKKA_GST' ? cfg.taxInvoiceFormat : cfg.estimateMemoFormat;
              setShowPrintPromptModal(false);
              setPendingPromptPrintData(null);
              void dispatchBillPrint(dataToPrint, defaultTarget).finally(() => {
                focusNewButton();
              });
              if (typeof window !== 'undefined') {
                const refocusOnReturn = () => {
                  focusNewButton();
                  window.removeEventListener('focus', refocusOnReturn);
                  window.removeEventListener('afterprint', refocusOnReturn);
                };
                window.addEventListener('focus', refocusOnReturn, { once: true });
                window.addEventListener('afterprint', refocusOnReturn, { once: true });
              }
            }
          }}
        >
          <div className="bg-white border-2 border-sky-300 rounded-xl shadow-2xl w-full max-w-sm overflow-hidden">
            <div className="bg-sky-100 border-b-2 border-sky-200 px-4 py-3 flex items-center gap-2 text-slate-900">
              <Printer className="w-5 h-5 text-blue-700 shrink-0" />
              <h2 className="text-[17px] font-extrabold leading-tight">
                {pendingPromptPrintData.invoiceType === 'PAKKA_GST' ? 'Print Tax Invoice?' : 'Print Memo?'}
              </h2>
            </div>
            <div className="p-4 space-y-4">
              <p className="text-[15px] font-semibold text-slate-800">
                #{pendingPromptPrintData.invoiceNumber} saved &amp; locked for{' '}
                <span className="font-bold text-slate-950">{pendingPromptPrintData.customerName}</span>.
              </p>
              <div className="flex items-center justify-end gap-2">
                <button
                  type="button"
                  onClick={() => {
                    setShowPrintPromptModal(false);
                    setPendingPromptPrintData(null);
                    focusNewButton();
                  }}
                  className="h-10 px-4 rounded-lg border-2 border-slate-300 bg-white hover:bg-slate-100 text-[15px] font-bold text-slate-800 cursor-pointer"
                >
                  No (Esc)
                </button>
                <button
                  ref={printPromptYesRef}
                  type="button"
                  autoFocus
                  onClick={() => {
                    const dataToPrint = pendingPromptPrintData;
                    const cfg = loadWorkstationPrinterConfig();
                    const defaultTarget: PrintPaperFormat =
                      dataToPrint.invoiceType === 'PAKKA_GST' ? cfg.taxInvoiceFormat : cfg.estimateMemoFormat;
                    setShowPrintPromptModal(false);
                    setPendingPromptPrintData(null);
                    void dispatchBillPrint(dataToPrint, defaultTarget).finally(() => {
                      focusNewButton();
                    });
                    if (typeof window !== 'undefined') {
                      const refocusOnReturn = () => {
                        focusNewButton();
                        window.removeEventListener('focus', refocusOnReturn);
                        window.removeEventListener('afterprint', refocusOnReturn);
                      };
                      window.addEventListener('focus', refocusOnReturn, { once: true });
                      window.addEventListener('afterprint', refocusOnReturn, { once: true });
                    }
                  }}
                  className="h-10 px-5 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white text-[15px] font-bold inline-flex items-center gap-1.5 cursor-pointer focus:outline-none focus:ring-2 focus:ring-emerald-900"
                >
                  <Printer className="w-4 h-4" />
                  <span>Yes (Enter)</span>
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Quick Create Customer Modal */}
      {showQuickCreateCustomerModal && (
        <QuickCreateCustomerModal
          initialName={quickCreateCustomerName}
          onCreated={(newParty) => {
            setParties((prev) => [newParty, ...prev]);
            setShowQuickCreateCustomerModal(false);
            handleSelectParty(newParty);
          }}
          onClose={() => {
            setShowQuickCreateCustomerModal(false);
            refCustomer.current?.focus();
          }}
        />
      )}

      {/* Customer Selection Modal (F4) */}
      {showCustomerModal && (
        <CustomerSelectModal
          parties={parties}
          selectedPartyId={selectedParty?.id || ''}
          onSelect={handleSelectParty}
          onCreateNew={(query) => {
            setShowCustomerModal(false);
            handleOpenQuickCreateCustomer(query);
          }}
          onClose={() => {
            setShowCustomerModal(false);
            refSearch.current?.focus();
          }}
        />
      )}

      {/* Full Story Checkout & Bill Preview Modal (F8) */}
      {showCheckoutModal && (
        <CheckoutBillModal
          data={buildPrintData()}
          invoiceType={invoiceType}
          onInvoiceTypeChange={(type) => {
            handleSwitchInvoiceType(type);
          }}
          initialPaymentMode={paymentMode}
          isEditing={Boolean(editingInvoiceId)}
          onConfirmAndPrint={handleConfirmAndPrint}
          onClose={() => {
            setShowCheckoutModal(false);
            setActivePrintData(null);
          }}
        />
      )}

      {/* Tax Invoice / Estimate Memo Final Preview & Print Modal (Preview / F10 / Reprint) */}
      {showPakkaModal && (
        <PakkaGSTInvoiceModal
          data={activePrintData || (isSavedOnScreen && lastSavedBillData ? lastSavedBillData : buildPrintData())}
          storeId={activeStoreId}
          partyId={
            activePrintData || (isSavedOnScreen && lastSavedBillData)
              ? lastSavedBillMeta?.partyId || selectedParty?.id || ''
              : selectedParty?.id || ''
          }
          invoiceId={
            activePrintData || (isSavedOnScreen && lastSavedBillData)
              ? lastSavedBillMeta?.invoiceId || editingInvoiceId || undefined
              : editingInvoiceId || undefined
          }
          remarks={billRemarks}
          onClose={() => {
            const shouldFocusNew = isSavedOnScreen;
            setShowPakkaModal(false);
            setActivePrintData(null);
            if (shouldFocusNew) {
              focusNewButton();
            } else if (!editingInvoiceId) {
              refSearch.current?.focus();
            }
          }}
        />
      )}

      {/* Estimate Memo (Thermal Slip) Receipt Modal (F9 fallback) */}
      {showKacchaModal && (
        <KacchaReceiptModal
          data={activePrintData || buildPrintData()}
          storeId={activeStoreId}
          partyId={activePrintData ? lastSavedBillMeta?.partyId : selectedParty?.id || ''}
          invoiceId={activePrintData ? lastSavedBillMeta?.invoiceId : undefined}
          onClose={() => {
            const wasReprint = Boolean(activePrintData);
            setShowKacchaModal(false);
            setActivePrintData(null);
            if (wasReprint) {
              refCustomer.current?.focus();
            } else {
              refSearch.current?.focus();
            }
          }}
        />
      )}

      {/* ========================================================================= */}
      {/* 2-STEP VARIANT SELECTOR MODAL / POPOVER (Item -> Type -> Size Drill-Down) */}
      {/* ========================================================================= */}
      {showVariantModal && matchedProduct && (
        <div className="fixed inset-0 bg-slate-900/50 z-50 flex items-center justify-center p-4">
          <div
            tabIndex={0}
            ref={(el) => el?.focus()}
            onKeyDown={(e) => {
              const variants = (matchedProduct.variants || []).filter(
                (v) => v.is_hidden !== true && v.is_active !== false && !v.deleted_at
              );
              if (variantStep === 'TYPE') {
                const types = Array.from(new Set(variants.map((v) => v.variant_type)));
                if (e.key === 'ArrowDown') {
                  e.preventDefault();
                  e.stopPropagation();
                  setVariantTypeIndex((prev) => (prev < types.length - 1 ? prev + 1 : prev));
                } else if (e.key === 'ArrowUp') {
                  e.preventDefault();
                  e.stopPropagation();
                  setVariantTypeIndex((prev) => (prev > 0 ? prev - 1 : 0));
                } else if (e.key === 'Enter') {
                  e.preventDefault();
                  e.stopPropagation();
                  const chosenType = types[variantTypeIndex] || types[0];
                  if (chosenType) {
                    setSelectedVariantType(chosenType);
                    setVariantStep('SIZE');
                    setVariantSizeIndex(0);
                  }
                } else if (e.key === 'Escape') {
                  e.preventDefault();
                  e.stopPropagation();
                  setShowVariantModal(false);
                  setMatchedProduct(null);
                  setTimeout(() => {
                    refSearch.current?.focus();
                    refSearch.current?.select();
                  }, 50);
                }
              } else if (variantStep === 'SIZE') {
                const sizes = variants.filter((v) => v.variant_type === selectedVariantType);
                if (e.key === 'ArrowDown') {
                  e.preventDefault();
                  e.stopPropagation();
                  setVariantSizeIndex((prev) => (prev < sizes.length - 1 ? prev + 1 : prev));
                } else if (e.key === 'ArrowUp') {
                  e.preventDefault();
                  e.stopPropagation();
                  setVariantSizeIndex((prev) => (prev > 0 ? prev - 1 : 0));
                } else if (e.key === 'Enter') {
                  e.preventDefault();
                  e.stopPropagation();
                  const chosen = sizes[variantSizeIndex] || sizes[0];
                  if (chosen) {
                    applySelectedVariant(matchedProduct, chosen);
                  }
                } else if (e.key === 'Escape') {
                  e.preventDefault();
                  e.stopPropagation();
                  setVariantStep('TYPE');
                }
              }
            }}
            className="bg-white border border-slate-300 rounded-xl shadow-2xl max-w-lg w-full overflow-hidden focus:outline-none animate-in zoom-in-95 duration-150"
          >
            {/* Modal Header */}
            <div className="bg-slate-900 text-white px-5 py-3.5 flex items-center justify-between">
              <div>
                <div className="text-[10px] uppercase font-bold text-blue-400 tracking-wider">
                  {variantStep === 'TYPE' ? 'Step 1 of 2: Select Type / Finish' : 'Step 2 of 2: Select Size / Rating'}
                </div>
                <h2 className="font-bold text-sm text-white truncate max-w-md">
                  {matchedProduct.name}
                  {variantStep === 'SIZE' && (
                    <span className="text-blue-300 font-semibold"> — {selectedVariantType}</span>
                  )}
                </h2>
              </div>
              <div className="flex items-center space-x-2 text-[10px] text-slate-300 bg-slate-800 px-2.5 py-1 rounded border border-slate-700 select-none">
                <span>↑/↓ Navigate</span>
                <span>•</span>
                <span className="font-bold text-emerald-400">Enter Select</span>
                <span>•</span>
                <span>Esc {variantStep === 'SIZE' ? 'Back' : 'Cancel'}</span>
              </div>
            </div>

            {/* Modal Body */}
            <div className="p-4 max-h-80 overflow-y-auto">
              {variantStep === 'TYPE' ? (
                <div className="space-y-1.5">
                  <p className="text-xs font-semibold text-slate-600 mb-2">
                    Use ↑/↓ arrow keys to pick Type and press <strong>Enter</strong>:
                  </p>
                  {Array.from(new Set((matchedProduct.variants || []).map((v) => v.variant_type))).map((type, idx) => {
                    const count = (matchedProduct.variants || []).filter((v) => v.variant_type === type).length;
                    const isSelected = idx === variantTypeIndex;
                    return (
                      <div
                        key={type}
                        onMouseDown={() => {
                          setSelectedVariantType(type);
                          setVariantStep('SIZE');
                          setVariantSizeIndex(0);
                        }}
                        className={`p-3 rounded-lg border cursor-pointer flex items-center justify-between text-xs transition-colors ${
                          isSelected
                            ? 'bg-blue-600 border-blue-700 text-white font-bold shadow-sm ring-2 ring-blue-300'
                            : 'bg-slate-50 hover:bg-slate-100 border-slate-200 text-slate-800'
                        }`}
                      >
                        <div className="flex items-center space-x-2.5">
                          <span
                            className={`w-5 h-5 rounded-full flex items-center justify-center text-[10px] font-mono ${
                              isSelected ? 'bg-white text-blue-700 font-bold' : 'bg-slate-200 text-slate-700'
                            }`}
                          >
                            {idx + 1}
                          </span>
                          <span className="text-sm font-semibold">{type}</span>
                        </div>
                        <span className={`text-[11px] ${isSelected ? 'text-blue-100' : 'text-slate-500'}`}>
                          {count} size options &rarr;
                        </span>
                      </div>
                    );
                  })}
                </div>
              ) : (
                <div className="space-y-1.5">
                  <div className="flex items-center justify-between text-xs font-semibold text-slate-600 mb-2">
                    <span>
                      Choose size for <strong>{selectedVariantType}</strong>:
                    </span>
                    <button
                      type="button"
                      onClick={() => setVariantStep('TYPE')}
                      className="text-blue-600 hover:underline text-[11px] cursor-pointer"
                    >
                      &larr; Back to Type (Esc)
                    </button>
                  </div>
                  {(matchedProduct.variants || [])
                    .filter((v) => v.variant_type === selectedVariantType)
                    .map((variant, idx) => {
                      const isSelected = idx === variantSizeIndex;
                      const activeRatePaise = invoiceType === 'PAKKA_GST' ? variant.taxable_rate_paise : variant.memo_rate_paise;
                      return (
                        <div
                          key={variant.id}
                          onMouseDown={() => applySelectedVariant(matchedProduct, variant)}
                          className={`p-3 rounded-lg border cursor-pointer flex items-center justify-between text-xs transition-colors ${
                            isSelected
                              ? 'bg-emerald-600 border-emerald-700 text-white font-bold shadow-sm ring-2 ring-emerald-300'
                              : 'bg-slate-50 hover:bg-slate-100 border-slate-200 text-slate-800'
                          }`}
                        >
                          <div>
                            <div className="text-sm font-bold flex items-center space-x-2">
                              <span>{variant.size}</span>
                            </div>
                            <div className={`text-[11px] mt-0.5 flex items-center space-x-2 ${isSelected ? 'text-emerald-100' : 'text-slate-500'}`}>
                              {isStockTrackingEnabled && (
                                <span>Stock: <strong className="font-mono">{variant.current_stock_base_qty}</strong> {variant.uom || matchedProduct.base_uom_code}</span>
                              )}
                              <span>UOM: <strong className="font-mono">{variant.uom || matchedProduct.base_uom_code}</strong></span>
                              <span>GST: <strong className="font-mono">{variant.gst_rate ?? matchedProduct.gst_rate}%</strong></span>
                              {(variant.hsn_code || matchedProduct.hsn_code) && (
                                <span>HSN: <strong className="font-mono">{variant.hsn_code || matchedProduct.hsn_code}</strong></span>
                              )}
                            </div>
                          </div>
                          <div className="text-right">
                            <div className={`text-base font-mono font-bold ${isSelected ? 'text-white' : 'text-slate-900'}`}>
                              {formatINR(activeRatePaise)}
                            </div>
                            <div className={`text-[10px] ${isSelected ? 'text-emerald-100' : 'text-slate-500'}`}>
                              {invoiceType === 'PAKKA_GST' ? 'Taxable GST Rate' : 'Memo Rate'}
                            </div>
                          </div>
                        </div>
                      );
                    })}
                </div>
              )}
            </div>
          </div>
        </div>
      )}

      {/* Load Unfulfilled Sales Order Modal (F5) */}
      {showLoadOrderModal && (
        <LoadSalesOrderModal
          partyId={selectedParty?.id}
          partyName={selectedParty?.name}
          onSelectOrder={(order) => {
            handleLoadSalesOrder(order);
          }}
          onClose={() => setShowLoadOrderModal(false)}
        />
      )}

      {/* Save Confirm Modal (Enter on empty item row or Ctrl+A / Ctrl+S) */}
      {showSaveConfirmDialog && (
        <SaveConfirmModal
          invoiceNumber={invoiceNumber}
          invoiceType={invoiceType}
          customerName={selectedParty?.name || 'Cash Customer'}
          totalPaise={roundedTotalPaise}
          itemCount={items.length}
          onConfirm={handleConfirmSaveFromPrompt}
          onCancel={() => {
            setShowSaveConfirmDialog(false);
            if (refCheckoutBtn.current) {
              refCheckoutBtn.current.focus();
            }
          }}
        />
      )}

      {/* Discard Confirm Modal (Esc on active bill) */}
      {showDiscardConfirmDialog && (
        <DiscardConfirmModal
          onConfirmDiscard={handleDiscardDraft}
          onCancel={() => setShowDiscardConfirmDialog(false)}
        />
      )}

      {/* Quick Create Product Modal (Alt+C) */}
      {showQuickAddProductModal && (
        <QuickCreateProductModal
          initialName={searchQuery}
          onCreated={(newProduct) => {
            setProducts((prev) => [newProduct, ...prev]);
            setShowQuickAddProductModal(false);
            handleSelectProduct(newProduct);
          }}
          onClose={() => {
            setShowQuickAddProductModal(false);
            refSearch.current?.focus();
          }}
        />
      )}

      {/* Keyboard Shortcuts Help Guide (F1) */}
      {showHotkeysHelp && (
        <HotkeysHelpModal onClose={() => setShowHotkeysHelp(false)} />
      )}

      {/* AI Bill / Memo Scanner Modal */}
      <ScanBillModal
        isOpen={showScanBillModal}
        defaultVoucherType={invoiceType}
        onClose={() => setShowScanBillModal(false)}
        onOpenInBilling={(scanned: ScanBillOpenInBillingPayload) => {
          const isTax = scanned.invoiceType === 'PAKKA_GST';
          setInvoiceType(scanned.invoiceType);
          if (isTax) {
            setFreightGstRate(savedTaxFreightGstRateRef.current || 18);
            setTransportGstRate(savedTaxTransportGstRateRef.current || 18);
            setApplyFreightTransportGst(true);
          } else {
            setFreightGstRate(0);
            setTransportGstRate(0);
            setApplyFreightTransportGst(false);
          }
          setSelectedParty(scanned.party);
          setCustomerSearchQuery(scanned.party.name);
          setTransporterName(scanned.party.transport_name || scanned.party.logistics_details?.transporter_name || '');
          setBookingStation(scanned.party.booking_station || scanned.party.logistics_details?.booking_station || '');
          setInvoiceDate(scanned.invoiceDate);
          setPaymentMode(scanned.paymentMode);
          setItems(repairCartLineItems(scanned.items, products, false));
          void generateNewInvoiceNumber(scanned.invoiceType);
          setAlertMessage(
            `✓ Loaded scanned ${isTax ? 'Tax Invoice' : 'Estimate Memo'} (${scanned.items.length} item${scanned.items.length === 1 ? '' : 's'}) into Billing. Press Ctrl+A to save & print.`
          );
          setTimeout(() => setAlertMessage(null), 5000);
        }}
        onSaved={(res) => {
          setAlertMessage(
            `✓ Scanned ${res.invoiceType === 'PAKKA_GST' ? 'Tax Invoice' : 'Estimate Memo'} saved (${res.invoiceNumber} • ${formatINR(res.totalPaise)})`
          );
          setTimeout(() => setAlertMessage(null), 5000);
        }}
      />

      {/* Dual-Mode Billing Customer Selector (List View 48px A->Z + 3-Col Tiles View, Alt+V toggle) */}
      <BillingCustomerSelector
        isOpen={showCustomerOverlay}
        initialQuery={customerSearchQuery === 'Counter Cash Customer' ? '' : customerSearchQuery}
        activeVoucherType={invoiceType}
        customers={customerOverlayRecords}
        onSelectCustomer={(customer) => {
          if (typeof window !== 'undefined') {
            const saved = window.localStorage.getItem(CUSTOMER_VIEW_STORAGE_KEY);
            if (saved === 'TILES' || saved === 'LIST') setCustomerViewMode(saved);
          }
          handleSelectCustomerFromOverlay(customer);
        }}
        onCreateNew={() => {
          setShowCustomerOverlay(false);
          handleOpenQuickCreateCustomer(customerSearchQuery);
        }}
        onClose={() => {
          if (typeof window !== 'undefined') {
            const saved = window.localStorage.getItem(CUSTOMER_VIEW_STORAGE_KEY);
            if (saved === 'TILES' || saved === 'LIST') setCustomerViewMode(saved);
          }
          setShowCustomerOverlay(false);
          refCustomer.current?.focus();
        }}
      />

      {/* Tally-Style Full-Width Alphabetical Overlay Box for Item Selection */}
      <AlphabeticalOverlayModal
        type="ITEM"
        isOpen={showItemOverlay}
        title="Select Item / Product"
        initialQuery={searchQuery}
        activeVoucherType={invoiceType}
        trackStock={isStockTrackingEnabled}
        items={itemOverlayRecords}
        partyLastRates={partyLastRates}
        lastAddedProductId={lastAddedItem?.productId || null}
        lastAddedVariantId={lastAddedItem?.variantId || null}
        onSelectItem={handleSelectItemFromOverlay}
        onCreateNew={() => {
          setShowItemOverlay(false);
          setShowQuickAddProductModal(true);
        }}
        onClose={(dismissedViaEscape) => {
          setShowItemOverlay(false);
          if (dismissedViaEscape) {
            exitArmedRef.current = true;
          } else {
            exitArmedRef.current = false;
          }
          lastEmptyEnterTimeRef.current = null;
          refSearch.current?.focus();
          refSearch.current?.select();
        }}
        lastEmptyEnterTimeRef={lastEmptyEnterTimeRef}
        onDoubleEnterExit={handleDoubleEnterExit}
      />

      {/* Owner Authorization PIN Modal */}
      <OwnerPinModal
        isOpen={showOwnerPinModal}
        reason={pendingPinAction?.reason || ''}
        actionType={pendingPinAction?.actionType || 'OVERRIDE'}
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

      <BillSearchModal
        isOpen={showBillSearchModal}
        storeId={activeStoreId}
        onSelectBill={(bill) => {
          loadSavedInvoiceIntoBilling(
            bill,
            `Loaded ${bill.invoice_type === 'PAKKA_GST' ? 'Tax Invoice' : 'Estimate Memo'} #${bill.invoice_number}`
          );
        }}
        onDeleteBill={(bill) => {
          setShowBillSearchModal(false);
          if (bill.is_converted) {
            setAlertMessage('Converted Estimate Memos cannot be deleted.');
            setTimeout(() => setAlertMessage(null), 4500);
            return;
          }
          setBillSearchDeleteTarget(bill);
          setShowPinDeleteModal(true);
        }}
        onClose={() => setShowBillSearchModal(false)}
      />

      {(billSearchDeleteTarget || editingInvoiceId) && (
        <PinDeleteBillModal
          isOpen={showPinDeleteModal}
          storeId={activeStoreId}
          invoiceId={billSearchDeleteTarget ? billSearchDeleteTarget.id : editingInvoiceId!}
          invoiceNumber={
            billSearchDeleteTarget ? billSearchDeleteTarget.invoice_number : invoiceNumber
          }
          invoiceType={
            billSearchDeleteTarget ? billSearchDeleteTarget.invoice_type : invoiceType
          }
          customerName={
            billSearchDeleteTarget
              ? billSearchDeleteTarget.party?.name ||
                billSearchDeleteTarget.party_name ||
                'Counter Cash Customer'
              : selectedParty?.name || 'Counter Cash Customer'
          }
          onDeleted={(deletedNo) => {
            const deletedType = billSearchDeleteTarget
              ? billSearchDeleteTarget.invoice_type
              : invoiceType;
            const deletedPartyId = billSearchDeleteTarget
              ? billSearchDeleteTarget.party_id || undefined
              : selectedParty?.id;
            const wasLoadedOnScreen = Boolean(
              editingInvoiceId &&
                (!billSearchDeleteTarget || billSearchDeleteTarget.id === editingInvoiceId)
            );
            setShowPinDeleteModal(false);
            setBillSearchDeleteTarget(null);
            void syncAccountingState(queryClient, activeStoreId, {
              partyId: deletedPartyId,
              scope: 'VOID_MEMO',
            });
            if (wasLoadedOnScreen) {
              void handleResetBill();
            }
            setAlertMessage(
              `✓ Deleted ${deletedType === 'PAKKA_GST' ? 'Tax Invoice' : 'Estimate Memo'} #${deletedNo}`
            );
            setTimeout(() => setAlertMessage(null), 4500);
          }}
          onClose={() => {
            setShowPinDeleteModal(false);
            setBillSearchDeleteTarget(null);
          }}
        />
      )}

      {editingInvoiceId && (
        <MemoPinModal
          open={pendingModifyPinOpen}
          action="modify"
          memoLabel={`Estimate Memo #${invoiceNumber}`}
          storeId={activeStoreId}
          storedHash={
            activeStore?.id === activeStoreId ? activeStore.memo_modify_pin_hash ?? null : null
          }
          onVerified={({ rawPin, pinHash }) => {
            const unlocked = { invoiceId: editingInvoiceId, rawPin, pinHash };
            setModifyPinUnlock(unlocked);
            setPendingModifyPinOpen(false);
            setIsSavedOnScreen(false);
            if (pendingUpdateAfterPin) {
              const queued = pendingUpdateAfterPin;
              setPendingUpdateAfterPin(null);
              void handleConfirmAndPrint(queued.mode, queued.tenderedPaise, queued.target, {
                ...queued.options,
                modifyUnlockOverride: unlocked,
              });
              return;
            }
            if (items.length > 0) {
              focusGridCell(0, 'qty');
            } else {
              refSearch.current?.focus();
            }
            setAlertMessage(`Editing Estimate Memo #${invoiceNumber}`);
            setTimeout(() => setAlertMessage(null), 3000);
          }}
          onClose={() => {
            setPendingModifyPinOpen(false);
            setPendingUpdateAfterPin(null);
          }}
        />
      )}

      {waMultiModalData && (
        <WhatsAppMultiNumberModal
          isOpen={true}
          partyName={waMultiModalData.bill.customerName}
          docLabel={`${
            waMultiModalData.bill.invoiceType === 'PAKKA_GST' ? 'Tax Invoice' : 'Estimate Memo'
          } #${waMultiModalData.bill.invoiceNumber}`}
          candidates={waMultiModalData.candidates}
          onSendToPhone={(phone, existingSignedUrl) =>
            dispatchBillWhatsAppToPhone(waMultiModalData.bill, {
              targetPhone: phone,
              resolvedPartyId: waMultiModalData.resolvedPartyId,
              resolvedDocId: waMultiModalData.resolvedDocId,
              isSavedBill: waMultiModalData.isSavedBill,
              existingSignedUrl,
            })
          }
          onClose={() => setWaMultiModalData(null)}
        />
      )}
    </div>
  );
}
