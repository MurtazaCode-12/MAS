'use client';

import React, { useState } from 'react';
import { RefreshCw, Plus, Clock, Mail, CheckCircle2 } from 'lucide-react';
import { MOCK_RECURRING, RecurringBillingProfile } from '@/lib/mock-data';
import { formatINR } from '@/lib/money';
import { FEATURE_FLAGS } from '@/config/feature-flags';
import ModuleComingSoon from '@/components/layout/ModuleComingSoon';

function RecurringBillingPageContent() {
  const [profiles, setProfiles] = useState<RecurringBillingProfile[]>(MOCK_RECURRING);
  const [notice, setNotice] = useState<string | null>(null);

  const handleTriggerCycle = (id: string, name: string) => {
    setNotice(`Dispatched scheduled recurring invoice for "${name}"!`);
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
            <RefreshCw className="w-5 h-5 text-blue-600" />
            <h1 className="text-base font-bold text-slate-900">Recurring Billing & Retainers</h1>
          </div>
          <p className="text-slate-500 mt-1">
            Automated recurring invoice generation, subscription management, and auto-dispatch for periodic billing.
          </p>
        </div>

        <button
          onClick={() => {
            setProfiles([
              ...profiles,
              {
                id: 'rec-' + Date.now(),
                partyName: 'Shree Ganesh Electric Stores',
                planName: 'Quarterly Maintenance Contract',
                frequency: 'QUARTERLY',
                nextBillingDate: '2025-01-15',
                amountPaise: 4500000,
                autoSendEmail: true,
                status: 'ACTIVE',
              },
            ]);
          }}
          className="bg-blue-600 hover:bg-blue-700 text-white px-3 py-1.5 rounded font-semibold flex items-center space-x-1.5 transition-colors"
        >
          <Plus className="w-3.5 h-3.5" />
          <span>New Recurring Plan</span>
        </button>
      </div>

      {/* Profiles Table */}
      <div className="bg-white border border-slate-300 rounded-lg overflow-hidden shadow-flat-sm">
        <table className="w-full text-left border-collapse text-xs">
          <thead>
            <tr className="bg-slate-100 border-b border-slate-300 text-[11px] font-semibold text-slate-700">
              <th className="py-2 px-4">Customer Name</th>
              <th className="py-2 px-4">Plan / Retainer Description</th>
              <th className="py-2 px-4 w-28 text-center">Frequency</th>
              <th className="py-2 px-4 w-32">Next Issue Date</th>
              <th className="py-2 px-4 w-36 text-right">Cycle Amount (₹)</th>
              <th className="py-2 px-4 w-28 text-center">Auto-Dispatch</th>
              <th className="py-2 px-4 w-24 text-center">Status</th>
              <th className="py-2 px-4 w-32 text-right">Actions</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-200">
            {profiles.map((p) => (
              <tr key={p.id} className="hover:bg-slate-50 transition-colors">
                <td className="py-2.5 px-4 font-semibold text-slate-900">{p.partyName}</td>
                <td className="py-2.5 px-4 font-medium text-slate-800">{p.planName}</td>
                <td className="py-2.5 px-4 text-center">
                  <span className="bg-slate-100 border border-slate-300 px-2 py-0.5 rounded font-mono font-medium text-[10px]">
                    {p.frequency}
                  </span>
                </td>
                <td className="py-2.5 px-4 font-mono text-slate-600 flex items-center space-x-1.5 pt-3">
                  <Clock className="w-3 h-3 text-slate-400" />
                  <span>{p.nextBillingDate}</span>
                </td>
                <td className="py-2.5 px-4 num-align font-mono font-bold text-slate-900">
                  {formatINR(p.amountPaise)}
                </td>
                <td className="py-2.5 px-4 text-center">
                  {p.autoSendEmail ? (
                    <span className="inline-flex items-center text-emerald-700 font-medium text-[11px] space-x-1">
                      <Mail className="w-3 h-3 text-emerald-600" />
                      <span>Email Active</span>
                    </span>
                  ) : (
                    <span className="text-slate-400">Manual</span>
                  )}
                </td>
                <td className="py-2.5 px-4 text-center">
                  <span className="bg-emerald-100 text-emerald-800 px-2 py-0.5 rounded text-[10px] font-bold">
                    {p.status}
                  </span>
                </td>
                <td className="py-2.5 px-4 text-right">
                  <button
                    onClick={() => handleTriggerCycle(p.id, p.planName)}
                    className="bg-slate-800 hover:bg-slate-700 text-white px-2 py-1 rounded text-[11px] font-medium"
                  >
                    Run Cycle Now
                  </button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}

export default function RecurringBillingPage() {
  if (!FEATURE_FLAGS.recurring) {
    return (
      <ModuleComingSoon
        moduleName="Recurring Billing & Retainers"
        description="Automated recurring billing schedules and retainer subscriptions are disabled in this workspace."
      />
    );
  }
  return <RecurringBillingPageContent />;
}
