'use client';

import React, { useState, useEffect } from 'react';
import { 
  PackageCheck, 
  Printer, 
  Truck, 
  CheckCircle2, 
  Clock, 
  Search, 
  Building2, 
  User, 
  X,
  Layers,
  ArrowRight
} from 'lucide-react';
import { supabase, isSupabaseConfigured } from '@/lib/supabase';
import { INITIAL_MOCK_STORE } from '@/lib/mock-data';
import { printHtmlDocument } from '@/lib/print-engine';
import { buildPackingSlipHtml } from '@/lib/invoice-templates';
import SkeletonLoader from '@/components/ui/SkeletonLoader';
import EmptyState from '@/components/ui/EmptyState';
import ActiveFilterChips from '@/components/ui/ActiveFilterChips';

interface PackingSlipItem {
  id: string;
  product_name: string;
  sku: string;
  uom_code: string;
  packed_qty: number;
  bin_location?: string;
}

interface PackingSlip {
  id: string;
  packing_slip_number: string;
  sales_order_number?: string;
  party_name: string;
  party_phone?: string;
  destination_city?: string;
  packed_by?: string;
  checker_name?: string;
  total_boxes: number;
  total_weight_kg?: number;
  transporter_name?: string;
  lr_number?: string;
  vehicle_number?: string;
  dispatch_mode: string;
  dispatch_date?: string;
  status: 'PENDING' | 'PACKED' | 'DISPATCHED' | 'INVOICED' | 'CANCELLED';
  notes?: string;
  created_at: string;
  items: PackingSlipItem[];
}

export default function PackingSlipsPage() {
  const [packingSlips, setPackingSlips] = useState<PackingSlip[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [searchQuery, setSearchQuery] = useState('');
  const [activePrintSlip, setActivePrintSlip] = useState<PackingSlip | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  useEffect(() => {
    loadPackingSlips();
  }, []);

  async function loadPackingSlips() {
    setIsLoading(true);
    try {
      if (isSupabaseConfigured() && supabase) {
        const { data, error } = await supabase
          .from('packing_slips')
          .select(`
            *,
            parties(name, phone, city),
            sales_orders(order_number),
            packing_slip_items(
              id, packed_qty, bin_location,
              products(name, sku),
              units_of_measure(code)
            )
          `)
          .eq('store_id', INITIAL_MOCK_STORE.id)
          .order('created_at', { ascending: false });

        if (!error && data) {
          const mapped: PackingSlip[] = data.map((row: any) => ({
            id: row.id,
            packing_slip_number: row.packing_slip_number,
            sales_order_number: row.sales_orders?.order_number,
            party_name: row.parties?.name || 'Customer',
            party_phone: row.parties?.phone,
            destination_city: row.parties?.city,
            packed_by: row.packed_by,
            checker_name: row.checker_name,
            total_boxes: Number(row.total_boxes || 1),
            total_weight_kg: row.total_weight_kg ? Number(row.total_weight_kg) : undefined,
            transporter_name: row.transporter_name,
            lr_number: row.lr_number,
            vehicle_number: row.vehicle_number,
            dispatch_mode: row.dispatch_mode || 'ROAD',
            dispatch_date: row.dispatch_date,
            status: row.status,
            notes: row.notes,
            created_at: row.created_at,
            items: Array.isArray(row.packing_slip_items)
              ? row.packing_slip_items.map((it: any) => ({
                  id: it.id,
                  product_name: it.products?.name || 'Item',
                  sku: it.products?.sku || '',
                  uom_code: it.units_of_measure?.code || 'PCS',
                  packed_qty: Number(it.packed_qty || 0),
                  bin_location: it.bin_location,
                }))
              : [],
          }));
          setPackingSlips(mapped);
        }
      }
    } catch (err: any) {
      console.warn('Error loading packing slips:', err);
    } finally {
      setIsLoading(false);
    }
  }

  const handleUpdateStatus = async (slipId: string, newStatus: 'PACKED' | 'DISPATCHED') => {
    try {
      if (isSupabaseConfigured() && supabase) {
        await supabase
          .from('packing_slips')
          .update({ status: newStatus })
          .eq('id', slipId);
      }
      setNotice(`Packing Slip marked as ${newStatus}!`);
      setTimeout(() => setNotice(null), 3000);
      await loadPackingSlips();
    } catch (err: any) {
      console.warn('Status update error:', err);
    }
  };

  const filteredSlips = packingSlips.filter((ps) => {
    const q = searchQuery.toLowerCase();
    return (
      ps.packing_slip_number.toLowerCase().includes(q) ||
      ps.party_name.toLowerCase().includes(q) ||
      (ps.sales_order_number && ps.sales_order_number.toLowerCase().includes(q)) ||
      (ps.transporter_name && ps.transporter_name.toLowerCase().includes(q)) ||
      (ps.lr_number && ps.lr_number.toLowerCase().includes(q))
    );
  });

  return (
    <div className="flex-1 bg-slate-50 p-6 flex flex-col overflow-y-auto text-xs">
      {notice && (
        <div className="mb-4 bg-emerald-100 border border-emerald-300 text-emerald-900 px-4 py-2 rounded-lg font-semibold flex items-center space-x-2">
          <CheckCircle2 className="w-4 h-4 text-emerald-600" />
          <span>{notice}</span>
        </div>
      )}

      {/* Header */}
      <div className="bg-white border border-slate-300 rounded-lg p-4 mb-4 shadow-flat-sm flex flex-wrap justify-between items-center gap-4">
        <div>
          <div className="flex items-center space-x-2">
            <PackageCheck className="w-5 h-5 text-purple-600" />
            <h1 className="text-base font-bold text-slate-900">Warehouse Packing & Dispatch Slips</h1>
          </div>
          <p className="text-slate-500 mt-1">
            Warehouse fulfillment documents without prices. Pick, pack, record logistics, and hand over to freight drivers.
          </p>
        </div>

        <div className="relative w-72">
          <Search className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 top-2.5" />
          <input
            type="text"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder="Search packing slip #, customer, LR #..."
            className="w-full pl-8 pr-3 py-1.5 bg-slate-50 border border-slate-300 rounded text-xs focus:bg-white focus:border-purple-600 focus:outline-none"
          />
        </div>
      </div>

      <ActiveFilterChips
        className="mb-3"
        chips={
          searchQuery.trim()
            ? [{ key: 'search', label: 'Search', value: searchQuery.trim(), onRemove: () => setSearchQuery('') }]
            : []
        }
        onClearAll={() => setSearchQuery('')}
        summaryText={`${filteredSlips.length} slips`}
      />

      {/* Slips Master Grid */}
      {isLoading ? (
        <SkeletonLoader variant="table" rows={6} columns={7} />
      ) : filteredSlips.length === 0 ? (
        <EmptyState
          variant={searchQuery.trim() ? 'filtered' : 'empty'}
          title={searchQuery.trim() ? 'No packing slips match your search' : 'No packing slips found'}
          description={
            searchQuery.trim()
              ? 'Clear search criteria to see all warehouse packing slips.'
              : 'Generate packing slips directly from the Sales Orders screen.'
          }
          onClearFilters={() => setSearchQuery('')}
        />
      ) : (
      <div className="bg-white border border-[#E2E8F0] rounded-xl overflow-hidden shadow-[0_1px_3px_rgba(15,23,42,0.04)] flex-1">
        <table className="w-full text-left border-collapse">
          <thead>
            <tr className="bg-slate-50 border-b border-[#E2E8F0] text-[#475569] text-[12px] lg:text-[13px] font-semibold">
              <th className="py-2.5 px-3 w-10 text-center">#</th>
              <th className="py-2.5 px-3">Packing Slip #</th>
              <th className="py-2.5 px-3">Sales Order</th>
              <th className="py-2.5 px-4">Customer & Destination</th>
              <th className="py-2.5 px-3">Boxes & Weight</th>
              <th className="py-2.5 px-3">Transporter / LR</th>
              <th className="py-2.5 px-3 text-center">Status</th>
              <th className="py-2.5 px-4 text-center">Print / Action</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-200 text-xs">
            {filteredSlips.map((slip, idx) => (
                <tr key={slip.id} className="hover:bg-slate-50 transition-colors">
                  <td className="py-3 px-3 text-center text-slate-400 font-mono">{idx + 1}</td>
                  <td className="py-3 px-3 font-mono font-bold text-purple-700">
                    <div>{slip.packing_slip_number}</div>
                    <div className="text-[10px] text-slate-400 font-normal">
                      {slip.items.length} Distinct Products
                    </div>
                  </td>
                  <td className="py-3 px-3 font-mono text-slate-600">
                    {slip.sales_order_number || 'Direct Packing'}
                  </td>
                  <td className="py-3 px-4">
                    <div className="font-bold text-slate-900">{slip.party_name}</div>
                    <div className="text-[10px] text-slate-500">
                      {slip.destination_city || 'Local Delivery'}
                    </div>
                  </td>
                  <td className="py-3 px-3 font-mono">
                    <div><strong>{slip.total_boxes}</strong> Boxes</div>
                    {slip.total_weight_kg && (
                      <div className="text-[10px] text-slate-500">{slip.total_weight_kg} kg</div>
                    )}
                  </td>
                  <td className="py-3 px-3 text-slate-600">
                    <div>{slip.transporter_name || 'Self-Pickup'}</div>
                    {slip.lr_number && (
                      <div className="text-[10px] text-slate-500 font-mono">LR: {slip.lr_number}</div>
                    )}
                  </td>
                  <td className="py-3 px-3 text-center">
                    <span
                      className={`inline-block px-2 py-0.5 rounded text-[10px] font-bold uppercase tracking-wider ${
                        slip.status === 'DISPATCHED'
                          ? 'bg-emerald-100 text-emerald-800'
                          : slip.status === 'PACKED'
                          ? 'bg-purple-100 text-purple-800'
                          : 'bg-amber-100 text-amber-800'
                      }`}
                    >
                      {slip.status}
                    </span>
                  </td>
                  <td className="py-3 px-4 text-center">
                    <div className="flex items-center justify-center space-x-2">
                      <button
                        onClick={() => setActivePrintSlip(slip)}
                        className="bg-purple-600 hover:bg-purple-700 text-white px-2.5 py-1 rounded text-[11px] font-semibold flex items-center space-x-1 shadow-sm transition-colors"
                      >
                        <Printer className="w-3.5 h-3.5" />
                        <span>Print Slip</span>
                      </button>

                      {slip.status === 'PACKED' && (
                        <button
                          onClick={() => handleUpdateStatus(slip.id, 'DISPATCHED')}
                          className="bg-emerald-600 hover:bg-emerald-700 text-white px-2 py-1 rounded text-[11px] font-semibold flex items-center space-x-1 transition-colors"
                        >
                          <Truck className="w-3.5 h-3.5" />
                          <span>Dispatch</span>
                        </button>
                      )}
                    </div>
                  </td>
                </tr>
              ))}
          </tbody>
        </table>
      </div>
      )}

      {/* Warehouse Printable Packing Slip Modal */}
      {activePrintSlip && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/60 backdrop-blur-sm p-4 overflow-y-auto">
          <div className="bg-white rounded-lg shadow-2xl border border-slate-300 w-full max-w-3xl overflow-hidden my-auto">
            {/* Top Toolbar */}
            <div className="bg-slate-800 text-white px-4 py-2.5 flex items-center justify-between no-print">
              <div className="flex items-center space-x-2">
                <Printer className="w-4 h-4 text-purple-400" />
                <span className="font-bold text-sm">Warehouse Packing Slip (No Prices)</span>
              </div>
              <div className="flex items-center space-x-2">
                <button
                  onClick={() => {
                    if (!activePrintSlip) return;
                    try {
                      const html = buildPackingSlipHtml(activePrintSlip);
                      void printHtmlDocument(html, 'A4', activePrintSlip.packing_slip_number).catch((err) => {
                        setNotice(err instanceof Error ? err.message : 'Unable to print packing slip.');
                      });
                    } catch (err) {
                      setNotice(err instanceof Error ? err.message : 'Unable to render packing slip.');
                    }
                  }}
                  className="bg-purple-600 hover:bg-purple-700 text-white text-xs px-3 py-1.5 rounded flex items-center space-x-1.5 font-semibold transition-colors"
                >
                  <Printer className="w-3.5 h-3.5" />
                  <span>Print Document</span>
                </button>
                <button onClick={() => setActivePrintSlip(null)} className="text-slate-400 hover:text-white p-1">
                  <X className="w-5 h-5" />
                </button>
              </div>
            </div>

            {/* Printable Content */}
            <div className="p-8 text-slate-900 font-sans text-xs">
              {/* Slip Header */}
              <div className="border border-slate-400 p-4 mb-3 flex justify-between items-center bg-slate-50">
                <div>
                  <h1 className="text-base font-black uppercase tracking-wider text-slate-900">
                    WAREHOUSE PACKING SLIP / DELIVERY CHALLAN
                  </h1>
                  <p className="text-[10px] text-slate-500 font-medium">Internal Dispatch & Loading Document</p>
                </div>
                <div className="text-right font-mono">
                  <div className="text-base font-bold text-purple-700">{activePrintSlip.packing_slip_number}</div>
                  <div className="text-[11px] text-slate-500">Date: {activePrintSlip.created_at.split('T')[0]}</div>
                </div>
              </div>

              {/* Order & Transport Info */}
              <div className="border border-slate-400 grid grid-cols-2 divide-x divide-slate-400 mb-3 text-[11px]">
                <div className="p-3 space-y-1">
                  <div className="font-bold text-xs uppercase tracking-wide text-slate-600">Ship To:</div>
                  <div className="font-bold text-slate-900 text-sm">{activePrintSlip.party_name}</div>
                  {activePrintSlip.destination_city && (
                    <div className="text-slate-600">Destination: {activePrintSlip.destination_city}</div>
                  )}
                  {activePrintSlip.party_phone && (
                    <div className="text-slate-600">Phone: {activePrintSlip.party_phone}</div>
                  )}
                  {activePrintSlip.sales_order_number && (
                    <div className="text-purple-700 font-mono font-bold pt-1">
                      Ref Order: {activePrintSlip.sales_order_number}
                    </div>
                  )}
                </div>

                <div className="p-3 space-y-1 bg-slate-50/50">
                  <div className="font-bold text-xs uppercase tracking-wide text-slate-600">Logistics & Cargo:</div>
                  <div>Transporter: <strong>{activePrintSlip.transporter_name || 'Self-Pickup'}</strong></div>
                  <div>LR / Bilty No: <strong>{activePrintSlip.lr_number || 'N/A'}</strong></div>
                  <div>Vehicle No: <strong>{activePrintSlip.vehicle_number || 'N/A'}</strong></div>
                  <div>Mode: <strong>{activePrintSlip.dispatch_mode}</strong></div>
                  <div>Total Packages: <strong>{activePrintSlip.total_boxes} Box(es)</strong></div>
                  {activePrintSlip.total_weight_kg && (
                    <div>Gross Weight: <strong>{activePrintSlip.total_weight_kg} kg</strong></div>
                  )}
                </div>
              </div>

              {/* Physical Packing Items Table (NO PRICES) */}
              <div className="border border-slate-400 mb-4 overflow-hidden">
                <table className="w-full text-left border-collapse">
                  <thead>
                    <tr className="bg-slate-200 border-b border-slate-400 text-[11px] font-bold text-slate-800">
                      <th className="p-2 border-r border-slate-400 w-8 text-center">#</th>
                      <th className="p-2 border-r border-slate-400">Item Description</th>
                      <th className="p-2 border-r border-slate-400 w-28">SKU / Code</th>
                      <th className="p-2 border-r border-slate-400 w-20 text-center">Bin Loc</th>
                      <th className="p-2 border-r border-slate-400 w-16 text-center">UOM</th>
                      <th className="p-2 border-r border-slate-400 w-20 text-right">Packed Qty</th>
                      <th className="p-2 w-16 text-center">Picked</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-300">
                    {activePrintSlip.items.map((it, i) => (
                      <tr key={it.id || i} className="text-[11px]">
                        <td className="p-2 border-r border-slate-400 text-center font-mono">{i + 1}</td>
                        <td className="p-2 border-r border-slate-400 font-semibold text-slate-900">{it.product_name}</td>
                        <td className="p-2 border-r border-slate-400 font-mono text-slate-600">{it.sku}</td>
                        <td className="p-2 border-r border-slate-400 text-center font-mono text-slate-500">
                          {it.bin_location || '-'}
                        </td>
                        <td className="p-2 border-r border-slate-400 text-center font-mono font-medium">{it.uom_code}</td>
                        <td className="p-2 border-r border-slate-400 text-right font-mono font-black text-sm">
                          {it.packed_qty}
                        </td>
                        <td className="p-2 text-center">
                          <input type="checkbox" className="w-4 h-4 rounded text-purple-600" defaultChecked />
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>

              {/* Signatures */}
              <div className="border border-slate-400 grid grid-cols-3 divide-x divide-slate-400 text-[10px] text-slate-600">
                <div className="p-3 h-20 flex flex-col justify-between">
                  <span>Packed By:</span>
                  <span className="font-bold text-slate-800">{activePrintSlip.packed_by || 'Warehouse Staff'}</span>
                </div>
                <div className="p-3 h-20 flex flex-col justify-between">
                  <span>Verified & Checked By:</span>
                  <span className="font-bold text-slate-800">{activePrintSlip.checker_name || 'Quality Checker'}</span>
                </div>
                <div className="p-3 h-20 flex flex-col justify-between text-right">
                  <span>Driver / Transporter Signature:</span>
                  <span className="border-t border-slate-300 pt-1 mt-6">Receiver Signature & Stamp</span>
                </div>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
