'use client';

import React from 'react';
import { getPartyMonogram } from '@/lib/image-compress';

interface PartyLogoAvatarProps {
  name?: string | null;
  logoUrl?: string | null;
  sizePx?: 28 | 36 | 44 | 56 | 72;
  className?: string;
}

const MONOGRAM_PALETTES = [
  'bg-blue-50 text-[#1E40AF] border-blue-200',
  'bg-indigo-50 text-indigo-800 border-indigo-200',
  'bg-emerald-50 text-[#059669] border-emerald-200',
  'bg-slate-100 text-slate-800 border-slate-300',
];

export function PartyLogoAvatar({
  name,
  logoUrl,
  sizePx = 28,
  className = '',
}: PartyLogoAvatarProps) {
  const cleanName = (name || '').trim();
  const paletteIdx =
    cleanName.split('').reduce((acc, ch) => acc + ch.charCodeAt(0), 0) % MONOGRAM_PALETTES.length;
  const palette = MONOGRAM_PALETTES[paletteIdx];

  const sizeClass =
    sizePx === 28
      ? 'w-7 h-7 text-[11px]'
      : sizePx === 36
      ? 'w-9 h-9 text-xs'
      : sizePx === 44
      ? 'w-11 h-11 text-sm'
      : sizePx === 56
      ? 'w-14 h-14 text-base'
      : 'w-[72px] h-[72px] text-lg';

  if (logoUrl) {
    return (
      <div
        className={`${sizeClass} rounded-lg border border-[#E2E8F0] bg-white overflow-hidden flex items-center justify-center shrink-0 ${className}`}
      >
        <img
          src={logoUrl}
          alt={cleanName || 'Company Logo'}
          className="w-full h-full object-contain"
          loading="lazy"
        />
      </div>
    );
  }

  return (
    <div
      className={`${sizeClass} rounded-lg border font-bold flex items-center justify-center shrink-0 tracking-tight ${palette} ${className}`}
      aria-hidden="true"
    >
      {getPartyMonogram(cleanName)}
    </div>
  );
}

export default PartyLogoAvatar;
