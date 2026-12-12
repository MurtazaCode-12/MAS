'use client';

import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Activity,
  Search,
  RefreshCw,
  FileSpreadsheet,
  FileJson,
  Eye,
  X,
  ChevronLeft,
  ChevronRight,
  Loader2,
  AlertTriangle,
  ShieldCheck,
} from 'lucide-react';
import { useTenantConfig } from '@/context/TenantConfigContext';
import { supabase, isSupabaseConfigured } from '@/lib/supabase';

export type AuditActionGroup = 'ALL' | 'CREATE' | 'EDIT' | 'VOID' | 'DELETE' | 'SECURITY';

export interface AuditTimelineRow {
  id: string;
  store_id: string | null;
  actor_id: string | null;
  actor_name: string;
  actor_email: string;
  user_role: string;
  action: string;
  action_group: string;
  target_type: string;
  target_id: string | null;
  before_json: Record<string, unknown> | null;
  metadata_json: Record<string, unknown> | null;
  created_at: string;
  total_count: number;
}

interface TeamActorOption {
  user_id: string;
  full_name: string;
  email: string;
  role: string;
}

const ACTION_GROUPS: Array<{ value: AuditActionGroup; label: string }> = [
  { value: 'ALL', label: 'All Actions' },
  { value: 'CREATE', label: 'Create' },
  { value: 'EDIT', label: 'Edit / Update' },
  { value: 'VOID', label: 'Void / Reverse' },
  { value: 'DELETE', label: 'Delete / Remove' },
  { value: 'SECURITY', label: 'Security / Plan / RBAC' },
];

const PAGE_SIZE = 50;

export default function McaAuditTrailViewer() {
  const { activeStore } = useTenantConfig();

  const [logs, setLogs] = useState<AuditTimelineRow[]>([]);
  const [totalCount, setTotalCount] = useState(0);
  const [actors, setActors] = useState<TeamActorOption[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  // Filters
  const [actorFilter, setActorFilter] = useState<string>('ALL');
  const [actionGroup, setActionGroup] = useState<AuditActionGroup>('ALL');
  const [fromDate, setFromDate] = useState<string>('');
  const [toDate, setToDate] = useState<string>('');
  const [searchQuery, setSearchQuery] = useState<string>('');
  const [page, setPage] = useState<number>(0);

  // Diff modal
  const [selectedEntry, setSelectedEntry] = useState<AuditTimelineRow | null>(null);

  const loadActors = useCallback(async () => {
    if (!activeStore?.id || !isSupabaseConfigured() || !supabase) {
      setActors([]);
      return;
    }
    const { data } = await supabase.rpc('get_store_team_members', {
      p_store_id: activeStore.id,
    });
    if (Array.isArray(data)) {
      setActors(
        data.map((r: Record<string, unknown>) => ({
          user_id: String(r.user_id),
          full_name: String(r.full_name || 'Staff Member'),
          email: String(r.email || ''),
          role: String(r.role || 'EMPLOYEE'),
        }))
      );
    }
  }, [activeStore?.id]);

  const fetchTimeline = useCallback(async () => {
    if (!activeStore?.id || !isSupabaseConfigured() || !supabase) {
      setLogs([]);
      setTotalCount(0);
      setIsLoading(false);
      return;
    }

    setIsLoading(true);
    setErrorMsg(null);
    try {
      const { data, error } = await supabase.rpc('get_store_audit_timeline', {
        p_store_id: activeStore.id,
        p_actor_id: actorFilter === 'ALL' ? null : actorFilter,
        p_action_group: actionGroup,
        p_from_date: fromDate || null,
        p_to_date: toDate || null,
        p_limit: PAGE_SIZE,
        p_offset: page * PAGE_SIZE,
      });

      if (error) {
        throw new Error(error.message || 'Failed to load profile activity timeline.');
      }

      const rows = (Array.isArray(data) ? data : []) as AuditTimelineRow[];
      setLogs(rows);
      setTotalCount(rows.length > 0 ? Number(rows[0].total_count || rows.length) : 0);
    } catch (err: unknown) {
      setErrorMsg(err instanceof Error ? err.message : 'Unable to load activity tracker.');
      setLogs([]);
    } finally {
      setIsLoading(false);
    }
  }, [activeStore?.id, actorFilter, actionGroup, fromDate, toDate, page]);

  useEffect(() => {
    void loadActors();
  }, [loadActors]);

  useEffect(() => {
    void fetchTimeline();
  }, [fetchTimeline]);

  const filteredLogs = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    if (!q) return logs;
    return logs.filter(
      (row) =>
        row.actor_name?.toLowerCase().includes(q) ||
        row.actor_email?.toLowerCase().includes(q) ||
        row.action?.toLowerCase().includes(q) ||
        row.target_type?.toLowerCase().includes(q) ||
        (row.target_id && row.target_id.toLowerCase().includes(q)) ||
        JSON.stringify(row.metadata_json || {}).toLowerCase().includes(q)
    );
  }, [logs, searchQuery]);

  const totalPages = Math.max(1, Math.ceil(totalCount / PAGE_SIZE));

  const formatTimestamp = (iso: string) => {
    try {
      return new Date(iso).toLocaleString('en-IN', {
        day: '2-digit',
        month: 'short',
        year: 'numeric',
        hour: '2-digit',
        minute: '2-digit',
        second: '2-digit',
        hour12: false,
      });
    } catch {
      return iso;
    }
  };

  const handleExportCsv = () => {
    const headers = [
      'Timestamp',
      'Actor Name',
      'Actor Email',
      'Role',
      'Action',
      'Group',
      'Entity Type',
      'Entity ID',
      'Before JSON',
      'After / Metadata JSON',
    ];
    const rows = filteredLogs.map((row) => [
      formatTimestamp(row.created_at),
      row.actor_name,
      row.actor_email,
      row.user_role,
      row.action,
      row.action_group,
      row.target_type,
      row.target_id || '',
      JSON.stringify(row.before_json || {}),
      JSON.stringify(row.metadata_json || {}),
    ]);
    const csv = [
      headers.join(','),
      ...rows.map((r) => r.map((cell) => `"${String(cell).replace(/"/g, '""')}"`).join(',')),
    ].join('\n');
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.setAttribute('download', `MAS_Activity_Log_${new Date().toISOString().slice(0, 10)}.csv`);
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    URL.revokeObjectURL(url);
  };

  const handleExportJson = () => {
    const blob = new Blob([JSON.stringify(filteredLogs, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.setAttribute('download', `MAS_Activity_Log_${new Date().toISOString().slice(0, 10)}.json`);
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    URL.revokeObjectURL(url);
  };

  const actionGroupBadge = (group: string) => {
    switch (group) {
      case 'CREATE':
        return 'bg-[#ECFDF5] text-[#047857] border-emerald-200';
      case 'EDIT':
        return 'bg-[#EFF6FF] text-[#1D4ED8] border-blue-200';
      case 'VOID':
        return 'bg-amber-50 text-amber-800 border-amber-200';
      case 'DELETE':
        return 'bg-[#FEF2F2] text-rose-700 border-rose-200';
      case 'SECURITY':
        return 'bg-purple-50 text-purple-800 border-purple-200';
      default:
        return 'bg-[#F8FAFC] text-[#475569] border-[#E2E8F0]';
    }
  };

  return (
    <div className="space-y-4">
      {/* Header & Exports */}
      <div className="bg-white border border-[#E2E8F0] rounded-[6px] p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <div className="flex items-center gap-2">
              <Activity className="w-4 h-4 text-[#2563EB]" />
              <h2 className="text-[16px] font-semibold text-[#0F172A]">
                Profile Activity Tracker &amp; Tamper-Proof Audit Trail
              </h2>
            </div>
            <p className="text-xs text-[#475569] mt-0.5">
              Attribution derived strictly from PostgreSQL <code className="font-mono text-[#0F172A]">auth.uid()</code> across invoices, masters, RBAC, and license events.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => void fetchTimeline()}
              disabled={isLoading}
              className="h-10 px-3 bg-white hover:bg-[#F1F5F9] border border-[#E2E8F0] text-[#0F172A] rounded-[6px] text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${isLoading ? 'animate-spin' : ''}`} />
              <span>Refresh</span>
            </button>

            <button
              type="button"
              onClick={handleExportCsv}
              className="h-10 px-3 bg-white hover:bg-[#F1F5F9] border border-[#E2E8F0] text-[#0F172A] rounded-[6px] text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer"
            >
              <FileSpreadsheet className="w-3.5 h-3.5 text-[#047857]" />
              <span>Export CSV</span>
            </button>

            <button
              type="button"
              onClick={handleExportJson}
              className="h-10 px-3 bg-white hover:bg-[#F1F5F9] border border-[#E2E8F0] text-[#0F172A] rounded-[6px] text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer"
            >
              <FileJson className="w-3.5 h-3.5 text-[#2563EB]" />
              <span>Export JSON</span>
            </button>
          </div>
        </div>

        {/* Multi-Filter Bar */}
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-3 pt-1">
          <div>
            <label className="block text-[11px] font-semibold text-[#475569] mb-1">
              User Profile
            </label>
            <select
              value={actorFilter}
              onChange={(e) => {
                setActorFilter(e.target.value);
                setPage(0);
              }}
              className="h-10 w-full px-3 bg-white border border-[#E2E8F0] rounded-[6px] text-[14px] text-[#0F172A] mas-focus-ring"
            >
              <option value="ALL">All Store Users</option>
              {actors.map((a) => (
                <option key={a.user_id} value={a.user_id}>
                  {a.full_name} ({a.role})
                </option>
              ))}
            </select>
          </div>

          <div>
            <label className="block text-[11px] font-semibold text-[#475569] mb-1">
              Action Type
            </label>
            <select
              value={actionGroup}
              onChange={(e) => {
                setActionGroup(e.target.value as AuditActionGroup);
                setPage(0);
              }}
              className="h-10 w-full px-3 bg-white border border-[#E2E8F0] rounded-[6px] text-[14px] text-[#0F172A] mas-focus-ring"
            >
              {ACTION_GROUPS.map((g) => (
                <option key={g.value} value={g.value}>
                  {g.label}
                </option>
              ))}
            </select>
          </div>

          <div>
            <label className="block text-[11px] font-semibold text-[#475569] mb-1">
              From Date
            </label>
            <input
              type="date"
              value={fromDate}
              onChange={(e) => {
                setFromDate(e.target.value);
                setPage(0);
              }}
              className="h-10 w-full px-3 bg-white border border-[#E2E8F0] rounded-[6px] text-[14px] text-[#0F172A] mas-focus-ring"
            />
          </div>

          <div>
            <label className="block text-[11px] font-semibold text-[#475569] mb-1">
              To Date
            </label>
            <input
              type="date"
              value={toDate}
              onChange={(e) => {
                setToDate(e.target.value);
                setPage(0);
              }}
              className="h-10 w-full px-3 bg-white border border-[#E2E8F0] rounded-[6px] text-[14px] text-[#0F172A] mas-focus-ring"
            />
          </div>

          <div>
            <label className="block text-[11px] font-semibold text-[#475569] mb-1">
              Search Loaded Page
            </label>
            <div className="relative">
              <Search className="w-4 h-4 text-[#64748B] absolute left-3 top-3" />
              <input
                type="text"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Action, entity, ID..."
                className="h-10 w-full pl-9 pr-3 bg-white border border-[#E2E8F0] rounded-[6px] text-[14px] text-[#0F172A] mas-focus-ring"
              />
            </div>
          </div>
        </div>
      </div>

      {errorMsg && (
        <div className="px-4 py-3 rounded-[6px] bg-[#FEF2F2] border border-rose-200 text-rose-900 text-xs flex items-center gap-2">
          <AlertTriangle className="w-4 h-4 text-rose-600 shrink-0" />
          <span>{errorMsg}</span>
        </div>
      )}

      {/* Timeline Table */}
      <div className="bg-white border border-[#E2E8F0] rounded-[6px] overflow-x-auto">
        {isLoading ? (
          <div className="py-12 flex items-center justify-center gap-2 text-xs text-[#475569]">
            <Loader2 className="w-4 h-4 animate-spin text-[#2563EB]" />
            <span>Loading audit timeline...</span>
          </div>
        ) : (
          <table className="w-full text-left border-collapse text-xs">
            <thead>
              <tr className="bg-[#F8FAFC] border-b border-[#E2E8F0] text-[11px] font-semibold uppercase tracking-wider text-[#475569]">
                <th className="py-2.5 px-4">Timestamp</th>
                <th className="py-2.5 px-3">Actor / Role</th>
                <th className="py-2.5 px-3">Action</th>
                <th className="py-2.5 px-3">Entity</th>
                <th className="py-2.5 px-4 text-right">Diff Inspector</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#E2E8F0]">
              {filteredLogs.length === 0 ? (
                <tr>
                  <td colSpan={5} className="py-10 text-center text-[#475569]">
                    No matching activity records found for the selected filters.
                  </td>
                </tr>
              ) : (
                filteredLogs.map((row) => (
                  <tr key={row.id} className="hover:bg-[#F1F5F9]/60 transition-colors">
                    <td className="py-3 px-4 font-mono text-[11px] text-[#475569] whitespace-nowrap tabular-nums">
                      {formatTimestamp(row.created_at)}
                    </td>
                    <td className="py-3 px-3">
                      <div className="font-semibold text-[#0F172A]">{row.actor_name}</div>
                      <div className="text-[11px] text-[#475569] font-mono">
                        {row.actor_email || 'system'} · {row.user_role}
                      </div>
                    </td>
                    <td className="py-3 px-3">
                      <div className="flex items-center gap-2">
                        <span
                          className={`px-2 py-0.5 rounded-full text-[10px] font-semibold border ${actionGroupBadge(
                            row.action_group
                          )}`}
                        >
                          {row.action_group}
                        </span>
                        <span className="font-mono font-semibold text-[#0F172A]">{row.action}</span>
                      </div>
                    </td>
                    <td className="py-3 px-3">
                      <div className="font-medium text-[#0F172A]">{row.target_type}</div>
                      {row.target_id && (
                        <div className="text-[11px] font-mono text-[#64748B]">{row.target_id}</div>
                      )}
                    </td>
                    <td className="py-3 px-4 text-right">
                      <button
                        type="button"
                        onClick={() => setSelectedEntry(row)}
                        className="h-9 px-3 bg-white hover:bg-[#F1F5F9] border border-[#E2E8F0] rounded-[6px] text-[11px] font-semibold text-[#0F172A] inline-flex items-center gap-1 cursor-pointer"
                      >
                        <Eye className="w-3.5 h-3.5 text-[#2563EB]" />
                        <span>Inspect JSON</span>
                      </button>
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        )}

        {/* Pagination */}
        <div className="px-4 py-3 border-t border-[#E2E8F0] bg-[#F8FAFC] flex flex-wrap items-center justify-between gap-2 text-xs text-[#475569]">
          <div className="flex items-center gap-1.5">
            <ShieldCheck className="w-4 h-4 text-[#047857]" />
            <span>
              Total matching events: <strong className="text-[#0F172A] tabular-nums">{totalCount}</strong>
            </span>
          </div>

          <div className="flex items-center gap-2">
            <button
              type="button"
              disabled={page <= 0 || isLoading}
              onClick={() => setPage((p) => Math.max(0, p - 1))}
              className="h-9 px-3 bg-white border border-[#E2E8F0] rounded-[6px] disabled:opacity-40 text-xs font-semibold text-[#0F172A] inline-flex items-center gap-1 cursor-pointer"
            >
              <ChevronLeft className="w-3.5 h-3.5" />
              <span>Prev</span>
            </button>
            <span className="font-mono text-xs text-[#0F172A] tabular-nums">
              Page {page + 1} / {totalPages}
            </span>
            <button
              type="button"
              disabled={page + 1 >= totalPages || isLoading}
              onClick={() => setPage((p) => p + 1)}
              className="h-9 px-3 bg-white border border-[#E2E8F0] rounded-[6px] disabled:opacity-40 text-xs font-semibold text-[#0F172A] inline-flex items-center gap-1 cursor-pointer"
            >
              <span>Next</span>
              <ChevronRight className="w-3.5 h-3.5" />
            </button>
          </div>
        </div>
      </div>

      {/* Before / After Diff Inspector Modal */}
      {selectedEntry && (
        <div className="fixed inset-0 z-50 bg-slate-900/40 flex items-center justify-center p-4">
          <div className="bg-white border border-[#E2E8F0] rounded-[6px] w-full max-w-3xl max-h-[85vh] overflow-hidden flex flex-col">
            <div className="px-5 py-4 bg-[#F8FAFC] border-b border-[#E2E8F0] flex items-center justify-between">
              <div>
                <h3 className="text-[15px] font-bold text-[#0F172A]">
                  Audit Record Inspector · {selectedEntry.action}
                </h3>
                <p className="text-xs text-[#475569] font-mono">
                  {selectedEntry.actor_name} ({selectedEntry.user_role}) · {formatTimestamp(selectedEntry.created_at)}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setSelectedEntry(null)}
                className="text-[#475569] hover:text-[#0F172A] cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="p-5 overflow-y-auto grid grid-cols-1 md:grid-cols-2 gap-4 text-xs">
              <div className="border border-[#E2E8F0] rounded-[6px] overflow-hidden">
                <div className="px-3 py-2 bg-[#F8FAFC] border-b border-[#E2E8F0] font-semibold text-[#475569]">
                  Before State
                </div>
                <pre className="p-3 bg-white text-[#0F172A] font-mono text-[11px] overflow-x-auto max-h-80">
                  {JSON.stringify(selectedEntry.before_json ?? {}, null, 2)}
                </pre>
              </div>

              <div className="border border-[#E2E8F0] rounded-[6px] overflow-hidden">
                <div className="px-3 py-2 bg-[#F8FAFC] border-b border-[#E2E8F0] font-semibold text-[#475569]">
                  After / Metadata Payload
                </div>
                <pre className="p-3 bg-white text-[#0F172A] font-mono text-[11px] overflow-x-auto max-h-80">
                  {JSON.stringify(selectedEntry.metadata_json ?? {}, null, 2)}
                </pre>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
