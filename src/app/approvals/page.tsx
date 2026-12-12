'use client';

import { ModuleErrorBoundary } from '@/components/ModuleErrorBoundary';
import React, { useState, useEffect } from 'react';
import {
  CheckCircle2,
  XCircle,
  Clock,
  AlertTriangle,
  FileCheck,
  Search,
  Filter,
  UserCheck,
  Percent,
  CreditCard,
  Trash2,
  FileText,
  ShieldAlert,
  RefreshCw,
  MessageSquare
} from 'lucide-react';
import { supabase, isSupabaseConfigured } from '@/lib/supabase';
import { INITIAL_MOCK_STORE } from '@/lib/mock-data';
import { formatINR, rupeesToPaise } from '@/lib/money';
import { formatDate } from '@/lib/formatters';

interface ApprovalRequest {
  id: string;
  store_id: string;
  request_type: 'EXTRA_DISCOUNT' | 'CREDIT_LIMIT_OVERRIDE' | 'BLACKLIST_OVERRIDE' | 'SALES_ORDER' | 'MEMO_PURGE';
  document_type: string;
  document_id?: string;
  document_number: string;
  party_id?: string;
  party_name?: string;
  requested_by_name?: string;
  requested_value_numeric?: number;
  justification: string;
  status: 'PENDING' | 'APPROVED' | 'REJECTED';
  reviewed_by?: string;
  reviewed_at?: string;
  review_notes?: string;
  created_at: string;
}

function ApprovalsPageContent() {
  const [requests, setRequests] = useState<ApprovalRequest[]>([]);
  const [loading, setLoading] = useState(true);
  const [search, setSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState<'ALL' | 'PENDING' | 'APPROVED' | 'REJECTED'>('PENDING');
  const [typeFilter, setTypeFilter] = useState<string>('ALL');
  const [actionModal, setActionModal] = useState<{
    request: ApprovalRequest;
    action: 'APPROVE' | 'REJECT';
  } | null>(null);
  const [actionNotes, setActionNotes] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [flashMessage, setFlashMessage] = useState<string | null>(null);

  const fetchApprovals = async () => {
    setLoading(true);
    try {
      if (isSupabaseConfigured()) {
        const { data, error } = await supabase
          .from('approval_requests')
          .select(`
            *,
            parties:party_id (name)
          `)
          .order('created_at', { ascending: false });

        if (!error && data) {
          const mapped: ApprovalRequest[] = data.map((r: any) => ({
            id: r.id,
            store_id: r.store_id,
            request_type: r.request_type,
            document_type: r.document_type,
            document_id: r.document_id,
            document_number: r.document_number,
            party_id: r.party_id,
            party_name: r.parties?.name || 'Walk-in Customer',
            requested_by_name: 'Cashier Counter 1',
            requested_value_numeric: r.requested_value_numeric ? Number(r.requested_value_numeric) : undefined,
            justification: r.justification,
            status: r.status,
            reviewed_by: r.reviewed_by,
            reviewed_at: r.reviewed_at,
            review_notes: r.review_notes,
            created_at: r.created_at,
          }));
          setRequests(mapped);
          setLoading(false);
          return;
        }
      }

      setRequests([]);
    } catch (err) {
      console.error('Error fetching approval queue:', err);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    fetchApprovals();
  }, []);

  const handleActionSubmit = async () => {
    if (!actionModal) return;
    setSubmitting(true);
    try {
      const isApproved = actionModal.action === 'APPROVE';
      const updatedStatus = isApproved ? 'APPROVED' : 'REJECTED';

      if (isSupabaseConfigured()) {
        const { error } = await supabase
          .from('approval_requests')
          .update({
            status: updatedStatus,
            reviewed_at: new Date().toISOString(),
            review_notes: actionNotes.trim() || (isApproved ? 'Approved by Admin' : 'Rejected by Admin'),
          })
          .eq('id', actionModal.request.id);

        if (error) throw error;
      }

      setRequests((prev) =>
        prev.map((r) =>
          r.id === actionModal.request.id
            ? {
                ...r,
                status: updatedStatus,
                reviewed_at: new Date().toISOString(),
                review_notes: actionNotes.trim() || (isApproved ? 'Approved by Admin' : 'Rejected by Admin'),
              }
            : r
        )
      );

      setFlashMessage(`✓ Request ${actionModal.request.document_number} ${updatedStatus.toLowerCase()} successfully.`);
      setActionModal(null);
      setActionNotes('');
      setTimeout(() => setFlashMessage(null), 4000);
    } catch (err: any) {
      setFlashMessage(`Error updating request: ${err?.message || 'Database error'}`);
      setTimeout(() => setFlashMessage(null), 4000);
    } finally {
      setSubmitting(false);
    }
  };

  const pendingCount = requests.filter((r) => r.status === 'PENDING').length;
  const approvedCount = requests.filter((r) => r.status === 'APPROVED').length;
  const rejectedCount = requests.filter((r) => r.status === 'REJECTED').length;

  const filteredRequests = requests.filter((r) => {
    const matchesStatus = statusFilter === 'ALL' || r.status === statusFilter;
    const matchesType = typeFilter === 'ALL' || r.request_type === typeFilter;
    const q = search.toLowerCase();
    const matchesSearch =
      !search ||
      r.document_number.toLowerCase().includes(q) ||
      (r.party_name && r.party_name.toLowerCase().includes(q)) ||
      r.justification.toLowerCase().includes(q);
    return matchesStatus && matchesType && matchesSearch;
  });

  const getRequestBadge = (type: ApprovalRequest['request_type']) => {
    switch (type) {
      case 'EXTRA_DISCOUNT':
        return (
          <span className="inline-flex items-center space-x-1 bg-amber-50 text-amber-800 border border-amber-300 px-2 py-0.5 rounded text-[10px] font-bold">
            <Percent className="w-2.5 h-2.5 text-amber-600" />
            <span>Extra Discount</span>
          </span>
        );
      case 'CREDIT_LIMIT_OVERRIDE':
        return (
          <span className="inline-flex items-center space-x-1 bg-blue-50 text-blue-800 border border-blue-300 px-2 py-0.5 rounded text-[10px] font-bold">
            <CreditCard className="w-2.5 h-2.5 text-blue-600" />
            <span>Credit Limit Override</span>
          </span>
        );
      case 'BLACKLIST_OVERRIDE':
        return (
          <span className="inline-flex items-center space-x-1 bg-red-50 text-red-800 border border-red-300 px-2 py-0.5 rounded text-[10px] font-bold">
            <ShieldAlert className="w-2.5 h-2.5 text-red-600" />
            <span>Blacklist Override</span>
          </span>
        );
      case 'MEMO_PURGE':
        return (
          <span className="inline-flex items-center space-x-1 bg-purple-50 text-purple-800 border border-purple-300 px-2 py-0.5 rounded text-[10px] font-bold">
            <Trash2 className="w-2.5 h-2.5 text-purple-600" />
            <span>Memo Void / Purge</span>
          </span>
        );
      default:
        return (
          <span className="inline-flex items-center space-x-1 bg-slate-100 text-slate-700 px-2 py-0.5 rounded text-[10px] font-bold">
            <FileText className="w-2.5 h-2.5" />
            <span>{type}</span>
          </span>
        );
    }
  };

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

      {/* Header Bar */}
      <div className="bg-white border-b border-slate-200 px-6 py-3.5 flex items-center justify-between shadow-flat-sm">
        <div>
          <h1 className="text-base font-bold text-slate-900 flex items-center space-x-2">
            <FileCheck className="w-5 h-5 text-blue-600" />
            <span>Maker-Checker Authorization Queue</span>
          </h1>
          <p className="text-slate-500 text-[11px] mt-0.5">
            Admin review queue for cashier discount requests, credit limit overrides, and memo voiding.
          </p>
        </div>

        <button
          onClick={fetchApprovals}
          className="flex items-center space-x-1 px-3 py-1.5 border border-slate-300 rounded font-semibold text-slate-700 hover:bg-slate-50 transition-colors"
        >
          <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
          <span>Refresh Queue</span>
        </button>
      </div>

      {/* KPI Stats Bar */}
      <div className="px-6 py-3 grid grid-cols-3 gap-3 border-b border-slate-200 bg-white">
        <button
          onClick={() => setStatusFilter('PENDING')}
          className={`p-3 rounded border text-left transition-all ${
            statusFilter === 'PENDING'
              ? 'bg-amber-50 border-amber-400 ring-2 ring-amber-300 shadow-sm'
              : 'bg-slate-50 border-slate-200 hover:bg-slate-100'
          }`}
        >
          <div className="flex items-center justify-between text-amber-800 font-bold text-[10px] uppercase">
            <span>Pending Action</span>
            <Clock className="w-4 h-4 text-amber-600" />
          </div>
          <div className="mt-1 font-mono font-bold text-amber-900 text-xl">{pendingCount}</div>
        </button>

        <button
          onClick={() => setStatusFilter('APPROVED')}
          className={`p-3 rounded border text-left transition-all ${
            statusFilter === 'APPROVED'
              ? 'bg-emerald-50 border-emerald-400 ring-2 ring-emerald-300 shadow-sm'
              : 'bg-slate-50 border-slate-200 hover:bg-slate-100'
          }`}
        >
          <div className="flex items-center justify-between text-emerald-800 font-bold text-[10px] uppercase">
            <span>Authorized & Approved</span>
            <CheckCircle2 className="w-4 h-4 text-emerald-600" />
          </div>
          <div className="mt-1 font-mono font-bold text-emerald-900 text-xl">{approvedCount}</div>
        </button>

        <button
          onClick={() => setStatusFilter('REJECTED')}
          className={`p-3 rounded border text-left transition-all ${
            statusFilter === 'REJECTED'
              ? 'bg-red-50 border-red-400 ring-2 ring-red-300 shadow-sm'
              : 'bg-slate-50 border-slate-200 hover:bg-slate-100'
          }`}
        >
          <div className="flex items-center justify-between text-red-800 font-bold text-[10px] uppercase">
            <span>Declined Requests</span>
            <XCircle className="w-4 h-4 text-red-600" />
          </div>
          <div className="mt-1 font-mono font-bold text-red-900 text-xl">{rejectedCount}</div>
        </button>
      </div>

      {/* Filter and Search Bar */}
      <div className="px-6 py-2.5 bg-slate-100/70 border-b border-slate-200 flex items-center justify-between gap-3">
        <div className="relative flex-1 max-w-sm">
          <Search className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 top-2" />
          <input
            type="text"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search request by doc #, customer or justification..."
            className="w-full pl-8 pr-3 py-1 bg-white border border-slate-300 rounded text-xs focus:border-blue-600 focus:outline-none"
          />
        </div>

        <div className="flex items-center space-x-2">
          <span className="text-[11px] font-bold text-slate-600">Category:</span>
          <select
            value={typeFilter}
            onChange={(e) => setTypeFilter(e.target.value)}
            className="bg-white border border-slate-300 px-2.5 py-1 rounded text-xs font-semibold focus:border-blue-600 focus:outline-none"
          >
            <option value="ALL">All Request Types</option>
            <option value="EXTRA_DISCOUNT">Extra Discount</option>
            <option value="CREDIT_LIMIT_OVERRIDE">Credit Limit Override</option>
            <option value="BLACKLIST_OVERRIDE">Blacklist Override</option>
            <option value="MEMO_PURGE">Memo Void / Purge</option>
          </select>
        </div>
      </div>

      {/* Approvals Table */}
      <div className="flex-1 overflow-auto px-6 py-4">
        <div className="bg-white border border-slate-300 rounded-lg overflow-hidden shadow-flat-sm">
          <table className="w-full text-left border-collapse text-xs">
            <thead className="bg-slate-100 border-b border-slate-300 text-slate-700 font-bold uppercase text-[10px] tracking-wider select-none">
              <tr>
                <th className="py-2.5 px-3 w-32">Date & Time</th>
                <th className="py-2.5 px-3">Request Type</th>
                <th className="py-2.5 px-3">Document #</th>
                <th className="py-2.5 px-4">Party / Customer</th>
                <th className="py-2.5 px-3 text-right">Requested Value</th>
                <th className="py-2.5 px-4">Maker Justification</th>
                <th className="py-2.5 px-3 text-center">Status</th>
                <th className="py-2.5 px-4 text-center w-36">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-200">
              {filteredRequests.map((req) => (
                <tr key={req.id} className="hover:bg-slate-50 transition-colors">
                  <td className="py-3 px-3 text-slate-500 font-mono text-[11px]">
                    {formatDate(req.created_at)}
                    <div className="text-[10px] text-slate-400">
                      {new Date(req.created_at).toLocaleTimeString('en-IN', {
                        hour: '2-digit',
                        minute: '2-digit',
                      })}
                    </div>
                  </td>
                  <td className="py-3 px-3">{getRequestBadge(req.request_type)}</td>
                  <td className="py-3 px-3 font-mono font-bold text-slate-800">{req.document_number}</td>
                  <td className="py-3 px-4 font-semibold text-slate-900">{req.party_name || 'Counter Cash'}</td>
                  <td className="py-3 px-3 text-right font-mono font-bold text-slate-900">
                    {req.request_type === 'EXTRA_DISCOUNT'
                      ? `${req.requested_value_numeric}%`
                      : req.requested_value_numeric
                      ? formatINR(rupeesToPaise(req.requested_value_numeric))
                      : '—'}
                  </td>
                  <td className="py-3 px-4 text-slate-700 max-w-xs">
                    <p className="line-clamp-2 leading-relaxed">{req.justification}</p>
                    {req.review_notes && (
                      <p className="text-[10px] text-blue-700 italic mt-0.5">
                        Remark: &ldquo;{req.review_notes}&rdquo;
                      </p>
                    )}
                  </td>
                  <td className="py-3 px-3 text-center">
                    {req.status === 'PENDING' && (
                      <span className="inline-block bg-amber-100 text-amber-800 px-2 py-0.5 rounded text-[10px] font-bold">
                        Pending
                      </span>
                    )}
                    {req.status === 'APPROVED' && (
                      <span className="inline-block bg-emerald-100 text-emerald-800 px-2 py-0.5 rounded text-[10px] font-bold">
                        Approved
                      </span>
                    )}
                    {req.status === 'REJECTED' && (
                      <span className="inline-block bg-red-100 text-red-800 px-2 py-0.5 rounded text-[10px] font-bold">
                        Rejected
                      </span>
                    )}
                  </td>
                  <td className="py-3 px-4 text-center">
                    {req.status === 'PENDING' ? (
                      <div className="flex items-center justify-center space-x-1.5">
                        <button
                          onClick={() => setActionModal({ request: req, action: 'APPROVE' })}
                          className="px-2.5 py-1 bg-emerald-600 hover:bg-emerald-700 text-white rounded font-bold text-[11px] shadow-sm transition-colors"
                        >
                          Approve
                        </button>
                        <button
                          onClick={() => setActionModal({ request: req, action: 'REJECT' })}
                          className="px-2.5 py-1 bg-red-100 hover:bg-red-200 text-red-700 rounded font-bold text-[11px] transition-colors"
                        >
                          Reject
                        </button>
                      </div>
                    ) : (
                      <span className="text-[10px] text-slate-400 font-mono">
                        {req.reviewed_by || 'Completed'}
                      </span>
                    )}
                  </td>
                </tr>
              ))}

              {filteredRequests.length === 0 && (
                <tr>
                  <td colSpan={8} className="py-10 text-center text-slate-500">
                    No requests found matching the current filters.
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </div>

      {/* MODAL: Approve / Reject Decision */}
      {actionModal && (
        <div className="fixed inset-0 bg-slate-900/60 backdrop-blur-sm z-50 flex items-center justify-center p-4">
          <div className="bg-white rounded-lg border border-slate-300 shadow-2xl w-full max-w-md overflow-hidden">
            <div
              className={`px-5 py-3 text-white flex items-center justify-between ${
                actionModal.action === 'APPROVE' ? 'bg-emerald-600' : 'bg-red-600'
              }`}
            >
              <h3 className="font-bold text-sm">
                {actionModal.action === 'APPROVE' ? 'Authorize & Approve Request' : 'Decline Request'}
              </h3>
              <button
                onClick={() => setActionModal(null)}
                className="text-white/80 hover:text-white"
              >
                &times;
              </button>
            </div>

            <div className="p-5 space-y-4">
              <div className="bg-slate-50 p-3 rounded border border-slate-200 space-y-1">
                <div className="font-bold text-slate-900 text-xs">
                  {actionModal.request.document_number} &bull; {actionModal.request.party_name}
                </div>
                <div className="text-[11px] text-slate-600">
                  {actionModal.request.justification}
                </div>
              </div>

              <div>
                <label className="block text-[11px] font-bold text-slate-700 mb-1">
                  Manager Review Notes / Remarks
                </label>
                <textarea
                  rows={3}
                  value={actionNotes}
                  onChange={(e) => setActionNotes(e.target.value)}
                  placeholder={
                    actionModal.action === 'APPROVE'
                      ? 'e.g. Approved as exceptional bulk order allowance.'
                      : 'e.g. Overdue bills pending. Cash settlement required before dispatch.'
                  }
                  className="w-full p-2.5 bg-slate-50 border border-slate-300 rounded text-xs focus:border-blue-600 focus:outline-none"
                />
              </div>

              <div className="flex items-center justify-end space-x-2 pt-2 border-t border-slate-200">
                <button
                  type="button"
                  onClick={() => setActionModal(null)}
                  className="px-4 py-1.5 border border-slate-300 rounded font-semibold text-slate-700 hover:bg-slate-100"
                >
                  Cancel
                </button>
                <button
                  type="button"
                  disabled={submitting}
                  onClick={handleActionSubmit}
                  className={`px-4 py-1.5 text-white rounded font-bold transition-colors disabled:opacity-50 ${
                    actionModal.action === 'APPROVE'
                      ? 'bg-emerald-600 hover:bg-emerald-700'
                      : 'bg-red-600 hover:bg-red-700'
                  }`}
                >
                  {submitting ? 'Updating...' : `Confirm ${actionModal.action}`}
                </button>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

export default function ApprovalsPage() {
  return (
    <ModuleErrorBoundary moduleName="Approvals Queue">
      <ApprovalsPageContent />
    </ModuleErrorBoundary>
  );
}
