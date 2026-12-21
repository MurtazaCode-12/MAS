'use client';

import React from 'react';
import { useRouter } from 'next/navigation';
import { X } from 'lucide-react';

interface WorkspaceCloseButtonProps {
  onBeforeClose?: () => boolean | Promise<boolean>;
  className?: string;
  label?: string;
}

export default function WorkspaceCloseButton({
  onBeforeClose,
  className = '',
  label = 'Close',
}: WorkspaceCloseButtonProps) {
  const router = useRouter();

  const handleClick = async () => {
    if (onBeforeClose) {
      const ok = await onBeforeClose();
      if (!ok) return;
    }
    router.push('/');
  };

  return (
    <button
      type="button"
      tabIndex={-1}
      data-enter-skip="true"
      onClick={() => void handleClick()}
      className={`h-9 px-3 rounded-lg border-2 border-slate-300 bg-white hover:bg-rose-50 hover:border-rose-300 text-slate-900 hover:text-rose-900 font-bold text-[15px] inline-flex items-center gap-1.5 cursor-pointer transition-colors whitespace-nowrap shrink-0 ${className}`}
      title="Close and return to MAS home"
    >
      <X className="w-4 h-4 shrink-0" />
      <span>{label}</span>
    </button>
  );
}
