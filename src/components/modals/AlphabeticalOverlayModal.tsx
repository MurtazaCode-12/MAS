'use client';

import React, { useState, useEffect, useRef, useMemo, useCallback, useDeferredValue } from 'react';
import { useRouter } from 'next/navigation';
import {
  Users,
  Package,
  Search,
  X,
  CheckCircle2,
  AlertCircle,
  ShieldAlert,
  Lock,
  KeyRound,
  Plus,
  Settings,
  List as ListIcon,
  LayoutGrid,
  ArrowLeft,
  ChevronRight,
} from 'lucide-react';
import { formatINR } from '@/lib/money';
import { mergeTypeAndSize } from '@/lib/item-display';
import { useStaffRole } from '@/context/StaffRoleContext';
import { useTypeAheadJump } from '@/hooks/useTypeAheadJump';
import MobileAlphabetScrubber from '@/components/billing/MobileAlphabetScrubber';
import {
  LETTER_FILTER_OPTIONS,
  ParentProductGroup,
  getLetterKey,
  filterCatalogOverlayEntries,
  groupCatalogEntriesByParent,
  filterGroupVariants,
  findBestMatchingVariantIndex,
  computeCenteredOverlayWindow,
} from '@/lib/catalog-filter';

export type OverlayType = 'CUSTOMER' | 'ITEM';
export type ItemViewMode = 'LIST' | 'TILES';
export const ITEM_VIEW_STORAGE_KEY = 'mas_item_view_mode';

export interface PartyLastRateEntry {
  product_id: string;
  size_id?: string | null;
  variant_id?: string | null;
  rate_paise: number;
  invoice_date: string;
  invoice_number: string;
}

export type PartyLastRateMap = Record<string, PartyLastRateEntry>;

export interface ItemSelectionOptions {
  applyPrevRate?: boolean;
  overrideRatePaise?: number;
}

export function lookupPartyLastRate(
  map: PartyLastRateMap | undefined | null,
  productId?: string | null,
  sizeId?: string | null,
  variantId?: string | null
): PartyLastRateEntry | null {
  if (!map || !productId) return null;
  if (sizeId) {
    return map[`${productId}:${sizeId}`] || null;
  }
  if (variantId) {
    return map[`${productId}:${variantId}`] || null;
  }
  return map[`${productId}:BASE`] || map[productId] || null;
}

export function formatShortPrevDate(dateStr?: string | null): string {
  if (!dateStr) return '';
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(dateStr.trim());
  if (m) {
    return `${m[3]}-${m[2]}-${m[1].slice(2)}`;
  }
  return dateStr;
}

export function formatPriceRangeINR(
  minPaise: number,
  maxPaise: number
): string {
  if (minPaise === maxPaise) {
    return formatINR(minPaise);
  }
  return `${formatINR(minPaise)} – ${formatINR(maxPaise)}`;
}

export interface CustomerOverlayRecord {
  id: string;
  name: string;
  trade_name?: string;
  owner_name?: string;
  logo_url?: string;
  code?: string;
  phone?: string;
  district_name?: string;
  area_name?: string;
  gst_status?: string;
  einvoice_enabled?: boolean;
  current_balance_paise: number;
  credit_limit_days?: number;
  credit_limit_paise?: number;
  credit_hold?: boolean;
  credit_hold_reason?: string;
  is_blacklisted?: boolean;
  blacklist_reason?: string;
  overdue_days?: number;
  overdue_bill_number?: string;
  overdue_amount_paise?: number;
  has_recovery_priority?: boolean;
  searchKey?: string;
  raw: any;
}

export interface ItemOverlayRecord {
  id: string;
  product_id?: string;
  size_id?: string | null;
  variant_id?: string | null;
  item_code?: string;
  variant_code?: string;
  name: string;
  category_name?: string;
  product_name: string;
  size_name?: string;
  variant_type?: string;
  sku?: string;
  available_stock: number;
  uom_code: string;
  taxable_rate_paise: number;
  memo_rate_paise: number;
  gst_rate: number;
  hsn_code: string;
  searchKey?: string;
  rawProduct: any;
  rawSize?: any;
  rawVariant?: any;
}

export interface AlphabeticalOverlayModalProps {
  type: OverlayType;
  isOpen: boolean;
  title?: string;
  initialQuery?: string;
  activeVoucherType?: 'PAKKA_GST' | 'KACCHA_ESTIMATE';
  trackStock?: boolean;
  customers?: CustomerOverlayRecord[];
  items?: ItemOverlayRecord[];
  partyLastRates?: PartyLastRateMap;
  itemViewMode?: ItemViewMode;
  lastAddedProductId?: string | null;
  lastAddedVariantId?: string | null;
  onChangeItemViewMode?: (mode: ItemViewMode) => void;
  onSelectCustomer?: (customer: CustomerOverlayRecord) => void;
  onSelectItem?: (item: ItemOverlayRecord, options?: ItemSelectionOptions) => void;
  onCreateNew?: () => void;
  onClose: (dismissedViaEscape?: boolean) => void;
  lastEmptyEnterTimeRef?: React.MutableRefObject<number | null>;
  onDoubleEnterExit?: () => void;
}

// ============================================================================
// STEP 1 MEMOIZED PARENT PRODUCT ROWS & TILES (90/8/2 Flat Hairline)
// ============================================================================

interface ParentProductCardProps {
  group: ParentProductGroup<ItemOverlayRecord>;
  dataIndex: number;
  isActive: boolean;
  activeVoucherType: 'PAKKA_GST' | 'KACCHA_ESTIMATE';
  trackStock: boolean;
  hasPrevRate: boolean;
  singlePrevRate?: PartyLastRateEntry | null;
  onActivate: (group: ParentProductGroup<ItemOverlayRecord>) => void;
  onHover: () => void;
}

const ParentProductTile = React.memo(function ParentProductTile({
  group,
  dataIndex,
  isActive,
  activeVoucherType,
  trackStock,
  hasPrevRate,
  singlePrevRate,
  onActivate,
  onHover,
}: ParentProductCardProps) {
  const isTax = activeVoucherType === 'PAKKA_GST';
  const minRate = isTax ? group.taxable_min_paise : group.memo_min_paise;
  const maxRate = isTax ? group.taxable_max_paise : group.memo_max_paise;
  const altMin = isTax ? group.memo_min_paise : group.taxable_min_paise;
  const altMax = isTax ? group.memo_max_paise : group.taxable_max_paise;
  const variantCount = group.visibleVariants.length;
  const letterKey = getLetterKey(group.product_name);

  return (
    <div
      data-overlay-idx={dataIndex}
      onClick={() => onActivate(group)}
      onMouseEnter={onHover}
      className={`p-3 rounded-[6px] border text-left cursor-pointer select-none flex flex-col justify-between h-[136px] transition-none ${
        isActive
          ? 'border-[#2563EB] bg-[#EFF6FF] ring-2 ring-[#2563EB]/30'
          : 'border-[#E2E8F0] bg-white hover:bg-[#F1F5F9]'
      }`}
    >
      {/* Top row: Letter + Category + Variant Count / Stock Badge */}
      <div className="flex items-start justify-between gap-2 min-w-0">
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-1.5 mb-0.5">
            <span className="inline-flex items-center justify-center w-4 h-4 rounded text-[10px] font-mono font-bold bg-[#F1F5F9] text-[#475569] shrink-0">
              {letterKey}
            </span>
            <span className="text-[10px] font-medium text-[#475569] truncate">
              {group.category_name}
            </span>
          </div>
          <div className="font-semibold text-[13px] text-[#0F172A] line-clamp-2 leading-snug min-w-0">
            {group.product_name}
          </div>
        </div>

        <div className="shrink-0 flex flex-col items-end gap-1">
          {variantCount > 1 ? (
            <span className="bg-[#EFF6FF] text-[#1D4ED8] border border-blue-200 text-[10px] font-semibold px-2 py-0.5 rounded-full whitespace-nowrap tabular-nums">
              {variantCount} Types / Sizes
            </span>
          ) : trackStock ? (
            <span
              className={`text-[10px] font-mono font-bold px-2 py-0.5 rounded-full border tabular-nums ${
                group.total_stock <= 0
                  ? 'bg-red-50 text-red-700 border-red-200'
                  : group.total_stock <= 10
                  ? 'bg-amber-50 text-amber-800 border-amber-200'
                  : 'bg-emerald-50 text-emerald-700 border-emerald-200'
              }`}
            >
              {group.total_stock} {group.uom_code}
            </span>
          ) : (
            <span className="bg-[#F8FAFC] text-[#475569] text-[10px] font-mono font-semibold px-1.5 py-0.5 rounded border border-[#E2E8F0]">
              {group.uom_code}
            </span>
          )}
        </div>
      </div>

      {/* Middle row: HSN / Category + Prev Rate Pill */}
      <div className="flex items-center justify-between gap-2 min-w-0 text-[11px] text-[#475569]">
        <span className="font-mono truncate">
          {group.hsn_code ? `HSN ${group.hsn_code}` : (group.category_name || '—')}
        </span>
        {hasPrevRate && (
          <span className="shrink-0 bg-amber-50 border border-amber-200 text-amber-800 text-[10px] font-semibold px-2 py-0.5 rounded-full font-mono tabular-nums">
            {singlePrevRate && variantCount === 1
              ? `Prev: ${formatINR(singlePrevRate.rate_paise)}`
              : 'Prev Rate'}
          </span>
        )}
      </div>

      {/* Bottom row: Active Voucher Price / Range */}
      <div className="flex items-center justify-between text-[12px] pt-1.5 border-t border-[#E2E8F0] font-mono tabular-nums gap-2">
        <div className="min-w-0 truncate">
          <span className={`font-bold ${isTax ? 'text-[#2563EB]' : 'text-[#0F172A]'}`}>
            {formatPriceRangeINR(minRate, maxRate)}
          </span>
          <span className="ml-1.5 text-[10px] text-[#94A3B8]">
            {isTax ? `Memo ${formatPriceRangeINR(altMin, altMax)}` : `Tax ${formatPriceRangeINR(altMin, altMax)}`}
          </span>
        </div>
        {variantCount > 1 ? (
          <span className="shrink-0 inline-flex items-center text-[10px] font-sans font-semibold text-[#2563EB]">
            Select <ChevronRight className="w-3 h-3" />
          </span>
        ) : (
          <span className="shrink-0 text-[10px] font-semibold text-[#475569] bg-[#F8FAFC] border border-[#E2E8F0] px-1.5 py-0.5 rounded">
            {isTax ? `${group.gst_rate}% GST` : group.uom_code}
          </span>
        )}
      </div>
    </div>
  );
});

const ParentProductListRow = React.memo(function ParentProductListRow({
  group,
  dataIndex,
  isActive,
  activeVoucherType,
  trackStock,
  hasPrevRate,
  singlePrevRate,
  onActivate,
  onHover,
}: ParentProductCardProps) {
  const isTax = activeVoucherType === 'PAKKA_GST';
  const minRate = isTax ? group.taxable_min_paise : group.memo_min_paise;
  const maxRate = isTax ? group.taxable_max_paise : group.memo_max_paise;
  const variantCount = group.visibleVariants.length;

  return (
    <div
      data-overlay-idx={dataIndex}
      onClick={() => onActivate(group)}
      onMouseEnter={onHover}
      className={`min-h-[48px] px-4 py-1.5 flex items-center gap-3 border-b border-[#E2E8F0] cursor-pointer select-none transition-none ${
        isActive
          ? 'bg-[#EFF6FF] ring-2 ring-inset ring-[#2563EB] text-[#0F172A]'
          : 'bg-white hover:bg-[#F1F5F9] text-[#0F172A]'
      }`}
    >
      {/* Main Product Name + Variant Count Pill + Prev Rate Indicator */}
      <div className="flex-1 min-w-0 flex items-center gap-2 flex-wrap sm:flex-nowrap">
        <span className="font-semibold text-[14px] text-[#0F172A] truncate">
          {group.product_name}
        </span>

        {variantCount > 1 && (
          <span className="shrink-0 inline-flex items-center px-2 py-0.5 rounded-full text-[11px] font-semibold bg-[#EFF6FF] text-[#1D4ED8] border border-blue-200 tabular-nums">
            {variantCount} Types / Sizes
          </span>
        )}

        {hasPrevRate && (
          <span
            className="shrink-0 inline-flex items-center bg-amber-50 border border-amber-200 text-amber-800 text-[11px] font-semibold px-2 py-0.5 rounded-full font-mono tabular-nums"
            title={
              singlePrevRate
                ? `Customer last billed ${formatINR(singlePrevRate.rate_paise)} on ${formatShortPrevDate(singlePrevRate.invoice_date)}`
                : 'Customer has cached previous rates on variants of this product'
            }
          >
            {singlePrevRate && variantCount === 1
              ? `Prev Rate: ${formatINR(singlePrevRate.rate_paise)}`
              : 'Prev Rate'}
          </span>
        )}
      </div>

      {/* Category */}
      <div className="hidden lg:block w-32 shrink-0 text-xs text-[#475569] truncate">
        {group.category_name}
      </div>

      {/* HSN/SAC */}
      <div className="hidden sm:block w-24 shrink-0 font-mono text-xs text-[#475569] truncate tabular-nums">
        {group.hsn_code || '—'}
      </div>

      {/* Active Mode Rate / Range */}
      <div className="w-40 shrink-0 text-right font-mono tabular-nums">
        <div className="text-[14px] font-bold text-[#0F172A] whitespace-nowrap">
          {formatPriceRangeINR(minRate, maxRate)}
        </div>
        {isTax && (
          <div className="text-[10px] text-[#64748B] leading-none">GST {group.gst_rate}%</div>
        )}
      </div>

      {/* Stock / Drill-Down Cue */}
      {trackStock && (
        <div className="w-24 shrink-0 text-right font-mono tabular-nums">
          <span
            className={`inline-block text-[11px] font-bold px-2 py-0.5 rounded-full border ${
              group.total_stock <= 0
                ? 'bg-red-50 text-red-700 border-red-200'
                : group.total_stock <= 10
                ? 'bg-amber-50 text-amber-800 border-amber-200'
                : 'bg-emerald-50 text-emerald-700 border-emerald-200'
            }`}
          >
            {group.total_stock}
          </span>
        </div>
      )}

      <div className="w-5 shrink-0 flex items-center justify-end text-[#94A3B8]">
        {variantCount > 1 && <ChevronRight className="w-4 h-4 text-[#2563EB]" />}
      </div>
    </div>
  );
});

// ============================================================================
// STEP 2 MEMOIZED VARIANT PICKER ROWS (DESKTOP) & STACKED CARDS (MOBILE)
// ============================================================================

interface VariantPickerItemProps {
  variant: ItemOverlayRecord;
  dataIndex: number;
  isActive: boolean;
  activeVoucherType: 'PAKKA_GST' | 'KACCHA_ESTIMATE';
  trackStock: boolean;
  prevRate?: PartyLastRateEntry | null;
  onSelect: (item: ItemOverlayRecord, options?: ItemSelectionOptions) => void;
  onHover: () => void;
}

const VariantPickerRow = React.memo(function VariantPickerRow({
  variant,
  dataIndex,
  isActive,
  activeVoucherType,
  trackStock,
  prevRate,
  onSelect,
  onHover,
}: VariantPickerItemProps) {
  const isTax = activeVoucherType === 'PAKKA_GST';
  const activeModeRate = isTax ? variant.taxable_rate_paise : variant.memo_rate_paise;
  const hasPrevRate = Boolean(prevRate && prevRate.rate_paise > 0);
  const unifiedItemLabel =
    mergeTypeAndSize(variant.variant_type, variant.size_name) || variant.product_name;

  return (
    <div
      data-variant-idx={dataIndex}
      onClick={() => onSelect(variant)}
      onMouseEnter={onHover}
      className={`min-h-[44px] h-[48px] px-4 flex items-center gap-3 border-b border-[#E2E8F0] cursor-pointer select-none transition-none ${
        isActive
          ? 'bg-[#EFF6FF] ring-2 ring-inset ring-[#2563EB] text-[#0F172A]'
          : 'bg-white hover:bg-[#F1F5F9] text-[#0F172A]'
      }`}
    >
      {/* Unified Item */}
      <div className="flex-1 min-w-0 text-[15px] font-semibold text-[#0F172A] truncate">
        {unifiedItemLabel}
      </div>

      {/* Unit */}
      <div className="w-16 shrink-0 text-center">
        <span className="inline-block bg-[#F8FAFC] border border-[#E2E8F0] text-[#475569] text-[11px] font-mono font-semibold px-1.5 py-0.5 rounded">
          {variant.uom_code || 'PCS'}
        </span>
      </div>

      {/* Rate + Prev Rate Inline Badge */}
      <div className="w-64 shrink-0 text-right font-mono tabular-nums flex items-center justify-end gap-2">
        {hasPrevRate && prevRate && (
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              onSelect(variant, {
                applyPrevRate: true,
                overrideRatePaise: prevRate.rate_paise,
              });
            }}
            title="Click or press Alt+P to apply Previous Party Rate"
            className="shrink-0 bg-amber-50 hover:bg-amber-100 border border-amber-200 text-amber-800 text-[10px] font-semibold px-2 py-0.5 rounded-full tabular-nums cursor-pointer"
          >
            Prev Rate: {formatINR(prevRate.rate_paise)} ({formatShortPrevDate(prevRate.invoice_date)})
          </button>
        )}
        <div>
          <div className="text-[14px] font-bold text-[#0F172A] whitespace-nowrap">
            {formatINR(activeModeRate)}
          </div>
          {isTax && (
            <div className="text-[10px] text-[#64748B] leading-none">GST {variant.gst_rate}%</div>
          )}
        </div>
      </div>

      {/* Stock (ONLY when trackStock === true) */}
      {trackStock && (
        <div className="w-24 shrink-0 text-right font-mono tabular-nums">
          <span
            className={`inline-block text-[11px] font-bold px-2 py-0.5 rounded-full border ${
              variant.available_stock <= 0
                ? 'bg-red-50 text-red-700 border-red-200'
                : variant.available_stock <= 10
                ? 'bg-amber-50 text-amber-800 border-amber-200'
                : 'bg-emerald-50 text-emerald-700 border-emerald-200'
            }`}
          >
            {variant.available_stock}
          </span>
        </div>
      )}
    </div>
  );
});

const VariantPickerMobileCard = React.memo(function VariantPickerMobileCard({
  variant,
  dataIndex,
  isActive,
  activeVoucherType,
  trackStock,
  prevRate,
  onSelect,
  onHover,
}: VariantPickerItemProps) {
  const isTax = activeVoucherType === 'PAKKA_GST';
  const activeModeRate = isTax ? variant.taxable_rate_paise : variant.memo_rate_paise;
  const hasPrevRate = Boolean(prevRate && prevRate.rate_paise > 0);
  const unifiedItemLabel =
    mergeTypeAndSize(variant.variant_type, variant.size_name) || variant.product_name;

  return (
    <div
      data-variant-idx={dataIndex}
      onClick={() => onSelect(variant)}
      onMouseEnter={onHover}
      className={`min-h-[44px] p-3 rounded-[6px] border cursor-pointer select-none space-y-2 ${
        isActive
          ? 'border-[#2563EB] bg-[#EFF6FF] ring-2 ring-[#2563EB]/30'
          : 'border-[#E2E8F0] bg-white hover:bg-[#F1F5F9]'
      }`}
    >
      <div className="flex items-start justify-between gap-2 min-w-0">
        <div className="min-w-0 flex-1">
          <div className="font-semibold text-[15px] text-[#0F172A] truncate">
            {unifiedItemLabel}
          </div>
          <div className="text-[11px] font-mono text-[#475569] truncate">
            {variant.uom_code || 'PCS'}{variant.hsn_code ? ` • HSN ${variant.hsn_code}` : ''}
          </div>
        </div>

        <div className="text-right font-mono tabular-nums shrink-0">
          <div className="text-[15px] font-bold text-[#0F172A]">{formatINR(activeModeRate)}</div>
          {trackStock && (
            <div className="text-[10px] font-semibold text-[#475569]">
              Stock: {variant.available_stock} {variant.uom_code}
            </div>
          )}
        </div>
      </div>

      {hasPrevRate && prevRate && (
        <div className="pt-1 border-t border-[#E2E8F0] flex items-center justify-between gap-2">
          <span className="bg-amber-50 border border-amber-200 text-amber-800 text-[11px] font-semibold px-2 py-0.5 rounded-full font-mono tabular-nums">
            Prev Rate: {formatINR(prevRate.rate_paise)} ({formatShortPrevDate(prevRate.invoice_date)})
          </span>
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              onSelect(variant, {
                applyPrevRate: true,
                overrideRatePaise: prevRate.rate_paise,
              });
            }}
            className="min-h-[32px] px-2.5 rounded-[6px] bg-[#2563EB] text-white text-[11px] font-semibold"
          >
            Use Prev (Alt+P)
          </button>
        </div>
      )}
    </div>
  );
});

// ============================================================================
// CUSTOMER TILE (PRESERVED)
// ============================================================================

interface CustomerTileProps {
  cust: CustomerOverlayRecord;
  dataIndex: number;
  isActive: boolean;
  onSelect: (cust: CustomerOverlayRecord) => void;
  onHover: () => void;
}

const CustomerTile = React.memo(function CustomerTile({
  cust,
  dataIndex,
  isActive,
  onSelect,
  onHover,
}: CustomerTileProps) {
  const isBlacklisted = Boolean(cust.is_blacklisted);
  const isCreditHold = Boolean(cust.credit_hold);
  const limitDays = cust.credit_limit_days ?? 30;
  const overdueDays = cust.overdue_days ?? (cust.current_balance_paise > 0 && limitDays < 20 ? limitDays + 10 : 0);
  const isOverdue = overdueDays > limitDays && cust.current_balance_paise > 0;
  const isLocked = isBlacklisted || isCreditHold || isOverdue;
  const hasRecoveryPriority = Boolean(cust.has_recovery_priority || cust.raw?.has_recovery_priority || cust.raw?.is_recovery_priority);

  return (
    <div
      data-overlay-idx={dataIndex}
      onClick={() => onSelect(cust)}
      onMouseEnter={onHover}
      className={`p-2.5 rounded-lg border text-left cursor-pointer select-none flex flex-col justify-between h-[106px] transition-none ${
        isActive
          ? 'border-blue-600 bg-blue-50/90 ring-2 ring-blue-600 shadow-sm'
          : hasRecoveryPriority
          ? 'border-rose-300 bg-rose-50/40 hover:bg-rose-50/80'
          : 'border-slate-200 bg-white hover:bg-slate-50'
      }`}
    >
      <div className="flex items-start justify-between gap-1.5 min-w-0">
        <div className="font-bold text-xs text-slate-900 line-clamp-2 leading-tight min-w-0">
          <span>{cust.name}</span>
          {cust.code && (
            <span className="ml-1 text-[10px] font-mono text-slate-500">({cust.code})</span>
          )}
        </div>
        <div className="shrink-0 flex items-center space-x-1">
          {hasRecoveryPriority && (
            <span className="inline-flex items-center bg-rose-600 text-white text-[9px] font-extrabold px-1 py-0.5 rounded shadow-xs" title="Recovery Priority Follow-Up Active">
              RECOVERY
            </span>
          )}
          {isLocked ? (
            <span className="inline-flex items-center space-x-1 bg-red-100 text-red-800 text-[10px] font-bold px-1.5 py-0.5 rounded border border-red-200">
              <Lock className="w-2.5 h-2.5 text-red-600" />
              <span>LOCK</span>
            </span>
          ) : (
            <span className="inline-flex items-center space-x-1 bg-emerald-50 text-emerald-700 text-[10px] font-semibold px-1.5 py-0.5 rounded border border-emerald-200">
              <CheckCircle2 className="w-2.5 h-2.5 text-emerald-600" />
              <span>OK</span>
            </span>
          )}
        </div>
      </div>

      <div className="text-[10px] text-slate-500 truncate my-1">
        <span>{cust.district_name || 'Counter'}</span>
        {cust.area_name && <span> &mdash; {cust.area_name}</span>}
        {cust.phone && <span className="font-mono text-slate-400"> &bull; {cust.phone}</span>}
      </div>

      <div className="flex items-center justify-between text-[11px] pt-1 border-t border-slate-100 font-mono tabular-nums">
        <span className="text-[10px] font-semibold text-slate-500 uppercase">Balance</span>
        <span className={`font-bold ${cust.current_balance_paise > 0 ? 'text-amber-700' : 'text-emerald-700'}`}>
          {cust.current_balance_paise > 0
            ? `${formatINR(cust.current_balance_paise)} Dr`
            : '0.00 Cr'}
        </span>
      </div>
    </div>
  );
});

// ============================================================================
// MAIN COMPONENT
// ============================================================================

const WINDOW_BATCH_SIZE = 80;

export default function AlphabeticalOverlayModal({
  type,
  isOpen,
  title,
  initialQuery = '',
  activeVoucherType = 'KACCHA_ESTIMATE',
  trackStock = true,
  customers = [],
  items = [],
  partyLastRates,
  itemViewMode: controlledItemViewMode,
  lastAddedProductId = null,
  lastAddedVariantId = null,
  onChangeItemViewMode,
  onSelectCustomer,
  onSelectItem,
  onCreateNew,
  onClose,
  lastEmptyEnterTimeRef,
  onDoubleEnterExit,
}: AlphabeticalOverlayModalProps) {
  // Step 1 Mode (JUMP vs FILTER)
  const [mode, setMode] = useState<'JUMP' | 'FILTER'>('FILTER');
  const [filterQuery, setFilterQuery] = useState(initialQuery);
  const deferredFilterQuery = useDeferredValue(filterQuery);
  const [selectedLetter, setSelectedLetter] = useState<string>('ALL');
  const [activeIndex, setActiveIndex] = useState(0);
  const [selectedCategory, setSelectedCategory] = useState<string>('ALL');
  const [windowStart, setWindowStart] = useState<number>(0);
  const [visibleCount, setVisibleCount] = useState<number>(WINDOW_BATCH_SIZE);

  // Two-Step Item Drill-Down State
  const [itemStep, setItemStep] = useState<'PARENTS' | 'VARIANTS'>('PARENTS');
  const [selectedParentId, setSelectedParentId] = useState<string | null>(null);
  const [step2SelectedType, setStep2SelectedType] = useState<string>('ALL');
  const [step2FilterQuery, setStep2FilterQuery] = useState<string>('');
  const [variantActiveIndex, setVariantActiveIndex] = useState<number>(0);

  const step1RestoreRef = useRef<{
    parentId: string;
    activeIndex: number;
    scrollTop: number;
  } | null>(null);
  const skipNextParentScrollIntoViewRef = useRef(false);

  const [internalItemViewMode, setInternalItemViewMode] = useState<ItemViewMode>(() => {
    if (typeof window !== 'undefined') {
      const saved = window.localStorage.getItem(ITEM_VIEW_STORAGE_KEY);
      if (saved === 'TILES' || saved === 'LIST') return saved;
    }
    return 'LIST';
  });

  const activeItemViewMode: ItemViewMode = controlledItemViewMode ?? internalItemViewMode;
  const setAndPersistItemViewMode = useCallback(
    (nextMode: ItemViewMode) => {
      if (typeof window !== 'undefined') {
        window.localStorage.setItem(ITEM_VIEW_STORAGE_KEY, nextMode);
      }
      setInternalItemViewMode(nextMode);
      onChangeItemViewMode?.(nextMode);
    },
    [onChangeItemViewMode]
  );

  const handleToggleItemViewMode = useCallback(() => {
    const next: ItemViewMode = activeItemViewMode === 'LIST' ? 'TILES' : 'LIST';
    setAndPersistItemViewMode(next);
  }, [activeItemViewMode, setAndPersistItemViewMode]);

  // Disarm double-enter exit after 400ms passes
  useEffect(() => {
    if (isOpen && lastEmptyEnterTimeRef && lastEmptyEnterTimeRef.current !== null) {
      const elapsed = Date.now() - lastEmptyEnterTimeRef.current;
      const remaining = Math.max(0, 400 - elapsed);
      const timer = setTimeout(() => {
        if (lastEmptyEnterTimeRef) {
          lastEmptyEnterTimeRef.current = null;
        }
      }, remaining);
      return () => clearTimeout(timer);
    }
  }, [isOpen, lastEmptyEnterTimeRef]);

  const [gridCols, setGridCols] = useState(4);
  const [jumpBuffer, setJumpBuffer] = useState('');
  const jumpTimeoutRef = useRef<NodeJS.Timeout | null>(null);

  // Credit-Lock Guard State (Customer only)
  const [lockError, setLockError] = useState<{
    customerName: string;
    overdueAmountPaise: number;
    overdueDays: number;
    billNumber: string;
    reason: string;
    customerRecord: CustomerOverlayRecord;
  } | null>(null);
  const [showPinOverride, setShowPinOverride] = useState(false);
  const [adminPin, setAdminPin] = useState('');
  const [pinError, setPinError] = useState<string | null>(null);
  const [isVerifyingPin, setIsVerifyingPin] = useState(false);
  const [pinConfigured, setPinConfigured] = useState<boolean | null>(null);
  const router = useRouter();
  const { verifyApprovalPin, getApprovalPinStatus } = useStaffRole();

  const modalContainerRef = useRef<HTMLDivElement>(null);
  const listContainerRef = useRef<HTMLDivElement>(null);
  const variantListContainerRef = useRef<HTMLDivElement>(null);
  const pinInputRef = useRef<HTMLInputElement>(null);
  const step2SearchRef = useRef<HTMLInputElement>(null);

  // 1. Group Items by Parent Product (Step 1) or Sorted Customers
  const parentGroups = useMemo(() => {
    if (type !== 'ITEM') return [] as ParentProductGroup<ItemOverlayRecord>[];
    return groupCatalogEntriesByParent<ItemOverlayRecord>(items);
  }, [type, items]);

  const sortedCustomerList = useMemo(() => {
    if (type !== 'CUSTOMER') return [] as CustomerOverlayRecord[];
    return [...customers].sort((a, b) =>
      a.name.localeCompare(b.name, undefined, { sensitivity: 'base' })
    );
  }, [type, customers]);

  const sortedRawList = type === 'CUSTOMER' ? sortedCustomerList : parentGroups;

  const itemCategories = useMemo(() => {
    if (type !== 'ITEM') return [];
    const set = new Set<string>();
    for (const grp of parentGroups) {
      set.add(grp.category_name || 'General');
    }
    return Array.from(set).sort((a, b) => a.localeCompare(b, undefined, { sensitivity: 'base' }));
  }, [type, parentGroups]);

  // Category-filtered base list
  const categoryFilteredList = useMemo(() => {
    if (type !== 'ITEM' || selectedCategory === 'ALL') return sortedRawList;
    return parentGroups.filter((grp) => grp.category_name === selectedCategory);
  }, [type, selectedCategory, sortedRawList, parentGroups]);

  // 2. Precompute O(1) letterIndexMap and letterCountMap on Parent Groups / Customers
  const letterIndexMap = useMemo(() => {
    const map: Record<string, number> = {};
    for (let i = 0; i < categoryFilteredList.length; i++) {
      const key = getLetterKey(categoryFilteredList[i].name);
      if (map[key] === undefined) {
        map[key] = i;
      }
    }
    return map;
  }, [categoryFilteredList]);

  const letterCountMap = useMemo(() => {
    const counts: Record<string, number> = {};
    for (const entry of categoryFilteredList) {
      const key = getLetterKey(entry.name);
      counts[key] = (counts[key] || 0) + 1;
    }
    return counts;
  }, [categoryFilteredList]);

  // 3. Displayed Step 1 List (Decoupled: Search forces ALL letter; matches both Parent & Child fields)
  const displayedList = useMemo<
    Array<CustomerOverlayRecord | ParentProductGroup<ItemOverlayRecord>>
  >(() => {
    return filterCatalogOverlayEntries(
      categoryFilteredList as Array<CustomerOverlayRecord | ParentProductGroup<ItemOverlayRecord>>,
      {
        searchQuery: deferredFilterQuery,
        activeLetter: selectedLetter,
        selectedCategory: 'ALL',
        type,
      }
    );
  }, [categoryFilteredList, deferredFilterQuery, selectedLetter, type]);

  // Active Step 2 Parent Group & Filtered Variants
  const activeParentGroup = useMemo(() => {
    if (type !== 'ITEM' || !selectedParentId) return null;
    return parentGroups.find((g) => g.id === selectedParentId) || null;
  }, [type, selectedParentId, parentGroups]);

  const displayedVariants = useMemo(() => {
    if (!activeParentGroup) return [];
    return filterGroupVariants(activeParentGroup.visibleVariants, {
      selectedType: step2SelectedType,
      searchQuery: step2FilterQuery,
    });
  }, [activeParentGroup, step2SelectedType, step2FilterQuery]);

  // Parent-level Prev Rate summary map (O(N) once when rates/groups change)
  const parentPrevRateSummary = useMemo(() => {
    const map = new Map<
      string,
      { hasPrev: boolean; singlePrevRate: PartyLastRateEntry | null }
    >();
    if (type !== 'ITEM' || !partyLastRates) return map;

    for (const grp of parentGroups) {
      let hasPrev = false;
      let firstMatch: PartyLastRateEntry | null = null;
      for (const v of grp.visibleVariants) {
        const hit = lookupPartyLastRate(
          partyLastRates,
          v.product_id || grp.product_id,
          v.size_id,
          v.variant_id
        );
        if (hit && hit.rate_paise > 0) {
          hasPrev = true;
          if (!firstMatch) firstMatch = hit;
        }
      }
      if (hasPrev) {
        map.set(grp.id, { hasPrev: true, singlePrevRate: firstMatch });
      }
    }
    return map;
  }, [type, parentGroups, partyLastRates]);

  // 4. Measure Tailwind Breakpoint Columns for Exact 4-Way Navigation
  useEffect(() => {
    const measure = () => {
      const w = window.innerWidth;
      if (type === 'ITEM') {
        if (w >= 1024) setGridCols(3);
        else if (w >= 768) setGridCols(2);
        else setGridCols(1);
      } else {
        if (w >= 1280) setGridCols(4);
        else if (w >= 1024) setGridCols(3);
        else if (w >= 768) setGridCols(2);
        else setGridCols(1);
      }
    };

    measure();
    window.addEventListener('resize', measure);
    return () => window.removeEventListener('resize', measure);
  }, [isOpen, type]);

  const isItemListView = type === 'ITEM' && activeItemViewMode === 'LIST';
  const effectiveCols = isItemListView ? 1 : gridCols;

  const getLevel1PrimaryLabel = useCallback(
    (entry: CustomerOverlayRecord | ParentProductGroup<ItemOverlayRecord>) =>
      (entry as ParentProductGroup<ItemOverlayRecord>).product_name || entry.name || '',
    []
  );
  const getLevel1SecondaryText = useCallback(
    (entry: CustomerOverlayRecord | ParentProductGroup<ItemOverlayRecord>) => {
      const anyEntry = entry as any;
      return [
        anyEntry.hsn_code,
        anyEntry.item_code,
        anyEntry.variant_code,
        anyEntry.sku,
        anyEntry.phone,
        anyEntry.searchKey,
      ]
        .filter(Boolean)
        .join(' ');
    },
    []
  );

  const handleLevel1Jump = useCallback(
    (jumpIdx: number) => {
      const win = computeCenteredOverlayWindow(displayedList.length, jumpIdx, WINDOW_BATCH_SIZE);
      setWindowStart(win.start);
      setVisibleCount(win.end);
      setActiveIndex(jumpIdx);
    },
    [displayedList.length]
  );

  const level1TypeAhead = useTypeAheadJump({
    items: displayedList,
    activeIndex,
    onJump: handleLevel1Jump,
    getPrimaryLabel: getLevel1PrimaryLabel,
    getSecondaryText: getLevel1SecondaryText,
    timeoutMs: 1800,
    enabled: isOpen && itemStep === 'PARENTS' && !showPinOverride && !lockError,
  });

  const getLevel2PrimaryLabel = useCallback(
    (v: ItemOverlayRecord) => mergeTypeAndSize(v.variant_type, v.size_name) || v.name || '',
    []
  );
  const getLevel2SecondaryText = useCallback(
    (v: ItemOverlayRecord) =>
      [v.variant_code, v.sku, v.hsn_code].filter(Boolean).join(' '),
    []
  );

  const level2TypeAhead = useTypeAheadJump({
    items: displayedVariants,
    activeIndex: variantActiveIndex,
    onJump: (jumpIdx) => setVariantActiveIndex(jumpIdx),
    getPrimaryLabel: getLevel2PrimaryLabel,
    getSecondaryText: getLevel2SecondaryText,
    timeoutMs: 1800,
    enabled: isOpen && itemStep === 'VARIANTS' && !showPinOverride && !lockError,
  });

  // Ensure windowStart/visibleCount always covers activeIndex on arrow/page navigation
  useEffect(() => {
    if (!isOpen || itemStep !== 'PARENTS' || displayedList.length === 0) return;
    if (activeIndex < windowStart || activeIndex >= visibleCount) {
      const win = computeCenteredOverlayWindow(displayedList.length, activeIndex, WINDOW_BATCH_SIZE);
      setWindowStart(win.start);
      setVisibleCount(win.end);
    }
  }, [activeIndex, windowStart, visibleCount, displayedList.length, isOpen, itemStep]);

  // Reset modal cleanly on open
  useEffect(() => {
    if (isOpen) {
      if (typeof window !== 'undefined' && !controlledItemViewMode) {
        const saved = window.localStorage.getItem(ITEM_VIEW_STORAGE_KEY);
        if (saved === 'TILES' || saved === 'LIST') setInternalItemViewMode(saved);
      }
      const cleanInit =
        initialQuery && initialQuery.trim() && initialQuery.trim() !== 'Counter Cash Customer'
          ? initialQuery.trim()
          : '';
      setFilterQuery(cleanInit);
      setMode('FILTER');
      setSelectedLetter('ALL');
      setSelectedCategory('ALL');
      let targetIdx = 0;
      let nextStart = 0;
      let nextEnd = WINDOW_BATCH_SIZE;
      if (type === 'ITEM' && !cleanInit && lastAddedProductId) {
        const foundIdx = sortedRawList.findIndex(
          (g: any) => g.id === lastAddedProductId || g.product_id === lastAddedProductId
        );
        if (foundIdx >= 0) {
          targetIdx = foundIdx;
          const win = computeCenteredOverlayWindow(sortedRawList.length, foundIdx, WINDOW_BATCH_SIZE);
          nextStart = win.start;
          nextEnd = win.end;
        }
      }
      setWindowStart(nextStart);
      setVisibleCount(nextEnd);
      setJumpBuffer('');
      setActiveIndex(targetIdx);
      setItemStep('PARENTS');
      setSelectedParentId(null);
      setStep2SelectedType('ALL');
      setStep2FilterQuery('');
      setVariantActiveIndex(0);
      level1TypeAhead.clearBuffer();
      level2TypeAhead.clearBuffer();
      step1RestoreRef.current = null;
      skipNextParentScrollIntoViewRef.current = false;
      setLockError(null);
      setShowPinOverride(false);
      setAdminPin('');
      setPinError(null);
      if (listContainerRef.current) {
        listContainerRef.current.scrollTop = 0;
      }
      setTimeout(() => {
        listContainerRef.current?.focus();
      }, 10);
    } else {
      level1TypeAhead.clearBuffer();
      level2TypeAhead.clearBuffer();
      setStep2FilterQuery('');
      setVariantActiveIndex(0);
    }
  }, [isOpen, initialQuery, controlledItemViewMode]);

  // Reset Step 1 window and activeIndex ONLY when user actively changes Step 1 filter/letter/category
  useEffect(() => {
    if (
      type === 'ITEM' &&
      !deferredFilterQuery.trim() &&
      selectedLetter === 'ALL' &&
      selectedCategory === 'ALL' &&
      lastAddedProductId
    ) {
      return;
    }
    setVisibleCount(WINDOW_BATCH_SIZE);
    setActiveIndex(0);
    if (listContainerRef.current && itemStep === 'PARENTS') {
      listContainerRef.current.scrollTop = 0;
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [deferredFilterQuery, selectedLetter, selectedCategory]);

  // Expand Step 1 render window near bottom
  useEffect(() => {
    if (!isOpen || itemStep !== 'PARENTS') return;
    if (activeIndex >= visibleCount - 12 && visibleCount < displayedList.length) {
      setVisibleCount((prev) =>
        Math.min(displayedList.length, Math.max(prev + WINDOW_BATCH_SIZE, activeIndex + 24))
      );
    }
  }, [activeIndex, visibleCount, displayedList.length, isOpen, itemStep]);

  // Scroll Step 1 active parent/customer into view
  useEffect(() => {
    if (!isOpen || itemStep !== 'PARENTS' || !listContainerRef.current) return;
    if (skipNextParentScrollIntoViewRef.current) {
      skipNextParentScrollIntoViewRef.current = false;
      return;
    }
    const activeEl = listContainerRef.current.querySelector(
      `[data-overlay-idx="${activeIndex}"]`
    ) as HTMLElement | null;
    if (activeEl) {
      activeEl.scrollIntoView({ block: 'center' });
    }
  }, [activeIndex, visibleCount, isOpen, itemStep]);

  // Scroll Step 2 active variant into view across responsive desktop table & mobile cards
  useEffect(() => {
    if (!isOpen || itemStep !== 'VARIANTS' || !variantListContainerRef.current) return;
    const candidates = Array.from(
      variantListContainerRef.current.querySelectorAll(`[data-variant-idx="${variantActiveIndex}"]`)
    ) as HTMLElement[];
    const visibleTarget = candidates.find((el) => el.offsetParent !== null) || candidates[0];
    if (visibleTarget) {
      visibleTarget.scrollIntoView({ block: 'nearest' });
    }
  }, [variantActiveIndex, isOpen, itemStep, displayedVariants.length]);

  const handleContainerScroll = useCallback(
    (e: React.UIEvent<HTMLDivElement>) => {
      const el = e.currentTarget;
      if (visibleCount >= displayedList.length) return;
      if (el.scrollHeight - el.scrollTop - el.clientHeight < 280) {
        setVisibleCount((prev) => Math.min(displayedList.length, prev + WINDOW_BATCH_SIZE));
      }
    },
    [visibleCount, displayedList.length]
  );

  // Focus PIN input when PIN override is triggered
  useEffect(() => {
    if (showPinOverride) {
      pinInputRef.current?.focus();
    }
  }, [showPinOverride]);

  const effectiveActiveLetter = filterQuery.trim().length > 0 ? 'ALL' : selectedLetter;

  const handleSelectLetterPill = useCallback((char: string) => {
    setFilterQuery('');
    setSelectedLetter(char);
    setMode(char === 'ALL' ? 'FILTER' : 'JUMP');
    setVisibleCount(WINDOW_BATCH_SIZE);
    setActiveIndex(0);
    if (listContainerRef.current) {
      listContainerRef.current.scrollTop = 0;
    }
    modalContainerRef.current?.focus();
  }, []);

  // Enter Step 2 or direct-select when visibleVariants.length <= 1
  const handleActivateParentGroup = useCallback(
    (group: ParentProductGroup<ItemOverlayRecord>, overridePrevRate?: boolean) => {
      if (!group || group.visibleVariants.length === 0) return;

      if (group.visibleVariants.length <= 1) {
        const onlyItem = group.visibleVariants[0];
        if (overridePrevRate) {
          const prev = lookupPartyLastRate(
            partyLastRates,
            onlyItem.product_id || group.product_id,
            onlyItem.size_id,
            onlyItem.variant_id
          );
          if (prev && prev.rate_paise > 0) {
            onSelectItem?.(onlyItem, {
              applyPrevRate: true,
              overrideRatePaise: prev.rate_paise,
            });
            return;
          }
        }
        onSelectItem?.(onlyItem);
        return;
      }

      const idxInList = displayedList.findIndex(
        (entry) => (entry as ParentProductGroup<ItemOverlayRecord>).id === group.id
      );
      step1RestoreRef.current = {
        parentId: group.id,
        activeIndex: idxInList >= 0 ? idxInList : activeIndex,
        scrollTop: listContainerRef.current?.scrollTop ?? 0,
      };

      const bestVariantIdx = findBestMatchingVariantIndex(
        group.visibleVariants,
        filterQuery
      );

      level1TypeAhead.clearBuffer();
      level2TypeAhead.clearBuffer();
      setSelectedParentId(group.id);
      setStep2SelectedType('ALL');
      setStep2FilterQuery('');
      setVariantActiveIndex(bestVariantIdx);
      setItemStep('VARIANTS');
      setTimeout(() => {
        variantListContainerRef.current?.focus();
      }, 10);
    },
    [displayedList, activeIndex, filterQuery, partyLastRates, onSelectItem, level1TypeAhead, level2TypeAhead]
  );

  // Back from Step 2 -> Step 1 preserving parent highlight, search/letter filters & scroll offset
  const handleBackToParents = useCallback(() => {
    const snap = step1RestoreRef.current;
    level1TypeAhead.clearBuffer();
    level2TypeAhead.clearBuffer();
    setItemStep('PARENTS');
    setSelectedParentId(null);
    setStep2SelectedType('ALL');
    setStep2FilterQuery('');
    setVariantActiveIndex(0);

    if (snap) {
      const idx = (displayedList as ParentProductGroup<ItemOverlayRecord>[]).findIndex(
        (g) => g.id === snap.parentId
      );
      const restoredIndex =
        idx >= 0
          ? idx
          : Math.min(Math.max(0, snap.activeIndex), Math.max(0, displayedList.length - 1));
      skipNextParentScrollIntoViewRef.current = true;
      setVisibleCount((prev) => Math.max(prev, restoredIndex + 24));
      setActiveIndex(restoredIndex);
      requestAnimationFrame(() => {
        if (listContainerRef.current) {
          listContainerRef.current.scrollTop = snap.scrollTop;
          listContainerRef.current.focus();
        }
      });
    } else {
      requestAnimationFrame(() => {
        listContainerRef.current?.focus();
      });
    }
  }, [displayedList, level1TypeAhead, level2TypeAhead]);

  // Customer selection handler (preserved)
  const handleConfirmCustomerSelection = useCallback(
    (cust: CustomerOverlayRecord) => {
      const isBlacklisted = Boolean(cust.is_blacklisted);
      const isCreditHold = Boolean(cust.credit_hold);
      const limitDays = cust.credit_limit_days ?? 30;
      const overdueDays = cust.overdue_days ?? (cust.current_balance_paise > 0 && limitDays < 20 ? limitDays + 10 : 0);
      const isOverdue = overdueDays > limitDays && cust.current_balance_paise > 0;

      if (isBlacklisted || isCreditHold || isOverdue) {
        const reason = isBlacklisted
          ? `Customer is BLACKLISTED: ${cust.blacklist_reason || 'Invoicing blocked by management'}`
          : isCreditHold
          ? `Customer is on CREDIT HOLD: ${cust.credit_hold_reason || 'Credit limit exceeded'}`
          : `Overdue credit limit exceeded (${overdueDays} days > ${limitDays} days allowed)`;

        setLockError({
          customerName: cust.name,
          overdueAmountPaise: cust.overdue_amount_paise || cust.current_balance_paise,
          overdueDays: overdueDays || limitDays + 1,
          billNumber: cust.overdue_bill_number || 'INV-OVERDUE-01',
          reason,
          customerRecord: cust,
        });
        return;
      }

      onSelectCustomer?.(cust);
    },
    [onSelectCustomer]
  );

  // Admin PIN Override verification (Customer credit lock)
  const handleExecutePinOverride = async () => {
    if (!adminPin.trim() || isVerifyingPin) return;
    setIsVerifyingPin(true);
    setPinError(null);

    try {
      const res = await verifyApprovalPin(
        adminPin.trim(),
        'CREDIT_LOCK_OVERRIDE',
        lockError?.customerRecord?.id
      );

      if (res.success) {
        if (lockError && lockError.customerRecord) {
          const overrideCust = lockError.customerRecord;
          setLockError(null);
          setShowPinOverride(false);
          setAdminPin('');
          onSelectCustomer?.(overrideCust);
        }
      } else if (res.code === 'PIN_NOT_CONFIGURED') {
        setPinError('Approval PIN not configured. Setup required in Admin Settings.');
      } else if (res.code === 'PIN_LOCKED') {
        setPinError(`Security lockout active (~${res.minutes_remaining || 15}m remaining).`);
      } else {
        const remaining = typeof res.attempts_remaining === 'number' ? ` (${res.attempts_remaining} attempts left)` : '';
        setPinError((res.message || 'Invalid Manager PIN.') + remaining);
        pinInputRef.current?.focus();
        pinInputRef.current?.select();
      }
    } catch (err: any) {
      setPinError(err.message || 'Error verifying PIN.');
    } finally {
      setIsVerifyingPin(false);
    }
  };

  // Dedicated window keydown listener for Step 1 + Step 2 navigation
  useEffect(() => {
    if (!isOpen) return;

    const handleKeyDown = (e: KeyboardEvent) => {
      // 1. PIN Override Dialog Trapping
      if (showPinOverride) {
        if (e.key === 'Escape') {
          e.preventDefault();
          e.stopPropagation();
          setShowPinOverride(false);
          setPinError(null);
          setAdminPin('');
          return;
        }
        if (e.key === 'Enter') {
          e.preventDefault();
          e.stopPropagation();
          handleExecutePinOverride();
          return;
        }
        return;
      }

      // 2. Alt+C: Quick Create New
      if (e.altKey && (e.key === 'c' || e.key === 'C')) {
        e.preventDefault();
        e.stopPropagation();
        onCreateNew?.();
        return;
      }

      // =====================================================================
      // STEP 2 KEYBOARD NAVIGATION (TYPE & SIZE PICKER)
      // =====================================================================
      if (type === 'ITEM' && itemStep === 'VARIANTS') {
        if (lastEmptyEnterTimeRef) lastEmptyEnterTimeRef.current = null;

        const isInsideStep2Search = document.activeElement === step2SearchRef.current;

        if (e.key === 'Escape') {
          e.preventDefault();
          e.stopPropagation();
          e.stopImmediatePropagation?.();
          if (isInsideStep2Search) {
            if (step2FilterQuery.length > 0) {
              setStep2FilterQuery('');
              setVariantActiveIndex(0);
              return;
            }
            handleBackToParents();
            return;
          }
          if (level2TypeAhead.buffer.length > 0) {
            level2TypeAhead.clearBuffer();
            return;
          }
          handleBackToParents();
          return;
        }

        if (e.key === 'Backspace') {
          if (isInsideStep2Search) {
            return;
          }
          e.preventDefault();
          e.stopPropagation();
          if (level2TypeAhead.buffer.length > 0) {
            level2TypeAhead.popBufferChar();
          } else {
            handleBackToParents();
          }
          return;
        }

        if (e.key === '/' && !isInsideStep2Search) {
          e.preventDefault();
          e.stopPropagation();
          level2TypeAhead.clearBuffer();
          step2SearchRef.current?.focus();
          return;
        }

        if (e.altKey && (e.key === 'p' || e.key === 'P')) {
          e.preventDefault();
          e.stopPropagation();
          const chosen = displayedVariants[variantActiveIndex];
          if (chosen) {
            const prev = lookupPartyLastRate(
              partyLastRates,
              chosen.product_id || activeParentGroup?.product_id,
              chosen.size_id,
              chosen.variant_id
            );
            if (prev && prev.rate_paise > 0) {
              level2TypeAhead.clearBuffer();
              onSelectItem?.(chosen, {
                applyPrevRate: true,
                overrideRatePaise: prev.rate_paise,
              });
            }
          }
          return;
        }

        if (e.key === 'ArrowDown') {
          e.preventDefault();
          e.stopPropagation();
          if (isInsideStep2Search) {
            step2SearchRef.current?.blur();
            variantListContainerRef.current?.focus();
            setVariantActiveIndex(0);
            return;
          }
          setVariantActiveIndex((prev) =>
            Math.min(Math.max(0, displayedVariants.length - 1), prev + 1)
          );
          return;
        }

        if (e.key === 'ArrowUp') {
          e.preventDefault();
          e.stopPropagation();
          setVariantActiveIndex((prev) => Math.max(0, prev - 1));
          return;
        }

        if (e.key === 'PageDown') {
          e.preventDefault();
          e.stopPropagation();
          setVariantActiveIndex((prev) =>
            Math.min(Math.max(0, displayedVariants.length - 1), prev + 6)
          );
          return;
        }

        if (e.key === 'PageUp') {
          e.preventDefault();
          e.stopPropagation();
          setVariantActiveIndex((prev) => Math.max(0, prev - 6));
          return;
        }

        if (e.key === 'Home') {
          e.preventDefault();
          e.stopPropagation();
          setVariantActiveIndex(0);
          return;
        }

        if (e.key === 'End') {
          e.preventDefault();
          e.stopPropagation();
          setVariantActiveIndex(Math.max(0, displayedVariants.length - 1));
          return;
        }

        if (e.key === 'Enter') {
          e.preventDefault();
          e.stopPropagation();
          e.stopImmediatePropagation?.();
          level2TypeAhead.clearBuffer();
          const chosen = displayedVariants[variantActiveIndex] || displayedVariants[0];
          if (chosen) {
            onSelectItem?.(chosen);
          }
          return;
        }

        // Let step2SearchRef handle normal text typing naturally if focused
        if (isInsideStep2Search) {
          return;
        }

        level2TypeAhead.handleTypeAheadKeyDown(e);
        return;

        return;
      }

      // =====================================================================
      // STEP 1 KEYBOARD NAVIGATION (PARENT PRODUCT LIST / CUSTOMER PICKER)
      // =====================================================================

      // Alt+V: Toggle List View / Tiles View in Item Selector
      if (type === 'ITEM' && e.altKey && (e.key === 'v' || e.key === 'V')) {
        e.preventDefault();
        e.stopPropagation();
        handleToggleItemViewMode();
        return;
      }

      // Alt+P on Step 1 when highlighted parent has 1 visible option with Prev Rate
      if (type === 'ITEM' && e.altKey && (e.key === 'p' || e.key === 'P')) {
        const grp = displayedList[activeIndex] as ParentProductGroup<ItemOverlayRecord> | undefined;
        if (grp && grp.visibleVariants?.length === 1) {
          e.preventDefault();
          e.stopPropagation();
          handleActivateParentGroup(grp, true);
        }
        return;
      }

      // Escape: Clear Type-Ahead Buffer / Letter first or Close
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        e.stopImmediatePropagation?.();
        if (lockError) {
          setLockError(null);
          return;
        }
        if (level1TypeAhead.buffer.length > 0) {
          level1TypeAhead.clearBuffer();
          return;
        }
        if (filterQuery.length > 0) {
          setFilterQuery('');
          setSelectedLetter('ALL');
          return;
        }
        if (selectedLetter !== 'ALL') {
          setSelectedLetter('ALL');
          return;
        }
        if (lastEmptyEnterTimeRef) {
          lastEmptyEnterTimeRef.current = null;
        }
        onClose(true);
        return;
      }

      if (e.key === 'ArrowRight') {
        e.preventDefault();
        e.stopPropagation();
        if (lastEmptyEnterTimeRef) lastEmptyEnterTimeRef.current = null;
        setActiveIndex((prev) => Math.min(displayedList.length - 1, prev + 1));
        return;
      }

      if (e.key === 'ArrowLeft') {
        e.preventDefault();
        e.stopPropagation();
        if (lastEmptyEnterTimeRef) lastEmptyEnterTimeRef.current = null;
        setActiveIndex((prev) => Math.max(0, prev - 1));
        return;
      }

      if (e.key === 'ArrowDown') {
        e.preventDefault();
        e.stopPropagation();
        if (lastEmptyEnterTimeRef) lastEmptyEnterTimeRef.current = null;
        setActiveIndex((prev) => Math.min(displayedList.length - 1, prev + effectiveCols));
        return;
      }

      if (e.key === 'ArrowUp') {
        e.preventDefault();
        e.stopPropagation();
        if (lastEmptyEnterTimeRef) lastEmptyEnterTimeRef.current = null;
        setActiveIndex((prev) => Math.max(0, prev - effectiveCols));
        return;
      }

      if (e.key === 'PageDown') {
        e.preventDefault();
        e.stopPropagation();
        if (lastEmptyEnterTimeRef) lastEmptyEnterTimeRef.current = null;
        setActiveIndex((prev) => Math.min(displayedList.length - 1, prev + effectiveCols * 4));
        return;
      }

      if (e.key === 'PageUp') {
        e.preventDefault();
        e.stopPropagation();
        if (lastEmptyEnterTimeRef) lastEmptyEnterTimeRef.current = null;
        setActiveIndex((prev) => Math.max(0, prev - effectiveCols * 4));
        return;
      }

      if (e.key === 'Home') {
        e.preventDefault();
        e.stopPropagation();
        if (lastEmptyEnterTimeRef) lastEmptyEnterTimeRef.current = null;
        setActiveIndex(0);
        return;
      }

      if (e.key === 'End') {
        e.preventDefault();
        e.stopPropagation();
        if (lastEmptyEnterTimeRef) lastEmptyEnterTimeRef.current = null;
        setActiveIndex(Math.max(0, displayedList.length - 1));
        return;
      }

      // Enter: Confirm customer OR Drill-down/Direct-Select Parent Product OR Double-Enter Exit
      if (e.key === 'Enter') {
        e.preventDefault();
        e.stopPropagation();
        e.stopImmediatePropagation?.();

        const now = Date.now();
        if (
          lastEmptyEnterTimeRef &&
          lastEmptyEnterTimeRef.current !== null &&
          now - lastEmptyEnterTimeRef.current <= 700 &&
          filterQuery.trim() === '' &&
          onDoubleEnterExit
        ) {
          lastEmptyEnterTimeRef.current = null;
          onDoubleEnterExit();
          return;
        }

        if (lastEmptyEnterTimeRef) {
          lastEmptyEnterTimeRef.current = null;
        }

        if (displayedList.length > 0 && displayedList[activeIndex]) {
          level1TypeAhead.clearBuffer();
          if (type === 'CUSTOMER') {
            handleConfirmCustomerSelection(displayedList[activeIndex] as CustomerOverlayRecord);
          } else {
            handleActivateParentGroup(
              displayedList[activeIndex] as ParentProductGroup<ItemOverlayRecord>
            );
          }
        }
        return;
      }

      // F10: Quick PIN Override for customer credit lock
      if (e.key === 'F10' && lockError) {
        e.preventDefault();
        e.stopPropagation();
        setShowPinOverride(true);
        return;
      }

      if (e.key === 'Backspace') {
        e.preventDefault();
        e.stopPropagation();
        if (lastEmptyEnterTimeRef) lastEmptyEnterTimeRef.current = null;
        level1TypeAhead.popBufferChar();
        return;
      }

      if (level1TypeAhead.handleTypeAheadKeyDown(e)) {
        if (lastEmptyEnterTimeRef) lastEmptyEnterTimeRef.current = null;
        return;
      }
    };

    window.addEventListener('keydown', handleKeyDown, true);
    return () => {
      window.removeEventListener('keydown', handleKeyDown, true);
      if (jumpTimeoutRef.current) clearTimeout(jumpTimeoutRef.current);
    };
  }, [
    isOpen,
    mode,
    filterQuery,
    jumpBuffer,
    displayedList,
    activeIndex,
    effectiveCols,
    letterIndexMap,
    lockError,
    showPinOverride,
    type,
    selectedLetter,
    itemStep,
    displayedVariants,
    variantActiveIndex,
    step2FilterQuery,
    level1TypeAhead,
    level2TypeAhead,
    activeParentGroup,
    partyLastRates,
    handleSelectLetterPill,
    handleToggleItemViewMode,
    handleConfirmCustomerSelection,
    handleActivateParentGroup,
    handleBackToParents,
    onSelectItem,
    onCreateNew,
    onClose,
    lastEmptyEnterTimeRef,
    onDoubleEnterExit,
  ]);

  if (!isOpen) return null;

  const isStep2Variants = type === 'ITEM' && itemStep === 'VARIANTS' && activeParentGroup !== null;
  const effectiveStart = filterQuery.trim() || selectedLetter !== 'ALL' || selectedCategory !== 'ALL' ? 0 : windowStart;
  const visibleSlice = displayedList.slice(effectiveStart, Math.max(effectiveStart + WINDOW_BATCH_SIZE, visibleCount));
  const availableLetterMap: Record<string, number | undefined> = {
    ALL: categoryFilteredList.length > 0 ? 0 : undefined,
    ...letterIndexMap,
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center mas-overlay-scrim p-2 sm:p-4 lg:p-5 select-none animate-in fade-in duration-150 ease-out">
      <div
        ref={modalContainerRef}
        tabIndex={-1}
        className="bg-white rounded-xl shadow-2xl border border-[#E2E8F0] max-w-6xl w-full max-h-[92vh] sm:max-h-[90vh] overflow-hidden flex flex-col font-sans outline-none relative"
      >
        {/* 1. TOP HEADER BAR */}
        <div className="bg-[#0F172A] text-white px-4 sm:px-5 py-3 flex flex-wrap items-center justify-between gap-2.5 shrink-0 border-b border-slate-800">
          <div className="flex items-center space-x-3 min-w-0">
            <div className="bg-[#1E40AF] p-2 rounded-lg text-white shrink-0">
              {type === 'CUSTOMER' ? <Users className="w-4 h-4" /> : <Package className="w-4 h-4" />}
            </div>
            <div className="min-w-0">
              <div className="flex items-center space-x-2 flex-wrap">
                <h3 className="font-bold text-sm sm:text-base tracking-tight">
                  {isStep2Variants
                    ? `Select Type & Size — ${activeParentGroup.product_name}`
                    : title || (type === 'CUSTOMER' ? 'Select Customer / Party' : 'Select Item / Product')}
                </h3>
                <span className="bg-slate-800 text-slate-200 text-[11px] font-mono px-2.5 py-0.5 rounded-full border border-slate-700 tabular-nums">
                  {isStep2Variants
                    ? `${displayedVariants.length} of ${activeParentGroup.visibleVariants.length} Variants`
                    : displayedList.length === sortedRawList.length
                    ? `${sortedRawList.length} ${type === 'ITEM' ? 'Products' : 'Entries'}`
                    : `Showing ${displayedList.length} of ${sortedRawList.length} ${type === 'ITEM' ? 'products' : 'entries'}`}
                </span>
              </div>
              <p className="text-[11px] text-slate-400">
                {isStep2Variants
                  ? `Select Type & Size${activeParentGroup.hsn_code ? ` • HSN ${activeParentGroup.hsn_code}` : ''} • Enter to add item, Esc to go back`
                  : '100% Keyboard & Touch Browser • 2-Step Parent → Type/Size Selection'}
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2 flex-wrap">
            {type === 'ITEM' && !isStep2Variants && (
              <div
                className="inline-flex h-10 lg:h-9 rounded-[6px] border border-slate-700 bg-slate-800 p-0.5"
                role="group"
                aria-label="Item Selector View Mode"
              >
                <button
                  type="button"
                  onClick={() => setAndPersistItemViewMode('LIST')}
                  className={`px-2.5 rounded-[4px] text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer transition-colors ${
                    activeItemViewMode === 'LIST'
                      ? 'bg-[#2563EB] text-white'
                      : 'text-slate-300 hover:text-white'
                  }`}
                  title="List View (Alt+V)"
                >
                  <ListIcon className="w-3.5 h-3.5" />
                  <span>List</span>
                </button>
                <button
                  type="button"
                  onClick={() => setAndPersistItemViewMode('TILES')}
                  className={`px-2.5 rounded-[4px] text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer transition-colors ${
                    activeItemViewMode === 'TILES'
                      ? 'bg-[#2563EB] text-white'
                      : 'text-slate-300 hover:text-white'
                  }`}
                  title="Tiles View (Alt+V)"
                >
                  <LayoutGrid className="w-3.5 h-3.5" />
                  <span>Tiles</span>
                </button>
              </div>
            )}

            {!isStep2Variants && (
              <div className="min-h-[44px] lg:min-h-[36px] flex items-center space-x-1.5 bg-slate-800 px-2.5 py-1 rounded-[6px] border border-slate-700">
                <span className="text-[10px] font-semibold text-slate-400 uppercase tracking-wider">
                  Letter:
                </span>
                <span className="bg-[#1E40AF] text-white px-2 py-0.5 rounded text-xs font-mono font-bold">
                  {effectiveActiveLetter}
                </span>
                <span
                  className={`hidden sm:inline text-[11px] font-bold px-2 py-0.5 rounded ${
                    mode === 'JUMP' ? 'bg-slate-700 text-blue-200' : 'bg-[#047857] text-white'
                  }`}
                >
                  {mode === 'JUMP' ? 'Jump [A-Z]' : 'Filter [/]'}
                </span>
                {mode === 'JUMP' && jumpBuffer && (
                  <span className="bg-amber-500 text-slate-950 px-1.5 py-0.5 rounded text-[11px] font-mono font-bold">
                    {jumpBuffer}
                  </span>
                )}
              </div>
            )}

            {onCreateNew && (
              <button
                type="button"
                onClick={onCreateNew}
                className="min-h-[44px] lg:min-h-[36px] bg-[#1E40AF] hover:bg-[#1D4ED8] text-white font-semibold px-3 py-1.5 rounded-lg text-xs inline-flex items-center gap-1 cursor-pointer transition-colors duration-150"
              >
                <Plus className="w-3.5 h-3.5" />
                <span>+ Create New (Alt+C)</span>
              </button>
            )}

            <button
              type="button"
              onClick={() => onClose(false)}
              className="min-h-[44px] min-w-[44px] lg:min-h-[36px] lg:min-w-[36px] flex items-center justify-center text-slate-400 hover:text-white hover:bg-slate-800 rounded-lg transition-colors duration-150 cursor-pointer"
              title="Close (Esc)"
            >
              <X className="w-5 h-5" />
            </button>
          </div>
        </div>

        {/* ================================================================= */}
        {/* STEP 2: TYPE & SIZE DRILL-DOWN PICKER                             */}
        {/* ================================================================= */}
        {isStep2Variants && activeParentGroup ? (
          <>
            {/* Sticky Step 2 Subheader + Type Quick-Filter Pills + Filter Input */}
            <div className="bg-[#F8FAFC] px-4 sm:px-5 py-3 border-b border-[#E2E8F0] space-y-2.5 shrink-0">
              <div className="flex flex-wrap items-center justify-between gap-2.5">
                <div className="flex items-center gap-2.5 min-w-0 flex-wrap">
                  <button
                    type="button"
                    onClick={handleBackToParents}
                    className="h-10 px-3 rounded-[6px] border border-[#E2E8F0] bg-white hover:bg-[#F1F5F9] text-xs font-semibold text-[#0F172A] inline-flex items-center gap-1.5 cursor-pointer mas-focus-ring shrink-0"
                  >
                    <ArrowLeft className="w-4 h-4 text-[#2563EB]" />
                    <span>Back to Products (Esc / Backspace)</span>
                  </button>

                  <div className="min-w-0">
                    <div className="flex items-center gap-2 flex-wrap">
                      <span className="font-bold text-[15px] text-[#0F172A] truncate">
                        {activeParentGroup.product_name}
                      </span>
                      {activeParentGroup.hsn_code && (
                        <span className="font-mono text-[11px] font-semibold px-2 py-0.5 rounded bg-white border border-[#E2E8F0] text-[#475569]">
                          HSN {activeParentGroup.hsn_code}
                        </span>
                      )}
                      <span
                        className={`text-[11px] font-bold px-2.5 py-0.5 rounded-full border ${
                          activeVoucherType === 'PAKKA_GST'
                            ? 'bg-[#EFF6FF] text-[#1D4ED8] border-blue-200'
                            : 'bg-[#F1F5F9] text-[#0F172A] border-[#E2E8F0]'
                        }`}
                      >
                        {activeVoucherType === 'PAKKA_GST' ? 'TAX INVOICE' : 'ESTIMATE MEMO'}
                      </span>
                    </div>
                  </div>
                </div>

                {/* Optional Step 2 search input */}
                <div className="relative w-full sm:w-72">
                  <Search className="w-4 h-4 text-[#64748B] absolute left-3 top-3" />
                  <input
                    ref={step2SearchRef}
                    type="text"
                    value={step2FilterQuery}
                    onChange={(e) => {
                      setStep2FilterQuery(e.target.value);
                      setVariantActiveIndex(0);
                    }}
                    placeholder="Search items inside this product..."
                    className="h-10 w-full pl-9 pr-10 bg-white border border-[#E2E8F0] rounded-[6px] text-[16px] text-[#0F172A] mas-focus-ring"
                  />
                  {step2FilterQuery && (
                    <button
                      type="button"
                      onClick={() => {
                        setStep2FilterQuery('');
                        setVariantActiveIndex(0);
                        step2SearchRef.current?.focus();
                      }}
                      className="absolute right-2 top-1/2 -translate-y-1/2 w-6 h-6 rounded-full bg-[#F1F5F9] hover:bg-[#E2E8F0] text-sm font-bold text-[#475569] inline-flex items-center justify-center cursor-pointer"
                      aria-label="Clear search"
                      title="Clear search (Esc)"
                    >
                      &times;
                    </button>
                  )}
                </div>
                {level2TypeAhead.buffer.length > 0 && (
                  <div className="inline-flex items-center gap-2 px-3 py-1 rounded-full bg-[#FFF7ED] border border-[#FDBA74] text-[#9A3412] text-xs font-semibold shadow-sm shrink-0">
                    <span>Jumping: &ldquo;{level2TypeAhead.buffer}&rdquo;</span>
                    <button
                      type="button"
                      onClick={() => {
                        level2TypeAhead.clearBuffer();
                        variantListContainerRef.current?.focus();
                      }}
                      className="w-4 h-4 rounded-full bg-[#FED7AA] hover:bg-[#FDBA74] text-[#9A3412] inline-flex items-center justify-center font-bold cursor-pointer leading-none"
                      aria-label="Clear jump"
                    >
                      &times;
                    </button>
                  </div>
                )}
              </div>

              {/* Type Quick-Filter Pills (when > 1 distinct Type) */}
              {activeParentGroup.distinctTypes.length > 1 && (
                <div className="flex items-center gap-1.5 overflow-x-auto pt-0.5">
                  <button
                    type="button"
                    onClick={() => {
                      setStep2SelectedType('ALL');
                      setVariantActiveIndex(0);
                    }}
                    className={`h-10 px-3 rounded-[6px] text-xs font-semibold border shrink-0 cursor-pointer transition-colors ${
                      step2SelectedType === 'ALL'
                        ? 'bg-[#2563EB] border-[#2563EB] text-white'
                        : 'bg-white border-[#E2E8F0] text-[#0F172A] hover:bg-[#F1F5F9]'
                    }`}
                  >
                    All Types ({activeParentGroup.visibleVariants.length})
                  </button>
                  {activeParentGroup.distinctTypes.map((typeVal) => {
                    const countForType = activeParentGroup.visibleVariants.filter(
                      (v) => (v.variant_type || '').trim() === typeVal
                    ).length;
                    const active = step2SelectedType === typeVal;
                    return (
                      <button
                        key={typeVal}
                        type="button"
                        onClick={() => {
                          setStep2SelectedType(typeVal);
                          setVariantActiveIndex(0);
                        }}
                        className={`h-10 px-3 rounded-[6px] text-xs font-semibold border shrink-0 cursor-pointer transition-colors ${
                          active
                            ? 'bg-[#2563EB] border-[#2563EB] text-white'
                            : 'bg-white border-[#E2E8F0] text-[#0F172A] hover:bg-[#F1F5F9]'
                        }`}
                      >
                        {typeVal} ({countForType})
                      </button>
                    );
                  })}
                </div>
              )}

              <div className="hidden md:flex items-center justify-between text-[11px] text-[#475569] font-medium">
                <div className="flex items-center space-x-3">
                  <span><strong className="text-[#0F172A] font-mono">[↑↓]</strong> Navigate Variants</span>
                  <span className="text-slate-300">&bull;</span>
                  <span><strong className="text-[#0F172A] font-mono">[Enter]</strong> Select Variant &rarr; Qty</span>
                  <span className="text-slate-300">&bull;</span>
                  <span><strong className="text-[#0F172A] font-mono">[Alt+P]</strong> Apply Prev Rate</span>
                  <span className="text-slate-300">&bull;</span>
                  <span><strong className="text-[#0F172A] font-mono">[/]</strong> Filter Sizes</span>
                </div>
                <span className="font-mono text-slate-500">[Esc / Backspace] Back to Products</span>
              </div>
            </div>

            {/* Step 2 Variant Table (Desktop/Tablet) + Stacked Cards (Mobile < 768px) */}
            <div className="flex-1 overflow-hidden flex flex-col bg-[#F8FAFC]">
              {/* Desktop Column Header */}
              {displayedVariants.length > 0 && (
                <div className="hidden md:flex bg-[#F8FAFC] border-b border-[#E2E8F0] px-4 py-2 items-center gap-3 text-[11px] font-semibold uppercase tracking-wider text-[#475569] shrink-0">
                  <div className="flex-1 min-w-0">Item</div>
                  <div className="w-16 shrink-0 text-center">Unit</div>
                  <div className="w-64 shrink-0 text-right">
                    Rate (₹) &mdash; {activeVoucherType === 'PAKKA_GST' ? 'Tax Invoice' : 'Estimate Memo'}
                  </div>
                  {trackStock && <div className="w-24 shrink-0 text-right">Stock</div>}
                </div>
              )}

              <div
                ref={variantListContainerRef}
                tabIndex={-1}
                className="flex-1 overflow-y-auto bg-white min-h-[280px] outline-none"
              >
                {displayedVariants.length === 0 ? (
                  <div className="p-10 text-center text-[#475569] space-y-2">
                    <Search className="w-8 h-8 text-slate-300 mx-auto" />
                    <p className="font-medium">No matching items found</p>
                    <p className="text-xs text-slate-400">Press Esc to clear</p>
                    <button
                      type="button"
                      onClick={() => {
                        setStep2SelectedType('ALL');
                        setStep2FilterQuery('');
                        setVariantActiveIndex(0);
                        step2SearchRef.current?.focus();
                      }}
                      className="h-10 px-4 rounded-[6px] border border-[#E2E8F0] bg-white hover:bg-[#F1F5F9] text-xs font-semibold text-[#0F172A] cursor-pointer"
                    >
                      Clear Search
                    </button>
                  </div>
                ) : (
                  <>
                    {/* Desktop / Tablet Hairline Table */}
                    <div className="hidden md:flex flex-col w-full">
                      {displayedVariants.map((variant, vIdx) => {
                        const prevRate = lookupPartyLastRate(
                          partyLastRates,
                          variant.product_id || activeParentGroup.product_id,
                          variant.size_id,
                          variant.variant_id
                        );
                        return (
                          <VariantPickerRow
                            key={variant.id}
                            variant={variant}
                            dataIndex={vIdx}
                            isActive={vIdx === variantActiveIndex}
                            activeVoucherType={activeVoucherType}
                            trackStock={trackStock}
                            prevRate={prevRate}
                            onSelect={(chosen, opts) => onSelectItem?.(chosen, opts)}
                            onHover={() => setVariantActiveIndex(vIdx)}
                          />
                        );
                      })}
                    </div>

                    {/* Mobile Stacked Cards (< 768px) */}
                    <div className="md:hidden p-3 space-y-2 bg-[#F8FAFC]">
                      {displayedVariants.map((variant, vIdx) => {
                        const prevRate = lookupPartyLastRate(
                          partyLastRates,
                          variant.product_id || activeParentGroup.product_id,
                          variant.size_id,
                          variant.variant_id
                        );
                        return (
                          <VariantPickerMobileCard
                            key={variant.id}
                            variant={variant}
                            dataIndex={vIdx}
                            isActive={vIdx === variantActiveIndex}
                            activeVoucherType={activeVoucherType}
                            trackStock={trackStock}
                            prevRate={prevRate}
                            onSelect={(chosen, opts) => onSelectItem?.(chosen, opts)}
                            onHover={() => setVariantActiveIndex(vIdx)}
                          />
                        );
                      })}
                    </div>
                  </>
                )}
              </div>
            </div>
          </>
        ) : (
          /* ================================================================= */
          /* STEP 1: MAIN PARENT PRODUCT LIST / CUSTOMER PICKER                */
          /* ================================================================= */
          <>
            {/* 2. COMPACT TYPE-AHEAD JUMP HINT BAR + FLOATING ORANGE JUMP PILL */}
            <div className="bg-[#F8FAFC] px-4 sm:px-5 py-2 border-b border-[#E2E8F0] flex flex-wrap items-center justify-between gap-2 shrink-0">
              <div className="flex items-center gap-2 text-[12px] text-[#475569] font-medium flex-wrap">
                <span className="inline-flex items-center gap-1.5 text-[#0F172A] font-semibold">
                  <Search className="w-3.5 h-3.5 text-[#2563EB]" />
                  <span>Type anywhere to jump {type === 'ITEM' ? 'to product (e.g. "adj")' : 'to customer'}</span>
                </span>
                <span className="hidden md:inline text-slate-300">&bull;</span>
                <span className="hidden md:inline"><strong className="text-[#0F172A] font-mono">[&larr;&rarr;&uarr;&darr;]</strong> Navigate</span>
                {type === 'ITEM' && (
                  <>
                    <span className="hidden md:inline text-slate-300">&bull;</span>
                    <span className="hidden md:inline"><strong className="text-[#0F172A] font-mono">[Alt+V]</strong> List / Tiles</span>
                  </>
                )}
                <span className="hidden md:inline text-slate-300">&bull;</span>
                <span className="hidden md:inline">
                  <strong className="text-[#0F172A] font-mono">[Enter]</strong>{' '}
                  {type === 'ITEM' ? 'Select / Choose Size' : 'Select'}
                </span>
              </div>
              <div className="flex items-center gap-2">
                {level1TypeAhead.buffer.length > 0 && (
                  <div className="inline-flex items-center gap-2 px-3 py-1 rounded-full bg-[#FFF7ED] border border-[#FDBA74] text-[#9A3412] text-xs font-semibold shadow-sm">
                    <span>Jumping: &ldquo;{level1TypeAhead.buffer}&rdquo;</span>
                    <button
                      type="button"
                      onClick={() => {
                        level1TypeAhead.clearBuffer();
                        listContainerRef.current?.focus();
                      }}
                      className="w-4 h-4 rounded-full bg-[#FED7AA] hover:bg-[#FDBA74] text-[#9A3412] inline-flex items-center justify-center font-bold cursor-pointer leading-none"
                      aria-label="Clear jump"
                      title="Clear jump (Esc)"
                    >
                      &times;
                    </button>
                  </div>
                )}
                <span className="hidden md:inline font-mono text-[11px] text-slate-500">
                  {level1TypeAhead.buffer.length > 0 ? '[Esc] Clear' : '[Esc] Close'}
                </span>
              </div>
            </div>

            {/* 2B. CATEGORY CHIPS */}
            {type === 'ITEM' && itemCategories.length > 1 && (
              <div className="bg-white border-b border-[#E2E8F0] px-4 py-1.5 flex items-center gap-1.5 overflow-x-auto shrink-0">
                <button
                  type="button"
                  onClick={() => setSelectedCategory('ALL')}
                  className={`h-7 px-2.5 rounded-[6px] text-[11px] font-semibold shrink-0 border cursor-pointer transition-colors ${
                    selectedCategory === 'ALL'
                      ? 'bg-[#2563EB] text-white border-[#2563EB]'
                      : 'bg-[#F8FAFC] text-[#475569] border-[#E2E8F0] hover:bg-[#F1F5F9]'
                  }`}
                >
                  All ({parentGroups.length})
                </button>
                {itemCategories.map((cat) => (
                  <button
                    key={cat}
                    type="button"
                    onClick={() => setSelectedCategory(cat)}
                    className={`h-7 px-2.5 rounded-[6px] text-[11px] font-semibold shrink-0 border cursor-pointer transition-colors ${
                      selectedCategory === cat
                        ? 'bg-[#2563EB] text-white border-[#2563EB]'
                        : 'bg-[#F8FAFC] text-[#475569] border-[#E2E8F0] hover:bg-[#F1F5F9]'
                    }`}
                  >
                    {cat}
                  </button>
                ))}
              </div>
            )}

            {/* 3. HORIZONTAL ALL + # + A–Z ALPHABET STRIP */}
            <div className="hidden md:flex bg-white border-b border-[#E2E8F0] px-4 py-1.5 items-center justify-between gap-1 text-xs overflow-x-auto shrink-0">
              {LETTER_FILTER_OPTIONS.map((char) => {
                const count = char === 'ALL' ? categoryFilteredList.length : (letterCountMap[char] || 0);
                const hasEntries = count > 0;
                const isLit = effectiveActiveLetter === char;

                return (
                  <button
                    key={char}
                    type="button"
                    disabled={!hasEntries && char !== 'ALL'}
                    onClick={() => handleSelectLetterPill(char)}
                    className={`min-h-[32px] ${char === 'ALL' ? 'px-2.5' : 'min-w-[26px] px-1.5'} text-[12px] font-mono font-bold rounded transition-colors duration-150 cursor-pointer shrink-0 ${
                      isLit
                        ? 'bg-[#2563EB] text-white shadow-sm'
                        : hasEntries
                        ? 'text-[#334155] hover:bg-[#EFF6FF] hover:text-[#1E40AF]'
                        : 'text-slate-300 opacity-40 cursor-not-allowed'
                    }`}
                    title={
                      char === 'ALL'
                        ? `All entries (${count})`
                        : hasEntries
                        ? `${char}: ${count} entries`
                        : `${char}: 0 entries`
                    }
                  >
                    {char}
                  </button>
                );
              })}
            </div>

            {/* 4. WINDOWED INCREMENTAL LIST / TILE GRID + MOBILE SCRUBBER */}
            <div className="flex-1 overflow-hidden relative flex flex-col bg-[#F8FAFC]">
              {isItemListView && displayedList.length > 0 && (
                <div className="bg-[#F8FAFC] border-b border-[#E2E8F0] px-4 py-2 pr-9 md:pr-4 flex items-center gap-3 text-[11px] font-semibold uppercase tracking-wider text-[#475569] shrink-0">
                  <div className="flex-1 min-w-0">Main Product Name &amp; Variant Summary</div>
                  <div className="hidden lg:block w-32 shrink-0">Category</div>
                  <div className="hidden sm:block w-24 shrink-0">HSN / SAC</div>
                  <div className="w-40 shrink-0 text-right">
                    {activeVoucherType === 'PAKKA_GST' ? 'Tax Invoice ₹' : 'Estimate Memo ₹'}
                  </div>
                  {trackStock && <div className="w-24 shrink-0 text-right">Stock</div>}
                  <div className="w-5 shrink-0" />
                </div>
              )}

              <div className="flex-1 overflow-hidden relative flex">
                <div
                  ref={listContainerRef}
                  tabIndex={-1}
                  onScroll={handleContainerScroll}
                  className={`flex-1 overflow-y-auto pr-9 md:pr-4 text-xs min-h-[300px] outline-none ${
                    isItemListView ? 'p-0 bg-white' : 'p-3 sm:p-4'
                  }`}
                >
                  {displayedList.length === 0 ? (
                    <div className="p-12 text-center text-slate-500 space-y-3">
                      <Search className="w-8 h-8 text-slate-300 mx-auto" />
                      <p className="font-medium text-slate-600">
                        No matching entries found {filterQuery ? `for "${filterQuery}"` : selectedLetter !== 'ALL' ? `starting with "${selectedLetter}"` : ''}.
                      </p>
                      {onCreateNew && (
                        <button
                          type="button"
                          onClick={onCreateNew}
                          className="min-h-[44px] bg-[#2563EB] hover:bg-[#1D4ED8] text-white px-4 py-2 rounded-[6px] font-semibold text-xs inline-flex items-center space-x-1.5 cursor-pointer"
                        >
                          <Plus className="w-4 h-4" />
                          <span>+ Create New (Alt+C)</span>
                        </button>
                      )}
                    </div>
                  ) : (
                    <>
                      <div
                        className={
                          isItemListView
                            ? 'flex flex-col w-full'
                            : type === 'ITEM'
                            ? 'grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-2.5'
                            : 'grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 gap-2.5'
                        }
                      >
                        {visibleSlice.map((entry, sliceIdx) => {
                          const globalIdx = effectiveStart + sliceIdx;
                          const isActive = globalIdx === activeIndex;

                          if (type === 'CUSTOMER') {
                            return (
                              <CustomerTile
                                key={entry.id}
                                dataIndex={globalIdx}
                                cust={entry as CustomerOverlayRecord}
                                isActive={isActive}
                                onSelect={handleConfirmCustomerSelection}
                                onHover={() => setActiveIndex(globalIdx)}
                              />
                            );
                          }

                          const grp = entry as ParentProductGroup<ItemOverlayRecord>;
                          const prevSummary = parentPrevRateSummary.get(grp.id);
                          const hasPrevRate = Boolean(prevSummary?.hasPrev);
                          const singlePrevRate = prevSummary?.singlePrevRate ?? null;

                          if (isItemListView) {
                            return (
                              <ParentProductListRow
                                key={grp.id}
                                dataIndex={globalIdx}
                                group={grp}
                                isActive={isActive}
                                activeVoucherType={activeVoucherType}
                                trackStock={trackStock}
                                hasPrevRate={hasPrevRate}
                                singlePrevRate={singlePrevRate}
                                onActivate={handleActivateParentGroup}
                                onHover={() => setActiveIndex(globalIdx)}
                              />
                            );
                          }

                          return (
                            <ParentProductTile
                              key={grp.id}
                              dataIndex={globalIdx}
                              group={grp}
                              isActive={isActive}
                              activeVoucherType={activeVoucherType}
                              trackStock={trackStock}
                              hasPrevRate={hasPrevRate}
                              singlePrevRate={singlePrevRate}
                              onActivate={handleActivateParentGroup}
                              onHover={() => setActiveIndex(globalIdx)}
                            />
                          );
                        })}
                      </div>
                      {visibleCount < displayedList.length && (
                        <div className="py-3 text-center text-[11px] font-mono text-[#64748B] border-t border-[#E2E8F0] bg-[#F8FAFC]">
                          Showing {visibleSlice.length} of {displayedList.length} matching products &bull; Scroll or arrow down for more
                        </div>
                      )}
                    </>
                  )}
                </div>

                <MobileAlphabetScrubber
                  letters={[...LETTER_FILTER_OPTIONS]}
                  activeLetter={effectiveActiveLetter}
                  availableMap={availableLetterMap}
                  onSelectLetter={handleSelectLetterPill}
                />
              </div>
            </div>
          </>
        )}

        {/* 5. CREDIT LOCK ERROR BANNER & ADMIN PIN OVERRIDE MODAL FOOTER (CUSTOMER ONLY) */}
        {lockError && (
          <div className="bg-red-50 border-t-2 border-red-500 p-3.5 text-xs text-red-900 shrink-0 animate-in slide-in-from-bottom duration-100">
            <div className="flex items-start justify-between">
              <div className="flex items-start space-x-2.5">
                <ShieldAlert className="w-5 h-5 text-red-600 shrink-0 mt-0.5" />
                <div>
                  <h4 className="font-bold text-red-950 text-xs flex items-center space-x-2">
                    <span>⛔ CREDIT LOCK ACTIVE: Invoicing Blocked</span>
                    <span className="bg-red-200 text-red-900 px-1.5 py-0.2 rounded text-[10px] font-mono">
                      {lockError.customerName}
                    </span>
                  </h4>
                  <p className="text-[11px] text-red-800 mt-0.5">
                    Overdue Balance: <strong>{formatINR(lockError.overdueAmountPaise)}</strong> &bull; Bill: <strong>#{lockError.billNumber}</strong> &bull; Overdue Days: <strong>{lockError.overdueDays} days</strong>
                  </p>
                  <p className="text-[10px] text-red-700 italic mt-0.5">
                    {lockError.reason}
                  </p>
                </div>
              </div>

              <div className="flex items-center space-x-2 shrink-0">
                {!showPinOverride ? (
                  <button
                    type="button"
                    onClick={async () => {
                      setShowPinOverride(true);
                      try {
                        const status = await getApprovalPinStatus();
                        setPinConfigured(status.is_pin_configured);
                      } catch {
                        setPinConfigured(null);
                      }
                    }}
                    className="bg-red-600 hover:bg-red-700 text-white font-bold text-xs px-3 py-1.5 rounded shadow-sm flex items-center space-x-1.5 transition-none"
                  >
                    <KeyRound className="w-3.5 h-3.5" />
                    <span>Override with PIN (F10)</span>
                  </button>
                ) : pinConfigured === false ? (
                  <div className="flex items-center gap-2 bg-[#FFFBEB] border border-amber-200 px-3 py-1.5 rounded-[6px]">
                    <span className="text-xs font-semibold text-[#B45309]">Approval PIN not configured.</span>
                    <button
                      type="button"
                      onClick={() => {
                        onClose(false);
                        router.push('/admin#pin');
                      }}
                      className="bg-[#2563EB] hover:bg-[#1D4ED8] text-white text-xs font-semibold px-2.5 py-1 rounded-[6px] inline-flex items-center gap-1 cursor-pointer"
                    >
                      <Settings className="w-3 h-3" />
                      <span>Settings &rarr; Security &amp; Approval PINs</span>
                    </button>
                  </div>
                ) : (
                  <div className="flex items-center space-x-2 bg-white border border-red-300 p-1 rounded shadow-sm">
                    <input
                      ref={pinInputRef}
                      type="password"
                      maxLength={6}
                      value={adminPin}
                      disabled={isVerifyingPin}
                      onChange={(e) => {
                        setAdminPin(e.target.value.replace(/\D/g, ''));
                        setPinError(null);
                      }}
                      placeholder="Manager PIN"
                      className="w-32 px-2 py-1 text-xs font-mono font-bold border border-slate-300 rounded text-slate-900 focus:outline-none focus:border-red-600 disabled:opacity-50"
                    />
                    <button
                      type="button"
                      disabled={isVerifyingPin || adminPin.length < 4}
                      onClick={handleExecutePinOverride}
                      className="bg-red-600 hover:bg-red-700 disabled:opacity-50 text-white text-xs font-bold px-2.5 py-1 rounded transition-none"
                    >
                      {isVerifyingPin ? '...' : 'Unlock'}
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setShowPinOverride(false);
                        setPinError(null);
                      }}
                      className="text-slate-500 hover:text-slate-800 p-1"
                    >
                      <X className="w-3.5 h-3.5" />
                    </button>
                  </div>
                )}
              </div>
            </div>

            {pinError && (
              <div className="text-[11px] font-bold text-red-700 mt-1.5 flex items-center space-x-1">
                <AlertCircle className="w-3.5 h-3.5" />
                <span>{pinError}</span>
              </div>
            )}
          </div>
        )}

        {/* 6. MODAL FOOTER */}
        <div className="bg-slate-50 border-t border-slate-200 px-4 sm:px-5 py-2.5 flex items-center justify-between text-xs shrink-0">
          <div className="flex items-center space-x-2 text-slate-500 text-[11px]">
            <span>Active Voucher:</span>
            <span className="font-bold text-[#1E40AF]">
              {activeVoucherType === 'PAKKA_GST' ? 'TAX INVOICE - GST' : 'ESTIMATE MEMO - NON-GST'}
            </span>
          </div>

          <div className="flex items-center space-x-3">
            {isStep2Variants && (
              <button
                type="button"
                onClick={handleBackToParents}
                className="bg-white hover:bg-[#F1F5F9] border border-[#E2E8F0] text-[#0F172A] font-semibold px-3 py-1 rounded text-xs inline-flex items-center space-x-1 cursor-pointer"
              >
                <ArrowLeft className="w-3.5 h-3.5 text-[#2563EB]" />
                <span>Back (Esc)</span>
              </button>
            )}
            {onCreateNew && (
              <button
                type="button"
                onClick={onCreateNew}
                className="bg-slate-200 hover:bg-slate-300 text-slate-800 font-semibold px-3 py-1 rounded text-xs flex items-center space-x-1 transition-none cursor-pointer"
              >
                <Plus className="w-3.5 h-3.5 text-blue-600" />
                <span>+ Create New (Alt+C)</span>
              </button>
            )}
            <button
              type="button"
              onClick={() => onClose(false)}
              className="bg-slate-800 hover:bg-slate-900 text-white font-bold px-4 py-1 rounded text-xs transition-none cursor-pointer"
            >
              Close (Esc)
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
