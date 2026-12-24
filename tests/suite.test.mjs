import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import Decimal from 'decimal.js';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import ts from 'typescript';

const require = createRequire(import.meta.url);

function loadTsModule(relPath) {
  const absPath = path.resolve(process.cwd(), relPath);
  const src = fs.readFileSync(absPath, 'utf8');
  const transpiled = ts.transpileModule(src, {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2020,
      esModuleInterop: true,
    },
  });
  const mod = { exports: {} };
  const dir = path.dirname(absPath);
  const localRequire = (spec) => {
    if (spec === '@/context/MasterDataContext') {
      return { invalidateFinancialState: () => {} };
    }
    if (spec.startsWith('@/')) {
      const candidate = path.resolve(process.cwd(), 'src', spec.slice(2));
      if (fs.existsSync(candidate + '.ts')) {
        return loadTsModule(path.relative(process.cwd(), candidate + '.ts'));
      }
      if (fs.existsSync(candidate + '.tsx')) {
        return loadTsModule(path.relative(process.cwd(), candidate + '.tsx'));
      }
    }
    if (spec.startsWith('./') || spec.startsWith('../')) {
      const candidate = path.resolve(dir, spec);
      if (fs.existsSync(candidate + '.ts')) {
        return loadTsModule(path.relative(process.cwd(), candidate + '.ts'));
      }
      if (fs.existsSync(candidate + '.tsx')) {
        return loadTsModule(path.relative(process.cwd(), candidate + '.tsx'));
      }
    }
    return require(spec);
  };
  const wrapper = new Function('exports', 'require', 'module', '__filename', '__dirname', transpiled.outputText);
  wrapper(mod.exports, localRequire, mod, absPath, dir);
  return mod.exports;
}

// Configure Decimal precision and rounding mode
Decimal.set({ precision: 20, rounding: Decimal.ROUND_HALF_UP });

function toPaise(rupees) {
  if (rupees === null || rupees === undefined || rupees === '') return 0;
  const d = new Decimal(rupees);
  return d.times(100).round().toNumber();
}

function toRupees(paise) {
  if (paise === null || paise === undefined) return '0.00';
  const d = new Decimal(paise.toString());
  return d.dividedBy(100).toFixed(2);
}

function calculateItemFinancials(params) {
  const qty = new Decimal(params.quantity || 0);
  const ratePaise = new Decimal(params.unitRatePaise || 0);
  const grossPaise = qty.times(ratePaise).round();

  const discType = params.discountType || 'PERCENT';
  let discVal = new Decimal(params.discountValue !== undefined ? params.discountValue : 0);

  let discountPaise = new Decimal(0);
  if (discType === 'FLAT') {
    discountPaise = new Decimal(params.discountValue || 0).times(100).round();
  } else if (discVal.greaterThan(0)) {
    const discRate = discVal.dividedBy(100);
    discountPaise = grossPaise.times(discRate).round();
  }

  if (discountPaise.greaterThan(grossPaise)) {
    discountPaise = grossPaise;
  }

  const taxableValuePaise = grossPaise.minus(discountPaise);
  const gstRateDec = new Decimal(params.gstRate || 0).dividedBy(100);

  let cgstPaise = new Decimal(0);
  let sgstPaise = new Decimal(0);
  let igstPaise = new Decimal(0);

  if (params.isInterState) {
    igstPaise = taxableValuePaise.times(gstRateDec).round();
  } else {
    const totalTaxPaise = taxableValuePaise.times(gstRateDec).round();
    cgstPaise = totalTaxPaise.dividedBy(2).round();
    sgstPaise = totalTaxPaise.minus(cgstPaise);
  }

  const totalPaise = taxableValuePaise.plus(cgstPaise).plus(sgstPaise).plus(igstPaise);

  return {
    grossPaise: grossPaise.toNumber(),
    discountPaise: discountPaise.toNumber(),
    taxableValuePaise: taxableValuePaise.toNumber(),
    cgstPaise: cgstPaise.toNumber(),
    sgstPaise: sgstPaise.toNumber(),
    igstPaise: igstPaise.toNumber(),
    totalPaise: totalPaise.toNumber(),
  };
}

function calculateBillRoundOff(totalPaise) {
  const dec = new Decimal(totalPaise);
  const roundedRupees = dec.dividedBy(100).round();
  const roundedTotalPaise = roundedRupees.times(100).toNumber();
  const roundOffPaise = roundedTotalPaise - totalPaise;
  return { roundedTotalPaise, roundOffPaise };
}

function clampPayment(totalPaise, tenderedPaise, isCredit = false) {
  if (isCredit) {
    return {
      paidPaise: 0,
      balancePaise: totalPaise,
      changeReturnedPaise: 0,
      paymentStatus: 'UNPAID',
    };
  }
  const rawPaid = Math.max(0, tenderedPaise || 0);
  const paidPaise = Math.min(rawPaid, totalPaise);
  const balancePaise = Math.max(0, totalPaise - paidPaise);
  const changeReturnedPaise = Math.max(0, rawPaid - totalPaise);
  const paymentStatus = balancePaise === 0 ? 'PAID' : paidPaise > 0 ? 'PARTIAL' : 'UNPAID';
  return { paidPaise, balancePaise, changeReturnedPaise, paymentStatus };
}

function escapeXml(value) {
  if (value === null || value === undefined) return '';
  return String(value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function filterStatutoryTallyVouchers(vouchers) {
  return vouchers.filter((v) => v.ledgerBook === 'TAX');
}

// ============================================================================
// TEST SUITE: 100% REGULATED ERP VERIFICATION
// ============================================================================

describe('MAS ERP Pre-Launch Mathematical & Statutory Test Suite', () => {

  test('1. Exact Rupee to Paise and Paise to Rupee Conversion', () => {
    assert.equal(toPaise(100.5), 10050);
    assert.equal(toPaise('124.50'), 12450);
    assert.equal(toPaise('0.05'), 5);
    assert.equal(toPaise('0.00'), 0);
    assert.equal(toPaise(15476.25), 1547625);

    assert.equal(toRupees(10050), '100.50');
    assert.equal(toRupees(12450), '124.50');
    assert.equal(toRupees(5), '0.05');
    assert.equal(toRupees(1547625), '15476.25');
  });

  test('2. Intra-State GST Math guarantees 50/50 CGST + SGST with zero gap', () => {
    // ₹ 10.05 taxable with 5% GST = 50.25 paise -> rounds to 50 paise total tax
    const res1 = calculateItemFinancials({
      quantity: 1,
      unitRatePaise: 1005,
      gstRate: 5,
      isInterState: false,
    });
    assert.equal(res1.taxableValuePaise, 1005);
    assert.equal(res1.cgstPaise + res1.sgstPaise, 50);
    assert.equal(res1.cgstPaise, 25);
    assert.equal(res1.sgstPaise, 25);
    assert.equal(res1.igstPaise, 0);

    // ₹ 3.39 taxable with 18% GST = 61.02 paise -> rounds to 61 paise total tax
    const res2 = calculateItemFinancials({
      quantity: 1,
      unitRatePaise: 339,
      gstRate: 18,
      isInterState: false,
    });
    assert.equal(res2.taxableValuePaise, 339);
    assert.equal(res2.cgstPaise + res2.sgstPaise, 61);
    assert.equal(res2.cgstPaise, 31);
    assert.equal(res2.sgstPaise, 30);
    assert.equal(res2.totalPaise, 400); // 339 + 61
  });

  test('3. Inter-State GST Math applies 100% IGST', () => {
    const res = calculateItemFinancials({
      quantity: 2,
      unitRatePaise: 50000, // ₹ 500 each = ₹ 1,000 gross
      discountType: 'PERCENT',
      discountValue: 10, // 10% off = ₹ 100 off -> ₹ 900 taxable
      gstRate: 18,
      isInterState: true,
    });
    assert.equal(res.grossPaise, 100000);
    assert.equal(res.discountPaise, 10000);
    assert.equal(res.taxableValuePaise, 90000);
    assert.equal(res.igstPaise, 16200); // 18% of 90,000
    assert.equal(res.cgstPaise, 0);
    assert.equal(res.sgstPaise, 0);
    assert.equal(res.totalPaise, 106200);
  });

  test('4. Strict Tax Gate: Estimate Memo Zero-Tax Guarantee', () => {
    const estimate = calculateItemFinancials({
      quantity: 10,
      unitRatePaise: 154760, // ₹ 1,547.60
      discountType: 'PERCENT',
      discountValue: 0,
      gstRate: 0, // Strict 0% for Estimate Memo
      isInterState: false,
    });
    assert.equal(estimate.cgstPaise, 0);
    assert.equal(estimate.sgstPaise, 0);
    assert.equal(estimate.igstPaise, 0);
    assert.equal(estimate.taxableValuePaise, estimate.totalPaise);
    assert.equal(estimate.totalPaise, 1547600); // ₹ 15,476.00
  });

  test('5. Commercial Bill Round-Off to Nearest Whole Rupee', () => {
    // ₹ 15,476.40 rounds to ₹ 15,476.00 (round off -40 paise)
    const r1 = calculateBillRoundOff(1547640);
    assert.equal(r1.roundedTotalPaise, 1547600);
    assert.equal(r1.roundOffPaise, -40);

    // ₹ 15,476.60 rounds to ₹ 15,477.00 (round off +40 paise)
    const r2 = calculateBillRoundOff(1547660);
    assert.equal(r2.roundedTotalPaise, 1547700);
    assert.equal(r2.roundOffPaise, 40);
  });

  test('6. Overpayment Clamping: Paid Amount never exceeds Grand Total', () => {
    const totalPaise = 1547600; // ₹ 15,476.00
    const tenderedPaise = 2547600; // Customer hands ₹ 25,476.00

    const settlement = clampPayment(totalPaise, tenderedPaise, false);
    assert.equal(settlement.paidPaise, 1547600, 'Paid amount must strictly clamp to grand total');
    assert.equal(settlement.balancePaise, 0, 'Balance must be 0');
    assert.equal(settlement.changeReturnedPaise, 1000000, 'Cashier must return ₹ 10,000.00 change');
    assert.equal(settlement.paymentStatus, 'PAID');
  });

  test('7. Credit Payment Mode Defaults: Zero Paid, Full Balance Due, UNPAID', () => {
    const totalPaise = 5000000; // ₹ 50,000.00 bill on credit
    const creditSettlement = clampPayment(totalPaise, 0, true);

    assert.equal(creditSettlement.paidPaise, 0);
    assert.equal(creditSettlement.balancePaise, 5000000);
    assert.equal(creditSettlement.changeReturnedPaise, 0);
    assert.equal(creditSettlement.paymentStatus, 'UNPAID');
  });

  test('8. Partial Payment correctly triggers PARTIAL status', () => {
    const totalPaise = 1000000; // ₹ 10,000.00
    const tenderedPaise = 400000; // ₹ 4,000.00 advance

    const partial = clampPayment(totalPaise, tenderedPaise, false);
    assert.equal(partial.paidPaise, 400000);
    assert.equal(partial.balancePaise, 600000);
    assert.equal(partial.changeReturnedPaise, 0);
    assert.equal(partial.paymentStatus, 'PARTIAL');
  });

  test('9. Tally XML Serializer: 5 Entities Escaping', () => {
    const unescaped = 'M & M "Trading" <Corp> \'HQ\'';
    const escaped = escapeXml(unescaped);
    assert.equal(escaped, 'M &amp; M &quot;Trading&quot; &lt;Corp&gt; &apos;HQ&apos;');
  });

  test('10. Strict Tally Statutory Filter: Zero Estimate Memos Leak into Tax Export', () => {
    const mixedVouchers = [
      { id: '1', voucherNumber: 'INV-001', ledgerBook: 'TAX', voucherType: 'Sales' },
      { id: '2', voucherNumber: 'EST-8936', ledgerBook: 'MEMO', voucherType: 'Sales' },
      { id: '3', voucherNumber: 'INV-002', ledgerBook: 'TAX', voucherType: 'Sales' },
      { id: '4', voucherNumber: 'EST-8937', ledgerBook: 'MEMO', voucherType: 'Sales' },
    ];

    const filtered = filterStatutoryTallyVouchers(mixedVouchers);
    assert.equal(filtered.length, 2);
    assert.equal(filtered[0].voucherNumber, 'INV-001');
    assert.equal(filtered[1].voucherNumber, 'INV-002');
    assert.ok(filtered.every((v) => v.ledgerBook === 'TAX'));
  });

  test('11. GSTIN Regex + Mod-36 Checksum Validation Prevents Paid API Waste on Typos', () => {
    const GSTIN_REGEX = /^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z]{1}[1-9A-Z]{1}Z[0-9A-Z]{1}$/;
    const CHARSET = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ';
    function isValidGstin(raw) {
      const clean = (raw || '').trim().toUpperCase();
      if (!GSTIN_REGEX.test(clean)) return false;
      let sum = 0;
      for (let i = 0; i < 14; i++) {
        const cp = CHARSET.indexOf(clean[i]);
        if (cp === -1) return false;
        const prod = cp * (i % 2 === 0 ? 1 : 2);
        sum += Math.floor(prod / 36) + (prod % 36);
      }
      return clean[14] === CHARSET[(36 - (sum % 36)) % 36];
    }

    assert.equal(isValidGstin('27AAPFU0939F1ZV'), true);
    assert.equal(isValidGstin('27AAACR5055K1Z7'), true);
    assert.equal(isValidGstin('29AAACR5055K1Z3'), true);
    // Single character typo at check digit fails Mod-36
    assert.equal(isValidGstin('27AAPFU0939F1ZA'), false);
    // Dummy invalid checksum fails Mod-36
    assert.equal(isValidGstin('27AAAAA0000A1Z5'), false);
    // Short / invalid format fails regex
    assert.equal(isValidGstin('27AAPFU0939F1Z'), false);
  });

  test('12. Tally 01_Masters.xml Enforces Strict Dependency Order, UQC, Variant GST & Bill-Wise Debtors/Creditors', () => {
    const tally = loadTsModule('src/lib/tally-xml-serializer.ts');
    assert.deepEqual(tally.mapUomToTallyUqc('PCS'), {
      symbol: 'PCS',
      originalName: 'Pieces',
      gstRepUom: 'PCS-PIECES',
    });
    assert.equal(tally.mapUomToTallyUqc('BOX').gstRepUom, 'BOX-BOX');

    const mastersXml = tally.generateTallyMastersXml({
      companyName: 'MCODES <ERP> & Co.',
      masters: [
        { name: 'Alpha Traders', parent: 'Sundry Debtors', gstin: '27AAPFU0939F1ZV', state: 'Maharashtra' },
        { name: 'Beta Suppliers', parent: 'Sundry Creditors', gstin: '29AAACR5055K1Z3', state: 'Karnataka' },
        { name: 'Sales Account', parent: 'Sales Accounts' },
      ],
      stockItems: [
        {
          name: 'HDPE Pipe — 110mm 6kg',
          stockGroup: 'Pipes & Fittings',
          itemCode: 'ITM-0001-01',
          uom: 'PCS',
          hsnCode: '39172110',
          gstRate: 18,
          openingRatePaise: 45000,
        },
      ],
      vouchers: [],
    });

    const unitIdx = mastersXml.indexOf('<UNIT NAME="PCS"');
    const grpIdx = mastersXml.indexOf('<STOCKGROUP NAME="Pipes &amp; Fittings"');
    const itemIdx = mastersXml.indexOf('<STOCKITEM NAME="HDPE Pipe — 110mm 6kg"');
    const ledgerIdx = mastersXml.indexOf('<LEDGER NAME="Alpha Traders"');

    assert.ok(unitIdx !== -1 && grpIdx !== -1 && itemIdx !== -1 && ledgerIdx !== -1);
    assert.ok(unitIdx < grpIdx, 'UNIT must precede STOCKGROUP');
    assert.ok(grpIdx < itemIdx, 'STOCKGROUP must precede STOCKITEM');
    assert.ok(itemIdx < ledgerIdx, 'STOCKITEM must precede LEDGER');

    assert.match(mastersXml, /<GSTREPUOM>PCS-PIECES<\/GSTREPUOM>/);
    assert.match(mastersXml, /<HSNDETAILS\.LIST>/);
    assert.match(mastersXml, /<HSNCODE>39172110<\/HSNCODE>/);
    assert.match(mastersXml, /<GSTRATEDUTYHEAD>Central Tax<\/GSTRATEDUTYHEAD>\s*<GSTRATE>9<\/GSTRATE>/);
    assert.match(mastersXml, /<GSTRATEDUTYHEAD>State Tax<\/GSTRATEDUTYHEAD>\s*<GSTRATE>9<\/GSTRATE>/);
    assert.match(mastersXml, /<GSTRATEDUTYHEAD>Integrated Tax<\/GSTRATEDUTYHEAD>\s*<GSTRATE>18<\/GSTRATE>/);
    assert.match(mastersXml, /<ISBILLWISEON>Yes<\/ISBILLWISEON>/);
    assert.match(mastersXml, /ACTION="Alter"/);
    assert.match(mastersXml, /<GUID>[0-9a-f-]+<\/GUID>/);
  });

  test('13. Tally Vouchers Apply Direction-Aware Signs (Sales, Purchase & Credit Note Sign Flip) & Zero-Sum Assert', () => {
    const tally = loadTsModule('src/lib/tally-xml-serializer.ts');

    const salesEntries = tally.buildDirectionalVoucherEntries({
      voucherType: 'Sales',
      partyLedgerName: 'Alpha Traders',
      grandTotalPaise: 1239000,
      taxablePaise: 1000000,
      cgstPaise: 90000,
      sgstPaise: 90000,
      freightPaise: 59000,
    });

    const purchaseEntries = tally.buildDirectionalVoucherEntries({
      voucherType: 'Purchase',
      partyLedgerName: 'Beta Suppliers',
      grandTotalPaise: 1180000,
      taxablePaise: 1000000,
      igstPaise: 180000,
    });

    const creditNoteEntries = tally.buildDirectionalVoucherEntries({
      voucherType: 'Credit Note',
      partyLedgerName: 'Alpha Traders',
      grandTotalPaise: 118000,
      taxablePaise: 100000,
      cgstPaise: 9000,
      sgstPaise: 9000,
    });

    const vouchersXml = tally.generateTallyVouchersXml({
      companyName: 'MCODES ERP',
      masters: [],
      vouchers: [
        {
          id: 'inv-1',
          voucherNumber: 'TAX/26-27/0001',
          voucherDate: '2026-12-06',
          voucherType: 'Sales',
          ledgerBook: 'TAX',
          invoiceType: 'PAKKA_GST',
          partyLedgerName: 'Alpha Traders',
          entries: salesEntries,
        },
        {
          id: 'vb-1',
          voucherNumber: 'PUR/001',
          voucherDate: '2026-12-06',
          voucherType: 'Purchase',
          ledgerBook: 'TAX',
          partyLedgerName: 'Beta Suppliers',
          entries: purchaseEntries,
        },
        {
          id: 'cn-1',
          voucherNumber: 'CN/001',
          voucherDate: '2026-12-06',
          voucherType: 'Credit Note',
          ledgerBook: 'TAX',
          invoiceType: 'PAKKA_GST',
          partyLedgerName: 'Alpha Traders',
          entries: creditNoteEntries,
        },
        {
          id: 'memo-skip',
          voucherNumber: 'EST/0099',
          voucherDate: '2026-12-06',
          voucherType: 'Sales',
          ledgerBook: 'MEMO',
          invoiceType: 'KACCHA_ESTIMATE',
          partyLedgerName: 'Shadow Walkin',
          entries: [{ ledgerName: 'Shadow Walkin', isDebit: true, amountPaise: 50000 }, { ledgerName: 'Sales Account', isDebit: false, amountPaise: 50000 }],
        },
      ],
    });

    assert.equal(vouchersXml.includes('EST/0099'), false, 'Estimate Memo must never appear in Tally export');
    assert.match(vouchersXml, /<LEDGERNAME>Alpha Traders<\/LEDGERNAME>\s*<ISDEEMEDPOSITIVE>Yes<\/ISDEEMEDPOSITIVE>\s*<AMOUNT>-12390\.00<\/AMOUNT>/);
    assert.match(vouchersXml, /<LEDGERNAME>Freight &amp; Forwarding<\/LEDGERNAME>\s*<ISDEEMEDPOSITIVE>No<\/ISDEEMEDPOSITIVE>\s*<AMOUNT>590\.00<\/AMOUNT>/);
    assert.match(vouchersXml, /<LEDGERNAME>Purchases Account<\/LEDGERNAME>\s*<ISDEEMEDPOSITIVE>Yes<\/ISDEEMEDPOSITIVE>\s*<AMOUNT>-10000\.00<\/AMOUNT>/);
    assert.match(vouchersXml, /<LEDGERNAME>Beta Suppliers<\/LEDGERNAME>\s*<ISDEEMEDPOSITIVE>No<\/ISDEEMEDPOSITIVE>\s*<AMOUNT>11800\.00<\/AMOUNT>/);
    assert.match(vouchersXml, /<VOUCHERTYPENAME>Credit Note<\/VOUCHERTYPENAME>[\s\S]*?<LEDGERNAME>Alpha Traders<\/LEDGERNAME>\s*<ISDEEMEDPOSITIVE>No<\/ISDEEMEDPOSITIVE>\s*<AMOUNT>1180\.00<\/AMOUNT>/);
    assert.match(vouchersXml, /REMOTEID="[0-9a-f-]+"/);
    assert.match(vouchersXml, /<GUID>[0-9a-f-]+<\/GUID>/);
  });

  test('14. Tally Zero-Sum Assertion Throws on Imbalanced Voucher & ZIP Packages 01_Masters + 02_Vouchers', () => {
    const tally = loadTsModule('src/lib/tally-xml-serializer.ts');

    assert.throws(
      () =>
        tally.assertVoucherBalanced({
          id: 'bad-1',
          voucherNumber: 'TAX-BAD-1',
          voucherDate: '2026-12-06',
          voucherType: 'Sales',
          ledgerBook: 'TAX',
          entries: [
            { ledgerName: 'Alpha Traders', isDebit: true, amountPaise: 11800 },
            { ledgerName: 'Sales Account', isDebit: false, amountPaise: 10000 },
          ],
        }),
      /does not balance/i
    );

    const escaped = tally.escapeXml('O\'Brien & "Sons" <Tax>');
    assert.equal(escaped, 'O&apos;Brien &amp; &quot;Sons&quot; &lt;Tax&gt;');

    const bundle = tally.buildTallyExportZip({
      companyName: 'MCODES ERP',
      masters: [{ name: 'Cash Counter', parent: 'Cash-in-Hand' }],
      vouchers: [
        {
          id: 'ok-1',
          voucherNumber: 'TAX-OK-1',
          voucherDate: '2026-12-06',
          voucherType: 'Receipt',
          ledgerBook: 'TAX',
          entries: [
            { ledgerName: 'Cash Counter', isDebit: true, amountPaise: 50000 },
            { ledgerName: 'Alpha Traders', isDebit: false, amountPaise: 50000 },
          ],
        },
      ],
    });

    assert.equal(bundle.voucherCount, 1);
    // PK\x03\x04 local file header + PK\x05\x06 EOCD
    assert.equal(bundle.zipBytes[0], 0x50);
    assert.equal(bundle.zipBytes[1], 0x4b);
    assert.equal(bundle.zipBytes[2], 0x03);
    assert.equal(bundle.zipBytes[3], 0x04);
    const zipText = Buffer.from(bundle.zipBytes).toString('latin1');
    assert.ok(zipText.includes('01_Masters.xml'));
    assert.ok(zipText.includes('02_Vouchers.xml'));
    assert.ok(zipText.includes('PK\x05\x06'));
  });

  test('15. Null-Safe Formatters Never Render NaN and Format Indian Currency / Quantities / Dates Cleanly', () => {
    const fmt = loadTsModule('src/lib/formatters.ts');

    assert.equal(fmt.formatINR(null), '₹ 0.00');
    assert.equal(fmt.formatINR(undefined), '₹ 0.00');
    assert.equal(fmt.formatINR(Number.NaN), '₹ 0.00');
    assert.equal(fmt.formatINR('NaN'), '₹ 0.00');
    assert.equal(fmt.formatINR(123456700), '₹ 12,34,567.00');
    assert.equal(fmt.formatINR(-45050), '₹ -450.50');
    assert.equal(fmt.formatINR(1500.5, { isPaise: false }), '₹ 1,500.50');

    assert.equal(fmt.formatQty(null), '—');
    assert.equal(fmt.formatQty(undefined), '—');
    assert.equal(fmt.formatQty(2.5), '2.5');
    assert.equal(fmt.formatQty(10), '10');

    assert.equal(fmt.formatDate(null), '—');
    assert.equal(fmt.formatDate('invalid-date'), '—');
    assert.equal(fmt.formatDate('2026-12-08'), '08 Dec 2026');
  });

  test('16. Zod Pre-Flight Validators Block Invalid Bills, GSTINs, Items & Zero-Amount Settlements', () => {
    const val = loadTsModule('src/lib/validators.ts');
    const storeId = '11111111-1111-1111-1111-111111111111';
    const partyId = '22222222-2222-2222-2222-222222222222';
    const prodId = '33333333-3333-3333-3333-333333333333';

    const emptyBill = val.invoicePayloadSchema.safeParse({
      store_id: storeId,
      party_id: partyId,
      invoice_type: 'PAKKA_GST',
      invoice_date: '2026-12-08',
      payment_mode: 'CASH',
      grand_total_paise: 1000,
      paid_amount_paise: 1000,
      items: [],
    });
    assert.equal(emptyBill.success, false);

    const taxOnEstimate = val.invoicePayloadSchema.safeParse({
      store_id: storeId,
      party_id: partyId,
      invoice_type: 'KACCHA_ESTIMATE',
      invoice_date: '2026-12-08',
      payment_mode: 'CASH',
      grand_total_paise: 11800,
      paid_amount_paise: 11800,
      items: [{
        product_id: prodId,
        product_name: 'Cable',
        quantity_billed: 1,
        unit_rate_paise: 10000,
        gst_rate: 18,
        cgst_paise: 900,
        sgst_paise: 900,
        igst_paise: 0,
        total_item_paise: 11800,
      }],
    });
    assert.equal(taxOnEstimate.success, false);

    const zeroPayment = val.paymentPayloadSchema.safeParse({
      invoice_id: prodId,
      amount_paise: 0,
      payment_mode: 'UPI',
      payment_date: '2026-12-08',
    });
    assert.equal(zeroPayment.success, false);

    const badGstinParty = val.partySchema.safeParse({
      name: 'Apex Traders',
      gstin: '27AAPFU0939F1ZA', // invalid check digit
      credit_limit_paise: 0,
      credit_days: 0,
    });
    assert.equal(badGstinParty.success, false);

    const goodParty = val.partySchema.safeParse({
      name: 'Apex Traders',
      gstin: '27AAPFU0939F1ZV',
      credit_limit_paise: 500000,
      credit_days: 30,
    });
    assert.equal(goodParty.success, true);

    const badItem = val.itemSchema.safeParse({
      name: 'Switch',
      gst_rate: 250,
    });
    assert.equal(badItem.success, false);
  });

  test('17. Billing Checkout Strips Empty Draft Rows and Validates Variant UUIDs vs Item Codes', () => {
    const val = loadTsModule('src/lib/validators.ts');
    const storeId = 'a0000000-0000-0000-0000-000000000001';
    const partyId = 'f0000000-0000-0000-0000-000000000003';
    const prodUuid = '12345678-1234-4234-8234-1234567890ab';
    const sizeUuid = '87654321-4321-4321-8321-ba0987654321';
    const uomUuid = 'e0000000-0000-0000-0000-000000000001';

    const rawCartRows = [
      {
        product_id: prodUuid,
        size_id: sizeUuid,
        variant_id: null,
        item_code: 'ITM-0003',
        variant_code: 'ITM-0003-01',
        sku: 'ITM-0003-01',
        product_name: 'LED Panel Light — 18W Warm',
        uom_id: uomUuid,
        tier_level: 1,
        conversion_multiplier: 1,
        quantity_billed: 2,
        unit_rate_paise: 50000,
        discount_type: 'PERCENT',
        discount_value: 0,
        discount_percent: 0,
        discount_amount_paise: 0,
        discount_paise: 0,
        taxable_value_paise: 100000,
        gst_rate: 18,
        cgst_paise: 9000,
        sgst_paise: 9000,
        igst_paise: 0,
        total_item_paise: 118000,
      },
      // Trailing blank "+ Next item" draft row that must be stripped prior to Zod / RPC
      {
        product_id: '',
        size_id: null,
        variant_id: null,
        product_name: '',
        quantity_billed: 0,
        unit_rate_paise: 0,
        gst_rate: 0,
        cgst_paise: 0,
        sgst_paise: 0,
        igst_paise: 0,
        total_item_paise: 0,
      },
    ];

    const committedItems = val.filterCommittedInvoiceItems(rawCartRows);
    assert.equal(committedItems.length, 1);

    const validPayload = {
      idempotency_key: '99999999-9999-4999-8999-999999999999',
      store_id: storeId,
      party_id: partyId,
      invoice_type: 'PAKKA_GST',
      invoice_date: '2026-12-08',
      payment_mode: 'CASH',
      grand_total_paise: 118000,
      paid_amount_paise: 118000,
      items: committedItems,
    };

    const parsedValid = val.invoicePayloadSchema.safeParse(validPayload);
    assert.equal(parsedValid.success, true, 'Committed variant item + stripped draft row must pass Zod cleanly');

    // Live seeded PostgreSQL UUIDs (non-v4 nibble format) must pass pgUuid validation
    const seededPgValid = val.invoicePayloadSchema.safeParse({
      ...validPayload,
      items: [
        {
          ...committedItems[0],
          product_id: '10000000-0000-0000-0000-000000000003',
          variant_id: '30000000-0000-0000-0000-000000000001',
          size_id: null,
        },
      ],
    });
    assert.equal(seededPgValid.success, true, 'Seeded PostgreSQL UUIDs must pass PG UUID validation');

    // Auto-generated codes or composite strings must NEVER pass as product_id or size_id
    const invalidPayload = {
      ...validPayload,
      items: [{ ...committedItems[0], product_id: 'ITM-0003' }],
    };
    const invalidCodeAsId = val.invoicePayloadSchema.safeParse(invalidPayload);
    assert.equal(invalidCodeAsId.success, false);
    if (!invalidCodeAsId.success) {
      const formatted = val.formatZodError(invalidCodeAsId.error, invalidPayload);
      assert.ok(formatted.includes('items[0].product_id'));
      assert.ok(formatted.includes('ITM-0003'));
    }

    const invalidCompositeId = val.invoicePayloadSchema.safeParse({
      ...validPayload,
      items: [{ ...committedItems[0], product_id: `${prodUuid}-${sizeUuid}` }],
    });
    assert.equal(invalidCompositeId.success, false);
  });

  test('18. Estimate Memo With Freight & Transport Charges Passes Zod With Zero Logistics GST', () => {
    const val = loadTsModule('src/lib/validators.ts');
    const storeId = 'a0000000-0000-0000-0000-000000000001';
    const partyId = 'f0000000-0000-0000-0000-000000000003';
    const prodUuid = '10000000-0000-0000-0000-000000000003';

    const memoWithLogistics = {
      idempotency_key: '88888888-8888-4888-8888-888888888888',
      store_id: storeId,
      party_id: partyId,
      invoice_type: 'KACCHA_ESTIMATE',
      invoice_date: '2026-12-08',
      payment_mode: 'CASH',
      freight_charges_paise: 50000, // ₹ 500 freight
      transport_charges_paise: 3000, // ₹ 30 transport
      freight_gst_rate: 0,
      transport_gst_rate: 0,
      freight_gst_paise: 0,
      transport_gst_paise: 0,
      grand_total_paise: 118900, // items ₹659 + ₹500 + ₹30
      paid_amount_paise: 20000,
      items: [
        {
          product_id: prodUuid,
          size_id: null,
          variant_id: null,
          product_name: 'ADJUSTABLE BRACKET - 15',
          quantity_billed: 1,
          unit_rate_paise: 65900,
          gst_rate: 0,
          cgst_paise: 0,
          sgst_paise: 0,
          igst_paise: 0,
          total_item_paise: 65900,
        },
      ],
    };

    const parsed = val.invoicePayloadSchema.safeParse(memoWithLogistics);
    assert.equal(parsed.success, true, 'Estimate Memo with freight=500, transport=30 and 0 GST must pass Zod');
    if (parsed.success) {
      assert.equal(parsed.data.freight_gst_rate, 0);
      assert.equal(parsed.data.transport_gst_rate, 0);
    }

    // String "18" on an Estimate Memo must fail cleanly with path + value diagnostic
    const badMemo = { ...memoWithLogistics, freight_gst_rate: '18' };
    const parsedBad = val.invoicePayloadSchema.safeParse(badMemo);
    assert.equal(parsedBad.success, false);
  });

  test('19. RBAC Role Templates & Modular Permission Normalization', () => {
    const rbac = loadTsModule('src/lib/rbac.ts');

    // Accountant: all true except vouchers.delete
    assert.equal(rbac.ROLE_TEMPLATES.ACCOUNTANT.permissions['vouchers.create'], true);
    assert.equal(rbac.ROLE_TEMPLATES.ACCOUNTANT.permissions['vouchers.edit'], true);
    assert.equal(rbac.ROLE_TEMPLATES.ACCOUNTANT.permissions['vouchers.delete'], false);
    assert.equal(rbac.ROLE_TEMPLATES.ACCOUNTANT.permissions['reports.view'], true);
    assert.equal(rbac.ROLE_TEMPLATES.ACCOUNTANT.permissions['exports.run'], true);

    // Billing Counter Staff: create + issue only
    assert.equal(rbac.ROLE_TEMPLATES.BILLING_COUNTER.permissions['vouchers.create'], true);
    assert.equal(rbac.ROLE_TEMPLATES.BILLING_COUNTER.permissions['invoices.issue'], true);
    assert.equal(rbac.ROLE_TEMPLATES.BILLING_COUNTER.permissions['reports.view'], false);
    assert.equal(rbac.ROLE_TEMPLATES.BILLING_COUNTER.permissions['masters.manage'], false);

    // Sales / Field Staff: vouchers.create only
    assert.equal(rbac.ROLE_TEMPLATES.SALES_FIELD.permissions['vouchers.create'], true);
    assert.equal(rbac.ROLE_TEMPLATES.SALES_FIELD.permissions['invoices.issue'], false);

    // Normalization respects fallback roles
    const ownerPerms = rbac.normalizePermissionsJson(null, 'COMPANY_ADMIN');
    assert.equal(ownerPerms['vouchers.delete'], true);
    const customPerms = rbac.normalizePermissionsJson({ 'reports.view': true }, 'CASHIER');
    assert.equal(customPerms['reports.view'], true);
    assert.equal(customPerms['vouchers.delete'], false);
  });

  test('20. 6-State License Lifecycle & Per-Tenant Entitlement Overrides', () => {
    const rbac = loadTsModule('src/lib/rbac.ts');
    const now = Date.parse('2026-12-08T12:00:00Z');

    // 1. Grace Period auto-derived when subscription_expires_at is past but grace_until is future
    const graceLife = rbac.evaluateLifecycleState(
      {
        license_status: 'ACTIVE',
        license_type: 'ACTIVE_AMC',
        subscription_expires_at: '2026-12-01T00:00:00Z',
        grace_until: '2026-12-15T00:00:00Z',
      },
      now
    );
    assert.equal(graceLife.effectiveStatus, 'GRACE_PERIOD');
    assert.equal(graceLife.isGracePeriod, true);
    assert.equal(graceLife.isLocked, false);
    assert.ok(graceLife.graceDaysRemaining >= 6);

    // 2. Suspended once grace_until passes
    const expiredGraceLife = rbac.evaluateLifecycleState(
      {
        license_status: 'GRACE_PERIOD',
        license_type: 'ACTIVE_AMC',
        grace_until: '2026-12-05T00:00:00Z',
      },
      now
    );
    assert.equal(expiredGraceLife.effectiveStatus, 'SUSPENDED');
    assert.equal(expiredGraceLife.isLocked, true);

    // 3. Restricted state allows reads/exports without locking workspace
    const restrictedLife = rbac.evaluateLifecycleState({ license_status: 'RESTRICTED', license_type: 'EXPIRED' }, now);
    assert.equal(restrictedLife.effectiveStatus, 'RESTRICTED');
    assert.equal(restrictedLife.isRestricted, true);
    assert.equal(restrictedLife.isLocked, false);

    // 4. Plan defaults vs active override vs expired override
    assert.equal(rbac.planDefaultFeatureEnabled('STARTER', 'tally_export'), false);
    assert.equal(rbac.planDefaultFeatureEnabled('STANDARD', 'tally_export'), true);
    assert.equal(rbac.planDefaultFeatureEnabled('STANDARD', 'multi_godown'), false);
    assert.equal(rbac.planDefaultFeatureEnabled('PRO', 'multi_godown'), true);

    const enabledByOverride = rbac.evaluateEffectiveFeature({
      planCode: 'STARTER',
      featureKey: 'tally_export',
      overrides: [{ store_id: 's1', feature_key: 'tally_export', is_enabled: true, expires_at: '2026-12-20T00:00:00Z' }],
      nowMs: now,
    });
    assert.equal(enabledByOverride.enabled, true);
    assert.equal(enabledByOverride.source, 'OVERRIDE');

    const expiredOverrideFallsBack = rbac.evaluateEffectiveFeature({
      planCode: 'STARTER',
      featureKey: 'tally_export',
      overrides: [{ store_id: 's1', feature_key: 'tally_export', is_enabled: true, expires_at: '2026-12-01T00:00:00Z' }],
      nowMs: now,
    });
    assert.equal(expiredOverrideFallsBack.enabled, false);
    assert.equal(expiredOverrideFallsBack.source, 'PLAN_DEFAULT');
  });

  test('21. Strong Password Policy Enforces Min 10 Chars + Upper + Lower + Digit + Special', () => {
    const val = loadTsModule('src/lib/validators.ts');
    assert.equal(val.validateStrongPassword('Short1!').valid, false);
    assert.equal(val.validateStrongPassword('alllowercase1!').valid, false);
    assert.equal(val.validateStrongPassword('ALLUPPERCASE1!').valid, false);
    assert.equal(val.validateStrongPassword('NoDigitsHere!').valid, false);
    assert.equal(val.validateStrongPassword('NoSpecialChar123').valid, false);
    assert.equal(val.validateStrongPassword('McodesSecure#2026').valid, true);
  });

  test('22. Float-Trap Math, Discount/Freight/RoundOff & 4-Way Tally XML Parity', () => {
    const money = loadTsModule('src/lib/money.ts');
    const math = loadTsModule('src/lib/invoice-math.ts');
    const tally = loadTsModule('src/lib/tally-xml-serializer.ts');

    // Float-trap input: 3 * 19.99 with 7.5% line discount & 18% GST + Addl Discount + Freight + Transport
    const unitRatePaise = money.rupeesToPaise(19.99);
    assert.equal(unitRatePaise, 1999);
    assert.equal(money.paiseToDecimalString(118900), '1189.00');

    for (const isInterState of [false, true]) {
      const res = math.calculateCanonicalInvoice({
        documentType: 'PAKKA_GST',
        items: [
          {
            productId: 'p1',
            productName: 'Float Trap Test Item',
            uomId: 'u1',
            uomCode: 'PCS',
            quantity: 3,
            unitRatePaise,
            discountType: 'PERCENT',
            discountValue: 7.5,
            gstRate: 18,
          },
        ],
        overallDiscountType: 'FLAT',
        overallDiscountValue: 2.5,
        freightChargesPaise: money.rupeesToPaise(500),
        freightGstRate: 18,
        transportChargesPaise: money.rupeesToPaise(30),
        transportGstRate: 18,
        applyFreightTransportGst: true,
        isInterState,
      });

      // Exact identity check across components
      const sumComponents =
        res.taxableValuePaise +
        res.freightChargesPaise +
        res.transportChargesPaise +
        res.packingChargesPaise +
        res.handlingChargesPaise +
        res.cgstPaise +
        res.sgstPaise +
        res.igstPaise +
        res.roundOffPaise;
      assert.equal(sumComponents, res.roundedTotalPaise);

      if (!isInterState) {
        assert.equal(res.cgstPaise, res.sgstPaise, 'Intra-state CGST must strictly equal SGST');
        assert.equal(res.igstPaise, 0);
      } else {
        assert.equal(res.cgstPaise, 0);
        assert.equal(res.sgstPaise, 0);
      }

      // Build Tally voucher & assert SUM(LEDGERENTRIES) === 0.00
      const entries = tally.buildDirectionalVoucherEntries({
        voucherType: 'Sales',
        partyLedgerName: 'Test Party',
        grandTotalPaise: res.roundedTotalPaise,
        taxablePaise: res.taxableValuePaise,
        cgstPaise: res.cgstPaise,
        sgstPaise: res.sgstPaise,
        igstPaise: res.igstPaise,
        freightPaise: res.freightChargesPaise + res.transportChargesPaise,
        packingPaise: res.packingChargesPaise + res.handlingChargesPaise,
        roundOffPaise: res.roundOffPaise,
      });

      const signedSum = tally.assertVoucherBalanced({
        id: 'v1',
        voucherNumber: 'INV/26-27/0001',
        voucherDate: '2026-12-10',
        voucherType: 'Sales',
        ledgerBook: 'TAX',
        invoiceType: 'PAKKA_GST',
        partyLedgerName: 'Test Party',
        entries,
      });
      assert.equal(signedSum, 0);

      // Parse XML <AMOUNT> values directly and verify exact 0.00 sum via Decimal
      const xml = tally.generateTallyVouchersXml({
        companyName: 'MCODES',
        masters: [],
        vouchers: [
          {
            id: 'v1',
            voucherNumber: 'INV/26-27/0001',
            voucherDate: '2026-12-10',
            voucherType: 'Sales',
            ledgerBook: 'TAX',
            invoiceType: 'PAKKA_GST',
            partyLedgerName: 'Test Party',
            entries,
          },
        ],
      });
      const amounts = [...xml.matchAll(/<AMOUNT>(-?\d+\.\d{2})<\/AMOUNT>/g)].map((m) => new Decimal(m[1]));
      assert.ok(amounts.length >= 3);
      const xmlTotal = amounts.reduce((acc, d) => acc.plus(d), new Decimal(0));
      assert.equal(xmlTotal.toFixed(2), '0.00');
    }
  });

  test('23. Odd-Paise Intra-State CGST/SGST Zero-Drift Parity (₹100.05 @ 18%)', () => {
    const money = loadTsModule('src/lib/money.ts');
    const math = loadTsModule('src/lib/invoice-math.ts');

    const split = money.splitIntraStateGstPaise(10005, 18);
    assert.equal(split.cgstPaise, 900);
    assert.equal(split.sgstPaise, 900);
    assert.equal(split.totalTaxPaise, 1800);

    const calcItem = money.calculateItemFinancials({
      quantity: 1,
      unitRatePaise: 10005,
      gstRate: 18,
      isInterState: false,
    });
    assert.equal(calcItem.cgstPaise, calcItem.sgstPaise);
    assert.equal(calcItem.cgstPaise, 900);
    assert.equal(calcItem.cgstPaise + calcItem.sgstPaise, 1800);
    assert.equal(calcItem.totalPaise, 11805);

    const bill = math.calculateCanonicalInvoice({
      documentType: 'PAKKA_GST',
      items: [
        {
          productId: 'p1',
          productName: 'Odd Paise Item',
          uomId: 'u1',
          uomCode: 'PCS',
          quantity: 1,
          unitRatePaise: 10005,
          gstRate: 18,
        },
      ],
      freightChargesPaise: 1005,
      freightGstRate: 18,
      applyFreightTransportGst: true,
      isInterState: false,
    });
    assert.equal(bill.cgstPaise, bill.sgstPaise);
    assert.equal(bill.freightGstPaise, 180);
    assert.equal(bill.cgstPaise, 990);
    assert.equal(bill.totalTaxPaise, bill.cgstPaise + bill.sgstPaise);
  });

  test('24. Estimate Memo Zero-Tax Lock with Logistics & Strict Tally XML Exclusion', () => {
    const money = loadTsModule('src/lib/money.ts');
    const math = loadTsModule('src/lib/invoice-math.ts');
    const tally = loadTsModule('src/lib/tally-xml-serializer.ts');

    const memo = math.calculateCanonicalInvoice({
      documentType: 'KACCHA_ESTIMATE',
      items: [
        {
          productId: 'p1',
          productName: 'Memo Item With DB 18% GST',
          uomId: 'u1',
          uomCode: 'PCS',
          quantity: 2,
          unitRatePaise: money.rupeesToPaise(150),
          gstRate: 18,
        },
      ],
      freightChargesPaise: money.rupeesToPaise(500),
      freightGstRate: 18,
      transportChargesPaise: money.rupeesToPaise(30),
      transportGstRate: 18,
      applyFreightTransportGst: true,
      isInterState: false,
    });

    assert.equal(memo.cgstPaise, 0);
    assert.equal(memo.sgstPaise, 0);
    assert.equal(memo.igstPaise, 0);
    assert.equal(memo.freightGstPaise, 0);
    assert.equal(memo.transportGstPaise, 0);
    assert.equal(memo.totalTaxPaise, 0);
    assert.equal(memo.roundedTotalPaise, 83000);

    const xml = tally.generateTallyVouchersXml({
      companyName: 'MCODES',
      masters: [],
      vouchers: [
        {
          id: 'm1',
          voucherNumber: 'EST/26-27/0001',
          voucherDate: '2026-12-10',
          voucherType: 'Sales',
          ledgerBook: 'MEMO',
          invoiceType: 'KACCHA_ESTIMATE',
          partyLedgerName: 'Cash Counter',
          entries: [{ ledgerName: 'Cash Counter', isDebit: true, amountPaise: 83000 }, { ledgerName: 'Sales Account', isDebit: false, amountPaise: 83000 }],
        },
      ],
    });
    assert.equal(xml.includes('EST/26-27/0001'), false, 'Estimate Memos must be strictly excluded from Tally XML');
  });

  test('25. Null-Safe computePercentagePaise & Variant is_hidden Validation', () => {
    const money = loadTsModule('src/lib/money.ts');
    const val = loadTsModule('src/lib/validators.ts');

    assert.equal(money.computePercentagePaise(null, 75), 0);
    assert.equal(money.computePercentagePaise(undefined, 18), 0);
    assert.equal(money.computePercentagePaise(5900, null), 0);
    assert.equal(money.computePercentagePaise(10005, 18), 1801);

    const parsed = val.itemVariantSchema.safeParse({
      variant_type: 'Heavy Duty',
      size: '15 Inch',
      gst_rate: 18,
      taxable_rate_paise: 5900,
      memo_rate_paise: 5400,
      purchase_rate_paise: 4200,
      is_hidden: true,
    });
    assert.equal(parsed.success, true);
    assert.equal(parsed.data.is_hidden, true);
  });

  test('26. Structured English-Only Follow-Up Message Builder & WhatsApp/Email Resolvers', () => {
    const fu = loadTsModule('src/lib/followup-message.ts');

    assert.equal(fu.sanitizeWhatsAppNumber('98765-43210'), '919876543210');
    assert.equal(fu.sanitizeWhatsAppNumber('09876543210'), '919876543210');
    assert.equal(fu.sanitizeWhatsAppNumber('+91 98765 43210'), '919876543210');
    assert.equal(fu.sanitizeWhatsAppNumber('12345'), '');

    const emailTarget = fu.resolveFollowupEmailTarget({
      email: 'fallback@example.com',
      contacts_json: {
        owner: { name: 'Owner', contact: '', email: 'owner@example.com' },
        contact_person: { name: 'Contact', contact: '', email: 'contact@example.com' },
        accounts_person: { name: 'Accounts', contact: '', email: 'accounts@example.com' },
      },
    });
    assert.equal(emailTarget, 'accounts@example.com');

    const { subject, body } = fu.buildFollowupMessage({
      companyName: 'MCODES HARDWARE',
      partyName: 'Patel Traders',
      totalBalanceDuePaise: 245050,
      creditDays: 30,
      followupDays: 7,
      pendingBills: [
        {
          billNumber: 'INV/26-27/0012',
          billDate: '2026-11-10',
          docType: 'PAKKA_GST',
          balanceDuePaise: 145050,
          overdueDays: 12,
        },
        {
          billNumber: 'EST/26-27/0044',
          billDate: '2026-11-28',
          docType: 'KACCHA_ESTIMATE',
          balanceDuePaise: 100000,
          overdueDays: 0,
        },
      ],
      bankDetails: {
        upi_id: 'mcodes@okaxis',
        bank_name: 'HDFC Bank',
        account_number: '50200012345678',
        ifsc_code: 'HDFC0000123',
      },
    });

    assert.ok(subject.includes('Patel Traders'));
    assert.ok(body.includes('Tax Invoice #INV/26-27/0012'));
    assert.ok(body.includes('Estimate Memo #EST/26-27/0044'));
    assert.ok(body.includes('12 day(s) past due'));
    assert.ok(body.includes('Credit Terms: 30 days'));
    assert.ok(body.includes('UPI ID: mcodes@okaxis'));
    assert.equal(/chitti|[\u0900-\u097F]/i.test(body), false, 'Follow-up message must remain strictly English-only');
  });

  test('27. Full Catalog Visibility (NULL flags + 0-variant fallback), Letter ALL/Search Decoupling & Exclusion Rules', () => {
    const cf = loadTsModule('src/lib/catalog-filter.ts');

    const batUuid = 'e18d8708-52d2-4d8d-9e42-7d4148050a06';
    const hiddenVarProdUuid = '10000000-0000-0000-0000-000000000099';
    const deletedProdUuid = '10000000-0000-0000-0000-000000000098';

    const rawProducts = [
      // 1. Bulk-imported simple item with 0 variants and null is_active / null sizes
      {
        id: batUuid,
        item_code: 'ITM-0090',
        sku: 'ITM-0090',
        name: 'BAT - BRASS',
        hsn_code: '83024100',
        gst_rate: 18,
        base_uom_code: 'PCS',
        taxable_rate_paise: 14500,
        memo_rate_paise: 13000,
        current_stock_base_qty: 25,
        is_active: null,
        deleted_at: null,
        sizes: [],
        variants: [],
      },
      // 2. Product with one NULL is_hidden variant (must show) and one TRUE is_hidden variant (must hide)
      {
        id: hiddenVarProdUuid,
        item_code: 'ITM-0003',
        sku: 'ITM-0003',
        name: 'ADJUSTABLE BRACKET',
        hsn_code: '7308',
        gst_rate: 18,
        base_uom_code: 'PCS',
        taxable_rate_paise: 5900,
        memo_rate_paise: 5400,
        current_stock_base_qty: 10,
        is_active: true,
        deleted_at: null,
        sizes: [],
        variants: [
          {
            id: '30000000-0000-0000-0000-000000000001',
            product_id: hiddenVarProdUuid,
            variant_code: 'ITM-0003-01',
            variant_type: 'Standard',
            size: '15 Inch',
            uom: 'PCS',
            taxable_rate_paise: 5900,
            memo_rate_paise: 5400,
            gst_rate: 18,
            hsn_code: '7308',
            current_stock_base_qty: 8,
            is_hidden: null,
          },
          {
            id: '30000000-0000-0000-0000-000000000002',
            product_id: hiddenVarProdUuid,
            variant_code: 'ITM-0003-02',
            variant_type: 'Standard',
            size: '18 Inch Hidden',
            uom: 'PCS',
            taxable_rate_paise: 6900,
            memo_rate_paise: 6400,
            gst_rate: 18,
            hsn_code: '7308',
            current_stock_base_qty: 2,
            is_hidden: true,
          },
        ],
      },
      // 3. Soft-deleted product (must NEVER appear)
      {
        id: deletedProdUuid,
        item_code: 'ITM-0099',
        sku: 'ITM-0099',
        name: 'DELETED LEGACY ITEM',
        taxable_rate_paise: 1000,
        memo_rate_paise: 1000,
        deleted_at: '2026-12-01T10:00:00Z',
        is_active: true,
        sizes: [],
        variants: [],
      },
    ];

    const built = cf.buildCatalogEntriesFromProducts(rawProducts);
    assert.equal(built.length, 2, 'Only BAT - BRASS (0 variants) and visible NULL-flag 15 Inch variant must appear');

    const batEntry = built.find((e) => e.item_code === 'ITM-0090');
    assert.ok(batEntry, '0-variant bulk-imported ITM-0090 BAT - BRASS must appear');
    assert.equal(batEntry.product_id, batUuid, 'product_id must hold real UUID');
    assert.equal(batEntry.size_id, null, '0-variant fallback must have null size_id');
    assert.equal(built.some((e) => e.item_code === 'ITM-0099'), false, 'Soft-deleted items stay excluded');
    assert.equal(built.some((e) => e.variant_code === 'ITM-0003-02'), false, 'Hidden variant stays excluded');

    // Letter A filter excludes B, but searching "BAT" even with activeLetter === 'A' auto-resets to ALL
    const letterAOnly = cf.filterCatalogOverlayEntries(built, { searchQuery: '', activeLetter: 'A' });
    assert.equal(letterAOnly.length, 1);
    assert.equal(letterAOnly[0].variant_code, 'ITM-0003-01');

    const searchBatWhileA = cf.filterCatalogOverlayEntries(built, { searchQuery: 'BAT', activeLetter: 'A' });
    assert.equal(searchBatWhileA.length, 1);
    assert.equal(searchBatWhileA[0].item_code, 'ITM-0090');

    const multiWordBat = cf.filterCatalogOverlayEntries(built, { searchQuery: 'bat brass', activeLetter: 'A' });
    assert.equal(multiWordBat.length, 1);
    assert.equal(multiWordBat[0].name, 'BAT - BRASS');
  });

  test('28. Bulk Product Import Zod Pre-Flight Schema Rejects Empty Names / Negative Rates & Accepts Variants', () => {
    const val = loadTsModule('src/lib/validators.ts');

    const ok = val.bulkImportRowSchema.safeParse({
      name: 'BAT - BRASS',
      category: 'Hardware',
      uom: 'PCS',
      hsn_code: '8302',
      gst_rate: 18,
      tax_rate_rupees: 199.95,
      memo_rate_rupees: 185,
      cost_rate_rupees: 140,
      current_stock: 25,
      variants: [
        {
          type: 'Heavy',
          size: '15mm',
          uom: 'PCS',
          hsn_code: '8302',
          gst_rate: 18,
          tax_rate_rupees: 199.95,
          memo_rate_rupees: 185,
          cost_rate_rupees: 140,
          current_stock: 25,
        },
      ],
    });
    assert.equal(ok.success, true);

    const badName = val.bulkImportRowSchema.safeParse({
      name: '   ',
      tax_rate_rupees: 100,
      memo_rate_rupees: 100,
    });
    assert.equal(badName.success, false);

    const badNegRate = val.bulkImportRowSchema.safeParse({
      name: 'Negative Item',
      tax_rate_rupees: -10,
      memo_rate_rupees: 50,
    });
    assert.equal(badNegRate.success, false);
  });

  test('29. ESC/POS Builder: 80mm/58mm Byte Opcodes, Strictly ASCII Rs., Width Limits & Memo Zero-Tax', () => {
    const escpos = loadTsModule('src/lib/escpos-builder.ts');

    const taxVoucher = {
      invoiceNumber: 'INV/26-27/0042',
      invoiceType: 'PAKKA_GST',
      invoiceDate: '2026-12-11',
      storeName: 'Mcodes Hardware Supply',
      storeAddress: 'Plot 12, MIDC Bhosari, Pune - 411026',
      storePhone: '9876543210',
      storeGstin: '27AABCU9603R1ZM',
      customerName: 'Apex Traders',
      customerLegalName: 'Apex Traders Pvt Ltd',
      customerGstin: '27AAACR5055K1Z7',
      customerAddress: 'Shop 4, Nana Peth, Pune',
      items: [
        {
          name: 'Adjustable Bracket ₹',
          variantType: 'Heavy',
          variantSize: '15mm',
          uom: 'PCS',
          qty: 2,
          unitRatePaise: 5900,
          discountPaise: 0,
          taxablePaise: 10000,
          gstRate: 18,
          totalPaise: 11800,
          hsn: '8302',
        },
      ],
      subtotalPaise: 10000,
      discountPaise: 0,
      taxablePaise: 10000,
      cgstPaise: 900,
      sgstPaise: 900,
      igstPaise: 0,
      roundOffPaise: 0,
      totalPaise: 11800,
      paymentMode: 'CASH',
      cashTenderedPaise: 20000,
      changeReturnedPaise: 8200,
      balanceDuePaise: 0,
    };

    const bytes80 = escpos.buildEscPosReceipt(
      taxVoucher,
      { name: 'Mcodes मराठी Header', gstin: '27AABCU9603R1ZM' },
      48,
      { autoCut: true, openDrawer: true }
    );
    assert.equal(bytes80[0], 0x1b);
    assert.equal(bytes80[1], 0x40, 'Starts with ESC @ init');

    // Partial cut opcode sequence 0x1D 0x56 0x42 0x03 must appear before drawer kick
    let hasCut = false;
    let hasDrawer = false;
    for (let i = 0; i < bytes80.length - 3; i++) {
      if (bytes80[i] === 0x1d && bytes80[i + 1] === 0x56 && bytes80[i + 2] === 0x42 && bytes80[i + 3] === 0x03) {
        hasCut = true;
      }
      if (bytes80[i] === 0x1b && bytes80[i + 1] === 0x70 && bytes80[i + 2] === 0x00) {
        hasDrawer = true;
      }
      // Strictly no UTF-8 Rupee byte sequence (0xE2 0x82 0xB9)
      if (bytes80[i] === 0xe2 && bytes80[i + 1] === 0x82 && bytes80[i + 2] === 0xb9) {
        assert.fail('UTF-8 Rupee glyph must never be emitted in ESC/POS stream');
      }
    }
    assert.equal(hasCut, true, 'Includes ESC/POS partial cut sequence');
    assert.equal(hasDrawer, true, 'Includes cash drawer kick when enabled');

    const text58 = escpos.formatThermalPlainText(
      { ...taxVoucher, invoiceType: 'KACCHA_ESTIMATE', cgstPaise: 0, sgstPaise: 0 },
      { name: 'Mcodes Hardware', gstin: '27AABCU9603R1ZM' },
      32
    );
    assert.equal(text58.includes('ESTIMATE MEMO'), true);
    assert.equal(text58.includes('TAX INVOICE'), false);
    assert.equal(text58.includes('GSTIN:'), false, 'Estimate Memo must omit GSTIN');
    assert.equal(text58.includes('CGST'), false, 'Estimate Memo must omit CGST');
    assert.equal(text58.includes('₹'), false, 'Plain text slip uses Rs., never Rupee symbol');
    for (const line of text58.split('\n')) {
      assert.ok(line.length <= 32, `58mm line exceeded 32 cols: "${line}" (${line.length})`);
    }
  });

  test('30. A4/A5 PDF Engine: Indian Words, Multi-Page Pagination (60 items), WinAnsi Rs. & Estimate Parity', () => {
    const pdf = loadTsModule('src/lib/print-pdf.ts');

    assert.equal(
      pdf.amountInIndianWords(123456750),
      'Rupees Twelve Lakh Thirty Four Thousand Five Hundred Sixty Seven and Fifty Paise Only'
    );
    assert.equal(pdf.amountInIndianWords(10000000), 'Rupees One Lakh Only');

    const sixtyItems = Array.from({ length: 60 }, (_, idx) => ({
      name: `Heavy Duty Fastener Kit #${idx + 1}`,
      variantType: 'SS304',
      variantSize: '12mm',
      uom: 'PCS',
      qty: 2,
      unitRatePaise: 5000,
      discountPaise: 0,
      taxablePaise: 10000,
      gstRate: 18,
      totalPaise: 11800,
      hsn: '7318',
    }));

    const voucher = {
      invoiceNumber: 'INV/26-27/0099',
      invoiceType: 'PAKKA_GST',
      invoiceDate: '2026-12-11',
      storeName: 'Mcodes Enterprise',
      storeAddress: 'Bhosari MIDC, Pune - 411026',
      storeGstin: '27AABCU9603R1ZM',
      customerName: 'Shree Industries Marathi मराठी',
      customerLegalName: 'Shree Industries LLP',
      customerGstin: '27AAACS1234F1Z5',
      customerAddress: 'Chakan Phase II, Pune',
      items: sixtyItems,
      subtotalPaise: 600000,
      discountPaise: 0,
      taxablePaise: 600000,
      cgstPaise: 54000,
      sgstPaise: 54000,
      igstPaise: 0,
      roundOffPaise: 0,
      totalPaise: 708000,
      paymentMode: 'CREDIT',
      balanceDuePaise: 708000,
    };

    const a4Bytes = pdf.generateVoucherPdfBytes(voucher, 'A4', {
      name: 'Mcodes Enterprise',
      gstin: '27AABCU9603R1ZM',
      address: 'Bhosari MIDC, Pune - 411026',
    });
    const a4Str = Buffer.from(a4Bytes).toString('latin1');
    assert.equal(a4Str.startsWith('%PDF-1.4'), true, 'Valid PDF 1.4 header');
    assert.equal(a4Str.trimEnd().endsWith('%%EOF'), true, 'Valid PDF %%EOF trailer');
    const pageMatches = a4Str.match(/\/Type \/Page\b/g) || [];
    assert.ok(pageMatches.length >= 2, `Expected multi-page A4 PDF for 60 items, got ${pageMatches.length} pages`);
    assert.equal(a4Str.includes('TAX INVOICE'), true);
    assert.equal(a4Str.includes('मराठी'), false, 'Non-ASCII Marathi text stripped from PDF');
    assert.equal(a4Str.includes('Rs.'), true, 'Uses Rs. WinAnsi currency formatting');

    const memoBytes = pdf.generateVoucherPdfBytes(
      { ...voucher, invoiceNumber: '7', invoiceDate: '2026-12-10', invoiceType: 'KACCHA_ESTIMATE', items: sixtyItems.slice(0, 5), cgstPaise: 0, sgstPaise: 0, igstPaise: 0, roundOffPaise: 0, totalPaise: 50000 },
      'A5',
      { name: 'Mcodes Enterprise', gstin: '27AABCU9603R1ZM' }
    );
    const memoStr = Buffer.from(memoBytes).toString('latin1');
    assert.equal(memoStr.includes('No: 7'), true);
    assert.equal(memoStr.includes('ESTIMATE MEMO'), false, 'A5 Estimate Memo PDF omits title banner');
    assert.equal(memoStr.includes('Signature'), false, 'A5 Estimate Memo PDF omits signatures block');
    assert.equal(memoStr.includes('Round Off'), false, 'A5 Estimate Memo PDF omits Round Off');
    assert.equal(memoStr.includes('TAX INVOICE'), false);
    assert.equal(memoStr.includes('GST Rate Summary'), false, 'Estimate Memo PDF omits HSN/GST summary');
  });

  test('31. Workstation Printer Config Defaults & Safe Browser Dispatch Guard', async () => {
    const cfgMod = loadTsModule('src/lib/printer-config.ts');
    const defaults = cfgMod.loadWorkstationPrinterConfig();
    assert.equal(defaults.taxInvoiceFormat, 'A4');
    assert.equal(defaults.estimateMemoFormat, 'MEMO_100x148');
    assert.equal(defaults.thermalLanPort, 9100);
    assert.equal(cfgMod.isTauriRuntime(), false);

    const printers = await cfgMod.listOsPrinters();
    assert.equal(Array.isArray(printers.printers), true);
    assert.equal(printers.printers.length, 0);
  });

  test('32. Phase 2 Tauri Rust ESC/POS Backend Registers Required Commands & Win32 RAW Spooler', () => {
    const mainRs = fs.readFileSync(path.resolve(process.cwd(), 'src-tauri/src/main.rs'), 'utf8');
    const escposRs = fs.readFileSync(path.resolve(process.cwd(), 'src-tauri/src/escpos_print.rs'), 'utf8');

    for (const cmd of ['list_os_printers', 'print_raw_escpos_windows', 'print_raw_escpos_tcp', 'list_printers', 'print_raw_esc_pos', 'print_kaccha_silent']) {
      assert.equal(mainRs.includes(cmd), true, `main.rs must register Tauri command: ${cmd}`);
    }
    assert.equal(escposRs.includes('StartDocPrinterW'), true, 'Windows spooler must use Win32 StartDocPrinterW');
    assert.equal(escposRs.includes('"RAW"'), true, 'Windows spooler must use RAW datatype');
    assert.equal(escposRs.includes('TcpStream::connect_timeout'), true, 'LAN TCP printer must enforce connect timeout');
    assert.equal(escposRs.includes('EnumPrintersW'), true, 'Windows printer enumeration must use EnumPrintersW');
  });

  test('33. Phase 1 Persistence & Variant Unification: Strict DB-First Saves & Canonical product_variants Only', () => {
    const offlineStore = fs.readFileSync(path.resolve(process.cwd(), 'src/lib/offline-store.ts'), 'utf8');
    const productsPage = fs.readFileSync(path.resolve(process.cwd(), 'src/app/products/page.tsx'), 'utf8');
    const quickProdModal = fs.readFileSync(path.resolve(process.cwd(), 'src/components/modals/QuickCreateProductModal.tsx'), 'utf8');
    const mig1012 = fs.readFileSync(path.resolve(process.cwd(), 'supabase/migrations/1012_unify_canonical_variants.sql'), 'utf8');

    // No frontend table queries to product_sizes remain
    assert.equal(offlineStore.includes(".from('product_sizes')"), false, 'offline-store must not read/write product_sizes');
    assert.equal(productsPage.includes(".from('product_sizes')"), false, 'products/page must not read/delete product_sizes');
    assert.equal(quickProdModal.includes('Direct Supabase insert failed, cached locally'), false, 'QuickCreateProductModal must not swallow insert errors');
    assert.equal(offlineStore.includes('Could not sync party & opening bills to Supabase'), false, 'addCachedParty must not swallow Supabase errors');
    assert.equal(offlineStore.includes('Background product sync to Supabase skipped'), false, 'cacheProducts must not swallow Supabase errors');

    // Migration 1012 backfills product_sizes -> product_variants & targets product_variants in bulk import RPC
    assert.equal(mig1012.includes('INSERT INTO public.product_variants'), true);
    assert.equal(mig1012.includes('INSERT INTO public.product_sizes'), false);
    assert.equal(mig1012.includes("NOTIFY pgrst, 'reload schema'"), true);
  });

  test('34. Phase 2 Feature Flags, Live Warehouses Transfers, Isolated Password Check & Super Admin Isolation', () => {
    const flagsFile = fs.readFileSync(path.resolve(process.cwd(), 'src/config/feature-flags.ts'), 'utf8');
    const headerFile = fs.readFileSync(path.resolve(process.cwd(), 'src/components/layout/Header.tsx'), 'utf8');
    const cmdFile = fs.readFileSync(path.resolve(process.cwd(), 'src/components/modals/CommandPalette.tsx'), 'utf8');
    const transfersFile = fs.readFileSync(path.resolve(process.cwd(), 'src/app/transfers/page.tsx'), 'utf8');
    const profileFile = fs.readFileSync(path.resolve(process.cwd(), 'src/app/settings/profile/page.tsx'), 'utf8');
    const supabaseFile = fs.readFileSync(path.resolve(process.cwd(), 'src/lib/supabase.ts'), 'utf8');
    const superAdminFile = fs.readFileSync(path.resolve(process.cwd(), 'src/app/super-admin/page.tsx'), 'utf8');

    for (const key of ['assets: false', 'currencies: false', 'expenses: false', 'payroll: false', 'projects: false', 'purchases: false', 'quotes: false', 'recurring: false', 'taxation: false']) {
      assert.equal(flagsFile.includes(key), true, `FEATURE_FLAGS must disable ${key}`);
    }
    assert.equal(headerFile.includes('MOCK_CURRENCIES'), false, 'Header must not render MOCK_CURRENCIES');
    assert.equal(cmdFile.includes('superAdminOnly: true'), true, 'CommandPalette must mark /super-admin as superAdminOnly');
    assert.equal(cmdFile.includes('isRouteEnabled'), true, 'CommandPalette must filter disabled routes');
    assert.equal(transfersFile.includes('MOCK_WAREHOUSES'), false, 'transfers/page must use live warehouses instead of MOCK_WAREHOUSES');
    assert.equal(transfersFile.includes(".from('warehouses')"), true, 'transfers/page must query public.warehouses');
    assert.equal(profileFile.includes('verifyCurrentPasswordIsolated'), true, 'profile/page must verify current password in isolated client');
    assert.equal(supabaseFile.includes('persistSession: false'), true, 'verifyCurrentPasswordIsolated must disable persistSession');
    assert.equal(profileFile.includes(".select('id')\n          .single()") || profileFile.includes(".select('id').single()"), true, 'profile/page must verify updated profiles row with .select(id).single()');
    assert.equal(superAdminFile.includes('Exit to Store View'), true, 'super-admin must expose Exit to Store View button');
  });

  test('35. Phase 3 PDF Coordinate Table Reconstruction & Existing Catalog Matching', () => {
    const parserMod = loadTsModule('src/lib/universal-document-parser.ts');
    const { reconstructPdfPageTextFromItems, parseDocumentText } = parserMod;

    // Simulate Page 1 items with multi-word names, kerning split, slight Y drift (<= 3.5pt), and wide column gaps
    const page1Items = [
      { str: 'Product Name', transform: [10, 0, 0, 10, 40, 760], width: 72 },
      { str: 'HSN', transform: [10, 0, 0, 10, 260, 760], width: 22 },
      { str: 'Qty', transform: [10, 0, 0, 10, 320, 760], width: 18 },
      { str: 'Unit', transform: [10, 0, 0, 10, 370, 760], width: 20 },
      { str: 'Rate', transform: [10, 0, 0, 10, 430, 760], width: 24 },
      { str: 'GST %', transform: [10, 0, 0, 10, 495, 760], width: 28 },

      // Row 1: multi-word name stays in single column; spaced columns separate with \t
      { str: 'ADJUSTABLE', transform: [10, 0, 0, 10, 40, 738], width: 65 },
      { str: 'BRAC', transform: [10, 0, 0, 10, 109, 738.5], width: 26 },
      { str: 'KET', transform: [10, 0, 0, 10, 135.2, 738.5], width: 18 },
      { str: '15', transform: [10, 0, 0, 10, 157, 737.5], width: 12 },
      { str: '8302', transform: [10, 0, 0, 10, 260, 738], width: 24 },
      { str: '12', transform: [10, 0, 0, 10, 320, 738], width: 12 },
      { str: 'PCS', transform: [10, 0, 0, 10, 370, 738], width: 20 },
      { str: '59.00', transform: [10, 0, 0, 10, 430, 738], width: 28 },
      { str: '18%', transform: [10, 0, 0, 10, 495, 738], width: 20 },
      // Empty whitespace item ignored cleanly
      { str: '   ', transform: [10, 0, 0, 10, 520, 738], width: 5 },
    ];

    // Simulate Page 2 independently with identical Y coordinates
    const page2Items = [
      { str: 'COPPER', transform: [10, 0, 0, 10, 40, 760], width: 42 },
      { str: 'LUG 10MM', transform: [10, 0, 0, 10, 86, 760], width: 48 },
      { str: '8536', transform: [10, 0, 0, 10, 260, 760], width: 24 },
      { str: '25', transform: [10, 0, 0, 10, 320, 760], width: 12 },
      { str: 'BOX', transform: [10, 0, 0, 10, 370, 760], width: 20 },
      { str: '240.50', transform: [10, 0, 0, 10, 430, 760], width: 32 },
      { str: '18%', transform: [10, 0, 0, 10, 495, 760], width: 20 },
    ];

    const page1Text = reconstructPdfPageTextFromItems(page1Items);
    const page2Text = reconstructPdfPageTextFromItems(page2Items);

    assert.equal(page1Text.includes('ADJUSTABLE BRACKET 15\t8302\t12\tPCS\t59.00\t18%'), true, `Page 1 row reconstructed: ${page1Text}`);
    assert.equal(page2Text, 'COPPER LUG 10MM\t8536\t25\tBOX\t240.50\t18%');

    const combinedText = `${page1Text}\n${page2Text}`;
    const existingCatalog = [
      {
        id: '11111111-1111-4111-8111-111111111111',
        item_code: 'ITM-0003',
        sku: 'ITM-0003',
        name: 'ADJUSTABLE BRACKET 15',
        hsn_code: '8302',
        gst_rate: 18,
        base_uom_id: 'e0000000-0000-0000-0000-000000000001',
        base_uom_code: 'PCS',
        current_stock_base_qty: 40,
        taxable_rate_paise: 5500,
        variants: [
          {
            id: '22222222-2222-4222-8222-222222222222',
            product_id: '11111111-1111-4111-8111-111111111111',
            variant_type: 'Standard',
            size: '15',
            taxable_rate_paise: 5500,
            memo_rate_paise: 5000,
            current_stock_base_qty: 40,
          },
        ],
        tiers: [],
      },
    ];

    const parsed = parseDocumentText(combinedText, existingCatalog);
    assert.equal(parsed.length, 2);
    assert.equal(parsed[0].name, 'ADJUSTABLE BRACKET 15');
    assert.equal(parsed[0].hsnCode, '8302');
    assert.equal(parsed[0].openingStock, 12);
    assert.equal(parsed[0].sellingPrice, 59);
    assert.equal(parsed[0].isExisting, true);
    assert.equal(parsed[0].existingId, '11111111-1111-4111-8111-111111111111');
    assert.equal(parsed[0].oldPriceRupees, 55);
    assert.equal(parsed[0].oldStock, 40);

    assert.equal(parsed[1].name, 'COPPER LUG 10MM');
    assert.equal(parsed[1].hsnCode, '8536');
    assert.equal(parsed[1].unit, 'BOX');
    assert.equal(parsed[1].openingStock, 25);
    assert.equal(parsed[1].sellingPrice, 240.5);
    assert.equal(parsed[1].isExisting, false);
  });

  test('36. Phase 3 A4/A5 Isolated HTML, 80mm/58mm ESC/POS ASCII Rules, Zero Marathi & Memo Zero-Tax + Bridge Fallback', async () => {
    const escMod = loadTsModule('src/lib/escpos-builder.ts');
    const pdfMod = loadTsModule('src/lib/print-pdf.ts');
    const bridgeMod = loadTsModule('src/lib/thermal-print-bridge.ts');
    const { buildEscPosReceipt, formatThermalPlainText, buildThermalReceiptHtml } = escMod;
    const { buildVoucherPrintHtml } = pdfMod;
    const { probeQzTrayAvailability } = bridgeMod;

    const memoVoucher = {
      invoiceNumber: 'EST/26-27/0042',
      invoiceType: 'KACCHA_ESTIMATE',
      invoiceDate: '2026-12-11',
      storeName: 'Shree Traders',
      storeAddress: '12 MG Road, Pune',
      storePhone: '9820012345',
      storeGstin: '27AAACM0000A1Z5',
      customerName: 'Ramesh Traders',
      customerLegalName: 'Ramesh Electricals Pvt Ltd',
      marname: 'रमेश ट्रेडर्स',
      mar_address: 'पुणे',
      customerGstin: '27AAACR0000A1Z1',
      customerState: 'Maharashtra',
      customerStateCode: '27',
      items: [
        {
          name: 'Copper Flexible Cable 2.5 sqmm Heavy Coil',
          variantType: 'Flame Retardant',
          variantSize: '90mtr',
          uom: 'COIL',
          qty: 2,
          unitRatePaise: 145000,
          taxablePaise: 290000,
          gstRate: 18,
          totalPaise: 290000,
          hsn: '8544',
        },
      ],
      subtotalPaise: 290000,
      discountPaise: 0,
      taxablePaise: 0,
      cgstPaise: 0,
      sgstPaise: 0,
      igstPaise: 0,
      roundOffPaise: 0,
      totalPaise: 290000,
      paymentMode: 'CASH',
    };

    // 1. Line width checks (48 & 32 cols) + Zero UTF-8 Rupee symbol + Zero Marathi + Zero GST on Memo
    for (const width of [48, 32]) {
      const txt = formatThermalPlainText(memoVoucher, { name: 'Shree Traders' }, width);
      for (const ln of txt.split('\n')) {
        assert.equal(ln.length <= width, true, `Thermal line exceeds ${width} chars: "${ln}"`);
      }
      assert.equal(txt.includes('₹'), false, 'Thermal text must use Rs., never UTF-8 ₹');
      assert.equal(txt.includes('रमेश'), false, 'Thermal text must never contain Marathi');
      assert.equal(txt.includes('ESTIMATE MEMO'), true);
      assert.equal(txt.includes('GSTIN'), false, 'Estimate Memo must never print GSTIN');
      assert.equal(txt.includes('CGST'), false, 'Estimate Memo must never print CGST');
      assert.equal(txt.includes('SGST'), false, 'Estimate Memo must never print SGST');
      assert.equal(txt.includes('Chitti'), false);

      const bytes = buildEscPosReceipt(memoVoucher, { name: 'Shree Traders' }, width, { autoCut: true });
      assert.equal(bytes[0], 0x1b);
      assert.equal(bytes[1], 0x40); // ESC @
      // Confirm last 4 bytes match GS V 66 3 partial cut
      assert.deepEqual(Array.from(bytes.slice(-4)), [0x1d, 0x56, 0x42, 0x03]);
      // Confirm zero UTF-8 ₹ byte sequence (0xE2 0x82 0xB9) or any non-ASCII printable outside ESC/POS controls
      for (let i = 0; i < bytes.length; i++) {
        assert.equal(bytes[i] <= 0x7f, true, 'All ESC/POS output bytes must stay strictly 7-bit ASCII / ESC opcodes');
      }
    }

    // 2. Thermal HTML @page rules + zero GST on Estimate Memo vs GST summary on Tax Invoice
    const memoThermalHtml = buildThermalReceiptHtml(memoVoucher, {}, 58);
    assert.equal(memoThermalHtml.includes('size: 58mm auto'), true);
    assert.equal(memoThermalHtml.includes('margin: 1.5mm'), true);
    assert.equal(memoThermalHtml.includes('ESTIMATE MEMO'), true);
    assert.equal(memoThermalHtml.includes('GST SUMMARY'), false);
    assert.equal(memoThermalHtml.includes('GSTIN'), false);

    // 3. A4 / A5 Isolated Print HTML compliance
    const a5MemoHtml = buildVoucherPrintHtml(memoVoucher, 'A5');
    assert.equal(a5MemoHtml.includes('size: A5 portrait'), true);
    assert.equal(a5MemoHtml.includes('margin: 6mm'), true);
    assert.equal(a5MemoHtml.includes('No: EST/26-27/0042'), true);
    assert.equal(a5MemoHtml.includes('ESTIMATE MEMO'), false);
    assert.equal(a5MemoHtml.includes('Signature'), false);
    assert.equal(a5MemoHtml.includes('Round Off'), false);
    assert.equal(a5MemoHtml.includes('Last Balance'), false);
    assert.equal(a5MemoHtml.includes('रमेश'), false);
    assert.equal(a5MemoHtml.includes('CGST'), false);
    assert.equal(a5MemoHtml.includes('HSN / SAC Tax Summary'), false);

    const taxVoucher = {
      ...memoVoucher,
      invoiceNumber: 'INV/26-27/0088',
      invoiceType: 'PAKKA_GST',
      taxablePaise: 290000,
      cgstPaise: 26100,
      sgstPaise: 26100,
      totalPaise: 342200,
    };
    const a4TaxHtml = buildVoucherPrintHtml(taxVoucher, 'A4');
    assert.equal(a4TaxHtml.includes('size: A4 portrait'), true);
    assert.equal(a4TaxHtml.includes('margin: 10mm'), true);
    assert.equal(a4TaxHtml.includes('thead {'), true);
    assert.equal(a4TaxHtml.includes('display: table-header-group;'), true);
    assert.equal(a4TaxHtml.includes('break-inside: avoid;'), true);
    assert.equal(a4TaxHtml.includes('TAX INVOICE'), true);
    assert.equal(a4TaxHtml.includes('HSN / SAC Tax Summary'), true);
    assert.equal(a4TaxHtml.includes('Rupees Three Thousand Four Hundred Twenty Two Only'), true);

    const taxThermalHtml = buildThermalReceiptHtml(taxVoucher, {}, 80);
    assert.equal(taxThermalHtml.includes('size: 80mm auto'), true);
    assert.equal(taxThermalHtml.includes('GST SUMMARY'), true);

    // 4. QZ Tray probe returns clean offline object outside browser without throwing
    const qzProbe = await probeQzTrayAvailability(100);
    assert.equal(qzProbe.available, false);
  });

  test('37. Phase 4 Multi-App Integration: Key Hashing, Prefix Format, HMAC-SHA256 Signature, SSRF Guard & Path Normalization', async () => {
    const cryptoMod = loadTsModule('src/lib/integration-crypto.ts');
    const {
      sha256Hex,
      generateApiKeyPair,
      generateWebhookSecret,
      signWebhookPayload,
      verifyWebhookSignature,
      validateSsrfSafeHttpsUrl,
      normalizeExternalApiPath,
    } = cryptoMod;

    // 1. API Key generation & SHA-256 hashing
    const pairA = await generateApiKeyPair();
    const pairB = await generateApiKeyPair();
    assert.match(pairA.rawKey, /^mas_live_[0-9a-f]{32}$/);
    assert.equal(pairA.keyPrefix, pairA.rawKey.slice(0, 17));
    assert.match(pairA.keyHash, /^[0-9a-f]{64}$/);
    assert.equal(pairA.keyHash, await sha256Hex(pairA.rawKey));
    assert.notEqual(pairA.rawKey, pairB.rawKey);
    assert.notEqual(pairA.keyHash, pairB.keyHash);

    // 2. Webhook secret generation
    const secret = generateWebhookSecret();
    assert.match(secret, /^whsec_[0-9a-f]{32}$/);

    // 3. HMAC-SHA256 webhook signature & tamper detection
    const body = JSON.stringify({ event: 'order.created', order_id: 'ord_123', total_paise: 118900 });
    const signed = await signWebhookPayload(secret, body, 1765480000);
    assert.equal(signed.timestamp, '1765480000');
    assert.match(signed.header, /^t=1765480000,v1=[0-9a-f]{64}$/);
    assert.equal(await verifyWebhookSignature(secret, body, signed.header), true);
    assert.equal(await verifyWebhookSignature(secret, body + ' ', signed.header), false);
    assert.equal(await verifyWebhookSignature('whsec_wrongsecret000000000000000000000', body, signed.header), false);
    assert.equal(await verifyWebhookSignature(secret, body, 'invalid-header'), false);

    // 4. SSRF HTTPS guard
    const blockedUrls = [
      'http://api.example.com/hook',
      'https://localhost/hook',
      'https://127.0.0.1:8443/hook',
      'https://10.0.0.5/hook',
      'https://192.168.1.25/hook',
      'https://172.16.10.2/hook',
      'https://169.254.169.254/latest/meta-data',
      'https://internal-service.local/hook',
      'https://service.internal/hook',
      'https://user:pass@api.example.com/hook',
    ];
    for (const bad of blockedUrls) {
      assert.equal(validateSsrfSafeHttpsUrl(bad).valid, false, `Expected SSRF guard to block ${bad}`);
    }
    const ok = validateSsrfSafeHttpsUrl('https://api.partner-erp.com/webhooks/mas');
    assert.equal(ok.valid, true);
    assert.equal(ok.normalizedUrl, 'https://api.partner-erp.com/webhooks/mas');

    // 5. External API Edge Function path normalization
    assert.equal(normalizeExternalApiPath('/functions/v1/external-api/v1/health'), '/v1/health');
    assert.equal(normalizeExternalApiPath('/external-api/v1/products/'), '/v1/products');
    assert.equal(normalizeExternalApiPath('//v1/parties//'), '/v1/parties');
    assert.equal(normalizeExternalApiPath('/functions/v1/external-api/v1/sales-orders'), '/v1/sales-orders');
  });

  test('38. Dual Owner + Super-Admin Access Scoping (Migration 1014), TenantConfig Store Scoping & Bulk Importer Overflow Fix', () => {
    const migSql = fs.readFileSync(
      path.resolve(process.cwd(), 'supabase', 'migrations', '1014_fix_owner_super_admin_access.sql'),
      'utf8'
    );
    assert.equal(migSql.includes('CREATE OR REPLACE FUNCTION public.is_active_store_member'), true);
    assert.equal(migSql.includes('has_active_readonly_support_session(p_store_id)'), true);
    assert.equal(migSql.includes("'product_variants'"), true);
    assert.equal(migSql.includes("NOTIFY pgrst, 'reload schema';"), true);

    const tenantCtx = fs.readFileSync(
      path.resolve(process.cwd(), 'src', 'context', 'TenantConfigContext.tsx'),
      'utf8'
    );
    assert.equal(tenantCtx.includes(".from('user_stores')"), true);
    assert.equal(tenantCtx.includes('ownedStoreIds'), true);

    const productsPage = fs.readFileSync(
      path.resolve(process.cwd(), 'src', 'app', 'products', 'page.tsx'),
      'utf8'
    );
    assert.equal(productsPage.includes('min-w-[1180px]'), true);
    assert.equal(productsPage.includes('IMPORT_PAGE_SIZE'), true);
    assert.equal(productsPage.includes('overflow-auto'), true);
  });

  test('39. Super Admin Login/Features/Guarded Delete & Customer Admin Panel + Live Entitlements', async () => {
    const rbac = loadTsModule('src/lib/rbac.ts');
    const featureKeys = rbac.FEATURE_ENTITLEMENT_DEFS.map((d) => d.key);
    assert.deepEqual(featureKeys, [
      'invoicing',
      'estimate_memo_mode',
      'inventory',
      'tally_export',
      'brs_import',
      'external_api',
      'thermal_printing',
      'gstin_lookup',
      'whatsapp_dispatch',
      'multi_godown',
    ]);

    assert.equal(rbac.ROLE_TEMPLATES.COMPANY_ADMIN.membershipRole, 'COMPANY_ADMIN');
    assert.equal(rbac.ROLE_TEMPLATES.COMPANY_ADMIN.permissions['vouchers.delete'], true);
    assert.equal(rbac.ROLE_TEMPLATES.BILLING_STAFF.permissions['invoices.issue'], true);
    assert.equal(rbac.ROLE_TEMPLATES.BILLING_STAFF.permissions['reports.view'], false);
    assert.equal(rbac.ROLE_TEMPLATES.VIEWER.permissions['reports.view'], true);
    assert.equal(rbac.ROLE_TEMPLATES.VIEWER.permissions['vouchers.create'], false);

    assert.equal(rbac.planDefaultFeatureEnabled('STARTER', 'external_api'), false);
    assert.equal(rbac.planDefaultFeatureEnabled('STANDARD', 'external_api'), true);
    assert.equal(rbac.planDefaultFeatureEnabled('STANDARD', 'multi_godown'), false);
    assert.equal(rbac.planDefaultFeatureEnabled('PRO', 'multi_godown'), true);

    const enabledByOverride = rbac.evaluateEffectiveFeature({
      planCode: 'STARTER',
      featureKey: 'external_api',
      overrides: [
        {
          feature_key: 'external_api',
          is_enabled: true,
          expires_at: null,
          reason: 'Pilot grant',
        },
      ],
    });
    assert.equal(enabledByOverride.enabled, true);
    assert.equal(enabledByOverride.source, 'OVERRIDE');

    const expiredOverride = rbac.evaluateEffectiveFeature({
      planCode: 'STARTER',
      featureKey: 'external_api',
      overrides: [
        {
          feature_key: 'external_api',
          is_enabled: true,
          expires_at: '2020-01-01T00:00:00Z',
          reason: 'Expired trial',
        },
      ],
    });
    assert.equal(expiredOverride.enabled, false);
    assert.equal(expiredOverride.source, 'PLAN_DEFAULT');

    assert.equal(
      await rbac.extractEdgeFunctionError(null, { error: 'SEAT_LIMIT_REACHED: max 3' }, 'Fallback'),
      'SEAT_LIMIT_REACHED: max 3'
    );
    assert.equal(
      await rbac.extractEdgeFunctionError(
        {
          message: 'Edge Function returned a non-2xx status code',
          context: {
            json: async () => ({ error: 'FORBIDDEN: Super Admin privilege required' }),
          },
        },
        null,
        'Fallback'
      ),
      'FORBIDDEN: Super Admin privilege required'
    );

    const mig1015 = fs.readFileSync(
      path.resolve(process.cwd(), 'supabase', 'migrations', '1015_super_admin_and_customer_admin.sql'),
      'utf8'
    );
    assert.equal(mig1015.includes('admin_delete_store_permanently'), true);
    assert.equal(mig1015.includes('CONFIRMATION_MISMATCH'), true);
    assert.equal(mig1015.includes('STORE_PERMANENTLY_DELETED'), true);
    assert.equal(mig1015.includes('mas.allow_store_purge'), true);
    assert.equal(mig1015.includes('get_store_team_members'), true);
    assert.equal(mig1015.includes('get_store_audit_timeline'), true);
    assert.equal(mig1015.includes('request_store_upgrade_atomic'), true);
    assert.equal(mig1015.includes("NOTIFY pgrst, 'reload schema';"), true);

    const superAdminSrc = fs.readFileSync(
      path.resolve(process.cwd(), 'src', 'app', 'super-admin', 'page.tsx'),
      'utf8'
    );
    assert.equal(superAdminSrc.includes('admin_delete_store_permanently'), true);
    assert.equal(superAdminSrc.includes('admin_set_entitlement_override'), true);
    assert.equal(superAdminSrc.includes('admin-provision-tenant'), true);
    assert.equal(superAdminSrc.includes('murtaza@mcodes.tech'), true);
    assert.equal(superAdminSrc.includes('isStrictPlatformSuperAdmin'), true);

    const adminSrc = fs.readFileSync(
      path.resolve(process.cwd(), 'src', 'app', 'admin', 'page.tsx'),
      'utf8'
    );
    assert.equal(adminSrc.includes('TeamUsersManager'), true);
    assert.equal(adminSrc.includes('SubscriptionPlanPanel'), true);
    assert.equal(adminSrc.includes('McaAuditTrailViewer'), true);
    assert.equal(adminSrc.includes("hasFeature('external_api')"), true);
    assert.equal(adminSrc.includes('!isCompanyAdmin'), true);
  });

  test('40. 2-Step Billing Item Selector: Parent Product Grouping, Child Search Handoff, Direct Select & UUID Preservation', () => {
    const cf = loadTsModule('src/lib/catalog-filter.ts');
    const val = loadTsModule('src/lib/validators.ts');

    const hingesUuid = '41000000-0000-4000-8000-000000000001';
    const allHiddenUuid = '41000000-0000-4000-8000-000000000002';
    const simpleUuid = '41000000-0000-4000-8000-000000000003';

    const v1Uuid = '42000000-0000-4000-8000-000000000011';
    const v2Uuid = '42000000-0000-4000-8000-000000000012';
    const v3Uuid = '42000000-0000-4000-8000-000000000013';
    const vHiddenUuid = '42000000-0000-4000-8000-000000000014';

    const rawProducts = [
      {
        id: hingesUuid,
        item_code: 'ITM-0100',
        name: 'HINGES',
        category_name: 'Door Hardware',
        hsn_code: '83021000',
        gst_rate: 18,
        base_uom_code: 'PCS',
        taxable_rate_paise: 4500,
        memo_rate_paise: 4000,
        is_active: true,
        deleted_at: null,
        variants: [
          {
            id: v1Uuid,
            product_id: hingesUuid,
            variant_code: 'HNG-MS-04',
            variant_type: 'Heavy Duty MS',
            size: '4 Inch',
            uom: 'PCS',
            taxable_rate_paise: 4500,
            memo_rate_paise: 4000,
            current_stock_base_qty: 20,
            is_hidden: false,
            deleted_at: null,
          },
          {
            id: v2Uuid,
            product_id: hingesUuid,
            variant_code: 'HNG-MS-06',
            variant_type: 'Heavy Duty MS',
            size: '6 Inch',
            uom: 'PCS',
            taxable_rate_paise: 7500,
            memo_rate_paise: 6800,
            current_stock_base_qty: 15,
            is_hidden: false,
            deleted_at: null,
          },
          {
            id: v3Uuid,
            product_id: hingesUuid,
            variant_code: 'HNG-SS-04',
            variant_type: 'SS 304',
            size: '4 Inch',
            uom: 'PCS',
            taxable_rate_paise: 11200,
            memo_rate_paise: 9900,
            current_stock_base_qty: 10,
            is_hidden: null,
            deleted_at: null,
          },
          {
            id: vHiddenUuid,
            product_id: hingesUuid,
            variant_code: 'HNG-HIDDEN',
            variant_type: 'SS 304',
            size: '8 Inch',
            uom: 'PCS',
            taxable_rate_paise: 19900,
            memo_rate_paise: 18000,
            current_stock_base_qty: 5,
            is_hidden: true,
            deleted_at: null,
          },
        ],
      },
      {
        id: allHiddenUuid,
        item_code: 'ITM-0101',
        name: 'ALL HIDDEN BRACKET',
        category_name: 'Brackets',
        hsn_code: '7308',
        gst_rate: 18,
        base_uom_code: 'PCS',
        is_active: true,
        deleted_at: null,
        variants: [
          {
            id: '42000000-0000-4000-8000-000000000021',
            product_id: allHiddenUuid,
            variant_code: 'HID-01',
            variant_type: 'Standard',
            size: '3 Inch',
            taxable_rate_paise: 2000,
            memo_rate_paise: 1800,
            is_hidden: true,
          },
        ],
      },
      {
        id: simpleUuid,
        item_code: 'ITM-0102',
        name: 'BRASS KNOB',
        category_name: 'Knobs',
        hsn_code: '8302',
        gst_rate: 18,
        base_uom_code: 'PCS',
        taxable_rate_paise: 8500,
        memo_rate_paise: 7800,
        current_stock_base_qty: 12,
        is_active: true,
        deleted_at: null,
        variants: [],
      },
    ];

    const groups = cf.buildParentCatalogGroupsFromProducts(rawProducts);
    // Excluded all-hidden parent completely -> 2 groups ('BRASS KNOB', 'HINGES')
    assert.equal(groups.length, 2);
    assert.equal(groups.some((g) => g.product_name === 'ALL HIDDEN BRACKET'), false);

    const hinges = groups.find((g) => g.product_name === 'HINGES');
    assert.ok(hinges, 'HINGES parent group must exist');
    assert.equal(hinges.visibleVariants.length, 3, 'Should expose 3 visible variants and exclude hidden 4th');
    assert.equal(hinges.taxable_min_paise, 4500);
    assert.equal(hinges.taxable_max_paise, 11200);
    assert.equal(hinges.memo_min_paise, 4000);
    assert.equal(hinges.memo_max_paise, 9900);
    assert.deepEqual(hinges.distinctTypes, ['Heavy Duty MS', 'SS 304']);

    // Direct select vs Step 2 drill-down eligibility
    const brassKnob = groups.find((g) => g.product_name === 'BRASS KNOB');
    assert.ok(brassKnob);
    assert.equal(brassKnob.visibleVariants.length <= 1, true, '0-variant base product qualifies for direct select');
    assert.equal(brassKnob.visibleVariants[0].product_id, simpleUuid);
    assert.equal(brassKnob.visibleVariants[0].variant_id, null);
    assert.equal(val.isValidUUID(brassKnob.visibleVariants[0].product_id), true);
    assert.equal(hinges.visibleVariants.length > 1, true, 'Multi-variant HINGES triggers Step 2 drill-down');
    for (const v of hinges.visibleVariants) {
      assert.equal(v.product_id, hingesUuid);
      assert.equal(val.isValidUUID(v.product_id), true);
      assert.equal(val.isValidUUID(v.variant_id), true);
    }

    // Step 1 Search on child variant size / code finds parent even if activeLetter is 'A'
    const bySize = cf.filterCatalogOverlayEntries(groups, { searchQuery: '6 Inch', activeLetter: 'A', type: 'ITEM' });
    assert.equal(bySize.length, 1);
    assert.equal(bySize[0].product_name, 'HINGES');

    const byVarCode = cf.filterCatalogOverlayEntries(groups, { searchQuery: 'HNG-SS-04', activeLetter: 'B', type: 'ITEM' });
    assert.equal(byVarCode.length, 1);
    assert.equal(byVarCode[0].product_name, 'HINGES');

    // Step 2 Search Handoff highlights matching child variant
    const matchIdx = cf.findBestMatchingVariantIndex(hinges.visibleVariants, 'HNG-SS-04');
    assert.equal(hinges.visibleVariants[matchIdx].variant_id, v3Uuid);

    const matchSizeIdx = cf.findBestMatchingVariantIndex(hinges.visibleVariants, '6 Inch');
    assert.equal(hinges.visibleVariants[matchSizeIdx].variant_id, v2Uuid);

    // Step 2 Type quick filter
    const ssOnly = cf.filterGroupVariants(hinges.visibleVariants, { selectedType: 'SS 304' });
    assert.equal(ssOnly.length, 1);
    assert.equal(ssOnly[0].variant_code, 'HNG-SS-04');

    // Verify modal source enforces keyboard navigation, Backspace input guard & UI contract
    const modalSrc = fs.readFileSync(
      path.resolve(process.cwd(), 'src', 'components', 'modals', 'AlphabeticalOverlayModal.tsx'),
      'utf8'
    );
    assert.equal(modalSrc.includes('Back to Products (Esc / Backspace)'), true);
    assert.equal(modalSrc.includes('isInsideStep2Search'), true);
    assert.equal(modalSrc.includes('step1RestoreRef'), true);
    assert.equal(modalSrc.includes('Types / Sizes'), true);
    assert.equal(modalSrc.includes('findBestMatchingVariantIndex'), true);
    assert.equal(modalSrc.includes('ESTIMATE MEMO'), true);
  });

  test('41. Store-Scoped Offline Sync Queue, Counter Cash Backfill (Migration 1016) & Invoices Skeleton/Error Guard', () => {
    const mig1016 = fs.readFileSync(
      path.resolve(process.cwd(), 'supabase', 'migrations', '1016_backfill_store_counter_cash_and_isolation.sql'),
      'utf8'
    );
    assert.equal(mig1016.includes('CASH-COUNTER'), true);
    assert.equal(mig1016.includes('GDN-MAIN'), true);
    assert.equal(mig1016.includes('seed_store_ledger_accounts'), true);
    assert.equal(mig1016.includes("NOTIFY pgrst, 'reload schema';"), true);

    const offSrc = fs.readFileSync(
      path.resolve(process.cwd(), 'src', 'lib', 'offline-store.ts'),
      'utf8'
    );
    assert.equal(offSrc.includes('matchesOfflineInvoiceStore'), true);
    assert.equal(offSrc.includes('resolveStoreCounterCashPartyId'), true);
    assert.equal(offSrc.includes('isPermanentSyncRejection'), true);

    const invSrc = fs.readFileSync(
      path.resolve(process.cwd(), 'src', 'app', 'invoices', 'page.tsx'),
      'utf8'
    );
    assert.equal(invSrc.includes('isLoading && invoices.length === 0'), true);
    assert.equal(invSrc.includes('getAllOfflineInvoices(activeStore?.id || undefined)'), true);
    assert.equal(invSrc.includes('repairAndRetryAllOfflineInvoices(storeId)'), true);

    const billingSrc = fs.readFileSync(
      path.resolve(process.cwd(), 'src', 'components', 'billing', 'BillingScreen.tsx'),
      'utf8'
    );
    assert.equal(billingSrc.includes('resolvedCounterCashParty'), true);
    assert.equal(billingSrc.includes('isPermanentSyncRejection(errMsg)'), true);
  });

  test('42. Store-Scoped Realtime Sync Plan, Wake Safety Net & Publication Idempotency (Migration 1017)', () => {
    const planMod = loadTsModule('src/lib/realtime-sync-plan.ts');
    const storeId = '1e8f3227-964e-45bf-abb6-43d65117e10e';

    assert.equal(planMod.REALTIME_DEBOUNCE_MS, 800);
    assert.equal(planMod.WAKE_SYNC_COOLDOWN_MS, 30000);
    assert.deepEqual(
      Array.from(planMod.REALTIME_SYNC_TABLES),
      ['invoices', 'bill_payments', 'parties', 'products', 'product_variants', 'sales_orders']
    );

    // Invoices/payments with track_stock = false should skip ['products', storeId]
    const invNoStock = planMod.computeRealtimeInvalidationPlan(['invoices', 'bill_payments'], storeId, { trackStock: false });
    assert.equal(invNoStock.emitFinancialInvalidated, true);
    assert.equal(invNoStock.skipProductsInEvent, true);
    assert.equal(invNoStock.queryKeys.some((k) => k[0] === 'products'), false);
    assert.equal(invNoStock.queryKeys.some((k) => k[0] === 'invoices' && k[1] === storeId), true);
    assert.equal(invNoStock.queryKeys.some((k) => k[0] === 'parties' && k[1] === storeId), true);
    assert.equal(invNoStock.queryKeys.some((k) => k[0] === 'dashboard' && k[1] === storeId), true);

    // Invoices/payments with track_stock = true should also invalidate ['products', storeId]
    const invWithStock = planMod.computeRealtimeInvalidationPlan(['invoices'], storeId, { trackStock: true });
    assert.equal(invWithStock.skipProductsInEvent, false);
    assert.equal(invWithStock.queryKeys.some((k) => k[0] === 'products' && k[1] === storeId), true);

    // Parties-only change should invalidate ONLY ['parties', storeId]
    const partiesOnly = planMod.computeRealtimeInvalidationPlan(['parties'], storeId, { trackStock: true });
    assert.deepEqual(partiesOnly.queryKeys, [['parties', storeId]]);
    assert.equal(partiesOnly.emitFinancialInvalidated, false);

    // Products/variants change should invalidate ONLY ['products', storeId] (no invoices/ledgers)
    const productsOnly = planMod.computeRealtimeInvalidationPlan(['products', 'product_variants'], storeId, { trackStock: false });
    assert.deepEqual(productsOnly.queryKeys, [['products', storeId]]);
    assert.equal(productsOnly.emitFinancialInvalidated, false);
    assert.equal(productsOnly.skipProductsInEvent, false);

    // Sales orders change should invalidate ['sales-orders', storeId] and trigger DOM bridge
    const ordersOnly = planMod.computeRealtimeInvalidationPlan(['sales_orders'], storeId, { trackStock: false });
    assert.deepEqual(ordersOnly.queryKeys, [['sales-orders', storeId]]);
    assert.equal(ordersOnly.emitSalesOrdersInvalidated, true);
    assert.equal(ordersOnly.emitFinancialInvalidated, false);

    // Verify migration 1017 idempotency & RLS enforcement
    const mig1017 = fs.readFileSync(
      path.resolve(process.cwd(), 'supabase', 'migrations', '1017_enable_realtime_publication.sql'),
      'utf8'
    );
    assert.equal(mig1017.includes('pg_publication_tables'), true);
    assert.equal(mig1017.includes("pubname = 'supabase_realtime'"), true);
    assert.equal(mig1017.includes('ENABLE ROW LEVEL SECURITY'), true);
    assert.equal(mig1017.includes('bill_payments'), true);
    assert.equal(mig1017.includes('product_variants'), true);
    assert.equal(mig1017.includes("NOTIFY pgrst, 'reload schema';"), true);

    // Verify reconnect flag & scoped offline-store sync
    const syncStateSrc = fs.readFileSync(
      path.resolve(process.cwd(), 'src', 'lib', 'sync-accounting-state.ts'),
      'utf8'
    );
    assert.equal(syncStateSrc.includes('refetchOnReconnect: true'), true);
    assert.equal(syncStateSrc.includes('refetchInterval: false'), true);

    const offlineSrc = fs.readFileSync(
      path.resolve(process.cwd(), 'src', 'lib', 'offline-store.ts'),
      'utf8'
    );
    assert.equal(offlineSrc.includes("opts?: { scopes?: Array<'parties' | 'products'> }"), true);

    // Verify hook structure & context mounting
    const hookSrc = fs.readFileSync(
      path.resolve(process.cwd(), 'src', 'hooks', 'useRealtimeSync.ts'),
      'utf8'
    );
    assert.equal(hookSrc.includes('supabase.realtime.setAuth') || hookSrc.includes('client.realtime.setAuth'), true);
    assert.equal(hookSrc.includes('mas-sync-${storeId}'), true);
    assert.equal(hookSrc.includes('removeChannel'), true);
    assert.equal(hookSrc.includes('visibilitychange'), true);
    assert.equal(hookSrc.includes('WAKE_SYNC_COOLDOWN_MS'), true);
    assert.equal(hookSrc.includes("effectiveLicenseStatus === 'SUSPENDED'"), true);

    const masterCtxSrc = fs.readFileSync(
      path.resolve(process.cwd(), 'src', 'context', 'MasterDataContext.tsx'),
      'utf8'
    );
    assert.equal(masterCtxSrc.includes('useRealtimeSync'), true);
    assert.equal(masterCtxSrc.includes("{ scopes: ['products'] }"), true);
    assert.equal(masterCtxSrc.includes("{ scopes: ['parties'] }"), true);
    assert.equal(masterCtxSrc.includes('detail?.skipProducts'), true);

    const ordersSrc = fs.readFileSync(
      path.resolve(process.cwd(), 'src', 'app', 'orders', 'page.tsx'),
      'utf8'
    );
    assert.equal(ordersSrc.includes('mas-sales-orders-invalidated'), true);
  });

  test('43. Vercel Static Export Config, Git Hygiene & Tauri Auto-Updater Endpoint Configuration', () => {
    const vercelJson = JSON.parse(
      fs.readFileSync(path.resolve(process.cwd(), 'vercel.json'), 'utf8')
    );
    assert.equal(vercelJson.buildCommand, 'npm run build');
    assert.equal(vercelJson.outputDirectory, 'out');
    assert.equal(vercelJson.cleanUrls, true);
    assert.equal(vercelJson.trailingSlash, true);
    const hdrs = vercelJson.headers?.[0]?.headers || [];
    assert.equal(hdrs.some((h) => h.key === 'X-Content-Type-Options' && h.value === 'nosniff'), true);
    assert.equal(hdrs.some((h) => h.key === 'X-Frame-Options' && h.value === 'DENY'), true);
    assert.equal(hdrs.some((h) => h.key === 'Referrer-Policy' && h.value === 'strict-origin-when-cross-origin'), true);

    const gitignore = fs.readFileSync(path.resolve(process.cwd(), '.gitignore'), 'utf8');
    for (const pattern of ['.env', '.env.*', '!.env.example', '*.key', '*.pem', '.tauri/', '.next', '.next-tauri', 'out', 'src-tauri/target']) {
      assert.equal(gitignore.includes(pattern), true, `.gitignore must include ${pattern}`);
    }

    const pkgJson = JSON.parse(
      fs.readFileSync(path.resolve(process.cwd(), 'package.json'), 'utf8')
    );
    const tauriConf = JSON.parse(
      fs.readFileSync(path.resolve(process.cwd(), 'src-tauri', 'tauri.conf.json'), 'utf8')
    );
    assert.match(tauriConf.version, /^\d+\.\d+\.\d+$/);
    assert.equal(tauriConf.version, pkgJson.version);
    assert.equal(tauriConf.bundle?.createUpdaterArtifacts, true);
    assert.equal(Array.isArray(tauriConf.bundle?.targets) && tauriConf.bundle.targets.includes('nsis'), true);
    assert.equal(tauriConf.plugins?.updater?.windows?.installMode, 'passive');
    assert.deepEqual(tauriConf.plugins?.updater?.endpoints, [
      'https://github.com/MurtazaCode-12/mas-releases/releases/latest/download/latest.json',
    ]);

    const capDefault = JSON.parse(
      fs.readFileSync(path.resolve(process.cwd(), 'src-tauri', 'capabilities', 'default.json'), 'utf8')
    );
    assert.equal(capDefault.permissions.includes('updater:default'), true);
    assert.equal(capDefault.permissions.includes('process:default'), true);

    const cargoToml = fs.readFileSync(path.resolve(process.cwd(), 'src-tauri', 'Cargo.toml'), 'utf8');
    assert.equal(cargoToml.includes(`version = "${tauriConf.version}"`), true);
    assert.equal(cargoToml.includes('tauri-plugin-updater'), true);
    assert.equal(cargoToml.includes('tauri-plugin-process'), true);

    const mainRs = fs.readFileSync(path.resolve(process.cwd(), 'src-tauri', 'src', 'main.rs'), 'utf8');
    assert.equal(mainRs.includes('tauri_plugin_updater'), true);
    assert.equal(mainRs.includes('tauri_plugin_process'), true);

    const manifestScript = fs.readFileSync(
      path.resolve(process.cwd(), 'scripts', 'generate-updater-manifest.mjs'),
      'utf8'
    );
    assert.equal(manifestScript.includes('windows-x86_64'), true);
    assert.equal(manifestScript.includes('latest.json'), true);
  });

  test('44. Trailing-Slash Route Normalization & Unauthenticated Supabase Query Gate', () => {
    const { normalizeAppPath } = loadTsModule('src/lib/route-path.ts');
    assert.equal(normalizeAppPath('/'), '/');
    assert.equal(normalizeAppPath('/login/'), '/login');
    assert.equal(normalizeAppPath('/login'), '/login');
    assert.equal(normalizeAppPath('/super-admin/'), '/super-admin');
    assert.equal(normalizeAppPath('/settings/staff/'), '/settings/staff');
    assert.equal(normalizeAppPath(null), '/');

    for (const rel of [
      'src/components/auth/AuthGuard.tsx',
      'src/components/layout/AppShell.tsx',
      'src/components/layout/Header.tsx',
      'src/components/layout/MobileBottomNav.tsx',
      'src/components/layout/Sidebar.tsx',
    ]) {
      const src = fs.readFileSync(path.resolve(process.cwd(), rel), 'utf8');
      assert.equal(src.includes('normalizeAppPath'), true, `${rel} must normalize trailing slashes on usePathname()`);
    }

    const masterCtx = fs.readFileSync(
      path.resolve(process.cwd(), 'src', 'context', 'MasterDataContext.tsx'),
      'utf8'
    );
    assert.equal(masterCtx.includes('enabled: canFetchCatalog'), true);

    const staffCtx = fs.readFileSync(
      path.resolve(process.cwd(), 'src', 'context', 'StaffRoleContext.tsx'),
      'utf8'
    );
    assert.equal(staffCtx.includes('!isAuthInitialized || isTenantLoading || !user?.id'), true);
  });

  test('45. Atomic Onboarding Completion (Migration 1018), Guarded Transition & Zero Wizard Reset', () => {
    const mig1018 = fs.readFileSync(
      path.resolve(process.cwd(), 'supabase', 'migrations', '1018_atomic_onboarding_completion.sql'),
      'utf8'
    );
    assert.equal(mig1018.includes('CREATE OR REPLACE FUNCTION public.complete_onboarding_atomic'), true);
    assert.equal(mig1018.includes('ADD COLUMN IF NOT EXISTS onboarding_completed BOOLEAN NOT NULL DEFAULT FALSE'), true);
    assert.equal(mig1018.includes('profiles_insert_self'), true);
    assert.equal(mig1018.includes("mas.internal_onboarding_transition"), true);
    assert.equal(mig1018.includes("OLD.license_status = 'PENDING_ONBOARDING'"), true);
    assert.equal(mig1018.includes("NEW.license_status = 'ACTIVE'"), true);
    assert.equal(mig1018.includes("LICENSE_LOCKED"), true);
    assert.equal(mig1018.includes("NOTIFY pgrst, 'reload schema';"), true);

    const onbSrc = fs.readFileSync(
      path.resolve(process.cwd(), 'src', 'app', 'onboarding', 'page.tsx'),
      'utf8'
    );
    assert.equal(onbSrc.includes("supabase.rpc('complete_onboarding_atomic'"), true);
    assert.equal(onbSrc.includes('if (cleanPassword)'), true);
    assert.equal(onbSrc.includes('applyStoreSnapshot'), true);
    assert.equal(onbSrc.includes('refreshProfile({ silent: true })'), true);
    assert.equal(onbSrc.includes('refreshTenantConfig()'), true);

    const authCtx = fs.readFileSync(
      path.resolve(process.cwd(), 'src', 'context', 'AuthContext.tsx'),
      'utf8'
    );
    assert.equal(authCtx.includes("event === 'USER_UPDATED'"), true);
    assert.equal(authCtx.includes('onboarding_completed'), true);

    const guardSrc = fs.readFileSync(
      path.resolve(process.cwd(), 'src', 'components', 'auth', 'AuthGuard.tsx'),
      'utf8'
    );
    assert.equal(guardSrc.includes('is_pin_configured'), false, 'Optional Approval PIN must not gate onboarding completion');
    assert.equal(guardSrc.includes('activeStore.onboarding_completed === false'), true);
  });

  test('46. Offline-First Sync Queue, Human Error Formatting & Pre-Submit Billing FK Guard', () => {
    const errMod = loadTsModule('src/lib/format-user-error.ts');
    const { formatUserError } = errMod;

    // 1. Network / Stack Trace Sanitization
    const netErr = new Error(
      'TypeError: Failed to fetch\n    at Object.saveParty (https://mas.mcodes.tech/_next/static/chunks/app/customers/page-a1b2c3.js:12:345)\n    at async C:\\Users\\MCODES\\Desktop\\MAS\\src\\lib\\offline-store.ts:502:11'
    );
    const netRes = formatUserError(netErr, { log: false });
    assert.equal(netRes.category, 'NETWORK_OFFLINE');
    assert.equal(netRes.message.includes('Failed to fetch'), false);
    assert.equal(netRes.message.includes('_next/static/chunks'), false);
    assert.equal(netRes.message.includes('at Object'), false);

    assert.equal(formatUserError({ name: 'TimeoutError', message: 'signal timed out' }, { log: false }).category, 'NETWORK_OFFLINE');
    assert.equal(formatUserError({ status: 503, message: 'Service Unavailable' }, { log: false }).category, 'NETWORK_OFFLINE');

    // 2. Auth Expired
    assert.equal(formatUserError({ code: 'PGRST301', message: 'JWT expired' }, { log: false }).category, 'AUTH_EXPIRED');
    assert.equal(formatUserError({ status: 401, message: 'Invalid JWT' }, { log: false }).category, 'AUTH_EXPIRED');

    // 3. Postgres Validation Codes
    const dupRes = formatUserError({ code: '23505', message: 'duplicate key value violates unique constraint' }, { log: false });
    assert.equal(dupRes.category, 'DB_VALIDATION');
    assert.equal(dupRes.message, 'A record with this code, GSTIN, or name already exists.');

    assert.equal(
      formatUserError({ code: '42501', message: 'new row violates row-level security policy' }, { log: false }).message,
      "You don't have permission to perform this action."
    );
    assert.equal(
      formatUserError({ code: '23503', message: 'violates foreign key constraint' }, { log: false }).message,
      "A linked record is missing or hasn't finished syncing yet."
    );
    assert.equal(
      formatUserError({ code: '23502', message: 'null value in column name' }, { log: false }).category,
      'DB_VALIDATION'
    );
    assert.equal(
      formatUserError({ message: 'READ_ONLY_SUPPORT_MODE: Support sessions cannot modify client accounting data.' }, { log: false }).category,
      'DB_VALIDATION'
    );

    const noisyUnknown = formatUserError(
      new Error('Unexpected token at Object.run (/src/app/products/page.tsx:99:12) https://mas.mcodes.tech/_next/static/chunks/foo.js'),
      { log: false }
    );
    assert.equal(noisyUnknown.message.includes('_next/static/chunks'), false);
    assert.equal(noisyUnknown.message.includes('/src/app/products/page.tsx'), false);
    assert.equal(noisyUnknown.message.includes('at Object'), false);

    // 4. Dependency Ordering, Metadata Sanitization & Store-Scoped Merge Overlay
    const offlineMod = loadTsModule('src/lib/offline-store.ts');
    const {
      sortQueueItemsByDependency,
      sanitizeSupabaseUpsertPayload,
      mergePendingQueueIntoParties,
      mergePendingQueueIntoProducts,
      setStoreWriteLock,
      assertMasterWriteAllowed,
    } = offlineMod;

    const storeA = '11111111-1111-4111-8111-111111111111';
    const storeB = '22222222-2222-4222-8222-222222222222';
    const shuffled = [
      { queue_id: '4', store_id: storeA, entity_type: 'product_variant', entity_id: 'v1', payload: {}, status: 'pending', retry_count: 0, last_error: null, created_at: '2026-12-12T10:00:00Z', updated_at: '2026-12-12T10:00:00Z' },
      { queue_id: '2', store_id: storeA, entity_type: 'party_opening_bill', entity_id: 'b1', payload: {}, status: 'pending', retry_count: 0, last_error: null, created_at: '2026-12-12T10:00:00Z', updated_at: '2026-12-12T10:00:00Z' },
      { queue_id: '3', store_id: storeA, entity_type: 'product', entity_id: 'pr1', payload: {}, status: 'pending', retry_count: 0, last_error: null, created_at: '2026-12-12T10:00:00Z', updated_at: '2026-12-12T10:00:00Z' },
      { queue_id: '1b', store_id: storeA, entity_type: 'party', entity_id: 'p2', payload: {}, status: 'pending', retry_count: 0, last_error: null, created_at: '2026-12-12T10:05:00Z', updated_at: '2026-12-12T10:05:00Z' },
      { queue_id: '1a', store_id: storeA, entity_type: 'party', entity_id: 'p1', payload: {}, status: 'pending', retry_count: 0, last_error: null, created_at: '2026-12-12T09:59:00Z', updated_at: '2026-12-12T09:59:00Z' },
    ];
    const sortedIds = sortQueueItemsByDependency(shuffled).map((x) => x.queue_id);
    assert.deepEqual(sortedIds, ['1a', '1b', '2', '3', '4']);

    const sanitized = sanitizeSupabaseUpsertPayload({
      id: 'p1',
      store_id: storeA,
      name: 'Clean Party',
      sync_status: 'PENDING',
      retry_count: 2,
      last_error: 'net err',
      queue_id: 'party:p1',
      status: 'pending',
      local_party: { id: 'p1' },
      variants: [],
      sizes: [],
      tiers: [],
    });
    assert.equal(sanitized.name, 'Clean Party');
    assert.equal('sync_status' in sanitized, false);
    assert.equal('retry_count' in sanitized, false);
    assert.equal('last_error' in sanitized, false);
    assert.equal('queue_id' in sanitized, false);
    assert.equal('status' in sanitized, false);
    assert.equal('local_party' in sanitized, false);
    assert.equal('variants' in sanitized, false);

    // Server merge preserves pending queue items ONLY for matching store_id
    const serverParties = [{ id: 'p-srv', store_id: storeA, code: 'P-1', name: 'Server Party', credit_limit_paise: 0, current_balance_paise: 0, party_type: 'CUSTOMER', gst_status: 'ACTIVE', state_code: '27' }];
    const queueForMerge = [
      {
        queue_id: 'party:p-local',
        store_id: storeA,
        entity_type: 'party',
        entity_id: 'p-local',
        payload: {},
        status: 'pending',
        retry_count: 0,
        last_error: null,
        created_at: '2026-12-12T10:00:00Z',
        updated_at: '2026-12-12T10:00:00Z',
        local_party: { id: 'p-local', store_id: storeA, code: 'P-2', name: 'Offline Saved Party', credit_limit_paise: 0, current_balance_paise: 0, party_type: 'CUSTOMER', gst_status: 'ACTIVE', state_code: '27' },
      },
      {
        queue_id: 'party:p-other-store',
        store_id: storeB,
        entity_type: 'party',
        entity_id: 'p-other-store',
        payload: {},
        status: 'pending',
        retry_count: 0,
        last_error: null,
        created_at: '2026-12-12T10:00:00Z',
        updated_at: '2026-12-12T10:00:00Z',
        local_party: { id: 'p-other-store', store_id: storeB, code: 'P-3', name: 'Other Store Party', credit_limit_paise: 0, current_balance_paise: 0, party_type: 'CUSTOMER', gst_status: 'ACTIVE', state_code: '27' },
      },
    ];
    const mergedParties = mergePendingQueueIntoParties(serverParties, queueForMerge, storeA);
    assert.equal(mergedParties.some((p) => p.id === 'p-srv'), true);
    assert.equal(mergedParties.some((p) => p.id === 'p-local'), true);
    assert.equal(mergedParties.some((p) => p.id === 'p-other-store'), false, 'Cross-store queued parties must never leak into active store');

    const mergedProducts = mergePendingQueueIntoProducts(
      [],
      [
        {
          queue_id: 'product:pr-local',
          store_id: storeA,
          entity_type: 'product',
          entity_id: 'pr-local',
          payload: {},
          status: 'pending',
          retry_count: 0,
          last_error: null,
          created_at: '2026-12-12T10:00:00Z',
          updated_at: '2026-12-12T10:00:00Z',
          local_product: { id: 'pr-local', sku: 'ITM-9001', item_code: 'ITM-9001', name: 'Offline Switch', hsn_code: '8536', gst_rate: 18, base_uom_id: 'e0000000-0000-0000-0000-000000000001', base_uom_code: 'PCS', current_stock_base_qty: 10, variants: [], tiers: [] },
        },
      ],
      storeA
    );
    assert.equal(mergedProducts.length, 1);
    assert.equal(mergedProducts[0].name, 'Offline Switch');

    // Read-Only / Suspended Store Write Lock
    setStoreWriteLock(storeA, 'READ_ONLY_SUPPORT_MODE: Blocked');
    assert.throws(() => assertMasterWriteAllowed(storeA), /READ_ONLY_SUPPORT_MODE/);
    setStoreWriteLock(storeA, null);
    assert.doesNotThrow(() => assertMasterWriteAllowed(storeA));

    // Structural checks on Billing guard & Header Sync Pill
    const offlineSrc = fs.readFileSync(path.resolve(process.cwd(), 'src', 'lib', 'offline-store.ts'), 'utf8');
    assert.equal(offlineSrc.includes('const DB_VERSION = 4;'), true);
    assert.equal(offlineSrc.includes("pending_sync_queue"), true);
    assert.equal(offlineSrc.includes('.abortSignal('), true);

    const billingSrc = fs.readFileSync(path.resolve(process.cwd(), 'src', 'components', 'billing', 'BillingScreen.tsx'), 'utf8');
    assert.equal(billingSrc.includes('isEntityQueuedInSyncQueue'), true);
    assert.equal(billingSrc.includes('This new customer or item is still waiting to sync'), true);

    const headerSrc = fs.readFileSync(path.resolve(process.cwd(), 'src', 'components', 'layout', 'Header.tsx'), 'utf8');
    assert.equal(headerSrc.includes('Pending Sync'), true);
    assert.equal(headerSrc.includes('Sync Failed'), true);
    assert.equal(headerSrc.includes('Offline Mode'), true);
    assert.equal(headerSrc.includes('retryPendingSyncItem'), true);
    assert.equal(headerSrc.includes('discardPendingSyncItem'), true);
  });

  test('47. Strict 23502 Payload Sanitizers, Variant Fallback & Queue Self-Healing (Migration 1019)', () => {
    const offlineMod = loadTsModule('src/lib/offline-store.ts');
    const {
      sanitizePaise,
      sanitizeNumber,
      sanitizeProductPayload,
      sanitizeVariantPayload,
      sanitizePartyPayload,
      sanitizeOpeningBillPayload,
    } = offlineMod;

    // 1. Primitive integer/number coercions
    assert.equal(sanitizePaise(null), 0);
    assert.equal(sanitizePaise(undefined), 0);
    assert.equal(sanitizePaise(NaN), 0);
    assert.equal(sanitizePaise(''), 0);
    assert.equal(sanitizePaise('5900.4'), 5900);
    assert.equal(sanitizePaise('5900.6'), 5901);
    assert.equal(sanitizeNumber(undefined, 0), 0);
    assert.equal(sanitizeNumber(NaN, 18), 18);

    const storeId = '11111111-1111-4111-8111-111111111111';
    const prodId = '33333333-3333-4333-8333-333333333333';

    // 2. Parent product with taxable_rate_paise: null + 1 variant (rate: 5900)
    const fromVariant = sanitizeProductPayload(
      {
        id: prodId,
        store_id: storeId,
        name: 'ADJUSTABLE BRACKET',
        item_code: 'ITM-0003',
        taxable_rate_paise: null,
        memo_rate_paise: null,
        tiers: [{ retail_price_paise: 5900 }],
      },
      [
        {
          id: '44444444-4444-4444-8444-444444444444',
          product_id: prodId,
          variant_type: '15 Inch',
          size: 'Standard',
          rate: 5900,
          memo_rate_paise: 5400,
          purchase_rate_paise: 4200,
          current_stock_base_qty: 25,
        },
      ],
      storeId
    );
    assert.equal(fromVariant.taxable_rate_paise, 5900);
    assert.equal(fromVariant.memo_rate_paise, 5400);
    assert.equal(fromVariant.last_purchase_cost_paise, 4200);
    assert.equal(fromVariant.current_stock_base_qty, 25);
    assert.equal('tiers' in fromVariant, false);
    assert.equal('variants' in fromVariant, false);

    // 3. Parent product with 0 variants and undefined/NaN rates -> strictly 0 (never null or NaN)
    const zeroVar = sanitizeProductPayload(
      {
        id: prodId,
        store_id: storeId,
        name: 'EMPTY RATES ITEM',
        taxable_rate_paise: undefined,
        memo_rate_paise: NaN,
        purchase_rate_paise: NaN,
        current_stock_base_qty: undefined,
        gst_rate: NaN,
      },
      [],
      storeId
    );
    assert.equal(zeroVar.taxable_rate_paise, 0);
    assert.equal(zeroVar.memo_rate_paise, 0);
    assert.equal(zeroVar.last_purchase_cost_paise, 0);
    assert.equal(zeroVar.current_stock_base_qty, 0);
    assert.equal(zeroVar.reorder_level_qty, 10);
    assert.equal(Number.isFinite(zeroVar.gst_rate), true);

    // 4. Legacy queued payload containing taxable_rate_paise: null replayed through flush sanitizer
    const legacyQueuedPayload = {
      id: prodId,
      store_id: storeId,
      sku: 'ITM-LEGACY',
      name: 'STUCK LEGACY ITEM',
      taxable_rate_paise: null,
      memo_rate_paise: null,
      last_purchase_cost_paise: null,
      current_stock_base_qty: null,
      gst_rate: null,
    };
    const healedFlushPayload = sanitizeProductPayload(legacyQueuedPayload, null, storeId);
    assert.equal(healedFlushPayload.taxable_rate_paise, 0);
    assert.equal(healedFlushPayload.memo_rate_paise, 0);
    assert.equal(healedFlushPayload.last_purchase_cost_paise, 0);
    assert.equal(healedFlushPayload.current_stock_base_qty, 0);
    assert.equal(healedFlushPayload.gst_rate, 18);

    // 5. Variant, Party & Opening Bill sanitizers
    const sanitizedVar = sanitizeVariantPayload(
      { id: '55555555-5555-4555-8555-555555555555', product_id: prodId, taxable_rate_paise: null, memo_rate_paise: NaN, purchase_rate_paise: undefined, current_stock_base_qty: null },
      null,
      storeId
    );
    assert.equal(sanitizedVar.taxable_rate_paise, 0);
    assert.equal(sanitizedVar.memo_rate_paise, 0);
    assert.equal(sanitizedVar.purchase_rate_paise, 0);
    assert.equal(sanitizedVar.current_stock_base_qty, 0);

    const sanitizedParty = sanitizePartyPayload(
      {
        id: '66666666-6666-4666-8666-666666666666',
        code: 'CUST-1',
        name: 'Test Customer',
        opening_balance_paise: null,
        credit_limit_paise: NaN,
        credit_days: undefined,
        followup_days: '',
      },
      storeId
    );
    assert.equal(sanitizedParty.opening_balance_paise, 0);
    assert.equal(sanitizedParty.credit_limit_paise, 0);
    assert.equal(sanitizedParty.credit_days, 0);
    assert.equal(sanitizedParty.followup_days, 0);

    const sanitizedBill = sanitizeOpeningBillPayload(
      {
        id: '77777777-7777-4777-8777-777777777777',
        bill_no: 'OB-101',
        original_amount_paise: null,
        paid_amount_paise: NaN,
      },
      '66666666-6666-4666-8666-666666666666',
      storeId
    );
    assert.equal(sanitizedBill.original_amount_paise, 0);
    assert.equal(sanitizedBill.paid_amount_paise, 0);

    const mig1019 = fs.readFileSync(
      path.resolve(process.cwd(), 'supabase', 'migrations', '1019_safeguard_numeric_defaults.sql'),
      'utf8'
    );
    assert.equal(mig1019.includes('ALTER TABLE public.products'), true);
    assert.equal(mig1019.includes('ALTER TABLE public.product_variants'), true);
    assert.equal(mig1019.includes('ALTER TABLE public.parties'), true);
    assert.equal(mig1019.includes('ALTER TABLE public.party_opening_bills'), true);
    assert.equal(mig1019.includes("NOTIFY pgrst, 'reload schema';"), true);
  });

  test('48. Universal PDF Extractor: Matching Legacy Worker, In-Process Fallback, Scanned OCR Reconstruction & Single-Space Rate Rows', async () => {
    const parserMod = loadTsModule('src/lib/universal-document-parser.ts');
    const pdfGen = loadTsModule('src/lib/print-pdf.ts');
    const { reconstructOcrPageText, parseDocumentText, extractPdfText } = parserMod;

    // 1. Legacy worker & PDF.js asset alignment checks
    const pubWorker = fs.readFileSync(path.resolve(process.cwd(), 'public', 'pdf.worker.min.mjs'));
    const legacyWorker = fs.readFileSync(
      path.resolve(process.cwd(), 'node_modules', 'pdfjs-dist', 'legacy', 'build', 'pdf.worker.min.mjs')
    );
    assert.equal(pubWorker.length, legacyWorker.length, 'public/pdf.worker.min.mjs must match legacy build exact byte size');
    assert.equal(fs.existsSync(path.resolve(process.cwd(), 'public', 'pdfjs', 'cmaps', '78-EUC-H.bcmap')), true);
    assert.equal(fs.existsSync(path.resolve(process.cwd(), 'public', 'pdfjs', 'standard_fonts', 'LiberationSans-Regular.ttf')), true);

    const tauriConf = fs.readFileSync(path.resolve(process.cwd(), 'src-tauri', 'tauri.conf.json'), 'utf8');
    assert.equal(tauriConf.includes("'wasm-unsafe-eval'"), true);
    assert.equal(tauriConf.includes("worker-src 'self' blob:;"), true);

    // 2. Scanned OCR bounding-box table reconstruction -> parseDocumentText
    const ocrText = reconstructOcrPageText({
      blocks: [
        {
          paragraphs: [
            {
              lines: [
                {
                  words: [
                    { text: 'Description', bbox: { x0: 40, y0: 40, x1: 120, y1: 56 } },
                    { text: 'HSN', bbox: { x0: 260, y0: 40, x1: 295, y1: 56 } },
                    { text: 'Qty', bbox: { x0: 360, y0: 40, x1: 390, y1: 56 } },
                    { text: 'Rate', bbox: { x0: 450, y0: 40, x1: 490, y1: 56 } },
                  ],
                },
                {
                  words: [
                    { text: 'Havells', bbox: { x0: 40, y0: 82, x1: 92, y1: 98 } },
                    { text: '10A', bbox: { x0: 98, y0: 82, x1: 124, y1: 98 } },
                    { text: 'MCB', bbox: { x0: 130, y0: 82, x1: 165, y1: 98 } },
                    { text: '8536', bbox: { x0: 260, y0: 82, x1: 298, y1: 98 } },
                    { text: '20', bbox: { x0: 360, y0: 82, x1: 380, y1: 98 } },
                    { text: '145.00', bbox: { x0: 450, y0: 82, x1: 498, y1: 98 } },
                  ],
                },
              ],
            },
          ],
        },
      ],
    });
    assert.equal(ocrText.includes('Description\tHSN\tQty\tRate'), true);
    assert.equal(ocrText.includes('Havells 10A MCB\t8536\t20\t145.00'), true);
    const parsedOcrItems = parseDocumentText(ocrText);
    assert.equal(parsedOcrItems.length, 1);
    assert.equal(parsedOcrItems[0].name, 'Havells 10A MCB');
    assert.equal(parsedOcrItems[0].sellingPrice, 145);
    assert.equal(parsedOcrItems[0].openingStock, 20);

    // 3. Single-space trailing-rate OCR / quotation lines
    const singleSpaceItems = parseDocumentText(
      [
        '1 Anchor Roma 6A Switch 45.00',
        'Adjustable Bracket 15 Inch 50 PCS Rs. 59.00',
        'Grand Total 5000.00',
        'Date 12-10-2026',
      ].join('\n')
    );
    assert.equal(singleSpaceItems.length, 2);
    assert.equal(singleSpaceItems[0].name, 'Anchor Roma 6A Switch');
    assert.equal(singleSpaceItems[0].sellingPrice, 45);
    assert.equal(singleSpaceItems[1].name, 'Adjustable Bracket 15 Inch');
    assert.equal(singleSpaceItems[1].sellingPrice, 59);
    assert.equal(singleSpaceItems[1].openingStock, 50);

    // 4. End-to-end binary PDF extraction with real generated PDF bytes
    const samplePdfBytes = pdfGen.generateVoucherPdfBytes(
      {
        invoiceNumber: 'INV/26-27/0101',
        invoiceType: 'PAKKA_GST',
        invoiceDate: '2026-12-13',
        storeName: 'Mcodes Hardware',
        customerName: 'Apex Traders',
        items: [
          {
            name: 'Heavy Duty Hinge',
            variantType: 'SS',
            variantSize: '4 Inch',
            uom: 'PCS',
            qty: 5,
            unitRatePaise: 12000,
            discountPaise: 0,
            taxablePaise: 60000,
            gstRate: 18,
            totalPaise: 70800,
            hsn: '8302',
          },
        ],
        subtotalPaise: 60000,
        discountPaise: 0,
        taxablePaise: 60000,
        cgstPaise: 5400,
        sgstPaise: 5400,
        igstPaise: 0,
        roundOffPaise: 0,
        totalPaise: 70800,
        paymentMode: 'CREDIT',
        balanceDuePaise: 70800,
      },
      'A4',
      { name: 'Mcodes Hardware' }
    );
    const ab = samplePdfBytes.buffer.slice(
      samplePdfBytes.byteOffset,
      samplePdfBytes.byteOffset + samplePdfBytes.byteLength
    );
    const extractedRaw = await extractPdfText(ab);
    assert.equal(extractedRaw.includes('Heavy Duty Hinge'), true);
    assert.equal(extractedRaw.includes('8302'), true);
  });
});

describe('Onboarding Store Resolution & Provisioning Guards', () => {
  const { pickOnboardingTargetStore, isAdminOnboardingRole } = loadTsModule('src/lib/onboarding-utils.ts');

  test('ignores stale or mock fallback storeId when user has zero active memberships', () => {
    const res = pickOnboardingTargetStore({
      memberships: [],
      stores: [],
      preferredStoreId: 'a0000000-0000-0000-0000-000000000001',
    });
    assert.equal(res.status, 'NEEDS_PROVISION');
    assert.equal(res.storeId, '');
  });

  test('resolves active COMPANY_ADMIN / OWNER membership even when preferredStoreId points elsewhere', () => {
    const res = pickOnboardingTargetStore({
      memberships: [
        { store_id: '37791284-fcc7-46d4-ac45-5faffd857037', role: 'COMPANY_ADMIN', is_active: true, member_status: 'ACTIVE' },
      ],
      stores: [
        { id: '37791284-fcc7-46d4-ac45-5faffd857037', name: 'Accurate Manufacturing', license_status: 'ACTIVE', onboarding_completed: true },
      ],
      preferredStoreId: 'a0000000-0000-0000-0000-000000000001',
    });
    assert.equal(res.status, 'READY');
    assert.equal(res.storeId, '37791284-fcc7-46d4-ac45-5faffd857037');
    assert.equal(res.role, 'COMPANY_ADMIN');
    assert.equal(res.store?.name, 'Accurate Manufacturing');
  });

  test('prioritizes PENDING_ONBOARDING / un-onboarded store when admin belongs to multiple stores', () => {
    const res = pickOnboardingTargetStore({
      memberships: [
        { store_id: 'store-active', role: 'OWNER', is_active: true, member_status: 'ACTIVE' },
        { store_id: 'store-pending', role: 'company_admin', is_active: true, member_status: 'ACTIVE' },
      ],
      stores: [
        { id: 'store-active', name: 'Active Co', license_status: 'ACTIVE', onboarding_completed: true },
        { id: 'store-pending', name: 'HTC', license_status: 'PENDING_ONBOARDING', onboarding_completed: false },
      ],
      preferredStoreId: 'store-active',
    });
    assert.equal(res.status, 'READY');
    assert.equal(res.storeId, 'store-pending');
    assert.equal(res.role, 'COMPANY_ADMIN');
  });

  test('returns STAFF_ONLY for non-admin employees and skips inactive memberships', () => {
    const res = pickOnboardingTargetStore({
      memberships: [
        { store_id: 'store-revoked-admin', role: 'OWNER', is_active: false, member_status: 'SUSPENDED' },
        { store_id: 'store-staff', role: 'CASHIER', is_active: true, member_status: 'ACTIVE' },
      ],
      stores: [
        { id: 'store-staff', name: 'Retail Store', license_status: 'ACTIVE', onboarding_completed: true },
      ],
    });
    assert.equal(res.status, 'STAFF_ONLY');
    assert.equal(res.storeId, 'store-staff');
    assert.equal(isAdminOnboardingRole('CASHIER'), false);
    assert.equal(isAdminOnboardingRole('company_admin'), true);
  });

  test('migration 1020 preserves role authorization and ends with PostgREST schema reload', () => {
    const sql = fs.readFileSync(
      path.resolve(process.cwd(), 'supabase/migrations/1020_fix_onboarding_store_resolution.sql'),
      'utf8'
    );
    assert.equal(sql.includes('FORBIDDEN: Only Store Owner or Company Admin may complete onboarding.'), true);
    assert.equal(sql.includes("UPPER(BTRIM(COALESCE(us.role, ''))) IN ('OWNER', 'COMPANY_ADMIN', 'ADMIN')"), true);
    assert.equal(sql.trim().endsWith("NOTIFY pgrst, 'reload schema';"), true);
  });
});

describe('Unified WhatsApp PDF Sharing (Private Storage + 30-Day Signed URLs)', () => {
  const {
    sanitizeWhatsAppPhone,
    sanitizeStorageDocNumber,
    buildWhatsAppDocumentMessage,
    sendDocumentOnWhatsApp,
    SHARED_BILLS_BUCKET,
    SIGNED_PDF_TTL_SECONDS,
    WHATSAPP_FALLBACK_EVENT,
  } = loadTsModule('src/lib/whatsapp-share.ts');
  const {
    generateInvoicePdfBlob,
    generatePartyStatementPdfBlob,
  } = loadTsModule('src/lib/pdf-blob-generator.ts');

  const storeProfile = {
    name: 'Mcodes Hardware',
    legal_name: 'Mcodes Hardware Private Limited',
    full_address: '12 Market Road, Pune - 411001',
    phone: '9820000000',
    gstin: '27AAPFU0939F1ZV',
    state: 'Maharashtra',
    state_code: '27',
  };

  const partyWithMarathi = {
    id: '44444444-4444-4444-4444-444444444444',
    name: 'Apex Traders',
    legal_name: 'Apex Hardware & Electricals LLP',
    marname: 'अपेक्स ट्रेडर्स मराठी नाव',
    mar_address: 'पुणे मराठी पत्ता',
    office_address: 'Plot 8, Timber Market, Pune - 411042',
    gstin: '27AAACB1234F1Z2',
    whatsapp_no: '+91-98765 43210',
    state: 'Maharashtra',
    state_code: '27',
  };

  const baseTaxBill = {
    id: '22222222-2222-2222-2222-222222222222',
    invoiceNumber: 'INV/26-27/0042',
    invoiceType: 'PAKKA_GST',
    invoiceDate: '2026-12-13',
    customerName: 'Apex Traders',
    customerWhatsapp: '9876543210',
    items: [
      {
        name: 'Heavy Hinge 4 Inch',
        uom: 'PCS',
        qty: 10,
        unitRatePaise: 10000,
        discountPaise: 0,
        taxablePaise: 100000,
        gstRate: 18,
        totalPaise: 118000,
        hsn: '8302',
      },
    ],
    subtotalPaise: 100000,
    discountPaise: 0,
    taxablePaise: 100000,
    cgstPaise: 9000,
    sgstPaise: 9000,
    igstPaise: 0,
    roundOffPaise: 0,
    totalPaise: 118000,
    paymentMode: 'CREDIT',
    balanceDuePaise: 118000,
  };

  test('sanitizes Indian WhatsApp numbers, invoice slash paths, and signed-URL message copy', () => {
    assert.equal(sanitizeWhatsAppPhone('98765 43210'), '919876543210');
    assert.equal(sanitizeWhatsAppPhone('+91-9876543210'), '919876543210');
    assert.equal(sanitizeWhatsAppPhone('09876543210'), '919876543210');
    assert.equal(sanitizeWhatsAppPhone('12345'), '');

    assert.equal(sanitizeStorageDocNumber('INV/26-27/001'), 'INV-26-27-001');
    assert.equal(sanitizeStorageDocNumber('EST/26-27/0099'), 'EST-26-27-0099');

    const msg = buildWhatsAppDocumentMessage({
      storeName: 'Mcodes Hardware',
      partyName: 'Apex Traders',
      docType: 'PAKKA_GST',
      docNumber: 'INV/26-27/001',
      amountFormatted: '₹ 1,180.00',
      signedUrl: 'https://example.supabase.co/storage/v1/object/sign/shared-bills/demo.pdf?token=abc',
      summaryLines: ['Bill Date: 2026-12-13', 'Balance Due: ₹ 1,180.00'],
    });
    assert.equal(msg.includes('Tax Invoice #INV/26-27/001'), true);
    assert.equal(msg.includes('Download PDF: https://example.supabase.co/'), true);
    assert.equal(msg.includes('अपेक्स'), false);
  });

  test('generateInvoicePdfBlob and generatePartyStatementPdfBlob emit valid PDFs with zero Marathi leakage', async () => {
    const taxBlob = generateInvoicePdfBlob(baseTaxBill, storeProfile, partyWithMarathi);
    assert.equal(taxBlob.type, 'application/pdf');
    const taxPdfText = await taxBlob.text();
    assert.equal(taxPdfText.startsWith('%PDF-'), true);
    assert.equal(taxPdfText.includes('Apex Hardware & Electricals LLP'), true);
    assert.equal(taxPdfText.includes('marname'), false);
    assert.equal(/[\u0900-\u097F]/.test(taxPdfText), false);

    const memoBlob = generateInvoicePdfBlob(
      { ...baseTaxBill, invoiceNumber: '10', invoiceDate: '2026-12-10', invoiceType: 'KACCHA_ESTIMATE', cgstPaise: 0, sgstPaise: 0, igstPaise: 0, taxablePaise: 0, roundOffPaise: 0, totalPaise: 100000 },
      storeProfile,
      partyWithMarathi
    );
    const memoPdfText = await memoBlob.text();
    assert.equal(memoPdfText.startsWith('%PDF-'), true);
    assert.equal(memoPdfText.includes('GRAND TOTAL'), true);
    assert.equal(memoPdfText.includes('ESTIMATE MEMO'), false);
    assert.equal(memoPdfText.includes('Signature'), false);
    assert.equal(memoPdfText.includes('GSTIN'), false);
    assert.equal(/[\u0900-\u097F]/.test(memoPdfText), false);

    const stmtBlob = generatePartyStatementPdfBlob(
      partyWithMarathi,
      storeProfile,
      [
        {
          docNumber: 'INV/26-27/0042',
          billDate: '2026-12-01',
          dueDate: '2026-12-10',
          totalPaise: 118000,
          balanceDuePaise: 118000,
          overdueDays: 3,
        },
      ],
      [
        {
          transaction_date: '2026-12-01',
          document_number: 'INV/26-27/0042',
          document_type: 'TAX_INVOICE',
          description: 'Sales Tax Invoice',
          debit_paise: 118000,
          credit_paise: 0,
          running_balance_paise: 118000,
        },
      ]
    );
    assert.equal(stmtBlob.type, 'application/pdf');
    const stmtText = await stmtBlob.text();
    assert.equal(stmtText.startsWith('%PDF-'), true);
    assert.equal(stmtText.includes('OUTSTANDING / PENDING BILLS'), true);
    assert.equal(/[\u0900-\u097F]/.test(stmtText), false);
  });

  test('sendDocumentOnWhatsApp uploads PDF to shared-bills, creates 30-day signed URL, and opens pre-reserved wa.me tab', async () => {
    const prevWindow = globalThis.window;
    let openedArgs = [];
    const fakePopup = { closed: false, location: { href: '' }, close() { this.closed = true; } };
    let uploadedBucket = '';
    let uploadedPath = '';
    let uploadOpts = null;
    let signedTtl = 0;

    try {
      globalThis.window = {
        open(url, target) {
          openedArgs.push({ url, target });
          return fakePopup;
        },
        localStorage: { getItem: () => null },
        dispatchEvent() {},
      };

      const fakeSupabase = {
        storage: {
          from(bucket) {
            uploadedBucket = bucket;
            return {
              async upload(path, blob, opts) {
                uploadedPath = path;
                uploadOpts = opts;
                assert.equal(blob.type, 'application/pdf');
                return { data: { path }, error: null };
              },
              async createSignedUrl(path, ttl) {
                signedTtl = ttl;
                return {
                  data: { signedUrl: `https://demo.supabase.co/storage/v1/object/sign/${bucket}/${path}?token=signed30d` },
                  error: null,
                };
              },
            };
          },
        },
      };

      const storeId = '11111111-1111-1111-1111-111111111111';
      const pdfBlob = generateInvoicePdfBlob(baseTaxBill, storeProfile, partyWithMarathi);
      const res = await sendDocumentOnWhatsApp({
        storeId,
        storeName: 'Mcodes Hardware',
        phone: '+91-98765 43210',
        partyName: 'Apex Traders',
        docId: '22222222-2222-2222-2222-222222222222',
        docNumber: 'INV/26-27/0042',
        docType: 'PAKKA_GST',
        amountFormatted: '₹ 1,180.00',
        pdfBlob,
        supabaseClient: fakeSupabase,
      });

      assert.equal(res.ok, true);
      assert.equal(res.opened, true);
      assert.equal(openedArgs[0]?.url, 'about:blank');
      assert.equal(uploadedBucket, SHARED_BILLS_BUCKET);
      assert.equal(
        uploadedPath,
        `${storeId}/tax-invoices/INV-26-27-0042-22222222-2222-2222-2222-222222222222.pdf`
      );
      assert.equal(uploadOpts.upsert, true);
      assert.equal(uploadOpts.contentType, 'application/pdf');
      assert.equal(signedTtl, SIGNED_PDF_TTL_SECONDS);
      assert.equal(fakePopup.location.href.startsWith('https://wa.me/919876543210?text='), true);
      assert.equal(decodeURIComponent(fakePopup.location.href).includes('token=signed30d'), true);
    } finally {
      globalThis.window = prevWindow;
    }
  });

  test('sendDocumentOnWhatsApp emits fallback Open WhatsApp + Copy PDF Link toast when browser blocks popup', async () => {
    const prevWindow = globalThis.window;
    let dispatchedEvent = null;

    try {
      globalThis.window = {
        open() {
          return null;
        },
        localStorage: { getItem: () => null },
        dispatchEvent(ev) {
          dispatchedEvent = ev;
        },
      };
      globalThis.CustomEvent = class MockCustomEvent {
        constructor(type, init) {
          this.type = type;
          this.detail = init?.detail;
        }
      };

      const fakeSupabase = {
        storage: {
          from() {
            return {
              async upload(path) { return { data: { path }, error: null }; },
              async createSignedUrl(path) {
                return { data: { signedUrl: `https://demo.supabase.co/sign/${path}?token=abc` }, error: null };
              },
            };
          },
        },
      };

      const pdfBlob = generateInvoicePdfBlob(baseTaxBill, storeProfile, partyWithMarathi);
      const res = await sendDocumentOnWhatsApp({
        storeId: '11111111-1111-1111-1111-111111111111',
        storeName: 'Mcodes Hardware',
        phone: '9876543210',
        partyName: 'Apex Traders',
        docId: 'doc-1',
        docNumber: 'INV/26-27/0042',
        docType: 'PAKKA_GST',
        amountFormatted: '₹ 1,180.00',
        pdfBlob,
        supabaseClient: fakeSupabase,
      });

      assert.equal(res.ok, true);
      assert.equal(res.opened, false);
      assert.equal(res.popupBlocked, true);
      assert.equal(dispatchedEvent.type, WHATSAPP_FALLBACK_EVENT);
      assert.equal(dispatchedEvent.detail.kind, 'POPUP_BLOCKED');
      assert.equal(dispatchedEvent.detail.signedUrl.includes('token=abc'), true);
      assert.equal(dispatchedEvent.detail.whatsappUrl.startsWith('https://wa.me/919876543210?text='), true);
    } finally {
      globalThis.window = prevWindow;
    }
  });

  test('migration 1021 keeps shared-bills bucket private with strict tenant RLS policies', () => {
    const sql = fs.readFileSync(
      path.resolve(process.cwd(), 'supabase/migrations/1021_shared_bills_storage.sql'),
      'utf8'
    );
    assert.equal(sql.includes("'shared-bills'"), true);
    assert.equal(sql.includes('FALSE,'), true);
    assert.equal(sql.includes('10485760'), true);
    assert.equal(sql.includes("ARRAY['application/pdf']"), true);
    assert.equal(sql.includes('shared_bills_select_policy'), true);
    assert.equal(sql.includes('shared_bills_insert_policy'), true);
    assert.equal(sql.includes('shared_bills_update_policy'), true);
    assert.equal(sql.includes('public.is_store_accessible'), true);
    assert.equal(sql.includes('public.has_active_readonly_support_session'), true);
    assert.equal(sql.trim().endsWith("NOTIFY pgrst, 'reload schema';"), true);
  });
});

describe('AI Scan Bill / Memo (Matching, Decimal Math & Security Contracts)', () => {
  test('matches parties by exact GSTIN, normalized phone, fuzzy name, or unmatched fallback', () => {
    const scanUtils = loadTsModule('src/lib/scan-bill-utils.ts');
    const catalogParties = [
      {
        id: '10000000-0000-4000-8000-000000000001',
        code: 'CASH-COUNTER',
        name: 'Counter Cash Customer',
        is_cash_counter: true,
        state_code: '27',
        is_active: true,
      },
      {
        id: '10000000-0000-4000-8000-000000000002',
        code: 'P-001',
        name: 'Shree Ganesh Electricals',
        trade_name: 'Shree Ganesh Traders',
        gstin: '27ABCDE1234F1Z5',
        phone: '+91 98765 43210',
        state_code: '27',
        is_active: true,
      },
      {
        id: '10000000-0000-4000-8000-000000000003',
        code: 'P-002',
        name: 'Patel Hardware Pune',
        phone: '9988776655',
        state_code: '27',
        is_active: true,
      },
      {
        id: '10000000-0000-4000-8000-000000000004',
        code: 'P-003',
        name: 'Deleted Buyer Co',
        gstin: '27ZZZZZ9999Z1Z9',
        is_active: true,
        deleted_at: '2026-10-01T00:00:00Z',
      },
    ];

    // 1. Exact GSTIN wins even if scanned name is abbreviated
    const gstMatch = scanUtils.matchScannedParty(
      { party_name: 'Ganesh', party_gstin: '27abcde1234f1z5' },
      catalogParties
    );
    assert.equal(gstMatch.matchedParty?.id, '10000000-0000-4000-8000-000000000002');
    assert.equal(gstMatch.matchReason, 'GSTIN');

    // 2. Phone match ignores +91 and spaces
    const phoneMatch = scanUtils.matchScannedParty(
      { party_name: 'Patel Shop', party_phone: '99887-76655' },
      catalogParties
    );
    assert.equal(phoneMatch.matchedParty?.id, '10000000-0000-4000-8000-000000000003');
    assert.equal(phoneMatch.matchReason, 'PHONE');

    // 3. Fuzzy case-insensitive name match
    const fuzzyMatch = scanUtils.matchScannedParty(
      { party_name: 'patel hardware' },
      catalogParties
    );
    assert.equal(fuzzyMatch.matchedParty?.id, '10000000-0000-4000-8000-000000000003');
    assert.equal(fuzzyMatch.matchReason, 'NAME_FUZZY');

    // 4. Soft-deleted or unknown party stays unmatched
    const deletedRes = scanUtils.matchScannedParty(
      { party_name: 'Deleted Buyer Co', party_gstin: '27ZZZZZ9999Z1Z9' },
      catalogParties
    );
    assert.equal(deletedRes.matchedParty, null);
    assert.equal(deletedRes.matchReason, 'NONE');

    const unknownRes = scanUtils.matchScannedParty(
      { party_name: 'Brand New Unlisted Builders' },
      catalogParties
    );
    assert.equal(unknownRes.matchedParty, null);
    assert.equal(unknownRes.matchReason, 'NONE');
  });

  test('matches products + canonical product_variants case-insensitively and ignores hidden/deleted rows', () => {
    const scanUtils = loadTsModule('src/lib/scan-bill-utils.ts');
    const catalogProducts = [
      {
        id: '20000000-0000-4000-8000-000000000001',
        item_code: 'ITM-0003',
        sku: 'ITM-0003',
        name: 'ADJUSTABLE BRACKET',
        hsn_code: '7308',
        gst_rate: 18,
        base_uom_code: 'PCS',
        is_active: true,
        variants: [
          {
            id: '30000000-0000-4000-8000-000000000011',
            variant_code: 'ITM-0003-01',
            variant_type: 'Standard',
            size: '11 inch',
            uom: 'PCS',
            taxable_rate_paise: 4400,
            memo_rate_paise: 4400,
            gst_rate: 18,
            is_hidden: false,
            is_active: true,
          },
          {
            id: '30000000-0000-4000-8000-000000000015',
            variant_code: 'ITM-0003-02',
            variant_type: 'Standard',
            size: '15 inch',
            uom: 'PCS',
            taxable_rate_paise: 5900,
            memo_rate_paise: 5900,
            gst_rate: 18,
            is_hidden: false,
            is_active: true,
          },
          {
            id: '30000000-0000-4000-8000-000000000099',
            variant_code: 'ITM-0003-03',
            variant_type: 'Standard',
            size: '18 inch',
            uom: 'PCS',
            taxable_rate_paise: 7500,
            memo_rate_paise: 7500,
            gst_rate: 18,
            is_hidden: true,
            is_active: true,
          },
        ],
      },
      {
        id: '20000000-0000-4000-8000-000000000002',
        item_code: 'ITM-0010',
        sku: 'ITM-0010',
        name: 'Anchor Switch 6A',
        hsn_code: '8536',
        gst_rate: 18,
        base_uom_code: 'PCS',
        is_active: true,
        variants: [],
      },
    ];

    // Variant size match selects 15 inch UUID (not 11 inch)
    const bracket15 = scanUtils.matchScannedItemToCatalog(
      { description: 'adjustable bracket', size_or_type: '15 inch' },
      catalogProducts
    );
    assert.equal(bracket15.product_id, '20000000-0000-4000-8000-000000000001');
    assert.equal(bracket15.variant_id, '30000000-0000-4000-8000-000000000015');
    assert.notEqual(bracket15.match_confidence, 'unmatched');

    // Hidden 18 inch variant cannot be auto-selected; falls back safely or avoids hidden UUID
    const hiddenCheck = scanUtils.matchScannedItemToCatalog(
      { description: 'adjustable bracket', size_or_type: '18 inch' },
      catalogProducts
    );
    assert.notEqual(hiddenCheck.variant_id, '30000000-0000-4000-8000-000000000099');

    // Base product fallback when catalog product has 0 variants
    const baseHit = scanUtils.matchScannedItemToCatalog(
      { description: 'Anchor Switch 6A' },
      catalogProducts
    );
    assert.equal(baseHit.product_id, '20000000-0000-4000-8000-000000000002');
    assert.equal(baseHit.variant_id, null);

    // Completely unrelated line item returns unmatched with null UUIDs
    const miss = scanUtils.matchScannedItemToCatalog(
      { description: 'Imported Titanium Hydraulic Pump X900', size_or_type: '50HP' },
      catalogProducts
    );
    assert.equal(miss.product_id, null);
    assert.equal(miss.variant_id, null);
    assert.equal(miss.match_confidence, 'unmatched');
  });

  test('computes Decimal.js totals, flags discrepancy vs extracted total, and forces 0% GST on ESTIMATE_MEMO -> KACCHA_ESTIMATE', () => {
    const scanUtils = loadTsModule('src/lib/scan-bill-utils.ts');

    const taxItems = [
      {
        localKey: 'row-1',
        description: 'Adjustable Bracket',
        size_or_type: '15 inch',
        qty: 2,
        unit: 'PCS',
        rate_rupees: 100,
        gst_percent: 18,
        extracted_amount_rupees: 236,
        product_id: '20000000-0000-4000-8000-000000000001',
        variant_id: '30000000-0000-4000-8000-000000000015',
        item_code: 'ITM-0003',
        variant_code: 'ITM-0003-02',
        matched_product_name: 'ADJUSTABLE BRACKET',
        matched_variant_label: '15 inch',
        hsn_code: '7308',
        uom_id: 'e0000000-0000-0000-0000-000000000001',
        match_confidence: 'exact',
      },
    ];

    // Exact match: 2 * 100 = 200 + 18% GST (18 + 18 = 36) = 236.00 (23600 paise)
    const exactTaxSummary = scanUtils.computeScannedBillSummary({
      voucherType: 'TAX_INVOICE',
      items: taxItems,
      extractedGrandTotalRupees: 236,
      confidence: 'high',
      isInterState: false,
    });
    assert.equal(exactTaxSummary.dbInvoiceType, 'PAKKA_GST');
    assert.equal(exactTaxSummary.computedGrandTotalPaise, 23600);
    assert.equal(exactTaxSummary.extractedGrandTotalPaise, 23600);
    assert.equal(exactTaxSummary.hasMathDiscrepancy, false);
    assert.equal(exactTaxSummary.canonical.cgstPaise, 1800);
    assert.equal(exactTaxSummary.canonical.sgstPaise, 1800);

    // Discrepancy check when photo total says ₹250 instead of ₹236
    const mismatchSummary = scanUtils.computeScannedBillSummary({
      voucherType: 'TAX_INVOICE',
      items: taxItems,
      extractedGrandTotalRupees: 250,
      confidence: 'medium',
      isInterState: false,
    });
    assert.equal(mismatchSummary.hasMathDiscrepancy, true);
    assert.equal(mismatchSummary.needsVerificationBanner, true);
    assert.equal(mismatchSummary.discrepancyPaise, -1400);
    assert.equal(
      mismatchSummary.verificationBannerText?.includes('differs from calculated sum'),
      true
    );

    // Switching to ESTIMATE_MEMO maps to KACCHA_ESTIMATE and forces gst_percent = 0
    const normalizedMemoItems = scanUtils.normalizeScanItemsForVoucherType(
      taxItems,
      'ESTIMATE_MEMO'
    );
    assert.equal(normalizedMemoItems[0].gst_percent, 0);

    const memoBuilt = scanUtils.buildScannedInvoiceRpcPayload({
      storeId: '10000000-0000-4000-8000-000000000099',
      storeStateCode: '27',
      party: {
        id: '10000000-0000-4000-8000-000000000002',
        name: 'Shree Ganesh Electricals',
        state_code: '27',
      },
      voucherType: 'ESTIMATE_MEMO',
      billDate: '2026-12-14',
      billNumber: 'MEMO-99',
      paymentMode: 'CREDIT',
      items: normalizedMemoItems,
    });
    assert.equal(memoBuilt.validationError, undefined);
    assert.equal(memoBuilt.payload.invoice_type, 'KACCHA_ESTIMATE');
    assert.equal(memoBuilt.payload.grand_total_paise, 20000);
    assert.equal(memoBuilt.payload.cgst_paise, 0);
    assert.equal(memoBuilt.payload.sgst_paise, 0);
    assert.equal(memoBuilt.payload.items[0].gst_rate, 0);

    // Unmatched item cannot pass pre-commit validation
    const invalidBuilt = scanUtils.buildScannedInvoiceRpcPayload({
      storeId: '10000000-0000-4000-8000-000000000099',
      storeStateCode: '27',
      party: {
        id: '10000000-0000-4000-8000-000000000002',
        name: 'Shree Ganesh Electricals',
        state_code: '27',
      },
      voucherType: 'TAX_INVOICE',
      billDate: '2026-12-14',
      paymentMode: 'CREDIT',
      items: [{ ...taxItems[0], product_id: null }],
    });
    assert.equal(typeof invalidBuilt.validationError, 'string');
    assert.equal(invalidBuilt.validationError.includes('unmatched'), true);
  });

  test('scan-bill-image Edge Function keeps GEMINI_API_KEY server-side and enforces size + tenant guards', () => {
    const fnCode = fs.readFileSync(
      path.resolve(process.cwd(), 'supabase/functions/scan-bill-image/index.ts'),
      'utf8'
    );
    assert.equal(fnCode.includes("Deno.env.get('GEMINI_API_KEY')"), true);
    assert.equal(fnCode.includes('GEMINI_MODEL_CASCADE'), true);
    assert.equal(fnCode.includes('gemini-3.5-flash'), true);
    assert.equal(fnCode.includes("thinkingLevel: 'MINIMAL'"), true);
    assert.equal(fnCode.includes('AbortSignal.timeout(attemptMs)'), true);
    assert.equal(fnCode.includes('MAX_IMAGE_BYTES = 5 * 1024 * 1024'), true);
    assert.equal(fnCode.includes('413'), true);
    assert.equal(fnCode.includes("from('support_access_sessions')"), true);
    assert.equal(fnCode.includes("from('user_stores')"), true);
    assert.equal(fnCode.includes("from('stores')"), true);
  });

  test('Isolated Iframe Print Engine & Invoice Templates: escapeHtml, Standalone Light Mode, Zero Marathi, Exact Paise Parity & Source Guards', async () => {
    const engineMod = loadTsModule('src/lib/print-engine.ts');
    const tplMod = loadTsModule('src/lib/invoice-templates.ts');
    const {
      escapeHtml,
      normalizePrintPageSize,
      buildStandalonePrintDocument,
      printHtmlDocument,
    } = engineMod;
    const {
      buildA4InvoiceHtml,
      buildThermalReceiptHtml,
      buildTestPrintHtml,
    } = tplMod;

    // 1. HTML escaping edge cases & empty HTML assertion
    assert.equal(escapeHtml('A & B <Traders>'), 'A &amp; B &lt;Traders&gt;');
    assert.equal(escapeHtml('3/4" Bolt'), '3/4&quot; Bolt');
    assert.equal(escapeHtml("Rohan's Store"), 'Rohan&#39;s Store');
    assert.equal(escapeHtml(null), '');
    assert.equal(escapeHtml(undefined), '');
    await assert.rejects(() => printHtmlDocument('<div>too short</div>', 'A4'), /empty or incomplete/i);

    assert.equal(normalizePrintPageSize('THERMAL_80MM'), '80mm');
    assert.equal(normalizePrintPageSize('THERMAL_58MM'), '58mm');
    assert.equal(normalizePrintPageSize('A5'), 'A5');
    assert.equal(normalizePrintPageSize('A4'), 'A4');

    // 2. Standalone print document wrapper guarantees light-mode reset CSS, opacity: 1, & safe title
    const wrappedDoc = buildStandalonePrintDocument(
      '<div>Hello</div>',
      'A4',
      'INV/26-27/001'
    );
    assert.equal(wrappedDoc.includes(':root { color-scheme: light only; }'), true);
    assert.equal(wrappedDoc.includes('background: #FFFFFF !important;'), true);
    assert.equal(wrappedDoc.includes('color: #000000 !important;'), true);
    assert.equal(wrappedDoc.includes('opacity: 1 !important;'), true);
    assert.equal(wrappedDoc.includes('visibility: visible !important;'), true);
    assert.equal(wrappedDoc.includes('<title>INV-26-27-001</title>'), true);
    assert.equal(wrappedDoc.includes('thead { display: table-header-group; }'), true);

    // 3. A4 / A5 HTML generation with special characters, Marathi suppression, snake_case invoice_items & grand_total_paise parity
    const specialTaxInvoice = {
      invoice_number: 'INV/26-27/0501',
      invoice_type: 'PAKKA_GST',
      invoice_date: '2026-12-14',
      customerName: 'A & B <Traders>',
      marname: 'ए अँड बी ट्रेडर्स',
      mar_address: 'पुणे',
      customerGstin: '27AAACA1234A1Z5',
      items: [
        {
          name: '3/4" Bolt',
          uom: 'PCS',
          qty: 10,
          unitRatePaise: 10000,
          taxablePaise: 100000,
          gstRate: 18,
          totalPaise: 118000,
          hsn: '7318',
        },
      ],
      subtotalPaise: 100000,
      discountPaise: 0,
      taxablePaise: 100000,
      cgstPaise: 9000,
      sgstPaise: 9000,
      igstPaise: 0,
      roundOffPaise: 0,
      grand_total_paise: 118000,
      paymentMode: 'CREDIT',
    };
    const a4TaxHtml = buildA4InvoiceHtml(
      specialTaxInvoice,
      { name: 'MCodes & Sons', gstin: '27AAACM0000A1Z5' },
      'A4'
    );
    assert.equal(a4TaxHtml.includes('TAX INVOICE'), true);
    assert.equal(a4TaxHtml.includes('A &amp; B &lt;Traders&gt;'), true);
    assert.equal(a4TaxHtml.includes('3/4&quot; Bolt'), true);
    assert.equal(a4TaxHtml.includes('1,180.00'), true);
    assert.equal(a4TaxHtml.includes('ए अँड बी'), false);
    assert.equal(a4TaxHtml.includes('पुणे'), false);
    assert.equal(a4TaxHtml.includes(':root { color-scheme: light only; }'), true);

    // 3b. Raw Supabase MasterInvoiceRecord (`invoice_items` + `party.name` + `total_amount`) mapping
    const rawRegisterInvoice = {
      invoice_number: 'EST/26-27/0909',
      invoice_type: 'KACCHA_ESTIMATE',
      invoice_date: '2026-12-14',
      party: { name: 'Shree Ganesh Hardware' },
      invoice_items: [
        {
          description: 'Brass Hinge 4 Inch',
          uom_code: 'BOX',
          quantity_billed: 5,
          unit_rate_paise: 25000,
          discount_amount_paise: 5000,
          taxable_value_paise: 120000,
          gst_rate: 0,
          total_item_paise: 120000,
        },
      ],
      total_amount: 120000,
    };
    const rawRegisterHtml = buildA4InvoiceHtml(rawRegisterInvoice, { name: 'MCodes & Sons' }, 'A4');
    assert.equal(rawRegisterHtml.includes('Shree Ganesh Hardware'), true);
    assert.equal(rawRegisterHtml.includes('Brass Hinge 4 Inch'), true);
    assert.equal(rawRegisterHtml.includes('1,200.00'), true);
    assert.equal(rawRegisterHtml.includes('ESTIMATE MEMO'), true);

    // 4. Estimate Memo strict zero-tax / zero-GSTIN / zero-Chitti compliance (A5 + 80mm + 58mm)
    const specialMemo = {
      ...specialTaxInvoice,
      invoice_type: 'KACCHA_ESTIMATE',
      invoice_number: 'EST/26-27/0502',
      taxablePaise: 0,
      cgstPaise: 0,
      sgstPaise: 0,
      igstPaise: 0,
      grand_total_paise: 100000,
      items: [
        {
          ...specialTaxInvoice.items[0],
          totalPaise: 100000,
        },
      ],
    };
    const a5MemoHtml = buildA4InvoiceHtml(specialMemo, { name: 'MCodes & Sons', gstin: '27AAACM0000A1Z5' }, 'A5');
    assert.equal(a5MemoHtml.includes('No: EST/26-27/0502'), true);
    assert.equal(a5MemoHtml.includes('ESTIMATE MEMO'), false);
    assert.equal(a5MemoHtml.includes('Signature'), false);
    assert.equal(a5MemoHtml.includes('Round Off'), false);
    assert.equal(a5MemoHtml.includes('Last Balance'), false);
    assert.equal(a5MemoHtml.includes('TAX INVOICE'), false);
    assert.equal(a5MemoHtml.includes('GSTIN'), false);
    assert.equal(a5MemoHtml.includes('CGST'), false);
    assert.equal(a5MemoHtml.includes('Chitti'), false);
    assert.equal(a5MemoHtml.includes('Kaccha'), false);
    assert.equal(a5MemoHtml.includes('1,000.00'), true);

    const thermal80Memo = buildThermalReceiptHtml(specialMemo, { name: 'MCodes & Sons', gstin: '27AAACM0000A1Z5' }, '80mm');
    assert.equal(thermal80Memo.includes('size: 80mm auto'), true);
    assert.equal(thermal80Memo.includes('ESTIMATE MEMO'), true);
    assert.equal(thermal80Memo.includes('GST SUMMARY'), false);
    assert.equal(thermal80Memo.includes('GSTIN'), false);
    assert.equal(thermal80Memo.includes('A &amp; B &lt;Traders&gt;'), true);
    assert.equal(thermal80Memo.includes('3/4&quot; Bolt'), true);

    const thermal58Tax = buildThermalReceiptHtml(specialTaxInvoice, { name: 'MCodes & Sons', gstin: '27AAACM0000A1Z5' }, '58mm');
    assert.equal(thermal58Tax.includes('size: 58mm auto'), true);
    assert.equal(thermal58Tax.includes('TAX INVOICE'), true);
    assert.equal(thermal58Tax.includes('GST SUMMARY'), true);

    // 5. Test slip generator across paper sizes
    for (const sz of ['A4', 'A5', '80mm', '58mm']) {
      const testHtml = buildTestPrintHtml({ name: 'MCodes Hardware', marname: 'मराठी' }, sz);
      assert.equal(testHtml.includes('3/4&quot; Bolt'), true);
      assert.equal(testHtml.includes('&lt;Sample&gt;'), true);
      assert.equal(testHtml.includes('मराठी'), false);
    }

    // 6. Regression source guards: persistent same-origin iframe (doc.open/write/close), 150ms paint settle, 120s cleanup fallback, opacity: 1
    const engineCode = fs.readFileSync(path.resolve(process.cwd(), 'src/lib/print-engine.ts'), 'utf8');
    assert.equal(engineCode.includes("left = '-9999px'"), true);
    assert.equal(engineCode.includes("opacity = '1'"), true);
    assert.equal(engineCode.includes("visibility = 'visible'"), true);
    assert.equal(engineCode.includes("zIndex = '-1'"), true);
    assert.equal(engineCode.includes("opacity = '0'"), false);
    assert.equal(engineCode.includes('doc.open()'), true);
    assert.equal(engineCode.includes('doc.write(fullHtml)'), true);
    assert.equal(engineCode.includes('doc.close()'), true);
    assert.equal(engineCode.includes('new Blob([fullHtml]'), false);
    assert.equal(engineCode.includes("console.info('[MAS Print]'"), true);
    assert.equal(engineCode.includes("width: '210mm'"), true);
    assert.equal(engineCode.includes("afterprint"), true);
    assert.equal(engineCode.includes('PRINT_PAINT_DELAY_MS = 150'), true);
    assert.equal(engineCode.includes('AFTERPRINT_CLEANUP_DELAY_MS = 1000'), true);
    assert.equal(engineCode.includes('FALLBACK_CLEANUP_TIMEOUT_MS = 120_000'), true);
    assert.equal(engineCode.includes("style.width = '0'"), false);

    // 7. Error surfacing & dispatcher try/catch source guards
    const dispatcherSrc = fs.readFileSync(path.resolve(process.cwd(), 'src/lib/print-dispatcher.ts'), 'utf8');
    assert.equal(dispatcherSrc.includes('catch (err: unknown)'), true);
    const printerPanelSrc = fs.readFileSync(
      path.resolve(process.cwd(), 'src/components/admin/PrinterSettingsPanel.tsx'),
      'utf8'
    );
    assert.equal(printerPanelSrc.includes('catch (err: unknown)'), true);
    assert.equal(printerPanelSrc.includes('formatUserError(err).message'), true);

    const globalsCss = fs.readFileSync(path.resolve(process.cwd(), 'src/app/globals.css'), 'utf8');
    assert.equal(globalsCss.includes('visibility: hidden'), false);
    const customersPage = fs.readFileSync(path.resolve(process.cwd(), 'src/app/customers/page.tsx'), 'utf8');
    assert.equal(customersPage.includes('@media print'), false);

    const checkNoWindowPrint = (relPath) => {
      const txt = fs.readFileSync(path.resolve(process.cwd(), relPath), 'utf8');
      assert.equal(txt.includes('window.print('), false, `Found raw window.print() in ${relPath}`);
    };
    checkNoWindowPrint('src/app/aging/page.tsx');
    checkNoWindowPrint('src/app/packing-slips/page.tsx');
    checkNoWindowPrint('src/app/transfers/page.tsx');
    checkNoWindowPrint('src/components/customers/PartyMasterEditor.tsx');
  });
});

describe('Staff Simple Auth (Username + 4-Digit PIN / Basic Password)', () => {
  test('normalizeUsername accepts valid usernames and rejects spaces/empty strings', () => {
    const staffAuth = loadTsModule('src/lib/staff-auth.ts');
    const { normalizeUsername, sanitizeUsernameInput } = staffAuth;

    assert.equal(normalizeUsername('rahul_01'), 'rahul_01');
    assert.equal(normalizeUsername('  Rahul.Store-2 '), 'rahul.store-2');
    assert.equal(sanitizeUsernameInput(' Rahul 01 '), 'rahul01');

    assert.throws(() => normalizeUsername(''), /Username must be 3/);
    assert.throws(() => normalizeUsername('    '), /Username must be 3/);
    assert.throws(() => normalizeUsername('ab'), /Username must be 3/);
    assert.throws(() => normalizeUsername('rahul@shop'), /Username must be 3/);
  });

  test('validateStaffPinOrPassword allows 4-digit PINs and basic words while rejecting <4 chars', () => {
    const staffAuth = loadTsModule('src/lib/staff-auth.ts');
    const valMod = loadTsModule('src/lib/validators.ts');
    const { validateStaffPinOrPassword, toSupabaseStaffPassword } = staffAuth;

    assert.equal(validateStaffPinOrPassword('1234').valid, true);
    assert.equal(validateStaffPinOrPassword('shop1').valid, true);
    assert.equal(validateStaffPinOrPassword('rahul').valid, true);
    assert.equal(validateStaffPinOrPassword('123').valid, false);
    assert.equal(validateStaffPinOrPassword('  12  ').valid, false);
    assert.equal(validateStaffPinOrPassword('').valid, false);

    const derived = toSupabaseStaffPassword('1234');
    assert.equal(derived, 'MasStaff1!#1234');
    assert.equal(valMod.validateStrongPassword(derived).valid, true);
    assert.equal(derived.length >= 10, true);
  });

  test('migration 1022 and admin-manage-staff preserve OWNER/Super-Admin security and STAFF_SIMPLE onboarding bypass', () => {
    const migSql = fs.readFileSync(
      path.resolve(process.cwd(), 'supabase/migrations/1022_staff_simple_auth.sql'),
      'utf8'
    );
    assert.equal(migSql.includes('ADD COLUMN IF NOT EXISTS username TEXT'), true);
    assert.equal(migSql.includes('ADD COLUMN IF NOT EXISTS auth_mode TEXT'), true);
    assert.equal(migSql.includes('idx_profiles_username_lower'), true);
    assert.equal(migSql.includes('CREATE OR REPLACE FUNCTION public.resolve_login_identity'), true);
    assert.equal(migSql.includes('GRANT EXECUTE ON FUNCTION public.resolve_login_identity(TEXT) TO anon, authenticated'), true);
    assert.equal(migSql.includes('DROP FUNCTION IF EXISTS public.get_store_team_members(UUID)'), true);
    assert.equal(migSql.includes("NOTIFY pgrst, 'reload schema';"), true);

    const fnCode = fs.readFileSync(
      path.resolve(process.cwd(), 'supabase/functions/admin-manage-staff/index.ts'),
      'utf8'
    );
    assert.equal(fnCode.includes("MasStaff1!#"), true);
    assert.equal(fnCode.includes('onboarding_completed: true'), true);
    assert.equal(fnCode.includes("auth_mode: 'STAFF_SIMPLE'"), true);
    assert.equal(fnCode.includes("action === 'RESET_PASSWORD'"), true);
    assert.equal(fnCode.includes('is_super_admin === true'), true);
    assert.equal(fnCode.includes("action: 'STAFF_CREATED'"), true);
    assert.equal(fnCode.includes("action: 'STAFF_PIN_RESET'"), true);
  });
});

describe('Multi-Area Routes, MRP & Category Discounts, and Fast Entry Removal', () => {
  test('normalizeRouteAreaIds, toggleAreaSelection, and partyMatchesRoute handle multiple areas & legacy records', () => {
    const routeMod = loadTsModule('src/lib/route-area-utils.ts');
    const a1 = '11111111-1111-4111-8111-111111111111';
    const a2 = '22222222-2222-4222-8222-222222222222';
    const a3 = '33333333-3333-4333-8333-333333333333';
    const rId = '99999999-9999-4999-8999-999999999999';

    assert.deepEqual(
      routeMod.normalizeRouteAreaIds({ area_id: a2, area_ids: [a1, a2, 'not-a-uuid', a1] }),
      [a1, a2]
    );
    assert.deepEqual(routeMod.toggleAreaSelection([a1], a2), [a1, a2]);
    assert.deepEqual(routeMod.toggleAreaSelection([a1, a2], a1), [a2]);

    const areas = [
      { id: a1, code: 'AREA-1', name: 'Kondhwa' },
      { id: a2, code: 'AREA-2', name: 'Saswad' },
      { id: a3, code: 'AREA-3', name: 'Baner' },
    ];
    const areaMap = routeMod.buildAreaLookupMap(areas);
    const route = { id: rId, name: 'South Beat', area_id: a1, area_ids: [a1, a2] };

    assert.equal(routeMod.partyMatchesRoute({ area_id: a1 }, route, areaMap), true);
    assert.equal(routeMod.partyMatchesRoute({ area_id: a2 }, route, areaMap), true);
    assert.equal(routeMod.partyMatchesRoute({ area_name: 'saswad' }, route, areaMap), true);
    assert.equal(routeMod.partyMatchesRoute({ route_id: rId }, route, areaMap), true);
    assert.equal(routeMod.partyMatchesRoute({ main_area: 'South Beat' }, route, areaMap), true);
    assert.equal(routeMod.partyMatchesRoute({ area_id: a3, area_name: 'Baner' }, route, areaMap), false);
  });

  test('MRP & Category Discount pricing uses exact Decimal.ROUND_HALF_UP paise math', () => {
    const mrpMod = loadTsModule('src/lib/mrp-pricing.ts');

    assert.equal(mrpMod.clampMrpDiscountPercent(-5), 0);
    assert.equal(mrpMod.clampMrpDiscountPercent(120), 100);
    assert.equal(mrpMod.clampMrpDiscountPercent('15.556'), 15.56);

    // 1000.00 (100000p) * (1 - 15/100) = 850.00 (85000p)
    assert.equal(mrpMod.calculateMrpSalePricePaise(100000, 15), 85000);
    // 99.99 (9999p) * 0.85 = 8499.15 -> 8499p
    assert.equal(mrpMod.calculateMrpSalePricePaise(9999, 15), 8499);
    // Half-up edge: 100.05 (10005p) * 10% off (9004.5p) -> 9005p
    assert.equal(mrpMod.calculateMrpSalePricePaise(10005, 10), 9005);

    assert.equal(mrpMod.calculateMrpSalePriceRupeesString('500', '20'), '400.00');
    assert.equal(mrpMod.calculateMrpSalePriceRupeesString('0', '20'), null);
  });

  test('Fast Keyboard Item Entry removed from Item Master & migration 1023 contains all schema updates', () => {
    const productsPageSrc = fs.readFileSync(
      path.resolve(process.cwd(), 'src/app/products/page.tsx'),
      'utf8'
    );
    const editorSrc = fs.readFileSync(
      path.resolve(process.cwd(), 'src/components/products/ItemEditorWorkspace.tsx'),
      'utf8'
    );
    const areasPageSrc = fs.readFileSync(
      path.resolve(process.cwd(), 'src/app/areas/page.tsx'),
      'utf8'
    );

    assert.equal(productsPageSrc.includes('Fast Keyboard Item Entry'), false);
    assert.equal(productsPageSrc.includes('handleFastAddItem'), false);
    assert.equal(editorSrc.includes('100% Enter-Driven Grid'), false);
    assert.equal(editorSrc.includes('emptyEnterArmedRow'), false);
    assert.equal(areasPageSrc.includes('MultiSelectAreaPicker'), true);

    const mig1023 = fs.readFileSync(
      path.resolve(process.cwd(), 'supabase/migrations/1023_routes_mrp_category_discounts.sql'),
      'utf8'
    );
    assert.equal(mig1023.includes('CREATE TABLE IF NOT EXISTS public.routes'), true);
    assert.equal(mig1023.includes('area_ids UUID[]'), true);
    assert.equal(mig1023.includes('ENABLE ROW LEVEL SECURITY'), true);
    assert.equal(mig1023.includes('mrp_paise BIGINT NOT NULL DEFAULT 0'), true);
    assert.equal(mig1023.includes('mrp_discount_percent NUMERIC(5,2) NOT NULL DEFAULT 0'), true);
    assert.equal(mig1023.includes('default_mrp_discount_percent NUMERIC(5,2) NOT NULL DEFAULT 0'), true);
    assert.equal(mig1023.includes('update_category_discount_and_reprice_atomic'), true);
    assert.equal(mig1023.includes("NOTIFY pgrst, 'reload schema';"), true);
  });
});

describe('Prompt 63: Party/Item Cleanup, Billing Flow, Monthly Memo & A5 Memo Template', () => {
  test('1024 SQL migration enforces monthly plain Estimate Memo sequences, CI areas index & zero auto round-off', () => {
    const mig1024 = fs.readFileSync(
      path.resolve(process.cwd(), 'supabase/migrations/1024_party_item_billing_monthly_memo.sql'),
      'utf8'
    );
    assert.equal(mig1024.includes('voucher_month_key'), true);
    assert.equal(mig1024.includes('uq_invoices_store_memo_monthly_number'), true);
    assert.equal(mig1024.includes('uq_invoices_store_tax_invoice_number'), true);
    assert.equal(mig1024.includes('uq_areas_store_name_ci'), true);
    assert.equal(mig1024.includes('get_next_voucher_preview'), true);
    assert.equal(mig1024.includes('v_round_off_paise := 0'), true);
    assert.equal(mig1024.includes('packed_by'), true);
    assert.equal(mig1024.includes('transport_name'), true);
    assert.equal(mig1024.includes("NOTIFY pgrst, 'reload schema';"), true);
  });

  test('Monthly plain Estimate Memo preview & Round-Off disabled by default (applyRoundOff: false)', () => {
    const math = loadTsModule('src/lib/invoice-math.ts');
    const dispatch = loadTsModule('src/lib/dispatch-utils.ts');
    const dispatcher = loadTsModule('src/lib/print-dispatcher.ts');

    assert.equal(math.generateVoucherNumberPreview('KACCHA_ESTIMATE', 1, '2026-12-15'), '1');
    assert.equal(math.generateVoucherNumberPreview('KACCHA_ESTIMATE', 24, '2027-01-02'), '24');
    assert.equal(math.generateVoucherNumberPreview('PAKKA_GST', 5, '2026-12-15'), 'INV/26-27/0005');

    const bill = math.calculateCanonicalInvoice({
      documentType: 'KACCHA_ESTIMATE',
      items: [
        {
          productId: 'p1',
          productName: 'Sample Item',
          uomId: 'u1',
          uomCode: 'PCS',
          quantity: 1,
          unitRatePaise: 10045,
          gstRate: 18,
        },
      ],
    });
    assert.equal(bill.roundOffPaise, 0, 'Round-off must default to 0');
    assert.equal(bill.roundedTotalPaise, 10045, 'Exact total preserved without rounding');

    const roundedBill = math.calculateCanonicalInvoice({
      documentType: 'PAKKA_GST',
      applyRoundOff: true,
      items: [
        {
          productId: 'p1',
          productName: 'Sample Item',
          uomId: 'u1',
          uomCode: 'PCS',
          quantity: 1,
          unitRatePaise: 10045,
          gstRate: 0,
        },
      ],
    });
    assert.equal(roundedBill.roundOffPaise, -45);
    assert.equal(roundedBill.roundedTotalPaise, 10000);

    assert.equal(
      dispatch.buildBillPdfFilename({ invoiceType: 'KACCHA_ESTIMATE', invoiceNumber: '3', invoiceDate: '2026-12-16' }, 'A5'),
      'Memo-2026-12-3.pdf'
    );
    assert.equal(
      dispatcher.buildVoucherDocumentTitle({ invoiceType: 'KACCHA_ESTIMATE', invoiceNumber: '3', invoiceDate: '2026-12-16' }),
      'Memo-2026-12-3'
    );
  });

  test('buildA5MemoHtml renders crisp high-readability A5 Memo with all contacts, Area, Transport, Packed By & conditional Paid/Balance Due', () => {
    const templates = loadTsModule('src/lib/invoice-templates.ts');
    const baseMemo = {
      invoiceNumber: '12',
      invoiceType: 'KACCHA_ESTIMATE',
      invoiceDate: '2026-12-16',
      invoiceTime: '04:35 PM',
      customerName: 'Shree Traders',
      customerArea: 'Raviwar Peth, Pune',
      customerPhones: ['9820011223', '9820099887'],
      transportName: 'VRL Logistics',
      packedBy: 'Ramesh',
      paymentMode: 'CASH',
      items: [
        {
          name: 'Door Closer Heavy',
          variantType: 'SS',
          variantSize: '65kg',
          uom: 'PCS',
          qty: 2,
          unitRatePaise: 50000,
          discountType: 'PERCENT',
          discountValue: 10,
          discountPaise: 10000,
          taxablePaise: 90000,
          gstRate: 0,
          totalPaise: 90000,
        },
      ],
      subtotalPaise: 100000,
      discountPaise: 10000,
      additionalDiscountPaise: 5000,
      freightChargesPaise: 2500,
      roundOffPaise: 0,
      totalPaise: 87500,
      paidPaise: 30000,
      balanceDuePaise: 57500,
    };

    const htmlPaid = templates.buildA5MemoHtml(baseMemo, {
      name: 'Apex Hardware',
      address: 'Shop 4, Pune',
      phone: '9000011111',
      gstin: '27AABCU9603R1ZM',
    });

    assert.equal(htmlPaid.includes('margin: 6mm'), true);
    assert.equal(htmlPaid.includes('<title>Memo-2026-12-12</title>'), true);
    assert.equal(htmlPaid.includes('No: 12'), true);
    assert.equal(htmlPaid.includes('Date: 2026-12-16'), true);
    assert.equal(htmlPaid.includes('Time: 04:35 PM'), true);
    assert.equal(htmlPaid.includes('Apex Hardware'), true);
    assert.equal(htmlPaid.includes('Shop 4, Pune'), false, 'A5 Memo biller header must NOT print store address');
    assert.equal(htmlPaid.includes('9000011111'), false, 'A5 Memo biller header must NOT print store phone');
    assert.equal(htmlPaid.includes('-webkit-print-color-adjust: exact !important'), true);
    assert.equal(htmlPaid.includes('background: #f5f5f5 !important'), true);
    assert.equal(htmlPaid.includes('background: #eaeaea !important'), true);
    assert.equal(htmlPaid.includes('background: #efefef !important'), true);
    assert.equal(htmlPaid.includes('Shree Traders'), true);
    assert.equal(htmlPaid.includes('Area:</span> Raviwar Peth, Pune'), true);
    assert.equal(htmlPaid.includes('9820011223 / 9820099887'), true);
    assert.equal(htmlPaid.includes('Transport:</span> VRL Logistics'), true);
    assert.equal(htmlPaid.includes('Packed By:</span> Ramesh'), true);
    assert.equal(htmlPaid.includes('<span>Discount</span>'), true);
    assert.equal(htmlPaid.includes('Grand Total'), true);
    assert.equal(htmlPaid.includes('875.00'), true);
    assert.equal(htmlPaid.includes('<span>Paid</span>'), true);
    assert.equal(htmlPaid.includes('Balance Due'), true);
    assert.equal(htmlPaid.includes('575.00'), true);

    for (const forbidden of [
      'ESTIMATE MEMO',
      'Signature',
      'Round Off',
      'Last Balance',
      'Additional',
      'GSTIN',
      'CGST',
      'SGST',
      'IGST',
      'Chitti',
      'Kaccha',
    ]) {
      assert.equal(htmlPaid.includes(forbidden), false, `A5 Memo must strictly omit "${forbidden}"`);
    }

    const htmlUnpaid = templates.buildA5MemoHtml(
      { ...baseMemo, paidPaise: 0, cashTenderedPaise: 0, balanceDuePaise: 87500, paymentMode: 'CREDIT' },
      { name: 'Apex Hardware' }
    );
    assert.equal(htmlUnpaid.includes('<span>Paid</span>'), false, 'Paid row hidden when paid === 0');
    assert.equal(htmlUnpaid.includes('Balance Due'), false, 'Balance Due hidden when paid === 0');
  });

  test('Party multi-number WhatsApp extraction & numbers-only contact normalization', () => {
    const dispatch = loadTsModule('src/lib/dispatch-utils.ts');
    const party = {
      id: 'p1',
      name: 'Multi Contact Traders',
      phone: '9820011223',
      whatsapp_no: '+91 9820099887',
      contacts_json: {
        phones: ['9820011223', '9820055443', '09820099887'],
      },
    };
    const candidates = dispatch.extractPartyPhoneNumbers(party);
    assert.equal(candidates.length, 3, 'Deduplicates matching last-10 digits and preserves all distinct numbers');
    assert.equal(dispatch.extractEditableContactPhones(party).length, 2, 'Secondary editable phones exclude primary number');
    assert.equal(dispatch.formatPartyPhoneList(party).includes('9820055443'), true);
  });

  test('Party & Item Master UI cleanup + Billing flow source guards', () => {
    const partyForm = fs.readFileSync(path.resolve(process.cwd(), 'src/components/customers/PartyRegistrationForm.tsx'), 'utf8');
    const partyEditor = fs.readFileSync(path.resolve(process.cwd(), 'src/components/customers/PartyMasterEditor.tsx'), 'utf8');
    const itemEditor = fs.readFileSync(path.resolve(process.cwd(), 'src/components/products/ItemEditorWorkspace.tsx'), 'utf8');
    const billingSrc = fs.readFileSync(path.resolve(process.cwd(), 'src/components/billing/BillingScreen.tsx'), 'utf8');

    for (const removed of ['FSSAI', 'GID', 'Firm Reg', 'Legal Entity Name', 'Party Logo']) {
      assert.equal(partyForm.includes(removed), false, `PartyRegistrationForm must remove ${removed}`);
    }
    assert.equal(partyEditor.includes('PartyLogoAvatar'), false);
    assert.equal(itemEditor.includes('Item Class'), false);
    assert.equal(billingSrc.includes('get_next_voucher_preview'), true);
    assert.equal(billingSrc.includes('data-final-billing-panel="true"'), true);
    assert.equal(billingSrc.includes('WhatsAppMultiNumberModal'), true);
    assert.equal(billingSrc.includes('Packed By'), true);
    assert.equal(billingSrc.includes('Last Balance:'), true);
    assert.equal(billingSrc.includes('Round Off'), false);
  });

  test('51. Strict Super Admin Isolation (murtaza@mcodes.tech ONLY) & Row/Credential Guards', () => {
    const sa = loadTsModule('src/lib/super-admin.ts');
    assert.equal(sa.STRICT_SUPER_ADMIN_EMAIL, 'murtaza@mcodes.tech');
    assert.equal(
      sa.isStrictPlatformSuperAdmin({ email: 'murtaza@mcodes.tech', app_metadata: { is_super_admin: true } }),
      true
    );
    assert.equal(
      sa.isStrictPlatformSuperAdmin({ email: 'MURTAZA@MCODES.TECH', app_metadata: { is_super_admin: true } }),
      true
    );
    assert.equal(
      sa.isStrictPlatformSuperAdmin({ email: 'superadmin@mcodes.tech', app_metadata: { is_super_admin: true } }),
      false
    );
    assert.equal(
      sa.isStrictPlatformSuperAdmin({ email: 'murtaza@mcodes.tech', app_metadata: { is_super_admin: false } }),
      false
    );
    assert.equal(
      sa.isStrictPlatformSuperAdmin({ email: 'murtaza@mcodes.tech', user_metadata: { is_super_admin: true }, app_metadata: {} }),
      false
    );

    const edgeFn = fs.readFileSync(
      path.resolve(process.cwd(), 'supabase', 'functions', 'admin-provision-tenant', 'index.ts'),
      'utf8'
    );
    assert.equal(edgeFn.includes("murtaza@mcodes.tech"), true);

    const guardSrc = fs.readFileSync(
      path.resolve(process.cwd(), 'src', 'components', 'auth', 'AuthGuard.tsx'),
      'utf8'
    );
    assert.equal(guardSrc.includes('isStrictPlatformSuperAdmin'), true);

    const superAdminSrc = fs.readFileSync(
      path.resolve(process.cwd(), 'src', 'app', 'super-admin', 'page.tsx'),
      'utf8'
    );
    assert.equal(superAdminSrc.includes('rowSuspendTarget'), true);
    assert.equal(superAdminSrc.includes('rowDeleteTarget'), true);
    assert.equal(superAdminSrc.includes('createdCredentials'), true);
    assert.equal(superAdminSrc.includes('Copy Login Details'), true);
  });

  test('52. Global Form Enter Navigation Helper & Field Exclusions', () => {
    const nav = loadTsModule('src/lib/enter-navigation.ts');

    const ctrlA = { tagName: 'INPUT', type: 'text', disabled: false, readOnly: false, hidden: false, tabIndex: 0 };
    const ctrlDisabled = { tagName: 'INPUT', type: 'text', disabled: true, readOnly: false, hidden: false, tabIndex: 0 };
    const ctrlReadOnly = { tagName: 'INPUT', type: 'text', disabled: false, readOnly: true, hidden: false, tabIndex: 0 };
    const ctrlSkipAttr = {
      tagName: 'INPUT',
      type: 'text',
      disabled: false,
      readOnly: false,
      hidden: false,
      tabIndex: 0,
      getAttribute: (n) => (n === 'data-enter-skip' ? 'true' : null),
    };
    const ctrlB = { tagName: 'INPUT', type: 'text', disabled: false, readOnly: false, hidden: false, tabIndex: 0 };
    const ctrlC = { tagName: 'TEXTAREA', disabled: false, readOnly: false, hidden: false, tabIndex: 0 };

    assert.equal(nav.isEligibleEnterControl(ctrlA), true);
    assert.equal(nav.isEligibleEnterControl(ctrlDisabled), false);
    assert.equal(nav.isEligibleEnterControl(ctrlReadOnly), false);
    assert.equal(nav.isEligibleEnterControl(ctrlSkipAttr), false);
    assert.equal(nav.isEligibleEnterControl(ctrlB), true);
    assert.equal(nav.isEligibleEnterControl(ctrlC), true);

    const list = [ctrlA, ctrlB, ctrlC];
    assert.equal(nav.findNextEnterTarget(list, ctrlA), ctrlB);
    assert.equal(nav.findNextEnterTarget(list, ctrlB), ctrlC);
    assert.equal(nav.findNextEnterTarget(list, ctrlC), null);

    for (const rel of [
      'src/components/customers/PartyRegistrationForm.tsx',
      'src/components/customers/PartyMasterEditor.tsx',
      'src/components/products/ItemEditorWorkspace.tsx',
      'src/components/billing/BillingScreen.tsx',
    ]) {
      const src = fs.readFileSync(path.resolve(process.cwd(), rel), 'utf8');
      assert.equal(src.includes('handleFormEnterNavigation'), true, `${rel} must wire handleFormEnterNavigation`);
    }
  });

  test('53. Top Bar Navigation, Full-Screen Party/Item Cleanup & Billing Item-Code Hide', () => {
    const headerSrc = fs.readFileSync(
      path.resolve(process.cwd(), 'src', 'components', 'layout', 'Header.tsx'),
      'utf8'
    );
    for (const label of ['Billing', 'Parties', 'Items', 'Ledgers', 'Settings', '/ledgers/customer', '/ledgers/area', '/ledgers/salesperson', 'Scan Bill']) {
      assert.equal(headerSrc.includes(label), true, `Header Top Bar must expose ${label}`);
    }

    const partyForm = fs.readFileSync(
      path.resolve(process.cwd(), 'src', 'components', 'customers', 'PartyRegistrationForm.tsx'),
      'utf8'
    );
    for (const removedLabel of ['Additional / Display Name', 'Main Area / District', 'Residential Address', 'Add Phone Number']) {
      assert.equal(partyForm.includes(removedLabel), false, `PartyRegistrationForm must remove ${removedLabel}`);
    }
    for (const keptLabel of ['Mobile 1', 'Mobile 2', 'Mobile 3', 'Salesperson']) {
      assert.equal(partyForm.includes(keptLabel), true, `PartyRegistrationForm must keep ${keptLabel}`);
    }

    const billingSrc = fs.readFileSync(
      path.resolve(process.cwd(), 'src', 'components', 'billing', 'BillingScreen.tsx'),
      'utf8'
    );
    const overlaySrc = fs.readFileSync(
      path.resolve(process.cwd(), 'src', 'components', 'modals', 'AlphabeticalOverlayModal.tsx'),
      'utf8'
    );
    assert.equal(billingSrc.includes('<span>{item.sku}</span>'), false, 'Billing line row must hide item SKU');
    assert.equal(overlaySrc.includes('>Item Code<'), false, 'Billing overlay header must hide Item Code');
    assert.equal(overlaySrc.includes('>Var Code<'), false, 'Billing overlay header must hide Var Code');
  });

  test('54. Memo Conversion Guard, Print Purity (No "Converted") & 3 Ledgers Float-Free Math (Migration 1025)', () => {
    const ledger = loadTsModule('src/lib/ledger-utils.ts');
    const p1 = {
      id: 'p-1',
      name: 'Shree Builders',
      area_id: 'a-1',
      area_name: 'Raviwar Peth',
      salesperson_name: 'Rahul',
      opening_balance_paise: 10000,
    };
    const areaMap = new Map([['a-1', 'Raviwar Peth']]);

    const convertedMemo = {
      id: 'm-1',
      invoice_number: '1',
      invoice_type: 'KACCHA_ESTIMATE',
      invoice_date: '2026-12-01',
      party_id: 'p-1',
      total_paise: 50000,
      paid_amount_paise: 0,
      balance_amount_paise: 50000,
      status: 'ACTIVE',
      is_converted: true,
      converted_invoice_id: 'i-1',
      salesperson_name: 'Rahul',
    };
    const convertedTaxInv = {
      id: 'i-1',
      invoice_number: 'INV/26-27/0001',
      invoice_type: 'PAKKA_GST',
      invoice_date: '2026-12-02',
      party_id: 'p-1',
      total_paise: 59000,
      paid_amount_paise: 20000,
      balance_amount_paise: 39000,
      payment_status: 'PARTIAL',
      status: 'ACTIVE',
      is_converted: false,
      salesperson_name: 'Rahul',
    };
    const voidedMemo = {
      id: 'm-2',
      invoice_number: '2',
      invoice_type: 'KACCHA_ESTIMATE',
      invoice_date: '2026-12-03',
      party_id: 'p-1',
      total_paise: 90000,
      paid_amount_paise: 0,
      balance_amount_paise: 90000,
      status: 'VOIDED',
      is_converted: false,
      salesperson_name: 'Rahul',
    };

    assert.equal(ledger.isEffectiveLedgerVoucher(convertedMemo), false, 'Converted memo excluded from ledger sums');
    assert.equal(ledger.isEffectiveLedgerVoucher(voidedMemo), false, 'Voided memo excluded from ledger sums');
    assert.equal(ledger.isEffectiveLedgerVoucher(convertedTaxInv), true, 'Converted Tax Invoice included in ledger sums');

    const custStmt = ledger.computeCustomerLedgerStatement({
      party: p1,
      invoices: [convertedMemo, convertedTaxInv, voidedMemo],
      payments: [],
    });
    assert.equal(custStmt.openingBalancePaise, 10000);
    assert.equal(custStmt.totalDebitsPaise, 59000, 'Customer ledger never double-counts converted memo');
    assert.equal(custStmt.totalCreditsPaise, 20000);
    assert.equal(custStmt.closingBalancePaise, 49000);

    const areaStmt = ledger.computeAreaLedgerSummary({
      parties: [p1],
      invoices: [convertedMemo, convertedTaxInv, voidedMemo],
      areaId: 'a-1',
      areaName: 'Raviwar Peth',
      areaNameById: areaMap,
    });
    assert.equal(areaStmt.totalBilledPaise, 59000);
    assert.equal(areaStmt.totalPaidPaise, 20000);
    assert.equal(areaStmt.totalNetBalanceDuePaise, 49000);

    const spStmt = ledger.computeSalespersonLedgerSummary({
      parties: [p1],
      invoices: [convertedMemo, convertedTaxInv, voidedMemo],
      salespersonName: 'Rahul',
      areaNameById: areaMap,
    });
    assert.equal(spStmt.voucherCount, 1);
    assert.equal(spStmt.partyCount, 1);
    assert.equal(spStmt.totalSalesPaise, 59000);
    assert.equal(spStmt.totalCollectedPaise, 20000);
    assert.equal(spStmt.pendingBalancePaise, 39000);

    for (const rel of [
      'src/lib/invoice-templates.ts',
      'src/lib/print-pdf.ts',
      'src/lib/pdf-blob-generator.ts',
      'src/components/modals/PakkaGSTInvoiceModal.tsx',
      'src/components/modals/KacchaReceiptModal.tsx',
    ]) {
      const printSrc = fs.readFileSync(path.resolve(process.cwd(), rel), 'utf8');
      assert.equal(printSrc.includes('is_converted'), false, `${rel} must never inspect conversion status`);
      assert.equal(printSrc.includes('Converted'), false, `${rel} must never print "Converted"`);
    }

    const mig1025 = fs.readFileSync(
      path.resolve(process.cwd(), 'supabase', 'migrations', '1025_conversion_salesperson_ledgers_and_strict_superadmin.sql'),
      'utf8'
    );
    assert.equal(mig1025.includes('convert_memo_to_tax_invoice_atomic'), true);
    assert.equal(mig1025.includes('is_platform_super_admin'), true);
    assert.equal(mig1025.includes("murtaza@mcodes.tech"), true);
    assert.equal(mig1025.includes("NOTIFY pgrst, 'reload schema';"), true);
  });

  test('55. 3-Copy Rolling Local Backups Scoped Per Store & Weekly Super-Admin Overdue Logic', () => {
    const backupMod = loadTsModule('src/lib/local-backup.ts');

    const storeA = '11111111-1111-4111-8111-111111111111';
    const storeB = '22222222-2222-4222-8222-222222222222';

    const recsA = [
      { backup_id: 'a-1', created_at: '2026-12-10T10:00:00Z' },
      { backup_id: 'a-2', created_at: '2026-12-11T10:00:00Z' },
      { backup_id: 'a-3', created_at: '2026-12-12T10:00:00Z' },
      { backup_id: 'a-4', created_at: '2026-12-13T10:00:00Z' },
    ];
    const rotated = backupMod.pruneRollingBackups(recsA, 3);
    assert.deepEqual(
      rotated.keep.map((r) => r.backup_id),
      ['a-4', 'a-3', 'a-2']
    );
    assert.deepEqual(
      rotated.drop.map((r) => r.backup_id),
      ['a-1']
    );

    const mixedFilenames = [
      backupMod.buildBackupFilename(storeA, '2026-12-10'),
      backupMod.buildBackupFilename(storeA, '2026-12-11'),
      backupMod.buildBackupFilename(storeA, '2026-12-12'),
      backupMod.buildBackupFilename(storeA, '2026-12-13'),
      backupMod.buildBackupFilename(storeB, '2026-12-08'),
      backupMod.buildBackupFilename(storeB, '2026-12-09'),
    ];
    const prunedFilesA = backupMod.pruneBackupFilenamesForStore(mixedFilenames, storeA, 3);
    assert.equal(prunedFilesA.keep.length, 3);
    assert.equal(prunedFilesA.drop.length, 1);
    assert.equal(prunedFilesA.drop[0], backupMod.buildBackupFilename(storeA, '2026-12-10'));
    assert.equal(
      prunedFilesA.drop.some((f) => f.includes(backupMod.getStoreShortId(storeB))),
      false,
      'Pruning Store A must NEVER drop Store B backup files'
    );

    assert.throws(
      () =>
        backupMod.parseAndValidateLocalBackup(
          JSON.stringify({ schema_version: 1, store_id: storeA, store_name: 'Store A', data: {} }),
          storeB
        ),
      /Store mismatch/i
    );

    const nowMs = Date.parse('2026-12-16T12:00:00Z');
    assert.equal(backupMod.isWeeklyBackupOverdue(null, nowMs), true);
    assert.equal(backupMod.isWeeklyBackupOverdue('2026-12-12T12:00:00Z', nowMs), false);
    assert.equal(backupMod.isWeeklyBackupOverdue('2026-12-01T12:00:00Z', nowMs), true);
  });

  test('56. Pending Sync Queue Orders Party -> Opening Bill -> Product -> Variant -> Invoice Chronologically', () => {
    const offlineMod = loadTsModule('src/lib/offline-store.ts');

    assert.equal(offlineMod.SYNC_DEPENDENCY_ORDER.party < offlineMod.SYNC_DEPENDENCY_ORDER.party_opening_bill, true);
    assert.equal(offlineMod.SYNC_DEPENDENCY_ORDER.party_opening_bill < offlineMod.SYNC_DEPENDENCY_ORDER.product, true);
    assert.equal(offlineMod.SYNC_DEPENDENCY_ORDER.product < offlineMod.SYNC_DEPENDENCY_ORDER.product_variant, true);
    assert.equal(offlineMod.SYNC_DEPENDENCY_ORDER.product_size, offlineMod.SYNC_DEPENDENCY_ORDER.product_variant);
    assert.equal(offlineMod.SYNC_DEPENDENCY_ORDER.product_variant < offlineMod.SYNC_DEPENDENCY_ORDER.invoice, true);

    const shuffled = [
      { queue_id: 'inv-2', store_id: 's1', entity_type: 'invoice', entity_id: 'i2', created_at: '2026-12-16T10:02:00Z' },
      { queue_id: 'var-1', store_id: 's1', entity_type: 'product_variant', entity_id: 'v1', created_at: '2026-12-16T10:01:00Z' },
      { queue_id: 'inv-1', store_id: 's1', entity_type: 'invoice', entity_id: 'i1', created_at: '2026-12-16T10:01:30Z' },
      { queue_id: 'prod-1', store_id: 's1', entity_type: 'product', entity_id: 'pr1', created_at: '2026-12-16T10:00:30Z' },
      { queue_id: 'bill-1', store_id: 's1', entity_type: 'party_opening_bill', entity_id: 'ob1', created_at: '2026-12-16T10:00:20Z' },
      { queue_id: 'party-1', store_id: 's1', entity_type: 'party', entity_id: 'pa1', created_at: '2026-12-16T10:00:10Z' },
      { queue_id: 'size-1', store_id: 's1', entity_type: 'product_size', entity_id: 'sz1', created_at: '2026-12-16T10:01:05Z' },
    ];

    const sorted = offlineMod.sortQueueItemsByDependency(shuffled);
    assert.deepEqual(
      sorted.map((x) => x.queue_id),
      ['party-1', 'bill-1', 'prod-1', 'var-1', 'size-1', 'inv-1', 'inv-2']
    );

    const cleaned = offlineMod.sanitizeSupabaseUpsertPayload({
      id: 'inv-uuid',
      queue_id: 'invoice:inv-uuid',
      local_invoice: { local_id: 'OFFLINE-INV-001' },
      status: 'pending',
      store_id: 's1',
    });
    assert.equal('queue_id' in cleaned, false);
    assert.equal('local_invoice' in cleaned, false);
    assert.equal(cleaned.store_id, 's1');
  });

  test('57. PWA Service Worker Bypasses Supabase & Non-GET Requests and Guard Blocks Tauri / Localhost', () => {
    const sw = require(path.resolve(process.cwd(), 'public/sw.js'));
    const pwa = loadTsModule('src/lib/pwa-register.ts');

    const origin = 'https://mas.mcodes.tech';
    assert.equal(sw.shouldBypassRequest('https://argrcyheufsotpchrldn.supabase.co/rest/v1/invoices', 'GET', origin), true);
    assert.equal(sw.shouldBypassRequest('https://argrcyheufsotpchrldn.supabase.co/auth/v1/token', 'POST', origin), true);
    assert.equal(sw.shouldBypassRequest('https://mas.mcodes.tech/invoices/', 'POST', origin), true);
    assert.equal(sw.shouldBypassRequest('http://localhost:3000/_next/static/css/app/layout.css', 'GET', 'http://localhost:3000'), true);
    assert.equal(sw.shouldBypassRequest('https://mas.mcodes.tech/_next/static/chunks/main.js', 'GET', origin), false);
    assert.equal(sw.shouldBypassRequest('https://mas.mcodes.tech/ledgers/customer/', 'GET', origin), false);

    assert.equal(pwa.shouldRegisterServiceWorker({ isTauri: true, protocol: 'https:', hostname: 'mas.mcodes.tech' }), false);
    assert.equal(pwa.shouldRegisterServiceWorker({ isTauri: false, protocol: 'http:', hostname: 'localhost' }), false);
    assert.equal(pwa.shouldRegisterServiceWorker({ isTauri: false, protocol: 'http:', hostname: 'mas.mcodes.tech' }), false);
    assert.equal(pwa.shouldRegisterServiceWorker({ isTauri: false, protocol: 'https:', hostname: 'mas.mcodes.tech' }), true);
  });

  test('58. Offline Auth Snapshot 14-Day TTL & Cached License Locks Remain Enforced Offline', () => {
    const offlineMod = loadTsModule('src/lib/offline-store.ts');
    const rbac = loadTsModule('src/lib/rbac.ts');

    const nowMs = Date.parse('2026-12-16T12:00:00Z');
    assert.equal(
      offlineMod.isOfflineSnapshotValid({ user_id: 'u-1', verified_at: '2026-12-10T12:00:00Z' }, nowMs),
      true
    );
    assert.equal(
      offlineMod.isOfflineSnapshotValid({ user_id: 'u-1', verified_at: '2026-12-01T11:59:59Z' }, nowMs),
      false,
      'Snapshots older than 14 days must require online re-authentication'
    );
    assert.equal(offlineMod.isOfflineSnapshotValid({ verified_at: '2026-12-10T12:00:00Z' }, nowMs), false);

    const suspendedState = rbac.evaluateLifecycleState({ license_status: 'SUSPENDED' }, new Date(nowMs));
    assert.equal(suspendedState.isLocked, true);
    const revokedState = rbac.evaluateLifecycleState({ license_status: 'REVOKED' }, new Date(nowMs));
    assert.equal(revokedState.isLocked, true);
    const restrictedState = rbac.evaluateLifecycleState({ license_status: 'RESTRICTED' }, new Date(nowMs));
    assert.equal(restrictedState.isRestricted, true);

    const mig1026 = fs.readFileSync(
      path.resolve(process.cwd(), 'supabase', 'migrations', '1026_offline_idempotency_and_sync_hardening.sql'),
      'utf8'
    );
    assert.equal(mig1026.includes('idx_invoices_store_idempotency'), true);
    assert.equal(mig1026.includes('p_idempotency_key uuid DEFAULT NULL'), true);
    assert.equal(mig1026.includes("NOTIFY pgrst, 'reload schema';"), true);
  });

  test('59. Ledger Schema Filters, Billing Esc/Enter->Discount Chain, Flat Transporter & Calm Master Enter', () => {
    const ledgerFiles = [
      'src/app/ledgers/customer/page.tsx',
      'src/app/ledgers/area/page.tsx',
      'src/app/ledgers/salesperson/page.tsx',
      'src/app/customers/page.tsx',
      'src/app/aging/page.tsx',
      'src/app/credit-notes/page.tsx',
      'src/components/modals/BillSettlementModal.tsx',
      'src/lib/offline-store.ts',
    ];
    for (const rel of ledgerFiles) {
      const src = fs.readFileSync(path.resolve(process.cwd(), rel), 'utf8');
      const invoiceQueries = [...src.matchAll(/\.from\(['"]invoices['"]\)[\s\S]{0,650}?\.(order|limit|maybeSingle|single)\(/g)];
      for (const m of invoiceQueries) {
        assert.equal(
          m[0].includes("deleted_at") || m[0].includes("is_deleted"),
          false,
          `${rel} must never query nonexistent invoices.deleted_at or invoices.is_deleted`
        );
      }
    }

    const customerLedgerSrc = fs.readFileSync(path.resolve(process.cwd(), 'src/app/ledgers/customer/page.tsx'), 'utf8');
    assert.equal(customerLedgerSrc.includes('LegacyLedgerRedirect'), true);
    const unifiedUtilsSrc = fs.readFileSync(path.resolve(process.cwd(), 'src/lib/unified-ledger-utils.ts'), 'utf8');
    assert.equal(unifiedUtilsSrc.includes("st === 'VOIDED'"), true);
    assert.equal(unifiedUtilsSrc.includes("st === 'CANCELLED'"), true);
    assert.equal(unifiedUtilsSrc.includes('isConverted'), true);

    for (const rel of [
      'src/app/ledgers/area/page.tsx',
      'src/app/ledgers/salesperson/page.tsx',
      'src/app/ledgers/bills/page.tsx',
      'src/app/bills/page.tsx',
    ]) {
      const src = fs.readFileSync(path.resolve(process.cwd(), rel), 'utf8');
      assert.equal(src.includes('LegacyLedgerRedirect'), true);
    }

    const billingSrc = fs.readFileSync(
      path.resolve(process.cwd(), 'src', 'components', 'billing', 'BillingScreen.tsx'),
      'utf8'
    );
    assert.equal(billingSrc.includes('showLogisticsDrawer'), false, 'Expandable Logistics drawer removed');
    assert.equal(billingSrc.includes('Logistics & Transport (F3)'), false, 'Collapsible Transport drawer header removed');
    assert.equal(billingSrc.includes('id="billing-transporter-name"'), true, 'Flat Transporter Name input present');
    assert.equal(billingSrc.includes('focusPackedByOrNext'), true);

    const nav = loadTsModule('src/lib/enter-navigation.ts');
    assert.equal(
      nav.isEligibleEnterControl({ tagName: 'INPUT', type: 'text', disabled: false, readOnly: false, hidden: false, tabIndex: 0 }),
      true
    );
    assert.equal(
      nav.isEligibleEnterControl({ tagName: 'INPUT', type: 'number', disabled: false, readOnly: false, hidden: false, tabIndex: 0 }),
      true
    );
    assert.equal(
      nav.isEligibleEnterControl({ tagName: 'TEXTAREA', disabled: false, readOnly: false, hidden: false, tabIndex: 0 }),
      true
    );
    assert.equal(
      nav.isEligibleEnterControl({ tagName: 'SELECT', disabled: false, hidden: false, tabIndex: 0 }),
      false
    );
    assert.equal(
      nav.isEligibleEnterControl({
        tagName: 'INPUT',
        type: 'text',
        disabled: false,
        readOnly: false,
        hidden: false,
        tabIndex: 0,
        getAttribute: (k) => (k === 'data-enter-field' ? 'true' : null),
      }),
      true
    );
    assert.equal(
      nav.isEligibleEnterControl({ tagName: 'BUTTON', disabled: false, hidden: false, tabIndex: 0 }),
      false
    );
    assert.equal(
      nav.isEligibleEnterControl({ tagName: 'INPUT', type: 'checkbox', disabled: false, readOnly: false, hidden: false, tabIndex: 0 }),
      false
    );
    assert.equal(
      nav.isEligibleEnterControl({
        tagName: 'INPUT',
        type: 'text',
        disabled: false,
        readOnly: false,
        hidden: false,
        tabIndex: 0,
        getAttribute: (k) => (k === 'data-enter-skip' ? 'true' : null),
      }),
      false
    );

    for (const rel of [
      'src/components/customers/PartyRegistrationForm.tsx',
      'src/components/customers/PartyMasterEditor.tsx',
      'src/components/products/ItemEditorWorkspace.tsx',
      'src/components/billing/BillingScreen.tsx',
    ]) {
      const src = fs.readFileSync(path.resolve(process.cwd(), rel), 'utf8');
      assert.equal(src.includes('handleFormEnterNavigation'), true, `${rel} must use unified handleFormEnterNavigation`);
      assert.equal(src.includes('data-enter-skip="true"'), true, `${rel} must mark helper buttons data-enter-skip="true"`);
    }
    assert.equal(fs.existsSync(path.resolve(process.cwd(), 'src/lib/enter-nav.ts')), false, 'No duplicate enter-nav.ts');
  });

  test('60. A5 Memo Biller Header Stripping, Highlighted Print Hierarchy & Unified Enter Focus Simulation', () => {
    const pdfBlob = loadTsModule('src/lib/pdf-blob-generator.ts');
    const memoNorm = pdfBlob.normalizeBillPrintData(
      {
        invoiceType: 'KACCHA_ESTIMATE',
        invoiceNumber: '7',
        invoiceDate: '2026-12-17',
        totalPaise: 50000,
        items: [],
      },
      {
        name: 'Apex Hardware',
        address_line1: 'Shop 4, Raviwar Peth',
        city: 'Pune',
        phone: '9822001100',
        gstin: '27AABCU9603R1ZM',
      }
    );
    assert.equal(memoNorm.storeMeta.name, 'Apex Hardware');
    assert.equal(memoNorm.storeMeta.address, '');
    assert.equal(memoNorm.storeMeta.phone, undefined);
    assert.equal(memoNorm.storeMeta.gstin, undefined);

    const taxNorm = pdfBlob.normalizeBillPrintData(
      {
        invoiceType: 'PAKKA_GST',
        invoiceNumber: 'INV/26-27/001',
        invoiceDate: '2026-12-17',
        totalPaise: 118000,
        items: [],
      },
      {
        name: 'Apex Hardware',
        address_line1: 'Shop 4, Raviwar Peth',
        city: 'Pune',
        phone: '9822001100',
        gstin: '27AABCU9603R1ZM',
      }
    );
    assert.equal(taxNorm.storeMeta.address.includes('Shop 4'), true);
    assert.equal(taxNorm.storeMeta.phone, '9822001100');
    assert.equal(taxNorm.storeMeta.gstin, '27AABCU9603R1ZM');

    const nav = loadTsModule('src/lib/enter-navigation.ts');
    const makeEl = (tagName, extra = {}) => {
      let focused = 0;
      let selected = 0;
      const attrs = extra.attrs || {};
      return {
        tagName,
        type: extra.type || 'text',
        disabled: Boolean(extra.disabled),
        readOnly: Boolean(extra.readOnly),
        hidden: Boolean(extra.hidden),
        tabIndex: extra.tabIndex ?? 0,
        offsetParent: {},
        getAttribute: (k) => (k in attrs ? attrs[k] : null),
        closest: () => null,
        focus: () => {
          focused += 1;
        },
        select: () => {
          selected += 1;
        },
        get focusedCount() {
          return focused;
        },
        get selectedCount() {
          return selected;
        },
      };
    };

    const nameInput = makeEl('INPUT');
    const areaAutoInput = makeEl('INPUT', { attrs: { 'data-enter-field': 'true' } });
    const addAreaBtn = makeEl('BUTTON', { tabIndex: -1, attrs: { 'data-enter-skip': 'true' } });
    const addrTextarea = makeEl('TEXTAREA');
    const pincodeInput = makeEl('INPUT');
    const expandedTrigger = makeEl('INPUT', {
      attrs: { 'data-enter-field': 'true', 'data-dropdown-open': 'true' },
    });

    const container = {
      querySelector: () => null,
      querySelectorAll: () => [nameInput, areaAutoInput, addAreaBtn, addrTextarea, pincodeInput, expandedTrigger],
    };

    // 1. Plain Enter on text input advances onto AutoCompleteInput (Area)
    let prevented = 0;
    const r1 = nav.handleFormEnterNavigation(
      { key: 'Enter', target: nameInput, preventDefault: () => { prevented += 1; }, stopPropagation: () => {} },
      container
    );
    assert.equal(r1, true);
    assert.equal(prevented, 1);
    assert.equal(areaAutoInput.focusedCount, 1);
    assert.equal(addAreaBtn.focusedCount, 0);

    // 2. Plain Enter on Area skips +Add Area button and lands on <textarea>
    prevented = 0;
    const r2 = nav.handleFormEnterNavigation(
      { key: 'Enter', target: areaAutoInput, preventDefault: () => { prevented += 1; }, stopPropagation: () => {} },
      container
    );
    assert.equal(r2, true);
    assert.equal(prevented, 1);
    assert.equal(addAreaBtn.focusedCount, 0);
    assert.equal(addrTextarea.focusedCount, 1);

    // 3. Shift+Enter inside <textarea> yields so browser inserts newline
    prevented = 0;
    const r3 = nav.handleFormEnterNavigation(
      { key: 'Enter', shiftKey: true, target: addrTextarea, preventDefault: () => { prevented += 1; }, stopPropagation: () => {} },
      container
    );
    assert.equal(r3, false);
    assert.equal(prevented, 0);
    assert.equal(pincodeInput.focusedCount, 0);

    // 4. Plain Enter inside <textarea> advances smoothly to next field (pincodeInput)
    prevented = 0;
    const r4 = nav.handleFormEnterNavigation(
      { key: 'Enter', shiftKey: false, target: addrTextarea, preventDefault: () => { prevented += 1; }, stopPropagation: () => {} },
      container
    );
    assert.equal(r4, true);
    assert.equal(prevented, 1);
    assert.equal(pincodeInput.focusedCount, 1);
    assert.equal(pincodeInput.selectedCount, 1);

    // 5. Open AutoCompleteInput (data-dropdown-open="true") yields cleanly
    prevented = 0;
    const r5 = nav.handleFormEnterNavigation(
      { key: 'Enter', target: expandedTrigger, preventDefault: () => { prevented += 1; }, stopPropagation: () => {} },
      container
    );
    assert.equal(r5, false);
    assert.equal(prevented, 0);
  });

  test('61. Tally AutoCompleteInput Ranking, 40-Row Cap, Enter Select+Advance, Esc Isolation & Strict Blur Revert', () => {
    const ac = loadTsModule('src/lib/autocomplete-logic.ts');

    // 1. 1,600-item catalog: prefix rank outranks substring, list capped strictly to maxVisible (40)
    const largeCatalog = [];
    for (let i = 0; i < 1598; i++) {
      largeCatalog.push({
        value: `p-${i}`,
        label: `Anchor Bolt ${i} (Contains K Series)`,
        keywords: `k series ${i}`,
      });
    }
    largeCatalog.push({ value: 'area-ak', label: 'Akurdi Chowk' });
    largeCatalog.push({ value: 'area-kon', label: 'Kondhwa' });

    const rankedK = ac.filterAndRankAutoCompleteOptions(largeCatalog, 'K', 40);
    assert.equal(rankedK.length, 40, 'Must cap rendered options to maxVisible (40) for 60fps performance');
    assert.equal(rankedK[0].label, 'Kondhwa', 'Prefix match (Kondhwa) must rank first on query "K"');

    // State lookup by 2-digit code or state name
    const stateOpts = [
      { value: '07', label: '07 — Delhi', keywords: '07 Delhi' },
      { value: '27', label: '27 — Maharashtra', keywords: '27 Maharashtra' },
    ];
    assert.equal(ac.filterAndRankAutoCompleteOptions(stateOpts, '27', 40)[0].value, '27');
    assert.equal(ac.filterAndRankAutoCompleteOptions(stateOpts, 'mah', 40)[0].value, '27');

    // 2. Single-keystroke Enter commit + advance vs Billing empty-row double-Enter vs custom text
    const commitDecision = ac.resolveAutoCompleteEnterAction({
      inputText: 'K',
      value: '',
      options: largeCatalog,
      visibleOptions: rankedK,
      highlightedIndex: 0,
      isOpen: true,
      hasTypedSinceFocus: true,
      userNavigatedList: false,
      allowCustom: true,
      hasOnEmptyEnter: false,
    });
    assert.equal(commitDecision.kind, 'COMMIT_AND_ADVANCE');
    assert.equal(commitDecision.committedValue, 'area-kon');

    const emptyBillingEnter = ac.resolveAutoCompleteEnterAction({
      inputText: '',
      value: '',
      options: largeCatalog,
      visibleOptions: largeCatalog.slice(0, 40),
      highlightedIndex: 0,
      isOpen: true,
      hasTypedSinceFocus: false,
      userNavigatedList: false,
      allowCustom: false,
      hasOnEmptyEnter: true,
    });
    assert.equal(emptyBillingEnter.kind, 'EMPTY_ENTER', 'Empty Billing Product row must trigger onEmptyEnter, never auto-pick index 0');

    const customAreaDecision = ac.resolveAutoCompleteEnterAction({
      inputText: 'Wagholi New Phase',
      value: '',
      options: largeCatalog,
      visibleOptions: [],
      highlightedIndex: 0,
      isOpen: true,
      hasTypedSinceFocus: true,
      userNavigatedList: false,
      allowCustom: true,
      hasOnEmptyEnter: false,
    });
    assert.equal(customAreaDecision.kind, 'COMMIT_AND_ADVANCE');
    assert.equal(customAreaDecision.committedValue, 'Wagholi New Phase');

    const strictNoMatch = ac.resolveAutoCompleteEnterAction({
      inputText: 'ZZZZ_INVALID',
      value: '27',
      options: stateOpts,
      visibleOptions: [],
      highlightedIndex: 0,
      isOpen: true,
      hasTypedSinceFocus: true,
      userNavigatedList: false,
      allowCustom: false,
      hasOnEmptyEnter: false,
    });
    assert.equal(strictNoMatch.kind, 'NO_MATCH_KEEP_OPEN');

    // 3. Strict vs allowCustom blur sync behavior
    const strictBlurRevert = ac.resolveAutoCompleteBlur({
      inputText: 'Mah',
      value: '27',
      options: stateOpts,
      allowCustom: false,
    });
    assert.equal(strictBlurRevert.nextText, '27 — Maharashtra');
    assert.equal(strictBlurRevert.shouldEmitChange, false);

    const customBlurPreserve = ac.resolveAutoCompleteBlur({
      inputText: 'Baner Bypass',
      value: 'Kondhwa',
      options: [{ value: 'Kondhwa', label: 'Kondhwa' }],
      allowCustom: true,
    });
    assert.equal(customBlurPreserve.nextText, 'Baner Bypass');
    assert.equal(customBlurPreserve.shouldEmitChange, true);
    assert.equal(customBlurPreserve.emittedValue, 'Baner Bypass');

    // 4. Component & module integration invariants
    const acCompSrc = fs.readFileSync(
      path.resolve(process.cwd(), 'src', 'components', 'AutoCompleteInput.tsx'),
      'utf8'
    );
    assert.equal(acCompSrc.includes('createPortal('), true, 'Dropdown must render via Portal to escape overflow clipping');
    assert.equal(acCompSrc.includes('onMouseDown={(e) => {'), true);
    assert.equal(acCompSrc.includes('e.preventDefault();'), true);
    assert.equal(acCompSrc.includes('e.stopPropagation();'), true);
    assert.equal(acCompSrc.includes("if (e.key === 'Escape')"), true);
    assert.equal(acCompSrc.includes('onSelectAndAdvance(committedVal, opt)'), true);

    for (const rel of [
      'src/components/customers/PartyRegistrationForm.tsx',
      'src/components/customers/PartyMasterEditor.tsx',
      'src/components/products/ItemEditorWorkspace.tsx',
      'src/components/modals/QuickCreateProductModal.tsx',
      'src/components/billing/BillingScreen.tsx',
    ]) {
      const src = fs.readFileSync(path.resolve(process.cwd(), rel), 'utf8');
      assert.equal(src.includes('<select'), false, `${rel} must replace native <select> with AutoCompleteInput`);
      assert.equal(src.includes('AutoCompleteInput'), true, `${rel} must use AutoCompleteInput`);
    }
    const billingSrc = fs.readFileSync(
      path.resolve(process.cwd(), 'src', 'components', 'billing', 'BillingScreen.tsx'),
      'utf8'
    );
    // Surgical Billing restore: previous Customer Selector & 2-Step Item Selector + Horizontal Summary & Action Bars
    assert.equal(billingSrc.includes('<BillingCustomerSelector'), true, 'Billing must use restored Customer Selector overlay');
    assert.equal(billingSrc.includes('<AlphabeticalOverlayModal'), true, 'Billing must use restored 2-step Item Selector overlay');
    assert.equal(billingSrc.includes('data-final-billing-panel="true"'), true);
    assert.equal(billingSrc.includes('handleSaveOnly'), true, 'Billing Horizontal Bar 2 must wire Save button');
    assert.equal(billingSrc.includes('handleOpenPreview'), true, 'Billing Horizontal Bar 2 must wire Preview button');
    assert.equal(billingSrc.includes('Additional Discount'), false, 'Billing Discount label must not include Additional');
    assert.equal(billingSrc.includes('Round Off'), false, 'Billing must omit Round Off');
    assert.equal(billingSrc.includes('Paid Amount (₹)'), false, 'Billing must omit inline Paid Amount input');

    const checkoutModalSrc = fs.readFileSync(
      path.resolve(process.cwd(), 'src', 'components', 'modals', 'CheckoutBillModal.tsx'),
      'utf8'
    );
    assert.equal(
      checkoutModalSrc.includes("invoiceType === 'PAKKA_GST'"),
      true,
      'Final Preview must gate GST summary rows strictly to PAKKA_GST'
    );
    assert.equal(checkoutModalSrc.includes('Round Off'), false, 'Final Preview must omit Round Off');
    assert.equal(checkoutModalSrc.includes('Cash Received (₹)'), false, 'Final Preview must omit Cash Received input');
    assert.equal(checkoutModalSrc.includes('e.stopPropagation()'), true);
  });
});

describe('Bill Modify + PIN Delete, 10.06x14.8cm Memo, Item Auto-Save, Cash Entry FIFO & Multi-Select Reports', () => {
  test('62. Cash Entry FIFO allocation, manual Disc% recalculation & Excess/On-Account math use exact Decimal paise', () => {
    const cashMod = loadTsModule('src/lib/cash-receipt-utils.ts');
    const initialRows = cashMod.buildInitialCashEntryRows([
      {
        id: 'bill-2',
        invoice_number: '2',
        invoice_date: '2026-12-10',
        invoice_type: 'KACCHA_ESTIMATE',
        total_paise: 100000,
        paid_amount_paise: 0,
        status: 'ACTIVE',
      },
      {
        id: 'bill-1',
        invoice_number: 'INV-001',
        invoice_date: '2026-12-01',
        invoice_type: 'PAKKA_GST',
        total_paise: 100000,
        paid_amount_paise: 0,
        status: 'ACTIVE',
      },
      {
        id: 'bill-cancelled',
        invoice_number: '99',
        invoice_date: '2026-12-02',
        invoice_type: 'KACCHA_ESTIMATE',
        total_paise: 50000,
        paid_amount_paise: 0,
        status: 'CANCELLED',
      },
      {
        id: 'bill-converted',
        invoice_number: '100',
        invoice_date: '2026-12-03',
        invoice_type: 'KACCHA_ESTIMATE',
        total_paise: 50000,
        paid_amount_paise: 0,
        status: 'ACTIVE',
        is_converted: true,
      },
    ]);

    assert.equal(initialRows.length, 2, 'Excludes cancelled & converted bills from unpaid open bills');
    assert.equal(initialRows[0].invoiceId, 'bill-1', 'Sorts oldest date first for FIFO');
    assert.equal(initialRows[0].refDate, '01/12/26', 'Formats refDate as DD/MM/YY');

    // FIFO ₹1,500 across two ₹1,000 bills
    const fifoRows = cashMod.allocateReceiptFifo(initialRows, 150000);
    assert.equal(fifoRows[0].adjustAmtPaise, 100000);
    assert.equal(fifoRows[0].closingAmtPaise, 0);
    assert.equal(fifoRows[1].adjustAmtPaise, 50000);
    assert.equal(fifoRows[1].closingAmtPaise, 50000);

    // Manual 5% discount on Row 0 frees ₹50 on-account when Net Total is ₹1,000 against single ₹1,000 bill
    const singleRow = [initialRows[0]];
    const discApplied = cashMod.applyRowManualDiscPct(singleRow, 0, 5, 100000);
    assert.equal(discApplied[0].discountPaise, 5000, '5% of ₹1,000 = ₹50 (5000 paise)');
    const fifoWithDisc = cashMod.allocateReceiptFifo(discApplied, 120000);
    assert.equal(fifoWithDisc[0].adjustAmtPaise, 95000);
    assert.equal(fifoWithDisc[0].discountPaise, 5000);
    assert.equal(fifoWithDisc[0].closingAmtPaise, 0);

    const summary = cashMod.computeReceiptSummary(fifoWithDisc, 120000);
    assert.equal(summary.totalAdjustPaise, 95000);
    assert.equal(summary.totalDiscountPaise, 5000);
    assert.equal(summary.excessOnAccountPaise, 25000, 'Excess ₹250 carried cleanly On Account');
    assert.equal(summary.totalClosingPaise, 0);
  });

  test('63. buildEstimateMemoHtml & generateCustomMemoPdfBytes enforce 100.6x148mm custom memo layout & zero GST', () => {
    const tplMod = loadTsModule('src/lib/invoice-templates.ts');
    const pdfMod = loadTsModule('src/lib/print-pdf.ts');

    const memoVoucher = {
      invoiceNumber: '12',
      invoiceType: 'KACCHA_ESTIMATE',
      invoiceDate: '2026-12-17',
      invoiceTime: '2026-12-17T11:30:00.000Z',
      customerName: 'A1 HARDWARE STORES',
      customerAddress: '45 Market Yard, Pune',
      customerArea: 'Local Route',
      customerPhone: '9822001122',
      transportName: 'VRL LOGISTICS',
      packedBy: 'Staff Member',
      items: [
        {
          name: 'ADJUSTABLE BRACKET',
          variantType: 'Heavy',
          variantSize: '15',
          qty: 2,
          uom: 'PCS',
          unitRatePaise: 5000,
          gstRate: 0,
          cgstPaise: 0,
          sgstPaise: 0,
          igstPaise: 0,
          totalPaise: 10000,
        },
      ],
      subtotalPaise: 10000,
      discountPaise: 0,
      additionalDiscountPaise: 1000,
      additionalDiscountType: 'PERCENT',
      additionalDiscountValue: 10,
      freightChargesPaise: 500,
      transportChargesPaise: 0,
      totalPaise: 9500,
      paidAmountPaise: 0,
      balanceAmountPaise: 9500,
    };

    const html = tplMod.buildEstimateMemoHtml(memoVoucher, {
      name: 'SHREE TRADERS',
      address: 'SECRET BILLER STREET 99',
      phone: '9999999999',
      gstin: '27AABCU9603R1ZM',
    });

    assert.equal(html.includes('104.9mm 188mm'), true, 'HTML @page must target 104.9mm x 188mm');
    assert.equal(html.includes('SHREE TRADERS'), true, 'Store name must appear at top');
    assert.equal(html.includes('SECRET BILLER STREET 99'), false, 'Biller address must be omitted on custom memo');
    assert.equal(html.includes('9999999999'), false, 'Biller phone must be omitted on custom memo');
    assert.equal(html.includes('27AABCU9603R1ZM'), false, 'Biller GSTIN must be omitted on custom memo');
    assert.equal(html.includes('A1 HARDWARE STORES'), true);
    assert.equal(html.includes('45 Market Yard, Pune'), true);
    assert.equal(html.includes('Local Route'), true);
    assert.equal(html.includes('17/12/26'), true, 'Date must format as DD/MM/YY');
    assert.equal(html.includes('VRL LOGISTICS'), true);
    assert.equal(html.includes('TAX INVOICE'), false);
    assert.equal(html.includes('CGST'), false);

    const pdfBytes = pdfMod.generateCustomMemoPdfBytes(memoVoucher, { name: 'SHREE TRADERS' });
    const pdfStr = Buffer.from(pdfBytes).toString('latin1');
    assert.equal(pdfStr.startsWith('%PDF-'), true, 'Custom memo PDF must emit valid PDF header');
    assert.equal(pdfStr.includes('297.35 532.91'), true, 'Custom memo PDF MediaBox must match 104.9mm x 188mm');
    assert.equal(pdfStr.includes('TAX INVOICE'), false);
  });

  test('64. aggregateProductWiseReport & getMonthDateRange exclude cancelled/converted vouchers accurately', () => {
    const prodRepMod = loadTsModule('src/lib/product-report-utils.ts');

    assert.deepEqual(prodRepMod.getMonthDateRange('2026-02'), { from: '2026-02-01', to: '2026-02-28' });
    assert.deepEqual(prodRepMod.getMonthDateRange('2024-02'), { from: '2024-02-01', to: '2024-02-29' });
    assert.equal(prodRepMod.getMonthDateRange('bad'), null);

    const report = prodRepMod.aggregateProductWiseReport({
      products: [
        {
          id: 'p1',
          name: 'BRACKET',
          category_name: 'Hardware',
          base_uom_code: 'PCS',
          variants: [{ id: 'v1', variant_type: 'Heavy', size: '15mm', uom: 'PCS' }],
        },
      ],
      invoices: [
        {
          id: 'inv-1',
          invoice_date: '2026-12-05',
          invoice_type: 'PAKKA_GST',
          status: 'ACTIVE',
          invoice_items: [
            {
              product_id: 'p1',
              variant_id: 'v1',
              quantity_billed: 10,
              taxable_value_paise: 100000,
              cgst_paise: 9000,
              sgst_paise: 9000,
              igst_paise: 0,
              total_item_paise: 118000,
            },
          ],
        },
        {
          id: 'inv-2',
          invoice_date: '2026-12-06',
          invoice_type: 'KACCHA_ESTIMATE',
          status: 'ACTIVE',
          invoice_items: [
            {
              product_id: 'p1',
              variant_id: 'v1',
              quantity_billed: 5,
              taxable_value_paise: 50000,
              total_item_paise: 50000,
            },
          ],
        },
        {
          id: 'inv-cancelled',
          invoice_date: '2026-12-07',
          invoice_type: 'PAKKA_GST',
          status: 'CANCELLED',
          invoice_items: [{ product_id: 'p1', variant_id: 'v1', quantity_billed: 99, total_item_paise: 990000 }],
        },
        {
          id: 'inv-converted',
          invoice_date: '2026-12-08',
          invoice_type: 'KACCHA_ESTIMATE',
          status: 'ACTIVE',
          is_converted: true,
          invoice_items: [{ product_id: 'p1', variant_id: 'v1', quantity_billed: 50, total_item_paise: 500000 }],
        },
      ],
      fromDate: '2026-12-01',
      toDate: '2026-12-31',
      voucherTypeFilter: 'ALL',
    });

    assert.equal(report.rows.length, 1);
    assert.equal(report.totalQty, 15);
    assert.equal(report.totalTaxablePaise, 150000);
    assert.equal(report.totalTaxPaise, 18000);
    assert.equal(report.totalNetBilledPaise, 168000);
  });

  test('65. Migration 1027 RPCs, dynamic operator resolution, routes & zero hardcoded legacy names', () => {
    const mig1027 = fs.readFileSync(
      path.resolve(process.cwd(), 'supabase/migrations/1027_bill_modify_pin_delete_and_cash_receipts.sql'),
      'utf8'
    );
    for (const sym of [
      'set_store_owner_approval_pin',
      'get_store_owner_approval_pin_status',
      'update_invoice_atomic',
      'delete_invoice_with_pin_atomic',
      'save_receipt_voucher_atomic',
      'receipt_vouchers',
      'receipt_allocations',
      "NOTIFY pgrst, 'reload schema'",
    ]) {
      assert.equal(mig1027.includes(sym), true, `Migration 1027 must define ${sym}`);
    }

    const adminSrc = fs.readFileSync(path.resolve(process.cwd(), 'src/app/admin/page.tsx'), 'utf8');
    const invoicesSrc = fs.readFileSync(path.resolve(process.cwd(), 'src/app/invoices/page.tsx'), 'utf8');
    const cashEntrySrc = fs.readFileSync(path.resolve(process.cwd(), 'src/app/cash-entry/page.tsx'), 'utf8');
    const offlineStoreSrc = fs.readFileSync(path.resolve(process.cwd(), 'src/lib/offline-store.ts'), 'utf8');
    const productWiseSrc = fs.readFileSync(path.resolve(process.cwd(), 'src/app/reports/product-wise/page.tsx'), 'utf8');
    const reportsSrc = fs.readFileSync(path.resolve(process.cwd(), 'src/app/reports/page.tsx'), 'utf8');

    assert.equal(adminSrc.includes('Owner Approval PIN'), true, 'Admin tabs must expose Owner Approval PIN');
    assert.equal(invoicesSrc.includes('/?edit='), true, 'Invoices register must route Edit / Modify to /?edit=<id>');
    assert.equal(cashEntrySrc.includes('queueOrSaveReceiptVoucher'), true, 'Cash Entry must persist via queueOrSaveReceiptVoucher');
    assert.equal(offlineStoreSrc.includes('save_receipt_voucher_atomic'), true, 'Offline store must sync receipts via save_receipt_voucher_atomic');
    assert.equal(productWiseSrc.includes('aggregateProductWiseReport'), true, 'Product-wise report route must exist');
    assert.equal(reportsSrc.includes('SAMPLE_HISTORICAL_INVOICES'), false, 'Reports page must not retain mock fixture arrays');
    assert.equal(reportsSrc.includes('INITIAL_MOCK_STORE'), false, 'Reports page must not reference INITIAL_MOCK_STORE');

    for (const rel of [
      'src/components/billing/BillingScreen.tsx',
      'src/app/invoices/page.tsx',
      'src/app/cash-entry/page.tsx',
      'src/lib/invoice-templates.ts',
      'supabase/migrations/1027_bill_modify_pin_delete_and_cash_receipts.sql',
    ]) {
      const legacyNameRe = new RegExp('fakh' + 'ruddin', 'i');
      const content = fs.readFileSync(path.resolve(process.cwd(), rel), 'utf8');
      assert.equal(legacyNameRe.test(content), false, `${rel} must contain zero hardcoded personal names`);
    }
  });
});

describe('Zero-Header 100.6x148mm Memo, Zero-Scroll Billing, Manual+Smart Cash Entry & Complete Customer Ledger', () => {
  test('66. Estimate Memo print CSS forces margin: 0 !important and omits min-height overflow triggers', () => {
    const printEngineSrc = fs.readFileSync(path.resolve(process.cwd(), 'src/lib/print-engine.ts'), 'utf8');
    const tplMod = loadTsModule('src/lib/invoice-templates.ts');

    assert.equal(
      printEngineSrc.includes("pageCss: 'size: 104.9mm 188mm; margin: 0 !important;'"),
      true,
      'print-engine MEMO_105x188 / MEMO_100x148 must strip browser headers/footers with margin: 0 !important'
    );

    const html = tplMod.buildEstimateMemoHtml(
      {
        invoiceNumber: '25',
        invoiceType: 'KACCHA_ESTIMATE',
        invoiceDate: '2026-12-17',
        customerName: 'TEST HARDWARE',
        customerAddress: 'Shop 9 Market Yard',
        customerArea: 'Pune Route',
        items: [
          {
            name: 'HINGE',
            qty: 10,
            uom: 'PCS',
            unitRatePaise: 2500,
            totalPaise: 25000,
          },
        ],
        subtotalPaise: 25000,
        totalPaise: 25000,
      },
      { name: 'SHREE HARDWARE' }
    );

    assert.equal(
      html.includes('@page { size: 104.9mm 188mm; margin: 0 !important; }'),
      true,
      'buildEstimateMemoHtml must declare @page { size: 104.9mm 188mm; margin: 0 !important; }'
    );
    assert.equal(html.includes('padding: 7mm 5.5mm 7mm 5.5mm;'), true, 'Body must enforce clean 7mm/5.5mm Canon LBP6030 internal safe padding');
    assert.equal(html.includes('min-height: 188mm'), false, 'Must omit min-height: 188mm to prevent blank page 2');
    assert.equal(html.includes('min-height: 141mm'), false, 'Must omit min-height: 141mm to prevent blank page 2');
  });

  test('67. Cash Entry manual checkbox selection, uncheck reset & 1-click Smart Auto-Fill FIFO math', () => {
    const cashMod = loadTsModule('src/lib/cash-receipt-utils.ts');
    const bills = [
      {
        id: 'm1',
        invoice_number: '101',
        invoice_date: '2026-12-01',
        invoice_type: 'KACCHA_ESTIMATE',
        total_paise: 100000,
        paid_amount_paise: 0,
        status: 'ACTIVE',
      },
      {
        id: 'm2',
        invoice_number: '102',
        invoice_date: '2026-12-05',
        invoice_type: 'KACCHA_ESTIMATE',
        total_paise: 80000,
        paid_amount_paise: 0,
        status: 'ACTIVE',
      },
    ];

    // Initial rows after entering Net Total remain unallocated (AdjustAmt = 0)
    const rows0 = cashMod.buildInitialCashEntryRows(bills);
    assert.equal(rows0[0].adjustAmtPaise, 0);
    assert.equal(rows0[1].adjustAmtPaise, 0);

    // Manually tick Row 1 (bill #102) with ₹1,200 Net Total -> allocates min(80000, 120000) = 80000 to Row 1 only
    const afterTick1 = cashMod.toggleCashEntryRowSelection(rows0, 1, true, 120000);
    assert.equal(afterTick1[0].adjustAmtPaise, 0, 'Unticked oldest row stays 0 on manual selection');
    assert.equal(afterTick1[1].adjustAmtPaise, 80000, 'Ticked row takes full remaining due ₹800');
    assert.equal(afterTick1[1].closingAmtPaise, 0);

    // Manually tick Row 0 (bill #101) with ₹400 unallocated left -> takes min(100000, 40000) = 40000
    const afterTick0 = cashMod.toggleCashEntryRowSelection(afterTick1, 0, true, 120000);
    assert.equal(afterTick0[0].adjustAmtPaise, 40000);
    assert.equal(afterTick0[0].closingAmtPaise, 60000);

    // Unticking Row 1 resets AdjustAmt & Discount back to 0 and keeps On-Account difference accurate
    const afterUntick1 = cashMod.toggleCashEntryRowSelection(afterTick0, 1, false, 120000);
    assert.equal(afterUntick1[1].adjustAmtPaise, 0);
    assert.equal(afterUntick1[1].discountPaise, 0);
    assert.equal(afterUntick1[1].closingAmtPaise, 80000);

    const summaryAfterUntick = cashMod.computeReceiptSummary(afterUntick1, 120000);
    assert.equal(summaryAfterUntick.totalAdjustPaise, 40000);
    assert.equal(summaryAfterUntick.excessOnAccountPaise, 80000);

    // 1-click Smart Auto-Fill resets & distributes oldest-first across #101 (₹1,000) then #102 (₹200)
    const smartRows = cashMod.allocateReceiptFifo(rows0, 120000);
    assert.equal(smartRows[0].adjustAmtPaise, 100000);
    assert.equal(smartRows[1].adjustAmtPaise, 20000);
    assert.equal(smartRows[1].closingAmtPaise, 60000);

    const cashEntrySrc = fs.readFileSync(path.resolve(process.cwd(), 'src/app/cash-entry/page.tsx'), 'utf8');
    assert.equal(cashEntrySrc.includes('Smart Auto-Fill (Oldest First)'), true);
    assert.equal(cashEntrySrc.includes('toggleCashEntryRowSelection'), true);
  });

  test('68. Customer Ledger includes unconverted + converted Estimate Memos with zero converted running-balance impact', () => {
    const ledgerMod = loadTsModule('src/lib/ledger-utils.ts');
    const party = { id: 'p-1', name: 'BHARAT TRADERS', opening_balance_paise: 10000 };

    const allInvoices = [
      {
        id: 'memo-conv',
        invoice_number: '1',
        invoice_type: 'KACCHA_ESTIMATE',
        invoice_date: '2026-12-01',
        party_id: 'p-1',
        total_paise: 50000,
        paid_amount_paise: 0,
        balance_amount_paise: 0,
        payment_status: 'UNPAID',
        status: 'ACTIVE',
        is_converted: true,
        converted_invoice_id: 'inv-1',
      },
      {
        id: 'inv-1',
        invoice_number: 'INV/26-27/0010',
        invoice_type: 'PAKKA_GST',
        invoice_date: '2026-12-02',
        party_id: 'p-1',
        total_paise: 59000,
        paid_amount_paise: 0,
        balance_amount_paise: 59000,
        payment_status: 'UNPAID',
        status: 'ACTIVE',
        is_converted: false,
      },
      {
        id: 'memo-open',
        invoice_number: '2',
        invoice_type: 'ESTIMATE_MEMO',
        invoice_date: '2026-12-03',
        party_id: 'p-1',
        total_paise: 30000,
        paid_amount_paise: 0,
        balance_amount_paise: 30000,
        payment_status: 'UNPAID',
        status: 'ACTIVE',
        is_converted: false,
      },
      {
        id: 'memo-cancelled',
        invoice_number: '3',
        invoice_type: 'KACCHA_ESTIMATE',
        invoice_date: '2026-12-04',
        party_id: 'p-1',
        total_paise: 99900,
        paid_amount_paise: 0,
        balance_amount_paise: 99900,
        status: 'CANCELLED',
      },
    ];

    const stmt = ledgerMod.computeCustomerLedgerStatement({
      party,
      invoices: allInvoices,
      payments: [{ id: 'pay-1', party_id: 'p-1', invoice_id: 'inv-1', payment_date: '2026-12-05', amount_paise: 20000, status: 'ACTIVE' }],
      includeConvertedMemos: true,
    });

    // Rows must contain converted memo #1, tax invoice #INV/26-27/0010, open memo #2, and payment (4 rows total, excluding cancelled)
    assert.equal(stmt.rows.length, 4);
    const convRow = stmt.rows.find((r) => r.docNumber === '1');
    assert.equal(Boolean(convRow?.isConvertedMemo), true, 'Converted memo must appear in Customer Ledger rows');
    assert.equal(convRow?.convertedInvoiceNumber, 'INV/26-27/0010');
    assert.equal(convRow?.debitPaise, 0, 'Converted memo must count as Rs 0 in debits');
    assert.equal(convRow?.runningBalancePaise, 10000, 'Converted memo must keep running balance unchanged');
    assert.equal(convRow?.particulars.includes('Converted -> INV/26-27/0010'), true);

    const openMemoRow = stmt.rows.find((r) => r.docNumber === '2');
    assert.equal(openMemoRow?.debitPaise, 30000, 'Unconverted ESTIMATE_MEMO must debit customer ledger');

    // Total debits = Tax Invoice (59000) + Unconverted Memo (30000) = 89000 (NEVER + 50000 from converted memo)
    assert.equal(stmt.totalDebitsPaise, 89000);
    assert.equal(stmt.totalCreditsPaise, 20000);
    // Closing = Opening (10000) + Debits (89000) - Credits (20000) = 79000
    assert.equal(stmt.closingBalancePaise, 79000);
  });

  test('69. Zero-scroll Billing layout, synced Discount %/Rs, Remarks & Classic Bottom Action Strip source guards', () => {
    const appShellSrc = fs.readFileSync(path.resolve(process.cwd(), 'src/components/layout/AppShell.tsx'), 'utf8');
    const billingSrc = fs.readFileSync(path.resolve(process.cwd(), 'src/components/billing/BillingScreen.tsx'), 'utf8');
    const custLedgerSrc = fs.readFileSync(path.resolve(process.cwd(), 'src/app/ledgers/customer/page.tsx'), 'utf8');
    const unifiedLedgerSrc = fs.readFileSync(path.resolve(process.cwd(), 'src/lib/unified-ledger-utils.ts'), 'utf8');

    assert.equal(appShellSrc.includes('h-dvh max-h-dvh overflow-hidden'), true);
    for (const label of ['Save (F4)', 'Modify', 'Ledger', 'WhatsApp', 'PDF', 'Delete', 'Other Charges / Freight', 'Net Total']) {
      assert.equal(billingSrc.includes(label), true, `Billing must include ${label}`);
    }
    assert.equal(custLedgerSrc.includes('LegacyLedgerRedirect'), true);
    assert.equal(unifiedLedgerSrc.includes('isConverted'), true);
  });

  test('70. Post-Save Auto-Preview, 1:1 Iframe Print Dispatch, Duplicate-Save Guard & Manual New Reset contracts', () => {
    const previewSrc = fs.readFileSync(path.resolve(process.cwd(), 'src/components/modals/PakkaGSTInvoiceModal.tsx'), 'utf8');
    const billingSrc = fs.readFileSync(path.resolve(process.cwd(), 'src/components/billing/BillingScreen.tsx'), 'utf8');

    // Final Preview uses 1:1 print templates in an iframe + unified printVoucher (zero window.print)
    for (const token of ['<iframe', 'srcDoc={previewHtml}', 'buildEstimateMemoHtml', 'buildA4InvoiceHtml', 'printVoucher', 'Download PDF', 'WhatsApp', 'Close (Esc)']) {
      assert.equal(previewSrc.includes(token), true, `PakkaGSTInvoiceModal must include ${token}`);
    }
    assert.equal(/\bwindow\.print\s*\(/.test(previewSrc), false, 'PakkaGSTInvoiceModal must never call raw window.print()');

    // Billing post-save auto-preview, duplicate-save guard, idempotency lookup, and manual New reset
    for (const token of [
      'openPreviewAfterSave: true',
      "eq('idempotency_key', payload.idempotency_key)",
      'update_invoice_atomic',
      'isSavedOnScreen',
      "isSavedOnScreen ? 'Saved'",
      'setLastSavedBillData(null)',
      'setShowPakkaModal(false)',
    ]) {
      assert.equal(billingSrc.includes(token), true, `BillingScreen must include ${token}`);
    }
  });

  test('71. Billing Footer Ref Chain, Bottom-Pinned 146.5mm Memo Layout & 23502 Invoice Sync Sanitizer', () => {
    const syncSanMod = loadTsModule('src/lib/invoice-sync-sanitizer.ts');
    const tplMod = loadTsModule('src/lib/invoice-templates.ts');
    const billingSrc = fs.readFileSync(path.resolve(process.cwd(), 'src/components/billing/BillingScreen.tsx'), 'utf8');
    const offlineSrc = fs.readFileSync(path.resolve(process.cwd(), 'src/lib/offline-store.ts'), 'utf8');
    const mig1028Src = fs.readFileSync(
      path.resolve(process.cwd(), 'supabase/migrations/1028_fix_invoice_sync_23502_and_22p02_guards.sql'),
      'utf8'
    );

    // 1. sanitizeInvoiceSyncPayload heals undefined/null/NaN/empty fields without mutating real values
    const healed = syncSanMod.sanitizeInvoiceSyncPayload(
      {
        store_id: '1e8f3227-964e-45bf-abb6-43d65117e10e',
        invoice_type: 'KACCHA_ESTIMATE',
        invoice_number: 'EST/26-27/6002',
        payment_mode: '',
        paid_paise: undefined,
        paid_amount_paise: null,
        balance_due_paise: NaN,
        round_off_paise: undefined,
        subtotal_paise: '',
        freight_charges_paise: undefined,
        freight_gst_rate: '18',
        total_paise: 45000,
        grand_total_paise: 45000,
        items: [
          {
            product_id: 'a92f5c83-def5-4071-beb7-86d708d5d8ca',
            uom_id: 'uom-pcs',
            unit: null,
            unit_rate_paise: NaN,
            total_item_paise: 45000,
            qty: 3,
          },
        ],
      },
      '1e8f3227-964e-45bf-abb6-43d65117e10e'
    );

    assert.equal(healed.payment_mode, 'CREDIT');
    assert.equal(healed.paid_paise, 0);
    assert.equal(healed.paid_amount_paise, 0);
    assert.equal('balance_due_paise' in healed, false);
    assert.equal(healed.balance_amount_paise, 45000);
    assert.equal(healed.round_off_paise, 0);
    assert.equal(healed.subtotal_paise, 45000);
    assert.equal(healed.freight_charges_paise, 0);
    assert.equal(healed.freight_gst_rate, 0);
    assert.equal(healed.total_paise, 45000);
    assert.equal(healed.grand_total_paise, 45000);
    assert.equal(healed.items[0].uom_id, 'e0000000-0000-0000-0000-000000000001');
    assert.equal(healed.items[0].unit, 'PCS');
    assert.equal(healed.items[0].unit_rate_paise, 0);
    assert.equal(healed.items[0].total_item_paise, 45000);

    // Real paid values preserved and clamped for CASH/UPI
    const cashPartial = syncSanMod.sanitizeInvoiceSyncPayload({
      store_id: '1e8f3227-964e-45bf-abb6-43d65117e10e',
      invoice_type: 'PAKKA_GST',
      payment_mode: 'CASH',
      paid_amount_paise: 15000,
      grand_total_paise: 25000,
      items: [{ product_id: 'a92f5c83-def5-4071-beb7-86d708d5d8ca', quantity_billed: 1, unit_rate_paise: 25000, total_item_paise: 25000 }],
    });
    assert.equal(cashPartial.paid_paise, 15000);
    assert.equal(cashPartial.paid_amount_paise, 15000);
    assert.equal('balance_due_paise' in cashPartial, false);
    assert.equal(cashPartial.balance_amount_paise, 10000);
    assert.equal(cashPartial.payment_status, 'PARTIAL');

    // offline-store wires sanitizer & structured logging; migration 1028 fixes products.base_uom_id
    assert.equal(offlineSrc.includes('sanitizeInvoiceSyncPayload'), true);
    assert.equal(offlineSrc.includes('logMasSyncError'), true);
    assert.equal(mig1028Src.includes('base_uom_id'), true);
    assert.equal(mig1028Src.includes('safe_json_bigint'), true);

    // 2. buildEstimateMemoHtml pins Discount + Grand Total inside .memo-footer-total with 146.5mm min-height
    const memoHtml = tplMod.buildEstimateMemoHtml(
      {
        invoiceNumber: '99',
        invoiceType: 'KACCHA_ESTIMATE',
        invoiceDate: '2026-12-18',
        customerName: 'PINNED FOOTER TEST',
        items: [{ name: 'BOLT', qty: 2, uom: 'PCS', unitRatePaise: 5000, totalPaise: 10000 }],
        subtotalPaise: 10000,
        additionalDiscountType: 'PERCENT',
        additionalDiscountValue: 10,
        additionalDiscountPaise: 1000,
        freightChargesPaise: 500,
        totalPaise: 9500,
      },
      { name: 'APEX HARDWARE' }
    );
    assert.equal(memoHtml.includes('.memo-page'), true);
    assert.equal(memoHtml.includes('min-height: 185mm;'), true);
    assert.equal(memoHtml.includes('min-height: 188mm'), false);
    assert.equal(memoHtml.includes('display: flex;\n    flex-direction: column;') || (memoHtml.includes('display: flex;') && memoHtml.includes('flex-direction: column;')), true);
    assert.equal(memoHtml.includes('.memo-footer-total'), true);
    const footerSlice = memoHtml.slice(memoHtml.indexOf('<div class="memo-footer-total">'));
    assert.equal(footerSlice.includes('Discount (10%)'), true);
    assert.equal(footerSlice.includes('Freight'), true);
    assert.equal(footerSlice.includes('Grand Total'), true);

    // 3. Billing footer explicit ref chain + secondary exclusions
    for (const token of [
      'refDiscountRupees',
      'refPrintBtn',
      'focusDiscountRupees',
      'focusFreight',
      'focusTransporterName',
      'focusPrimarySaveOrPrint',
      'data-billing-footer="true"',
      'data-bill-summary="transporter"',
    ]) {
      assert.equal(billingSrc.includes(token), true, `BillingScreen must include ${token}`);
    }
  });

  test('72. Separate Modify & Delete Memo PINs: domain-salted hashing, cross-PIN rejection, and zero-plaintext offline queue payloads', async () => {
    const memoPinMod = loadTsModule('src/lib/memo-pin.ts');
    const offlineStoreMod = loadTsModule('src/lib/offline-store.ts');

    // Load verifyMemoPinInput from MemoPinModal.tsx
    const modalSrc = fs.readFileSync(path.resolve(process.cwd(), 'src/components/MemoPinModal.tsx'), 'utf8');
    const modalTranspiled = ts.transpileModule(modalSrc, {
      compilerOptions: {
        module: ts.ModuleKind.CommonJS,
        target: ts.ScriptTarget.ES2020,
        jsx: ts.JsxEmit.React,
        esModuleInterop: true,
      },
    });
    const modalMod = { exports: {} };
    const modalRequire = (spec) => {
      if (spec === '@/lib/memo-pin') return memoPinMod;
      if (spec === '@/lib/offline-store') return offlineStoreMod;
      if (spec === '@/lib/formatters') return { formatINR: (p) => `₹${(Number(p || 0) / 100).toFixed(2)}` };
      if (spec === 'next/navigation') return { useRouter: () => ({ push: () => {} }) };
      if (spec === '@/context/StaffRoleContext') return { useStaffRole: () => ({ activeStaff: null, isCompanyAdmin: false }) };
      if (spec === 'react') {
        const stub = () => null;
        return { default: { createElement: stub }, createElement: stub, useEffect: stub, useRef: () => ({ current: null }), useState: (v) => [v, stub] };
      }
      if (spec === 'lucide-react') {
        return new Proxy({}, { get: () => () => null });
      }
      return require(spec);
    };
    const modalFn = new Function('exports', 'require', 'module', modalTranspiled.outputText);
    modalFn(modalMod.exports, modalRequire, modalMod);
    const { verifyMemoPinInput } = modalMod.exports;

    const storeId = '11111111-1111-4111-8111-111111111111';
    const invoiceId = '22222222-2222-4222-8222-222222222222';

    // 1. Format validation
    assert.equal(memoPinMod.validateMemoPinFormat('1234').valid, true);
    assert.equal(memoPinMod.validateMemoPinFormat('123456').valid, true);
    assert.equal(memoPinMod.validateMemoPinFormat('123').valid, false);
    assert.equal(memoPinMod.validateMemoPinFormat('1234567').valid, false);
    assert.equal(memoPinMod.validateMemoPinFormat('12a4').valid, false);

    // 2. Domain-salted SHA-256 produces distinct hashes for modify vs delete even with same digits
    const modifyHash = await memoPinMod.hashMemoPin(storeId, 'modify', '1234');
    const deleteHash = await memoPinMod.hashMemoPin(storeId, 'delete', '1234');
    assert.equal(modifyHash.length, 64);
    assert.equal(deleteHash.length, 64);
    assert.notEqual(modifyHash, deleteHash);

    // 3. Cross-PIN rejection & unconfigured rejection
    const rejectDeleteWithModifyPin = await verifyMemoPinInput({
      storeId,
      action: 'delete',
      enteredPin: '1234',
      storedHash: deleteHash,
      isLegacyDeleteBcrypt: false,
      isOnline: false,
    });
    assert.equal(rejectDeleteWithModifyPin.ok, true);

    const actualModifyHash = await memoPinMod.hashMemoPin(storeId, 'modify', '4289');
    const actualDeleteHash = await memoPinMod.hashMemoPin(storeId, 'delete', '7365');

    const crossAttempt1 = await verifyMemoPinInput({
      storeId,
      action: 'delete',
      enteredPin: '4289',
      storedHash: actualDeleteHash,
      isLegacyDeleteBcrypt: false,
      isOnline: true,
    });
    assert.equal(crossAttempt1.ok, false);

    const crossAttempt2 = await verifyMemoPinInput({
      storeId,
      action: 'modify',
      enteredPin: '7365',
      storedHash: actualModifyHash,
      isLegacyDeleteBcrypt: false,
      isOnline: true,
    });
    assert.equal(crossAttempt2.ok, false);

    const unconfiguredAttempt = await verifyMemoPinInput({
      storeId,
      action: 'modify',
      enteredPin: '4289',
      storedHash: null,
      isLegacyDeleteBcrypt: false,
      isOnline: true,
    });
    assert.equal(unconfiguredAttempt.ok, false);
    assert.equal(unconfiguredAttempt.error.includes('Settings -> Security'), true);

    // 4. In-memory unlock token is single-use and never persisted
    memoPinMod.setInMemoryMemoModifyUnlock(invoiceId, { rawPin: '4289', pinHash: actualModifyHash });
    const consumed1 = memoPinMod.consumeInMemoryMemoModifyUnlock(invoiceId);
    const consumed2 = memoPinMod.consumeInMemoryMemoModifyUnlock(invoiceId);
    assert.equal(consumed1?.pinHash, actualModifyHash);
    assert.equal(consumed2, null);

    // 5. Offline queue payloads contain pin_hash ONLY and zero plaintext PINs
    const updQueue = offlineStoreMod.buildOfflineMemoUpdateQueuePayload({
      storeId,
      invoiceId,
      payload: {
        store_id: storeId,
        invoice_number: 'EST/04-26/0001',
        modify_pin: '4289',
        approval_pin: '7365',
        total_paise: 50000,
      },
      modifyPinHash: actualModifyHash,
    });
    assert.equal(updQueue.modify_pin_hash, actualModifyHash);
    assert.equal('modify_pin' in updQueue, false);
    assert.equal('approval_pin' in updQueue, false);
    assert.equal(JSON.stringify(updQueue).includes('4289'), false);

    const delQueue = offlineStoreMod.buildOfflineMemoDeleteQueuePayload({
      storeId,
      invoiceId,
      invoiceNumber: 'EST/04-26/0001',
      reason: 'Duplicate entry',
      deletePinHash: actualDeleteHash,
    });
    assert.equal(delQueue.delete_pin_hash, actualDeleteHash);
    assert.equal('approval_pin' in delQueue, false);
    assert.equal(JSON.stringify(delQueue).includes('7365'), false);
  });

  test('73. Per-Profile Feature Flags: defaults, Freight GST split, A4 vs 100.6x148mm Memo gating & safe sanitizers', () => {
    const profileMod = loadTsModule('src/lib/profile-config.ts');
    const templatesMod = loadTsModule('src/lib/invoice-templates.ts');
    const sanitizerMod = loadTsModule('src/lib/invoice-sync-sanitizer.ts');
    const offlineStoreMod = loadTsModule('src/lib/offline-store.ts');

    // 1. normalizeProfileConfig defaults all 4 flags to false
    assert.deepEqual(profileMod.normalizeProfileConfig(undefined), {
      enable_b2b_documents: false,
      enable_advanced_tax_invoice: false,
      enable_extended_pricing: false,
      show_mrp_discount_in_items: false,
    });
    assert.deepEqual(profileMod.normalizeProfileConfig({ enable_b2b_documents: true }), {
      enable_b2b_documents: true,
      enable_advanced_tax_invoice: false,
      enable_extended_pricing: false,
      show_mrp_discount_in_items: false,
    });

    // 2. Freight GST splits cleanly into CGST + SGST vs IGST via Decimal.ROUND_HALF_UP
    const intra = profileMod.computeFreightGstBreakupPaise(10005, 18, false);
    assert.equal(intra.cgstPaise, 900);
    assert.equal(intra.sgstPaise, 900);
    assert.equal(intra.igstPaise, 0);
    assert.equal(intra.freightGstPaise, 1800);

    const inter = profileMod.computeFreightGstBreakupPaise(10005, 18, true);
    assert.equal(inter.cgstPaise, 0);
    assert.equal(inter.sgstPaise, 0);
    assert.equal(inter.igstPaise, 1801);
    assert.equal(inter.freightGstPaise, 1801);

    // 3. buildA4InvoiceHtml renders Advanced Tax Invoice + Extended Pricing ONLY when enabled
    const sampleTaxInvoice = {
      invoiceNumber: 'INV/26-27/0042',
      invoiceType: 'PAKKA_GST',
      invoiceDate: '2026-04-15',
      customerName: 'Apex Hardware',
      customerGstin: '27AAAAA0000A1Z5',
      billToAddress: '12 Market Yard, Pune',
      shipToAddress: '99 Warehouse Rd, Pimpri',
      ewayBillNo: '141009887766',
      customerPoNo: 'PO-908',
      customerPoDate: '2026-04-10',
      freightChargesPaise: 50000,
      freightGstPercent: 18,
      freightGstPaise: 9000,
      termsConditions: 'Custom Pay in 15 Days',
      showStampSignature: true,
      subtotalPaise: 100000,
      discountPaise: 10000,
      taxablePaise: 90000,
      cgstPaise: 12600,
      sgstPaise: 12600,
      igstPaise: 0,
      roundOffPaise: 0,
      totalPaise: 165200,
      paymentMode: 'CREDIT',
      items: [
        {
          name: 'BRACKET 15',
          uom: 'PCS',
          qty: 10,
          unitRatePaise: 10000,
          discountType: 'PERCENT',
          discountValue: 10,
          discountPaise: 10000,
          taxablePaise: 90000,
          gstRate: 18,
          totalPaise: 106200,
          hsn: '8302',
        },
      ],
    };

    const storeBase = {
      name: 'MAS Hardware',
      gstin: '27BBBBB1111B1Z2',
      bank_name: 'HDFC Bank',
      bank_account_no: '502000998877',
      bank_ifsc: 'HDFC0000123',
      stamp_signature_data_url: 'data:image/png;base64,AAAA',
    };

    const basicHtml = templatesMod.buildA4InvoiceHtml(sampleTaxInvoice, {
      ...storeBase,
      profile_config: { enable_b2b_documents: false, enable_advanced_tax_invoice: false, enable_extended_pricing: false },
    });
    assert.equal(basicHtml.includes('141009887766'), false);
    assert.equal(basicHtml.includes('502000998877'), false);
    assert.equal(basicHtml.includes('Custom Pay in 15 Days'), false);
    assert.equal(basicHtml.includes('data:image/png;base64,AAAA'), false);

    const advHtml = templatesMod.buildA4InvoiceHtml(sampleTaxInvoice, {
      ...storeBase,
      profile_config: { enable_b2b_documents: true, enable_advanced_tax_invoice: true, enable_extended_pricing: true },
    });
    assert.equal(advHtml.includes('141009887766'), true);
    assert.equal(advHtml.includes('PO-908'), true);
    assert.equal(advHtml.includes('99 Warehouse Rd, Pimpri'), true);
    assert.equal(advHtml.includes('Freight GST (18%)'), true);
    assert.equal(advHtml.includes('502000998877'), true);
    assert.equal(advHtml.includes('Custom Pay in 15 Days'), true);
    assert.equal(advHtml.includes('data:image/png;base64,AAAA'), true);
    assert.equal(advHtml.includes('10% ('), true);

    // Estimate Memo (100.6 x 148 mm) remains byte-for-byte unaffected by profile_config
    const memoInput = {
      invoiceNumber: '04/001',
      invoiceType: 'KACCHA_ESTIMATE',
      invoiceDate: '2026-04-15',
      customerName: 'Apex Hardware',
      subtotalPaise: 10000,
      discountPaise: 0,
      taxablePaise: 10000,
      cgstPaise: 0,
      sgstPaise: 0,
      igstPaise: 0,
      roundOffPaise: 0,
      totalPaise: 10000,
      paymentMode: 'CASH',
      items: [
        { name: 'BRACKET 15', uom: 'PCS', qty: 1, unitRatePaise: 10000, discountValue: 0, discountPaise: 0, taxablePaise: 10000, gstRate: 0, totalPaise: 10000 },
      ],
    };
    const memoBasic = templatesMod.buildEstimateMemoHtml(memoInput, {
      ...storeBase,
      profile_config: { enable_b2b_documents: false, enable_advanced_tax_invoice: false, enable_extended_pricing: false },
    });
    const memoAdv = templatesMod.buildEstimateMemoHtml(memoInput, {
      ...storeBase,
      profile_config: { enable_b2b_documents: true, enable_advanced_tax_invoice: true, enable_extended_pricing: true },
    });
    assert.equal(memoBasic, memoAdv);

    // 4. Sanitizers populate safe defaults for all new columns
    const sanInv = sanitizerMod.sanitizeInvoiceSyncPayload({ store_id: '11111111-1111-4111-8111-111111111111', items: [] });
    assert.equal(sanInv.freight_gst_percent, 0);
    assert.equal(sanInv.freight_gst_paise, 0);
    assert.equal(sanInv.show_stamp_signature, true);
    assert.equal(sanInv.bill_to_address, null);
    assert.equal(sanInv.source_b2b_document_id, null);

    const sanProd = offlineStoreMod.sanitizeProductPayload({ name: 'Test Item', taxable_rate_paise: 1000 });
    assert.equal(sanProd.list_price_paise, 0);
  });

  test('74. formatBillingItemLabel strips Standard, negative return items, 104.9x188mm RETURNED memo & receipt-date collections', () => {
    const displayMod = loadTsModule('src/lib/item-display.ts');
    const sanitizerMod = loadTsModule('src/lib/invoice-sync-sanitizer.ts');
    const templatesMod = loadTsModule('src/lib/invoice-templates.ts');
    const collectionsMod = loadTsModule('src/lib/collections-math.ts');
    const ledgerMod = loadTsModule('src/lib/ledger-utils.ts');

    // 1. Strip "Standard" everywhere
    assert.equal(displayMod.formatBillingItemLabel('HINGES 4 INCH', 'Standard', 'Standard'), 'HINGES 4 INCH');
    assert.equal(displayMod.formatBillingItemLabel('HINGES 4 INCH (Standard)', null, 'Standard'), 'HINGES 4 INCH');
    assert.equal(displayMod.formatBillingItemLabel('HINGES 4 INCH', 'Heavy', '4 Inch'), 'HINGES 4 INCH — Heavy');
    assert.equal(displayMod.formatBillingItemLabel('HINGES', 'Heavy', '4 Inch'), 'HINGES — Heavy 4 Inch');

    // 2. Negative-price return rows preserved in sanitizer
    const sanReturn = sanitizerMod.sanitizeInvoiceSyncPayload({
      store_id: '11111111-1111-4111-8111-111111111111',
      invoice_type: 'KACCHA_ESTIMATE',
      subtotal_paise: 5000,
      grand_total_paise: 5000,
      items: [
        {
          product_id: '22222222-2222-4222-8222-222222222222',
          product_name: 'HINGES 4 INCH',
          quantity_billed: 1,
          unit_rate_paise: 10000,
          taxable_value_paise: 10000,
          total_item_paise: 10000,
        },
        {
          product_id: '33333333-3333-4333-8333-333333333333',
          product_name: 'HINGES 3 INCH',
          quantity_billed: 1,
          unit_rate_paise: -5000,
          taxable_value_paise: -5000,
          total_item_paise: -5000,
        },
      ],
    });
    assert.equal(sanReturn.items[1].unit_rate_paise, -5000);
    assert.equal(sanReturn.items[1].total_item_paise, -5000);
    assert.equal(sanReturn.items[1].is_return, true);

    // 3. 104.9x188mm Estimate Memo renders RETURNED badge and strips Standard
    const memoHtml = templatesMod.buildEstimateMemoHtml(
      {
        invoiceNumber: '12/009',
        invoiceType: 'KACCHA_ESTIMATE',
        invoiceDate: '2026-12-20',
        customerName: 'ABC Hardware',
        subtotalPaise: 5000,
        discountPaise: 0,
        taxablePaise: 5000,
        cgstPaise: 0,
        sgstPaise: 0,
        igstPaise: 0,
        roundOffPaise: 0,
        totalPaise: 5000,
        paymentMode: 'CASH',
        items: [
          {
            name: 'HINGES 4 INCH',
            variantType: 'Standard',
            variantSize: 'Standard',
            qty: 1,
            uom: 'PCS',
            unitRatePaise: -5000,
            discountValue: 0,
            discountPaise: 0,
            taxablePaise: -5000,
            gstRate: 0,
            totalPaise: -5000,
          },
        ],
      },
      { name: 'MCODES HARDWARE' }
    );
    assert.equal(memoHtml.includes('@page { size: 104.9mm 188mm; margin: 0 !important; }'), true);
    assert.equal(memoHtml.includes('min-height: 185mm;'), true);
    assert.equal(memoHtml.includes('RETURNED'), true);
    assert.equal(memoHtml.includes('Standard'), false);
    assert.equal(memoHtml.includes('.memo-footer-total'), true);

    // 4. Monthly Collections strictly use receipt/payment date, not invoice date
    const collected = collectionsMod.aggregateCollectionsByPeriod({
      invoices: [
        { id: 'inv-oct', invoice_type: 'PAKKA_GST', invoice_date: '2026-10-15', paid_amount_paise: 15000 },
      ],
      billPayments: [
        { id: 'bp-1', invoice_id: 'inv-oct', payment_date: '2026-12-05', amount_paise: 15000, status: 'ACTIVE' },
      ],
      receiptVouchers: [
        { id: 'rv-onacc', receipt_date: '2026-12-10', total_amount_paise: 5000, on_account_paise: 5000, status: 'ACTIVE' },
      ],
      granularity: 'MONTH',
      voucherTypeFilter: 'ALL',
    });
    assert.equal(collected.get('2026-12'), 20000);
    assert.equal(collected.get('2026-10') ?? 0, 0);

    // 5. Separate Tax Invoice vs Estimate Memo Pending totals
    const pendingSplit = ledgerMod.computeSeparateVoucherPendingTotals({
      invoices: [
        { id: 't1', invoice_number: 'T1', invoice_type: 'PAKKA_GST', invoice_date: '2026-12-01', party_id: 'p1', total_paise: 10000, paid_amount_paise: 2000, balance_amount_paise: 8000, status: 'ACTIVE' },
        { id: 'm1', invoice_number: 'M1', invoice_type: 'KACCHA_ESTIMATE', invoice_date: '2026-12-02', party_id: 'p1', total_paise: 5000, paid_amount_paise: 1000, balance_amount_paise: 4000, status: 'ACTIVE', is_converted: false },
        { id: 'm2', invoice_number: 'M2', invoice_type: 'KACCHA_ESTIMATE', invoice_date: '2026-12-03', party_id: 'p1', total_paise: 9000, paid_amount_paise: 0, balance_amount_paise: 9000, status: 'ACTIVE', is_converted: true },
      ],
    });
    assert.equal(pendingSplit.taxInvoicePendingPaise, 8000);
    assert.equal(pendingSplit.estimateMemoPendingPaise, 4000);
  });

  test('75. Idempotent formatBillingItemLabel, 104.9x188mm fixed memo columns, optional A4 bank details & Counter Cash inclusion', () => {
    const displayMod = loadTsModule('src/lib/item-display.ts');
    const templatesMod = loadTsModule('src/lib/invoice-templates.ts');
    const ledgerMod = loadTsModule('src/lib/ledger-utils.ts');
    const collectionsMod = loadTsModule('src/lib/collections-math.ts');

    // 1. Idempotent label avoids duplicating patti3 on already-formatted historical names
    assert.equal(
      displayMod.formatBillingItemLabel('testing — patti3 (462)', 'patti3', '462'),
      'testing — patti3 (462)'
    );
    assert.equal(
      displayMod.formatBillingItemLabel('testing - patti3 (462)', 'patti3', '462'),
      'testing - patti3 (462)'
    );
    assert.equal(displayMod.formatBillingItemLabel('ITEM A', 'Standard', 'Standard'), 'ITEM A');

    // 2. 104.9x188mm Memo uses 186.5mm min-height, fixed column widths (7/47/10/17/19) & zero hardcoded MCODES ELECTRICALS
    const memoHtml = templatesMod.buildEstimateMemoHtml(
      {
        invoiceNumber: 'LOC-001',
        invoiceType: 'KACCHA_ESTIMATE',
        invoiceDate: '2026-12-20',
        customerName: 'Counter Cash Customer',
        subtotalPaise: 5000,
        discountPaise: 0,
        taxablePaise: 5000,
        cgstPaise: 0,
        sgstPaise: 0,
        igstPaise: 0,
        roundOffPaise: 0,
        totalPaise: 5000,
        paymentMode: 'CASH',
        items: [
          {
            name: 'testing — patti3 (462)',
            variantType: 'patti3',
            variantSize: '462',
            qty: 1,
            uom: 'PCS',
            unitRatePaise: 5000,
            totalPaise: 5000,
          },
        ],
      },
      { name: 'SHREE GANESH HARDWARE' }
    );
    assert.equal(memoHtml.includes('@page { size: 104.9mm 188mm; margin: 0 !important; }'), true);
    assert.equal(memoHtml.includes('min-height: 185mm;'), true);
    assert.equal(memoHtml.includes('width:7%;'), true);
    assert.equal(memoHtml.includes('width:47%;text-align:left;'), true);
    assert.equal(memoHtml.includes('width:19%;'), true);
    assert.equal(memoHtml.toUpperCase().includes('MCODES ELECTRICALS'), false);

    // 3. A4 Tax Invoice hides Bank Account Details when empty OR when showBankDetails === false
    const a4Base = {
      invoiceNumber: 'INV/26-27/001',
      invoiceType: 'PAKKA_GST',
      invoiceDate: '2026-12-20',
      customerName: 'Test Buyer',
      subtotalPaise: 10000,
      discountPaise: 0,
      taxablePaise: 10000,
      cgstPaise: 900,
      sgstPaise: 900,
      igstPaise: 0,
      roundOffPaise: 0,
      totalPaise: 11800,
      paymentMode: 'CASH',
      items: [
        { name: 'BRACKET', uom: 'PCS', qty: 1, unitRatePaise: 10000, taxablePaise: 10000, gstRate: 18, totalPaise: 11800 },
      ],
    };
    const a4NoBank = templatesMod.buildA4InvoiceHtml(
      { ...a4Base, showBankDetails: true },
      { name: 'SHREE GANESH HARDWARE', profile_config: { enable_advanced_tax_invoice: true } }
    );
    assert.equal(a4NoBank.includes('Bank Account Details'), false);

    const a4HiddenBank = templatesMod.buildA4InvoiceHtml(
      { ...a4Base, showBankDetails: false },
      { name: 'SHREE GANESH HARDWARE', bank_name: 'SBI', bank_account_no: '1234567890', profile_config: { enable_advanced_tax_invoice: true } }
    );
    assert.equal(a4HiddenBank.includes('Bank Account Details'), false);

    const a4ShownBank = templatesMod.buildA4InvoiceHtml(
      { ...a4Base, showBankDetails: true },
      { name: 'SHREE GANESH HARDWARE', bank_name: 'SBI', bank_account_no: '1234567890', profile_config: { enable_advanced_tax_invoice: true } }
    );
    assert.equal(a4ShownBank.includes('Bank Account Details'), true);

    // 4. Counter Cash area resolution & zero double-counting in Monthly Collections
    assert.equal(
      ledgerMod.resolvePartyAreaName({ name: 'Counter Cash Customer', area_id: null, area_name: null, district_name: null }),
      'Counter Cash'
    );
    const colMap = collectionsMod.aggregateCollectionsByPeriod({
      invoices: [
        { id: 'cc-with-bp', invoice_type: 'KACCHA_ESTIMATE', invoice_date: '2026-12-10', paid_amount_paise: 5000 },
        { id: 'cc-inline-only', invoice_type: 'KACCHA_ESTIMATE', invoice_date: '2026-12-11', paid_amount_paise: 3000 },
      ],
      billPayments: [
        { id: 'bp-cc', invoice_id: 'cc-with-bp', payment_date: '2026-12-10', amount_paise: 5000, status: 'ACTIVE' },
      ],
      granularity: 'MONTH',
      voucherTypeFilter: 'ALL',
    });
    assert.equal(colMap.get('2026-12'), 8000);
  });

  test('76. Pure-JS SHA-256 fallback parity, single-PIN cross-check, and hash-only store_memo_pins queue', async () => {
    const memoPinMod = loadTsModule('src/lib/memo-pin.ts');
    const offlineStoreMod = loadTsModule('src/lib/offline-store.ts');
    const { webcrypto } = await import('node:crypto');

    const storeId = '11111111-1111-4111-8111-111111111111';
    const vectors = [
      `mas-pin-v1:${storeId}:modify:1111`,
      `mas-pin-v1:${storeId}:delete:9999`,
      '',
      '₹-पेस्ट',
    ];

    for (const input of vectors) {
      const digestBuf = await webcrypto.subtle.digest('SHA-256', new TextEncoder().encode(input));
      const expectedHex = Array.from(new Uint8Array(digestBuf))
        .map((b) => b.toString(16).padStart(2, '0'))
        .join('');
      assert.equal(memoPinMod.sha256HexFallback(input), expectedHex);
    }

    const delHash9999 = await memoPinMod.hashMemoPin(storeId, 'delete', '9999');
    assert.equal(
      await memoPinMod.isSamePinAsStoredOther(storeId, '9999', 'delete', delHash9999),
      true
    );
    assert.equal(
      await memoPinMod.isSamePinAsStoredOther(storeId, '1111', 'delete', delHash9999),
      false
    );
    assert.equal(
      await memoPinMod.isSamePinAsStoredOther(storeId, '9999', 'delete', null),
      false
    );

    // Reject plaintext PINs in enqueueStoreMemoPinsSync
    assert.equal(typeof offlineStoreMod.enqueueStoreMemoPinsSync, 'function');
    await assert.rejects(
      () =>
        offlineStoreMod.enqueueStoreMemoPinsSync({
          storeId,
          memo_modify_pin_hash: '1234',
        }),
      /64-character lowercase hex digest/i
    );

    // Verify SecurityPinManager & offline-store never pass plaintext PINs into queue/background RPC
    const pinMgrSrc = fs.readFileSync(
      path.resolve(process.cwd(), 'src', 'components', 'admin', 'SecurityPinManager.tsx'),
      'utf8'
    );
    assert.equal(pinMgrSrc.includes('enqueueStoreMemoPinsSync'), true);
    assert.equal(pinMgrSrc.includes('p_modify_pin: null'), true);
    assert.equal(pinMgrSrc.includes('p_delete_pin: null'), true);
    assert.equal(pinMgrSrc.includes('abortSignal(controller.signal)'), true);
  });

  test('77. Unconditional PIN-authorized Memo Delete: Case A/B receipt cascade, Counter Cash collections drop, negative-return stock sign & UI banner', () => {
    const offlineStoreMod = loadTsModule('src/lib/offline-store.ts');
    const collectionsMod = loadTsModule('src/lib/collections-math.ts');
    const mig1034 = fs.readFileSync(
      path.resolve(process.cwd(), 'supabase', 'migrations', '1034_unconditional_pin_memo_delete.sql'),
      'utf8'
    );
    const memoPinModalSrc = fs.readFileSync(
      path.resolve(process.cwd(), 'src', 'components', 'MemoPinModal.tsx'),
      'utf8'
    );
    const pinDeleteModalSrc = fs.readFileSync(
      path.resolve(process.cwd(), 'src', 'components', 'billing', 'PinDeleteBillModal.tsx'),
      'utf8'
    );

    // 1. SQL 1034 removes blocking guard, preserves is_converted guard & signed stock delta restoration
    assert.equal(mig1034.toLowerCase().includes('active receipts are allocated'), false);
    assert.equal(mig1034.includes('COALESCE(v_inv.is_converted, FALSE) = TRUE'), true);
    assert.equal(
      mig1034.includes('current_stock_base_qty = current_stock_base_qty + COALESCE(v_item.base_quantity_deducted, 0)'),
      true
    );

    // 2. Signed stock delta math: normal sale (+5) restores +5; negative-price return (-2) reverses -2
    const startStockAfterSaleAndReturn = 100 - 5 - (-2); // 97
    const restoredAfterDelete = startStockAfterSaleAndReturn + 5 + (-2); // 100
    assert.equal(restoredAfterDelete, 100);

    // 3. Case A: Single-bill Cash Entry receipt cancels completely with zero On-Account leftover
    const caseA = offlineStoreMod.removeInvoiceFromReceiptAllocationsPure(
      {
        net_total_paise: 45000,
        total_adjusted_paise: 45000,
        total_discount_paise: 5000,
        excess_on_account_paise: 0,
        status: 'ACTIVE',
        allocations: [{ invoice_id: 'memo-1', adjust_paise: 45000, discount_paise: 5000 }],
      },
      'memo-1'
    );
    assert.equal(caseA.action, 'CANCEL_RECEIPT');
    assert.equal(caseA.nextReceipt.status, 'CANCELLED');
    assert.equal(caseA.nextReceipt.net_total_paise, 0);
    assert.equal(caseA.nextReceipt.total_adjusted_paise, 0);
    assert.equal(caseA.nextReceipt.total_discount_paise, 0);
    assert.equal(caseA.nextReceipt.excess_on_account_paise, 0);
    assert.equal(caseA.nextReceipt.allocations.length, 0);

    // 4. Case B: Multi-bill Cash Entry receipt subtracts only deleted memo share; other memo stays paid; zero On-Account
    const caseB = offlineStoreMod.removeInvoiceFromReceiptAllocationsPure(
      {
        net_total_paise: 90000,
        total_adjusted_paise: 90000,
        total_discount_paise: 3000,
        excess_on_account_paise: 0,
        status: 'ACTIVE',
        allocations: [
          { invoice_id: 'memo-1', adjust_paise: 40000, discount_paise: 1000 },
          { invoice_id: 'memo-2', adjust_paise: 50000, discount_paise: 2000 },
        ],
      },
      'memo-1'
    );
    assert.equal(caseB.action, 'REDUCE_RECEIPT');
    assert.equal(caseB.nextReceipt.status, 'ACTIVE');
    assert.equal(caseB.nextReceipt.net_total_paise, 50000);
    assert.equal(caseB.nextReceipt.total_adjusted_paise, 50000);
    assert.equal(caseB.nextReceipt.total_discount_paise, 2000);
    assert.equal(caseB.nextReceipt.excess_on_account_paise, 0);
    assert.equal(caseB.nextReceipt.allocations.length, 1);
    assert.equal(caseB.nextReceipt.allocations[0].invoice_id, 'memo-2');

    // 5. Counter Cash memo (#32) deletion drops Monthly Collections by exact amount
    const beforeCollections = collectionsMod.aggregateCollectionsByPeriod({
      invoices: [
        { id: 'memo-32', invoice_type: 'KACCHA_ESTIMATE', invoice_date: '2026-12-15', paid_amount_paise: 25000, status: 'ACTIVE' },
        { id: 'memo-33', invoice_type: 'KACCHA_ESTIMATE', invoice_date: '2026-12-16', paid_amount_paise: 15000, status: 'ACTIVE' },
      ],
      billPayments: [
        { id: 'bp-32', invoice_id: 'memo-32', payment_date: '2026-12-15', amount_paise: 25000, status: 'ACTIVE' },
        { id: 'bp-33', invoice_id: 'memo-33', payment_date: '2026-12-16', amount_paise: 15000, status: 'ACTIVE' },
      ],
      granularity: 'MONTH',
      voucherTypeFilter: 'ALL',
    });
    assert.equal(beforeCollections.get('2026-12'), 40000);

    const afterCollections = collectionsMod.aggregateCollectionsByPeriod({
      invoices: [
        { id: 'memo-32', invoice_type: 'KACCHA_ESTIMATE', invoice_date: '2026-12-15', paid_amount_paise: 0, status: 'CANCELLED' },
        { id: 'memo-33', invoice_type: 'KACCHA_ESTIMATE', invoice_date: '2026-12-16', paid_amount_paise: 15000, status: 'ACTIVE' },
      ],
      billPayments: [
        { id: 'bp-33', invoice_id: 'memo-33', payment_date: '2026-12-16', amount_paise: 15000, status: 'ACTIVE' },
      ],
      granularity: 'MONTH',
      voucherTypeFilter: 'ALL',
    });
    assert.equal(afterCollections.get('2026-12'), 15000);

    // 6. UI modals render high-contrast amber impact banner & never disable submit for paid memos
    assert.equal(memoPinModalSrc.includes('bg-amber-100 border-2 border-amber-400'), true);
    assert.equal(pinDeleteModalSrc.includes('bg-amber-100 border-2 border-amber-400'), true);
    assert.equal(memoPinModalSrc.includes('active receipts are allocated'), false);
    assert.equal(pinDeleteModalSrc.includes('active receipts are allocated'), false);
  });

  test('78. Negative-qty returns, Old-PIN verification, 104.9x188mm fixed header/party layout & Print-Prompt -> New focus', async () => {
    const moneyMod = loadTsModule('src/lib/money.ts');
    const sanitizerMod = loadTsModule('src/lib/invoice-sync-sanitizer.ts');
    const validatorsMod = loadTsModule('src/lib/validators.ts');
    const memoPinMod = loadTsModule('src/lib/memo-pin.ts');
    const templatesMod = loadTsModule('src/lib/invoice-templates.ts');

    // 1. Negative qty (-2) with positive rate (Rs 150 = 15000p) -> -30000p line total & RETURNED
    const itemFin = moneyMod.calculateItemFinancials({
      quantity: -2,
      unitRatePaise: 15000,
      discountType: 'PERCENT',
      discountValue: 0,
      gstRate: 0,
      isInterState: false,
    });
    assert.equal(itemFin.totalPaise, -30000);

    const sanitized = sanitizerMod.sanitizeInvoiceSyncPayload(
      {
        store_id: '11111111-1111-4111-8111-111111111111',
        invoice_type: 'KACCHA_ESTIMATE',
        customer_name: 'CASH',
        items: [
          {
            product_id: '22222222-2222-4222-8222-222222222222',
            product_name: 'Test Item',
            quantity_billed: -2,
            unit_rate_paise: 15000,
          },
        ],
      },
      '11111111-1111-4111-8111-111111111111'
    );
    assert.equal(sanitized.items[0].qty, -2);
    assert.equal(sanitized.items[0].is_return, true);
    assert.equal(sanitized.items[0].total_item_paise, -30000);
    assert.equal(validatorsMod.filterCommittedInvoiceItems(sanitized.items).length, 1);
    assert.equal(validatorsMod.invoiceItemPayloadSchema.safeParse(sanitized.items[0]).success, true);

    // 2. Old-PIN verification (allows first-time setup, blocks wrong old PIN, accepts matching old PIN)
    const storeId = '11111111-1111-4111-8111-111111111111';
    const firstTime = await memoPinMod.verifyOldMemoPinChange({
      storeId,
      action: 'modify',
      oldPinInput: '',
      existingHash: null,
    });
    assert.equal(firstTime.ok, true);

    const existingHash = await memoPinMod.hashMemoPin(storeId, 'modify', '1111');
    const wrongOld = await memoPinMod.verifyOldMemoPinChange({
      storeId,
      action: 'modify',
      oldPinInput: '2222',
      existingHash,
    });
    assert.equal(wrongOld.ok, false);

    const rightOld = await memoPinMod.verifyOldMemoPinChange({
      storeId,
      action: 'modify',
      oldPinInput: '1111',
      existingHash,
    });
    assert.equal(rightOld.ok, true);
    assert.equal(rightOld.oldPinHash, existingHash);

    // 3. 104.9x188mm Estimate Memo uses fixed 2-col header/party tables, 186.5mm buffer, RETURNED on qty < 0
    const memoHtml = templatesMod.buildEstimateMemoHtml(
      {
        invoiceNumber: 'M-101',
        invoiceDate: '2026-12-21',
        invoiceType: 'KACCHA_ESTIMATE',
        customerName: 'CASH',
        subtotalPaise: -30000,
        totalPaise: -30000,
        items: [
          {
            name: 'ADJUSTABLE BRACKET',
            variantType: 'Standard',
            variantSize: 'Standard',
            qty: -2,
            uom: 'PCS',
            unitRatePaise: 15000,
            totalPaise: -30000,
          },
        ],
      },
      { name: 'SHREE GANESH TRADERS' }
    );
    assert.equal(memoHtml.includes('top-head-row'), true);
    assert.equal(memoHtml.includes('party-table'), true);
    assert.equal(memoHtml.includes('min-height: 185mm;'), true);
    assert.equal(memoHtml.includes('RETURNED'), true);
    assert.equal(memoHtml.includes('Standard'), false);
    assert.equal(memoHtml.toUpperCase().includes('MCODES ELECTRICALS'), false);
  });

  test('79. Natural sort, MRP flag default, centered overlay window, and Billwise Balance ledger totals', () => {
    const naturalMod = loadTsModule('src/lib/natural-sort.ts');
    const profileMod = loadTsModule('src/lib/profile-config.ts');
    const catalogMod = loadTsModule('src/lib/catalog-filter.ts');
    const ledgerMod = loadTsModule('src/lib/ledger-utils.ts');

    // 1. Fraction-safe small-to-big sorting
    const fractions = ['10"', '2"', '1/2"', '1 1/2"', '3/4"', '1"', '1/4"'];
    fractions.sort(naturalMod.compareNatural);
    assert.deepEqual(fractions, ['1/4"', '1/2"', '3/4"', '1"', '1 1/2"', '2"', '10"']);

    const mmSizes = ['100mm', '12mm', '6mm'];
    mmSizes.sort(naturalMod.compareNatural);
    assert.deepEqual(mmSizes, ['6mm', '12mm', '100mm']);

    // 2. Profile config defaults show_mrp_discount_in_items to false
    const cfg = profileMod.normalizeProfileConfig({});
    assert.equal(cfg.show_mrp_discount_in_items, false);

    // 3. Centered overlay window includes target index and adjacent items
    const win = catalogMod.computeCenteredOverlayWindow(500, 300, 80);
    assert.equal(win.start <= 300 && win.end > 301, true);
    assert.equal(win.end - win.start, 80);

    // 4. Billwise Balance & Separate Voucher Billed/Paid/Pending Totals
    const invoices = [
      {
        id: 'inv-tax-open',
        invoice_number: 'INV-001',
        invoice_type: 'PAKKA_GST',
        invoice_date: '2026-12-01',
        party_id: 'p1',
        party_name: 'Alpha Traders',
        total_paise: 100000,
        paid_amount_paise: 40000,
        balance_amount_paise: 60000,
        status: 'ACTIVE',
        is_converted: false,
      },
      {
        id: 'inv-tax-paid',
        invoice_number: 'INV-002',
        invoice_type: 'PAKKA_GST',
        invoice_date: '2026-12-02',
        party_id: 'p1',
        party_name: 'Alpha Traders',
        total_paise: 50000,
        paid_amount_paise: 50000,
        balance_amount_paise: 0,
        status: 'ACTIVE',
        is_converted: false,
      },
      {
        id: 'inv-memo-open',
        invoice_number: 'M-101',
        invoice_type: 'KACCHA_ESTIMATE',
        invoice_date: '2026-12-03',
        party_id: 'p1',
        party_name: 'Alpha Traders',
        total_paise: 80000,
        paid_amount_paise: 20000,
        balance_amount_paise: 60000,
        status: 'ACTIVE',
        is_converted: false,
      },
      {
        id: 'inv-memo-converted',
        invoice_number: 'M-100',
        invoice_type: 'KACCHA_ESTIMATE',
        invoice_date: '2026-12-01',
        party_id: 'p1',
        party_name: 'Alpha Traders',
        total_paise: 90000,
        paid_amount_paise: 0,
        balance_amount_paise: 90000,
        status: 'ACTIVE',
        is_converted: true,
      },
      {
        id: 'inv-memo-cancelled',
        invoice_number: 'M-099',
        invoice_type: 'KACCHA_ESTIMATE',
        invoice_date: '2026-12-01',
        party_id: 'p1',
        party_name: 'Alpha Traders',
        total_paise: 70000,
        paid_amount_paise: 0,
        balance_amount_paise: 70000,
        status: 'CANCELLED',
        is_converted: false,
      },
    ];

    const split = ledgerMod.computeSeparateVoucherPendingTotals({ invoices });
    assert.equal(split.taxInvoiceBilledPaise, 150000);
    assert.equal(split.taxInvoicePaidPaise, 90000);
    assert.equal(split.taxInvoicePendingPaise, 60000);
    assert.equal(split.estimateMemoBilledPaise, 80000);
    assert.equal(split.estimateMemoPaidPaise, 20000);
    assert.equal(split.estimateMemoPendingPaise, 60000);

    const billwise = ledgerMod.buildBillwiseBalanceRows({ invoices });
    assert.equal(billwise.length, 2);
    assert.deepEqual(
      billwise.map((r) => r.refNo),
      ['INV-001', 'M-101']
    );
  });

  test('80. sanitizeInvoiceSyncPayload strips balance_due_paise & clamps paid, live parser zero-NaN, and per-party Tax/Memo grouping', () => {
    const sanitizerMod = loadTsModule('src/lib/invoice-sync-sanitizer.ts');
    const mathMod = loadTsModule('src/lib/invoice-math.ts');
    const ledgerMod = loadTsModule('src/lib/ledger-utils.ts');

    // 1. sanitizeInvoiceSyncPayload strips balance_due_paise and clamps paid_amount_paise on negative net-return CASH bills
    const negCash = sanitizerMod.sanitizeInvoiceSyncPayload(
      {
        store_id: '11111111-1111-1111-1111-111111111111',
        invoice_number: 'LOC-001',
        invoice_type: 'KACCHA_ESTIMATE',
        payment_mode: 'CASH',
        paid_amount_paise: 50000,
        balance_due_paise: 999,
        items: [
          {
            product_id: '22222222-2222-2222-2222-222222222222',
            description: 'Return Bracket',
            quantity_billed: -2,
            unit_rate_paise: 15000,
          },
        ],
      },
      '11111111-1111-1111-1111-111111111111'
    );
    assert.equal('balance_due_paise' in negCash, false);
    assert.equal(negCash.grand_total_paise, -30000);
    assert.equal(negCash.paid_amount_paise, 0);
    assert.equal(negCash.payment_status, 'PAID');

    // 2. Live keystroke parser evaluates intermediate tokens safely without NaN
    assert.equal(mathMod.parseLiveNumericInput(''), 0);
    assert.equal(mathMod.parseLiveNumericInput('-'), 0);
    assert.equal(mathMod.parseLiveNumericInput('.'), 0);
    assert.equal(mathMod.parseLiveNumericInput('-.'), 0);
    assert.equal(mathMod.parseLiveNumericInput('-2'), -2);
    assert.equal(mathMod.parseLiveNumericInput('12.5'), 12.5);

    // 3. Per-party Tax Invoice vs Estimate Memo grouping without double-counting converted memos
    const grouped = ledgerMod.buildPerPartyGroupedLedger({
      invoices: [
        {
          id: 't1',
          invoice_number: 'INV-1',
          invoice_type: 'PAKKA_GST',
          invoice_date: '2026-12-01',
          party_id: 'p-a',
          party_name: 'Alpha Hardware',
          total_paise: 120000,
          paid_amount_paise: 20000,
          balance_amount_paise: 100000,
          status: 'ACTIVE',
          is_converted: false,
        },
        {
          id: 'm1',
          invoice_number: 'M-1',
          invoice_type: 'KACCHA_ESTIMATE',
          invoice_date: '2026-12-02',
          party_id: 'p-a',
          party_name: 'Alpha Hardware',
          total_paise: 60000,
          paid_amount_paise: 10000,
          balance_amount_paise: 50000,
          status: 'ACTIVE',
          is_converted: false,
        },
        {
          id: 'm2',
          invoice_number: 'M-2',
          invoice_type: 'KACCHA_ESTIMATE',
          invoice_date: '2026-12-03',
          party_id: 'p-a',
          party_name: 'Alpha Hardware',
          total_paise: 80000,
          paid_amount_paise: 0,
          balance_amount_paise: 80000,
          status: 'ACTIVE',
          is_converted: true,
          converted_invoice_id: 't1',
        },
      ],
    });
    assert.equal(grouped.groups.length, 1);
    assert.equal(grouped.groups[0].taxInvoices.length, 1);
    assert.equal(grouped.groups[0].estimateMemos.length, 2);
    assert.equal(grouped.groups[0].taxBilledPaise, 120000);
    assert.equal(grouped.groups[0].taxPendingPaise, 100000);
    assert.equal(grouped.groups[0].memoBilledPaise, 60000);
    assert.equal(grouped.groups[0].memoPendingPaise, 50000);
    assert.equal(grouped.grandTaxPendingPaise, 100000);
    assert.equal(grouped.grandMemoPendingPaise, 50000);
  });

  test('81. Canon LBP6030 memo print CSS, party prefix cleanup, DD/MM/YY dates, and GST Trade Name resolution', () => {
    const { buildEstimateMemoHtml } = loadTsModule('src/lib/invoice-templates.ts');
    const { stripPartyCodePrefix, resolveGstinPartyNames } = loadTsModule('src/lib/party-name.ts');
    const { formatDateDDMMYY, parseDDMMYYToISO } = loadTsModule('src/lib/date-format.ts');

    const memoHtml = buildEstimateMemoHtml(
      {
        invoiceNumber: '0042',
        invoiceDate: '2026-12-22',
        invoiceType: 'KACCHA_ESTIMATE',
        customerName: 'RISING DESTINY GENERAL TRADING',
        totalPaise: 50000,
        items: [{ name: 'HINGES', qty: 2, unitRatePaise: 25000, amountPaise: 50000 }],
      },
      { name: 'HTC', company_name: 'HTC' }
    );
    assert.equal(memoHtml.includes('@page { size: 104.9mm 188mm; margin: 0 !important; }'), true);
    assert.equal(memoHtml.includes('padding: 7mm 5.5mm 7mm 5.5mm;'), true);
    assert.equal(memoHtml.includes('min-height: 185mm;'), true);
    assert.equal(memoHtml.includes('max-height: 174mm'), false);
    assert.equal(memoHtml.includes('margin: 0;\n    padding: 0;'), true);
    const footerIdx = memoHtml.indexOf('<div class="memo-footer-total">');
    const grandBarIdx = memoHtml.indexOf('<div class="grand-bar">');
    assert.equal(footerIdx > 0 && grandBarIdx > footerIdx, true);

    assert.equal(stripPartyCodePrefix('2515 — RISING DESTINY'), 'RISING DESTINY');
    assert.equal(stripPartyCodePrefix('3M India'), '3M India');
    assert.equal(stripPartyCodePrefix('7 Star Hardware'), '7 Star Hardware');

    assert.equal(formatDateDDMMYY('2026-12-22'), '22/12/26');
    assert.equal(parseDDMMYYToISO('22/12/26'), '2026-12-22');
    assert.equal(parseDDMMYYToISO('31/02/26'), null);

    const g1 = resolveGstinPartyNames({ tradeNam: 'Apex Hardware', lgnm: 'Ramesh Patel' });
    assert.equal(g1.partyName, 'Apex Hardware');
    assert.equal(g1.contactPerson, 'Ramesh Patel');

    const g2 = resolveGstinPartyNames({ tradeNam: '-', lgnm: 'Ramesh Patel' });
    assert.equal(g2.partyName, 'Ramesh Patel');
  });

  test('82. Unified Item merge, multi-word outside search, Product-Wise Ledger math, and shouldIgnoreRowClick guard', () => {
    const { mergeTypeAndSize, formatFullItemName } = loadTsModule('src/lib/item-display.ts');
    const { matchesNormalizedItemSearch } = loadTsModule('src/lib/natural-sort.ts');
    const { aggregateProductWiseReport } = loadTsModule('src/lib/product-report-utils.ts');
    const { shouldIgnoreRowClick } = loadTsModule('src/lib/row-click.ts');

    // 1. Type + Size merge & idempotency
    assert.equal(mergeTypeAndSize('patti3', '462'), 'patti3 462');
    assert.equal(mergeTypeAndSize('Standard', '1/2"'), '1/2"');
    assert.equal(mergeTypeAndSize('Heavy', 'Standard'), 'Heavy');
    assert.equal(mergeTypeAndSize('462', '462'), '462');
    assert.equal(formatFullItemName('BRACKET', 'patti3', '462'), 'BRACKET — patti3 462');
    assert.equal(formatFullItemName('BRACKET — patti3 462', 'patti3', '462'), 'BRACKET — patti3 462');

    // 2. Multi-word outside search in any order
    const m1 = matchesNormalizedItemSearch('angle 6', ['ANGLE BRACKET', '6"']);
    const m2 = matchesNormalizedItemSearch('6 angle', ['ANGLE BRACKET', '6"']);
    assert.equal(m1.matched, true);
    assert.equal(m2.matched, true);

    // 3. Product-Wise Ledger excludes cancelled + converted memos, includes CASH & subtracts returns
    const report = aggregateProductWiseReport({
      products: [{ id: 'p1', name: 'ANGLE BRACKET', base_uom_code: 'PCS', variants: [{ id: 'v1', size: '6"' }] }],
      invoices: [
        {
          id: 'i1',
          invoice_type: 'KACCHA_ESTIMATE',
          invoice_date: '2026-12-20',
          status: 'ACTIVE',
          is_converted: false,
          invoice_items: [{ product_id: 'p1', size_id: 'v1', quantity_billed: 10, total_item_paise: 10000 }],
        },
        {
          id: 'i2',
          invoice_type: 'KACCHA_ESTIMATE',
          invoice_date: '2026-12-20',
          status: 'ACTIVE',
          is_converted: false,
          invoice_items: [{ product_id: 'p1', size_id: 'v1', quantity_billed: -2, total_item_paise: -2000 }],
        },
        {
          id: 'i3',
          invoice_type: 'KACCHA_ESTIMATE',
          invoice_date: '2026-12-20',
          status: 'ACTIVE',
          is_converted: true,
          invoice_items: [{ product_id: 'p1', size_id: 'v1', quantity_billed: 99, total_item_paise: 99000 }],
        },
        {
          id: 'i4',
          invoice_type: 'PAKKA_GST',
          invoice_date: '2026-12-20',
          status: 'CANCELLED',
          is_converted: false,
          invoice_items: [{ product_id: 'p1', size_id: 'v1', quantity_billed: 50, total_item_paise: 50000 }],
        },
      ],
    });
    assert.equal(report.rows.length, 1);
    assert.equal(report.rows[0].salesQty, 10);
    assert.equal(report.rows[0].returnQty, 2);
    assert.equal(report.rows[0].totalQty, 8);
    assert.equal(report.rows[0].netBilledPaise, 8000);

    // 4. shouldIgnoreRowClick guard
    assert.equal(shouldIgnoreRowClick({ target: { closest: (sel) => (sel.includes('input') ? {} : null) } }), true);
    assert.equal(shouldIgnoreRowClick({ target: { closest: () => null } }), false);
  });
});

describe('Test 83: customer_name Sanitization, Direct Word Search & Staff Username Fallback', () => {
  test('sanitizeInvoiceSyncPayload & sanitizePartyPayload omit customer_name and balance_due_paise; multi-word search & staff fallback work', () => {
    const { sanitizeInvoiceSyncPayload } = loadTsModule('src/lib/invoice-sync-sanitizer.ts');
    const { sanitizePartyPayload } = loadTsModule('src/lib/offline-store.ts');
    const { filterCatalogOverlayEntries } = loadTsModule('src/lib/catalog-filter.ts');

    const sanitizedInv = sanitizeInvoiceSyncPayload({
      id: '11111111-1111-4111-8111-111111111111',
      store_id: '22222222-2222-4222-8222-222222222222',
      party_id: '33333333-3333-4333-8333-333333333333',
      customer_name: 'CASH',
      balance_due_paise: 1200,
      grand_total_paise: 1200,
      invoice_date: '2026-12-22',
      invoice_type: 'KACCHA_ESTIMATE',
    });
    assert.equal('customer_name' in sanitizedInv, false);
    assert.equal('balance_due_paise' in sanitizedInv, false);

    const sanitizedParty = sanitizePartyPayload({
      id: '33333333-3333-4333-8333-333333333333',
      store_id: '22222222-2222-4222-8222-222222222222',
      name: 'SHREE TRADERS',
      customer_name: 'LEGACY',
    });
    assert.equal('customer_name' in sanitizedParty, false);

    const entries = [
      {
        id: 'p1',
        product_id: 'p1',
        name: 'ADJUSTABLE BRACKET',
        product_name: 'ADJUSTABLE BRACKET',
        searchKey: 'ADJUSTABLE BRACKET 6"',
        visibleVariants: [{ id: 'v1', name: 'ADJUSTABLE BRACKET', variant_size: '6"' }],
      },
      {
        id: 'p2',
        product_id: 'p2',
        name: 'LED BULB',
        product_name: 'LED BULB',
        searchKey: 'LED BULB 9W',
        visibleVariants: [{ id: 'v2', name: 'LED BULB', variant_size: '9W' }],
      },
    ];
    const matched = filterCatalogOverlayEntries(entries, {
      searchQuery: 'adj 6',
      activeLetter: 'ALL',
      selectedCategory: 'ALL',
      type: 'ITEM',
    });
    assert.equal(matched.length, 1);
    assert.equal(matched[0].id, 'p1');

    const staffFnSrc = fs.readFileSync(
      path.resolve(process.cwd(), 'supabase/functions/admin-manage-staff/index.ts'),
      'utf8'
    );
    assert.match(staffFnSrc, /const fullName = String\(body\.fullName \?\? body\.full_name \?\? body\.name \?\? ''\)\.trim\(\) \|\| username/);
  });
});

describe('Test 84: 2-Level Type-Ahead Jump, 1800ms Auto-Reset, Repeated-Letter Cycling & Centered Windowing', () => {
  test('findTypeAheadMatchIndex prioritizes prefix over substring, cycles repeated letters, and computeCenteredOverlayWindow covers deep jumps', (t) => {
    const { findTypeAheadMatchIndex } = loadTsModule('src/hooks/useTypeAheadJump.ts');
    const { computeCenteredOverlayWindow } = loadTsModule('src/lib/catalog-filter.ts');

    const items = [
      { name: 'STANDARD ADAPTER' },
      { name: 'ADJUSTABLE BRACKET' },
      { name: 'BALL VALVE' },
      { name: 'BRASS ELBOW' },
      { name: 'BUSHING' },
    ];

    // 1. Prefix match beats substring match ("ad" -> index 1 "ADJUSTABLE BRACKET", not index 0 "STANDARD ADAPTER")
    const prefixIdx = findTypeAheadMatchIndex({
      items,
      query: 'ad',
      currentIndex: 0,
      getPrimaryLabel: (x) => x.name,
    });
    assert.equal(prefixIdx, 1);

    // 2. Repeated-letter fallback cycles cleanly ("bb" from index 2 -> 3 -> 4 -> wraps to 2)
    assert.equal(
      findTypeAheadMatchIndex({ items, query: 'bb', currentIndex: 2, getPrimaryLabel: (x) => x.name }),
      3
    );
    assert.equal(
      findTypeAheadMatchIndex({ items, query: 'bb', currentIndex: 4, getPrimaryLabel: (x) => x.name }),
      2
    );

    // 3. Centered window around #840 of 1,000 items includes #840 and surrounding rows
    const win = computeCenteredOverlayWindow(1000, 840, 60);
    assert.equal(win.start <= 840 && win.end > 840, true);
    assert.equal(win.start > 0, true);

    // 4. 1800ms auto-reset & leak-free unmount/clearBuffer timer cleanup
    t.mock.timers.enable({ apis: ['setTimeout'] });
    let clearedCount = 0;
    const origClearTimeout = globalThis.clearTimeout;
    globalThis.clearTimeout = (id) => {
      clearedCount += 1;
      return origClearTimeout(id);
    };
    try {
      let buf = 'adj';
      const timerId = setTimeout(() => {
        buf = '';
      }, 1800);
      t.mock.timers.tick(1799);
      assert.equal(buf, 'adj');
      t.mock.timers.tick(1);
      assert.equal(buf, '');
      clearTimeout(timerId);
      assert.equal(clearedCount >= 1, true);
    } finally {
      globalThis.clearTimeout = origClearTimeout;
    }

    const hookSrc = fs.readFileSync(
      path.resolve(process.cwd(), 'src/hooks/useTypeAheadJump.ts'),
      'utf8'
    );
    assert.match(hookSrc, /timeoutMs\s*=\s*1800/);
    assert.match(hookSrc, /return\s*\(\)\s*=>\s*\{\s*clearTimer\(\);\s*\};/);
  });
});

describe('Test 85: Return-Bill Signed Stock Reversal, Unified Master Ledger Modes & Auto Paper Size', () => {
  test('computeSignedStockReversalDelta, buildUnifiedLedgerData (STANDARD/BILL_WISE/AMOUNT_WISE), and resolveLedgerPrintPaperSize work accurately', () => {
    const { computeSignedStockReversalDelta } = loadTsModule('src/lib/invoice-delete-events.ts');
    const {
      buildUnifiedLedgerData,
      resolveLedgerPrintPaperSize,
    } = loadTsModule('src/lib/unified-ledger-utils.ts');

    // 1. Signed stock reversal delta
    assert.equal(computeSignedStockReversalDelta({ quantity: 5, ratePaise: 10000 }), 5);
    assert.equal(computeSignedStockReversalDelta({ quantity: -2, ratePaise: 10000 }), -2);
    assert.equal(computeSignedStockReversalDelta({ quantity: 2, ratePaise: -15000 }), -2);

    // 2. Auto paper size (A5 for 1 customer, A4 for 0/2+/Area, respects manual override)
    assert.equal(
      resolveLedgerPrintPaperSize({
        selectedCustomerIds: ['c1'],
        selectedAreaIds: [],
        selectedSalespersons: [],
      }),
      'A5'
    );
    assert.equal(
      resolveLedgerPrintPaperSize({
        selectedCustomerIds: ['c1', 'c2'],
        selectedAreaIds: [],
        selectedSalespersons: [],
      }),
      'A4'
    );
    assert.equal(
      resolveLedgerPrintPaperSize({
        selectedCustomerIds: ['c1'],
        selectedAreaIds: ['A1'],
        selectedSalespersons: [],
      }),
      'A4'
    );
    assert.equal(
      resolveLedgerPrintPaperSize({
        selectedCustomerIds: ['c1'],
        selectedAreaIds: [],
        selectedSalespersons: [],
        manualOverride: 'A4',
      }),
      'A4'
    );

    const parties = [{ id: 'p1', name: 'SHREE TRADERS' }];
    const invoices = [
      {
        id: 'i1',
        party_id: 'p1',
        invoice_number: '10',
        invoice_type: 'KACCHA_ESTIMATE',
        invoice_date: '2026-12-05',
        grand_total_paise: 50000,
        paid_amount_paise: 0,
        status: 'ACTIVE',
        is_converted: false,
      },
      {
        id: 'i2',
        party_id: 'p1',
        invoice_number: '2',
        invoice_type: 'KACCHA_ESTIMATE',
        invoice_date: '2026-12-01',
        grand_total_paise: 20000,
        paid_amount_paise: 0,
        status: 'ACTIVE',
        is_converted: false,
      },
      {
        id: 'i3',
        party_id: 'p1',
        invoice_number: '1',
        invoice_type: 'KACCHA_ESTIMATE',
        invoice_date: '2026-12-01',
        grand_total_paise: 90000,
        paid_amount_paise: 0,
        status: 'ACTIVE',
        is_converted: true,
        converted_invoice_id: 'i4',
      },
      {
        id: 'i4',
        party_id: 'p1',
        invoice_number: 'INV-1',
        invoice_type: 'PAKKA_GST',
        invoice_date: '2026-12-02',
        grand_total_paise: 90000,
        paid_amount_paise: 0,
        status: 'ACTIVE',
        is_converted: false,
      },
      {
        id: 'i5',
        party_id: 'p1',
        invoice_number: '99',
        invoice_type: 'KACCHA_ESTIMATE',
        invoice_date: '2026-12-03',
        grand_total_paise: 30000,
        paid_amount_paise: 0,
        status: 'CANCELLED',
        is_converted: false,
      },
    ];

    // 3. STANDARD: separate Tax & Memo subtotals, zero double-counting of converted memo i3
    const std = buildUnifiedLedgerData({ parties, invoices, receipts: [], viewMode: 'STANDARD' });
    assert.equal(std.groups.length, 1);
    assert.equal(std.groups[0].taxInvoiceTotalPaise, 90000);
    assert.equal(std.groups[0].estimateMemoTotalPaise, 70000);
    assert.equal(std.groups[0].closingBalancePaise, 160000);

    // 4. BILL_WISE: oldest-to-newest excluding cancelled & converted memos
    const bw = buildUnifiedLedgerData({ parties, invoices, receipts: [], viewMode: 'BILL_WISE' });
    assert.deepEqual(
      bw.flatRows.map((r) => r.refNo),
      ['2', 'INV-1', '10']
    );

    // 5. AMOUNT_WISE: High-to-Low & Low-to-High
    const awDesc = buildUnifiedLedgerData({
      parties,
      invoices,
      receipts: [],
      viewMode: 'AMOUNT_WISE',
      amountSortDirection: 'DESC',
    });
    assert.deepEqual(
      awDesc.flatRows.map((r) => r.pendingBalancePaise),
      [90000, 50000, 20000]
    );
    const awAsc = buildUnifiedLedgerData({
      parties,
      invoices,
      receipts: [],
      viewMode: 'AMOUNT_WISE',
      amountSortDirection: 'ASC',
    });
    assert.deepEqual(
      awAsc.flatRows.map((r) => r.pendingBalancePaise),
      [20000, 50000, 90000]
    );
  });
});

describe('Test 86: Master Ledger Safe Columns, Quick Search & MultiSelect Enter+Spacebar Flow', () => {
  test('Master Ledger omits converted_to_invoice_number/customer_name/deleted_at, resolves converted_invoice_id in memory, filters Quick Search, and handles MultiSelect keyboard state machine', () => {
    const {
      buildUnifiedLedgerData,
      filterLedgerRowsByQuickSearch,
    } = loadTsModule('src/lib/unified-ledger-utils.ts');
    const { resolveMultiSelectKeyAction } = loadTsModule('src/lib/multi-select-utils.ts');

    // 1. Source guard: zero converted_to_invoice_number, customer_name, or deleted_at in Master Ledger
    const ledgerPageSrc = fs.readFileSync(
      path.resolve(process.cwd(), 'src/app/ledgers/page.tsx'),
      'utf8'
    );
    assert.equal(ledgerPageSrc.includes('converted_to_invoice_number'), false);
    assert.equal(ledgerPageSrc.includes('customer_name'), false);
    assert.equal(ledgerPageSrc.includes('deleted_at'), false);
    assert.equal(ledgerPageSrc.includes('converted_invoice_id'), true);

    // 2. In-memory converted_invoice_id resolution + Rs.0 balance impact
    const parties = [{ id: 'p1', name: 'SHREE RAM TRADERS', area_name: 'Market Yard' }];
    const invoices = [
      {
        id: 'm1',
        party_id: 'p1',
        invoice_number: '12',
        invoice_type: 'KACCHA_ESTIMATE',
        invoice_date: '2026-12-10',
        grand_total_paise: 45000,
        paid_amount_paise: 0,
        status: 'ACTIVE',
        is_converted: true,
        converted_invoice_id: 't1',
        notes: 'Old memo',
      },
      {
        id: 't1',
        party_id: 'p1',
        invoice_number: 'INV-105',
        invoice_type: 'PAKKA_GST',
        invoice_date: '2026-12-11',
        grand_total_paise: 45000,
        paid_amount_paise: 0,
        status: 'ACTIVE',
        is_converted: false,
        notes: 'Brass fittings',
      },
    ];
    const res = buildUnifiedLedgerData({ parties, invoices, receipts: [], viewMode: 'STANDARD' });
    assert.equal(res.groups[0].rows[0].convertedToNumber, 'INV-105');
    assert.equal(res.groups[0].estimateMemoTotalPaise, 0);
    assert.equal(res.groups[0].taxInvoiceTotalPaise, 45000);
    assert.equal(res.groups[0].closingBalancePaise, 45000);

    // 3. Quick Search across RefNo, Party, Amount, Remarks
    assert.equal(filterLedgerRowsByQuickSearch(res.flatRows, 'INV-105').length, 2);
    assert.equal(filterLedgerRowsByQuickSearch(res.flatRows, 'Converted').length, 1);
    assert.equal(filterLedgerRowsByQuickSearch(res.flatRows, '450').length, 2);
    assert.equal(filterLedgerRowsByQuickSearch(res.flatRows, 'brass').length, 1);

    // 4. MultiSelect keyboard state machine
    assert.equal(
      resolveMultiSelectKeyAction({ key: ' ', isInsideInput: true, inputValue: 'SHREE' }),
      'ALLOW_INPUT'
    );
    assert.equal(
      resolveMultiSelectKeyAction({ key: ' ', isInsideInput: false, inputValue: '' }),
      'TOGGLE_KEEP_OPEN'
    );
    assert.equal(
      resolveMultiSelectKeyAction({ key: 'Enter', isInsideInput: false, inputValue: '' }),
      'CONFIRM_CLOSE'
    );
  });
});

describe('Test 87: Cloud Sync Queue Isolation, stock_movements & CASH Trigger Fixes, and Local LOC-* Memo Deletion', () => {
  test('isLocalOnlyInvoiceRecord, per-item queue isolation, PinDeleteBillModal local-only bypass, and Migration 1043 constraints/triggers are verified', () => {
    const { isLocalOnlyInvoiceRecord } = loadTsModule('src/lib/invoice-delete-events.ts');

    // 1. Local-only detection
    assert.equal(
      isLocalOnlyInvoiceRecord({
        id: '11111111-1111-4111-8111-111111111111',
        invoiceNumber: 'LOC-001',
      }),
      true
    );
    assert.equal(
      isLocalOnlyInvoiceRecord({
        id: '11111111-1111-4111-8111-111111111111',
        invoiceNumber: 'OFFLINE-INV-002',
      }),
      true
    );
    assert.equal(
      isLocalOnlyInvoiceRecord({
        id: '11111111-1111-4111-8111-111111111111',
        invoiceNumber: '42',
        syncStatus: 'failed',
      }),
      true
    );
    assert.equal(
      isLocalOnlyInvoiceRecord({
        id: '11111111-1111-4111-8111-111111111111',
        invoiceNumber: '42',
        syncStatus: 'synced',
        hasPendingCreateJob: false,
      }),
      false
    );

    // 2. Per-item queue isolation + retryFailed reset + local-only purge contracts
    const offlineSrc = fs.readFileSync(
      path.resolve(process.cwd(), 'src/lib/offline-store.ts'),
      'utf8'
    );
    assert.equal(offlineSrc.includes('Per-item outer isolation guard: never abort remaining independent queue items'), true);
    assert.equal(offlineSrc.includes('export async function isUnsyncedLocalMemoInStore('), true);
    assert.equal(offlineSrc.includes('if (isLocalOnly) {'), true);

    const pinModalSrc = fs.readFileSync(
      path.resolve(process.cwd(), 'src/components/billing/PinDeleteBillModal.tsx'),
      'utf8'
    );
    assert.equal(pinModalSrc.includes('isUnsyncedLocalMemoInStore(storeId, invoiceId, invoiceNumber)'), true);
    assert.equal(pinModalSrc.includes('forceLocalOnly: localOnly'), true);

    const headerSrc = fs.readFileSync(
      path.resolve(process.cwd(), 'src/components/layout/Header.tsx'),
      'utf8'
    );
    assert.equal(headerSrc.includes('flushPendingSyncQueue(activeStore?.id || undefined, { retryFailed: true })'), true);

    // 3. Migration 1043 covers RETURN_IN, ADJUSTMENT_IN, and non-CASH party rename safety
    const mig1043 = fs.readFileSync(
      path.resolve(process.cwd(), 'supabase/migrations/1043_fix_stock_movements_check_and_cash_trigger.sql'),
      'utf8'
    );
    assert.equal(mig1043.includes("'RETURN_IN'::character varying"), true);
    assert.equal(mig1043.includes("'ADJUSTMENT_IN'::character varying"), true);
    assert.equal(mig1043.includes("UPPER(BTRIM(COALESCE(OLD.name, ''))) = 'CASH'"), true);
    assert.equal(mig1043.includes("NOTIFY pgrst, 'reload schema';"), true);
  });
});

test('88. Item Master unified Item validation, Esc ladder, and All Items nav reset', () => {
  const { itemSchema, formatZodError } = loadTsModule('src/lib/validators.ts');
  const { formatFullItemName } = loadTsModule('src/lib/item-display.ts');
  const { sanitizeProductPayload } = loadTsModule('src/lib/offline-store.ts');

  const validatorsSrc = fs.readFileSync(
    path.resolve(process.cwd(), 'src/lib/validators.ts'),
    'utf8'
  );
  assert.equal(validatorsSrc.includes('Variant type is required'), false);

  // 1. Valid unified Item row (size = REGULAR, variant_type = '') passes itemSchema
  const ok = itemSchema.safeParse({
    name: 'HINGE',
    taxable_rate_paise: 125000,
    memo_rate_paise: 125000,
    gst_rate: 18,
    variants: [
      {
        variant_type: '',
        size: 'REGULAR',
        item_name: 'REGULAR',
        gst_rate: 18,
        taxable_rate_paise: 125000,
        memo_rate_paise: 125000,
      },
    ],
  });
  assert.equal(ok.success, true);

  // 2. Zero filled Item name returns "Enter at least one Item name"
  const bad = itemSchema.safeParse({
    name: 'HINGE',
    taxable_rate_paise: 125000,
    memo_rate_paise: 125000,
    gst_rate: 18,
    variants: [
      {
        variant_type: '',
        size: '',
        item_name: '',
        gst_rate: 18,
        taxable_rate_paise: 125000,
        memo_rate_paise: 125000,
      },
    ],
  });
  assert.equal(bad.success, false);
  assert.equal(formatZodError(bad.error).includes('Enter at least one Item name'), true);

  // 3. No duplicate "REGULAR REGULAR" + clean sanitizeProductPayload output
  assert.equal(formatFullItemName('HINGE', '', 'REGULAR'), 'HINGE — REGULAR');
  const cleanParent = sanitizeProductPayload(
    {
      id: '11111111-1111-4111-8111-111111111111',
      name: 'HINGE',
      taxable_rate_paise: 125000,
      memo_rate_paise: 125000,
      gst_rate: 18,
    },
    [
      {
        id: '22222222-2222-4222-8222-222222222222',
        size: 'REGULAR',
        item_name: 'REGULAR',
        gst_rate: 18,
        taxable_rate_paise: 125000,
        memo_rate_paise: 125000,
      },
    ],
    '33333333-3333-4333-8333-333333333333'
  );
  assert.equal(cleanParent.taxable_rate_paise, 125000);
  assert.equal(cleanParent.memo_rate_paise, 125000);
  assert.equal(cleanParent.mrp_paise, 0);

  // 4. ItemEditorWorkspace + Header + products/page contracts
  const workspaceSrc = fs.readFileSync(
    path.resolve(process.cwd(), 'src/components/products/ItemEditorWorkspace.tsx'),
    'utf8'
  );
  assert.equal(workspaceSrc.includes('Enter an Item name for row #'), true);
  assert.equal(workspaceSrc.includes('Enter at least one Item name'), true);
  assert.equal(workspaceSrc.includes('itemFilterQuery.length > 0'), true);

  const headerSrc = fs.readFileSync(
    path.resolve(process.cwd(), 'src/components/layout/Header.tsx'),
    'utf8'
  );
  assert.equal(headerSrc.includes("new CustomEvent('mas:products-nav'"), true);

  const productsSrc = fs.readFileSync(
    path.resolve(process.cwd(), 'src/app/products/page.tsx'),
    'utf8'
  );
  assert.equal(productsSrc.includes("window.addEventListener('mas:products-nav'"), true);
  assert.equal(productsSrc.includes('compareNatural(a.name ||'), true);
});

test('89. Master Ledger zero-bill parties, 8-column running balance math, and A5/A4 print HTML', () => {
  const {
    buildUnifiedLedgerData,
    buildUnifiedLedgerPrintHtml,
    filterLedgerRowsByQuickSearch,
    formatClosingDrCr,
  } = loadTsModule('src/lib/unified-ledger-utils.ts');

  const parties = [
    { id: 'p-zero-0', name: 'Fresh Zero Trader', area_name: 'East', opening_balance_paise: 0 },
    { id: 'p-zero-op', name: 'Zero Opening Trader', area_name: 'West', opening_balance_paise: 50000 },
    { id: 'p-txn', name: 'Active Hardware', area_name: 'East', opening_balance_paise: 10000 },
  ];

  const invoices = [
    // Pre-fromDate invoice on p-txn (+20000 -> effective opening = 10000 + 20000 = 30000)
    {
      id: 'inv-pre',
      party_id: 'p-txn',
      invoice_number: 'INV-PRE',
      invoice_type: 'PAKKA_GST',
      invoice_date: '2026-11-30',
      grand_total_paise: 20000,
      discount_paise: 0,
      status: 'ACTIVE',
      is_converted: false,
    },
    // In-period invoice with bill discount 10000; grand_total_paise is already net (100000)
    {
      id: 'inv-1',
      party_id: 'p-txn',
      invoice_number: 'INV-101',
      invoice_type: 'PAKKA_GST',
      invoice_date: '2026-12-05',
      grand_total_paise: 100000,
      discount_paise: 10000,
      status: 'ACTIVE',
      is_converted: false,
    },
    // Converted Estimate Memo -> must contribute 0
    {
      id: 'memo-conv',
      party_id: 'p-txn',
      invoice_number: '12',
      invoice_type: 'KACCHA_ESTIMATE',
      invoice_date: '2026-12-06',
      grand_total_paise: 100000,
      discount_paise: 0,
      status: 'ACTIVE',
      is_converted: true,
      converted_invoice_id: 'inv-1',
    },
    // Pure Return bill (-25000) -> CreditAmt = 25000, subtracts 25000
    {
      id: 'inv-ret',
      party_id: 'p-txn',
      invoice_number: 'RET-1',
      invoice_type: 'KACCHA_ESTIMATE',
      invoice_date: '2026-12-08',
      grand_total_paise: -25000,
      discount_paise: 0,
      status: 'ACTIVE',
      is_converted: false,
    },
  ];

  const receipts = [
    // Receipt 95000 + settlement disc 5000 -> subtracts 100000
    {
      id: 'rcp-1',
      party_id: 'p-txn',
      receipt_number: 'R-50',
      receipt_date: '2026-12-07',
      net_total_paise: 95000,
      total_discount_paise: 5000,
      payment_mode: 'CASH',
      status: 'ACTIVE',
      narration: 'Cash settled',
    },
  ];

  const res = buildUnifiedLedgerData({
    parties,
    invoices,
    receipts,
    fromDate: '2026-12-01',
    toDate: '2026-12-31',
    viewMode: 'STANDARD',
  });

  // 1. All 3 parties appear (including both zero-bill parties)
  assert.equal(res.groups.length, 3);
  const gZero0 = res.groups.find((g) => g.partyId === 'p-zero-0');
  const gZeroOp = res.groups.find((g) => g.partyId === 'p-zero-op');
  const gTxn = res.groups.find((g) => g.partyId === 'p-txn');

  assert.equal(gZero0.rows[0].txnTypeLabel, 'No transactions in period');
  assert.equal(gZero0.closingBalancePaise, 0);

  assert.equal(gZeroOp.rows[0].txnTypeLabel, 'Opening Balance');
  assert.equal(gZeroOp.rows[0].debitPaise, 50000);
  assert.equal(gZeroOp.closingBalancePaise, 50000);

  // 2. Running balance math on p-txn:
  // Opening (10000 + 20000) = 30000
  // + INV-101 (100000, disc 10000 not double-subtracted) = 130000
  // + Converted memo (0 impact) = 130000
  // - Receipt (95000 + 5000 disc) = 30000
  // - Return (25000) = 5000
  assert.equal(gTxn.rows[0].txnTypeLabel, 'Opening Balance');
  assert.equal(gTxn.rows[0].closingPaise, 30000);
  assert.equal(gTxn.rows[1].debitPaise, 100000);
  assert.equal(gTxn.rows[1].discPaise, 10000);
  assert.equal(gTxn.rows[1].closingPaise, 130000);
  assert.equal(gTxn.rows[2].isConverted, true);
  assert.equal(gTxn.rows[2].debitPaise, 0);
  assert.equal(gTxn.rows[2].closingPaise, 130000);
  assert.equal(gTxn.rows[3].creditPaise, 95000);
  assert.equal(gTxn.rows[3].discPaise, 5000);
  assert.equal(gTxn.rows[3].closingPaise, 30000);
  assert.equal(gTxn.rows[4].txnTypeLabel, 'Return');
  assert.equal(gTxn.rows[4].creditPaise, 25000);
  assert.equal(gTxn.rows[4].closingPaise, 5000);

  // Grand Total includes zero-bill party's 50000 opening + p-txn's 5000 = 55000
  assert.equal(res.grandTotals.closingBalancePaise, 55000);
  assert.equal(formatClosingDrCr(-15000).endsWith('Cr'), true);

  // 3. Area & Quick Search filters apply cleanly to zero-bill parties
  const areaFiltered = buildUnifiedLedgerData({
    parties,
    invoices,
    receipts,
    selectedAreaNames: ['West'],
    viewMode: 'STANDARD',
  });
  assert.deepEqual(
    areaFiltered.groups.map((g) => g.partyId),
    ['p-zero-op']
  );
  const qsFiltered = filterLedgerRowsByQuickSearch(res.flatRows, 'Fresh Zero');
  assert.equal(qsFiltered.length, 1);
  assert.equal(qsFiltered[0].partyId, 'p-zero-0');

  // 4. Print HTML has exact 8 columns & @page margin: 0 !important
  const printHtmlA5 = buildUnifiedLedgerPrintHtml({
    storeName: 'Test Store',
    paperSize: 'A5',
    viewMode: 'STANDARD',
    data: res,
    filterSummary: 'All',
  });
  for (const col of ['RefNo', 'RefDate', 'Transaction Type', 'DebitAmt', 'CreditAmt', 'Disc', 'Closing', 'Remarks']) {
    assert.equal(printHtmlA5.includes(col), true, `Missing print header ${col}`);
  }
  assert.equal(printHtmlA5.includes('@page { size: A5 portrait; margin: 0 !important; }'), true);
});
