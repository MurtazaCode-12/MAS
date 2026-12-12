'use client';

import React from 'react';
import Link from 'next/link';
import { ArrowLeft, Clock } from 'lucide-react';

interface ModuleComingSoonProps {
  moduleName: string;
  description?: string;
  alternativeHref?: string;
  alternativeLabel?: string;
}

/**
 * Flat hairline placeholder shown when a user navigates directly to a module
 * gated behind FEATURE_FLAGS so no prototype mock data renders.
 */
export default function ModuleComingSoon({
  moduleName,
  description,
  alternativeHref,
  alternativeLabel,
}: ModuleComingSoonProps) {
  return (
    <div className="flex-1 bg-[#F8FAFC] p-6 flex items-center justify-center">
      <div className="w-full max-w-lg bg-white border border-[#E2E8F0] rounded-[6px] p-6 space-y-4">
        <div className="flex items-start gap-3">
          <div className="w-10 h-10 rounded-[6px] border border-[#E2E8F0] bg-[#EFF6FF] flex items-center justify-center shrink-0">
            <Clock className="w-5 h-5 text-[#2563EB]" />
          </div>
          <div className="min-w-0">
            <span className="inline-flex items-center px-2 py-0.5 rounded-full border border-[#E2E8F0] bg-[#F8FAFC] text-[#475569] text-[11px] font-semibold uppercase tracking-wide">
              Module Not Enabled
            </span>
            <h1 className="text-[16px] font-semibold text-[#0F172A] mt-1.5">
              {moduleName}
            </h1>
            <p className="text-[14px] text-[#475569] mt-1 leading-relaxed">
              {description ||
                `${moduleName} is scheduled for an upcoming release and is disabled in your current workspace so all reports and ledgers stay 100% live.`}
            </p>
          </div>
        </div>

        <div className="pt-3 border-t border-[#E2E8F0] flex flex-wrap items-center gap-2.5">
          <Link
            href="/"
            className="h-10 px-4 rounded-[6px] bg-[#2563EB] hover:bg-[#1D4ED8] text-white text-[14px] font-medium inline-flex items-center gap-2 transition-colors"
          >
            <ArrowLeft className="w-4 h-4" />
            <span>Back to Billing (F2)</span>
          </Link>

          {alternativeHref && alternativeLabel && (
            <Link
              href={alternativeHref}
              className="h-10 px-4 rounded-[6px] bg-white hover:bg-[#F1F5F9] border border-[#E2E8F0] text-[#0F172A] text-[14px] font-medium inline-flex items-center transition-colors"
            >
              {alternativeLabel}
            </Link>
          )}
        </div>
      </div>
    </div>
  );
}
