'use client';

import React, { useState, useEffect } from 'react';
import { 
  Users, 
  Target, 
  TrendingUp, 
  DollarSign, 
  Search, 
  Plus, 
  MapPin, 
  Phone, 
  Mail, 
  Percent, 
  CheckCircle, 
  Award,
  Calendar,
  RefreshCw,
  X
} from 'lucide-react';
import { supabase, isSupabaseConfigured } from '@/lib/supabase';
import { INITIAL_MOCK_STORE } from '@/lib/mock-data';
import { formatINR, toRupees, toPaise } from '@/lib/money';
import Decimal from 'decimal.js';

interface SalesmanPerformance {
  salesman_id: string;
  salesman_code: string;
  salesman_name: string;
  territory: string;
  phone?: string;
  email?: string;
  commission_type: 'ON_SALES' | 'ON_COLLECTIONS';
  commission_rate_percent: number;
  monthly_target_paise: number;
  total_invoiced_sales_paise: number;
  total_realized_collections_paise: number;
  commission_earned_paise: number;
  target_achievement_pct: number;
  is_active: boolean;
}

export default function SalesmenPage() {
  const [salesmen, setSalesmen] = useState<SalesmanPerformance[]>([]);
  const [loading, setLoading] = useState(true);
  const [search, setSearch] = useState('');
  const [territoryFilter, setTerritoryFilter] = useState('ALL');
  const [showAddModal, setShowAddModal] = useState(false);
  const [flashMessage, setFlashMessage] = useState<string | null>(null);

  // Form State for New Salesman
  const [newCode, setNewCode] = useState('');
  const [newName, setNewName] = useState('');
  const [newPhone, setNewPhone] = useState('');
  const [newEmail, setNewEmail] = useState('');
  const [newTerritory, setNewTerritory] = useState('');
  const [newCommPct, setNewCommPct] = useState('2.5');
  const [newCommType, setNewCommType] = useState<'ON_SALES' | 'ON_COLLECTIONS'>('ON_SALES');
  const [newTargetRupees, setNewTargetRupees] = useState('500000');
  const [submitting, setSubmitting] = useState(false);

  const fetchSalesmen = async () => {
    setLoading(true);
    try {
      if (isSupabaseConfigured()) {
        const { data, error } = await supabase
          .from('view_salesman_performance')
          .select('*');

        if (error) {
          console.warn('Could not query view_salesman_performance, querying salesmen table:', error);
          const { data: rawSalesmen, error: rawErr } = await supabase
            .from('salesmen')
            .select('*')
            .order('name');

          if (!rawErr && rawSalesmen) {
            const mapped: SalesmanPerformance[] = rawSalesmen.map((s) => ({
              salesman_id: s.id,
              salesman_code: s.code,
              salesman_name: s.name,
              territory: s.territory || 'Central Market',
              phone: s.phone,
              email: s.email,
              commission_type: s.commission_type || 'ON_SALES',
              commission_rate_percent: Number(s.commission_rate_percent) || 0,
              monthly_target_paise: Number(s.monthly_target_paise) || 0,
              total_invoiced_sales_paise: 0,
              total_realized_collections_paise: 0,
              commission_earned_paise: 0,
              target_achievement_pct: 0,
              is_active: s.is_active ?? true,
            }));
            setSalesmen(mapped);
            setLoading(false);
            return;
          }
        }

        if (data) {
          const formatted: SalesmanPerformance[] = data.map((row) => {
            const target = Number(row.monthly_target_paise) || 1;
            const sales = Number(row.total_invoiced_sales_paise) || 0;
            const collections = Number(row.total_realized_collections_paise) || 0;
            const commRate = Number(row.commission_rate_percent) || 0;
            const commType = row.commission_type || 'ON_SALES';

            const baseAmount = commType === 'ON_SALES' ? sales : collections;
            const commissionPaise = new Decimal(baseAmount)
              .times(commRate)
              .dividedBy(100)
              .round()
              .toNumber();

            const achievement = Math.min(
              100,
              new Decimal(sales).dividedBy(target).times(100).toDecimalPlaces(1).toNumber()
            );

            return {
              salesman_id: row.salesman_id,
              salesman_code: row.salesman_code,
              salesman_name: row.salesman_name,
              territory: row.territory || 'General',
              commission_type: commType,
              commission_rate_percent: commRate,
              monthly_target_paise: target,
              total_invoiced_sales_paise: sales,
              total_realized_collections_paise: collections,
              commission_earned_paise: commissionPaise,
              target_achievement_pct: achievement,
              is_active: true,
            };
          });
          setSalesmen(formatted);
          setLoading(false);
          return;
        }
      }

      // Fallback local data if offline or first load
      setSalesmen([
        {
          salesman_id: 'sm-1',
          salesman_code: 'SM-01',
          salesman_name: 'Rajesh Sharma',
          territory: 'Route A - Central Market',
          phone: '+91 98200 11223',
          commission_type: 'ON_SALES',
          commission_rate_percent: 2.0,
          monthly_target_paise: 100000000, // ₹10,00,000
          total_invoiced_sales_paise: 84000000, // ₹8,40,000
          total_realized_collections_paise: 65000000, // ₹6,50,000
          commission_earned_paise: 1680000, // ₹16,800
          target_achievement_pct: 84.0,
          is_active: true,
        },
        {
          salesman_id: 'sm-2',
          salesman_code: 'SM-02',
          salesman_name: 'Amit Patel',
          territory: 'Route B - Industrial Area',
          phone: '+91 98211 44556',
          commission_type: 'ON_COLLECTIONS',
          commission_rate_percent: 3.0,
          monthly_target_paise: 150000000, // ₹15,00,000
          total_invoiced_sales_paise: 162000000, // ₹16,20,000
          total_realized_collections_paise: 140000000, // ₹14,00,000
          commission_earned_paise: 4200000, // ₹42,000
          target_achievement_pct: 100.0,
          is_active: true,
        },
        {
          salesman_id: 'sm-3',
          salesman_code: 'SM-03',
          salesman_name: 'Vikas Kumar',
          territory: 'Route C - Suburbs & Highway',
          phone: '+91 98990 77889',
          commission_type: 'ON_SALES',
          commission_rate_percent: 2.5,
          monthly_target_paise: 80000000, // ₹8,00,000
          total_invoiced_sales_paise: 52000000, // ₹5,20,000
          total_realized_collections_paise: 41000000, // ₹4,10,000
          commission_earned_paise: 1300000, // ₹13,000
          target_achievement_pct: 65.0,
          is_active: true,
        },
      ]);
    } catch (err) {
      console.error('Error fetching salesmen:', err);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    fetchSalesmen();
  }, []);

  const handleCreateSalesman = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newName.trim() || !newCode.trim()) {
      setFlashMessage('Please enter salesman name and code.');
      setTimeout(() => setFlashMessage(null), 3500);
      return;
    }

    setSubmitting(true);
    try {
      const targetPaise = toPaise(parseFloat(newTargetRupees) || 0);
      const commPct = parseFloat(newCommPct) || 0;

      if (isSupabaseConfigured()) {
        const { error } = await supabase.from('salesmen').insert({
          store_id: INITIAL_MOCK_STORE.id,
          code: newCode.trim().toUpperCase(),
          name: newName.trim(),
          phone: newPhone.trim() || null,
          email: newEmail.trim() || null,
          territory: newTerritory.trim() || 'General Territory',
          commission_rate_percent: commPct,
          commission_type: newCommType,
          monthly_target_paise: targetPaise,
          is_active: true,
        });

        if (error) throw error;
      }

      setFlashMessage(`✓ Sales Representative "${newName}" created successfully!`);
      setShowAddModal(false);
      setNewCode('');
      setNewName('');
      setNewPhone('');
      setNewEmail('');
      setNewTerritory('');
      await fetchSalesmen();
      setTimeout(() => setFlashMessage(null), 4000);
    } catch (err: any) {
      setFlashMessage(`Error creating salesman: ${err?.message || 'Database error'}`);
      setTimeout(() => setFlashMessage(null), 4000);
    } finally {
      setSubmitting(false);
    }
  };

  // Aggregated KPIs
  const totalSalesmen = salesmen.length;
  const totalTargetPaise = salesmen.reduce((acc, s) => acc + s.monthly_target_paise, 0);
  const totalInvoicedPaise = salesmen.reduce((acc, s) => acc + s.total_invoiced_sales_paise, 0);
  const totalCollectionsPaise = salesmen.reduce((acc, s) => acc + s.total_realized_collections_paise, 0);
  const totalCommissionsPaise = salesmen.reduce((acc, s) => acc + s.commission_earned_paise, 0);

  // Filtered List
  const territories = Array.from(new Set(salesmen.map((s) => s.territory).filter(Boolean)));
  const filteredSalesmen = salesmen.filter((s) => {
    const matchesTerritory = territoryFilter === 'ALL' || s.territory === territoryFilter;
    const q = search.toLowerCase();
    const matchesSearch =
      !search ||
      s.salesman_name.toLowerCase().includes(q) ||
      s.salesman_code.toLowerCase().includes(q) ||
      s.territory.toLowerCase().includes(q);
    return matchesTerritory && matchesSearch;
  });

  return (
    <div className="flex-1 flex flex-col bg-slate-50 text-slate-800 text-xs overflow-hidden">
      {/* Flash Alert */}
      {flashMessage && (
        <div className="bg-emerald-600 text-white px-4 py-2 font-bold flex items-center justify-between select-none shadow-sm">
          <span>{flashMessage}</span>
          <button onClick={() => setFlashMessage(null)} className="text-white hover:text-emerald-200">
            &times;
          </button>
        </div>
      )}

      {/* Top Header Bar */}
      <div className="bg-white border-b border-slate-200 px-6 py-3.5 flex items-center justify-between shadow-flat-sm">
        <div>
          <h1 className="text-base font-bold text-slate-900 flex items-center space-x-2">
            <Award className="w-5 h-5 text-blue-600" />
            <span>Field Sales & Staff Commission Suite</span>
          </h1>
          <p className="text-slate-500 text-[11px] mt-0.5">
            Real-time tracking of route sales, collection targets, and automated commission payouts.
          </p>
        </div>

        <div className="flex items-center space-x-2.5">
          <button
            onClick={fetchSalesmen}
            className="flex items-center space-x-1 px-3 py-1.5 border border-slate-300 rounded font-semibold text-slate-700 hover:bg-slate-50 transition-colors"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
            <span>Refresh</span>
          </button>
          <button
            onClick={() => {
              setNewCode(`SM-${String(salesmen.length + 1).padStart(2, '0')}`);
              setShowAddModal(true);
            }}
            className="flex items-center space-x-1 px-3.5 py-1.5 bg-blue-600 hover:bg-blue-700 text-white rounded font-bold shadow-flat transition-colors"
          >
            <Plus className="w-4 h-4" />
            <span>+ Add Sales Rep</span>
          </button>
        </div>
      </div>

      {/* KPI Cards Row */}
      <div className="px-6 py-3.5 grid grid-cols-2 md:grid-cols-5 gap-3 border-b border-slate-200 bg-white">
        <div className="bg-slate-50 border border-slate-200 rounded p-2.5">
          <div className="flex items-center justify-between text-slate-500 font-bold text-[10px] uppercase">
            <span>Active Reps</span>
            <Users className="w-3.5 h-3.5 text-blue-600" />
          </div>
          <div className="mt-1 font-mono font-bold text-slate-900 text-lg">
            {totalSalesmen}
          </div>
        </div>

        <div className="bg-slate-50 border border-slate-200 rounded p-2.5">
          <div className="flex items-center justify-between text-slate-500 font-bold text-[10px] uppercase">
            <span>Monthly Target</span>
            <Target className="w-3.5 h-3.5 text-purple-600" />
          </div>
          <div className="mt-1 font-mono font-bold text-purple-700 text-base">
            {formatINR(totalTargetPaise)}
          </div>
        </div>

        <div className="bg-blue-50/70 border border-blue-200 rounded p-2.5">
          <div className="flex items-center justify-between text-blue-800 font-bold text-[10px] uppercase">
            <span>Invoiced Sales</span>
            <TrendingUp className="w-3.5 h-3.5 text-blue-600" />
          </div>
          <div className="mt-1 font-mono font-bold text-blue-900 text-base">
            {formatINR(totalInvoicedPaise)}
          </div>
        </div>

        <div className="bg-emerald-50/70 border border-emerald-200 rounded p-2.5">
          <div className="flex items-center justify-between text-emerald-800 font-bold text-[10px] uppercase">
            <span>Realized Collections</span>
            <CheckCircle className="w-3.5 h-3.5 text-emerald-600" />
          </div>
          <div className="mt-1 font-mono font-bold text-emerald-900 text-base">
            {formatINR(totalCollectionsPaise)}
          </div>
        </div>

        <div className="bg-amber-50/70 border border-amber-200 rounded p-2.5">
          <div className="flex items-center justify-between text-amber-800 font-bold text-[10px] uppercase">
            <span>Commission Payable</span>
            <DollarSign className="w-3.5 h-3.5 text-amber-600" />
          </div>
          <div className="mt-1 font-mono font-bold text-amber-900 text-base">
            {formatINR(totalCommissionsPaise)}
          </div>
        </div>
      </div>

      {/* Filter and Search Bar */}
      <div className="px-6 py-2.5 bg-slate-100/70 border-b border-slate-200 flex items-center justify-between gap-3">
        <div className="relative flex-1 max-w-sm">
          <Search className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 top-2" />
          <input
            type="text"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search representative by name, code or territory..."
            className="w-full pl-8 pr-3 py-1 bg-white border border-slate-300 rounded text-xs focus:border-blue-600 focus:outline-none"
          />
        </div>

        <div className="flex items-center space-x-2">
          <span className="text-[11px] font-bold text-slate-600">Territory:</span>
          <select
            value={territoryFilter}
            onChange={(e) => setTerritoryFilter(e.target.value)}
            className="bg-white border border-slate-300 px-2.5 py-1 rounded text-xs font-semibold focus:border-blue-600 focus:outline-none"
          >
            <option value="ALL">All Territories</option>
            {territories.map((t) => (
              <option key={t} value={t}>
                {t}
              </option>
            ))}
          </select>
        </div>
      </div>

      {/* Salesmen Grid Table */}
      <div className="flex-1 overflow-auto px-6 py-4">
        <div className="bg-white border border-slate-300 rounded-lg overflow-hidden shadow-flat-sm">
          <table className="w-full text-left border-collapse text-xs">
            <thead className="bg-slate-100 border-b border-slate-300 text-slate-700 font-bold uppercase text-[10px] tracking-wider select-none">
              <tr>
                <th className="py-2.5 px-3 w-16 text-center">Code</th>
                <th className="py-2.5 px-4">Sales Representative</th>
                <th className="py-2.5 px-3">Route / Territory</th>
                <th className="py-2.5 px-3 text-right">Monthly Target</th>
                <th className="py-2.5 px-3 text-right">Invoiced Sales</th>
                <th className="py-2.5 px-4 w-36 text-center">Target %</th>
                <th className="py-2.5 px-3 text-right">Collections</th>
                <th className="py-2.5 px-3 text-center">Comm. Model</th>
                <th className="py-2.5 px-4 text-right bg-amber-50/70 border-l border-amber-200">Commission</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-200">
              {filteredSalesmen.map((rep) => (
                <tr key={rep.salesman_id} className="hover:bg-slate-50 transition-colors">
                  <td className="py-3 px-3 text-center font-mono font-bold text-blue-700">
                    {rep.salesman_code}
                  </td>
                  <td className="py-3 px-4">
                    <div className="font-bold text-slate-900">{rep.salesman_name}</div>
                    {rep.phone && (
                      <div className="text-[10px] text-slate-500 flex items-center space-x-1 mt-0.5">
                        <Phone className="w-2.5 h-2.5" />
                        <span>{rep.phone}</span>
                      </div>
                    )}
                  </td>
                  <td className="py-3 px-3">
                    <span className="inline-flex items-center space-x-1 bg-slate-100 text-slate-700 px-2 py-0.5 rounded text-[11px] font-medium">
                      <MapPin className="w-2.5 h-2.5 text-slate-500" />
                      <span>{rep.territory}</span>
                    </span>
                  </td>
                  <td className="py-3 px-3 text-right font-mono font-semibold text-slate-700">
                    {formatINR(rep.monthly_target_paise)}
                  </td>
                  <td className="py-3 px-3 text-right font-mono font-bold text-blue-800">
                    {formatINR(rep.total_invoiced_sales_paise)}
                  </td>
                  <td className="py-3 px-4">
                    <div className="flex items-center space-x-2">
                      <div className="flex-1 bg-slate-200 rounded-full h-2 overflow-hidden">
                        <div
                          className={`h-full rounded-full ${
                            rep.target_achievement_pct >= 100
                              ? 'bg-emerald-500'
                              : rep.target_achievement_pct >= 70
                              ? 'bg-blue-600'
                              : 'bg-amber-500'
                          }`}
                          style={{ width: `${Math.min(100, rep.target_achievement_pct)}%` }}
                        />
                      </div>
                      <span className="font-mono font-bold text-[11px] w-9 text-right text-slate-800">
                        {rep.target_achievement_pct}%
                      </span>
                    </div>
                  </td>
                  <td className="py-3 px-3 text-right font-mono font-bold text-emerald-800">
                    {formatINR(rep.total_realized_collections_paise)}
                  </td>
                  <td className="py-3 px-3 text-center">
                    <span className="inline-block bg-purple-50 text-purple-700 border border-purple-200 px-1.5 py-0.5 rounded text-[10px] font-bold">
                      {rep.commission_rate_percent}% {rep.commission_type === 'ON_SALES' ? 'Sales' : 'Collections'}
                    </span>
                  </td>
                  <td className="py-3 px-4 text-right font-mono font-bold text-amber-900 bg-amber-50/50 border-l border-amber-200 text-[13px]">
                    {formatINR(rep.commission_earned_paise)}
                  </td>
                </tr>
              ))}

              {filteredSalesmen.length === 0 && (
                <tr>
                  <td colSpan={9} className="py-10 text-center text-slate-500">
                    No sales representatives found matching your criteria.
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </div>

      {/* MODAL: Add Sales Representative */}
      {showAddModal && (
        <div className="fixed inset-0 bg-slate-900/60 backdrop-blur-sm z-50 flex items-center justify-center p-4">
          <div className="bg-white rounded-lg border border-slate-300 shadow-2xl w-full max-w-lg overflow-hidden">
            <div className="bg-slate-900 text-white px-5 py-3 flex items-center justify-between">
              <div className="flex items-center space-x-2">
                <Award className="w-5 h-5 text-amber-400" />
                <h3 className="font-bold text-sm">Add Sales Representative</h3>
              </div>
              <button
                onClick={() => setShowAddModal(false)}
                className="text-slate-400 hover:text-white transition-colors"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <form onSubmit={handleCreateSalesman} className="p-5 space-y-4">
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-[11px] font-bold text-slate-700 mb-1">
                    Rep Code <span className="text-red-500">*</span>
                  </label>
                  <input
                    type="text"
                    required
                    value={newCode}
                    onChange={(e) => setNewCode(e.target.value.toUpperCase())}
                    placeholder="e.g. SM-04"
                    className="w-full px-3 py-1.5 bg-slate-50 border border-slate-300 rounded font-mono font-bold text-xs focus:border-blue-600 focus:outline-none"
                  />
                </div>

                <div>
                  <label className="block text-[11px] font-bold text-slate-700 mb-1">
                    Full Name <span className="text-red-500">*</span>
                  </label>
                  <input
                    type="text"
                    required
                    value={newName}
                    onChange={(e) => setNewName(e.target.value)}
                    placeholder="Representative Name"
                    className="w-full px-3 py-1.5 bg-slate-50 border border-slate-300 rounded font-semibold text-xs focus:border-blue-600 focus:outline-none"
                  />
                </div>
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-[11px] font-bold text-slate-700 mb-1">Phone Number</label>
                  <input
                    type="text"
                    value={newPhone}
                    onChange={(e) => setNewPhone(e.target.value)}
                    placeholder="+91 98..."
                    className="w-full px-3 py-1.5 bg-slate-50 border border-slate-300 rounded text-xs focus:border-blue-600 focus:outline-none"
                  />
                </div>

                <div>
                  <label className="block text-[11px] font-bold text-slate-700 mb-1">Assigned Route / Territory</label>
                  <input
                    type="text"
                    value={newTerritory}
                    onChange={(e) => setNewTerritory(e.target.value)}
                    placeholder="e.g. Route A - North Market"
                    className="w-full px-3 py-1.5 bg-slate-50 border border-slate-300 rounded text-xs focus:border-blue-600 focus:outline-none"
                  />
                </div>
              </div>

              <div className="bg-slate-50 p-3 rounded border border-slate-200 space-y-3">
                <span className="text-[11px] font-bold text-slate-700 block uppercase tracking-wider">
                  Target & Commission Policy
                </span>

                <div className="grid grid-cols-3 gap-2.5">
                  <div>
                    <label className="block text-[10px] font-bold text-slate-600 mb-1">Monthly Target (₹)</label>
                    <input
                      type="number"
                      step="any"
                      required
                      value={newTargetRupees}
                      onChange={(e) => setNewTargetRupees(e.target.value)}
                      className="w-full px-2.5 py-1 bg-white border border-slate-300 rounded font-mono font-bold text-xs text-right focus:border-blue-600 focus:outline-none"
                    />
                  </div>

                  <div>
                    <label className="block text-[10px] font-bold text-slate-600 mb-1">Commission %</label>
                    <input
                      type="number"
                      step="0.1"
                      required
                      value={newCommPct}
                      onChange={(e) => setNewCommPct(e.target.value)}
                      className="w-full px-2.5 py-1 bg-white border border-slate-300 rounded font-mono font-bold text-xs text-right focus:border-blue-600 focus:outline-none"
                    />
                  </div>

                  <div>
                    <label className="block text-[10px] font-bold text-slate-600 mb-1">Calculation Basis</label>
                    <select
                      value={newCommType}
                      onChange={(e) => setNewCommType(e.target.value as any)}
                      className="w-full px-2 py-1 bg-white border border-slate-300 rounded text-xs font-semibold focus:border-blue-600 focus:outline-none"
                    >
                      <option value="ON_SALES">% Invoiced Sales</option>
                      <option value="ON_COLLECTIONS">% Realized Cash</option>
                    </select>
                  </div>
                </div>
              </div>

              <div className="flex items-center justify-end space-x-2 pt-2 border-t border-slate-200">
                <button
                  type="button"
                  onClick={() => setShowAddModal(false)}
                  className="px-4 py-1.5 border border-slate-300 rounded font-semibold text-slate-700 hover:bg-slate-100"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={submitting}
                  className="px-4 py-1.5 bg-blue-600 hover:bg-blue-700 text-white rounded font-bold transition-colors disabled:opacity-50"
                >
                  {submitting ? 'Saving...' : 'Create Representative'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
