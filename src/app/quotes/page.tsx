'use client';

import React, { useState } from 'react';
import Link from 'next/link';
import { FileText, Plus, CheckCircle, ArrowRight, Printer, Search, Calendar } from 'lucide-react';
import { MOCK_QUOTES, QuoteItem } from '@/lib/mock-data';
import { formatINR } from '@/lib/money';
import { FEATURE_FLAGS } from '@/config/feature-flags';
import ModuleComingSoon from '@/components/layout/ModuleComingSoon';

function QuotesPageContent() {
  const [quotes, setQuotes] = useState<QuoteItem[]>(MOCK_QUOTES);
  const [search, setSearch] = useState('');
  const [successNotice, setSuccessNotice] = useState<string | null>(null);

  const handleConvertQuote = (id: string, quoteNumber: string) => {
    setQuotes((prev) =>
      prev.map((q) => (q.id === id ? { ...q, status: 'CONVERTED' } : q))
    );
    setSuccessNotice(`Quote #${quoteNumber} successfully converted into active Sales Invoice!`);
    setTimeout(() => setSuccessNotice(null), 4000);
  };

  const filtered = quotes.filter(
    (q) =>
      q.quoteNumber.toLowerCase().includes(search.toLowerCase()) ||
      q.partyName.toLowerCase().includes(search.toLowerCase())
  );

  return (
    <div className="flex-1 bg-slate-50 p-6 flex flex-col overflow-y-auto text-xs">
      {successNotice && (
        <div className="mb-4 bg-emerald-100 border border-emerald-300 text-emerald-900 px-4 py-2 rounded font-semibold flex items-center justify-between">
          <div className="flex items-center space-x-2">
            <CheckCircle className="w-4 h-4 text-emerald-600" />
            <span>{successNotice}</span>
          </div>
          <Link href="/" className="bg-emerald-700 text-white px-2 py-0.5 rounded text-[11px]">
            Open in Billing Counter &rarr;
          </Link>
        </div>
      )}

      {/* Header */}
      <div className="bg-white border border-slate-300 rounded-lg p-4 mb-4 shadow-flat-sm flex flex-wrap justify-between items-center gap-4">
        <div>
          <div className="flex items-center space-x-2">
            <FileText className="w-5 h-5 text-blue-600" />
            <h1 className="text-base font-bold text-slate-900">Quotes & Commercial Estimates</h1>
          </div>
          <p className="text-slate-500 mt-1">
            Create proposals with customer-specific pricing and convert to sales invoices with a single click.
          </p>
        </div>

        <div className="flex items-center space-x-3">
          <div className="relative w-64">
            <Search className="absolute left-2.5 top-2 w-3.5 h-3.5 text-slate-400" />
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search quote number or customer..."
              className="w-full pl-8 pr-3 py-1.5 bg-slate-50 border border-slate-300 rounded text-xs focus:bg-white"
            />
          </div>
          <button
            onClick={() => {
              const newNum = 'QT-2024-00' + (quotes.length + 1);
              setQuotes([
                ...quotes,
                {
                  id: 'q-' + Date.now(),
                  quoteNumber: newNum,
                  partyName: 'Vikas Electronics & Hardware',
                  partyPhone: '9820112233',
                  quoteDate: new Date().toISOString().split('T')[0],
                  validUntil: new Date(Date.now() + 30 * 86400000).toISOString().split('T')[0],
                  totalPaise: 3600000,
                  status: 'DRAFT',
                },
              ]);
            }}
            className="bg-blue-600 hover:bg-blue-700 text-white px-3 py-1.5 rounded font-semibold flex items-center space-x-1.5 transition-colors"
          >
            <Plus className="w-3.5 h-3.5" />
            <span>New Estimate</span>
          </button>
        </div>
      </div>

      {/* Quotes Table */}
      <div className="bg-white border border-slate-300 rounded-lg overflow-hidden shadow-flat-sm">
        <table className="w-full text-left border-collapse text-xs">
          <thead>
            <tr className="bg-slate-100 border-b border-slate-300 text-[11px] font-semibold text-slate-700">
              <th className="py-2 px-4 w-32">Quote #</th>
              <th className="py-2 px-4">Customer Name</th>
              <th className="py-2 px-4 w-28">Issue Date</th>
              <th className="py-2 px-4 w-28">Valid Until</th>
              <th className="py-2 px-4 w-36 text-right">Estimate Total (₹)</th>
              <th className="py-2 px-4 w-28 text-center">Status</th>
              <th className="py-2 px-4 w-44 text-right">Actions</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-200">
            {filtered.map((quote) => (
              <tr key={quote.id} className="hover:bg-slate-50 transition-colors">
                <td className="py-2.5 px-4 font-mono font-bold text-slate-900">{quote.quoteNumber}</td>
                <td className="py-2.5 px-4">
                  <div className="font-semibold text-slate-800">{quote.partyName}</div>
                  <div className="text-[10px] text-slate-500 font-mono">Ph: {quote.partyPhone}</div>
                </td>
                <td className="py-2.5 px-4 font-mono text-slate-600">{quote.quoteDate}</td>
                <td className="py-2.5 px-4 font-mono text-slate-600">{quote.validUntil}</td>
                <td className="py-2.5 px-4 num-align font-mono font-bold text-slate-900">
                  {formatINR(quote.totalPaise)}
                </td>
                <td className="py-2.5 px-4 text-center">
                  <span
                    className={`px-2 py-0.5 rounded text-[10px] font-bold ${
                      quote.status === 'CONVERTED'
                        ? 'bg-blue-100 text-blue-800'
                        : quote.status === 'ACCEPTED'
                        ? 'bg-emerald-100 text-emerald-800'
                        : quote.status === 'SENT'
                        ? 'bg-amber-100 text-amber-800'
                        : 'bg-slate-200 text-slate-700'
                    }`}
                  >
                    {quote.status}
                  </span>
                </td>
                <td className="py-2.5 px-4 text-right">
                  {quote.status !== 'CONVERTED' ? (
                    <button
                      onClick={() => handleConvertQuote(quote.id, quote.quoteNumber)}
                      className="bg-emerald-600 hover:bg-emerald-700 text-white px-2.5 py-1 rounded font-medium text-[11px] inline-flex items-center space-x-1 transition-colors"
                      title="1-Click Convert to Sales Invoice"
                    >
                      <span>Convert to Bill</span>
                      <ArrowRight className="w-3 h-3" />
                    </button>
                  ) : (
                    <span className="text-slate-400 font-medium text-[11px]">Converted</span>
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

export default function QuotesPage() {
  if (!FEATURE_FLAGS.quotes) {
    return (
      <ModuleComingSoon
        moduleName="Quotations"
        description="Standalone Quotation conversion pipelines are disabled. Use Billing (F2) -> Estimate Memo (Shift+F8) for live customer estimates."
        alternativeHref="/"
        alternativeLabel="Open Billing (F2)"
      />
    );
  }
  return <QuotesPageContent />;
}
