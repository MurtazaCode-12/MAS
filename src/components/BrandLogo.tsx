'use client';

import React from 'react';

export type MasLogoVariant = 'light' | 'dark' | 'compact' | 'icon' | 'print';

interface MasLogoProps {
  variant?: MasLogoVariant;
  className?: string;
}

/**
 * Flat Architectural "M" Ledger Monogram + Clean Uppercase MAS Wordmark.
 * Rendered directly on pure white or transparent surfaces with zero heavy header boxes.
 */
export function MasLogo({ variant = 'light', className = '' }: MasLogoProps) {
  const isDarkSurface = variant === 'dark';
  const isCompact = variant === 'compact';
  const isIconOnly = variant === 'icon';
  const isPrint = variant === 'print';

  // Brand palette: Primary Navy (#0F172A on light/print) & Royal Cobalt (#2563EB)
  const navyFill = isDarkSurface ? '#F8FAFC' : '#0F172A';
  const cobaltFill = isDarkSurface ? '#3B82F6' : '#2563EB';
  const bridgeFill = isDarkSurface ? '#60A5FA' : '#2563EB';

  const wordmarkColor = isDarkSurface ? 'text-white' : 'text-[#0F172A]';
  const subLabelColor = isDarkSurface ? 'text-slate-400' : 'text-[#475569]';

  const iconSize = isIconOnly ? 26 : isCompact ? 24 : isPrint ? 30 : 28;

  return (
    <div className={`inline-flex items-center gap-2 select-none ${className}`}>
      <svg
        width={iconSize}
        height={iconSize}
        viewBox="0 0 40 40"
        fill="none"
        xmlns="http://www.w3.org/2000/svg"
        role="img"
        aria-label="MAS Ledger Monogram"
        className="shrink-0"
      >
        {/* Left vertical ascending bar */}
        <rect x="4" y="11" width="6" height="24" rx="1.5" fill={navyFill} />
        {/* Left-to-center diagonal bridge */}
        <path d="M10 11L18.5 22.5V29.5L10 18V11Z" fill={bridgeFill} />
        {/* Center ascending ledger bar */}
        <rect x="17" y="14" width="6" height="21" rx="1.5" fill={cobaltFill} />
        {/* Center-to-right diagonal ascending bridge */}
        <path d="M23 22.5L30 9V16.5L23 29.5V22.5Z" fill={bridgeFill} />
        {/* Tallest right ascending peak bar */}
        <rect x="30" y="7" width="6" height="28" rx="1.5" fill={navyFill} />
      </svg>

      {!isIconOnly && (
        <div className="flex flex-col leading-none">
          <span
            className={`font-semibold tracking-[0.08em] uppercase ${
              isCompact ? 'text-[15px]' : isPrint ? 'text-lg' : 'text-[16px]'
            } ${wordmarkColor}`}
          >
            MAS
          </span>
          {!isCompact && !isIconOnly && isPrint && (
            <span
              className={`text-[9px] font-medium tracking-[0.18em] uppercase mt-0.5 ${subLabelColor}`}
            >
              ACCOUNTING SUITE
            </span>
          )}
        </div>
      )}
    </div>
  );
}

export default MasLogo;
