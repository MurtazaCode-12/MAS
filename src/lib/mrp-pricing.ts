import Decimal from 'decimal.js';
import { toPaise, toRupees } from './money';

/**
 * Clamps and normalizes a Discount-on-MRP percentage cleanly into [0, 100] with 2 decimal places.
 */
export function clampMrpDiscountPercent(value: unknown): number {
  if (value === null || value === undefined || value === '') return 0;
  try {
    const raw = typeof value === 'string' ? value.trim() : value;
    if (raw === '' || (typeof raw === 'number' && !Number.isFinite(raw))) return 0;
    const dec = new Decimal(raw as Decimal.Value);
    if (!dec.isFinite()) return 0;
    const clamped = Decimal.min(100, Decimal.max(0, dec));
    return clamped.toDecimalPlaces(2, Decimal.ROUND_HALF_UP).toNumber();
  } catch {
    return 0;
  }
}

/**
 * Computes Selling Price in integer paise from MRP (in paise) and Discount % on MRP:
 *   Sales Price = MRP * (1 - Discount% / 100)
 * Rounded strictly via Decimal.ROUND_HALF_UP to integer paise.
 */
export function calculateMrpSalePricePaise(
  mrpPaise: number | string | null | undefined,
  discountPercent: number | string | null | undefined
): number {
  if (mrpPaise === null || mrpPaise === undefined || mrpPaise === '') return 0;
  try {
    const mrpDec = new Decimal(typeof mrpPaise === 'string' ? mrpPaise.trim() || 0 : mrpPaise);
    if (!mrpDec.isFinite() || mrpDec.lte(0)) return 0;
    const pct = clampMrpDiscountPercent(discountPercent);
    const factor = new Decimal(100).minus(new Decimal(pct)).div(100);
    const computed = mrpDec.times(factor).toDecimalPlaces(0, Decimal.ROUND_HALF_UP).toNumber();
    return computed > 0 ? computed : 0;
  } catch {
    return 0;
  }
}

/**
 * Computes exact formatted Rupee selling price string ('123.45') from MRP (in ₹ string)
 * and Discount % string. Returns null when MRP <= 0 so callers preserve manual prices.
 */
export function calculateMrpSalePriceRupeesString(
  mrpRupeesInput: string | number | null | undefined,
  discountPercentInput: string | number | null | undefined
): string | null {
  const mrpPaise = Math.max(0, toPaise(mrpRupeesInput ?? 0));
  if (mrpPaise <= 0) return null;
  const salePaise = calculateMrpSalePricePaise(mrpPaise, discountPercentInput);
  return toRupees(salePaise);
}
