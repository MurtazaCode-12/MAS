'use client';

import React from 'react';
import Link from 'next/link';
import { ShieldX, ArrowLeft } from 'lucide-react';
import { useStaffRole } from '@/context/StaffRoleContext';

export default function RestrictedAccessView({ title }: { title: string }) {
  const { activeStaff } = useStaffRole();

  return (
    <div className="flex-1 flex items-center justify-center bg-slate-50 p-6 select-none">
      <div className="bg-white border border-slate-200 rounded-xl p-8 max-w-md w-full shadow-lg text-center space-y-4">
        <div className="w-14 h-14 bg-red-50 text-red-600 rounded-full flex items-center justify-center mx-auto border border-red-100">
          <ShieldX className="w-8 h-8" />
        </div>
        <div className="space-y-1">
          <h2 className="text-base font-bold text-slate-900">Access Restricted</h2>
          <p className="text-xs text-slate-500">
            Staff user <span className="font-semibold text-slate-700">&ldquo;{activeStaff?.name}&rdquo; ({activeStaff?.role?.replace('_', ' ')})</span> does not have permission to view <span className="font-semibold text-slate-700">{title}</span>.
          </p>
        </div>
        <p className="text-[11px] text-slate-400">
          Please contact your Organization Owner or Administrator to grant the <code className="bg-slate-100 px-1 py-0.5 rounded text-slate-600">can_view_financial_reports</code> permission.
        </p>
        <div className="pt-2">
          <Link
            href="/"
            className="inline-flex items-center gap-1.5 px-4 py-2 bg-slate-900 hover:bg-slate-800 text-white rounded-lg text-xs font-semibold shadow-sm transition-colors"
          >
            <ArrowLeft className="w-4 h-4" />
            <span>Return to Billing Counter (F2)</span>
          </Link>
        </div>
      </div>
    </div>
  );
}
