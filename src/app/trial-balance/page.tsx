'use client';

import { ModuleErrorBoundary } from '@/components/ModuleErrorBoundary';
import React, { useState } from 'react';
import { Scale, CheckCircle2, Download, Printer } from 'lucide-react';
import { formatINR } from '@/lib/money';
import { useStaffRole } from '@/context/StaffRoleContext';
import RestrictedAccessView from '@/components/layout/RestrictedAccessView';

interface AccountBalanceRow {
  code: string;
  name: string;
  group: string;
  category: 'ASSET' | 'LIABILITY' | 'EQUITY' | 'REVENUE' | 'EXPENSE';
  debitPaise: number;
  creditPaise: number;
}

const TRIAL_BALANCE_DATA: AccountBalanceRow[] = [
  // Assets
  { code: 'ACC-CASH', name: 'Cash-in-Hand Counter', group: 'Current Assets', category: 'ASSET', debitPaise: 480000, creditPaise: 0 },
  { code: 'ACC-BANK', name: 'HDFC Bank Current A/c', group: 'Bank Accounts', category: 'ASSET', debitPaise: 12500000, creditPaise: 0 },
  { code: 'ACC-DEBTORS', name: 'Sundry Trade Debtors Control', group: 'Current Assets', category: 'ASSET', debitPaise: 2700000, creditPaise: 0 },
  { code: 'ACC-STOCK', name: 'Closing Inventory Stock (At Cost)', group: 'Current Assets', category: 'ASSET', debitPaise: 38400000, creditPaise: 0 },

  // Liabilities
  { code: 'ACC-CREDITORS', name: 'Sundry Trade Creditors Control', group: 'Current Liabilities', category: 'LIABILITY', debitPaise: 0, creditPaise: 18200000 },
  { code: 'ACC-CGST-OUT', name: 'Output Central GST Account', group: 'Duties & Taxes', category: 'LIABILITY', debitPaise: 0, creditPaise: 147203 },
  { code: 'ACC-SGST-OUT', name: 'Output State GST Account', group: 'Duties & Taxes', category: 'LIABILITY', debitPaise: 0, creditPaise: 147203 },

  // Equity
  { code: 'ACC-CAPITAL', name: 'Owners Capital Account', group: 'Capital Account', category: 'EQUITY', debitPaise: 0, creditPaise: 30000000 },

  // Revenue & Expense
  { code: 'ACC-SALES', name: 'General Sales Revenue', group: 'Sales Accounts', category: 'REVENUE', debitPaise: 0, creditPaise: 1635594 },
  { code: 'ACC-ROUNDOFF', name: 'Round-Off Adjustments', group: 'Direct Expenses', category: 'EXPENSE', debitPaise: 0, creditPaise: 0 },
  { code: 'ACC-PURCHASE', name: 'Cost of Goods Sold (Purchases)', group: 'Direct Expenses', category: 'EXPENSE', debitPaise: 4440000, creditPaise: 0 },
];

function TrialBalancePageContent() {
  const { hasPermission } = useStaffRole();
  const [asOfDate, setAsOfDate] = useState<string>(new Date().toISOString().split('T')[0]);

  if (!hasPermission('can_view_financial_reports')) {
    return <RestrictedAccessView title="Trial Balance" />;
  }

  const totalDebits = TRIAL_BALANCE_DATA.reduce((acc, row) => acc + row.debitPaise, 0);
  const totalCredits = TRIAL_BALANCE_DATA.reduce((acc, row) => acc + row.creditPaise, 0);
  const isBalanced = totalDebits === totalCredits;

  return (
    <div className="flex-1 bg-slate-50 p-6 flex flex-col overflow-y-auto text-xs">
      {/* Header */}
      <div className="bg-white border border-slate-300 rounded-lg p-4 mb-4 shadow-flat-sm flex flex-wrap justify-between items-center gap-4">
        <div>
          <div className="flex items-center space-x-2">
            <Scale className="w-5 h-5 text-blue-600" />
            <h1 className="text-base font-bold text-slate-900">Trial Balance (Double-Entry Verification)</h1>
          </div>
          <p className="text-slate-500 mt-1">
            Mathematical proof of debit-credit equality across all general ledger accounts.
          </p>
        </div>

        <div className="flex items-center space-x-3">
          <div className="flex items-center space-x-1.5 bg-slate-100 border border-slate-300 px-3 py-1.5 rounded">
            <span className="text-slate-500">As of Date:</span>
            <input
              type="date"
              value={asOfDate}
              onChange={(e) => setAsOfDate(e.target.value)}
              className="bg-transparent font-mono font-medium text-slate-900 focus:outline-none"
            />
          </div>

          <div
            className={`px-3 py-1.5 rounded font-mono font-bold flex items-center space-x-1.5 ${
              isBalanced
                ? 'bg-emerald-100 border border-emerald-300 text-emerald-800'
                : 'bg-red-100 border border-red-300 text-red-800'
            }`}
          >
            <CheckCircle2 className="w-4 h-4 text-emerald-600" />
            <span>{isBalanced ? 'Balanced (Zero Discrepancy)' : 'Imbalance Detected'}</span>
          </div>
        </div>
      </div>

      {/* Trial Balance Table */}
      <div className="bg-white border border-slate-300 rounded-lg overflow-hidden shadow-flat-sm">
        <table className="w-full text-left border-collapse text-xs">
          <thead>
            <tr className="bg-slate-100 border-b border-slate-300 text-[11px] font-semibold text-slate-700">
              <th className="py-2 px-4 w-32">Account Code</th>
              <th className="py-2 px-4">Ledger Account Name</th>
              <th className="py-2 px-4 w-44">Group Category</th>
              <th className="py-2 px-4 w-40 text-right">Debit Balance (₹)</th>
              <th className="py-2 px-4 w-40 text-right">Credit Balance (₹)</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-200">
            {TRIAL_BALANCE_DATA.map((row) => (
              <tr key={row.code} className="hover:bg-slate-50 transition-colors">
                <td className="py-2 px-4 font-mono font-medium text-slate-600">{row.code}</td>
                <td className="py-2 px-4 font-medium text-slate-900">{row.name}</td>
                <td className="py-2 px-4 text-slate-500">
                  <span className="bg-slate-100 px-2 py-0.5 rounded border border-slate-200 text-[11px]">
                    {row.group}
                  </span>
                </td>
                <td className="py-2 px-4 num-align font-mono font-semibold text-slate-900">
                  {row.debitPaise > 0 ? formatINR(row.debitPaise, false) : '-'}
                </td>
                <td className="py-2 px-4 num-align font-mono font-semibold text-slate-900">
                  {row.creditPaise > 0 ? formatINR(row.creditPaise, false) : '-'}
                </td>
              </tr>
            ))}
          </tbody>
          <tfoot>
            <tr className="bg-slate-800 text-white font-mono font-bold text-sm">
              <td colSpan={3} className="py-3 px-4 font-sans text-right uppercase tracking-wider text-slate-300">
                Grand Total:
              </td>
              <td className="py-3 px-4 num-align text-emerald-400">
                {formatINR(totalDebits)}
              </td>
              <td className="py-3 px-4 num-align text-emerald-400">
                {formatINR(totalCredits)}
              </td>
            </tr>
          </tfoot>
        </table>
      </div>
    </div>
  );
}

export default function TrialBalancePage() {
  return (
    <ModuleErrorBoundary moduleName="Trial Balance">
      <TrialBalancePageContent />
    </ModuleErrorBoundary>
  );
}
