'use client';

import React, { useState, useEffect } from 'react';
import { useRouter } from 'next/navigation';
import { useQueryClient } from '@tanstack/react-query';
import { useAuth } from '@/context/AuthContext';
import { useTenantConfig, DEFAULT_ENABLED_MODULES } from '@/context/TenantConfigContext';
import { MasLogo } from '@/components/BrandLogo';
import { supabase, isSupabaseConfigured } from '@/lib/supabase';
import { INITIAL_MOCK_STORE } from '@/lib/mock-data';
import { pickOnboardingTargetStore } from '@/lib/onboarding-utils';
import { PASSWORD_POLICY_HINT, validateStrongPassword } from '@/lib/validators';
import {
  STAFF_PIN_POLICY_HINT,
  toSupabaseStaffPassword,
  validateStaffPinOrPassword,
} from '@/lib/staff-auth';
import { 
  Building2, 
  User, 
  CheckCircle2, 
  ArrowRight, 
  ArrowLeft, 
  ShieldCheck, 
  Lock, 
  KeyRound, 
  Landmark, 
  FileText, 
  Upload, 
  AlertCircle, 
  Loader2,
  Search 
} from 'lucide-react';
import { 
  fetchGstinDetails, 
  getStateFromGstin, 
  validateGstinDetailed, 
  GST_STATE_MAP 
} from '@/lib/gstin-utils';

const INDIAN_STATES = [
  { code: '01', name: 'Jammu and Kashmir' },
  { code: '02', name: 'Himachal Pradesh' },
  { code: '03', name: 'Punjab' },
  { code: '06', name: 'Haryana' },
  { code: '07', name: 'Delhi' },
  { code: '08', name: 'Rajasthan' },
  { code: '09', name: 'Uttar Pradesh' },
  { code: '10', name: 'Bihar' },
  { code: '19', name: 'West Bengal' },
  { code: '23', name: 'Madhya Pradesh' },
  { code: '24', name: 'Gujarat' },
  { code: '27', name: 'Maharashtra' },
  { code: '29', name: 'Karnataka' },
  { code: '32', name: 'Kerala' },
  { code: '33', name: 'Tamil Nadu' },
  { code: '36', name: 'Telangana' },
  { code: '37', name: 'Andhra Pradesh' },
];

export default function OnboardingPage() {
  const router = useRouter();
  const queryClient = useQueryClient();
  const { user, profile, refreshProfile } = useAuth();
  const { activeStore, storesList, applyStoreSnapshot, refreshTenantConfig } = useTenantConfig();

  const hasLiveActiveStore = Boolean(
    activeStore?.id &&
      activeStore.id !== INITIAL_MOCK_STORE.id &&
      (storesList.some((s) => s.id === activeStore.id) || !isSupabaseConfigured())
  );

  const isExistingPendingStore = Boolean(
    hasLiveActiveStore &&
      (activeStore.license_status === 'PENDING_ONBOARDING' ||
        activeStore.onboarding_completed === false ||
        profile?.has_completed_onboarding === false ||
        (profile?.store_id && profile.store_id === activeStore.id))
  );

  useEffect(() => {
    if (isSupabaseConfigured() && user?.id) {
      void refreshTenantConfig();
    }
  }, [user?.id, refreshTenantConfig]);

  const [step, setStep] = useState<1 | 2 | 3>(1);
  const [isSaving, setIsSaving] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  // Step 1: Personal Profile
  const [fullName, setFullName] = useState(profile?.full_name || user?.user_metadata?.full_name || '');
  const [phone, setPhone] = useState(profile?.phone || user?.user_metadata?.phone || '');
  const [newPassword, setNewPassword] = useState('');

  // Step 2: Company Profile
  const [companyName, setCompanyName] = useState('');
  const [legalName, setLegalName] = useState('');
  const [tradeName, setTradeName] = useState('');
  const [gstin, setGstin] = useState('');
  const [isFetchingGstin, setIsFetchingGstin] = useState(false);
  const [gstinFeedback, setGstinFeedback] = useState<{ text: string; type: 'success' | 'warning' | 'error' } | null>(null);
  const [stateCode, setStateCode] = useState('27');
  const [stateName, setStateName] = useState('Maharashtra');
  const [city, setCity] = useState('Mumbai');
  const [fullAddress, setFullAddress] = useState('');
  const [pincode, setPincode] = useState('400001');

  // Bank Details
  const [bankName, setBankName] = useState('State Bank of India');
  const [accountNumber, setAccountNumber] = useState('');
  const [ifscCode, setIfscCode] = useState('');
  const [branchName, setBranchName] = useState('');
  const [upiId, setUpiId] = useState('');

  // Logo & Prefixes & Stock Tracking
  const [logoBase64, setLogoBase64] = useState<string | null>(null);
  const [invoicePrefix, setInvoicePrefix] = useState('INV');
  const [memoPrefix, setMemoPrefix] = useState('EST');
  const [trackStock, setTrackStock] = useState<boolean>(true);

  useEffect(() => {
    if (!fullName && (profile?.full_name || user?.user_metadata?.full_name)) {
      setFullName(profile?.full_name || user?.user_metadata?.full_name || '');
    }
    if (!phone && (profile?.phone || user?.user_metadata?.phone)) {
      setPhone(profile?.phone || user?.user_metadata?.phone || '');
    }
  }, [profile?.full_name, profile?.phone, user?.user_metadata?.full_name, user?.user_metadata?.phone]);

  useEffect(() => {
    if (!isExistingPendingStore || !activeStore) return;
    if (!companyName && activeStore.name) setCompanyName(activeStore.name);
    if (!legalName && activeStore.legal_name) setLegalName(activeStore.legal_name);
    if (!tradeName && activeStore.trade_name) setTradeName(activeStore.trade_name);
    if (!gstin && activeStore.gstin) setGstin(activeStore.gstin);
    if (activeStore.state_code) setStateCode(activeStore.state_code);
    if (activeStore.state) setStateName(activeStore.state);
    if (activeStore.city) setCity(activeStore.city);
    if (!fullAddress && activeStore.full_address) setFullAddress(activeStore.full_address);
    if (typeof activeStore.track_stock === 'boolean') setTrackStock(activeStore.track_stock);
  }, [isExistingPendingStore, activeStore]);

  // Step 3: Security & Approval PIN
  const [approvalPin, setApprovalPin] = useState('');
  const [confirmPin, setConfirmPin] = useState('');

  // Auto-fill state from GSTIN
  const handleGstinChange = (val: string) => {
    const clean = val.toUpperCase().replace(/\s+/g, '');
    setGstin(clean);
    setGstinFeedback(null);
    if (clean.length >= 2) {
      const detected = getStateFromGstin(clean);
      if (detected) {
        setStateCode(detected.stateCode);
        setStateName(detected.state);
      } else {
        const code = clean.substring(0, 2);
        const match = INDIAN_STATES.find((s) => s.code === code);
        if (match) {
          setStateCode(match.code);
          setStateName(match.name);
        }
      }
    }
  };

  const gstinValidation = gstin.trim().length > 0 ? validateGstinDetailed(gstin) : null;

  const handleFetchOnboardingGstin = async () => {
    const clean = gstin.trim().toUpperCase();
    const check = validateGstinDetailed(clean);
    if (!check.valid) {
      setGstinFeedback({
        type: 'error',
        text: check.reason || 'Invalid GSTIN format or Mod-36 checksum.',
      });
      return;
    }

    setIsFetchingGstin(true);
    setGstinFeedback(null);
    try {
      const res = await fetchGstinDetails(clean);
      if (res.success) {
        if (res.tradeName && !companyName.trim()) setCompanyName(res.tradeName);
        if (res.tradeName) setTradeName(res.tradeName);
        if (res.legalName) setLegalName(res.legalName);
        if (res.stateCode) setStateCode(res.stateCode);
        if (res.stateName || res.state) setStateName(res.stateName || res.state || GST_STATE_MAP[res.stateCode || '27'] || stateName);
        if (res.city || res.district) setCity(res.city || res.district || '');
        if (res.pincode) setPincode(res.pincode);
        const combinedAddr =
          res.fullAddress || [res.addressLine1, res.addressLine2, res.city || res.district].filter(Boolean).join(', ');
        if (combinedAddr) setFullAddress(combinedAddr);

        if (res.source === 'local_fallback') {
          setGstinFeedback({
            type: 'warning',
            text: res.warning || 'State & PAN extracted locally. Please enter company name manually.',
          });
        } else {
          setGstinFeedback({
            type: 'success',
            text: `Verified (${res.source === 'cache' ? '30d Cache' : 'Live GSTN'}): ${res.legalName || res.tradeName} • Status: ${res.gstStatus || 'ACTIVE'}`,
          });
        }
      } else {
        setGstinFeedback({
          type: 'error',
          text: res.errorMessage || 'Could not verify GSTIN. Please check the number.',
        });
      }
    } catch (err: any) {
      setGstinFeedback({
        type: 'error',
        text: err?.message || 'Error contacting GSTIN verification service.',
      });
    } finally {
      setIsFetchingGstin(false);
    }
  };

  const handleLogoUpload = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;

    if (file.size > 50 * 1024) {
      setErrorMsg('Logo size must be less than 50 KB.');
      return;
    }

    const reader = new FileReader();
    reader.onload = () => {
      setLogoBase64(reader.result as string);
    };
    reader.readAsDataURL(file);
  };

  const handleNextStep1 = (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMsg(null);
    if (!fullName.trim()) {
      setErrorMsg('Full Name is required.');
      return;
    }
    const isSimpleOwner =
      profile?.auth_mode === 'STAFF_SIMPLE' || user?.user_metadata?.auth_mode === 'STAFF_SIMPLE';
    if (newPassword.trim()) {
      if (isSimpleOwner) {
        const pinCheck = validateStaffPinOrPassword(newPassword);
        if (!pinCheck.valid) {
          setErrorMsg(pinCheck.reason || STAFF_PIN_POLICY_HINT);
          return;
        }
      } else {
        const pwCheck = validateStrongPassword(newPassword);
        if (!pwCheck.valid) {
          setErrorMsg(pwCheck.reason || PASSWORD_POLICY_HINT);
          return;
        }
      }
    }
    setStep(2);
  };

  const handleNextStep2 = (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMsg(null);
    if (!companyName.trim()) {
      setErrorMsg('Company Name is required.');
      return;
    }
    if (gstin.trim()) {
      const check = validateGstinDetailed(gstin.trim());
      if (!check.valid) {
        setErrorMsg(check.reason || 'Please enter a valid 15-character GSTIN or leave it blank.');
        return;
      }
    }
    setStep(3);
  };

  const handleFinalSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMsg(null);

    const cleanPin = approvalPin.trim();
    if (cleanPin) {
      if (cleanPin.length < 4 || cleanPin.length > 6 || !/^\d+$/.test(cleanPin)) {
        setErrorMsg('Approval PIN must be 4 to 6 numeric digits.');
        return;
      }
      if (cleanPin !== confirmPin.trim()) {
        setErrorMsg('Approval PIN confirmation does not match.');
        return;
      }
    }

    const isSimpleOwner =
      profile?.auth_mode === 'STAFF_SIMPLE' || user?.user_metadata?.auth_mode === 'STAFF_SIMPLE';
    const cleanPassword = newPassword.trim();
    if (cleanPassword) {
      if (isSimpleOwner) {
        const pinCheck = validateStaffPinOrPassword(cleanPassword);
        if (!pinCheck.valid) {
          setErrorMsg(pinCheck.reason || STAFF_PIN_POLICY_HINT);
          return;
        }
      } else {
        const pwCheck = validateStrongPassword(cleanPassword);
        if (!pwCheck.valid) {
          setErrorMsg(pwCheck.reason || PASSWORD_POLICY_HINT);
          return;
        }
      }
    }

    setIsSaving(true);
    try {
      if (!isSupabaseConfigured() || !supabase) {
        await refreshProfile({ silent: true });
        router.replace('/');
        return;
      }

      const { data: authData, error: authUserErr } = await supabase.auth.getUser();
      if (authUserErr && !user) {
        throw new Error(authUserErr.message || 'Active authenticated session required.');
      }
      const effectiveUser = authData?.user || user;
      const effectiveUserId = effectiveUser?.id || profile?.id;
      const effectiveEmail = effectiveUser?.email || profile?.email || '';
      if (!effectiveUserId) {
        throw new Error('Your login session expired. Please sign in again.');
      }

      // 1. Optional password update ONLY when user entered a new password (silent refresh preserves wizard state)
      if (cleanPassword) {
        const { error: pwErr } = await supabase.auth.updateUser({
          password: isSimpleOwner ? toSupabaseStaffPassword(cleanPassword) : cleanPassword,
        });
        if (pwErr) {
          throw new Error(pwErr.message || 'Failed to update password.');
        }
      }

      const cleanBankDetails = {
        bank_name: bankName.trim(),
        account_number: accountNumber.trim(),
        ifsc_code: ifscCode.trim(),
        branch_name: branchName.trim(),
        upi_id: upiId.trim(),
      };

      // 2. Resolve authoritative store from live user_stores (never trust unverified fallback/mock store IDs)
      let storeId = '';
      if (isSupabaseConfigured() && supabase) {
        const { data: memRows, error: memErr } = await supabase
          .from('user_stores')
          .select('store_id, role, is_active, member_status')
          .eq('user_id', effectiveUserId)
          .eq('is_active', true)
          .limit(20);

        if (memErr) {
          throw new Error(memErr.message || 'Unable to verify organization membership.');
        }

        const memStoreIds = Array.from(
          new Set((memRows || []).map((m: any) => m.store_id).filter(Boolean))
        );

        let memStores: any[] = [];
        if (memStoreIds.length > 0) {
          const { data: storeRows } = await supabase
            .from('stores')
            .select(
              'id, name, legal_name, trade_name, gstin, state_code, state, city, full_address, address_line1, pincode, license_status, onboarding_completed, track_stock'
            )
            .in('id', memStoreIds);
          memStores = storeRows || [];
        }

        const resolvedTarget = pickOnboardingTargetStore({
          memberships: memRows || [],
          stores: memStores,
          preferredStoreId:
            activeStore?.id && activeStore.id !== INITIAL_MOCK_STORE.id
              ? activeStore.id
              : profile?.store_id,
        });

        if (resolvedTarget.status === 'STAFF_ONLY') {
          throw new Error(
            'Your account is linked as staff under an existing organization. Only a Store Owner or Company Admin can complete company setup — please contact your company administrator.'
          );
        }

        storeId = resolvedTarget.storeId;
      } else {
        storeId =
          activeStore?.id && activeStore.id !== INITIAL_MOCK_STORE.id
            ? activeStore.id
            : profile?.store_id || '';
      }

      if (!storeId) {
        const storeCode = (companyName.replace(/[^A-Za-z0-9]/g, '').substring(0, 6) || 'ORG').toUpperCase();
        const { data: rpcRes, error: rpcErr } = await supabase.rpc('onboard_new_tenant_atomic', {
          p_payload: {
            name: companyName.trim(),
            legal_name: legalName.trim() || companyName.trim(),
            trade_name: tradeName.trim() || companyName.trim(),
            code: storeCode,
            gstin: gstin.trim() || null,
            state_code: stateCode,
            state: stateName,
            city: city.trim(),
            full_address: fullAddress.trim(),
            pincode: pincode.trim(),
            owner_name: fullName.trim(),
            owner_email: effectiveEmail,
            owner_phone: phone.trim() || '',
            invoice_prefix: invoicePrefix.trim() || 'INV',
            memo_prefix: memoPrefix.trim() || 'EST',
            logo_data_url: logoBase64 || null,
            bank_details: cleanBankDetails,
            license_type: 'ACTIVE_PERPETUAL',
            enabled_modules: { ...DEFAULT_ENABLED_MODULES },
            track_stock: trackStock,
            track_stock_configured: true,
            user_id: effectiveUserId,
            approval_pin: cleanPin || null,
          },
        });

        if (rpcErr || !rpcRes?.store_id) {
          throw new Error(rpcErr?.message || 'Failed to initialize organization workspace.');
        }
        storeId = rpcRes.store_id;
      }

      // 3. Finalize onboarding atomically in PostgreSQL (profiles + stores + store_settings + PENDING_ONBOARDING -> ACTIVE)
      const { data: completeRes, error: completeErr } = await supabase.rpc('complete_onboarding_atomic', {
        p_store_id: storeId,
        p_full_name: fullName.trim(),
        p_phone: phone.trim() || null,
        p_store_name: companyName.trim(),
        p_legal_name: legalName.trim() || companyName.trim(),
        p_trade_name: tradeName.trim() || companyName.trim(),
        p_gstin: gstin.trim() || null,
        p_address: fullAddress.trim() || null,
        p_city: city.trim() || null,
        p_state: stateName.trim() || null,
        p_state_code: stateCode.trim() || '27',
        p_pincode: pincode.trim() || null,
        p_invoice_prefix: invoicePrefix.trim() || 'INV',
        p_memo_prefix: memoPrefix.trim() || 'EST',
        p_logo_data_url: logoBase64 || null,
        p_bank_details: cleanBankDetails,
        p_approval_pin: cleanPin || null,
        p_track_stock: trackStock,
      });

      if (completeErr || !completeRes?.success) {
        throw new Error(completeErr?.message || 'Failed to complete onboarding.');
      }

      if (typeof window !== 'undefined') {
        localStorage.setItem('mas_active_store_id', storeId);
      }

      // 4. Immediately hydrate store snapshot and await fresh Auth + Tenant contexts BEFORE redirecting
      if (completeRes.store) {
        applyStoreSnapshot(completeRes.store, completeRes.store_settings);
      }

      const [refreshedProfile, refreshedStore] = await Promise.all([
        refreshProfile({ silent: true }),
        refreshTenantConfig(),
      ]);
      await queryClient.invalidateQueries();

      if (refreshedProfile?.has_completed_onboarding === false) {
        throw new Error('Profile onboarding state did not persist cleanly. Please try again.');
      }
      if (refreshedStore && refreshedStore.license_status === 'PENDING_ONBOARDING') {
        throw new Error('Company license remained in PENDING_ONBOARDING. Please contact support or retry.');
      }

      router.replace('/');
    } catch (err: any) {
      setErrorMsg(err?.message || 'Error completing onboarding process.');
    } finally {
      setIsSaving(false);
    }
  };

  return (
    <div className="min-h-screen bg-slate-950 flex flex-col justify-center items-center p-4 select-none relative overflow-y-auto py-12">
      {/* Background Glow */}
      <div className="absolute top-1/4 -left-20 w-96 h-96 bg-blue-600/10 rounded-full blur-3xl pointer-events-none" />
      <div className="absolute bottom-1/4 -right-20 w-96 h-96 bg-indigo-600/10 rounded-full blur-3xl pointer-events-none" />

      <div className="w-full max-w-2xl bg-slate-900 border border-slate-800 rounded-xl shadow-2xl overflow-hidden relative z-10 animate-in fade-in duration-200">
        {/* Wizard Header */}
        <div className="bg-gradient-to-r from-blue-900/60 to-indigo-900/60 p-6 border-b border-slate-800">
          <div className="flex items-center justify-between">
            <div>
              <MasLogo variant="dark" className="mb-2" />
              <span className="text-[10px] font-bold text-blue-400 uppercase tracking-widest block">
                FIRST-TIME SETUP WIZARD
              </span>
              <h1 className="text-xl font-bold text-white tracking-tight mt-0.5">
                {step === 1 && 'Step 1: Administrator Profile'}
                {step === 2 && 'Step 2: Organization Profile'}
                {step === 3 && 'Step 3: Security & Approval PIN'}
              </h1>
            </div>

            {/* Stepper Progress */}
            <div className="flex items-center space-x-2">
              {[1, 2, 3].map((s) => (
                <div
                  key={s}
                  className={`w-8 h-8 rounded-full flex items-center justify-center text-xs font-bold transition-all ${
                    step === s
                      ? 'bg-blue-600 text-white ring-4 ring-blue-500/20'
                      : step > s
                      ? 'bg-emerald-600 text-white'
                      : 'bg-slate-800 text-slate-500'
                  }`}
                >
                  {step > s ? <CheckCircle2 className="w-4 h-4" /> : s}
                </div>
              ))}
            </div>
          </div>
        </div>

        {/* Error Notice */}
        {errorMsg && (
          <div className="mx-6 mt-4 bg-rose-500/10 border border-rose-500/30 text-rose-300 text-xs p-3 rounded flex items-center space-x-2 animate-in shake">
            <AlertCircle className="w-4 h-4 text-rose-400 flex-shrink-0" />
            <span>{errorMsg}</span>
          </div>
        )}

        {/* STEP 1: PERSONAL PROFILE */}
        {step === 1 && (
          <form onSubmit={handleNextStep1} className="p-6 space-y-4">
            <div className="space-y-1">
              <label className="block text-xs font-semibold text-slate-300">
                Full Legal Name <span className="text-rose-400">*</span>
              </label>
              <input
                type="text"
                value={fullName}
                onChange={(e) => setFullName(e.target.value)}
                placeholder="Mohamed Al-M"
                required
                className="w-full bg-slate-950 border border-slate-700 rounded-lg px-3 py-2 text-xs text-white placeholder-slate-500 focus:outline-none focus:ring-2 focus:ring-blue-600"
              />
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div className="space-y-1">
                <label className="block text-xs font-semibold text-slate-300">Email Address</label>
                <input
                  type="email"
                  value={user?.email || profile?.email || ''}
                  disabled
                  className="w-full bg-slate-950/60 border border-slate-800 rounded-lg px-3 py-2 text-xs text-slate-400 cursor-not-allowed"
                />
              </div>

              <div className="space-y-1">
                <label className="block text-xs font-semibold text-slate-300">Mobile Phone</label>
                <input
                  type="tel"
                  value={phone}
                  onChange={(e) => setPhone(e.target.value)}
                  placeholder="+91-9820112233"
                  className="w-full bg-slate-950 border border-slate-700 rounded-lg px-3 py-2 text-xs text-white placeholder-slate-500 focus:outline-none focus:ring-2 focus:ring-blue-600"
                />
              </div>
            </div>

            <div className="space-y-1 pt-2">
              <div className="flex items-center justify-between">
                <label className="block text-xs font-semibold text-slate-300">
                  Update Password (Optional)
                </label>
                <span className="text-[10px] text-slate-500">Leave blank to keep existing</span>
              </div>
              <input
                type="password"
                value={newPassword}
                onChange={(e) => setNewPassword(e.target.value)}
                placeholder="Min 10 chars (upper, lower, number, symbol)"
                title={PASSWORD_POLICY_HINT}
                className="w-full bg-slate-950 border border-slate-700 rounded-lg px-3 py-2 text-xs text-white placeholder-slate-500 focus:outline-none focus:ring-2 focus:ring-blue-600 font-mono"
              />
            </div>

            <div className="pt-4 flex justify-end">
              <button
                type="submit"
                className="bg-blue-600 hover:bg-blue-700 text-white font-bold py-2 px-5 rounded-lg text-xs flex items-center space-x-1.5 transition-all shadow-md shadow-blue-600/20"
              >
                <span>Continue to Organization Profile</span>
                <ArrowRight className="w-4 h-4" />
              </button>
            </div>
          </form>
        )}

        {/* STEP 2: COMPANY PROFILE */}
        {step === 2 && (
          <form onSubmit={handleNextStep2} className="p-6 space-y-4">
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div className="space-y-1">
                <label className="block text-xs font-semibold text-slate-300">
                  Business / Brand Name <span className="text-rose-400">*</span>
                </label>
                <input
                  type="text"
                  value={companyName}
                  onChange={(e) => {
                    setCompanyName(e.target.value);
                    if (!tradeName) setTradeName(e.target.value);
                  }}
                  placeholder="Apex Electricals & Hardware"
                  required
                  className="w-full bg-slate-950 border border-slate-700 rounded-lg px-3 py-2 text-xs text-white placeholder-slate-500 focus:outline-none focus:ring-2 focus:ring-blue-600"
                />
              </div>

              <div className="space-y-1">
                <label className="block text-xs font-semibold text-slate-300">Legal Registered Name</label>
                <input
                  type="text"
                  value={legalName}
                  onChange={(e) => setLegalName(e.target.value)}
                  placeholder="Apex Electricals Private Limited"
                  className="w-full bg-slate-950 border border-slate-700 rounded-lg px-3 py-2 text-xs text-white placeholder-slate-500 focus:outline-none focus:ring-2 focus:ring-blue-600"
                />
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-4 gap-3">
              <div className="space-y-1 sm:col-span-2">
                <label className="block text-xs font-semibold text-slate-300">GSTIN (Auto-Fetch Enabled)</label>
                <div className="flex items-center space-x-2">
                  <input
                    type="text"
                    maxLength={15}
                    value={gstin}
                    onChange={(e) => handleGstinChange(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' && gstin.trim().length === 15) {
                        e.preventDefault();
                        handleFetchOnboardingGstin();
                      }
                    }}
                    placeholder="27AAPFU0939F1ZV"
                    className="w-full bg-slate-950 border border-slate-700 rounded-lg px-3 py-2 text-xs text-white uppercase placeholder-slate-500 focus:outline-none focus:ring-2 focus:ring-blue-600 font-mono"
                  />
                  <button
                    type="button"
                    disabled={isFetchingGstin || !gstinValidation?.valid}
                    onClick={handleFetchOnboardingGstin}
                    className="px-3 py-2 bg-blue-600 hover:bg-blue-700 disabled:opacity-40 text-white font-bold rounded-lg text-xs flex items-center space-x-1 shrink-0 cursor-pointer"
                    title={gstinValidation && !gstinValidation.valid ? gstinValidation.reason : 'Verify & Auto-Fill Company Details'}
                  >
                    {isFetchingGstin ? (
                      <Loader2 className="w-3.5 h-3.5 animate-spin" />
                    ) : (
                      <Search className="w-3.5 h-3.5" />
                    )}
                    <span>{isFetchingGstin ? 'Fetching...' : 'Fetch'}</span>
                  </button>
                </div>
                {gstinValidation && !gstinValidation.valid && (
                  <p className="text-[10px] text-rose-400">{gstinValidation.reason}</p>
                )}
                {gstinFeedback && (
                  <p
                    className={`text-[10px] ${
                      gstinFeedback.type === 'success'
                        ? 'text-emerald-400'
                        : gstinFeedback.type === 'warning'
                        ? 'text-amber-400'
                        : 'text-rose-400'
                    }`}
                  >
                    {gstinFeedback.text}
                  </p>
                )}
              </div>

              <div className="space-y-1 sm:col-span-1">
                <label className="block text-xs font-semibold text-slate-300">State Code</label>
                <input
                  type="text"
                  maxLength={2}
                  value={stateCode}
                  onChange={(e) => setStateCode(e.target.value)}
                  placeholder="27"
                  className="w-full bg-slate-950 border border-slate-700 rounded-lg px-3 py-2 text-xs text-white font-mono"
                />
              </div>

              <div className="space-y-1 sm:col-span-1">
                <label className="block text-xs font-semibold text-slate-300">State Name</label>
                <input
                  type="text"
                  value={stateName}
                  onChange={(e) => setStateName(e.target.value)}
                  placeholder="Maharashtra"
                  className="w-full bg-slate-950 border border-slate-700 rounded-lg px-3 py-2 text-xs text-white"
                />
              </div>
            </div>

            <div className="space-y-1">
              <label className="block text-xs font-semibold text-slate-300">Full Business Address</label>
              <input
                type="text"
                value={fullAddress}
                onChange={(e) => setFullAddress(e.target.value)}
                placeholder="Shop #12, Central Market, Lamington Road"
                className="w-full bg-slate-950 border border-slate-700 rounded-lg px-3 py-2 text-xs text-white placeholder-slate-500 focus:outline-none focus:ring-2 focus:ring-blue-600"
              />
            </div>

            {/* Bank Details Strip */}
            <div className="bg-slate-950/60 p-3 rounded-lg border border-slate-800 space-y-2">
              <div className="flex items-center space-x-1.5 text-xs font-bold text-slate-200">
                <Landmark className="w-3.5 h-3.5 text-emerald-400" />
                <span>Primary Bank Details (For Invoice Footers & QR)</span>
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                <input
                  type="text"
                  value={bankName}
                  onChange={(e) => setBankName(e.target.value)}
                  placeholder="Bank Name"
                  className="bg-slate-900 border border-slate-700 rounded px-2.5 py-1.5 text-xs text-white"
                />
                <input
                  type="text"
                  value={accountNumber}
                  onChange={(e) => setAccountNumber(e.target.value)}
                  placeholder="A/C Number"
                  className="bg-slate-900 border border-slate-700 rounded px-2.5 py-1.5 text-xs text-white font-mono"
                />
                <input
                  type="text"
                  value={ifscCode}
                  onChange={(e) => setIfscCode(e.target.value.toUpperCase())}
                  placeholder="IFSC Code"
                  className="bg-slate-900 border border-slate-700 rounded px-2.5 py-1.5 text-xs text-white font-mono uppercase"
                />
              </div>
            </div>

            {/* Document Prefixes & Logo */}
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
              <div className="space-y-1">
                <label className="block text-[11px] font-semibold text-slate-300">Tax Invoice Prefix</label>
                <input
                  type="text"
                  maxLength={6}
                  value={invoicePrefix}
                  onChange={(e) => setInvoicePrefix(e.target.value.toUpperCase())}
                  placeholder="INV"
                  className="w-full bg-slate-950 border border-slate-700 rounded px-2.5 py-1.5 text-xs text-white font-mono"
                />
              </div>

              <div className="space-y-1">
                <label className="block text-[11px] font-semibold text-slate-300">Estimate Memo Prefix</label>
                <input
                  type="text"
                  maxLength={6}
                  value={memoPrefix}
                  onChange={(e) => setMemoPrefix(e.target.value.toUpperCase())}
                  placeholder="EST"
                  className="w-full bg-slate-950 border border-slate-700 rounded px-2.5 py-1.5 text-xs text-white font-mono"
                />
              </div>

              <div className="space-y-1">
                <label className="block text-[11px] font-semibold text-slate-300">Shop Logo (&lt; 50 KB)</label>
                <input
                  type="file"
                  accept="image/png,image/jpeg,image/svg+xml"
                  onChange={handleLogoUpload}
                  className="w-full text-slate-400 text-[10px] file:mr-2 file:py-1 file:px-2 file:rounded file:border-0 file:text-[10px] file:font-bold file:bg-blue-600 file:text-white hover:file:bg-blue-700 cursor-pointer"
                />
              </div>
            </div>

            {/* Global Stock Tracking Toggle */}
            <div className="bg-slate-950/70 p-3.5 rounded-lg border border-slate-800 flex items-center justify-between gap-4">
              <div>
                <div className="text-xs font-bold text-white">Enable Stock Tracking (Yes / No)</div>
                <p className="text-[11px] text-slate-400 mt-0.5">
                  Turn <strong>Yes</strong> to track opening/available stock and auto-deduct on bills. Turn <strong>No</strong> for catalogue/service billing (can be changed later by the Owner in Settings → Admin Settings).
                </p>
              </div>
              <div className="inline-flex rounded-lg border border-slate-700 overflow-hidden shrink-0">
                <button
                  type="button"
                  onClick={() => setTrackStock(true)}
                  className={`px-3.5 py-1.5 text-xs font-bold transition-colors cursor-pointer ${
                    trackStock ? 'bg-emerald-600 text-white' : 'bg-slate-900 text-slate-400 hover:text-white'
                  }`}
                >
                  Yes
                </button>
                <button
                  type="button"
                  onClick={() => setTrackStock(false)}
                  className={`px-3.5 py-1.5 text-xs font-bold transition-colors cursor-pointer ${
                    !trackStock ? 'bg-amber-600 text-white' : 'bg-slate-900 text-slate-400 hover:text-white'
                  }`}
                >
                  No
                </button>
              </div>
            </div>

            <div className="pt-4 flex items-center justify-between">
              <button
                type="button"
                onClick={() => setStep(1)}
                className="text-slate-400 hover:text-white text-xs flex items-center space-x-1"
              >
                <ArrowLeft className="w-3.5 h-3.5" />
                <span>Back</span>
              </button>

              <button
                type="submit"
                className="bg-blue-600 hover:bg-blue-700 text-white font-bold py-2 px-5 rounded-lg text-xs flex items-center space-x-1.5 transition-all shadow-md shadow-blue-600/20"
              >
                <span>Continue to Security & PIN</span>
                <ArrowRight className="w-4 h-4" />
              </button>
            </div>
          </form>
        )}

        {/* STEP 3: SECURITY & APPROVAL PIN */}
        {step === 3 && (
          <form onSubmit={handleFinalSubmit} className="p-6 space-y-4">
            <div className="bg-blue-500/10 border border-blue-500/30 p-3 rounded-lg text-xs text-blue-300 space-y-1">
              <div className="font-bold flex items-center space-x-1.5">
                <ShieldCheck className="w-4 h-4 text-blue-400" />
                <span>Setup Owner Approval PIN</span>
              </div>
              <p className="text-[11px] text-blue-200/80">
                This 4 to 6 digit security PIN authorizes restricted ERP operations: Credit Overrides, Estimate Memo Voiding, and Special Staff Discounts.
              </p>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 pt-2">
              <div className="space-y-1">
                <label className="block text-xs font-semibold text-slate-300">
                  New Approval PIN (4–6 Digits)
                </label>
                <input
                  type="password"
                  maxLength={6}
                  value={approvalPin}
                  onChange={(e) => setApprovalPin(e.target.value.replace(/\D/g, ''))}
                  placeholder="••••"
                  className="w-full bg-slate-950 border border-slate-700 rounded-lg px-3 py-2 text-center text-sm font-mono font-bold tracking-[0.3em] text-white focus:outline-none focus:ring-2 focus:ring-blue-600"
                />
              </div>

              <div className="space-y-1">
                <label className="block text-xs font-semibold text-slate-300">Confirm PIN</label>
                <input
                  type="password"
                  maxLength={6}
                  value={confirmPin}
                  onChange={(e) => setConfirmPin(e.target.value.replace(/\D/g, ''))}
                  placeholder="••••"
                  className="w-full bg-slate-950 border border-slate-700 rounded-lg px-3 py-2 text-center text-sm font-mono font-bold tracking-[0.3em] text-white focus:outline-none focus:ring-2 focus:ring-blue-600"
                />
              </div>
            </div>

            <p className="text-[10px] text-slate-500">
              * If you choose not to set a PIN right now, you can configure it later in <strong>Settings & Admin</strong>.
            </p>

            <div className="pt-6 flex items-center justify-between border-t border-slate-800">
              <button
                type="button"
                onClick={() => setStep(2)}
                className="text-slate-400 hover:text-white text-xs flex items-center space-x-1"
              >
                <ArrowLeft className="w-3.5 h-3.5" />
                <span>Back</span>
              </button>

              <button
                type="submit"
                disabled={isSaving}
                className="bg-emerald-600 hover:bg-emerald-700 active:bg-emerald-800 disabled:opacity-50 text-white font-bold py-2.5 px-6 rounded-lg text-xs flex items-center space-x-2 transition-all shadow-lg shadow-emerald-600/20"
              >
                {isSaving ? (
                  <>
                    <Loader2 className="w-4 h-4 animate-spin" />
                    <span>Provisioning Organization...</span>
                  </>
                ) : (
                  <>
                    <CheckCircle2 className="w-4 h-4" />
                    <span>Complete Onboarding & Enter Workspace</span>
                  </>
                )}
              </button>
            </div>
          </form>
        )}
      </div>
    </div>
  );
}
