'use client';

import React, { useState, useMemo } from 'react';
import { MapPin, User, Phone } from 'lucide-react';
import { useMasterData } from '@/context/MasterDataContext';
import { formatINR } from '@/lib/formatters';
import EmptyState from '@/components/ui/EmptyState';

export default function AreasPage() {
  const { parties } = useMasterData();

  const areaSummaries = useMemo(() => {
    const groups = new Map<
      string,
      {
        id: string;
        name: string;
        customerCount: number;
        totalLimitPaise: number;
        totalOutstandingPaise: number;
      }
    >();

    for (const p of parties) {
      const areaKey = (p.area_name || p.main_area || p.district_name || 'General Route').trim();
      const curr = groups.get(areaKey) || {
        id: areaKey,
        name: areaKey,
        customerCount: 0,
        totalLimitPaise: 0,
        totalOutstandingPaise: 0,
      };
      curr.customerCount += 1;
      curr.totalLimitPaise += Number(p.credit_limit_paise || 0);
      curr.totalOutstandingPaise += Math.max(0, Number(p.current_balance_paise || 0));
      groups.set(areaKey, curr);
    }

    return Array.from(groups.values()).sort((a, b) => b.totalOutstandingPaise - a.totalOutstandingPaise);
  }, [parties]);

  const [selectedAreaId, setSelectedAreaId] = useState<string>('');
  const activeAreaKey = selectedAreaId && areaSummaries.some((a) => a.id === selectedAreaId)
    ? selectedAreaId
    : areaSummaries[0]?.id || '';

  const selectedArea = areaSummaries.find((a) => a.id === activeAreaKey);
  const areaParties = useMemo(
    () =>
      parties.filter(
        (p) => (p.area_name || p.main_area || p.district_name || 'General Route').trim() === activeAreaKey
      ),
    [parties, activeAreaKey]
  );

  const totalOutstandingAll = areaSummaries.reduce((acc, a) => acc + a.totalOutstandingPaise, 0);

  return (
    <div className="flex-1 bg-[#F8FAFC] p-4 sm:p-6 flex flex-col overflow-y-auto text-xs">
      <div className="bg-white border border-[#E2E8F0] rounded-[6px] p-4 mb-4 flex flex-wrap justify-between items-center gap-4">
        <div>
          <div className="flex items-center space-x-2">
            <MapPin className="w-5 h-5 text-[#2563EB]" />
            <h1 className="text-base font-semibold text-[#0F172A]">Area &amp; Route-Wise Receivables</h1>
          </div>
          <p className="text-[#475569] mt-1">
            Live party balances and credit exposures grouped by route and locality.
          </p>
        </div>

        <div className="bg-[#F8FAFC] border border-[#E2E8F0] px-4 py-2 rounded-[6px] flex items-center space-x-3">
          <span className="text-[#475569] font-medium">Total Market Outstanding:</span>
          <span className="font-mono font-bold text-base text-[#0F172A] tabular-nums">
            {formatINR(totalOutstandingAll)}
          </span>
        </div>
      </div>

      {areaSummaries.length === 0 ? (
        <div className="bg-white border border-[#E2E8F0] rounded-[6px] p-6">
          <EmptyState
            variant="empty"
            title="No customer areas found yet"
            description="Create parties with Main Area / Route tags to view route-wise receivables."
          />
        </div>
      ) : (
        <>
          <div className="grid grid-cols-1 md:grid-cols-3 gap-3 mb-4">
            {areaSummaries.map((area) => {
              const isSelected = area.id === activeAreaKey;
              return (
                <div
                  key={area.id}
                  onClick={() => setSelectedAreaId(area.id)}
                  className={`p-4 rounded-[6px] border cursor-pointer transition-colors ${
                    isSelected
                      ? 'bg-[#EFF6FF] border-[#2563EB]'
                      : 'bg-white border-[#E2E8F0] hover:bg-[#F1F5F9]'
                  }`}
                >
                  <div className="flex justify-between items-start mb-2">
                    <span className="font-semibold text-sm text-[#0F172A]">{area.name}</span>
                    <span className="bg-[#F1F5F9] text-[#475569] font-semibold px-2 py-0.5 rounded text-[11px]">
                      {area.customerCount} Parties
                    </span>
                  </div>
                  <div className="pt-2 border-t border-[#E2E8F0] flex justify-between items-center">
                    <span className="text-[#475569]">Outstanding:</span>
                    <span className="font-mono font-bold text-sm text-[#0F172A] tabular-nums">
                      {formatINR(area.totalOutstandingPaise)}
                    </span>
                  </div>
                </div>
              );
            })}
          </div>

          <div className="bg-white border border-[#E2E8F0] rounded-[6px] overflow-hidden">
            <div className="bg-[#F8FAFC] px-4 py-2.5 border-b border-[#E2E8F0] flex justify-between items-center">
              <h2 className="font-semibold text-[#0F172A]">
                Customers in {selectedArea?.name || 'Route'} ({areaParties.length})
              </h2>
            </div>
            <table className="w-full text-left border-collapse text-xs">
              <thead>
                <tr className="border-b border-[#E2E8F0] text-[11px] font-semibold text-[#475569] bg-white">
                  <th className="py-2.5 px-4">Code</th>
                  <th className="py-2.5 px-4">Customer Name</th>
                  <th className="py-2.5 px-4">Phone</th>
                  <th className="py-2.5 px-4 text-right tabular-nums">Credit Limit</th>
                  <th className="py-2.5 px-4 text-right tabular-nums">Outstanding Balance</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#E2E8F0]">
                {areaParties.map((p) => (
                  <tr key={p.id} className="h-[44px] hover:bg-[#F1F5F9]">
                    <td className="py-2 px-4 font-mono text-[#475569]">{p.ac_code || p.code}</td>
                    <td className="py-2 px-4 font-semibold text-[#0F172A]">
                      <div className="flex items-center space-x-2">
                        <User className="w-3.5 h-3.5 text-[#64748B]" />
                        <span>{p.name}</span>
                      </div>
                    </td>
                    <td className="py-2 px-4 font-mono text-[#475569]">
                      <div className="flex items-center space-x-1">
                        <Phone className="w-3 h-3 text-[#94A3B8]" />
                        <span>{p.whatsapp_no || p.phone || '—'}</span>
                      </div>
                    </td>
                    <td className="py-2 px-4 text-right font-mono tabular-nums text-[#475569]">
                      {p.credit_limit_paise > 0 ? formatINR(p.credit_limit_paise) : '—'}
                    </td>
                    <td className="py-2 px-4 text-right font-mono font-bold tabular-nums text-[#0F172A]">
                      {formatINR(Math.abs(p.current_balance_paise || 0))} {(p.current_balance_paise || 0) < 0 ? 'Cr' : 'Dr'}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      )}
    </div>
  );
}
