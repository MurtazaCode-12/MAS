const PG_UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const UOM_UUID_MAP: Record<string, string> = {
  PCS: 'e0000000-0000-0000-0000-000000000001',
  PIECE: 'e0000000-0000-0000-0000-000000000001',
  PIECES: 'e0000000-0000-0000-0000-000000000001',
  NOS: 'e0000000-0000-0000-0000-000000000001',
  SET: 'e0000000-0000-0000-0000-000000000002',
  SETS: 'e0000000-0000-0000-0000-000000000002',
  BOX: 'e0000000-0000-0000-0000-000000000003',
  BOXES: 'e0000000-0000-0000-0000-000000000003',
  PKT: 'e0000000-0000-0000-0000-000000000003',
  KG: 'e0000000-0000-0000-0000-000000000004',
  KGS: 'e0000000-0000-0000-0000-000000000004',
  CTN: 'e0000000-0000-0000-0000-000000000005',
  CARTON: 'e0000000-0000-0000-0000-000000000005',
  MTR: 'e0000000-0000-0000-0000-000000000001',
  ROLL: 'e0000000-0000-0000-0000-000000000001',
  LTR: 'e0000000-0000-0000-0000-000000000001',
  LITER: 'e0000000-0000-0000-0000-000000000001',
};

const DEFAULT_UOM_UUID = 'e0000000-0000-0000-0000-000000000001';

function isValidPgUuid(val: unknown): val is string {
  return typeof val === 'string' && PG_UUID_REGEX.test(val.trim());
}

export function toFiniteInt(val: unknown, fallback: number = 0): number {
  if (val === null || val === undefined || typeof val === 'boolean') return fallback;
  if (typeof val === 'string' && val.trim() === '') return fallback;
  const n = typeof val === 'number' ? val : Number(val);
  if (!Number.isFinite(n)) return fallback;
  return Math.round(n);
}

export function toFiniteNum(val: unknown, fallback: number = 0): number {
  if (val === null || val === undefined || typeof val === 'boolean') return fallback;
  if (typeof val === 'string' && val.trim() === '') return fallback;
  const n = typeof val === 'number' ? val : Number(val);
  if (!Number.isFinite(n)) return fallback;
  return n;
}

export function logMasSyncError(entityType: string, refNo: unknown, error: any): void {
  console.error('[MAS Sync Error]', {
    entityType,
    refNo: refNo ? String(refNo) : 'unknown',
    code: error?.code ?? undefined,
    message: error?.message ?? (typeof error === 'string' ? error : undefined),
    details: error?.details ?? undefined,
    hint: error?.hint ?? undefined,
  });
}

function resolveUomUuid(rawUomId: unknown, rawUnitCode: unknown): string {
  if (isValidPgUuid(rawUomId)) {
    return rawUomId.trim();
  }
  const code = String(rawUnitCode || 'PCS').trim().toUpperCase();
  return UOM_UUID_MAP[code] || DEFAULT_UOM_UUID;
}

/**
 * Sanitizes any live or previously-queued invoice RPC payload so zero required
 * NOT NULL numeric/paise/string/UUID fields are ever sent as null, undefined, NaN, or "".
 */
export function sanitizeInvoiceSyncPayload<T extends Record<string, any>>(
  rawPayload: T | null | undefined,
  fallbackStoreId?: string
): T & Record<string, any> {
  const raw = (rawPayload && typeof rawPayload === 'object' ? rawPayload : {}) as Record<string, any>;
  const rawType = String(raw.invoice_type || raw.voucher_type || 'KACCHA_ESTIMATE').trim().toUpperCase();
  const isTax = rawType === 'PAKKA_GST' || rawType === 'TAX_INVOICE' || rawType === 'TAX';
  const invoiceType: 'PAKKA_GST' | 'KACCHA_ESTIMATE' = isTax ? 'PAKKA_GST' : 'KACCHA_ESTIMATE';

  const resolvedStoreId = isValidPgUuid(raw.store_id)
    ? raw.store_id.trim()
    : isValidPgUuid(fallbackStoreId)
    ? fallbackStoreId.trim()
    : raw.store_id || fallbackStoreId || '';

  const paymentModeRaw = String(raw.payment_mode || '').trim().toUpperCase();
  const paymentMode = paymentModeRaw || 'CREDIT';
  const posMode = String(raw.pos_mode || raw.billing_mode || '').trim().toUpperCase() || 'RETAIL';

  const invoiceDateRaw = String(raw.invoice_date || '').trim().slice(0, 10);
  const invoiceDate = /^\d{4}-\d{2}-\d{2}$/.test(invoiceDateRaw)
    ? invoiceDateRaw
    : new Date().toISOString().split('T')[0];

  const invoiceNumber =
    String(raw.invoice_number || raw.client_ref || raw.client_bill_id || '').trim() ||
    `OFFLINE-${Date.now()}`;

  const partyName =
    String(raw.customer_name || raw.party_name || '').trim() || 'CASH';

  const rawItems = Array.isArray(raw.items) ? raw.items : [];
  const sanitizedItems = rawItems.map((it: Record<string, any>) => {
    const unitCode = String(it?.unit || it?.uom_code || it?.uom || 'PCS').trim().toUpperCase() || 'PCS';
    const rawQty = toFiniteNum(it?.quantity_billed ?? it?.quantity ?? it?.qty, 1);
    const qty = rawQty === 0 ? 1 : rawQty;
    const multiplier = Math.max(0.0001, toFiniteNum(it?.conversion_multiplier, 1));
    const unitRatePaise = toFiniteInt(
      it?.unit_rate_paise ?? it?.rate_paise ?? it?.taxable_rate_paise,
      0
    );
    const isReturn = qty < 0 || unitRatePaise < 0;
    const grossLine = Math.round(qty * unitRatePaise);
    const discPct = Math.max(0, toFiniteNum(it?.discount_percent ?? it?.discount_value, 0));
    const discPaise = Math.max(0, toFiniteInt(it?.discount_amount_paise ?? it?.discount_paise, 0));
    const fallbackLineNet = isReturn
      ? -(Math.max(0, Math.abs(grossLine) - discPaise))
      : Math.max(0, grossLine - discPaise);
    const lineTotalPaise = toFiniteInt(
      it?.total_item_paise ?? it?.line_total_paise ?? it?.total_paise,
      fallbackLineNet
    );
    const taxableValPaise = toFiniteInt(
      it?.taxable_value_paise ?? it?.taxable_paise,
      lineTotalPaise
    );
    const gstRate = isTax ? Math.max(0, toFiniteNum(it?.gst_rate ?? it?.tax_rate, 0)) : 0;
    const cgst = isTax ? Math.max(0, toFiniteInt(it?.cgst_paise, 0)) : 0;
    const sgst = isTax ? Math.max(0, toFiniteInt(it?.sgst_paise, 0)) : 0;
    const igst = isTax ? Math.max(0, toFiniteInt(it?.igst_paise, 0)) : 0;
    const discVal = Math.max(0, toFiniteNum(it?.discount_value ?? it?.discount_percent, 0));
    const desc =
      String(it?.description || it?.product_name || '').trim() || 'Billed Item';

    return {
      ...it,
      product_id: isValidPgUuid(it?.product_id) ? it.product_id.trim() : it?.product_id || null,
      variant_id: isValidPgUuid(it?.variant_id) ? it.variant_id.trim() : null,
      size_id: isValidPgUuid(it?.size_id) ? it.size_id.trim() : null,
      uom_id: resolveUomUuid(it?.uom_id, unitCode),
      unit: unitCode,
      uom_code: unitCode,
      tier_level: Math.max(1, toFiniteInt(it?.tier_level, 1)),
      conversion_multiplier: multiplier,
      qty,
      quantity: qty,
      quantity_billed: qty,
      unit_rate_paise: unitRatePaise,
      rate_paise: unitRatePaise,
      is_return: isReturn,
      taxable_rate_paise: toFiniteInt(it?.taxable_rate_paise, unitRatePaise),
      discount_type: String(it?.discount_type || '').trim().toUpperCase() === 'FLAT' ? 'FLAT' : 'PERCENT',
      discount_value: discVal,
      discount_percent: discPct,
      discount_paise: discPaise,
      discount_amount_paise: discPaise,
      taxable_value_paise: taxableValPaise,
      taxable_paise: taxableValPaise,
      gst_rate: gstRate,
      cgst_paise: cgst,
      sgst_paise: sgst,
      igst_paise: igst,
      total_item_paise: lineTotalPaise,
      line_total_paise: lineTotalPaise,
      total_paise: lineTotalPaise,
      description: desc,
      product_name: desc,
      hsn_code: isTax ? String(it?.hsn_code ?? '').trim() : String(it?.hsn_code ?? '').trim(),
    };
  });

  const computedItemsSubtotal = sanitizedItems.reduce(
    (sum: number, it: Record<string, any>) => sum + toFiniteInt(it.total_item_paise, 0),
    0
  );

  const subtotalPaise = toFiniteInt(raw.subtotal_paise, computedItemsSubtotal);
  const additionalDiscPaise = Math.max(
    0,
    toFiniteInt(
      raw.additional_discount_paise ?? raw.invoice_discount_paise ?? raw.discount_paise,
      0
    )
  );
  const additionalDiscVal = Math.max(
    0,
    toFiniteNum(raw.additional_discount_value ?? raw.invoice_discount_value, 0)
  );
  const additionalDiscType =
    String(raw.additional_discount_type || raw.invoice_discount_type || '').trim().toUpperCase() === 'FLAT'
      ? 'FLAT'
      : 'PERCENT';

  const packingChargesPaise = Math.max(0, toFiniteInt(raw.packing_charges_paise, 0));
  const handlingChargesPaise = Math.max(0, toFiniteInt(raw.handling_charges_paise, 0));
  const freightChargesPaise = Math.max(
    0,
    toFiniteInt(raw.freight_charges_paise ?? raw.freight_paise, 0)
  );
  const transportChargesPaise = Math.max(0, toFiniteInt(raw.transport_charges_paise, 0));

  const freightGstRate = isTax ? Math.max(0, toFiniteNum(raw.freight_gst_rate, 0)) : 0;
  const freightGstPaise = isTax
    ? Math.max(0, toFiniteInt(raw.freight_gst_paise ?? raw.freight_tax_paise, 0))
    : 0;
  const transportGstRate = isTax ? Math.max(0, toFiniteNum(raw.transport_gst_rate, 0)) : 0;
  const transportGstPaise = isTax
    ? Math.max(0, toFiniteInt(raw.transport_gst_paise ?? raw.transport_tax_paise, 0))
    : 0;

  const cgstPaise = isTax ? Math.max(0, toFiniteInt(raw.cgst_paise, 0)) : 0;
  const sgstPaise = isTax ? Math.max(0, toFiniteInt(raw.sgst_paise, 0)) : 0;
  const igstPaise = isTax ? Math.max(0, toFiniteInt(raw.igst_paise, 0)) : 0;
  const taxPaise = isTax
    ? Math.max(0, toFiniteInt(raw.tax_paise, cgstPaise + sgstPaise + igstPaise))
    : 0;
  const taxableValuePaise = isTax
    ? Math.max(0, toFiniteInt(raw.taxable_value_paise ?? raw.taxable_paise ?? raw.taxable_amount_paise, subtotalPaise))
    : 0;

  const fallbackTotal =
    (isTax ? taxableValuePaise + taxPaise : computedItemsSubtotal - additionalDiscPaise) +
    packingChargesPaise +
    handlingChargesPaise +
    freightChargesPaise +
    transportChargesPaise;
  const grandTotalPaise = toFiniteInt(
    raw.grand_total_paise ?? raw.total_paise,
    fallbackTotal
  );

  const rawPaid = Math.max(
    0,
    toFiniteInt(raw.paid_amount_paise ?? raw.paid_paise ?? raw.amount_received_paise, 0)
  );
  const maxAllowedPaid = Math.max(0, grandTotalPaise);
  const paidPaise = paymentMode === 'CREDIT' ? 0 : Math.min(rawPaid, maxAllowedPaid);
  const balancePaise = Math.max(0, maxAllowedPaid - paidPaise);
  const normalizedPaymentStatus: 'PAID' | 'PARTIAL' | 'UNPAID' =
    balancePaise === 0 ? 'PAID' : paidPaise > 0 ? 'PARTIAL' : 'UNPAID';

  const cashTenderedPaise =
    paymentMode === 'CREDIT'
      ? 0
      : Math.max(0, toFiniteInt(raw.cash_tendered_paise, paidPaise));
  const changeReturnedPaise =
    paymentMode === 'CREDIT' ? 0 : Math.max(0, cashTenderedPaise - maxAllowedPaid);

  const transporterName =
    String(raw.transport_name || raw.transporter_name || '').trim() || null;

  const { balance_due_paise: _omitGeneratedBalanceDue, customer_name: _omitCustomerName, ...restRaw } = raw;
  void _omitGeneratedBalanceDue;
  void _omitCustomerName;

  return {
    ...restRaw,
    store_id: resolvedStoreId,
    party_id: isValidPgUuid(raw.party_id) ? raw.party_id.trim() : raw.party_id || null,
    invoice_type: invoiceType,
    voucher_type: isTax ? 'TAX_INVOICE' : 'ESTIMATE_MEMO',
    pos_mode: posMode,
    invoice_number: invoiceNumber,
    client_ref: String(raw.client_ref || invoiceNumber).trim() || invoiceNumber,
    invoice_date: invoiceDate,
    party_name: partyName,
    payment_mode: paymentMode,
    payment_status: normalizedPaymentStatus,
    subtotal_paise: subtotalPaise,
    discount_paise: additionalDiscPaise,
    invoice_discount_type: raw.invoice_discount_type || (additionalDiscType === 'FLAT' ? 'FLAT_RUPEES' : 'PERCENT'),
    invoice_discount_value: additionalDiscVal,
    invoice_discount_paise: additionalDiscPaise,
    additional_discount_type: additionalDiscType,
    additional_discount_value: additionalDiscVal,
    additional_discount_paise: additionalDiscPaise,
    taxable_paise: taxableValuePaise,
    taxable_value_paise: taxableValuePaise,
    taxable_amount_paise: taxableValuePaise,
    cgst_paise: cgstPaise,
    sgst_paise: sgstPaise,
    igst_paise: igstPaise,
    tax_paise: taxPaise,
    round_off_paise: 0,
    packing_charges_paise: packingChargesPaise,
    packing_gst_rate: 0,
    handling_charges_paise: handlingChargesPaise,
    freight_charges_paise: freightChargesPaise,
    freight_paise: freightChargesPaise,
    freight_gst_rate: freightGstRate,
    freight_gst_percent: isTax ? freightGstRate : 0,
    freight_gst_paise: freightGstPaise,
    freight_tax_paise: freightGstPaise,
    bill_to_address: String(raw.bill_to_address || '').trim() || null,
    ship_to_address: String(raw.ship_to_address || '').trim() || null,
    eway_bill_no: String(raw.eway_bill_no || raw.eway_bill_number || '').trim() || null,
    terms_conditions: String(raw.terms_conditions || '').trim() || null,
    show_stamp_signature: typeof raw.show_stamp_signature === 'boolean' ? raw.show_stamp_signature : true,
    show_bank_details: typeof raw.show_bank_details === 'boolean' ? raw.show_bank_details : true,
    customer_po_no: String(raw.customer_po_no || '').trim() || null,
    customer_po_date: String(raw.customer_po_date || '').trim().slice(0, 10) || null,
    source_b2b_document_id: isValidPgUuid(raw.source_b2b_document_id)
      ? raw.source_b2b_document_id.trim()
      : null,
    transport_charges_paise: transportChargesPaise,
    transport_gst_rate: transportGstRate,
    transport_gst_paise: transportGstPaise,
    transport_tax_paise: transportGstPaise,
    total_paise: grandTotalPaise,
    grand_total_paise: grandTotalPaise,
    paid_paise: paidPaise,
    paid_amount_paise: paidPaise,
    amount_received_paise: paidPaise,
    balance_amount_paise: balancePaise,
    cash_tendered_paise: cashTenderedPaise,
    change_returned_paise: changeReturnedPaise,
    transport_name: transporterName,
    transporter_name: transporterName,
    packed_by: String(raw.packed_by || '').trim() || null,
    dispatch_mode: String(raw.dispatch_mode || '').trim() || 'ROAD',
    notes: String(raw.notes ?? '').trim(),
    created_by: String(raw.created_by || '').trim() || 'Staff',
    items: sanitizedItems,
  } as unknown as T & Record<string, any>;
}
