'use client';

import React, { useEffect } from 'react';
import { X, UserPlus } from 'lucide-react';
import { CachedParty } from '@/lib/offline-store';
import { INITIAL_MOCK_STORE } from '@/lib/mock-data';
import { useTenantConfig } from '@/context/TenantConfigContext';
import { useMasterData } from '@/context/MasterDataContext';
import PartyRegistrationForm from '@/components/customers/PartyRegistrationForm';

interface QuickCreateCustomerModalProps {
  initialName?: string;
  onCreated: (newParty: CachedParty) => void;
  onClose: () => void;
}

export default function QuickCreateCustomerModal({
  initialName = '',
  onCreated,
  onClose,
}: QuickCreateCustomerModalProps) {
  const { activeStore, isReadOnlyLicense } = useTenantConfig();
  const { parties, setPartiesState } = useMasterData();
  const activeStoreId = activeStore?.id || INITIAL_MOCK_STORE.id;

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [onClose]);

  return (
    <div className="fixed inset-0 bg-slate-900/60 backdrop-blur-[1px] z-50 flex items-center justify-center p-3 sm:p-4 text-xs select-none">
      <div className="bg-white rounded-[6px] border border-[#E2E8F0] shadow-2xl w-full max-w-5xl max-h-[92vh] overflow-hidden flex flex-col animate-in zoom-in-95 duration-150">
        {/* Flat Commercial Modal Header */}
        <div className="bg-white border-b border-[#E2E8F0] px-5 py-3.5 flex items-center justify-between shrink-0">
          <div className="flex items-center space-x-2.5">
            <div className="w-8 h-8 rounded-[6px] bg-[#EFF6FF] border border-[#DBEAFE] flex items-center justify-center text-[#2563EB]">
              <UserPlus className="w-4 h-4" />
            </div>
            <div>
              <h3 className="font-semibold text-sm text-[#0F172A]">+ New Account — Party Registration</h3>
              <p className="text-[11px] text-[#475569]">
                Clean registration &bull; Auto GSTIN verification &bull; Auto-saved Area &amp; immediately selectable in Billing
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="h-9 w-9 flex items-center justify-center rounded-[6px] text-[#475569] hover:text-[#0F172A] hover:bg-[#F1F5F9] transition-colors cursor-pointer"
            title="Close (Esc)"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Shared Scrollable 6-Section Registration Form */}
        <PartyRegistrationForm
          key="new"
          party={null}
          existingParties={parties}
          storeId={activeStoreId}
          initialName={initialName}
          showFooter
          isReadOnly={isReadOnlyLicense}
          submitButtonLabel="Save & Select Account"
          onSaved={async (savedParty) => {
            await setPartiesState((prev) => {
              const exists = prev.some((p) => p.id === savedParty.id);
              return exists ? prev.map((p) => (p.id === savedParty.id ? savedParty : p)) : [savedParty, ...prev];
            });
            onCreated(savedParty);
          }}
          onCancel={onClose}
        />
      </div>
    </div>
  );
}
