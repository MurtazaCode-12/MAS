import { formatThermalPlainText } from './escpos-builder';
import { isTauriRuntime, listOsPrinters } from './printer-config';
import { printVoucher } from './print-dispatcher';

export interface PrinterDevice {
  name: string;
  is_default: boolean;
  is_online: boolean;
}

export interface BillPrintData {
  invoiceNumber: string;
  invoiceType: 'KACCHA_ESTIMATE' | 'PAKKA_GST';
  invoiceDate: string;
  invoiceTime?: string;
  storeName: string;
  storeAddress: string;
  storePhone?: string;
  storeGstin?: string;
  customerName: string;
  customerLegalName?: string;
  customerPhone?: string;
  customerWhatsapp?: string;
  customerPhones?: string[];
  customerArea?: string;
  customerEmail?: string;
  customerGstin?: string;
  customerAddress?: string;
  customerShippingAddress?: string;
  customerState?: string;
  customerStateCode?: string;
  placeOfSupply?: string;
  isDuplicate?: boolean;
  printCount?: number;
  items: {
    name: string;
    variantType?: string;
    variantSize?: string;
    uom: string;
    qty: number;
    unitRatePaise: number;
    discountType?: 'PERCENT' | 'FLAT';
    discountValue?: number;
    discountPaise?: number;
    taxablePaise: number;
    gstRate: number;
    totalPaise: number;
    hsn?: string;
  }[];
  subtotalPaise: number;
  discountPaise: number;
  invoiceDiscountPaise?: number;
  additionalDiscountType?: 'PERCENT' | 'FLAT';
  additionalDiscountValue?: number;
  additionalDiscountPaise?: number;
  totalSavingsPaise?: number;
  packingChargesPaise?: number;
  freightChargesPaise?: number;
  transportChargesPaise?: number;
  taxablePaise: number;
  cgstPaise: number;
  sgstPaise: number;
  igstPaise: number;
  roundOffPaise: number;
  totalPaise: number;
  paymentMode: string;
  paidPaise?: number;
  cashTenderedPaise?: number;
  changeReturnedPaise?: number;
  balanceDuePaise?: number;
  transporterName?: string;
  transportName?: string;
  lrNumber?: string;
  vehicleNumber?: string;
  dispatchMode?: string;
  packedBy?: string;
  billToAddress?: string;
  shipToAddress?: string;
  ewayBillNo?: string;
  freightGstPercent?: number;
  freightGstPaise?: number;
  termsConditions?: string;
  showStampSignature?: boolean;
  showBankDetails?: boolean;
  customerPoNo?: string;
  customerPoDate?: string;
  profileConfig?: {
    enable_b2b_documents?: boolean;
    enable_advanced_tax_invoice?: boolean;
    enable_extended_pricing?: boolean;
  };
}

export function isTauriEnvironment(): boolean {
  return isTauriRuntime();
}

export async function getSystemPrinters(): Promise<PrinterDevice[]> {
  const { printers } = await listOsPrinters();
  if (printers.length > 0) {
    return printers.map((name, idx) => ({
      name,
      is_default: idx === 0,
      is_online: true,
    }));
  }
  return [];
}

/**
 * ASCII-safe 80mm / 58mm thermal slip preview formatter.
 */
export function formatKacchaThermalReceipt(data: BillPrintData, widthChars: 48 | 32 = 48): string {
  return formatThermalPlainText(data, {}, widthChars);
}

/**
 * Unified silent / iframe thermal print helper.
 */
export async function printKacchaSilent(
  data: BillPrintData
): Promise<{ success: boolean; message: string }> {
  const res = await printVoucher(data, {
    formatOverride: data.invoiceType === 'KACCHA_ESTIMATE' ? undefined : 'THERMAL_80MM',
  });
  return {
    success: res.ok,
    message: res.message,
  };
}

export async function printPakkaGSTInvoice(data?: BillPrintData): Promise<void> {
  if (data) {
    await printVoucher(data, { formatOverride: 'A4' });
  }
}
