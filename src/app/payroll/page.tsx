'use client';

import React, { useState } from 'react';
import { Users, Plus, Download, CheckCircle2, Clock, FileText, CreditCard } from 'lucide-react';
import { MOCK_EMPLOYEES, Employee } from '@/lib/mock-data';
import { formatINR, paiseToDecimalString } from '@/lib/money';
import { FEATURE_FLAGS } from '@/config/feature-flags';
import ModuleComingSoon from '@/components/layout/ModuleComingSoon';

function PayrollPageContent() {
  const [employees, setEmployees] = useState<Employee[]>(MOCK_EMPLOYEES);
  const [notice, setNotice] = useState<string | null>(null);

  const totalGrossPayroll = employees.reduce((acc, e) => acc + e.baseSalaryPaise, 0);
  const totalDeductions = employees.reduce((acc, e) => acc + (e.pfPaise + e.ptPaise + e.tdsPaise), 0);
  const totalNetDisbursement = employees.reduce((acc, e) => acc + e.netPayPaise, 0);

  const handleGenerateBankPayoutFile = () => {
    // Generate simulated NEFT/RTGS bank bulk payout format
    const lines = [
      'BeneficiaryName,AccountNumber,IFSC,Amount,Remarks',
      ...employees.map(
        (e) => `${e.name},${e.bankAccount},HDFC0000123,${paiseToDecimalString(e.netPayPaise)},Salary-Nov-2024`
      ),
    ].join('\n');

    const blob = new Blob([lines], { type: 'text/csv' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `MAS_Bank_Salary_Batch_${new Date().toISOString().split('T')[0]}.csv`;
    a.click();

    setNotice('Direct Deposit / Bank Bulk Salary batch file generated and downloaded!');
    setTimeout(() => setNotice(null), 4000);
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
            <Users className="w-5 h-5 text-blue-600" />
            <h1 className="text-base font-bold text-slate-900">Payroll, HR & Statutory Withholdings</h1>
          </div>
          <p className="text-slate-500 mt-1">
            Monthly salary processing, automated statutory deductions (Provident Fund, Professional Tax, TDS), and bulk bank direct deposit files.
          </p>
        </div>

        <div className="flex items-center space-x-3">
          <button
            onClick={handleGenerateBankPayoutFile}
            className="bg-emerald-600 hover:bg-emerald-700 text-white px-3 py-1.5 rounded font-semibold flex items-center space-x-1.5 transition-colors shadow-flat-sm"
          >
            <Download className="w-3.5 h-3.5" />
            <span>Generate Bank Payout File (NEFT/RTGS)</span>
          </button>
        </div>
      </div>

      {/* Payroll Summary Cards */}
      <div className="grid grid-cols-1 sm:grid-cols-3 gap-4 mb-4">
        <div className="bg-white border border-slate-300 p-3 rounded-lg shadow-flat-sm">
          <span className="text-[10px] text-slate-500 uppercase font-semibold">Total Gross Payroll</span>
          <div className="font-mono font-bold text-sm text-slate-900 mt-1">{formatINR(totalGrossPayroll)}</div>
        </div>
        <div className="bg-white border border-slate-300 p-3 rounded-lg shadow-flat-sm">
          <span className="text-[10px] text-slate-500 uppercase font-semibold">Statutory Deductions (PF/PT/TDS)</span>
          <div className="font-mono font-bold text-sm text-amber-700 mt-1">{formatINR(totalDeductions)}</div>
        </div>
        <div className="bg-white border border-slate-300 p-3 rounded-lg shadow-flat-sm bg-emerald-50/30">
          <span className="text-[10px] text-emerald-800 uppercase font-semibold">Net Employee Disbursement</span>
          <div className="font-mono font-bold text-sm text-emerald-700 mt-1">{formatINR(totalNetDisbursement)}</div>
        </div>
      </div>

      {/* Employees Payroll Table */}
      <div className="bg-white border border-slate-300 rounded-lg overflow-hidden shadow-flat-sm">
        <table className="w-full text-left border-collapse text-xs">
          <thead>
            <tr className="bg-slate-100 border-b border-slate-300 text-[11px] font-semibold text-slate-700">
              <th className="py-2 px-4 w-24">Emp Code</th>
              <th className="py-2 px-4">Employee Name</th>
              <th className="py-2 px-4">Designation & Department</th>
              <th className="py-2 px-4 w-28 text-right">Gross Pay (₹)</th>
              <th className="py-2 px-4 w-24 text-right">PF (₹)</th>
              <th className="py-2 px-4 w-20 text-right">PT (₹)</th>
              <th className="py-2 px-4 w-24 text-right">TDS (₹)</th>
              <th className="py-2 px-4 w-32 text-right">Net Payable (₹)</th>
              <th className="py-2 px-4 w-28 text-center">Payslip</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-200">
            {employees.map((emp) => (
              <tr key={emp.id} className="hover:bg-slate-50 transition-colors">
                <td className="py-2.5 px-4 font-mono font-bold text-slate-700">{emp.empCode}</td>
                <td className="py-2.5 px-4 font-semibold text-slate-900">{emp.name}</td>
                <td className="py-2.5 px-4 text-slate-600">
                  <div>{emp.designation}</div>
                  <div className="text-[10px] text-slate-400">{emp.department}</div>
                </td>
                <td className="py-2.5 px-4 num-align font-mono font-semibold text-slate-800">
                  {formatINR(emp.baseSalaryPaise, false)}
                </td>
                <td className="py-2.5 px-4 num-align font-mono text-slate-600">
                  {formatINR(emp.pfPaise, false)}
                </td>
                <td className="py-2.5 px-4 num-align font-mono text-slate-600">
                  {formatINR(emp.ptPaise, false)}
                </td>
                <td className="py-2.5 px-4 num-align font-mono text-slate-600">
                  {formatINR(emp.tdsPaise, false)}
                </td>
                <td className="py-2.5 px-4 num-align font-mono font-bold text-emerald-700">
                  {formatINR(emp.netPayPaise, false)}
                </td>
                <td className="py-2.5 px-4 text-center">
                  <button
                    onClick={() => {
                      setNotice(`Statutory payslip for ${emp.name} (Gross: ₹${paiseToDecimalString(emp.baseSalaryPaise)}, Net: ₹${paiseToDecimalString(emp.netPayPaise)}) queued for download.`);
                      setTimeout(() => setNotice(null), 4000);
                    }}
                    className="bg-slate-100 hover:bg-slate-200 border border-slate-300 text-slate-700 px-2 py-0.5 rounded text-[10px] font-semibold inline-flex items-center space-x-1"
                  >
                    <FileText className="w-3 h-3" />
                    <span>Payslip</span>
                  </button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}

export default function PayrollPage() {
  if (!FEATURE_FLAGS.payroll) {
    return (
      <ModuleComingSoon
        moduleName="Payroll & Statutory Payouts"
        description="Employee salary runs, PF/PT/TDS deductions, and bank payout batches are disabled in this workspace."
      />
    );
  }
  return <PayrollPageContent />;
}
