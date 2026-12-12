'use client';

import React, { useState } from 'react';
import { Receipt, Camera, Upload, CheckCircle2, XCircle, Clock, Check, Eye } from 'lucide-react';
import { MOCK_EXPENSES, ExpenseRecord } from '@/lib/mock-data';
import { formatINR } from '@/lib/money';
import { FEATURE_FLAGS } from '@/config/feature-flags';
import ModuleComingSoon from '@/components/layout/ModuleComingSoon';

function ExpensesPageContent() {
  const [expenses, setExpenses] = useState<ExpenseRecord[]>(MOCK_EXPENSES);
  const [isScanning, setIsScanning] = useState(false);
  const [ocrSuccess, setOcrSuccess] = useState<string | null>(null);

  // Simulated Receipt OCR scanning feature
  const handleSimulateOcrUpload = () => {
    setIsScanning(true);
    setTimeout(() => {
      setIsScanning(false);
      const newExp: ExpenseRecord = {
        id: 'exp-' + Date.now(),
        category: 'Client Lunch & Business Meeting',
        vendorName: 'Main Street Bistro & Cafe',
        date: new Date().toISOString().split('T')[0],
        amountPaise: 245000, // ₹ 2,450.00
        submittedBy: 'Amit Verma (Dispatch Lead)',
        receiptUrl: 'bistro_cafe_receipt.jpg',
        approvalStatus: 'PENDING',
      };
      setExpenses([newExp, ...expenses]);
      setOcrSuccess('Receipt OCR Scan Completed: Extracted Vendor "Main Street Bistro & Cafe", Amount ₹ 2,450.00, Date ' + newExp.date);
      setTimeout(() => setOcrSuccess(null), 5000);
    }, 1200);
  };

  const handleApprove = (id: string) => {
    setExpenses((prev) =>
      prev.map((e) => (e.id === id ? { ...e, approvalStatus: 'APPROVED' } : e))
    );
  };

  const handleReject = (id: string) => {
    setExpenses((prev) =>
      prev.map((e) => (e.id === id ? { ...e, approvalStatus: 'REJECTED' } : e))
    );
  };

  return (
    <div className="flex-1 bg-slate-50 p-6 flex flex-col overflow-y-auto text-xs">
      {ocrSuccess && (
        <div className="mb-4 bg-emerald-100 border border-emerald-300 text-emerald-900 px-4 py-2 rounded font-semibold flex items-center space-x-2">
          <CheckCircle2 className="w-4 h-4 text-emerald-600" />
          <span>{ocrSuccess}</span>
        </div>
      )}

      {/* Header */}
      <div className="bg-white border border-slate-300 rounded-lg p-4 mb-4 shadow-flat-sm flex flex-wrap justify-between items-center gap-4">
        <div>
          <div className="flex items-center space-x-2">
            <Receipt className="w-5 h-5 text-blue-600" />
            <h1 className="text-base font-bold text-slate-900">Expenses & Receipt OCR Capture</h1>
          </div>
          <p className="text-slate-500 mt-1">
            Photograph receipts, auto-extract vendor and amount via OCR, and manage multi-tier manager approval workflows.
          </p>
        </div>

        <div className="flex items-center space-x-3">
          <button
            onClick={handleSimulateOcrUpload}
            disabled={isScanning}
            className="bg-emerald-600 hover:bg-emerald-700 disabled:bg-slate-300 text-white px-3 py-1.5 rounded font-semibold flex items-center space-x-1.5 transition-colors shadow-flat-sm"
          >
            <Camera className="w-3.5 h-3.5" />
            <span>{isScanning ? 'Scanning OCR...' : 'Photograph / Upload Receipt (OCR)'}</span>
          </button>
        </div>
      </div>

      {/* Expenses Table */}
      <div className="bg-white border border-slate-300 rounded-lg overflow-hidden shadow-flat-sm">
        <table className="w-full text-left border-collapse text-xs">
          <thead>
            <tr className="bg-slate-100 border-b border-slate-300 text-[11px] font-semibold text-slate-700">
              <th className="py-2 px-4 w-28">Date</th>
              <th className="py-2 px-4">Expense Category</th>
              <th className="py-2 px-4">Vendor / Merchant</th>
              <th className="py-2 px-4">Submitted By</th>
              <th className="py-2 px-4 w-32 text-right">Amount (₹)</th>
              <th className="py-2 px-4 w-28 text-center">Receipt OCR</th>
              <th className="py-2 px-4 w-28 text-center">Approval</th>
              <th className="py-2 px-4 w-40 text-right">Manager Action</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-200">
            {expenses.map((exp) => (
              <tr key={exp.id} className="hover:bg-slate-50 transition-colors">
                <td className="py-2.5 px-4 font-mono text-slate-600">{exp.date}</td>
                <td className="py-2.5 px-4 font-semibold text-slate-900">{exp.category}</td>
                <td className="py-2.5 px-4 text-slate-800">{exp.vendorName}</td>
                <td className="py-2.5 px-4 text-slate-600">{exp.submittedBy}</td>
                <td className="py-2.5 px-4 num-align font-mono font-bold text-slate-900">
                  {formatINR(exp.amountPaise)}
                </td>
                <td className="py-2.5 px-4 text-center">
                  {exp.receiptUrl ? (
                    <span className="inline-flex items-center text-blue-700 bg-blue-50 px-2 py-0.5 rounded border border-blue-200 text-[10px] space-x-1 font-mono">
                      <Eye className="w-3 h-3" />
                      <span>Scanned</span>
                    </span>
                  ) : (
                    <span className="text-slate-400">None</span>
                  )}
                </td>
                <td className="py-2.5 px-4 text-center">
                  <span
                    className={`px-2 py-0.5 rounded text-[10px] font-bold ${
                      exp.approvalStatus === 'APPROVED'
                        ? 'bg-emerald-100 text-emerald-800'
                        : exp.approvalStatus === 'REJECTED'
                        ? 'bg-red-100 text-red-800'
                        : 'bg-amber-100 text-amber-800'
                    }`}
                  >
                    {exp.approvalStatus}
                  </span>
                </td>
                <td className="py-2.5 px-4 text-right">
                  {exp.approvalStatus === 'PENDING' ? (
                    <div className="flex justify-end space-x-1.5">
                      <button
                        onClick={() => handleApprove(exp.id)}
                        className="bg-emerald-600 hover:bg-emerald-700 text-white px-2 py-0.5 rounded text-[10px] font-semibold flex items-center space-x-0.5"
                      >
                        <Check className="w-3 h-3" />
                        <span>Approve</span>
                      </button>
                      <button
                        onClick={() => handleReject(exp.id)}
                        className="bg-red-600 hover:bg-red-700 text-white px-2 py-0.5 rounded text-[10px] font-semibold"
                      >
                        Reject
                      </button>
                    </div>
                  ) : (
                    <span className="text-slate-400 font-medium">{exp.approvalStatus}</span>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}

export default function ExpensesPage() {
  if (!FEATURE_FLAGS.expenses) {
    return (
      <ModuleComingSoon
        moduleName="Shop Expenses & OCR Register"
        description="Expense reimbursement workflows and receipt OCR scanning are disabled in this workspace. Use Receipts & Day Book for live cash/bank entries."
        alternativeHref="/daybook"
        alternativeLabel="Open Receipts & Day Book"
      />
    );
  }
  return <ExpensesPageContent />;
}
