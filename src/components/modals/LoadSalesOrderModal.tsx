'use client';

import React, { useState, useEffect } from 'react';
import { X, ShoppingBag, ArrowRight, Clock, CheckCircle2, AlertCircle } from 'lucide-react';
import { supabase, isSupabaseConfigured } from '@/lib/supabase';
import { INITIAL_MOCK_STORE } from '@/lib/mock-data';
import { formatINR } from '@/lib/money';

export interface SalesOrderSummary {
  id: string;
  order_number: string;
  order_date: string;
  party_id: string;
  party_name: string;
  total_paise: number;
  status: string;
  items_count: number;
  expected_delivery_date?: string;
  items: {
    id: string;
    product_id: string;
    product_name: string;
    sku: string;
    uom_id: string;
    ordered_qty: number;
    dispatched_qty: number;
    remaining_qty: number;
    unit_rate_paise: number;
    gst_rate: number;
  }[];
}

interface LoadSalesOrderModalProps {
  partyId?: string;
  partyName?: string;
  onSelectOrder: (order: SalesOrderSummary) => void;
  onClose: () => void;
}

export default function LoadSalesOrderModal({
  partyId,
  partyName,
  onSelectOrder,
  onClose,
}: LoadSalesOrderModalProps) {
  const [orders, setOrders] = useState<SalesOrderSummary[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    async function fetchOrders() {
      setIsLoading(true);
      setError(null);
      try {
        if (isSupabaseConfigured() && supabase) {
          let query = supabase
            .from('sales_orders')
            .select(`
              id, order_number, order_date, party_id, total_paise, status, expected_delivery_date,
              parties(name),
              sales_order_items(
                id, product_id, uom_id, ordered_qty, dispatched_qty, unit_rate_paise, gst_rate,
                products(name, sku)
              )
            `)
            .eq('store_id', INITIAL_MOCK_STORE.id)
            .in('status', ['CONFIRMED', 'PACKED', 'PARTIALLY_DISPATCHED'])
            .order('order_date', { ascending: false });

          if (partyId) {
            query = query.eq('party_id', partyId);
          }

          const { data, error: fetchErr } = await query;
          if (fetchErr) throw fetchErr;

          if (data) {
            const formatted: SalesOrderSummary[] = data.map((row: any) => ({
              id: row.id,
              order_number: row.order_number,
              order_date: row.order_date,
              party_id: row.party_id,
              party_name: row.parties?.name || 'Unknown Party',
              total_paise: Number(row.total_paise || 0),
              status: row.status,
              items_count: Array.isArray(row.sales_order_items) ? row.sales_order_items.length : 0,
              expected_delivery_date: row.expected_delivery_date,
              items: Array.isArray(row.sales_order_items)
                ? row.sales_order_items
                    .map((it: any) => ({
                      id: it.id,
                      product_id: it.product_id,
                      product_name: it.products?.name || 'Item',
                      sku: it.products?.sku || '',
                      uom_id: it.uom_id,
                      ordered_qty: Number(it.ordered_qty || 0),
                      dispatched_qty: Number(it.dispatched_qty || 0),
                      remaining_qty: Number(it.ordered_qty || 0) - Number(it.dispatched_qty || 0),
                      unit_rate_paise: Number(it.unit_rate_paise || 0),
                      gst_rate: Number(it.gst_rate || 18),
                    }))
                    .filter((it: any) => it.remaining_qty > 0)
                : [],
            }));
            setOrders(formatted);
          }
        }
      } catch (err: any) {
        console.warn('Could not fetch sales orders from Supabase:', err);
        setError(err.message || 'Failed to load sales orders.');
      } finally {
        setIsLoading(false);
      }
    }

    fetchOrders();
  }, [partyId]);

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4 text-xs">
      <div className="bg-white rounded-lg shadow-2xl border border-slate-300 w-full max-w-2xl overflow-hidden flex flex-col max-h-[85vh]">
        {/* Header */}
        <div className="bg-slate-800 text-white px-4 py-3 flex items-center justify-between">
          <div className="flex items-center space-x-2">
            <ShoppingBag className="w-4 h-4 text-blue-400" />
            <span className="font-bold text-sm">
              Load Open Sales Order {partyName ? `(${partyName})` : ''}
            </span>
          </div>
          <button onClick={onClose} className="text-slate-400 hover:text-white p-1">
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Notice / Filter Banner */}
        <div className="bg-slate-100 border-b border-slate-200 px-4 py-2 text-slate-600 flex justify-between items-center">
          <span>Select an open order to fulfill. Dispatched quantities will be tracked automatically.</span>
          <span className="font-mono font-bold text-blue-700">{orders.length} Open Orders</span>
        </div>

        {/* Orders List */}
        <div className="flex-1 overflow-y-auto divide-y divide-slate-200 p-2">
          {isLoading ? (
            <div className="p-8 text-center text-slate-500 space-y-2">
              <Clock className="w-5 h-5 mx-auto animate-spin text-blue-600" />
              <p>Scanning open sales orders...</p>
            </div>
          ) : error ? (
            <div className="p-8 text-center text-red-600 space-y-2">
              <AlertCircle className="w-5 h-5 mx-auto" />
              <p>{error}</p>
            </div>
          ) : orders.length === 0 ? (
            <div className="p-10 text-center text-slate-500 space-y-2">
              <CheckCircle2 className="w-6 h-6 mx-auto text-emerald-600" />
              <p className="font-bold text-slate-700">No Pending Backorders</p>
              <p className="text-[11px] text-slate-400">
                All sales orders for {partyName || 'this customer'} have been fulfilled or none exist.
              </p>
            </div>
          ) : (
            orders.map((ord) => (
              <div
                key={ord.id}
                onClick={() => onSelectOrder(ord)}
                className="p-3 hover:bg-blue-50/60 rounded cursor-pointer transition-colors border border-transparent hover:border-blue-300 flex items-center justify-between"
              >
                <div>
                  <div className="flex items-center space-x-2 font-bold text-slate-900">
                    <span className="text-blue-700 font-mono">{ord.order_number}</span>
                    <span className="text-slate-400 font-normal">•</span>
                    <span>{ord.party_name}</span>
                    <span className="bg-blue-100 text-blue-800 text-[10px] px-1.5 py-0.5 rounded font-mono font-semibold">
                      {ord.status}
                    </span>
                  </div>
                  <div className="text-[11px] text-slate-500 space-x-3 mt-1">
                    <span>Date: {ord.order_date}</span>
                    {ord.expected_delivery_date && (
                      <span>Due: <strong className="text-slate-700">{ord.expected_delivery_date}</strong></span>
                    )}
                    <span>Items: <strong>{ord.items.length} Pending Lines</strong></span>
                  </div>
                </div>

                <div className="text-right flex items-center space-x-3">
                  <div>
                    <div className="font-mono font-bold text-sm text-slate-900">
                      {formatINR(ord.total_paise)}
                    </div>
                    <div className="text-[10px] text-emerald-700 font-medium">Ready to Bill</div>
                  </div>
                  <button className="bg-blue-600 hover:bg-blue-700 text-white p-1.5 rounded-lg shadow-sm">
                    <ArrowRight className="w-4 h-4" />
                  </button>
                </div>
              </div>
            ))
          )}
        </div>

        {/* Footer */}
        <div className="bg-slate-50 border-t border-slate-200 px-4 py-2.5 flex justify-end">
          <button
            onClick={onClose}
            className="px-3 py-1 bg-white border border-slate-300 text-slate-700 hover:bg-slate-100 rounded font-semibold"
          >
            Cancel
          </button>
        </div>
      </div>
    </div>
  );
}
