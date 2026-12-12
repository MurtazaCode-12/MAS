'use client';

import { useState, useEffect } from 'react';

export interface BankAccountDetails {
  bankName: string;
  accountName: string;
  accountNumber: string;
  ifscCode: string;
  branchName: string;
  upiId?: string;
}

export interface BusinessAddress {
  line1: string;
  line2?: string;
  city: string;
  state: string;
  stateCode: string; // e.g. '27' for Maharashtra
  pincode: string;
}

export interface BusinessIdentity {
  tradeName: string;
  legalName: string;
  gstin: string;
  pan: string;
  phone: string;
  email: string;
  website?: string;
  address: BusinessAddress;
  bankDetails: BankAccountDetails;
  termsAndConditions: string[];
}

export const DEFAULT_BUSINESS_IDENTITY: BusinessIdentity = {
  tradeName: 'MCODES ELECTRICALS & DISTRIBUTION',
  legalName: 'MCODES TECHNOLOGIES PRIVATE LIMITED',
  gstin: '27AAACM1234F1Z5',
  pan: 'AAACM1234F',
  phone: '+91 98200 12345 / 022-28901234',
  email: 'accounts@mcodes.in',
  website: 'www.mcodes.in',
  address: {
    line1: 'Plot 42, Commercial Zone, LBS Marg',
    line2: 'Bhandup West, Near Station',
    city: 'Mumbai',
    state: 'Maharashtra',
    stateCode: '27',
    pincode: '400078',
  },
  bankDetails: {
    bankName: 'HDFC Bank Ltd',
    accountName: 'MCODES TECHNOLOGIES PVT LTD',
    accountNumber: '50200088991122',
    ifscCode: 'HDFC0000123',
    branchName: 'Fort Corporate Branch, Mumbai',
    upiId: 'mcodes@hdfcbank',
  },
  termsAndConditions: [
    'Certified that the particulars given above are true and correct.',
    'Goods once sold will not be accepted back or exchanged.',
    'Interest @ 18% p.a. will be charged if payment is delayed beyond 30 days.',
    'Subject to local Mumbai jurisdiction only.',
  ],
};

const STORAGE_KEY = 'mas_business_identity';

export function getBusinessIdentity(): BusinessIdentity {
  if (typeof window === 'undefined') return DEFAULT_BUSINESS_IDENTITY;
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (raw) {
      return { ...DEFAULT_BUSINESS_IDENTITY, ...JSON.parse(raw) };
    }
  } catch (e) {
    console.warn('Failed to parse saved business identity, falling back to default:', e);
  }
  return DEFAULT_BUSINESS_IDENTITY;
}

export function saveBusinessIdentity(identity: BusinessIdentity): void {
  if (typeof window === 'undefined') return;
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(identity));
    window.dispatchEvent(new Event('business_identity_updated'));
  } catch (e) {
    console.error('Failed to save business identity:', e);
  }
}

/**
 * Reactive React hook for accessing and updating the active Business Identity
 */
export function useBusinessIdentity(): {
  business: BusinessIdentity;
  updateBusiness: (updated: Partial<BusinessIdentity>) => void;
  resetToDefault: () => void;
} {
  const [business, setBusiness] = useState<BusinessIdentity>(DEFAULT_BUSINESS_IDENTITY);

  useEffect(() => {
    setBusiness(getBusinessIdentity());

    const handleUpdate = () => {
      setBusiness(getBusinessIdentity());
    };

    window.addEventListener('business_identity_updated', handleUpdate);
    return () => window.removeEventListener('business_identity_updated', handleUpdate);
  }, []);

  const updateBusiness = (updated: Partial<BusinessIdentity>) => {
    const next = { ...business, ...updated };
    setBusiness(next);
    saveBusinessIdentity(next);
  };

  const resetToDefault = () => {
    setBusiness(DEFAULT_BUSINESS_IDENTITY);
    saveBusinessIdentity(DEFAULT_BUSINESS_IDENTITY);
  };

  return { business, updateBusiness, resetToDefault };
}
