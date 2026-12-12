/**
 * TALLY XML SERIALIZER & STATUTORY EXPORT ENGINE (TallyPrime / Tally.ERP 9)
 *
 * Production Compliance & Accounting Guarantees:
 * 1. Strict Statutory Tax Filter: Only ledgerBook === 'TAX' and invoiceType !== 'KACCHA_ESTIMATE'
 *    vouchers are exported. Estimate Memos never leak into statutory Tally exports.
 * 2. Strict 01_Masters.xml Dependency Order:
 *      UNIT (with GST UQC) -> STOCKGROUP -> STOCKITEM (variant HSN + Central/State/Integrated GST) -> LEDGER (Bill-Wise Yes for Debtors/Creditors)
 * 3. Direction-Aware Tally Accounting Convention:
 *      Debit  -> ISDEEMEDPOSITIVE = Yes, AMOUNT = -Amount
 *      Credit -> ISDEEMEDPOSITIVE = No,  AMOUNT = +Amount
 *      Purchase & Credit Note entries flip directions appropriately.
 * 4. Idempotent Re-Imports: ACTION="Alter" + deterministic GUID & REMOTEID on masters & vouchers.
 * 5. Zero-Sum Double-Entry Assertion: Hard SUM(all LEDGERENTRIES amounts) === 0.00 check per voucher before ZIP packaging.
 * 6. Strict 5-Entity XML Escaping (&, <, >, ", ').
 */

import Decimal from 'decimal.js';
import { toRupees, paiseToDecimalString } from './money';

export interface TallyLedgerMaster {
  name: string;
  parent: string; // e.g. "Sundry Debtors", "Sundry Creditors", "Sales Accounts", "Purchase Accounts", "Duties & Taxes"
  openingBalancePaise?: number;
  isDeemedPositive?: boolean;
  isBillWiseOn?: boolean;
  gstin?: string;
  state?: string;
}

export interface TallyStockItemMaster {
  name: string;
  stockGroup?: string;
  itemCode?: string;
  uom: string;
  hsnCode?: string;
  gstRate?: number;
  openingRatePaise?: number;
}

export interface TallyVoucherEntry {
  ledgerName: string;
  isDebit: boolean;
  amountPaise: number;
}

export interface TallyVoucherInventoryEntry {
  stockItemName: string;
  uom: string;
  hsnCode?: string;
  gstRate?: number;
  quantity: number;
  ratePaise: number;
  amountPaise: number;
  isDeemedPositive?: boolean;
}

export type TallyVoucherType =
  | 'Sales'
  | 'Purchase'
  | 'Credit Note'
  | 'Debit Note'
  | 'Receipt'
  | 'Payment'
  | 'Contra'
  | 'Journal';

export interface TallyVoucher {
  id: string;
  voucherNumber: string;
  voucherDate: string; // YYYY-MM-DD
  voucherType: TallyVoucherType;
  ledgerBook: 'TAX' | 'MEMO';
  invoiceType?: 'PAKKA_GST' | 'KACCHA_ESTIMATE' | string;
  partyLedgerName?: string;
  narration?: string;
  entries: TallyVoucherEntry[];
  inventoryEntries?: TallyVoucherInventoryEntry[];
}

export interface TallyExportData {
  companyName: string;
  fromDate?: string;
  toDate?: string;
  masters: TallyLedgerMaster[];
  stockItems?: TallyStockItemMaster[];
  vouchers: TallyVoucher[];
}

const UQC_MAP: Record<string, { originalName: string; gstRepUom: string }> = {
  PCS: { originalName: 'Pieces', gstRepUom: 'PCS-PIECES' },
  PIECE: { originalName: 'Pieces', gstRepUom: 'PCS-PIECES' },
  NOS: { originalName: 'Numbers', gstRepUom: 'NOS-NUMBERS' },
  SET: { originalName: 'Sets', gstRepUom: 'SET-SETS' },
  BOX: { originalName: 'Box', gstRepUom: 'BOX-BOX' },
  PKT: { originalName: 'Packs', gstRepUom: 'PAC-PACKS' },
  MTR: { originalName: 'Metres', gstRepUom: 'MTR-METRES' },
  KG: { originalName: 'Kilograms', gstRepUom: 'KGS-KILOGRAMS' },
  KGS: { originalName: 'Kilograms', gstRepUom: 'KGS-KILOGRAMS' },
  ROLL: { originalName: 'Rolls', gstRepUom: 'ROL-ROLLS' },
  COIL: { originalName: 'Coils', gstRepUom: 'ROL-ROLLS' },
  LTR: { originalName: 'Litres', gstRepUom: 'LTR-LITRES' },
  LITER: { originalName: 'Litres', gstRepUom: 'LTR-LITRES' },
  CTN: { originalName: 'Cartons', gstRepUom: 'CTN-CARTONS' },
};

export function mapUomToTallyUqc(uom: string): { symbol: string; originalName: string; gstRepUom: string } {
  const symbol = (uom || 'PCS').trim().toUpperCase();
  const hit = UQC_MAP[symbol];
  if (hit) {
    return { symbol, originalName: hit.originalName, gstRepUom: hit.gstRepUom };
  }
  return { symbol, originalName: symbol, gstRepUom: `${symbol}-${symbol}` };
}

/**
 * Escapes all 5 XML reserved entities strictly: &, <, >, ", '
 */
export function escapeXml(value: string | number | null | undefined): string {
  if (value === null || value === undefined) return '';
  return String(value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

/**
 * Format Date from YYYY-MM-DD to Tally's YYYYMMDD
 */
export function formatTallyDate(isoDate: string): string {
  if (!isoDate) return '20260401';
  const clean = isoDate.replace(/[^0-9]/g, '');
  if (clean.length >= 8) {
    return clean.substring(0, 8);
  }
  return isoDate;
}

/**
 * Generates a deterministic UUID-shaped GUID / REMOTEID so repeated exports update via ACTION="Alter" idempotently.
 */
export function generateDeterministicTallyId(...parts: string[]): string {
  const input = parts.join('|');
  let h1 = 0x811c9dc5;
  let h2 = 0xdeadbeef;
  let h3 = 0x1337cafe;
  let h4 = 0x9e3779b9;
  for (let i = 0; i < input.length; i++) {
    const ch = input.charCodeAt(i);
    h1 = Math.imul(h1 ^ ch, 0x01000193) >>> 0;
    h2 = Math.imul(h2 ^ (ch + i), 0x85ebca6b) >>> 0;
    h3 = Math.imul(h3 ^ (ch * 7), 0xc2b2ae35) >>> 0;
    h4 = Math.imul(h4 ^ (ch + i * 31), 0x27d4eb2f) >>> 0;
  }
  const hex =
    h1.toString(16).padStart(8, '0') +
    h2.toString(16).padStart(8, '0') +
    h3.toString(16).padStart(8, '0') +
    h4.toString(16).padStart(8, '0');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-4${hex.slice(13, 16)}-8${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
}

/**
 * Filters strictly to statutory TAX vouchers (0 Estimate Memos allowed).
 */
export function filterStatutoryTallyVouchers(vouchers: TallyVoucher[]): TallyVoucher[] {
  return vouchers.filter(
    (v) => v.ledgerBook === 'TAX' && v.invoiceType !== 'KACCHA_ESTIMATE'
  );
}

/**
 * Helper to construct balanced directional Tally ledger entries for Sales, Purchases, Credit Notes & Debit Notes.
 */
export function buildDirectionalVoucherEntries(params: {
  voucherType: 'Sales' | 'Purchase' | 'Credit Note' | 'Debit Note';
  partyLedgerName: string;
  grandTotalPaise: number;
  taxablePaise: number;
  cgstPaise?: number;
  sgstPaise?: number;
  igstPaise?: number;
  freightPaise?: number;
  packingPaise?: number;
  roundOffPaise?: number;
  accountNames?: {
    sales?: string;
    purchase?: string;
    salesReturn?: string;
    purchaseReturn?: string;
    outputCgst?: string;
    outputSgst?: string;
    outputIgst?: string;
    inputCgst?: string;
    inputSgst?: string;
    inputIgst?: string;
    freight?: string;
    packing?: string;
    roundOff?: string;
  };
}): TallyVoucherEntry[] {
  const {
    voucherType,
    partyLedgerName,
    grandTotalPaise,
    taxablePaise,
    cgstPaise = 0,
    sgstPaise = 0,
    igstPaise = 0,
    freightPaise = 0,
    packingPaise = 0,
    roundOffPaise = 0,
    accountNames,
  } = params;

  const isPurchaseOrDebitNote = voucherType === 'Purchase' || voucherType === 'Debit Note';
  const partyIsDebit = voucherType === 'Sales' || voucherType === 'Debit Note';
  const nominalIsDebit = !partyIsDebit;

  const entries: TallyVoucherEntry[] = [];
  if (grandTotalPaise > 0) {
    entries.push({
      ledgerName: partyLedgerName,
      isDebit: partyIsDebit,
      amountPaise: grandTotalPaise,
    });
  }

  const nominalLedger =
    voucherType === 'Sales'
      ? accountNames?.sales || 'Sales Account'
      : voucherType === 'Purchase'
      ? accountNames?.purchase || 'Purchases Account'
      : voucherType === 'Credit Note'
      ? accountNames?.salesReturn || accountNames?.sales || 'Sales Account'
      : accountNames?.purchaseReturn || accountNames?.purchase || 'Purchases Account';

  if (taxablePaise > 0) {
    entries.push({
      ledgerName: nominalLedger,
      isDebit: nominalIsDebit,
      amountPaise: taxablePaise,
    });
  }

  if (freightPaise > 0) {
    entries.push({
      ledgerName: accountNames?.freight || 'Freight & Forwarding',
      isDebit: nominalIsDebit,
      amountPaise: freightPaise,
    });
  }

  if (packingPaise > 0) {
    entries.push({
      ledgerName: accountNames?.packing || 'Packing & Handling Charges',
      isDebit: nominalIsDebit,
      amountPaise: packingPaise,
    });
  }

  if (igstPaise > 0) {
    entries.push({
      ledgerName: isPurchaseOrDebitNote
        ? accountNames?.inputIgst || 'Input IGST'
        : accountNames?.outputIgst || 'Output IGST',
      isDebit: nominalIsDebit,
      amountPaise: igstPaise,
    });
  } else {
    if (cgstPaise > 0) {
      entries.push({
        ledgerName: isPurchaseOrDebitNote
          ? accountNames?.inputCgst || 'Input CGST'
          : accountNames?.outputCgst || 'Output CGST',
        isDebit: nominalIsDebit,
        amountPaise: cgstPaise,
      });
    }
    if (sgstPaise > 0) {
      entries.push({
        ledgerName: isPurchaseOrDebitNote
          ? accountNames?.inputSgst || 'Input SGST'
          : accountNames?.outputSgst || 'Output SGST',
        isDebit: nominalIsDebit,
        amountPaise: sgstPaise,
      });
    }
  }

  if (roundOffPaise !== 0) {
    // Round-off closes whatever small rounding delta makes SUM === 0.00
    const positiveDeltaBalancesWithNominal = roundOffPaise > 0;
    entries.push({
      ledgerName: accountNames?.roundOff || 'Round Off Account',
      isDebit: positiveDeltaBalancesWithNominal ? nominalIsDebit : !nominalIsDebit,
      amountPaise: Math.abs(roundOffPaise),
    });
  }

  return entries;
}

/**
 * Hard Double-Entry Assertion: SUM(all LEDGERENTRIES amounts) === 0.00 paise.
 * Throws explicitly if any voucher violates balanced double-entry accounting.
 */
export function assertVoucherBalanced(voucher: TallyVoucher): number {
  let signedSumPaise = 0;
  for (const ent of voucher.entries) {
    const absPaise = new Decimal(ent.amountPaise || 0).abs().toDecimalPlaces(0, Decimal.ROUND_HALF_UP).toNumber();
    signedSumPaise += ent.isDebit ? -absPaise : absPaise;
  }
  if (signedSumPaise !== 0) {
    throw new Error(
      `Tally Export Integrity Failure: ${voucher.voucherType} #${voucher.voucherNumber} does not balance (SUM of LEDGERENTRIES = ₹${toRupees(signedSumPaise)} !== 0.00).`
    );
  }
  return signedSumPaise;
}

/**
 * Generates Tally 01_Masters.xml in strict dependency order:
 * 1. UNIT (with UQC)
 * 2. STOCKGROUP
 * 3. STOCKITEM (HSNDETAILS.LIST + GSTDETAILS.LIST with Central Tax, State Tax, Integrated Tax)
 * 4. LEDGER (Sundry Debtors / Creditors with <ISBILLWISEON>Yes</ISBILLWISEON>, Sales, Purchase, Tax, Freight, Packing, Round-Off)
 */
export function generateTallyMastersXml(data: TallyExportData): string {
  const company = escapeXml(data.companyName);
  const stockItems = data.stockItems || [];

  // 1. UNIT (first in dependency order)
  let unitsXml = '';
  const seenUnits = new Set<string>();
  for (const item of stockItems) {
    const { symbol, originalName, gstRepUom } = mapUomToTallyUqc(item.uom);
    if (seenUnits.has(symbol)) continue;
    seenUnits.add(symbol);
    const guid = generateDeterministicTallyId(data.companyName, 'UNIT', symbol);
    unitsXml += `
        <TALLYMESSAGE xmlns:UDF="TallyUDF">
          <UNIT NAME="${escapeXml(symbol)}" ACTION="Alter">
            <GUID>${guid}</GUID>
            <NAME>${escapeXml(symbol)}</NAME>
            <ORIGINALNAME>${escapeXml(originalName)}</ORIGINALNAME>
            <GSTREPUOM>${escapeXml(gstRepUom)}</GSTREPUOM>
            <ISSIMPLEUNIT>Yes</ISSIMPLEUNIT>
          </UNIT>
        </TALLYMESSAGE>`;
  }

  // 2. STOCKGROUP (second in dependency order)
  let stockGroupsXml = '';
  const distinctGroups = Array.from(
    new Set(stockItems.map((si) => (si.stockGroup || 'General Inventory').trim()).filter(Boolean))
  );
  for (const grp of distinctGroups) {
    const escapedGrp = escapeXml(grp);
    const guid = generateDeterministicTallyId(data.companyName, 'STOCKGROUP', grp);
    stockGroupsXml += `
        <TALLYMESSAGE xmlns:UDF="TallyUDF">
          <STOCKGROUP NAME="${escapedGrp}" ACTION="Alter">
            <GUID>${guid}</GUID>
            <NAME.LIST>
              <NAME>${escapedGrp}</NAME>
            </NAME.LIST>
            <PARENT/>
          </STOCKGROUP>
        </TALLYMESSAGE>`;
  }

  // 3. STOCKITEM (third in dependency order)
  let stockItemsXml = '';
  for (const item of stockItems) {
    const itemName = escapeXml(item.name);
    const grpName = escapeXml((item.stockGroup || 'General Inventory').trim());
    const uom = escapeXml(mapUomToTallyUqc(item.uom).symbol);
    const hsn = item.hsnCode ? escapeXml(item.hsnCode) : '';
    const gstRate = typeof item.gstRate === 'number' && !isNaN(item.gstRate) ? item.gstRate : 18;
    const halfRate = Number((gstRate / 2).toFixed(2));
    const itemCode = item.itemCode ? escapeXml(item.itemCode) : '';
    const guid = generateDeterministicTallyId(data.companyName, 'STOCKITEM', item.itemCode || item.name);

    stockItemsXml += `
        <TALLYMESSAGE xmlns:UDF="TallyUDF">
          <STOCKITEM NAME="${itemName}" ACTION="Alter">
            <GUID>${guid}</GUID>
            <NAME.LIST>
              <NAME>${itemName}</NAME>
              ${itemCode ? `<NAME>${itemCode}</NAME>` : ''}
            </NAME.LIST>
            <PARENT>${grpName}</PARENT>
            <BASEUNITS>${uom}</BASEUNITS>
            <GSTAPPLICABLE>Applicable</GSTAPPLICABLE>
            ${
              hsn
                ? `<HSNDETAILS.LIST>
              <APPLICABILITY>Applicable</APPLICABILITY>
              <HSNCODE>${hsn}</HSNCODE>
            </HSNDETAILS.LIST>`
                : ''
            }
            <GSTDETAILS.LIST>
              <APPLICABILITY>Applicable</APPLICABILITY>
              <TAXABILITY>Taxable</TAXABILITY>
              <STATEWISEDETAILS.LIST>
                <STATENAME>Any</STATENAME>
                <RATEDETAILS.LIST>
                  <GSTRATEDUTYHEAD>Central Tax</GSTRATEDUTYHEAD>
                  <GSTRATE>${halfRate}</GSTRATE>
                </RATEDETAILS.LIST>
                <RATEDETAILS.LIST>
                  <GSTRATEDUTYHEAD>State Tax</GSTRATEDUTYHEAD>
                  <GSTRATE>${halfRate}</GSTRATE>
                </RATEDETAILS.LIST>
                <RATEDETAILS.LIST>
                  <GSTRATEDUTYHEAD>Integrated Tax</GSTRATEDUTYHEAD>
                  <GSTRATE>${gstRate}</GSTRATE>
                </RATEDETAILS.LIST>
              </STATEWISEDETAILS.LIST>
            </GSTDETAILS.LIST>
          </STOCKITEM>
        </TALLYMESSAGE>`;
  }

  // 4. LEDGER (fourth in dependency order, Sundry Debtors/Creditors always bill-wise)
  let ledgersXml = '';
  for (const master of data.masters) {
    const name = escapeXml(master.name);
    const parent = escapeXml(master.parent);
    const openingRupees = master.openingBalancePaise ? toRupees(Math.abs(master.openingBalancePaise)) : '0.00';
    const isDeemedPos = master.isDeemedPositive ? 'Yes' : 'No';
    const isPartyGroup = /sundry (debtor|creditor)/i.test(master.parent || '');
    const billWiseOn = master.isBillWiseOn ?? isPartyGroup ? 'Yes' : 'No';
    const guid = generateDeterministicTallyId(data.companyName, 'LEDGER', master.name);

    ledgersXml += `
        <TALLYMESSAGE xmlns:UDF="TallyUDF">
          <LEDGER NAME="${name}" ACTION="Alter">
            <GUID>${guid}</GUID>
            <NAME.LIST>
              <NAME>${name}</NAME>
            </NAME.LIST>
            <PARENT>${parent}</PARENT>
            <ISBILLWISEON>${billWiseOn}</ISBILLWISEON>
            <ISCOSTCENTRESON>No</ISCOSTCENTRESON>
            <OPENINGBALANCE>${master.isDeemedPositive ? '-' : ''}${openingRupees}</OPENINGBALANCE>
            <ISDEEMEDPOSITIVE>${isDeemedPos}</ISDEEMEDPOSITIVE>
            ${master.gstin ? `<PARTYGSTIN>${escapeXml(master.gstin)}</PARTYGSTIN>` : ''}
            ${master.state ? `<LEDSTATENAME>${escapeXml(master.state)}</LEDSTATENAME>` : ''}
          </LEDGER>
        </TALLYMESSAGE>`;
  }

  return `<?xml version="1.0" encoding="UTF-8"?>
<ENVELOPE>
  <HEADER>
    <TALLYREQUEST>Import Data</TALLYREQUEST>
  </HEADER>
  <BODY>
    <IMPORTDATA>
      <REQUESTDESC>
        <REPORTNAME>All Masters</REPORTNAME>
        <STATICVARIABLES>
          <SVCURRENTCOMPANY>${company}</SVCURRENTCOMPANY>
        </STATICVARIABLES>
      </REQUESTDESC>
      <REQUESTDATA>${unitsXml}${stockGroupsXml}${stockItemsXml}${ledgersXml}
      </REQUESTDATA>
    </IMPORTDATA>
  </BODY>
</ENVELOPE>`;
}

/**
 * Generates Tally 02_Vouchers.xml strictly for statutory TAX vouchers
 * and asserts SUM(all LEDGERENTRIES) === 0.00 on every voucher.
 */
export function generateTallyVouchersXml(data: TallyExportData): string {
  const company = escapeXml(data.companyName);

  // STRICT COMPLIANCE FILTER: Only statutory TAX book vouchers (never KACCHA_ESTIMATE)
  const statutoryVouchers = filterStatutoryTallyVouchers(data.vouchers);

  let vouchersXml = '';
  for (const vch of statutoryVouchers) {
    assertVoucherBalanced(vch);

    const vchNo = escapeXml(vch.voucherNumber);
    const vchDate = formatTallyDate(vch.voucherDate);
    const vchType = escapeXml(vch.voucherType);
    const partyName = escapeXml(vch.partyLedgerName || 'Cash');
    const narration = escapeXml(vch.narration || '');
    const guid = generateDeterministicTallyId(data.companyName, 'VCH', vch.voucherType, vch.id || vch.voucherNumber);
    const remoteId = guid;

    let entriesXml = '';
    for (const ent of vch.entries) {
      const ledName = escapeXml(ent.ledgerName);
      const absPaise = new Decimal(ent.amountPaise || 0).abs().toDecimalPlaces(0, Decimal.ROUND_HALF_UP).toNumber();
      const rupees = paiseToDecimalString(absPaise);
      // Tally Convention: Debit -> ISDEEMEDPOSITIVE=Yes & -Amount; Credit -> ISDEEMEDPOSITIVE=No & +Amount
      const isDeemedPos = ent.isDebit ? 'Yes' : 'No';
      const formattedAmount = ent.isDebit ? `-${rupees}` : rupees;

      entriesXml += `
            <ALLLEDGERENTRIES.LIST>
              <LEDGERNAME>${ledName}</LEDGERNAME>
              <ISDEEMEDPOSITIVE>${isDeemedPos}</ISDEEMEDPOSITIVE>
              <AMOUNT>${formattedAmount}</AMOUNT>
            </ALLLEDGERENTRIES.LIST>`;
    }

    let inventoryXml = '';
    if (vch.inventoryEntries && vch.inventoryEntries.length > 0) {
      const isInward = vch.voucherType === 'Purchase' || vch.voucherType === 'Credit Note';
      for (const inv of vch.inventoryEntries) {
        const stockName = escapeXml(inv.stockItemName);
        const uom = escapeXml(mapUomToTallyUqc(inv.uom).symbol);
        const rateStr = toRupees(Math.abs(inv.ratePaise || 0));
        const amtStr = toRupees(Math.abs(inv.amountPaise || 0));
        const invDeemedPos = inv.isDeemedPositive ?? isInward ? 'Yes' : 'No';
        const signedInvAmt = invDeemedPos === 'Yes' ? `-${amtStr}` : amtStr;

        inventoryXml += `
            <ALLINVENTORYENTRIES.LIST>
              <STOCKITEMNAME>${stockName}</STOCKITEMNAME>
              <ISDEEMEDPOSITIVE>${invDeemedPos}</ISDEEMEDPOSITIVE>
              <RATE>${rateStr}/${uom}</RATE>
              <AMOUNT>${signedInvAmt}</AMOUNT>
              <ACTUALQTY>${inv.quantity} ${uom}</ACTUALQTY>
              <BILLEDQTY>${inv.quantity} ${uom}</BILLEDQTY>
            </ALLINVENTORYENTRIES.LIST>`;
      }
    }

    vouchersXml += `
        <TALLYMESSAGE xmlns:UDF="TallyUDF">
          <VOUCHER REMOTEID="${remoteId}" VCHTYPE="${vchType}" ACTION="Alter">
            <GUID>${guid}</GUID>
            <DATE>${vchDate}</DATE>
            <VOUCHERTYPENAME>${vchType}</VOUCHERTYPENAME>
            <VOUCHERNUMBER>${vchNo}</VOUCHERNUMBER>
            <PARTYLEDGERNAME>${partyName}</PARTYLEDGERNAME>
            <PERSISTEDVIEW>Accounting Voucher View</PERSISTEDVIEW>
            <OBJVIEW>Accounting Voucher View</OBJVIEW>
            <NARRATION>${narration}</NARRATION>${entriesXml}${inventoryXml}
          </VOUCHER>
        </TALLYMESSAGE>`;
  }

  return `<?xml version="1.0" encoding="UTF-8"?>
<ENVELOPE>
  <HEADER>
    <TALLYREQUEST>Import Data</TALLYREQUEST>
  </HEADER>
  <BODY>
    <IMPORTDATA>
      <REQUESTDESC>
        <REPORTNAME>Vouchers</REPORTNAME>
        <STATICVARIABLES>
          <SVCURRENTCOMPANY>${company}</SVCURRENTCOMPANY>
        </STATICVARIABLES>
      </REQUESTDESC>
      <REQUESTDATA>${vouchersXml}
      </REQUESTDATA>
    </IMPORTDATA>
  </BODY>
</ENVELOPE>`;
}

// ============================================================================
// ZERO-DEPENDENCY PURE CRC32 PKZIP ARCHIVER (Stored Mode 0 — Browser & Node Safe)
// ============================================================================

const CRC32_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let k = 0; k < 8; k++) {
      c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[i] = c >>> 0;
  }
  return table;
})();

function crc32Bytes(bytes: Uint8Array): number {
  let crc = 0xffffffff;
  for (let i = 0; i < bytes.length; i++) {
    crc = CRC32_TABLE[(crc ^ bytes[i]) & 0xff] ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

export function createStoredZipArchive(files: Array<{ name: string; content: string }>): Uint8Array {
  const encoder = new TextEncoder();
  const localParts: Uint8Array[] = [];
  const centralParts: Uint8Array[] = [];
  let offset = 0;

  for (const file of files) {
    const nameBytes = encoder.encode(file.name);
    const dataBytes = encoder.encode(file.content);
    const crc = crc32Bytes(dataBytes);
    const size = dataBytes.length;

    // Local File Header (30 bytes + filename)
    const lh = new Uint8Array(30 + nameBytes.length);
    const lv = new DataView(lh.buffer);
    lv.setUint32(0, 0x04034b50, true);
    lv.setUint16(4, 20, true); // Version needed
    lv.setUint16(6, 0x0800, true); // UTF-8 filename flag
    lv.setUint16(8, 0, true); // Stored (no compression)
    lv.setUint16(10, 0, true);
    lv.setUint16(12, 0x5421, true);
    lv.setUint32(14, crc, true);
    lv.setUint32(18, size, true);
    lv.setUint32(22, size, true);
    lv.setUint16(26, nameBytes.length, true);
    lv.setUint16(28, 0, true);
    lh.set(nameBytes, 30);

    localParts.push(lh, dataBytes);

    // Central Directory Header (46 bytes + filename)
    const ch = new Uint8Array(46 + nameBytes.length);
    const cv = new DataView(ch.buffer);
    cv.setUint32(0, 0x02014b50, true);
    cv.setUint16(4, 20, true);
    cv.setUint16(6, 20, true);
    cv.setUint16(8, 0x0800, true);
    cv.setUint16(10, 0, true);
    cv.setUint16(12, 0, true);
    cv.setUint16(14, 0x5421, true);
    cv.setUint32(16, crc, true);
    cv.setUint32(20, size, true);
    cv.setUint32(24, size, true);
    cv.setUint16(28, nameBytes.length, true);
    cv.setUint16(30, 0, true);
    cv.setUint16(32, 0, true);
    cv.setUint16(34, 0, true);
    cv.setUint16(36, 0, true);
    cv.setUint32(38, 0, true);
    cv.setUint32(42, offset, true);
    ch.set(nameBytes, 46);

    centralParts.push(ch);
    offset += lh.length + dataBytes.length;
  }

  const centralSize = centralParts.reduce((acc, c) => acc + c.length, 0);
  const eocd = new Uint8Array(22);
  const ev = new DataView(eocd.buffer);
  ev.setUint32(0, 0x06054b50, true);
  ev.setUint16(4, 0, true);
  ev.setUint16(6, 0, true);
  ev.setUint16(8, files.length, true);
  ev.setUint16(10, files.length, true);
  ev.setUint32(12, centralSize, true);
  ev.setUint32(16, offset, true);
  ev.setUint16(20, 0, true);

  const totalLen = offset + centralSize + eocd.length;
  const out = new Uint8Array(totalLen);
  let cursor = 0;
  for (const part of localParts) {
    out.set(part, cursor);
    cursor += part.length;
  }
  for (const part of centralParts) {
    out.set(part, cursor);
    cursor += part.length;
  }
  out.set(eocd, cursor);
  return out;
}

/**
 * Generates validated 01_Masters.xml + 02_Vouchers.xml and packages them into a .zip bundle.
 */
export function buildTallyExportZip(data: TallyExportData): {
  mastersXml: string;
  vouchersXml: string;
  zipBytes: Uint8Array;
  voucherCount: number;
} {
  const mastersXml = generateTallyMastersXml(data);
  const vouchersXml = generateTallyVouchersXml(data);
  const statutory = filterStatutoryTallyVouchers(data.vouchers);
  const zipBytes = createStoredZipArchive([
    { name: '01_Masters.xml', content: mastersXml },
    { name: '02_Vouchers.xml', content: vouchersXml },
  ]);

  return {
    mastersXml,
    vouchersXml,
    zipBytes,
    voucherCount: statutory.length,
  };
}

/**
 * Triggers a browser download of XML file
 */
export function downloadXmlFile(filename: string, xmlContent: string): void {
  if (typeof window === 'undefined') return;
  const blob = new Blob([xmlContent], { type: 'application/xml;charset=utf-8;' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  URL.revokeObjectURL(url);
}

/**
 * Triggers a browser download of the Tally XML .zip bundle (01_Masters.xml + 02_Vouchers.xml)
 */
export function downloadTallyZipBundle(
  zipFilename: string,
  data: TallyExportData
): { mastersXml: string; vouchersXml: string; voucherCount: number } {
  const result = buildTallyExportZip(data);
  if (typeof window !== 'undefined') {
    const bufferCopy = new Uint8Array(result.zipBytes.byteLength);
    bufferCopy.set(result.zipBytes);
    const blob = new Blob([bufferCopy.buffer], { type: 'application/zip' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = zipFilename;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    URL.revokeObjectURL(url);
  }
  return {
    mastersXml: result.mastersXml,
    vouchersXml: result.vouchersXml,
    voucherCount: result.voucherCount,
  };
}
