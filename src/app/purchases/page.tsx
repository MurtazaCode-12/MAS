'use client';

import { ModuleErrorBoundary } from '@/components/ModuleErrorBoundary';
import React, { useState } from 'react';
import Link from 'next/link';
import { ShoppingCart, Plus, CheckCircle, ArrowRight, Truck } from 'lucide-react';
import { MOCK_PURCHASE_ORDERS, PurchaseOrder } from '@/lib/mock-data';
import { formatINR } from '@/lib/money';
import { FEATURE_FLAGS } from '@/config/feature-flags';
import ModuleComingSoon from '@/components/layout/ModuleComingSoon';

function PurchasesPageContent() {
  const [orders, setOrders] = useState<PurchaseOrder[]>(MOCK_PURCHASE_ORDERS);
  const [notice, setNotice] = useState<string | null>(null);

  const handleConvertPo = (id: string, poNum: string) => {
    setOrders((prev) =>
      prev.map((o) => (o.id === id ? { ...o, status: 'BILLED' } : o))
    );
    setNotice(`Purchase Order ${poNum} successfully converted to Vendor Inward Bill!`);
    setTimeout(() => setNotice(null), 4000);
  };

  return (
    <div className="flex-1 bg-slate-50 p-6 flex flex-col overflow-y-auto text-xs">
      {notice && (
        <div className="mb-4 bg-emerald-100 border border-emerald-300 text-emerald-900 px-4 py-2 rounded font-semibold flex items-center justify-between">
          <div className="flex items-center space-x-2">
            <CheckCircle className="w-4 h-4 text-emerald-600" />
            <span>{notice}</span>
          </div>
          <Link href="/vendor-bills" className="bg-emerald-700 text-white px-2.5 py-0.5 rounded text-[11px]">
            View in Vendor Bills &rarr;
          </Link>
        </div>
      )}

      {/* Header */}
      <div className="bg-white border border-slate-300 rounded-lg p-4 mb-4 shadow-flat-sm flex flex-wrap justify-between items-center gap-4">
        <div>
          <div className="flex items-center space-x-2">
            <ShoppingCart className="w-5 h-5 text-blue-600" />
            <h1 className="text-base font-bold text-slate-900">Purchase Orders (PO) Management</h1>
          </div>
          <p className="text-slate-500 mt-1">
            Generate and track POs sent to manufacturers/distributors, manage delivery schedules, and convert to bills.
          </p>
        </div>

        <button
          onClick={() => {
            const nextPo = 'PO-2024-0' + (orders.length + 91);
            setOrders([
              ...orders,
              {
                id: 'po-' + Date.now(),
                poNumber: nextPo,
                vendorName: 'Havells India Lighting Ltd',
                vendorPhone: '022-28901234',
                poDate: new Date().toISOString().split('T')[0],
                expectedDate: new Date(Date.now() + 10 * 86400000).toISOString().split('T')[0],
                totalPaise: 18000000,
                status: 'ORDERED',
              },
            ]);
          }}
          className="bg-blue-600 hover:bg-blue-700 text-white px-3 py-1.5 rounded font-semibold flex items-center space-x-1.5 transition-colors"
        >
          <Plus className="w-3.5 h-3.5" />
          <span>Create Purchase Order</span>
        </button>
      </div>

      {/* PO Table */}
      <div className="bg-white border border-slate-300 rounded-lg overflow-hidden shadow-flat-sm">
        <table className="w-full text-left border-collapse text-xs">
          <thead>
            <tr className="bg-slate-100 border-b border-slate-300 text-[11px] font-semibold text-slate-700">
              <th className="py-2 px-4 w-32">PO #</th>
              <th className="py-2 px-4">Vendor / Supplier</th>
              <th className="py-2 px-4 w-28">PO Date</th>
              <th className="py-2 px-4 w-32">Expected Date</th>
              <th className="py-2 px-4 w-36 text-right">PO Total (₹)</th>
              <th className="py-2 px-4 w-28 text-center">Status</th>
              <th className="py-2 px-4 w-40 text-right">Action</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-200">
            {orders.map((po) => (
              <tr key={po.id} className="hover:bg-slate-50 transition-colors">
                <td className="py-2.5 px-4 font-mono font-bold text-slate-900">{po.poNumber}</td>
                <td className="py-2.5 px-4">
                  <div className="font-semibold text-slate-800">{po.vendorName}</div>
                  <div className="text-[10px] text-slate-500 font-mono">Ph: {po.vendorPhone}</div>
                </td>
                <td className="py-2.5 px-4 font-mono text-slate-600">{po.poDate}</td>
                <td className="py-2.5 px-4 font-mono text-slate-600">{po.expectedDate}</td>
                <td className="py-2.5 px-4 num-align font-mono font-bold text-slate-900">
                  {formatINR(po.totalPaise)}
                </td>
                <td className="py-2.5 px-4 text-center">
                  <span
                    className={`px-2 py-0.5 rounded text-[10px] font-bold ${
                      po.status === 'BILLED'
                        ? 'bg-blue-100 text-blue-800'
                        : po.status === 'RECEIVED'
                        ? 'bg-emerald-100 text-emerald-800'
                        : 'bg-amber-100 text-amber-800'
                    }`}
                  >
                    {po.status}
                  </span>
                </td>
                <td className="py-2.5 px-4 text-right">
                  {po.status !== 'BILLED' ? (
                    <button
                      onClick={() => handleConvertPo(po.id, po.poNumber)}
                      className="bg-emerald-600 hover:bg-emerald-700 text-white px-2.5 py-1 rounded font-medium text-[11px] inline-flex items-center space-x-1"
                    >
                      <span>Convert to Bill</span>
                      <ArrowRight className="w-3 h-3" />
                    </button>
                  ) : (
                    <span className="text-slate-400 font-medium">Billed to AP</span>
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

export default function PurchasesPage() {
  if (!FEATURE_FLAGS.purchases) {
    return (
      <ModuleComingSoon
        moduleName="Purchase Orders (PO)"
        description="Standalone Purchase Order tracking is scheduled for a future release. Use Vendor Bills to record live supplier inward bills and stock receipts."
        alternativeHref="/vendor-bills"
        alternativeLabel="Open Vendor Bills"
      />
    );
  }
  return (
    <ModuleErrorBoundary moduleName="Purchase Orders">
      <PurchasesPageContent />
    </ModuleErrorBoundary>
  );
}
