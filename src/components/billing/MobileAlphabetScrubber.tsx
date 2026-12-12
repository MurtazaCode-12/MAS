'use client';

import React, { useRef, useState } from 'react';

interface MobileAlphabetScrubberProps {
  letters: string[];
  activeLetter: string | null;
  availableMap: Record<string, number | undefined>;
  onSelectLetter: (letter: string) => void;
}

/**
 * Right-edge vertical thumb-scrubbing alphabet rail for mobile viewports (<768px).
 * Supports single tap AND continuous touch/pointer drag with a floating letter indicator.
 */
export default function MobileAlphabetScrubber({
  letters,
  activeLetter,
  availableMap,
  onSelectLetter,
}: MobileAlphabetScrubberProps) {
  const railRef = useRef<HTMLDivElement>(null);
  const [scrubLetter, setScrubLetter] = useState<string | null>(null);
  const isPointerDownRef = useRef(false);

  const pickLetterAtY = (clientY: number) => {
    const rail = railRef.current;
    if (!rail || letters.length === 0) return;
    const rect = rail.getBoundingClientRect();
    const ratio = Math.min(1, Math.max(0, (clientY - rect.top) / Math.max(1, rect.height)));
    const idx = Math.min(letters.length - 1, Math.floor(ratio * letters.length));
    const candidate = letters[idx];
    setScrubLetter(candidate);

    if (availableMap[candidate] !== undefined) {
      onSelectLetter(candidate);
      return;
    }

    // Snap cleanly to nearest letter with entries so continuous scrubbing never feels stuck
    for (let offset = 1; offset < letters.length; offset++) {
      const next = letters[idx + offset];
      if (next && availableMap[next] !== undefined) {
        onSelectLetter(next);
        return;
      }
      const prev = letters[idx - offset];
      if (prev && availableMap[prev] !== undefined) {
        onSelectLetter(prev);
        return;
      }
    }
  };

  return (
    <div
      ref={railRef}
      aria-label="Mobile A to Z Thumb Scrubber"
      onPointerDown={(e) => {
        isPointerDownRef.current = true;
        try {
          (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
        } catch {
          // Safe fallback on unsupported browsers
        }
        pickLetterAtY(e.clientY);
      }}
      onPointerMove={(e) => {
        if (!isPointerDownRef.current) return;
        pickLetterAtY(e.clientY);
      }}
      onPointerUp={(e) => {
        isPointerDownRef.current = false;
        setScrubLetter(null);
        try {
          (e.currentTarget as HTMLElement).releasePointerCapture(e.pointerId);
        } catch {
          // Ignore
        }
      }}
      onPointerCancel={() => {
        isPointerDownRef.current = false;
        setScrubLetter(null);
      }}
      onTouchStart={(e) => {
        if (e.touches[0]) pickLetterAtY(e.touches[0].clientY);
      }}
      onTouchMove={(e) => {
        if (e.touches[0]) pickLetterAtY(e.touches[0].clientY);
      }}
      onTouchEnd={() => setScrubLetter(null)}
      className="md:hidden absolute right-1 top-2 bottom-2 z-20 w-7 py-1 flex flex-col items-center justify-between bg-white/95 border border-[#E2E8F0] rounded-full shadow-sm touch-none select-none"
    >
      {scrubLetter && (
        <div className="absolute right-9 top-1/2 -translate-y-1/2 w-11 h-11 rounded-xl bg-[#1E40AF] text-white font-mono font-bold text-lg flex items-center justify-center shadow-lg pointer-events-none">
          {scrubLetter}
        </div>
      )}

      {letters.map((letter) => {
        const hasEntries = availableMap[letter] !== undefined;
        const isLit = (scrubLetter || activeLetter) === letter;
        return (
          <span
            key={letter}
            className={`w-5 h-3.5 flex items-center justify-center text-[9px] font-mono font-bold rounded ${
              isLit
                ? 'bg-[#1E40AF] text-white'
                : hasEntries
                ? 'text-[#0F172A]'
                : 'text-slate-300'
            }`}
          >
            {letter}
          </span>
        );
      })}
    </div>
  );
}
