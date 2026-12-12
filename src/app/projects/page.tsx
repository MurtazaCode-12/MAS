'use client';

import React, { useState } from 'react';
import { Briefcase, Plus, CheckCircle2, TrendingUp, AlertCircle, ArrowRight } from 'lucide-react';
import { MOCK_PROJECTS, ProjectJob } from '@/lib/mock-data';
import { formatINR } from '@/lib/money';
import { FEATURE_FLAGS } from '@/config/feature-flags';
import ModuleComingSoon from '@/components/layout/ModuleComingSoon';

function ProjectsPageContent() {
  const [projects, setProjects] = useState<ProjectJob[]>(MOCK_PROJECTS);
  const [notice, setNotice] = useState<string | null>(null);

  const handleInvoiceMilestone = (projectCode: string, milestoneTitle: string) => {
    setNotice(`Milestone "${milestoneTitle}" converted into Sales Invoice for progressive billing!`);
    setTimeout(() => setNotice(null), 4000);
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
            <Briefcase className="w-5 h-5 text-blue-600" />
            <h1 className="text-base font-bold text-slate-900">Project & Job Costing Management</h1>
          </div>
          <p className="text-slate-500 mt-1">
            Compare project estimates vs actual accumulated material & labor costs, track profitability, and bill progressive milestones.
          </p>
        </div>

        <button
          onClick={() => {
            setNotice('Job costing project creation linked with Active Sales Orders.');
            setTimeout(() => setNotice(null), 4000);
          }}
          className="bg-blue-600 hover:bg-blue-700 text-white px-3 py-1.5 rounded font-semibold flex items-center space-x-1.5 transition-colors"
        >
          <Plus className="w-3.5 h-3.5" />
          <span>New Job Project</span>
        </button>
      </div>

      {/* Projects List */}
      <div className="space-y-4">
        {projects.map((prj) => {
          const profitPaise = prj.billedRevenuePaise - prj.actualCostPaise;
          const costBurnPct = Math.round((prj.actualCostPaise / prj.budgetPaise) * 100);

          return (
            <div
              key={prj.id}
              className="bg-white border border-slate-300 rounded-lg overflow-hidden shadow-flat-sm"
            >
              {/* Project Top Bar */}
              <div className="bg-slate-100/80 border-b border-slate-200 px-4 py-3 flex justify-between items-center">
                <div>
                  <div className="flex items-center space-x-2">
                    <span className="font-mono font-bold bg-slate-800 text-white text-xs px-2 py-0.5 rounded">
                      {prj.code}
                    </span>
                    <span className="font-bold text-sm text-slate-900">{prj.title}</span>
                  </div>
                  <div className="text-[11px] text-slate-500 mt-0.5">
                    Client: <strong className="text-slate-700">{prj.customerName}</strong>
                  </div>
                </div>

                <span className="bg-blue-100 text-blue-800 font-bold px-2.5 py-1 rounded text-[11px]">
                  {prj.status}
                </span>
              </div>

              {/* Financial Metrics Row */}
              <div className="p-4 grid grid-cols-1 sm:grid-cols-4 gap-4 border-b border-slate-200 font-mono">
                <div>
                  <span className="text-[10px] text-slate-500 uppercase font-sans font-semibold block">Estimated Budget</span>
                  <span className="font-bold text-sm text-slate-900">{formatINR(prj.budgetPaise)}</span>
                </div>
                <div>
                  <span className="text-[10px] text-slate-500 uppercase font-sans font-semibold block">Actual Cost Burn</span>
                  <span className="font-bold text-sm text-amber-700">{formatINR(prj.actualCostPaise)}</span>
                  <span className="text-[10px] text-slate-400 font-sans block mt-0.5">({costBurnPct}% of Budget)</span>
                </div>
                <div>
                  <span className="text-[10px] text-slate-500 uppercase font-sans font-semibold block">Billed Revenue</span>
                  <span className="font-bold text-sm text-slate-900">{formatINR(prj.billedRevenuePaise)}</span>
                </div>
                <div>
                  <span className="text-[10px] text-slate-500 uppercase font-sans font-semibold block">Net Project Margin</span>
                  <span className="font-bold text-sm text-emerald-700">+{formatINR(profitPaise)}</span>
                </div>
              </div>

              {/* Milestones Progressive Billing Table */}
              <div className="p-4 bg-slate-50/50">
                <h3 className="font-bold text-slate-700 text-[11px] uppercase tracking-wide mb-2">
                  Progressive Milestone Deliverables:
                </h3>

                <table className="w-full text-left border-collapse text-xs">
                  <thead>
                    <tr className="bg-slate-100 border-b border-slate-300 text-[11px] font-semibold text-slate-600">
                      <th className="py-1.5 px-3">Milestone Deliverable</th>
                      <th className="py-1.5 px-3 w-36 text-right">Billing Value (₹)</th>
                      <th className="py-1.5 px-3 w-28 text-center">Status</th>
                      <th className="py-1.5 px-3 w-36 text-right">Action</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-200">
                    {prj.milestones.map((m, idx) => (
                      <tr key={idx} className="hover:bg-slate-50">
                        <td className="py-2 px-3 font-semibold text-slate-800">{m.title}</td>
                        <td className="py-2 px-3 num-align font-mono font-bold text-slate-900">
                          {formatINR(m.amountPaise)}
                        </td>
                        <td className="py-2 px-3 text-center">
                          <span
                            className={`px-2 py-0.5 rounded text-[10px] font-bold ${
                              m.status === 'PAID'
                                ? 'bg-emerald-100 text-emerald-800'
                                : m.status === 'INVOICED'
                                ? 'bg-blue-100 text-blue-800'
                                : 'bg-slate-200 text-slate-700'
                            }`}
                          >
                            {m.status}
                          </span>
                        </td>
                        <td className="py-2 px-3 text-right">
                          {m.status === 'PENDING' ? (
                            <button
                              onClick={() => handleInvoiceMilestone(prj.code, m.title)}
                              className="bg-blue-600 hover:bg-blue-700 text-white px-2 py-1 rounded text-[11px] font-medium"
                            >
                              Bill Milestone
                            </button>
                          ) : (
                            <span className="text-slate-400 font-medium">Billed</span>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}

export default function ProjectsPage() {
  if (!FEATURE_FLAGS.projects) {
    return (
      <ModuleComingSoon
        moduleName="Projects & Job Costing"
        description="Project milestone tracking and contract job costing are disabled in this workspace."
      />
    );
  }
  return <ProjectsPageContent />;
}
