'use client';

import React, { useState, useEffect, useRef, useMemo } from 'react';
import { X, Search, UserCheck, AlertTriangle, UserPlus } from 'lucide-react';
import { CachedParty } from '@/lib/offline-store';
import { formatINR } from '@/lib/money';

interface CustomerSelectModalProps {
  parties: CachedParty[];
  selectedPartyId: string;
  onSelect: (party: CachedParty) => void;
  onCreateNew?: (initialName?: string) => void;
  onClose: () => void;
}

export default function CustomerSelectModal({
  parties,
  selectedPartyId,
  onSelect,
  onCreateNew,
  onClose,
}: CustomerSelectModalProps) {
  const [query, setQuery] = useState('');
  const [selectedIndex, setSelectedIndex] = useState(0);
  const searchInputRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLDivElement>(null);

  const filteredParties = useMemo(() => {
    const q = query.trim().toLowerCase();
    const list = [...parties];
    if (!q) {
      return list.sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: 'base' }));
    }
    const startsWithList: CachedParty[] = [];
    const containsList: CachedParty[] = [];
    for (const p of list) {
      const nameMatch = p.name.toLowerCase().startsWith(q) || (p.code && p.code.toLowerCase().startsWith(q));
      const tradeMatch = p.trade_name && p.trade_name.toLowerCase().startsWith(q);
      const phoneMatch = p.phone && p.phone.startsWith(q);
      if (nameMatch || tradeMatch || phoneMatch) {
        startsWithList.push(p);
      } else if (
        p.name.toLowerCase().includes(q) ||
        (p.code && p.code.toLowerCase().includes(q)) ||
        (p.phone && p.phone.includes(q)) ||
        (p.area_name && p.area_name.toLowerCase().includes(q)) ||
        (p.district_name && p.district_name.toLowerCase().includes(q)) ||
        (p.trade_name && p.trade_name.toLowerCase().includes(q))
      ) {
        containsList.push(p);
      }
    }
    startsWithList.sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: 'base' }));
    containsList.sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: 'base' }));
    return [...startsWithList, ...containsList];
  }, [parties, query]);

  useEffect(() => {
    searchInputRef.current?.focus();
  }, []);

  useEffect(() => {
    setSelectedIndex(0);
  }, [query]);

  // Auto-scroll selected row smoothly within modal container on Arrow Up / Down
  useEffect(() => {
    if (listRef.current) {
      const container = listRef.current;
      const el = document.getElementById(`modal-party-item-${selectedIndex}`);
      if (el) {
        const cTop = container.scrollTop;
        const cBottom = cTop + container.clientHeight;
        const eTop = el.offsetTop;
        const eBottom = eTop + el.offsetHeight;
        if (eTop < cTop) {
          container.scrollTop = eTop;
        } else if (eBottom > cBottom) {
          container.scrollTop = eBottom - container.clientHeight;
        }
      }
    }
  }, [selectedIndex]);

  const handleKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      setSelectedIndex((prev) => (prev < filteredParties.length - 1 ? prev + 1 : prev));
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      setSelectedIndex((prev) => (prev > 0 ? prev - 1 : 0));
    } else if (e.key === 'Enter') {
      e.preventDefault();
      if (filteredParties.length > 0 && filteredParties[selectedIndex]) {
        onSelect(filteredParties[selectedIndex]);
      } else if (onCreateNew) {
        onCreateNew(query);
      }
    } else if (e.key === 'Escape') {
      e.preventDefault();
      onClose();
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50">
      <div 
        className="bg-white rounded-lg shadow-xl border border-slate-300 w-full max-w-2xl overflow-hidden flex flex-col max-h-[80vh]"
        onKeyDown={handleKeyDown}
      >
        {/* Header */}
        <div className="bg-slate-800 text-white px-4 py-2.5 flex items-center justify-between">
          <div className="flex items-center space-x-2">
            <UserCheck className="w-4 h-4 text-blue-400" />
            <span className="font-semibold text-sm">Select Customer / Party (F4)</span>
          </div>
          <div className="flex items-center space-x-2">
            {onCreateNew && (
              <button
                type="button"
                onClick={() => onCreateNew(query)}
                className="bg-blue-600 hover:bg-blue-700 text-white text-xs px-2.5 py-1 rounded font-semibold flex items-center space-x-1 transition-colors"
              >
                <UserPlus className="w-3.5 h-3.5" />
                <span>+ New Customer</span>
              </button>
            )}
            <button onClick={onClose} className="text-slate-400 hover:text-white p-1">
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>

        {/* Search Input */}
        <div className="p-3 bg-slate-100 border-b border-slate-200">
          <div className="relative">
            <Search className="absolute left-3 top-2.5 w-4 h-4 text-slate-400" />
            <input
              ref={searchInputRef}
              type="text"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Type customer name, phone, area, or code... (Press Enter to select)"
              className="w-full pl-9 pr-4 py-2 bg-white border border-slate-300 rounded text-xs focus:border-blue-600 focus:ring-1 focus:ring-blue-600 font-medium"
            />
          </div>
        </div>

        {/* Customer List */}
        <div ref={listRef} className="flex-1 overflow-y-auto divide-y divide-slate-200 text-xs">
          {filteredParties.length === 0 ? (
            <div className="p-8 text-center text-slate-500 space-y-3">
              <p>No matching customers or parties found for &ldquo;{query}&rdquo;.</p>
              {onCreateNew && (
                <button
                  type="button"
                  onClick={() => onCreateNew(query)}
                  className="bg-blue-600 hover:bg-blue-700 text-white px-4 py-1.5 rounded-lg font-bold text-xs inline-flex items-center space-x-1.5 shadow-sm"
                >
                  <UserPlus className="w-4 h-4" />
                  <span>Create &ldquo;{query || 'New Customer'}&rdquo; (Press Enter)</span>
                </button>
              )}
            </div>
          ) : (
            filteredParties.map((party, index) => {
              const isSelected = index === selectedIndex;
              const isCurrent = party.id === selectedPartyId;
              const hasCreditWarning =
                party.credit_limit_paise > 0 &&
                party.current_balance_paise >= party.credit_limit_paise * 0.9;

              return (
                <div
                  key={party.id}
                  id={`modal-party-item-${index}`}
                  onClick={() => onSelect(party)}
                  className={`p-3 flex items-center justify-between cursor-pointer transition-colors ${
                    isSelected
                      ? 'bg-blue-100 text-slate-900 border-l-4 border-blue-600'
                      : isCurrent
                      ? 'bg-blue-50/60'
                      : 'hover:bg-slate-100'
                  }`}
                >
                  <div className="space-y-1">
                    <div className="flex items-center space-x-2">
                      <span className="font-semibold text-slate-900">{party.name}</span>
                      {party.trade_name && party.trade_name !== party.name && (
                        <span className="text-slate-500 text-[11px]">({party.trade_name})</span>
                      )}
                      <span className="bg-slate-200 text-slate-700 px-1.5 py-0.2 rounded font-mono text-[10px]">
                        {party.code}
                      </span>
                      {party.gst_status && (
                        <span className={`text-[9px] px-1.5 py-0.5 rounded font-bold uppercase ${
                          party.gst_status === 'ACTIVE' ? 'bg-emerald-100 text-emerald-800' : 'bg-red-100 text-red-800'
                        }`}>
                          {party.gst_status}
                        </span>
                      )}
                    </div>

                    <div className="flex items-center space-x-3 text-slate-500 text-[11px] flex-wrap">
                      {party.district_name && (
                        <span className="font-semibold text-blue-700 bg-blue-50 px-1.5 py-0.5 rounded text-[10px]">
                          {party.district_name}
                        </span>
                      )}
                      <span>Area: <strong className="text-slate-700">{party.area_name || 'Counter'}</strong></span>
                      {party.phone && <span>Ph: <strong className="text-slate-700">{party.phone}</strong></span>}
                      {party.gstin && <span>GSTIN: <strong className="font-mono text-slate-700">{party.gstin}</strong></span>}
                    </div>
                  </div>

                  {/* Financial Stats */}
                  <div className="text-right space-y-1">
                    <div>
                      <span className="text-slate-500 text-[11px] mr-1.5">Outstanding:</span>
                      <span
                        className={`font-mono font-bold ${
                          party.current_balance_paise > 0 ? 'text-amber-700' : 'text-slate-700'
                        }`}
                      >
                        {formatINR(party.current_balance_paise)}
                      </span>
                    </div>

                    <div className="text-[11px] text-slate-500">
                      Limit: <span className="font-mono">{formatINR(party.credit_limit_paise)}</span>
                      {hasCreditWarning && (
                        <span className="inline-flex items-center text-red-600 ml-1 font-semibold" title="Near or exceeding credit limit!">
                          <AlertTriangle className="w-3 h-3 ml-0.5 inline" />
                        </span>
                      )}
                    </div>
                  </div>
                </div>
              );
            })
          )}
        </div>

        {/* Footer */}
        <div className="bg-slate-100 px-4 py-2 border-t border-slate-200 flex justify-between items-center text-xs text-slate-600">
          <span>Use <strong>&uarr;&darr;</strong> arrows to navigate, <strong>Enter</strong> to select, <strong>Esc</strong> to close</span>
          <button
            onClick={onClose}
            className="bg-slate-700 hover:bg-slate-800 text-white text-xs px-3 py-1 rounded"
          >
            Cancel (Esc)
          </button>
        </div>
      </div>
    </div>
  );
}
