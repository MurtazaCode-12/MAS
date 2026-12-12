'use client';

import React, { useState } from 'react';
import { HardDrive, Plus, Calendar, TrendingDown, CheckCircle2, Trash2 } from 'lucide-react';
import { MOCK_FIXED_ASSETS, FixedAsset } from '@/lib/mock-data';
import { formatINR } from '@/lib/money';
import { FEATURE_FLAGS } from '@/config/feature-flags';
import ModuleComingSoon from '@/components/layout/ModuleComingSoon';

function AssetsPageContent() {
  const [assets, setAssets] = useState<FixedAsset[]>(MOCK_FIXED_ASSETS);
  const [notice, setNotice] = useState<string | null>(null);

  const totalCost = assets.reduce((acc, a) => acc + a.purchaseCostPaise, 0);
  const totalDepreciation = assets.reduce((acc, a) => acc + a.accumulatedDepreciationPaise, 0);
  const totalNetBookValue = assets.reduce((acc, a) => acc + a.currentBookValuePaise, 0);

  const handlePostMonthlyDepreciation = () => {
    setNotice('Monthly Depreciation of ₹ 49,100.00 posted to General Ledger (Debit Depreciation Expense, Credit Accumulated Depreciation)!');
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
            <HardDrive className="w-5 h-5 text-blue-600" />
            <h1 className="text-base font-bold text-slate-900">Fixed Asset Register & Depreciation Schedules</h1>
          </div>
          <p className="text-slate-500 mt-1">
            Track company-owned capital assets, straight-line and written-down value (WDV) depreciation, and retirement disposals.
          </p>
        </div>

        <div className="flex items-center space-x-3">
          <button
            onClick={handlePostMonthlyDepreciation}
            className="bg-slate-800 hover:bg-slate-700 text-white px-3 py-1.5 rounded font-semibold flex items-center space-x-1.5 transition-colors"
          >
            <TrendingDown className="w-3.5 h-3.5 text-amber-400" />
            <span>Post Monthly Depreciation</span>
          </button>
        </div>
      </div>

      {/* Asset Valuation Metric Cards */}
      <div className="grid grid-cols-1 sm:grid-cols-3 gap-4 mb-4">
        <div className="bg-white border border-slate-300 p-3 rounded-lg shadow-flat-sm">
          <span className="text-[10px] text-slate-500 uppercase font-semibold">Total Asset Historical Cost</span>
          <div className="font-mono font-bold text-sm text-slate-900 mt-1">{formatINR(totalCost)}</div>
        </div>
        <div className="bg-white border border-slate-300 p-3 rounded-lg shadow-flat-sm">
          <span className="text-[10px] text-slate-500 uppercase font-semibold">Accumulated Depreciation</span>
          <div className="font-mono font-bold text-sm text-red-700 mt-1">-{formatINR(totalDepreciation)}</div>
        </div>
        <div className="bg-white border border-slate-300 p-3 rounded-lg shadow-flat-sm bg-blue-50/40">
          <span className="text-[10px] text-blue-900 uppercase font-semibold">Net Carrying Book Value</span>
          <div className="font-mono font-bold text-sm text-blue-800 mt-1">{formatINR(totalNetBookValue)}</div>
        </div>
      </div>

      {/* Assets Register Table */}
      <div className="bg-white border border-slate-300 rounded-lg overflow-hidden shadow-flat-sm">
        <table className="w-full text-left border-collapse text-xs">
          <thead>
            <tr className="bg-slate-100 border-b border-slate-300 text-[11px] font-semibold text-slate-700">
              <th className="py-2 px-4 w-28">Asset Code</th>
              <th className="py-2 px-4">Asset Description</th>
              <th className="py-2 px-4 w-32">Category</th>
              <th className="py-2 px-4 w-28">Purchase Date</th>
              <th className="py-2 px-4 w-28 text-center">Method</th>
              <th className="py-2 px-4 w-32 text-right">Cost (₹)</th>
              <th className="py-2 px-4 w-32 text-right">Acc. Dep. (₹)</th>
              <th className="py-2 px-4 w-32 text-right">Book Value (₹)</th>
              <th className="py-2 px-4 w-24 text-center">Status</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-200">
            {assets.map((asset) => (
              <tr key={asset.id} className="hover:bg-slate-50 transition-colors">
                <td className="py-2.5 px-4 font-mono font-bold text-slate-700">{asset.assetCode}</td>
                <td className="py-2.5 px-4 font-semibold text-slate-900">{asset.name}</td>
                <td className="py-2.5 px-4 text-slate-600">{asset.category}</td>
                <td className="py-2.5 px-4 font-mono text-slate-600">{asset.purchaseDate}</td>
                <td className="py-2.5 px-4 text-center">
                  <span className="bg-slate-100 border border-slate-300 px-1.5 py-0.5 rounded font-mono text-[10px]">
                    {asset.method === 'STRAIGHT_LINE' ? 'SLM (5y)' : 'WDV'}
                  </span>
                </td>
                <td className="py-2.5 px-4 num-align font-mono font-semibold text-slate-900">
                  {formatINR(asset.purchaseCostPaise, false)}
                </td>
                <td className="py-2.5 px-4 num-align font-mono text-red-700">
                  {formatINR(asset.accumulatedDepreciationPaise, false)}
                </td>
                <td className="py-2.5 px-4 num-align font-mono font-bold text-blue-800">
                  {formatINR(asset.currentBookValuePaise, false)}
                </td>
                <td className="py-2.5 px-4 text-center">
                  <span className="bg-emerald-100 text-emerald-800 px-2 py-0.5 rounded text-[10px] font-bold">
                    {asset.status}
                  </span>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}

export default function AssetsPage() {
  if (!FEATURE_FLAGS.assets) {
    return (
      <ModuleComingSoon
        moduleName="Fixed Assets Register"
        description="Fixed asset registry, depreciation schedules, and asset disposal vouchers are disabled in this workspace."
      />
    );
  }
  return <AssetsPageContent />;
}
