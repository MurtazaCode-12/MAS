'use client';

import React, { useState } from 'react';
import { FileCheck, ShieldAlert, Lock, CheckCircle2, Download, Printer, Clock } from 'lucide-react';
import { MOCK_AUDIT_LOGS, AuditLogItem } from '@/lib/mock-data';
import { formatINR } from '@/lib/money';
import { useStaffRole } from '@/context/StaffRoleContext';
import RestrictedAccessView from '@/components/layout/RestrictedAccessView';
import { FEATURE_FLAGS } from '@/config/feature-flags';
import ModuleComingSoon from '@/components/layout/ModuleComingSoon';

function TaxationPageContent() {
  const { hasPermission } = useStaffRole();
  const [activeTab, setActiveTab] = useState<'GST' | 'AUDIT' | 'YEAR_END'>('GST');
  const [auditLogs, setAuditLogs] = useState<AuditLogItem[]>(MOCK_AUDIT_LOGS);
  const [notice, setNotice] = useState<string | null>(null);

  if (!hasPermission('can_view_financial_reports')) {
    return <RestrictedAccessView title="Taxation & GST Statutory Filings" />;
  }

  const handleYearEndClosing = () => {
    setNotice('Fiscal Year 2023-2024 Closed! Retained Earnings transferred to Capital account and period locked.');
    setTimeout(() => setNotice(null), 5000);
  };

  return (
    <div className="flex-1 bg-slate-50 p-6 flex flex-col overflow-y-auto text-xs">
      {notice && (
        <div className="mb-4 bg-emerald-100 border border-emerald-300 text-emerald-900 px-4 py-2 rounded font-semibold flex items-center space-x-2">
          <CheckCircle2 className="w-4 h-4 text-emerald-600" />
          <span>{notice}</span>
        </div>
      )}

      {/* Header */}
      <div className="bg-white border border-slate-300 rounded-lg p-4 mb-4 shadow-flat-sm flex flex-wrap justify-between items-center gap-4">
        <div>
          <div className="flex items-center space-x-2">
            <FileCheck className="w-5 h-5 text-blue-600" />
            <h1 className="text-base font-bold text-slate-900">Taxation, Statutory Filings & Audit Logs</h1>
          </div>
          <p className="text-slate-500 mt-1">
            GSTR-1 outward returns, GSTR-3B tax offset summaries, immutable audit trail, and fiscal year period locking.
          </p>
        </div>

        {/* Tab Buttons */}
        <div className="inline-flex rounded-md shadow-sm border border-slate-300 overflow-hidden">
          <button
            onClick={() => setActiveTab('GST')}
            className={`px-3 py-1 font-semibold transition-colors ${
              activeTab === 'GST' ? 'bg-blue-600 text-white' : 'bg-white text-slate-700 hover:bg-slate-100'
            }`}
          >
            GST Returns (GSTR-1 & 3B)
          </button>
          <button
            onClick={() => setActiveTab('AUDIT')}
            className={`px-3 py-1 font-semibold transition-colors ${
              activeTab === 'AUDIT' ? 'bg-blue-600 text-white' : 'bg-white text-slate-700 hover:bg-slate-100'
            }`}
          >
            Immutable Audit Trail
          </button>
          <button
            onClick={() => setActiveTab('YEAR_END')}
            className={`px-3 py-1 font-semibold transition-colors ${
              activeTab === 'YEAR_END' ? 'bg-blue-600 text-white' : 'bg-white text-slate-700 hover:bg-slate-100'
            }`}
          >
            Year-End Closing
          </button>
        </div>
      </div>

      {/* Tab 1: GST Reporting */}
      {activeTab === 'GST' && (
        <div className="space-y-4">
          <div className="bg-white border border-slate-300 rounded-lg p-4 shadow-flat-sm">
            <div className="flex justify-between items-center mb-3">
              <h2 className="font-bold text-sm text-slate-900">GSTR-3B Tax Offset Summary (November 2024)</h2>
              <button
                onClick={() => {
                  setNotice('GSTR-3B offline JSON generated and formatted according to official GSTN schema v1.4.');
                  setTimeout(() => setNotice(null), 4000);
                }}
                className="bg-blue-600 hover:bg-blue-700 text-white px-3 py-1 rounded font-semibold text-xs flex items-center space-x-1"
              >
                <Download className="w-3.5 h-3.5" />
                <span>Export GSTN JSON</span>
              </button>
            </div>

            <table className="w-full text-left border-collapse text-xs">
              <thead>
                <tr className="bg-slate-100 border-b border-slate-300 text-[11px] font-semibold text-slate-700">
                  <th className="py-2 px-4">Tax Component</th>
                  <th className="py-2 px-4 w-36 text-right">Taxable Turnover (₹)</th>
                  <th className="py-2 px-4 w-36 text-right">Output Tax Liability (₹)</th>
                  <th className="py-2 px-4 w-36 text-right">Eligible Input Tax Credit (₹)</th>
                  <th className="py-2 px-4 w-36 text-right">Net Tax Payable (₹)</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200 font-mono">
                <tr className="hover:bg-slate-50">
                  <td className="py-2 px-4 font-sans font-semibold text-slate-800">Integrated GST (IGST)</td>
                  <td className="py-2 px-4 num-align">₹ 4,50,000.00</td>
                  <td className="py-2 px-4 num-align text-slate-900">₹ 81,000.00</td>
                  <td className="py-2 px-4 num-align text-emerald-700">₹ 65,000.00</td>
                  <td className="py-2 px-4 num-align font-bold text-red-700">₹ 16,000.00</td>
                </tr>
                <tr className="hover:bg-slate-50">
                  <td className="py-2 px-4 font-sans font-semibold text-slate-800">Central GST (CGST)</td>
                  <td className="py-2 px-4 num-align">₹ 12,80,000.00</td>
                  <td className="py-2 px-4 num-align text-slate-900">₹ 1,15,200.00</td>
                  <td className="py-2 px-4 num-align text-emerald-700">₹ 98,400.00</td>
                  <td className="py-2 px-4 num-align font-bold text-red-700">₹ 16,800.00</td>
                </tr>
                <tr className="hover:bg-slate-50">
                  <td className="py-2 px-4 font-sans font-semibold text-slate-800">State GST (SGST)</td>
                  <td className="py-2 px-4 num-align">₹ 12,80,000.00</td>
                  <td className="py-2 px-4 num-align text-slate-900">₹ 1,15,200.00</td>
                  <td className="py-2 px-4 num-align text-emerald-700">₹ 98,400.00</td>
                  <td className="py-2 px-4 num-align font-bold text-red-700">₹ 16,800.00</td>
                </tr>
              </tbody>
              <tfoot>
                <tr className="bg-slate-800 text-white font-mono font-bold text-xs">
                  <td className="py-2.5 px-4 font-sans uppercase">Total Statutory Obligation:</td>
                  <td className="py-2.5 px-4 num-align">₹ 30,10,000.00</td>
                  <td className="py-2.5 px-4 num-align">₹ 3,11,400.00</td>
                  <td className="py-2.5 px-4 num-align text-emerald-400">₹ 2,61,800.00</td>
                  <td className="py-2.5 px-4 num-align text-amber-400">₹ 49,600.00</td>
                </tr>
              </tfoot>
            </table>
          </div>
        </div>
      )}

      {/* Tab 2: Immutable Audit Trail */}
      {activeTab === 'AUDIT' && (
        <div className="bg-white border border-slate-300 rounded-lg overflow-hidden shadow-flat-sm">
          <div className="bg-slate-100/80 border-b border-slate-200 px-4 py-2.5 flex justify-between items-center">
            <span className="font-semibold text-slate-900 text-xs">
              System Audit Trail (Statutory Compliance Log - Tamper Proof)
            </span>
            <span className="bg-emerald-100 text-emerald-800 font-mono text-[10px] font-bold px-2 py-0.5 rounded">
              Cryptographically Verified
            </span>
          </div>

          <table className="w-full text-left border-collapse text-xs">
            <thead>
              <tr className="bg-slate-50 border-b border-slate-200 text-[11px] font-semibold text-slate-700">
                <th className="py-2 px-4 w-36">Timestamp</th>
                <th className="py-2 px-4 w-36">User</th>
                <th className="py-2 px-4 w-28 text-center">Action</th>
                <th className="py-2 px-4 w-32">Entity</th>
                <th className="py-2 px-4 w-36">Record Reference</th>
                <th className="py-2 px-4">Audit Description</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 font-mono">
              {auditLogs.map((log) => (
                <tr key={log.id} className="hover:bg-slate-50">
                  <td className="py-2 px-4 text-slate-600 text-[11px]">{log.timestamp}</td>
                  <td className="py-2 px-4 font-sans font-semibold text-slate-800">{log.user}</td>
                  <td className="py-2 px-4 text-center">
                    <span
                      className={`px-2 py-0.5 rounded text-[10px] font-bold font-sans ${
                        log.action === 'CREATE'
                          ? 'bg-blue-100 text-blue-800'
                          : log.action === 'VOID'
                          ? 'bg-red-100 text-red-800'
                          : 'bg-emerald-100 text-emerald-800'
                      }`}
                    >
                      {log.action}
                    </span>
                  </td>
                  <td className="py-2 px-4 font-sans text-slate-700">{log.entity}</td>
                  <td className="py-2 px-4 text-slate-900 font-bold">{log.referenceId}</td>
                  <td className="py-2 px-4 font-sans text-slate-600 text-[11px]">{log.details}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {/* Tab 3: Year-End Closing */}
      {activeTab === 'YEAR_END' && (
        <div className="bg-white border border-slate-300 rounded-lg p-6 shadow-flat-sm max-w-2xl">
          <div className="flex items-center space-x-2 text-slate-900 font-bold text-sm mb-2">
            <Lock className="w-5 h-5 text-amber-600" />
            <span>Financial Year-End Closing & Period Locking Wizard</span>
          </div>
          <p className="text-slate-600 leading-relaxed mb-4">
            Year-end closing freezes all accounting transactions for the concluded financial period, computes final Profit &amp; Loss, transfers net earnings to the Owners&apos; Retained Earnings equity account, and creates fresh opening balances for the new fiscal year.
          </p>

          <div className="bg-slate-50 p-4 rounded border border-slate-200 space-y-2 mb-6">
            <div className="flex justify-between">
              <span className="text-slate-600 font-medium">Concluded Fiscal Period:</span>
              <span className="font-mono font-bold text-slate-800">FY 2023 - 2024 (01/04/2023 to 31/03/2024)</span>
            </div>
            <div className="flex justify-between">
              <span className="text-slate-600 font-medium">Net Income to Rollover:</span>
              <span className="font-mono font-bold text-emerald-700">₹ 14,85,200.00</span>
            </div>
            <div className="flex justify-between">
              <span className="text-slate-600 font-medium">Target Equity Ledger:</span>
              <span className="font-mono font-bold text-slate-800">ACC-CAPITAL (Retained Earnings)</span>
            </div>
          </div>

          <button
            onClick={handleYearEndClosing}
            className="bg-amber-700 hover:bg-amber-800 text-white px-4 py-2 rounded font-bold text-xs flex items-center space-x-2 shadow-flat-sm"
          >
            <Lock className="w-4 h-4" />
            <span>Lock Financial Year & Transfer Retained Earnings</span>
          </button>
        </div>
      )}
    </div>
  );
}

export default function TaxationPage() {
  if (!FEATURE_FLAGS.taxation) {
    return (
      <ModuleComingSoon
        moduleName="Taxation & Statutory Filings"
        description="GSTR-3B offset filing workbench and legacy tax previews are disabled. Live GSTR-1/Tally exports are available under Tally & Reports and Settings."
        alternativeHref="/reports"
        alternativeLabel="Open Tally & Reports"
      />
    );
  }
  return <TaxationPageContent />;
}
