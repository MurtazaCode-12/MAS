import Decimal from 'decimal.js';
import { mergeTypeAndSize } from './item-display';

export interface ProductReportInvoiceInput {
  id: string;
  invoice_number?: string;
  invoice_date: string;
  invoice_type: string;
  status?: string | null;
  voided_at?: string | null;
  is_converted?: boolean | null;
  invoice_items?: Array<{
    product_id?: string | null;
    variant_id?: string | null;
    size_id?: string | null;
    product_name?: string | null;
    description?: string | null;
    quantity_billed?: number | null;
    quantity?: number | null;
    total_item_paise?: number | null;
    total_paise?: number | null;
    taxable_value_paise?: number | null;
    cgst_paise?: number | null;
    sgst_paise?: number | null;
    igst_paise?: number | null;
  }>;
}

export interface ProductWiseSummaryRow {
  key: string;
  productId: string;
  productName: string;
  variantLabel: string;
  categoryName: string;
  uomCode: string;
  billCount: number;
  salesQty: number;
  returnQty: number;
  totalQty: number;
  taxableValuePaise: number;
  gstTaxPaise: number;
  taxAmountPaise: number;
  memoAmountPaise: number;
  netBilledPaise: number;
  avgRatePaise: number;
  currentStock?: number;
}

export function getMonthDateRange(monthStr: string): { from: string; to: string } | null {
  const m = String(monthStr || '').trim().match(/^(\d{4})-(\d{2})$/);
  if (!m) return null;
  const year = Number(m[1]);
  const month = Number(m[2]);
  if (month < 1 || month > 12) return null;
  const lastDay = new Date(year, month, 0).getDate();
  return {
    from: `${m[1]}-${m[2]}-01`,
    to: `${m[1]}-${m[2]}-${String(lastDay).padStart(2, '0')}`,
  };
}

export function aggregateProductWiseReport(params: {
  invoices: ProductReportInvoiceInput[];
  products: Array<{
    id: string;
    name: string;
    category_name?: string;
    base_uom_code?: string;
    current_stock_base_qty?: number;
    variants?: Array<{ id: string; variant_type?: string; size?: string; item_name?: string; uom?: string; current_stock_base_qty?: number }>;
  }>;
  fromDate?: string;
  toDate?: string;
  selectedProductTypes?: string[];
  voucherTypeFilter?: 'ALL' | 'PAKKA_GST' | 'KACCHA_ESTIMATE';
  includeZeroSaleItems?: boolean;
  itemQuery?: string;
}): {
  rows: ProductWiseSummaryRow[];
  totalQty: number;
  totalTaxablePaise: number;
  totalTaxPaise: number;
  totalTaxAmountPaise: number;
  totalMemoAmountPaise: number;
  totalNetBilledPaise: number;
} {
  const prodById = new Map(params.products.map((p) => [p.id, p]));
  const typeSet = new Set(
    (params.selectedProductTypes || []).map((t) => t.trim().toLowerCase()).filter(Boolean)
  );

  const grouped = new Map<
    string,
    {
      productId: string;
      productName: string;
      variantLabel: string;
      categoryName: string;
      uomCode: string;
      currentStock: number;
      invoiceIds: Set<string>;
      salesQtyDec: Decimal;
      returnQtyDec: Decimal;
      qtyDec: Decimal;
      taxablePaise: number;
      taxPaise: number;
      taxAmountPaise: number;
      memoAmountPaise: number;
      netPaise: number;
    }
  >();

  if (params.includeZeroSaleItems) {
    for (const p of params.products) {
      const catName = p.category_name || 'General';
      if (p.variants && p.variants.length > 0) {
        for (const v of p.variants) {
          const unified = mergeTypeAndSize(v.variant_type, v.item_name || v.size);
          const key = `${p.id}::${unified.toLowerCase() || v.id}`;
          grouped.set(key, {
            productId: p.id,
            productName: p.name,
            variantLabel: unified,
            categoryName: catName,
            uomCode: v.uom || p.base_uom_code || 'PCS',
            currentStock: Number(v.current_stock_base_qty ?? p.current_stock_base_qty ?? 0) || 0,
            invoiceIds: new Set<string>(),
            salesQtyDec: new Decimal(0),
            returnQtyDec: new Decimal(0),
            qtyDec: new Decimal(0),
            taxablePaise: 0,
            taxPaise: 0,
            taxAmountPaise: 0,
            memoAmountPaise: 0,
            netPaise: 0,
          });
        }
      } else {
        const key = `${p.id}::`;
        grouped.set(key, {
          productId: p.id,
          productName: p.name,
          variantLabel: '',
          categoryName: catName,
          uomCode: p.base_uom_code || 'PCS',
          currentStock: Number(p.current_stock_base_qty ?? 0) || 0,
          invoiceIds: new Set<string>(),
          salesQtyDec: new Decimal(0),
          returnQtyDec: new Decimal(0),
          qtyDec: new Decimal(0),
          taxablePaise: 0,
          taxPaise: 0,
          taxAmountPaise: 0,
          memoAmountPaise: 0,
          netPaise: 0,
        });
      }
    }
  }

  for (const inv of params.invoices) {
    const statusUpper = String(inv.status || 'ACTIVE').toUpperCase();
    if (statusUpper === 'CANCELLED' || statusUpper === 'VOIDED' || statusUpper === 'DELETED') continue;
    if (inv.voided_at || inv.is_converted) continue;

    const invDate = String(inv.invoice_date || '').slice(0, 10);
    if (params.fromDate && invDate < params.fromDate) continue;
    if (params.toDate && invDate > params.toDate) continue;
    if (
      params.voucherTypeFilter &&
      params.voucherTypeFilter !== 'ALL' &&
      inv.invoice_type !== params.voucherTypeFilter
    ) {
      continue;
    }

    const isTaxInv = inv.invoice_type === 'PAKKA_GST';
    for (const item of inv.invoice_items || []) {
      const pid = String(item.product_id || 'unknown');
      const prod = prodById.get(pid);
      const varId = String(item.variant_id || item.size_id || '');
      const variant = prod?.variants?.find((v) => v.id === varId);
      const categoryName = prod?.category_name || 'General';
      const unifiedItemLabel = mergeTypeAndSize(
        variant?.variant_type,
        (item as any).item_name || variant?.item_name || variant?.size
      );

      if (typeSet.size > 0) {
        const matchesCat = typeSet.has(categoryName.toLowerCase());
        const matchesVarType = variant?.variant_type ? typeSet.has(variant.variant_type.toLowerCase()) : false;
        const matchesProd = typeSet.has(pid.toLowerCase());
        if (!matchesCat && !matchesVarType && !matchesProd) continue;
      }

      const key = `${pid}::${unifiedItemLabel.toLowerCase() || (params.includeZeroSaleItems ? '' : varId || 'base')}`;
      const productName = prod?.name || String(item.product_name || item.description || 'Item');
      const qtyNum = Number(item.quantity_billed ?? item.quantity ?? 0) || 0;
      const net = Math.round(Number(item.total_item_paise ?? item.total_paise ?? 0)) || 0;
      const tax = isTaxInv
        ? Math.round(Number(item.cgst_paise || 0) + Number(item.sgst_paise || 0) + Number(item.igst_paise || 0))
        : 0;
      const taxable = isTaxInv
        ? Math.round(Number(item.taxable_value_paise ?? net - tax))
        : net;

      const cur = grouped.get(key) || {
        productId: pid,
        productName,
        variantLabel: unifiedItemLabel,
        categoryName,
        uomCode: variant?.uom || prod?.base_uom_code || 'PCS',
        currentStock: Number(variant?.current_stock_base_qty ?? prod?.current_stock_base_qty ?? 0) || 0,
        invoiceIds: new Set<string>(),
        salesQtyDec: new Decimal(0),
        returnQtyDec: new Decimal(0),
        qtyDec: new Decimal(0),
        taxablePaise: 0,
        taxPaise: 0,
        taxAmountPaise: 0,
        memoAmountPaise: 0,
        netPaise: 0,
      };
      cur.invoiceIds.add(inv.id);
      if (qtyNum >= 0) {
        cur.salesQtyDec = cur.salesQtyDec.plus(qtyNum);
      } else {
        cur.returnQtyDec = cur.returnQtyDec.plus(Math.abs(qtyNum));
      }
      cur.qtyDec = cur.qtyDec.plus(qtyNum);
      cur.taxablePaise += taxable;
      cur.taxPaise += tax;
      if (isTaxInv) {
        cur.taxAmountPaise += net;
      } else {
        cur.memoAmountPaise += net;
      }
      cur.netPaise += net;
      grouped.set(key, cur);
    }
  }

  let totalQtyDec = new Decimal(0);
  let totalTaxablePaise = 0;
  let totalTaxPaise = 0;
  let totalTaxAmountPaise = 0;
  let totalMemoAmountPaise = 0;
  let totalNetBilledPaise = 0;

  const queryWords = String(params.itemQuery || '')
    .trim()
    .toLowerCase()
    .split(/\s+/)
    .filter(Boolean);

  const rows: ProductWiseSummaryRow[] = Array.from(grouped.entries())
    .filter(([, g]) => {
      if (queryWords.length === 0) return true;
      const hay = `${g.productName} ${g.variantLabel} ${g.categoryName}`.toLowerCase();
      return queryWords.every((w) => hay.includes(w));
    })
    .map(([key, g]) => {
      const salesQty = g.salesQtyDec.toDecimalPlaces(3, Decimal.ROUND_HALF_UP).toNumber();
      const returnQty = g.returnQtyDec.toDecimalPlaces(3, Decimal.ROUND_HALF_UP).toNumber();
      const totalQty = g.qtyDec.toDecimalPlaces(3, Decimal.ROUND_HALF_UP).toNumber();
      totalQtyDec = totalQtyDec.plus(g.qtyDec);
      totalTaxablePaise += g.taxablePaise;
      totalTaxPaise += g.taxPaise;
      totalTaxAmountPaise += g.taxAmountPaise;
      totalMemoAmountPaise += g.memoAmountPaise;
      totalNetBilledPaise += g.netPaise;
      const avgRatePaise =
        !g.qtyDec.isZero()
          ? new Decimal(g.netPaise).div(g.qtyDec).toDecimalPlaces(0, Decimal.ROUND_HALF_UP).toNumber()
          : 0;
      return {
        key,
        productId: g.productId,
        productName: g.productName,
        variantLabel: g.variantLabel,
        categoryName: g.categoryName,
        uomCode: g.uomCode,
        billCount: g.invoiceIds.size,
        salesQty,
        returnQty,
        totalQty,
        taxableValuePaise: g.taxablePaise,
        gstTaxPaise: g.taxPaise,
        taxAmountPaise: g.taxAmountPaise,
        memoAmountPaise: g.memoAmountPaise,
        netBilledPaise: g.netPaise,
        avgRatePaise,
        currentStock: g.currentStock,
      };
    })
    .sort((a, b) => b.netBilledPaise - a.netBilledPaise);

  return {
    rows,
    totalQty: totalQtyDec.toDecimalPlaces(3, Decimal.ROUND_HALF_UP).toNumber(),
    totalTaxablePaise,
    totalTaxPaise,
    totalTaxAmountPaise,
    totalMemoAmountPaise,
    totalNetBilledPaise,
  };
}
