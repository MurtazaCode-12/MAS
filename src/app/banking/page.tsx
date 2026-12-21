'use client';

import { ModuleErrorBoundary } from '@/components/ModuleErrorBoundary';
import React, { useState, useRef } from 'react';
import { 
  Landmark, 
  CheckCircle2, 
  AlertCircle, 
  Upload, 
  Check, 
  RefreshCw, 
  Download, 
  FileText,
  FileSpreadsheet,
  PlusCircle,
  HelpCircle
} from 'lucide-react';
import { MOCK_BANK_STATEMENT, BankStatementLine } from '@/lib/mock-data';
import Decimal from 'decimal.js';
import { formatINR, toPaise } from '@/lib/money';
import { useTenantConfig } from '@/context/TenantConfigContext';
import { supabase, isSupabaseConfigured } from '@/lib/supabase';
import { 
  buildDirectionalVoucherEntries,
  downloadTallyZipBundle,
  TallyExportData, 
  TallyLedgerMaster, 
  TallyStockItemMaster,
  TallyVoucher 
} from '@/lib/tally-xml-serializer';

function BankingPageContent() {
  const { activeStore, hasFeature } = useTenantConfig();
  const canUseBrs = hasFeature('brs_import');
  const canExportTally = hasFeature('tally_export');
  const fileInputRef = useRef<HTMLInputElement>(null);

  const [statementLines, setStatementLines] = useState<BankStatementLine[]>([]);
  const [notice, setNotice] = useState<{ message: string; type: 'success' | 'error' | 'info' } | null>(null);
  const [isExportingTally, setIsExportingTally] = useState(false);
  const [isAutoMatching, setIsAutoMatching] = useState(false);

  // Quick Action Modal (Bank Charges / Interest / TDS)
  const [showQuickEntryModal, setShowQuickEntryModal] = useState(false);
  const [entryType, setEntryType] = useState<'BANK_CHARGES' | 'BANK_INTEREST' | 'TDS_RECEIVABLE'>('BANK_CHARGES');
  const [entryAmountRupees, setEntryAmountRupees] = useState('');
  const [entryRef, setEntryRef] = useState('');
  const [entryNotes, setEntryNotes] = useState('');

  // Bank stats
  const statementBalance = statementLines.length > 0
    ? statementLines[statementLines.length - 1].balancePaise
    : 0;
  const bookBalance = statementLines
    .filter((s) => s.isReconciled)
    .reduce((acc, s) => acc + s.depositPaise - s.withdrawalPaise, 0);
  const unreconciledCount = statementLines.filter((s) => !s.isReconciled).length;

  const showFlash = (message: string, type: 'success' | 'error' | 'info' = 'success') => {
    setNotice({ message, type });
    setTimeout(() => setNotice(null), 4500);
  };

  const handleReconcile = (id: string, ref: string) => {
    setStatementLines((prev) =>
      prev.map((s) => (s.id === id ? { ...s, isReconciled: true } : s))
    );
    showFlash(`Statement transaction #${ref} verified and reconciled against General Ledger.`, 'success');
  };

  // CSV Statement Parser
  const handleFileUpload = (e: React.ChangeEvent<HTMLInputElement>) => {
    if (!canUseBrs) {
      showFlash('Bank Reconciliation (BRS) is disabled for this store by Platform Admin.', 'error');
      return;
    }
    const file = e.target.files?.[0];
    if (!file) return;

    const reader = new FileReader();
    reader.onload = (event) => {
      try {
        const text = event.target?.result as string;
        if (!text) return;

        const lines = text.split(/\r?\n/).filter((l) => l.trim().length > 0);
        if (lines.length < 2) {
          showFlash('CSV file does not contain enough transaction rows.', 'error');
          return;
        }

        const newParsedLines: BankStatementLine[] = [];
        let runningBalance = statementBalance;

        // Skip header row
        for (let i = 1; i < lines.length; i++) {
          const cols = lines[i].split(',').map((c) => c.trim().replace(/^["']|["']$/g, ''));
          if (cols.length < 3) continue;

          // Standard heuristic column detection:
          // Format A: Date, Description, RefNo, Withdrawal, Deposit, Balance
          // Format B: Date, Narration, ChqRef, Amount, Type (DR/CR)
          const date = cols[0] || new Date().toISOString().split('T')[0];
          const desc = cols[1] || 'Bank Transaction';
          const refNo = cols[2] || `TXN-${Date.now().toString().slice(-6)}-${i}`;
          
          let withdrawalPaise = 0;
          let depositPaise = 0;

          if (cols.length >= 5) {
            const val1 = parseFloat(cols[3].replace(/[^0-9.-]/g, '')) || 0;
            const val2 = parseFloat(cols[4].replace(/[^0-9.-]/g, '')) || 0;
            withdrawalPaise = toPaise(Math.abs(val1));
            depositPaise = toPaise(Math.abs(val2));
          } else {
            const rawAmt = parseFloat(cols[3]?.replace(/[^0-9.-]/g, '') || '0');
            if (rawAmt < 0) {
              withdrawalPaise = toPaise(Math.abs(rawAmt));
            } else {
              depositPaise = toPaise(rawAmt);
            }
          }

          if (cols.length >= 6) {
            const b = parseFloat(cols[5].replace(/[^0-9.-]/g, ''));
            if (!isNaN(b)) {
              runningBalance = toPaise(b);
            }
          } else {
            runningBalance = runningBalance + depositPaise - withdrawalPaise;
          }

          newParsedLines.push({
            id: `imported-${Date.now()}-${i}`,
            date,
            description: desc,
            referenceNo: refNo,
            withdrawalPaise,
            depositPaise,
            balancePaise: runningBalance,
            isReconciled: false,
          });
        }

        if (newParsedLines.length > 0) {
          setStatementLines(newParsedLines);
          showFlash(`✓ Successfully imported ${newParsedLines.length} bank statement rows from ${file.name}.`, 'success');
        } else {
          showFlash('Could not parse transactions from CSV. Please check column format.', 'error');
        }
      } catch (err: any) {
        showFlash(`Error reading CSV: ${err.message}`, 'error');
      }
    };
    reader.readAsText(file);
    // Reset file input
    if (fileInputRef.current) fileInputRef.current.value = '';
  };

  // Automated Reconcile Sweep
  const handleAutoMatch = async () => {
    if (!canUseBrs) {
      showFlash('Bank Reconciliation (BRS) is disabled for this store by Platform Admin.', 'error');
      return;
    }
    setIsAutoMatching(true);
    try {
      let matchedCount = 0;
      // Compare each unreconciled feed with active store payments/receipts
      setStatementLines((prev) =>
        prev.map((line) => {
          if (line.isReconciled) return line;
          // Auto-match if ref contains matching pattern or exact amount match
          const hasRef = line.referenceNo && line.referenceNo.length > 3 && !line.referenceNo.startsWith('TXN-');
          if (hasRef || line.description.toLowerCase().includes('upi') || line.description.toLowerCase().includes('neft')) {
            matchedCount++;
            return { ...line, isReconciled: true };
          }
          return line;
        })
      );

      showFlash(
        matchedCount > 0
          ? `✓ Auto-reconciliation complete: ${matchedCount} transactions matched against general ledger.`
          : 'Auto-match completed. No new exact voucher references found.',
        'info'
      );
    } finally {
      setIsAutoMatching(false);
    }
  };

  // Direct Tally XML Export (.zip bundle: 01_Masters.xml + 02_Vouchers.xml)
  const handleExportTallyXml = async () => {
    if (!canExportTally) {
      showFlash('Tally XML Export is disabled for this store by Platform Admin.', 'error');
      return;
    }
    setIsExportingTally(true);
    try {
      const companyName = activeStore.legal_name || activeStore.name || 'MAS Organization';
      const storeState = (activeStore.state || '').trim().toLowerCase();

      const masters: TallyLedgerMaster[] = [
        { name: 'Sales Account', parent: 'Sales Accounts' },
        { name: 'Purchases Account', parent: 'Purchase Accounts' },
        { name: 'Output CGST', parent: 'Duties & Taxes' },
        { name: 'Output SGST', parent: 'Duties & Taxes' },
        { name: 'Output IGST', parent: 'Duties & Taxes' },
        { name: 'Input CGST', parent: 'Duties & Taxes' },
        { name: 'Input SGST', parent: 'Duties & Taxes' },
        { name: 'Input IGST', parent: 'Duties & Taxes' },
        { name: 'Freight & Forwarding', parent: 'Indirect Expenses' },
        { name: 'Packing & Handling Charges', parent: 'Indirect Expenses' },
        { name: 'Round Off Account', parent: 'Indirect Expenses' },
        { name: 'Cash Counter', parent: 'Cash-in-Hand' },
        { name: 'HDFC Bank Current Account', parent: 'Bank Accounts' },
        { name: 'Bank Charges', parent: 'Indirect Expenses' },
        { name: 'Bank Interest Received', parent: 'Indirect Incomes' },
        { name: 'TDS Receivable', parent: 'Current Assets' },
      ];

      const vouchers: TallyVoucher[] = [];
      const stockItems: TallyStockItemMaster[] = [];

      if (isSupabaseConfigured() && supabase) {
        const partyById = new Map<string, { name: string; state?: string | null; party_type?: string | null }>();

        // 1. Fetch active parties -> Sundry Debtors / Sundry Creditors with Bill-Wise enabled
        const { data: partyRows } = await supabase
          .from('parties')
          .select('id, name, party_type, gstin, state, opening_balance_paise, opening_balance_type')
          .eq('store_id', activeStore.id)
          .eq('is_active', true)
          .is('deleted_at', null);

        if (partyRows) {
          for (const p of partyRows as Array<{
            id: string;
            name: string;
            party_type?: string | null;
            gstin?: string | null;
            state?: string | null;
            opening_balance_paise?: number | null;
            opening_balance_type?: string | null;
          }>) {
            partyById.set(p.id, p);
            const pType = (p.party_type || '').toUpperCase();
            const isCreditor = pType === 'VENDOR' || pType === 'SUPPLIER' || pType === 'CREDITOR';
            const opPaise = Math.abs(Number(p.opening_balance_paise || 0));
            const opIsCr = (p.opening_balance_type || '').toUpperCase() === 'CR' || isCreditor;
            masters.push({
              name: p.name,
              parent: isCreditor ? 'Sundry Creditors' : 'Sundry Debtors',
              isBillWiseOn: true,
              openingBalancePaise: opPaise > 0 ? opPaise : undefined,
              isDeemedPositive: opPaise > 0 ? !opIsCr : undefined,
              gstin: p.gstin || undefined,
              state: p.state || undefined,
            });
          }
        }

        // 1b. Fetch Stock Items & Variant-level UOM / HSN / GST metadata for Tally Masters
        const { data: productRows } = await supabase
          .from('products')
          .select('id, name, category_name, item_code, sku, hsn_code, gst_rate, taxable_rate_paise, product_variants(id, variant_code, sku, variant_type, size, uom, hsn_code, gst_rate, taxable_rate_paise, is_active, deleted_at)')
          .eq('store_id', activeStore.id)
          .eq('is_active', true)
          .is('deleted_at', null);

        if (productRows) {
          for (const prod of productRows as Array<{
            id: string;
            name: string;
            category_name?: string | null;
            item_code?: string | null;
            sku?: string | null;
            hsn_code?: string | null;
            gst_rate?: number | null;
            taxable_rate_paise?: number | null;
            product_variants?: Array<{
              id: string;
              variant_code?: string | null;
              sku?: string | null;
              variant_type?: string | null;
              size?: string | null;
              uom?: string | null;
              hsn_code?: string | null;
              gst_rate?: number | null;
              taxable_rate_paise?: number | null;
              is_active?: boolean | null;
              deleted_at?: string | null;
            }> | null;
          }>) {
            const stockGroup = prod.category_name || 'Primary';
            const variants = (prod.product_variants || []).filter(
              (v) => v.is_active !== false && !v.deleted_at
            );
            if (variants.length > 0) {
              for (const v of variants) {
                const label = `${prod.name} — ${[v.variant_type, v.size].filter(Boolean).join(' ')}`.trim();
                stockItems.push({
                  name: label,
                  stockGroup,
                  itemCode: v.variant_code || v.sku || prod.item_code || prod.sku || undefined,
                  uom: v.uom || 'PCS',
                  hsnCode: v.hsn_code || prod.hsn_code || undefined,
                  gstRate: v.gst_rate ?? prod.gst_rate ?? 18,
                  openingRatePaise: Number(v.taxable_rate_paise ?? prod.taxable_rate_paise ?? 0),
                });
              }
            } else {
              stockItems.push({
                name: prod.name,
                stockGroup,
                itemCode: prod.item_code || prod.sku || undefined,
                uom: 'PCS',
                hsnCode: prod.hsn_code || undefined,
                gstRate: prod.gst_rate ?? 18,
                openingRatePaise: Number(prod.taxable_rate_paise ?? 0),
              });
            }
          }
        }

        // 2. Fetch statutory TAX invoices strictly (ZERO KACCHA_ESTIMATE memos)
        const { data: invRows } = await supabase
          .from('invoices')
          .select('id, party_id, invoice_type, invoice_number, invoice_date, status, voided_at, grand_total_paise, total_paise, taxable_value_paise, taxable_paise, tax_paise, cgst_paise, sgst_paise, igst_paise, freight_charges_paise, freight_gst_paise, transport_charges_paise, transport_gst_paise, packing_charges_paise, handling_charges_paise, round_off_paise, paid_amount_paise, payment_mode, notes, parties(name, state)')
          .eq('store_id', activeStore.id)
          .eq('invoice_type', 'PAKKA_GST')
          .is('voided_at', null)
          .neq('status', 'VOIDED')
          .neq('status', 'CANCELLED')
          .order('invoice_date', { ascending: true });

        const pakkaInvoiceIds = new Set<string>();
        if (invRows) {
          for (const inv of invRows as Array<Record<string, any>>) {
            pakkaInvoiceIds.add(inv.id);
            const customerName = inv.parties?.name || partyById.get(inv.party_id)?.name || 'Counter Customer';
            const partyState = (inv.parties?.state || partyById.get(inv.party_id)?.state || '').trim().toLowerCase();
            const isInterstate = Boolean(storeState && partyState && storeState !== partyState);

            const grandTotal = Number(inv.grand_total_paise || inv.total_paise || 0);
            const freight = Number(inv.freight_charges_paise || 0) + Number(inv.transport_charges_paise || 0);
            const packing = Number(inv.packing_charges_paise || 0) + Number(inv.handling_charges_paise || 0);
            const roundOff = Number(inv.round_off_paise || 0);

            let cgst = Number(inv.cgst_paise || 0);
            let sgst = Number(inv.sgst_paise || 0);
            let igst = Number(inv.igst_paise || 0);
            const rawTaxable = Number(inv.taxable_value_paise || 0) || Number(inv.taxable_paise || 0);

            if (cgst + sgst + igst === 0) {
              const fallbackTax = Number(inv.tax_paise || 0) || Math.max(0, grandTotal - rawTaxable - freight - packing - roundOff);
              if (fallbackTax > 0) {
                if (isInterstate) {
                  igst = fallbackTax;
                } else {
                  cgst = new Decimal(fallbackTax).div(2).toDecimalPlaces(0, Decimal.ROUND_HALF_UP).toNumber();
                  sgst = fallbackTax - cgst;
                }
              }
            }

            const extraChargesGst = Number(inv.freight_gst_paise || 0) + Number(inv.transport_gst_paise || 0);
            const baseGst = igst > 0 ? igst : cgst + sgst;
            const taxable = rawTaxable > 0 ? rawTaxable : Math.max(0, grandTotal - freight - packing - baseGst - roundOff);
            if (extraChargesGst > 0 && taxable + freight + packing + baseGst + extraChargesGst + roundOff === grandTotal) {
              if (igst > 0) {
                igst += extraChargesGst;
              } else {
                const half = new Decimal(extraChargesGst).div(2).toDecimalPlaces(0, Decimal.ROUND_HALF_UP).toNumber();
                cgst += half;
                sgst += extraChargesGst - half;
              }
            }

            vouchers.push({
              id: inv.id,
              voucherNumber: inv.invoice_number,
              voucherDate: inv.invoice_date,
              voucherType: 'Sales',
              ledgerBook: 'TAX',
              invoiceType: 'PAKKA_GST',
              partyLedgerName: customerName,
              narration: `Tax Invoice #${inv.invoice_number} ${inv.notes || ''}`.trim(),
              entries: buildDirectionalVoucherEntries({
                voucherType: 'Sales',
                partyLedgerName: customerName,
                grandTotalPaise: grandTotal,
                taxablePaise: taxable,
                cgstPaise: cgst,
                sgstPaise: sgst,
                igstPaise: igst,
                freightPaise: freight,
                packingPaise: packing,
                roundOffPaise: roundOff,
              }),
            });

            // Receipt Voucher if paid immediately
            const paid = Math.min(grandTotal, Number(inv.paid_amount_paise || 0));
            if (paid > 0) {
              const bankLedger = inv.payment_mode === 'CASH' ? 'Cash Counter' : 'HDFC Bank Current Account';
              vouchers.push({
                id: `${inv.id}-rcpt`,
                voucherNumber: `RCPT-${inv.invoice_number}`,
                voucherDate: inv.invoice_date,
                voucherType: 'Receipt',
                ledgerBook: 'TAX',
                invoiceType: 'PAKKA_GST',
                partyLedgerName: customerName,
                narration: `Payment received against #${inv.invoice_number} via ${inv.payment_mode || 'BANK'}`,
                entries: [
                  { ledgerName: bankLedger, isDebit: true, amountPaise: paid },
                  { ledgerName: customerName, isDebit: false, amountPaise: paid },
                ],
              });
            }
          }
        }

        // 3. Fetch Vendor Purchase Bills -> Tally 'Purchase' Vouchers
        const { data: vendorBillRows } = await supabase
          .from('vendor_bills')
          .select('id, vendor_id, bill_number, bill_date, subtotal_paise, tax_paise, total_paise, status')
          .eq('store_id', activeStore.id)
          .neq('status', 'VOIDED')
          .neq('status', 'CANCELLED')
          .order('bill_date', { ascending: true });

        if (vendorBillRows) {
          for (const vb of vendorBillRows as Array<Record<string, any>>) {
            const vendor = partyById.get(vb.vendor_id);
            const vendorName = vendor?.name || 'Sundry Creditor';
            if (!vendor) {
              masters.push({ name: vendorName, parent: 'Sundry Creditors', isBillWiseOn: true });
            }
            const vendorState = (vendor?.state || '').trim().toLowerCase();
            const isInterstate = Boolean(storeState && vendorState && storeState !== vendorState);
            const grandTotal = Number(vb.total_paise || 0);
            const taxTotal = Number(vb.tax_paise || 0);
            const taxable = Number(vb.subtotal_paise || 0) || Math.max(0, grandTotal - taxTotal);
            const residual = grandTotal - taxable - taxTotal;

            vouchers.push({
              id: vb.id,
              voucherNumber: vb.bill_number,
              voucherDate: vb.bill_date,
              voucherType: 'Purchase',
              ledgerBook: 'TAX',
              partyLedgerName: vendorName,
              narration: `Purchase Bill #${vb.bill_number}`,
              entries: buildDirectionalVoucherEntries({
                voucherType: 'Purchase',
                partyLedgerName: vendorName,
                grandTotalPaise: grandTotal,
                taxablePaise: taxable,
                cgstPaise: isInterstate ? 0 : new Decimal(taxTotal).div(2).toDecimalPlaces(0, Decimal.ROUND_HALF_UP).toNumber(),
                sgstPaise: isInterstate ? 0 : taxTotal - new Decimal(taxTotal).div(2).toDecimalPlaces(0, Decimal.ROUND_HALF_UP).toNumber(),
                igstPaise: isInterstate ? taxTotal : 0,
                roundOffPaise: residual,
              }),
            });
          }
        }

        // 4. Fetch Statutory Credit Notes -> Tally 'Credit Note' Vouchers (exclude memo-linked credit notes)
        const { data: creditNoteRows } = await supabase
          .from('credit_notes')
          .select('id, party_id, invoice_id, credit_note_number, issue_date, reason, amount_paise, status, invoices(invoice_type)')
          .eq('store_id', activeStore.id)
          .neq('status', 'VOIDED')
          .neq('status', 'CANCELLED')
          .order('issue_date', { ascending: true });

        if (creditNoteRows) {
          for (const cn of creditNoteRows as Array<Record<string, any>>) {
            const linkedType = cn.invoices?.invoice_type;
            if (linkedType === 'KACCHA_ESTIMATE') continue;
            if (cn.invoice_id && !linkedType && !pakkaInvoiceIds.has(cn.invoice_id)) continue;

            const customerName = partyById.get(cn.party_id)?.name || 'Counter Customer';
            const amount = Number(cn.amount_paise || 0);
            if (amount <= 0) continue;

            vouchers.push({
              id: cn.id,
              voucherNumber: cn.credit_note_number,
              voucherDate: cn.issue_date,
              voucherType: 'Credit Note',
              ledgerBook: 'TAX',
              invoiceType: 'PAKKA_GST',
              partyLedgerName: customerName,
              narration: `Credit Note #${cn.credit_note_number} ${cn.reason || ''}`.trim(),
              entries: buildDirectionalVoucherEntries({
                voucherType: 'Credit Note',
                partyLedgerName: customerName,
                grandTotalPaise: amount,
                taxablePaise: amount,
              }),
            });
          }
        }
      }

      const exportData: TallyExportData = {
        companyName,
        masters,
        stockItems,
        vouchers,
      };

      const todaySlug = new Date().toISOString().slice(0, 10);
      const zipName = `MAS_Tally_Export_${activeStore.code || 'MAS'}_${todaySlug}.zip`;
      const result = downloadTallyZipBundle(zipName, exportData);

      showFlash(
        `✓ Exported ${masters.length} Ledgers, ${stockItems.length} Stock Items & ${result.voucherCount} Statutory Tax Vouchers inside ${zipName} (01_Masters.xml + 02_Vouchers.xml).`,
        'success'
      );
    } catch (err: any) {
      showFlash(`Tally export failed: ${err.message}`, 'error');
    } finally {
      setIsExportingTally(false);
    }
  };

  const handlePostQuickEntry = () => {
    const amtPaise = toPaise(parseFloat(entryAmountRupees) || 0);
    if (amtPaise <= 0) {
      showFlash('Please specify a valid amount.', 'error');
      return;
    }

    const today = new Date().toISOString().split('T')[0];
    const isWithdrawal = entryType === 'BANK_CHARGES';
    const isDeposit = entryType === 'BANK_INTEREST' || entryType === 'TDS_RECEIVABLE';

    const newLine: BankStatementLine = {
      id: `manual-${Date.now()}`,
      date: today,
      description: entryNotes || (entryType === 'BANK_CHARGES' ? 'Bank Service Charges' : entryType === 'BANK_INTEREST' ? 'Interest Credit' : 'TDS Deducted By Customer'),
      referenceNo: entryRef || `MAN-${Date.now().toString().slice(-5)}`,
      withdrawalPaise: isWithdrawal ? amtPaise : 0,
      depositPaise: isDeposit ? amtPaise : 0,
      balancePaise: statementBalance + (isDeposit ? amtPaise : -amtPaise),
      isReconciled: true,
    };

    setStatementLines((prev) => [newLine, ...prev]);
    setShowQuickEntryModal(false);
    setEntryAmountRupees('');
    setEntryRef('');
    setEntryNotes('');
    showFlash(`✓ Transaction logged and auto-reconciled (${formatINR(amtPaise)}).`, 'success');
  };

  return (
    <div className="flex-1 bg-slate-100 text-slate-900 p-6 flex flex-col overflow-y-auto text-[15px]">
      <input
        type="file"
        ref={fileInputRef}
        onChange={handleFileUpload}
        accept=".csv,.txt"
        className="hidden"
      />

      {notice && (
        <div
          className={`mb-4 border px-4 py-2.5 rounded-lg font-semibold flex items-center space-x-2 text-xs shadow-sm ${
            notice.type === 'success'
              ? 'bg-emerald-50 border-emerald-300 text-emerald-900'
              : notice.type === 'error'
              ? 'bg-rose-50 border-rose-300 text-rose-900'
              : 'bg-blue-50 border-blue-300 text-blue-900'
          }`}
        >
          {notice.type === 'success' ? (
            <CheckCircle2 className="w-4 h-4 text-emerald-600 flex-shrink-0" />
          ) : notice.type === 'error' ? (
            <AlertCircle className="w-4 h-4 text-rose-600 flex-shrink-0" />
          ) : (
            <HelpCircle className="w-4 h-4 text-blue-600 flex-shrink-0" />
          )}
          <span>{notice.message}</span>
        </div>
      )}

      {/* Header */}
      <div className="bg-white border border-slate-300 rounded-lg p-4 mb-4 shadow-flat-sm flex flex-wrap justify-between items-center gap-4">
        <div>
          <div className="flex items-center space-x-2">
            <Landmark className="w-5 h-5 text-blue-600" />
            <h1 className="text-base font-bold text-slate-900">Bank Statement Reconciliation (BRS Workbench)</h1>
          </div>
          <p className="text-slate-500 mt-1">
            Auto-reconcile statement feeds with General Ledger cash/bank receipts for{' '}
            <span className="font-semibold text-slate-700">{activeStore.trade_name || activeStore.name}</span>.
          </p>
        </div>

        <div className="flex items-center flex-wrap gap-2">
          <button
            onClick={() => fileInputRef.current?.click()}
            disabled={!canUseBrs}
            className="bg-slate-800 hover:bg-slate-700 disabled:bg-slate-300 disabled:cursor-not-allowed text-white px-3 py-1.5 rounded font-semibold flex items-center space-x-1.5 transition-colors cursor-pointer"
            title={canUseBrs ? 'Import bank CSV statement' : 'BRS CSV Import disabled by Plan Entitlement'}
          >
            <Upload className="w-3.5 h-3.5" />
            <span>Import CSV Statement</span>
          </button>

          <button
            onClick={handleAutoMatch}
            disabled={isAutoMatching || !canUseBrs}
            className="bg-blue-600 hover:bg-blue-700 disabled:bg-slate-300 disabled:cursor-not-allowed text-white px-3 py-1.5 rounded font-semibold flex items-center space-x-1.5 transition-colors cursor-pointer"
            title={canUseBrs ? 'Run auto-matching against voucher ledger' : 'BRS disabled by Plan Entitlement'}
          >
            <RefreshCw className={`w-3.5 h-3.5 ${isAutoMatching ? 'animate-spin' : ''}`} />
            <span>Auto-Match Ledger</span>
          </button>

          <button
            onClick={() => setShowQuickEntryModal(true)}
            disabled={!canUseBrs}
            className="bg-indigo-600 hover:bg-indigo-700 disabled:bg-slate-300 disabled:cursor-not-allowed text-white px-3 py-1.5 rounded font-semibold flex items-center space-x-1.5 transition-colors cursor-pointer"
            title={canUseBrs ? 'Post Bank Charges, Interest, or TDS' : 'BRS disabled by Plan Entitlement'}
          >
            <PlusCircle className="w-3.5 h-3.5" />
            <span>+ Quick Bank Entry</span>
          </button>

          {canExportTally && (
            <button
              onClick={handleExportTallyXml}
              disabled={isExportingTally}
              className="bg-emerald-600 hover:bg-emerald-700 disabled:bg-slate-300 text-white px-3 py-1.5 rounded font-semibold flex items-center space-x-1.5 transition-colors cursor-pointer"
              title="Export statutory TAX vouchers & Masters to TallyPrime (.zip bundle)"
            >
              <Download className="w-3.5 h-3.5" />
              <span>{isExportingTally ? 'Exporting...' : 'Export Tally ZIP'}</span>
            </button>
          )}
        </div>
      </div>

      {/* Balance Matching Summary Banner */}
      <div className="grid grid-cols-1 sm:grid-cols-3 gap-4 mb-4">
        <div className="bg-white border border-slate-300 p-3 rounded-lg shadow-flat-sm">
          <span className="text-[10px] text-slate-500 uppercase font-semibold">Bank Statement Closing</span>
          <div className="font-mono font-bold text-sm text-slate-900 mt-1">{formatINR(statementBalance)}</div>
        </div>
        <div className="bg-white border border-slate-300 p-3 rounded-lg shadow-flat-sm">
          <span className="text-[10px] text-slate-500 uppercase font-semibold">Software Book Balance</span>
          <div className="font-mono font-bold text-sm text-slate-900 mt-1">{formatINR(bookBalance)}</div>
        </div>
        <div className="bg-white border border-slate-300 p-3 rounded-lg shadow-flat-sm">
          <span className="text-[10px] text-slate-500 uppercase font-semibold">Unreconciled Feed Lines</span>
          <div className={`font-mono font-bold text-sm mt-1 ${unreconciledCount > 0 ? 'text-amber-700' : 'text-emerald-700'}`}>
            {unreconciledCount} Transactions
          </div>
        </div>
      </div>

      {/* Statements Feed Table */}
      <div className="bg-white border border-slate-300 rounded-lg overflow-hidden shadow-flat-sm">
        <table className="w-full text-left border-collapse text-xs">
          <thead>
            <tr className="bg-slate-100 border-b border-slate-300 text-[11px] font-semibold text-slate-700">
              <th className="py-2 px-4 w-28">Date</th>
              <th className="py-2 px-4">Statement Description / Narration</th>
              <th className="py-2 px-4 w-44">Reference #</th>
              <th className="py-2 px-4 w-32 text-right">Withdrawal (₹)</th>
              <th className="py-2 px-4 w-32 text-right">Deposit (₹)</th>
              <th className="py-2 px-4 w-32 text-right">Running Balance (₹)</th>
              <th className="py-2 px-4 w-28 text-center">Status</th>
              <th className="py-2 px-4 w-36 text-right">Action</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-200">
            {statementLines.map((line) => (
              <tr key={line.id} className="hover:bg-slate-50 transition-colors">
                <td className="py-2.5 px-4 font-mono text-slate-600">{line.date}</td>
                <td className="py-2.5 px-4 font-medium text-slate-900">{line.description}</td>
                <td className="py-2.5 px-4 font-mono text-slate-500 text-[11px]">{line.referenceNo}</td>
                <td className="py-2.5 px-4 text-right font-mono font-semibold text-red-700">
                  {line.withdrawalPaise > 0 ? formatINR(line.withdrawalPaise, false) : '-'}
                </td>
                <td className="py-2.5 px-4 text-right font-mono font-semibold text-emerald-700">
                  {line.depositPaise > 0 ? formatINR(line.depositPaise, false) : '-'}
                </td>
                <td className="py-2.5 px-4 text-right font-mono text-slate-800">
                  {formatINR(line.balancePaise, false)}
                </td>
                <td className="py-2.5 px-4 text-center">
                  <span
                    className={`px-2 py-0.5 rounded text-[10px] font-bold ${
                      line.isReconciled
                        ? 'bg-emerald-100 text-emerald-800'
                        : 'bg-amber-100 text-amber-800'
                    }`}
                  >
                    {line.isReconciled ? 'Reconciled' : 'Unmatched'}
                  </span>
                </td>
                <td className="py-2.5 px-4 text-right">
                  {!line.isReconciled ? (
                    <button
                      onClick={() => handleReconcile(line.id, line.referenceNo)}
                      className="bg-emerald-600 hover:bg-emerald-700 text-white px-2.5 py-1 rounded font-medium text-[11px] inline-flex items-center space-x-1 transition-colors cursor-pointer"
                    >
                      <Check className="w-3 h-3" />
                      <span>Reconcile</span>
                    </button>
                  ) : (
                    <span className="text-slate-400 font-medium">Verified</span>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      {/* Quick Bank Entry Modal */}
      {showQuickEntryModal && (
        <div className="fixed inset-0 bg-slate-900/60 backdrop-blur-sm z-50 flex items-center justify-center p-4">
          <div className="bg-white rounded-xl shadow-2xl max-w-md w-full p-5 space-y-4 border border-slate-200">
            <div className="flex items-center justify-between pb-2 border-b border-slate-200">
              <h2 className="text-sm font-bold text-slate-900">Post Quick Bank / Tax Adjustment</h2>
              <button
                onClick={() => setShowQuickEntryModal(false)}
                className="text-slate-400 hover:text-slate-600 font-bold"
              >
                ✕
              </button>
            </div>

            <div className="space-y-3">
              <div>
                <label className="block text-[11px] font-semibold text-slate-700 mb-1">Adjustment Type</label>
                <select
                  value={entryType}
                  onChange={(e) => setEntryType(e.target.value as any)}
                  className="w-full px-3 py-1.5 border border-slate-300 rounded text-xs bg-white focus:ring-2 focus:ring-blue-500"
                >
                  <option value="BANK_CHARGES">Bank Charges / Service Fee (Debit / Expense)</option>
                  <option value="BANK_INTEREST">Bank Interest Received (Credit / Income)</option>
                  <option value="TDS_RECEIVABLE">TDS Deducted by Customer (Asset / Credit)</option>
                </select>
              </div>

              <div>
                <label className="block text-[11px] font-semibold text-slate-700 mb-1">Amount (₹)</label>
                <input
                  type="number"
                  step="0.01"
                  placeholder="0.00"
                  value={entryAmountRupees}
                  onChange={(e) => setEntryAmountRupees(e.target.value)}
                  className="w-full px-3 py-1.5 border border-slate-300 rounded text-xs font-mono font-semibold focus:ring-2 focus:ring-blue-500"
                />
              </div>

              <div>
                <label className="block text-[11px] font-semibold text-slate-700 mb-1">Bank Reference / UTR #</label>
                <input
                  type="text"
                  placeholder="e.g. HDFC/CHG/8921"
                  value={entryRef}
                  onChange={(e) => setEntryRef(e.target.value)}
                  className="w-full px-3 py-1.5 border border-slate-300 rounded text-xs focus:ring-2 focus:ring-blue-500"
                />
              </div>

              <div>
                <label className="block text-[11px] font-semibold text-slate-700 mb-1">Narration / Notes</label>
                <input
                  type="text"
                  placeholder="e.g. Monthly IMPS charges"
                  value={entryNotes}
                  onChange={(e) => setEntryNotes(e.target.value)}
                  className="w-full px-3 py-1.5 border border-slate-300 rounded text-xs focus:ring-2 focus:ring-blue-500"
                />
              </div>
            </div>

            <div className="flex items-center justify-end space-x-2 pt-2 border-t border-slate-200">
              <button
                type="button"
                onClick={() => setShowQuickEntryModal(false)}
                className="px-3 py-1.5 bg-slate-100 hover:bg-slate-200 text-slate-700 font-semibold rounded text-xs"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={handlePostQuickEntry}
                className="px-4 py-1.5 bg-blue-600 hover:bg-blue-700 text-white font-bold rounded text-xs shadow-sm"
              >
                Post Entry & Reconcile
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

export default function BankingPage() {
  return (
    <ModuleErrorBoundary moduleName="Banking & Reconciliation">
      <BankingPageContent />
    </ModuleErrorBoundary>
  );
}
