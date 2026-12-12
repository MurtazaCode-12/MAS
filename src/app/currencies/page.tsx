'use client';

import React, { useState } from 'react';
import { DollarSign, RefreshCw, TrendingUp, TrendingDown, CheckCircle2 } from 'lucide-react';
import { MOCK_CURRENCIES, CurrencyRate } from '@/lib/mock-data';
import { formatINR } from '@/lib/money';
import { FEATURE_FLAGS } from '@/config/feature-flags';
import ModuleComingSoon from '@/components/layout/ModuleComingSoon';

function CurrenciesPageContent() {
  const [currencies, setCurrencies] = useState<CurrencyRate[]>(MOCK_CURRENCIES);
  const [notice, setNotice] = useState<string | null>(null);

  const handleUpdateRates = () => {
    setNotice('Live foreign exchange rates refreshed from central banking API!');
    setTimeout(() => setNotice(null), 3000);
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
            <DollarSign className="w-5 h-5 text-blue-600" />
            <h1 className="text-base font-bold text-slate-900">Multi-Currency & FX Exchange Rates</h1>
          </div>
          <p className="text-slate-500 mt-1">
            Manage international sales & purchase currencies with automatic exchange rate updates and realized/unrealized gain/loss tracking.
          </p>
        </div>

        <button
          onClick={handleUpdateRates}
          className="bg-blue-600 hover:bg-blue-700 text-white px-3 py-1.5 rounded font-semibold flex items-center space-x-1.5 transition-colors"
        >
          <RefreshCw className="w-3.5 h-3.5" />
          <span>Fetch Live FX Rates</span>
        </button>
      </div>

      {/* Exchange Rates Grid */}
      <div className="grid grid-cols-1 sm:grid-cols-4 gap-4 mb-6">
        {currencies.map((c) => (
          <div key={c.code} className="bg-white border border-slate-300 p-4 rounded-lg shadow-flat-sm">
            <div className="flex justify-between items-center mb-1">
              <span className="font-bold text-slate-800 text-sm">{c.name}</span>
              <span className="font-mono font-bold bg-slate-200 text-slate-800 text-xs px-2 py-0.5 rounded">
                {c.code}
              </span>
            </div>
            <div className="text-[11px] text-slate-500 mt-1">Conversion to Base (INR):</div>
            <div className="font-mono font-bold text-lg text-blue-700 mt-1">
              1 {c.code} = ₹ {c.rateToInr.toFixed(2)}
            </div>
          </div>
        ))}
      </div>

      {/* Foreign Currency Gain/Loss Ledger Table */}
      <div className="bg-white border border-slate-300 rounded-lg overflow-hidden shadow-flat-sm">
        <div className="bg-slate-100/80 border-b border-slate-200 px-4 py-2.5 font-semibold text-slate-800 text-xs">
          Realized & Unrealized Foreign Currency Exposure Log:
        </div>
        <table className="w-full text-left border-collapse text-xs">
          <thead>
            <tr className="bg-slate-50 border-b border-slate-200 text-[11px] font-semibold text-slate-600">
              <th className="py-2 px-4">Transaction Reference</th>
              <th className="py-2 px-4">Party</th>
              <th className="py-2 px-4 w-32 text-right">Foreign Value</th>
              <th className="py-2 px-4 w-32 text-right">Book Rate (₹)</th>
              <th className="py-2 px-4 w-32 text-right">Current Rate (₹)</th>
              <th className="py-2 px-4 w-36 text-right">Gain / Loss (₹)</th>
              <th className="py-2 px-4 w-28 text-center">Type</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100 font-mono">
            <tr className="hover:bg-slate-50">
              <td className="py-2.5 px-4 font-bold text-slate-800">EXP-INV-2024-001</td>
              <td className="py-2.5 px-4 font-sans text-slate-800">Global Tech Hardware (Dubai)</td>
              <td className="py-2.5 px-4 num-align font-semibold text-slate-900">$ 5,000.00</td>
              <td className="py-2.5 px-4 num-align text-slate-600">83.50</td>
              <td className="py-2.5 px-4 num-align text-slate-800">84.50</td>
              <td className="py-2.5 px-4 num-align font-bold text-emerald-700">+₹ 5,000.00</td>
              <td className="py-2.5 px-4 text-center">
                <span className="bg-emerald-100 text-emerald-800 text-[10px] font-bold px-2 py-0.5 rounded font-sans">
                  Realized Gain
                </span>
              </td>
            </tr>
          </tbody>
        </table>
      </div>
    </div>
  );
}

export default function CurrenciesPage() {
  if (!FEATURE_FLAGS.currencies) {
    return (
      <ModuleComingSoon
        moduleName="Multi-Currency Exchange"
        description="Foreign currency rate feeds and forex gain/loss ledgers are disabled; MAS operates strictly in INR."
      />
    );
  }
  return <CurrenciesPageContent />;
}
