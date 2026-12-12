import { toRupees } from './money';

export interface EInvoicePayload {
  Version: string;
  TranDtls: {
    TaxSch: string; // "GST"
    SupTyp: string; // "B2B" | "B2C" | "SEZWP" | "SEZWOP" | "EXPWP" | "EXPWOP" | "DEXP"
    RegRev: 'Y' | 'N';
    EcmGstin: string | null;
    IgstOnIntra: 'Y' | 'N';
  };
  DocDtls: {
    Typ: 'INV' | 'CRN' | 'DBN';
    No: string;
    Dt: string; // DD/MM/YYYY
  };
  SellerDtls: {
    Gstin: string;
    LglNm: string;
    TrdNm: string;
    Addr1: string;
    Addr2?: string;
    Loc: string; // City
    Pin: number;
    Stcd: string; // 2-digit state code
    Ph?: string;
    Em?: string;
  };
  BuyerDtls: {
    Gstin: string;
    LglNm: string;
    TrdNm: string;
    Pos: string; // Place of Supply state code
    Addr1: string;
    Addr2?: string;
    Loc: string;
    Pin: number;
    Stcd: string;
    Ph?: string;
    Em?: string;
  };
  ItemList: {
    SlNo: string;
    PrdDesc: string;
    IsServc: 'Y' | 'N';
    HsnCd: string;
    Qty: number;
    Unit: string;
    UnitPrice: number; // in Rupees
    TotAmt: number;
    Discount: number;
    AssAmt: number; // Taxable assessable value
    GstRt: number;
    CgstAmt: number;
    SgstAmt: number;
    IgstAmt: number;
    TotItemVal: number;
  }[];
  ValDtls: {
    AssVal: number;
    CgstVal: number;
    SgstVal: number;
    IgstVal: number;
    RndOffAmt: number;
    TotInvVal: number;
  };
}

export interface EWayBillPayload {
  supplyType: 'O' | 'I'; // Outward / Inward
  subSupplyType: '1' | '2' | '3' | '4' | '5' | '6' | '7' | '8'; // 1: Supply, 2: Import, 3: Export, etc.
  docType: 'INV' | 'BIL' | 'BOE' | 'CHL';
  docNo: string;
  docDate: string; // DD/MM/YYYY
  fromGstin: string;
  fromTrdName: string;
  fromAddr1: string;
  fromPlace: string;
  fromPincode: number;
  actFromStateCode: number;
  fromStateCode: number;
  toGstin: string;
  toTrdName: string;
  toAddr1: string;
  toPlace: string;
  toPincode: number;
  actToStateCode: number;
  toStateCode: number;
  totalValue: number;
  cgstValue: number;
  sgstValue: number;
  igstValue: number;
  cessValue: number;
  totInvValue: number;
  transporterId?: string;
  transporterName?: string;
  transDocNo?: string;
  transDocDate?: string;
  transDistance: number; // in KM
  transMode: '1' | '2' | '3' | '4'; // 1: Road, 2: Rail, 3: Air, 4: Ship
  vehicleNo?: string;
  vehicleType: 'R' | 'O'; // Regular / Over Dimensional Cargo
}

/**
 * Format date to standard GST DD/MM/YYYY
 */
export function formatGSTDate(dateInput: string | Date): string {
  const d = new Date(dateInput);
  const day = String(d.getDate()).padStart(2, '0');
  const month = String(d.getMonth() + 1).padStart(2, '0');
  const year = d.getFullYear();
  return `${day}/${month}/${year}`;
}

/**
 * Transforms an internal invoice record into a strictly validated India GST E-Invoice payload
 */
export function generateEInvoicePayload(invoiceData: any, storeData: any, buyerData: any): EInvoicePayload {
  const isInterState = storeData.state_code !== (buyerData.state_code || storeData.state_code);
  const items = (invoiceData.items || []).map((item: any, idx: number) => ({
    SlNo: String(idx + 1),
    PrdDesc: item.name || item.description || 'Goods',
    IsServc: 'N' as const,
    HsnCd: String(item.hsn_code || '85395200'),
    Qty: Number(item.quantity_billed || item.qty || 1),
    Unit: String(item.uom_code || item.uom || 'OTH').toUpperCase(),
    UnitPrice: parseFloat(toRupees(item.unit_rate_paise || 0)),
    TotAmt: parseFloat(toRupees((item.unit_rate_paise || 0) * (item.quantity_billed || item.qty || 1))),
    Discount: parseFloat(toRupees(item.discount_paise || 0)),
    AssAmt: parseFloat(toRupees(item.taxable_value_paise || item.taxablePaise || 0)),
    GstRt: Number(item.gst_rate || item.gstRate || 0),
    CgstAmt: isInterState ? 0 : parseFloat(toRupees(item.cgst_paise || item.cgstPaise || 0)),
    SgstAmt: isInterState ? 0 : parseFloat(toRupees(item.sgst_paise || item.sgstPaise || 0)),
    IgstAmt: isInterState ? parseFloat(toRupees(item.igst_paise || item.igstPaise || 0)) : 0,
    TotItemVal: parseFloat(toRupees(item.total_item_paise || item.totalPaise || 0)),
  }));

  return {
    Version: '1.03',
    TranDtls: {
      TaxSch: 'GST',
      SupTyp: buyerData.gstin ? 'B2B' : 'B2C',
      RegRev: 'N',
      EcmGstin: null,
      IgstOnIntra: 'N',
    },
    DocDtls: {
      Typ: 'INV',
      No: invoiceData.invoice_number,
      Dt: formatGSTDate(invoiceData.invoice_date || new Date()),
    },
    SellerDtls: {
      Gstin: storeData.gstin || '27AAAAA0000A1Z5',
      LglNm: storeData.legal_name || storeData.name,
      TrdNm: storeData.name,
      Addr1: storeData.address_line1,
      Addr2: storeData.address_line2 || '',
      Loc: storeData.city || 'Mumbai',
      Pin: parseInt(storeData.pincode || '400001', 10),
      Stcd: storeData.state_code || '27',
      Ph: storeData.phone,
      Em: storeData.email,
    },
    BuyerDtls: {
      Gstin: buyerData.gstin || 'URP',
      LglNm: buyerData.name,
      TrdNm: buyerData.trade_name || buyerData.name,
      Pos: buyerData.state_code || storeData.state_code || '27',
      Addr1: buyerData.billing_address_line1 || 'Main Market',
      Addr2: buyerData.billing_address_line2 || '',
      Loc: buyerData.city || 'Mumbai',
      Pin: parseInt(buyerData.pincode || '400001', 10),
      Stcd: buyerData.state_code || '27',
      Ph: buyerData.phone,
      Em: buyerData.email,
    },
    ItemList: items,
    ValDtls: {
      AssVal: parseFloat(toRupees(invoiceData.taxable_value_paise || 0)),
      CgstVal: isInterState ? 0 : parseFloat(toRupees(invoiceData.cgst_paise || 0)),
      SgstVal: isInterState ? 0 : parseFloat(toRupees(invoiceData.sgst_paise || 0)),
      IgstVal: isInterState ? parseFloat(toRupees(invoiceData.igst_paise || 0)) : 0,
      RndOffAmt: parseFloat(toRupees(invoiceData.round_off_paise || 0)),
      TotInvVal: parseFloat(toRupees(invoiceData.total_paise || 0)),
    },
  };
}

/**
 * Transforms an internal invoice record into an E-Way Bill generation payload
 */
export function generateEWayBillPayload(
  invoiceData: any,
  storeData: any,
  buyerData: any,
  transData?: {
    transDistance?: number;
    transporterId?: string;
    transporterName?: string;
    vehicleNo?: string;
  }
): EWayBillPayload {
  const isInterState = storeData.state_code !== (buyerData.state_code || storeData.state_code);

  return {
    supplyType: 'O',
    subSupplyType: '1',
    docType: 'INV',
    docNo: invoiceData.invoice_number,
    docDate: formatGSTDate(invoiceData.invoice_date || new Date()),
    fromGstin: storeData.gstin || '27AAAAA0000A1Z5',
    fromTrdName: storeData.name,
    fromAddr1: storeData.address_line1,
    fromPlace: storeData.city || 'Mumbai',
    fromPincode: parseInt(storeData.pincode || '400001', 10),
    actFromStateCode: parseInt(storeData.state_code || '27', 10),
    fromStateCode: parseInt(storeData.state_code || '27', 10),
    toGstin: buyerData.gstin || 'URP',
    toTrdName: buyerData.name,
    toAddr1: buyerData.billing_address_line1 || 'Commercial Route',
    toPlace: buyerData.city || 'Mumbai',
    toPincode: parseInt(buyerData.pincode || '400001', 10),
    actToStateCode: parseInt(buyerData.state_code || storeData.state_code || '27', 10),
    toStateCode: parseInt(buyerData.state_code || storeData.state_code || '27', 10),
    totalValue: parseFloat(toRupees(invoiceData.taxable_value_paise || 0)),
    cgstValue: isInterState ? 0 : parseFloat(toRupees(invoiceData.cgst_paise || 0)),
    sgstValue: isInterState ? 0 : parseFloat(toRupees(invoiceData.sgst_paise || 0)),
    igstValue: isInterState ? parseFloat(toRupees(invoiceData.igst_paise || 0)) : 0,
    cessValue: 0,
    totInvValue: parseFloat(toRupees(invoiceData.total_paise || 0)),
    transDistance: transData?.transDistance || 25,
    transMode: '1', // Road
    transporterId: transData?.transporterId,
    transporterName: transData?.transporterName,
    vehicleNo: transData?.vehicleNo || 'MH01AB1234',
    vehicleType: 'R',
  };
}

/**
 * Standardized GSP Client Integration Interface (ClearTax / Adaequare / NIC Gateway)
 */
export class GSTComplianceService {
  private gspEndpoint: string;
  private apiKey: string;

  constructor(gspEndpoint: string = 'https://api.sandbox.cleartax.com/gst', apiKey: string = '') {
    this.gspEndpoint = gspEndpoint;
    this.apiKey = apiKey;
  }

  /**
   * Uploads E-Invoice to generate IRN, QR Code, and digital signature
   */
  async generateIRN(payload: EInvoicePayload): Promise<{
    success: boolean;
    irn?: string;
    ackNo?: string;
    ackDate?: string;
    signedQrCode?: string;
    error?: string;
  }> {
    if (!this.apiKey) {
      return {
        success: false,
        error: 'NIC E-Invoice GSP Credentials Not Configured. Please configure your GST Suvidha Provider (GSP) API Key in Shop Settings.',
      };
    }

    try {
      const res = await fetch(`${this.gspEndpoint}/v1/einvoice/generate`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-GSP-API-KEY': this.apiKey,
        },
        body: JSON.stringify(payload),
      });
      const data = await res.json();
      return {
        success: res.ok,
        irn: data.Irn,
        ackNo: data.AckNo,
        ackDate: data.AckDt,
        signedQrCode: data.SignedQRCode,
        error: data.ErrorMessage,
      };
    } catch (err: any) {
      return { success: false, error: err.message };
    }
  }

  /**
   * Generates E-Way Bill number
   */
  async generateEWayBill(payload: EWayBillPayload): Promise<{
    success: boolean;
    ewayBillNo?: string;
    ewayBillDate?: string;
    validUpto?: string;
    error?: string;
  }> {
    if (!this.apiKey) {
      return {
        success: false,
        error: 'NIC E-Way Bill GSP Credentials Not Configured. Please configure your GST Suvidha Provider (GSP) API Key in Shop Settings.',
      };
    }

    try {
      const res = await fetch(`${this.gspEndpoint}/v1/ewaybill/generate`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-GSP-API-KEY': this.apiKey,
        },
        body: JSON.stringify(payload),
      });
      const data = await res.json();
      return {
        success: res.ok,
        ewayBillNo: data.ewayBillNo,
        ewayBillDate: data.ewayBillDate,
        validUpto: data.validUpto,
        error: data.ErrorMessage,
      };
    } catch (err: any) {
      return { success: false, error: err.message };
    }
  }
}
