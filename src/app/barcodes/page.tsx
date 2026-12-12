'use client';

import React from 'react';
import Link from 'next/link';
import { Package, ArrowRight } from 'lucide-react';

export default function BarcodesPage() {
  return (
    <div className="flex-1 bg-slate-50 p-6 flex items-center justify-center text-xs">
      <div className="bg-white border border-slate-300 rounded-xl p-8 max-w-md w-full text-center space-y-3 shadow-flat-sm">
        <Package className="w-8 h-8 text-blue-600 mx-auto" />
        <h1 className="text-base font-bold text-slate-900">
          Barcodes Removed — Auto-Generated Item Codes Active
        </h1>
        <p className="text-slate-600 leading-relaxed">
          MAS now uses sequential auto-generated item &amp; variant codes (
          <code className="font-mono font-bold text-slate-800">ITM-0001</code>,{' '}
          <code className="font-mono font-bold text-slate-800">ITM-0001-01</code>) with variant-level HSN codes across Item Master and Billing.
        </p>
        <div className="pt-2">
          <Link
            href="/products"
            className="inline-flex items-center space-x-1.5 bg-blue-600 hover:bg-blue-700 text-white px-4 py-2 rounded font-bold text-xs shadow-flat transition-colors"
          >
            <span>Open Item Master</span>
            <ArrowRight className="w-3.5 h-3.5" />
          </Link>
        </div>
      </div>
    </div>
  );
}
