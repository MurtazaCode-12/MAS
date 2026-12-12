'use client';

import { ModuleErrorBoundary } from '@/components/ModuleErrorBoundary';
import React, { useState, useEffect } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { syncAccountingState } from '@/lib/sync-accounting-state';
import { useTenantConfig } from '@/context/TenantConfigContext';
import { 
  CreditCard, 
  Plus, 
  Search, 
  Calendar, 
  Clock, 
  CheckCircle2, 
  AlertTriangle, 
  XCircle, 
  Building2, 
  ArrowUpRight, 
  User, 
  DollarSign, 
  Filter, 
  X,
  AlertCircle
} from 'lucide-react';
import { supabase, isSupabaseConfigured } from '@/lib/supabase';
import { getCachedParties, CachedParty } from '@/lib/offline-store';
import { INITIAL_MOCK_STORE } from '@/lib/mock-data';
import { formatINR, toPaise, toRupees } from '@/lib/money';

export interface PdcRecord {
  id: string;
  party_id: string;
  party_name: string;
  cheque_number: string;
  bank_name: string;
  branch_name?: string;
  received_date: string;
  maturity_date: string;
  amount_paise: number;
  status: 'PENDING' | 'DEPOSITED' | 'CLEARED' | 'BOUNCED' | 'CANCELLED';
  deposit_date?: string;
  clearance_date?: string;
  bounce_date?: string;
  bounce_reason?: string;
  bounce_charges_paise: number;
  notes?: string;
}

function PdcRegisterPageContent() {
  const queryClient = useQueryClient();
  const { activeStore } = useTenantConfig();
  const activeStoreId = activeStore?.id || INITIAL_MOCK_STORE.id;
  const [pdcs, setPdcs] = useState<PdcRecord[]>([]);
  const [parties, setParties] = useState<CachedParty[]>([]);
  const [activeFilter, setActiveFilter] = useState<'ALL' | 'ALERT_3DAYS' | 'DUE_TODAY' | 'OVERDUE' | 'DEPOSITED' | 'CLEARED' | 'BOUNCED'>('ALL');
  const [searchQuery, setSearchQuery] = useState('');
  const [isLoading, setIsLoading] = useState(false);
  const [flashMessage, setFlashMessage] = useState<string | null>(null);

  // New Cheque Modal State
  const [showNewChequeModal, setShowNewChequeModal] = useState(false);
  const [newPartyId, setNewPartyId] = useState('');
  const [newChequeNumber, setNewChequeNumber] = useState('');
  const [newBankName, setNewBankName] = useState('');
  const [newBranchName, setNewBranchName] = useState('');
  const [newMaturityDate, setNewMaturityDate] = useState('');
  const [newAmountRupees, setNewAmountRupees] = useState('');
  const [newNotes, setNewNotes] = useState('');

  // Bounce Modal State
  const [bouncePdc, setBouncePdc] = useState<PdcRecord | null>(null);
  const [bouncePenaltyRupees, setBouncePenaltyRupees] = useState('500');
  const [bounceReason, setBounceReason] = useState('Insufficient Funds / Signature Mismatch');

  useEffect(() => {
    async function loadData() {
      setIsLoading(true);
      try {
        await import('@/lib/offline-store').then((m) => m.syncMasterDataFromSupabase());
        const cachedParties = await getCachedParties();
        setParties(cachedParties);
        if (cachedParties.length > 0 && !newPartyId) {
          setNewPartyId(cachedParties[0].id);
        }

        if (isSupabaseConfigured() && supabase) {
          const { data, error } = await supabase
            .from('pdc_register')
            .select(`
              id, party_id, cheque_number, bank_name, branch_name, received_date, maturity_date,
              amount_paise, status, deposit_date, clearance_date, bounce_date, bounce_reason,
              bounce_charges_paise, notes, parties(name)
            `)
            .order('maturity_date', { ascending: true });

          if (!error && data && data.length > 0) {
            const mapped: PdcRecord[] = data.map((d: any) => ({
              id: d.id,
              party_id: d.party_id,
              party_name: d.parties?.name || 'Customer',
              cheque_number: d.cheque_number,
              bank_name: d.bank_name,
              branch_name: d.branch_name,
              received_date: d.received_date,
              maturity_date: d.maturity_date,
              amount_paise: Number(d.amount_paise),
              status: d.status,
              deposit_date: d.deposit_date,
              clearance_date: d.clearance_date,
              bounce_date: d.bounce_date,
              bounce_reason: d.bounce_reason,
              bounce_charges_paise: Number(d.bounce_charges_paise || 0),
              notes: d.notes,
            }));
            setPdcs(mapped);
          }
        }
      } catch (err) {
        console.warn('Error loading PDC data:', err);
      } finally {
        setIsLoading(false);
      }
    }
    loadData();
  }, []);

  const todayStr = new Date().toISOString().split('T')[0];
  const in3DaysStr = new Date(Date.now() + 3 * 24 * 60 * 60 * 1000).toISOString().split('T')[0];

  // Action: Deposit Cheque
  const handleDeposit = async (pdc: PdcRecord) => {
    try {
      if (isSupabaseConfigured() && supabase) {
        const { error } = await supabase.rpc('process_pdc_atomic', {
          p_store_id: activeStoreId,
          p_pdc_id: pdc.id,
          p_action: 'DEPOSIT',
          p_params: { deposit_date: todayStr },
        });
        if (error) throw error;
      }

      setPdcs((prev) =>
        prev.map((p) =>
          p.id === pdc.id ? { ...p, status: 'DEPOSITED', deposit_date: todayStr } : p
        )
      );
      await syncAccountingState(queryClient, activeStoreId, {
        partyId: pdc.party_id,
        scope: 'PDC_DEPOSITED',
      });
      setFlashMessage(`✓ Cheque #${pdc.cheque_number} marked as DEPOSITED in bank clearing.`);
      setTimeout(() => setFlashMessage(null), 3500);
    } catch (err: any) {
      setFlashMessage(`Deposit failed: ${err.message}`);
      setTimeout(() => setFlashMessage(null), 4000);
    }
  };

  // Action: Clear Cheque
  const handleClear = async (pdc: PdcRecord) => {
    try {
      if (isSupabaseConfigured() && supabase) {
        const { error } = await supabase.rpc('process_pdc_atomic', {
          p_store_id: activeStoreId,
          p_pdc_id: pdc.id,
          p_action: 'CLEAR',
          p_params: { clearance_date: todayStr },
        });
        if (error) throw error;
      }

      setPdcs((prev) =>
        prev.map((p) =>
          p.id === pdc.id ? { ...p, status: 'CLEARED', clearance_date: todayStr } : p
        )
      );
      await syncAccountingState(queryClient, activeStoreId, {
        partyId: pdc.party_id,
        scope: 'PDC_CLEARED',
      });
      setFlashMessage(`✓ Cheque #${pdc.cheque_number} CLEARED! Ledger credited & bills settled.`);
      setTimeout(() => setFlashMessage(null), 4000);
    } catch (err: any) {
      setFlashMessage(`Clearance failed: ${err.message}`);
      setTimeout(() => setFlashMessage(null), 4000);
    }
  };

  // Action: Confirm Cheque Bounce
  const handleConfirmBounce = async () => {
    if (!bouncePdc) return;
    const penaltyPaise = toPaise(bouncePenaltyRupees);

    try {
      if (isSupabaseConfigured() && supabase) {
        const { error } = await supabase.rpc('process_pdc_atomic', {
          p_store_id: activeStoreId,
          p_pdc_id: bouncePdc.id,
          p_action: 'BOUNCE',
          p_params: {
            bounce_date: todayStr,
            bounce_reason: bounceReason,
            bounce_charges_paise: penaltyPaise,
          },
        });
        if (error) throw error;
      }

      setPdcs((prev) =>
        prev.map((p) =>
          p.id === bouncePdc.id
            ? {
                ...p,
                status: 'BOUNCED',
                bounce_date: todayStr,
                bounce_reason: bounceReason,
                bounce_charges_paise: penaltyPaise,
              }
            : p
        )
      );
      await syncAccountingState(queryClient, activeStoreId, {
        partyId: bouncePdc.party_id,
        scope: 'PDC_BOUNCED',
      });

      setFlashMessage(`⛔ Cheque #${bouncePdc.cheque_number} marked BOUNCED! Penalty fee debited.`);
      setBouncePdc(null);
      setTimeout(() => setFlashMessage(null), 4000);
    } catch (err: any) {
      setFlashMessage(`Bounce failed: ${err.message}`);
      setTimeout(() => setFlashMessage(null), 4000);
    }
  };

  // Action: Log New PDC
  const handleCreateCheque = async () => {
    const amtPaise = toPaise(newAmountRupees);
    if (!newPartyId || !newChequeNumber || amtPaise <= 0 || !newMaturityDate) {
      setFlashMessage('Please fill customer, cheque number, valid amount, and maturity date.');
      setTimeout(() => setFlashMessage(null), 4000);
      return;
    }

    const party = parties.find((p) => p.id === newPartyId);
    const newRecord: PdcRecord = {
      id: `pdc-${Date.now()}`,
      party_id: newPartyId,
      party_name: party?.name || 'Customer',
      cheque_number: newChequeNumber,
      bank_name: newBankName || 'Bank',
      branch_name: newBranchName,
      received_date: todayStr,
      maturity_date: newMaturityDate,
      amount_paise: amtPaise,
      status: 'PENDING',
      bounce_charges_paise: 0,
      notes: newNotes,
    };

    try {
      if (isSupabaseConfigured() && supabase) {
        const { data, error } = await supabase
          .from('pdc_register')
          .insert({
            store_id: INITIAL_MOCK_STORE.id,
            party_id: newPartyId,
            cheque_number: newChequeNumber,
            bank_name: newBankName,
            branch_name: newBranchName,
            received_date: todayStr,
            maturity_date: newMaturityDate,
            amount_paise: amtPaise,
            status: 'PENDING',
            notes: newNotes,
          })
          .select('id')
          .single();

        if (error) throw error;
        if (data) newRecord.id = data.id;
      }

      setPdcs((prev) => [newRecord, ...prev]);
      setShowNewChequeModal(false);
      setNewChequeNumber('');
      setNewAmountRupees('');
      setNewBankName('');
      setNewBranchName('');
      setNewMaturityDate('');
      setNewNotes('');

      setFlashMessage(`✓ Post-dated cheque #${newRecord.cheque_number} logged in register!`);
      setTimeout(() => setFlashMessage(null), 3500);
    } catch (err: any) {
      setFlashMessage(`Failed to save cheque: ${err.message}`);
      setTimeout(() => setFlashMessage(null), 4000);
    }
  };

  // Filter calculation
  const filteredPdcs = pdcs.filter((p) => {
    // Text search
    if (searchQuery) {
      const q = searchQuery.toLowerCase();
      const match =
        p.cheque_number.toLowerCase().includes(q) ||
        p.party_name.toLowerCase().includes(q) ||
        p.bank_name.toLowerCase().includes(q);
      if (!match) return false;
    }

    // Status / Maturity filter
    if (activeFilter === 'ALERT_3DAYS') {
      return p.status === 'PENDING' && p.maturity_date >= todayStr && p.maturity_date <= in3DaysStr;
    } else if (activeFilter === 'DUE_TODAY') {
      return (p.status === 'PENDING' || p.status === 'DEPOSITED') && p.maturity_date === todayStr;
    } else if (activeFilter === 'OVERDUE') {
      return p.status === 'PENDING' && p.maturity_date < todayStr;
    } else if (activeFilter === 'DEPOSITED') {
      return p.status === 'DEPOSITED';
    } else if (activeFilter === 'CLEARED') {
      return p.status === 'CLEARED';
    } else if (activeFilter === 'BOUNCED') {
      return p.status === 'BOUNCED';
    }
    return true;
  });

  // KPI Metrics
  const pendingAmount = pdcs.filter((p) => p.status === 'PENDING').reduce((acc, p) => acc + p.amount_paise, 0);
  const alertCount = pdcs.filter((p) => p.status === 'PENDING' && p.maturity_date <= in3DaysStr).length;
  const inClearingAmount = pdcs.filter((p) => p.status === 'DEPOSITED').reduce((acc, p) => acc + p.amount_paise, 0);
  const bouncedCount = pdcs.filter((p) => p.status === 'BOUNCED').length;

  return (
    <div className="flex-1 bg-slate-50 p-6 flex flex-col overflow-y-auto text-xs">
      {/* Flash Message */}
      {flashMessage && (
        <div className="mb-4 bg-emerald-100 border border-emerald-300 text-emerald-900 px-4 py-2 rounded-lg font-semibold shadow-sm">
          {flashMessage}
        </div>
      )}

      {/* Header */}
      <div className="bg-white border border-slate-300 rounded-lg p-4 mb-4 shadow-flat-sm flex flex-wrap justify-between items-center gap-4 select-none">
        <div>
          <div className="flex items-center space-x-2">
            <CreditCard className="w-5 h-5 text-blue-600" />
            <h1 className="text-base font-bold text-slate-900">Post-Dated Cheque (PDC) Register</h1>
          </div>
          <p className="text-slate-500 mt-1">
            Track future-maturity cheques, automate bank deposits, handle dishonors with automatic penalty charges.
          </p>
        </div>

        <button
          onClick={() => setShowNewChequeModal(true)}
          className="bg-blue-600 hover:bg-blue-700 text-white font-bold px-4 py-2 rounded-lg flex items-center space-x-1.5 shadow-sm transition-all cursor-pointer"
        >
          <Plus className="w-4 h-4" />
          <span>+ Log Received Cheque</span>
        </button>
      </div>

      {/* 4 Financial & Alert KPI Cards */}
      <div className="grid grid-cols-1 sm:grid-cols-4 gap-4 mb-4 select-none">
        <div className="bg-white border border-slate-300 p-4 rounded-lg shadow-flat-sm">
          <span className="text-[10px] text-slate-500 uppercase font-semibold">Pending Cheques in Locker</span>
          <div className="font-mono font-bold text-lg text-slate-900 mt-1">{formatINR(pendingAmount)}</div>
          <div className="text-[11px] text-slate-500 mt-1">
            {pdcs.filter((p) => p.status === 'PENDING').length} Un-deposited Cheques
          </div>
        </div>

        <div className="bg-white border border-amber-300 p-4 rounded-lg shadow-flat-sm bg-amber-50/40">
          <span className="text-[10px] text-amber-800 uppercase font-bold flex items-center space-x-1">
            <Clock className="w-3.5 h-3.5 text-amber-600" />
            <span>Maturing Within 3 Days</span>
          </span>
          <div className="font-mono font-bold text-lg text-amber-900 mt-1">{alertCount} Cheques Due</div>
          <div className="text-[11px] text-amber-700 mt-1">Prepare deposit slips today</div>
        </div>

        <div className="bg-white border border-blue-200 p-4 rounded-lg shadow-flat-sm bg-blue-50/40">
          <span className="text-[10px] text-blue-800 uppercase font-semibold">In Bank Clearing</span>
          <div className="font-mono font-bold text-lg text-blue-800 mt-1">{formatINR(inClearingAmount)}</div>
          <div className="text-[11px] text-slate-500 mt-1">Awaiting bank realization</div>
        </div>

        <div className="bg-white border border-red-200 p-4 rounded-lg shadow-flat-sm bg-red-50/40">
          <span className="text-[10px] text-red-800 uppercase font-semibold">Dishonored / Bounced</span>
          <div className="font-mono font-bold text-lg text-red-700 mt-1">{bouncedCount} Cheques</div>
          <div className="text-[11px] text-red-600 mt-1">Penalties debited to ledgers</div>
        </div>
      </div>

      {/* Filter Tabs & Search Bar */}
      <div className="bg-white border border-slate-300 rounded-t-lg p-3 border-b-0 flex flex-wrap justify-between items-center gap-3 select-none">
        {/* Filter Pills */}
        <div className="flex flex-wrap gap-1.5">
          <button
            onClick={() => setActiveFilter('ALL')}
            className={`px-3 py-1 rounded font-semibold text-xs transition-colors ${
              activeFilter === 'ALL' ? 'bg-slate-800 text-white' : 'bg-slate-100 text-slate-700 hover:bg-slate-200'
            }`}
          >
            All Cheques ({pdcs.length})
          </button>
          <button
            onClick={() => setActiveFilter('ALERT_3DAYS')}
            className={`px-3 py-1 rounded font-semibold text-xs transition-colors ${
              activeFilter === 'ALERT_3DAYS' ? 'bg-amber-600 text-white' : 'bg-amber-100 text-amber-900 hover:bg-amber-200'
            }`}
          >
            ⏰ Due in 3 Days ({alertCount})
          </button>
          <button
            onClick={() => setActiveFilter('DEPOSITED')}
            className={`px-3 py-1 rounded font-semibold text-xs transition-colors ${
              activeFilter === 'DEPOSITED' ? 'bg-blue-600 text-white' : 'bg-slate-100 text-slate-700 hover:bg-slate-200'
            }`}
          >
            In Bank Clearing
          </button>
          <button
            onClick={() => setActiveFilter('CLEARED')}
            className={`px-3 py-1 rounded font-semibold text-xs transition-colors ${
              activeFilter === 'CLEARED' ? 'bg-emerald-600 text-white' : 'bg-slate-100 text-slate-700 hover:bg-slate-200'
            }`}
          >
            Cleared
          </button>
          <button
            onClick={() => setActiveFilter('BOUNCED')}
            className={`px-3 py-1 rounded font-semibold text-xs transition-colors ${
              activeFilter === 'BOUNCED' ? 'bg-red-600 text-white' : 'bg-slate-100 text-slate-700 hover:bg-slate-200'
            }`}
          >
            Bounced ({bouncedCount})
          </button>
        </div>

        {/* Search Input */}
        <div className="relative">
          <Search className="absolute left-2.5 top-2 w-3.5 h-3.5 text-slate-400" />
          <input
            type="text"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder="Search cheque#, customer, bank..."
            className="pl-8 pr-3 py-1 bg-slate-50 border border-slate-300 rounded text-xs w-60 focus:bg-white focus:border-blue-600"
          />
        </div>
      </div>

      {/* PDC Table */}
      <div className="bg-white border border-slate-300 rounded-b-lg overflow-hidden shadow-flat-sm">
        <table className="w-full border-collapse text-left">
          <thead className="bg-slate-100 border-b border-slate-300 text-slate-700 text-[11px] font-semibold select-none">
            <tr>
              <th className="py-2.5 px-4 w-32">Cheque No.</th>
              <th className="py-2.5 px-4">Customer Name</th>
              <th className="py-2.5 px-4">Bank & Branch</th>
              <th className="py-2.5 px-3 w-28">Maturity Date</th>
              <th className="py-2.5 px-4 text-right w-36">Amount (₹)</th>
              <th className="py-2.5 px-3 text-center w-28">Status</th>
              <th className="py-2.5 px-4 text-center w-48">Actions</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100 text-xs">
            {filteredPdcs.length === 0 ? (
              <tr>
                <td colSpan={7} className="py-12 text-center text-slate-400">
                  No post-dated cheques match the active filter.
                </td>
              </tr>
            ) : (
              filteredPdcs.map((pdc) => {
                const isDueSoon = pdc.status === 'PENDING' && pdc.maturity_date <= in3DaysStr;
                return (
                  <tr key={pdc.id} className={`hover:bg-slate-50 transition-colors ${isDueSoon ? 'bg-amber-50/30' : ''}`}>
                    <td className="py-2.5 px-4 font-mono font-bold text-slate-900">
                      {pdc.cheque_number}
                    </td>
                    <td className="py-2.5 px-4 font-medium text-slate-900">
                      <div>{pdc.party_name}</div>
                      {pdc.notes && <div className="text-[10px] text-slate-400 italic">{pdc.notes}</div>}
                    </td>
                    <td className="py-2.5 px-4 text-slate-700">
                      <div className="font-semibold">{pdc.bank_name}</div>
                      {pdc.branch_name && <div className="text-[10px] text-slate-500">{pdc.branch_name}</div>}
                    </td>
                    <td className="py-2.5 px-3 font-mono font-semibold">
                      <span className={isDueSoon ? 'text-amber-800 bg-amber-100 px-1 py-0.5 rounded' : 'text-slate-700'}>
                        {pdc.maturity_date}
                      </span>
                    </td>
                    <td className="py-2.5 px-4 text-right font-mono font-bold text-slate-900 text-sm">
                      {formatINR(pdc.amount_paise)}
                    </td>
                    <td className="py-2.5 px-3 text-center">
                      <span
                        className={`px-2 py-0.5 rounded text-[10px] font-bold ${
                          pdc.status === 'PENDING'
                            ? 'bg-amber-100 text-amber-800'
                            : pdc.status === 'DEPOSITED'
                            ? 'bg-blue-100 text-blue-800'
                            : pdc.status === 'CLEARED'
                            ? 'bg-emerald-100 text-emerald-800'
                            : 'bg-red-100 text-red-800'
                        }`}
                      >
                        {pdc.status}
                      </span>
                    </td>
                    <td className="py-2.5 px-4 text-center">
                      <div className="flex items-center justify-center space-x-1.5">
                        {pdc.status === 'PENDING' && (
                          <button
                            onClick={() => handleDeposit(pdc)}
                            className="bg-blue-50 hover:bg-blue-100 text-blue-700 border border-blue-200 px-2 py-1 rounded text-[11px] font-semibold transition-colors"
                            title="Deposit cheque to bank"
                          >
                            Deposit
                          </button>
                        )}
                        {(pdc.status === 'PENDING' || pdc.status === 'DEPOSITED') && (
                          <button
                            onClick={() => handleClear(pdc)}
                            className="bg-emerald-50 hover:bg-emerald-100 text-emerald-700 border border-emerald-200 px-2 py-1 rounded text-[11px] font-semibold transition-colors"
                            title="Mark cleared & credit ledger"
                          >
                            Clear
                          </button>
                        )}
                        {(pdc.status === 'PENDING' || pdc.status === 'DEPOSITED') && (
                          <button
                            onClick={() => setBouncePdc(pdc)}
                            className="bg-red-50 hover:bg-red-100 text-red-700 border border-red-200 px-2 py-1 rounded text-[11px] font-semibold transition-colors"
                            title="Mark bounced and charge penalty fee"
                          >
                            Bounce
                          </button>
                        )}
                        {pdc.status === 'CLEARED' && (
                          <span className="text-[10px] text-emerald-700 font-medium">Realized in Bank</span>
                        )}
                        {pdc.status === 'BOUNCED' && (
                          <span className="text-[10px] text-red-700 font-medium">
                            Penalty: {formatINR(pdc.bounce_charges_paise)}
                          </span>
                        )}
                      </div>
                    </td>
                  </tr>
                );
              })
            )}
          </tbody>
        </table>
      </div>

      {/* MODAL 1: Log New Received Cheque */}
      {showNewChequeModal && (
        <div className="fixed inset-0 z-50 bg-slate-900/60 backdrop-blur-sm flex items-center justify-center p-4">
          <div className="bg-white rounded-xl shadow-2xl border border-slate-300 w-full max-w-lg overflow-hidden flex flex-col">
            <div className="bg-slate-900 text-white px-5 py-3.5 flex justify-between items-center select-none">
              <div className="flex items-center space-x-2">
                <CreditCard className="w-4 h-4 text-blue-400" />
                <h3 className="text-sm font-bold">Log Received Post-Dated Cheque</h3>
              </div>
              <button onClick={() => setShowNewChequeModal(false)} className="text-slate-400 hover:text-white">
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="p-5 space-y-3.5 text-xs">
              {/* Customer */}
              <div>
                <label className="block text-[11px] font-semibold text-slate-700 mb-1">Customer / Party *</label>
                <select
                  value={newPartyId}
                  onChange={(e) => setNewPartyId(e.target.value)}
                  className="w-full bg-slate-50 border border-slate-300 rounded px-2.5 py-1.5 font-semibold text-slate-800"
                >
                  {parties.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.name} {p.area_name ? `(${p.area_name})` : ''}
                    </option>
                  ))}
                </select>
              </div>

              {/* Cheque # & Amount */}
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-[11px] font-semibold text-slate-700 mb-1">Cheque Number *</label>
                  <input
                    type="text"
                    value={newChequeNumber}
                    onChange={(e) => setNewChequeNumber(e.target.value)}
                    placeholder="e.g. 004812"
                    className="w-full bg-slate-50 border border-slate-300 rounded px-2.5 py-1.5 font-mono font-bold text-xs"
                  />
                </div>
                <div>
                  <label className="block text-[11px] font-semibold text-slate-700 mb-1">Cheque Amount (₹) *</label>
                  <input
                    type="number"
                    min="1"
                    step="any"
                    value={newAmountRupees}
                    onChange={(e) => setNewAmountRupees(e.target.value)}
                    placeholder="0.00"
                    className="w-full bg-slate-50 border border-slate-300 rounded px-2.5 py-1.5 font-mono font-bold text-xs text-right"
                  />
                </div>
              </div>

              {/* Bank & Branch */}
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-[11px] font-semibold text-slate-700 mb-1">Bank Name *</label>
                  <input
                    type="text"
                    value={newBankName}
                    onChange={(e) => setNewBankName(e.target.value)}
                    placeholder="e.g. HDFC Bank, SBI..."
                    className="w-full bg-slate-50 border border-slate-300 rounded px-2.5 py-1.5 text-xs"
                  />
                </div>
                <div>
                  <label className="block text-[11px] font-semibold text-slate-700 mb-1">Branch Name</label>
                  <input
                    type="text"
                    value={newBranchName}
                    onChange={(e) => setNewBranchName(e.target.value)}
                    placeholder="e.g. Nehru Place"
                    className="w-full bg-slate-50 border border-slate-300 rounded px-2.5 py-1.5 text-xs"
                  />
                </div>
              </div>

              {/* Maturity Date */}
              <div>
                <label className="block text-[11px] font-semibold text-slate-700 mb-1">Cheque Maturity Date *</label>
                <input
                  type="date"
                  value={newMaturityDate}
                  onChange={(e) => setNewMaturityDate(e.target.value)}
                  className="w-full bg-slate-50 border border-slate-300 rounded px-2.5 py-1.5 font-mono text-xs"
                />
              </div>

              {/* Notes */}
              <div>
                <label className="block text-[11px] font-semibold text-slate-700 mb-1">Remarks / Reference</label>
                <input
                  type="text"
                  value={newNotes}
                  onChange={(e) => setNewNotes(e.target.value)}
                  placeholder="Optional notes or invoice reference..."
                  className="w-full bg-slate-50 border border-slate-300 rounded px-2.5 py-1.5 text-xs"
                />
              </div>
            </div>

            <div className="bg-slate-50 border-t border-slate-200 px-5 py-3 flex justify-between items-center select-none">
              <button
                type="button"
                onClick={() => setShowNewChequeModal(false)}
                className="px-4 py-1.5 bg-white border border-slate-300 text-slate-700 hover:bg-slate-100 rounded text-xs font-semibold"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={handleCreateCheque}
                className="px-5 py-2 bg-blue-600 hover:bg-blue-700 text-white rounded-lg text-xs font-bold shadow-sm"
              >
                Save to Register
              </button>
            </div>
          </div>
        </div>
      )}

      {/* MODAL 2: Cheque Bounce Confirmation & Penalty Dialog */}
      {bouncePdc && (
        <div className="fixed inset-0 z-50 bg-slate-900/60 backdrop-blur-sm flex items-center justify-center p-4">
          <div className="bg-white rounded-xl shadow-2xl border border-red-300 w-full max-w-md overflow-hidden flex flex-col">
            <div className="bg-red-700 text-white px-5 py-3.5 flex justify-between items-center select-none">
              <div className="flex items-center space-x-2">
                <AlertCircle className="w-4 h-4 text-white" />
                <h3 className="text-sm font-bold">Record Cheque Dishonor / Bounce</h3>
              </div>
              <button onClick={() => setBouncePdc(null)} className="text-red-200 hover:text-white">
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="p-5 space-y-3.5 text-xs">
              <div className="bg-red-50 p-3 rounded-lg border border-red-200">
                <div className="font-bold text-red-900">
                  Cheque #{bouncePdc.cheque_number} &bull; {formatINR(bouncePdc.amount_paise)}
                </div>
                <div className="text-[11px] text-red-700 mt-0.5">
                  Party: {bouncePdc.party_name} ({bouncePdc.bank_name})
                </div>
              </div>

              <div>
                <label className="block text-[11px] font-semibold text-slate-700 mb-1">
                  Dishonor / Bounce Reason *
                </label>
                <input
                  type="text"
                  value={bounceReason}
                  onChange={(e) => setBounceReason(e.target.value)}
                  className="w-full bg-slate-50 border border-slate-300 rounded px-2.5 py-1.5 text-xs"
                />
              </div>

              <div>
                <label className="block text-[11px] font-semibold text-slate-700 mb-1">
                  Customer Penalty Fee (₹) — will be debited to customer&apos;s ledger:
                </label>
                <input
                  type="number"
                  min="0"
                  step="any"
                  value={bouncePenaltyRupees}
                  onChange={(e) => setBouncePenaltyRupees(e.target.value)}
                  className="w-full bg-slate-50 border border-slate-300 rounded px-2.5 py-1.5 font-mono font-bold text-xs text-right"
                />
              </div>
            </div>

            <div className="bg-slate-50 border-t border-slate-200 px-5 py-3 flex justify-between items-center select-none">
              <button
                type="button"
                onClick={() => setBouncePdc(null)}
                className="px-4 py-1.5 bg-white border border-slate-300 text-slate-700 hover:bg-slate-100 rounded text-xs font-semibold"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={handleConfirmBounce}
                className="px-5 py-2 bg-red-600 hover:bg-red-700 text-white rounded-lg text-xs font-bold shadow-sm"
              >
                Confirm Dishonor
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

export default function PdcRegisterPage() {
  return (
    <ModuleErrorBoundary moduleName="PDC Cheque Register">
      <PdcRegisterPageContent />
    </ModuleErrorBoundary>
  );
}
