import { z } from 'zod';
import { validateGstinDetailed } from './gstin-utils';

const PG_UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function isValidUUID(val?: string | null): boolean {
  return Boolean(val && PG_UUID_REGEX.test(val.trim()));
}

const pgUuid = (message: string) => z.string().regex(PG_UUID_REGEX, message);

const emptyStringToNull = (val: unknown) => {
  if (val === undefined || val === null) return null;
  if (typeof val === 'string' && val.trim() === '') return null;
  return val;
};

/**
 * Strips uncommitted / blank inline entry rows (e.g. "+ Next item" active row
 * where no product is selected or quantity <= 0) prior to Zod validation & RPC checkout.
 */
export function filterCommittedInvoiceItems<
  T extends {
    product_id?: string | null;
    productId?: string | null;
    product_name?: string | null;
    productName?: string | null;
    quantity_billed?: number | null;
    quantity?: number | null;
  }
>(rows: T[]): T[] {
  return (rows || []).filter((row) => {
    if (!row) return false;
    const pid = String(row.product_id ?? row.productId ?? '').trim();
    const pname = String(row.product_name ?? row.productName ?? '').trim();
    const qty = Number(row.quantity_billed ?? row.quantity ?? 0);
    return pid.length > 0 && pname.length > 0 && Number.isFinite(qty) && qty !== 0;
  });
}

export const invoiceItemPayloadSchema = z
  .object({
    product_id: pgUuid('Valid product UUID is required'),
    variant_id: z.preprocess(
      emptyStringToNull,
      pgUuid('Valid variant UUID is required').nullable().optional()
    ),
    size_id: z.preprocess(
      emptyStringToNull,
      pgUuid('Valid size UUID is required').nullable().optional()
    ),
    item_code: z.string().trim().nullable().optional(),
    variant_code: z.string().trim().nullable().optional(),
    sku: z.string().trim().nullable().optional(),
    description: z.string().trim().nullable().optional(),
    hsn_code: z.string().trim().nullable().optional(),
    uom_id: z.preprocess(emptyStringToNull, z.string().trim().nullable().optional()),
    tier_level: z.number().int().min(1).optional(),
    conversion_multiplier: z.number().finite().gt(0).optional(),
    product_name: z.string().trim().min(1, 'Product name is required'),
    quantity_billed: z.number().finite().refine((v) => v !== 0, 'Item quantity cannot be zero'),
    unit_rate_paise: z.number().finite(),
    is_return: z.boolean().optional(),
    discount_type: z.enum(['PERCENT', 'FLAT']).optional().default('PERCENT'),
    discount_value: z.number().finite().min(0, 'Discount cannot be negative').optional().default(0),
    discount_percent: z.number().finite().min(0, 'Discount % cannot be negative').max(100, 'Discount % cannot exceed 100%').optional().default(0),
    discount_amount_paise: z.number().finite().min(0).optional().default(0),
    discount_paise: z.number().finite().min(0).optional().default(0),
    taxable_value_paise: z.number().finite().optional().default(0),
    gst_rate: z.number().finite().min(0, 'GST rate cannot be negative').max(100),
    cgst_paise: z.number().finite().min(0),
    sgst_paise: z.number().finite().min(0),
    igst_paise: z.number().finite().min(0),
    total_item_paise: z.number().finite(),
  })
  .superRefine((item, ctx) => {
    if (item.discount_type === 'PERCENT' && (item.discount_value < 0 || item.discount_value > 100)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['discount_value'],
        message: `"${item.product_name}": discount % must be between 0 and 100.`,
      });
    }
  });

export const invoicePayloadSchema = z
  .object({
    idempotency_key: pgUuid('Client idempotency UUID is required').optional(),
    store_id: pgUuid('Valid store UUID is required'),
    party_id: pgUuid('Valid customer account UUID is required'),
    invoice_type: z.enum(['PAKKA_GST', 'KACCHA_ESTIMATE']),
    invoice_date: z.string().trim().min(8, 'Valid invoice date is required'),
    payment_mode: z.enum(['CASH', 'UPI', 'CREDIT', 'BANK_TRANSFER']),
    grand_total_paise: z.number().finite(),
    paid_amount_paise: z.number().finite().min(0, 'Paid amount cannot be negative'),
    freight_gst_rate: z.coerce.number().finite().min(0).max(100).optional().default(0),
    transport_gst_rate: z.coerce.number().finite().min(0).max(100).optional().default(0),
    packing_gst_rate: z.coerce.number().finite().min(0).max(100).optional().default(0),
    freight_gst_paise: z.coerce.number().finite().min(0).optional().default(0),
    freight_tax_paise: z.coerce.number().finite().min(0).optional().default(0),
    transport_gst_paise: z.coerce.number().finite().min(0).optional().default(0),
    transport_tax_paise: z.coerce.number().finite().min(0).optional().default(0),
    items: z.array(invoiceItemPayloadSchema).min(1, 'At least 1 line item is required before saving.'),
  })
  .superRefine((val, ctx) => {
    if (val.paid_amount_paise > Math.max(0, val.grand_total_paise)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['paid_amount_paise'],
        message: 'Paid amount cannot exceed bill total.',
      });
    }
    if (val.invoice_type !== 'PAKKA_GST') {
      val.items.forEach((it, idx) => {
        if (it.gst_rate !== 0 || it.cgst_paise !== 0 || it.sgst_paise !== 0 || it.igst_paise !== 0) {
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            path: ['items', idx, 'gst_rate'],
            message: `Estimate Memo "${it.product_name}" must carry strictly 0% GST.`,
          });
        }
      });
      if (
        (val.freight_gst_rate || 0) !== 0 ||
        (val.transport_gst_rate || 0) !== 0 ||
        (val.packing_gst_rate || 0) !== 0 ||
        (val.freight_gst_paise || 0) !== 0 ||
        (val.freight_tax_paise || 0) !== 0 ||
        (val.transport_gst_paise || 0) !== 0 ||
        (val.transport_tax_paise || 0) !== 0
      ) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: [(val.freight_gst_rate || 0) !== 0 ? 'freight_gst_rate' : 'transport_gst_rate'],
          message: 'Estimate Memos cannot include GST on freight or transport.',
        });
      }
    }
  });

export const paymentPayloadSchema = z.object({
  invoice_id: pgUuid('Valid bill UUID is required'),
  amount_paise: z.number().int().gt(0, 'Payment amount must be greater than ₹ 0.00'),
  payment_mode: z.enum(['CASH', 'UPI', 'BANK_TRANSFER', 'CHEQUE']),
  payment_date: z.string().trim().min(8, 'Valid payment date is required'),
});

export const partySchema = z
  .object({
    name: z.string().trim().min(1, 'Party Legal / Official Name is required'),
    gstin: z.string().trim().optional().nullable(),
    credit_limit_paise: z.number().finite().min(0, 'Credit limit cannot be negative').optional().default(0),
    credit_days: z.number().int().min(0, 'Credit days cannot be negative').optional().default(0),
  })
  .superRefine((val, ctx) => {
    const rawGstin = (val.gstin || '').trim();
    if (rawGstin.length > 0) {
      const check = validateGstinDetailed(rawGstin);
      if (!check.valid) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['gstin'],
          message: check.reason || 'Invalid 15-character GSTIN format or Mod-36 checksum.',
        });
      }
    }
  });

export const itemVariantSchema = z
  .object({
    variant_type: z.string().trim().optional().default(''),
    size: z.string().trim().optional().default(''),
    item_name: z.string().trim().optional().default(''),
    gst_rate: z.number().finite().min(0, 'GST % cannot be negative').max(100, 'GST % cannot exceed 100%'),
    mrp_paise: z.number().finite().min(0, 'MRP cannot be negative').optional().default(0),
    mrp_discount_percent: z.number().finite().min(0, 'Discount % cannot be negative').max(100, 'Discount % cannot exceed 100%').optional().default(0),
    taxable_rate_paise: z.number().finite().min(0, 'Tax Invoice rate cannot be negative'),
    memo_rate_paise: z.number().finite().min(0, 'Estimate Memo rate cannot be negative'),
    purchase_rate_paise: z.number().finite().min(0, 'Cost rate cannot be negative').optional().default(0),
    is_hidden: z.boolean().optional().default(false),
  })
  .refine(
    (v) => Boolean((v.size || '').trim() || (v.item_name || '').trim() || (v.variant_type || '').trim()),
    { message: 'Enter at least one Item name', path: ['size'] }
  );

export const itemSchema = z.object({
  name: z.string().trim().min(1, 'Product Name is required'),
  mrp_paise: z.number().finite().min(0, 'MRP cannot be negative').optional().default(0),
  mrp_discount_percent: z.number().finite().min(0, 'Discount % cannot be negative').max(100, 'Discount % cannot exceed 100%').optional().default(0),
  taxable_rate_paise: z.number().finite().min(0, 'Tax Invoice rate cannot be negative').optional().default(0),
  memo_rate_paise: z.number().finite().min(0, 'Estimate Memo rate cannot be negative').optional().default(0),
  gst_rate: z.number().finite().min(0, 'GST % cannot be negative').max(100, 'GST % cannot exceed 100%'),
  variants: z.array(itemVariantSchema).min(1, 'At least 1 valid variant row is required').optional(),
});

function readPathValue(root: unknown, path: readonly PropertyKey[]): unknown {
  let curr: any = root;
  for (const seg of path) {
    if (curr === null || curr === undefined) return undefined;
    curr = curr[seg as any];
  }
  return curr;
}

export const PASSWORD_POLICY_HINT =
  'Minimum 10 characters with at least 1 uppercase letter, 1 lowercase letter, 1 number, and 1 special character.';

export function validateStrongPassword(password: string): {
  valid: boolean;
  reason?: string;
} {
  const pw = password || '';
  if (pw.length < 10) {
    return { valid: false, reason: 'Password must be at least 10 characters long.' };
  }
  if (!/[A-Z]/.test(pw)) {
    return { valid: false, reason: 'Password must include at least 1 uppercase letter (A-Z).' };
  }
  if (!/[a-z]/.test(pw)) {
    return { valid: false, reason: 'Password must include at least 1 lowercase letter (a-z).' };
  }
  if (!/[0-9]/.test(pw)) {
    return { valid: false, reason: 'Password must include at least 1 number (0-9).' };
  }
  if (!/[^A-Za-z0-9]/.test(pw)) {
    return { valid: false, reason: 'Password must include at least 1 special character (e.g. !@#$%).' };
  }
  return { valid: true };
}

export const bulkImportVariantSchema = z.object({
  type: z.string().optional().default('Standard'),
  size: z.string().optional().default('Standard'),
  uom: z.string().trim().min(1, 'Variant unit is required.').default('PCS'),
  hsn_code: z.string().optional().default('8536'),
  gst_rate: z.number().finite().min(0, 'GST % cannot be negative.').max(28, 'GST % cannot exceed 28%.').default(18),
  tax_rate_rupees: z.number().finite('Tax rate must be a valid number.').min(0, 'Tax rate cannot be negative.'),
  memo_rate_rupees: z.number().finite('Estimate rate must be a valid number.').min(0, 'Estimate rate cannot be negative.'),
  cost_rate_rupees: z.number().finite('Cost rate must be a valid number.').min(0, 'Cost rate cannot be negative.').default(0),
  current_stock: z.number().finite('Stock must be a valid number.').min(0, 'Opening stock cannot be negative.').default(0),
});

export const bulkImportRowSchema = z.object({
  existing_id: pgUuid('Valid existing product UUID is required').optional().nullable(),
  name: z.string().trim().min(1, 'Product name is required for every imported row.'),
  category: z.string().optional().default('General'),
  uom: z.string().trim().min(1, 'Unit (UOM) is required.').default('PCS'),
  hsn_code: z.string().optional().default('8536'),
  gst_rate: z.number().finite().min(0, 'GST % cannot be negative.').max(28, 'GST % cannot exceed 28%.').default(18),
  tax_rate_rupees: z.number().finite('Tax rate must be a valid number.').min(0, 'Tax rate cannot be negative.'),
  memo_rate_rupees: z.number().finite('Estimate rate must be a valid number.').min(0, 'Estimate rate cannot be negative.'),
  cost_rate_rupees: z.number().finite('Cost rate must be a valid number.').min(0, 'Cost rate cannot be negative.').default(0),
  current_stock: z.number().finite('Stock must be a valid number.').min(0, 'Opening stock cannot be negative.').default(0),
  variants: z.array(bulkImportVariantSchema).optional().default([]),
});

export function formatZodError(error: z.ZodError, payload?: unknown): string {
  const first = error.issues[0];
  if (!first) return 'Validation failed. Please check your entries.';
  if (first.path && first.path.length > 0 && payload !== undefined) {
    const pathLabel = first.path
      .map((seg, i) => (typeof seg === 'number' ? `[${seg}]` : i === 0 ? String(seg) : `.${String(seg)}`))
      .join('');
    const rawVal = readPathValue(payload, first.path);
    const valStr =
      rawVal === undefined
        ? 'undefined'
        : rawVal === null
        ? 'null'
        : typeof rawVal === 'object'
        ? '[object]'
        : JSON.stringify(String(rawVal).slice(0, 64));
    return `${first.message} (${pathLabel} = ${valStr})`;
  }
  return first.message;
}
