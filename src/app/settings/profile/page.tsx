'use client';

import { ModuleErrorBoundary } from '@/components/ModuleErrorBoundary';
import React, { useState, useEffect } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useAuth } from '@/context/AuthContext';
import { useTenantConfig } from '@/context/TenantConfigContext';
import { supabase, isSupabaseConfigured, verifyCurrentPasswordIsolated } from '@/lib/supabase';
import { PASSWORD_POLICY_HINT, validateStrongPassword } from '@/lib/validators';
import { isStrictPlatformSuperAdmin } from '@/lib/super-admin';
import {
  STAFF_PIN_POLICY_HINT,
  toSupabaseStaffPassword,
  validateStaffPinOrPassword,
} from '@/lib/staff-auth';
import { 
  User, 
  Mail, 
  Phone, 
  Lock, 
  KeyRound, 
  ShieldCheck, 
  ShieldAlert, 
  Building2, 
  CheckCircle2, 
  AlertCircle, 
  Loader2, 
  QrCode, 
  Copy, 
  Save, 
  ArrowLeft,
  LogOut
} from 'lucide-react';

function MyProfilePageContent() {
  const router = useRouter();
  const { user, profile, isSuperAdmin, refreshProfile, signOut } = useAuth();
  const { activeStore } = useTenantConfig();
  const isStrictSuperAdmin = Boolean(
    isSuperAdmin === true && isStrictPlatformSuperAdmin(user)
  );
  const isStaffSimple = Boolean(
    !isStrictSuperAdmin &&
      (profile?.auth_mode === 'STAFF_SIMPLE' || user?.user_metadata?.auth_mode === 'STAFF_SIMPLE')
  );

  // Personal Profile
  const [fullName, setFullName] = useState(profile?.full_name || user?.user_metadata?.full_name || '');
  const [phone, setPhone] = useState(profile?.phone || user?.user_metadata?.phone || '');
  const [isSavingProfile, setIsSavingProfile] = useState(false);

  // Password Update
  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [isUpdatingPassword, setIsUpdatingPassword] = useState(false);

  const passwordRules = [
    { label: 'At least 10 characters', met: newPassword.length >= 10 },
    { label: '1 uppercase letter (A-Z)', met: /[A-Z]/.test(newPassword) },
    { label: '1 lowercase letter (a-z)', met: /[a-z]/.test(newPassword) },
    { label: '1 number (0-9)', met: /[0-9]/.test(newPassword) },
    { label: '1 special character (!@#$...)', met: /[^A-Za-z0-9]/.test(newPassword) },
  ];

  // 2FA TOTP State
  const [isEnrollingMfa, setIsEnrollingMfa] = useState(false);
  const [qrCodeUri, setQrCodeUri] = useState<string | null>(null);
  const [secretKey, setSecretKey] = useState<string | null>(null);
  const [enrollFactorId, setEnrollFactorId] = useState<string | null>(null);
  const [totpVerifyCode, setTotpVerifyCode] = useState('');
  const [hasMfaEnrolled, setHasMfaEnrolled] = useState(false);
  const [isVerifyingMfa, setIsVerifyingMfa] = useState(false);

  // Notifications
  const [flash, setFlash] = useState<{ message: string; type: 'success' | 'error' } | null>(null);

  const showFlash = (message: string, type: 'success' | 'error' = 'success') => {
    setFlash({ message, type });
    setTimeout(() => setFlash(null), 5000);
  };

  useEffect(() => {
    if (profile) {
      setFullName(profile.full_name || '');
      setPhone(profile.phone || '');
    }
  }, [profile]);

  // Check MFA enrollment
  useEffect(() => {
    async function checkMfa() {
      if (!isSupabaseConfigured() || !supabase) return;
      try {
        const { data } = await supabase.auth.mfa.listFactors();
        const verifiedFactor = data?.totp?.find((f) => f.status === 'verified');
        setHasMfaEnrolled(Boolean(verifiedFactor));
      } catch (err) {
        console.warn('Could not check MFA status:', err);
      }
    }
    checkMfa();
  }, []);

  const handleSaveProfile = async (e: React.FormEvent) => {
    e.preventDefault();
    const trimmedName = fullName.trim();
    const trimmedPhone = phone.trim();
    if (!trimmedName) {
      showFlash('Full Name cannot be empty.', 'error');
      return;
    }

    setIsSavingProfile(true);
    try {
      if (isSupabaseConfigured() && supabase) {
        if (!user?.id) {
          throw new Error('Authenticated user session is required to update profile.');
        }

        // Strict DB-confirmed update against public.profiles (.select('id').single() catches 0-row / RLS rejections)
        const { data: updatedProfile, error: profileErr } = await supabase
          .from('profiles')
          .update({
            full_name: trimmedName,
            phone: trimmedPhone || null,
            updated_at: new Date().toISOString(),
          })
          .eq('id', user.id)
          .select('id')
          .single();

        if (profileErr || !updatedProfile?.id) {
          throw new Error(profileErr?.message || 'Profile could not be updated (0 rows affected or access denied).');
        }

        // Keep linked staff_members directory synchronized atomically
        const { error: rpcErr } = await supabase.rpc('update_my_profile_atomic', {
          p_full_name: trimmedName,
          p_phone: trimmedPhone || null,
        });
        if (rpcErr) {
          throw new Error(rpcErr.message || 'Failed to sync staff profile record.');
        }

        const { error: authErr } = await supabase.auth.updateUser({
          data: { full_name: trimmedName, phone: trimmedPhone },
        });
        if (authErr) throw authErr;
      }

      await refreshProfile();
      showFlash('✓ Profile details saved and verified in database.');
    } catch (err: any) {
      showFlash(err?.message || 'Failed to update profile.', 'error');
    } finally {
      setIsSavingProfile(false);
    }
  };

  const handleUpdatePassword = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!currentPassword) {
      showFlash(
        isStaffSimple ? 'Please enter your current PIN or password.' : 'Please enter your current password.',
        'error'
      );
      return;
    }

    let nextSecret = newPassword;
    let currentSecret = currentPassword;

    if (isStaffSimple) {
      const pinCheck = validateStaffPinOrPassword(newPassword);
      if (!pinCheck.valid) {
        showFlash(pinCheck.reason || STAFF_PIN_POLICY_HINT, 'error');
        return;
      }
      if (newPassword.trim() !== confirmPassword.trim()) {
        showFlash('New PIN / password and confirmation do not match.', 'error');
        return;
      }
      currentSecret = toSupabaseStaffPassword(currentPassword);
      nextSecret = toSupabaseStaffPassword(pinCheck.trimmed);
    } else {
      const pwCheck = validateStrongPassword(newPassword);
      if (!pwCheck.valid) {
        showFlash(pwCheck.reason || PASSWORD_POLICY_HINT, 'error');
        return;
      }
      if (newPassword !== confirmPassword) {
        showFlash('New password and confirm password do not match.', 'error');
        return;
      }
    }

    setIsUpdatingPassword(true);
    try {
      if (isSupabaseConfigured() && supabase) {
        const loginEmail = user?.email || profile?.email || '';
        // Isolated client verification preserves active sessionStorage & aal2 MFA assurance
        await verifyCurrentPasswordIsolated(loginEmail, currentSecret);

        const { error } = await supabase.auth.updateUser({ password: nextSecret });
        if (error) throw error;
      }
      setCurrentPassword('');
      setNewPassword('');
      setConfirmPassword('');
      showFlash(
        isStaffSimple
          ? '✓ PIN / Password verified and updated successfully.'
          : '✓ Password verified and updated successfully.'
      );
    } catch (err: any) {
      showFlash(err?.message || 'Failed to update password.', 'error');
    } finally {
      setIsUpdatingPassword(false);
    }
  };

  const startTotpEnrollment = async () => {
    if (!isSupabaseConfigured() || !supabase) {
      showFlash('MFA configuration requires live Supabase connection.', 'error');
      return;
    }

    try {
      setIsEnrollingMfa(true);
      const { data, error } = await supabase.auth.mfa.enroll({ factorType: 'totp' });
      if (error) throw error;

      setEnrollFactorId(data.id);
      setQrCodeUri(data.totp.qr_code);
      setSecretKey(data.totp.secret);
    } catch (err: any) {
      showFlash(err.message || 'Could not start TOTP enrollment.', 'error');
      setIsEnrollingMfa(false);
    }
  };

  const verifyAndActivateTotp = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!enrollFactorId || !supabase) return;

    setIsVerifyingMfa(true);
    try {
      const challengeRes = await supabase.auth.mfa.challenge({ factorId: enrollFactorId });
      if (challengeRes.error) throw challengeRes.error;

      const verifyRes = await supabase.auth.mfa.verify({
        factorId: enrollFactorId,
        challengeId: challengeRes.data.id,
        code: totpVerifyCode.trim(),
      });
      if (verifyRes.error) throw verifyRes.error;

      setHasMfaEnrolled(true);
      setIsEnrollingMfa(false);
      setQrCodeUri(null);
      setSecretKey(null);
      setTotpVerifyCode('');
      showFlash('✓ Two-Factor Authentication (TOTP) successfully activated!');
    } catch (err: any) {
      showFlash(err.message || 'Invalid verification code. Please try again.', 'error');
    } finally {
      setIsVerifyingMfa(false);
    }
  };

  return (
    <div className="flex-1 flex flex-col bg-slate-100 text-slate-900 text-[15px] overflow-y-auto select-none">
      {/* Flash Alert */}
      {flash && (
        <div
          className={`px-4 py-2 text-xs font-bold flex items-center justify-between border-b ${
            flash.type === 'error'
              ? 'bg-red-600 text-white border-red-700'
              : 'bg-emerald-600 text-white border-emerald-700'
          }`}
        >
          <span>{flash.message}</span>
          <button onClick={() => setFlash(null)} className="hover:opacity-75">✕</button>
        </div>
      )}

      {/* Breadcrumb Header */}
      <div className="bg-white border-b border-slate-300 px-6 py-4 shadow-xs">
        <div className="max-w-4xl mx-auto flex items-center justify-between">
          <div className="flex items-center space-x-3">
            <Link
              href="/"
              className="p-1.5 hover:bg-slate-100 rounded text-slate-500 hover:text-slate-800 transition-colors"
              title="Return to Dashboard"
            >
              <ArrowLeft className="w-4 h-4" />
            </Link>
            <div>
              <div className="flex items-center space-x-2">
                <h1 className="text-base font-bold text-[#0F172A] leading-none">My Account & Security</h1>
                {isStrictSuperAdmin && (
                  <span className="bg-[#EFF6FF] text-[#2563EB] border border-[#BFDBFE] text-[10px] font-bold px-2 py-0.5 rounded-full">
                    SUPER-ADMIN
                  </span>
                )}
              </div>
              <p className="text-[11px] text-slate-500 mt-0.5">
                Manage your credentials, personal identity, and two-factor authentication
              </p>
            </div>
          </div>

          <button
            onClick={() => signOut()}
            className="px-3 py-1.5 border border-rose-300 text-rose-700 hover:bg-rose-50 rounded text-xs font-bold flex items-center space-x-1.5 transition-colors"
          >
            <LogOut className="w-3.5 h-3.5" />
            <span>Sign Out</span>
          </button>
        </div>
      </div>

      {/* Main Content Body */}
      <div className="max-w-4xl mx-auto w-full p-6 space-y-6">
        {/* Profile Card */}
        <div className="bg-white rounded-lg border border-slate-300 shadow-xs overflow-hidden">
          <div className="bg-slate-100 px-4 py-3 border-b border-slate-200 flex items-center justify-between font-bold text-slate-800 text-xs">
            <span className="flex items-center space-x-2">
              <User className="w-4 h-4 text-blue-600" />
              <span>Personal Profile</span>
            </span>
            <span className="text-[11px] font-mono text-slate-500 font-normal">
              Store ID: {activeStore?.id || 'GLOBAL'}
            </span>
          </div>

          <form onSubmit={handleSaveProfile} className="p-5 space-y-4">
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div className="space-y-1">
                <label className="block text-xs font-semibold text-[#475569]">Full Name</label>
                <input
                  type="text"
                  value={fullName}
                  onChange={(e) => setFullName(e.target.value)}
                  placeholder="Enter your full name"
                  required
                  className="w-full h-10 bg-white border border-[#E2E8F0] rounded-[6px] px-3 text-[15px] text-[#0F172A] focus:outline-none focus:border-2 focus:border-[#2563EB] focus:ring-[3px] focus:ring-[#2563EB]/20"
                />
              </div>

              <div className="space-y-1">
                <label className="block text-xs font-semibold text-[#475569]">Email Address (Login ID)</label>
                <input
                  type="email"
                  value={user?.email || profile?.email || ''}
                  disabled
                  className="w-full h-10 bg-slate-100 border border-[#E2E8F0] rounded-[6px] px-3 text-[15px] text-slate-500 cursor-not-allowed"
                />
              </div>

              <div className="space-y-1">
                <label className="block text-xs font-semibold text-[#475569]">Mobile Phone</label>
                <input
                  type="tel"
                  value={phone}
                  onChange={(e) => setPhone(e.target.value)}
                  placeholder="+91-9876543210"
                  className="w-full h-10 bg-white border border-[#E2E8F0] rounded-[6px] px-3 text-[15px] text-[#0F172A] focus:outline-none focus:border-2 focus:border-[#2563EB] focus:ring-[3px] focus:ring-[#2563EB]/20"
                />
              </div>

              <div className="space-y-1">
                <label className="block text-xs font-semibold text-slate-700">Role / Designation</label>
                <input
                  type="text"
                  value={
                    isStrictSuperAdmin
                      ? 'Super-Admin'
                      : profile?.role && profile.role !== 'SUPER_ADMIN'
                        ? profile.role
                        : 'Organization Owner'
                  }
                  disabled
                  className="w-full h-10 bg-slate-100 border border-[#E2E8F0] rounded-[6px] px-3 text-[15px] text-slate-500 cursor-not-allowed font-semibold"
                />
              </div>
            </div>

            <div className="pt-2 flex justify-end">
              <button
                type="submit"
                disabled={isSavingProfile}
                className="h-10 bg-[#2563EB] hover:bg-[#1D4ED8] text-white font-semibold px-4 rounded-[6px] text-xs flex items-center space-x-1.5 transition-colors disabled:opacity-50 cursor-pointer"
              >
                {isSavingProfile ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Save className="w-3.5 h-3.5" />}
                <span>Save Profile Changes</span>
              </button>
            </div>
          </form>
        </div>

        {/* Change Password / Staff PIN Card */}
        <div className="bg-white rounded-lg border border-slate-300 shadow-xs overflow-hidden">
          <div className="bg-slate-100 px-4 py-3 border-b border-slate-200 font-bold text-slate-800 text-xs flex items-center space-x-2">
            <Lock className="w-4 h-4 text-amber-600" />
            <span>{isStaffSimple ? 'Change PIN / Password' : 'Update Password'}</span>
          </div>

          <form onSubmit={handleUpdatePassword} className="p-5 space-y-4">
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
              <div className="space-y-1">
                <label className="block text-xs font-semibold text-[#475569]">
                  {isStaffSimple ? 'Current PIN or Password' : 'Current Password'}
                </label>
                <input
                  type="password"
                  value={currentPassword}
                  onChange={(e) => setCurrentPassword(e.target.value)}
                  placeholder={isStaffSimple ? 'Enter current PIN / password' : 'Enter current password'}
                  autoComplete="current-password"
                  required
                  className="w-full h-10 bg-white border border-[#E2E8F0] rounded-[6px] px-3 text-[15px] text-[#0F172A] focus:outline-none focus:border-2 focus:border-[#2563EB] focus:ring-[3px] focus:ring-[#2563EB]/20 font-mono"
                />
              </div>

              <div className="space-y-1">
                <label className="block text-xs font-semibold text-[#475569]">
                  {isStaffSimple ? 'New PIN or Basic Password' : 'New Password'}
                </label>
                <input
                  type="password"
                  value={newPassword}
                  onChange={(e) => setNewPassword(e.target.value)}
                  placeholder={isStaffSimple ? 'Min. 4 chars (e.g. 1234)' : 'Min. 10 chars (Aa1!)'}
                  minLength={isStaffSimple ? 4 : 10}
                  autoComplete="new-password"
                  required
                  className="w-full h-10 bg-white border border-[#E2E8F0] rounded-[6px] px-3 text-[15px] text-[#0F172A] focus:outline-none focus:border-2 focus:border-[#2563EB] focus:ring-[3px] focus:ring-[#2563EB]/20 font-mono"
                />
              </div>

              <div className="space-y-1">
                <label className="block text-xs font-semibold text-[#475569]">
                  {isStaffSimple ? 'Confirm New PIN / Password' : 'Confirm New Password'}
                </label>
                <input
                  type="password"
                  value={confirmPassword}
                  onChange={(e) => setConfirmPassword(e.target.value)}
                  placeholder={isStaffSimple ? 'Re-enter PIN or password' : 'Re-enter new password'}
                  minLength={isStaffSimple ? 4 : 10}
                  autoComplete="new-password"
                  required
                  className="w-full h-10 bg-white border border-[#E2E8F0] rounded-[6px] px-3 text-[15px] text-[#0F172A] focus:outline-none focus:border-2 focus:border-[#2563EB] focus:ring-[3px] focus:ring-[#2563EB]/20 font-mono"
                />
              </div>
            </div>

            {isStaffSimple ? (
              <div className="bg-[#F8FAFC] border border-[#E2E8F0] rounded-[6px] px-3 py-2.5 flex flex-wrap items-center justify-between gap-2 text-[12px] text-[#475569]">
                <span>{STAFF_PIN_POLICY_HINT}</span>
                {confirmPassword.length > 0 && (
                  <span
                    className={`inline-flex items-center gap-1 font-semibold ${
                      newPassword.trim() === confirmPassword.trim() ? 'text-emerald-700' : 'text-rose-700'
                    }`}
                  >
                    <CheckCircle2 className="w-3.5 h-3.5" />
                    <span>
                      {newPassword.trim() === confirmPassword.trim()
                        ? 'PIN / Password matches'
                        : 'PIN / Password does not match'}
                    </span>
                  </span>
                )}
              </div>
            ) : (
              /* Live Inline Password-Strength Checklist matching validateStrongPassword */
              <div className="bg-[#F8FAFC] border border-[#E2E8F0] rounded-[6px] p-3">
                <div className="text-[11px] font-semibold text-[#475569] mb-2">
                  Password Policy Requirements:
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-1.5">
                  {passwordRules.map((rule) => (
                    <div
                      key={rule.label}
                      className={`flex items-center gap-1.5 text-[12px] ${
                        rule.met ? 'text-emerald-700 font-semibold' : 'text-[#475569]'
                      }`}
                    >
                      <CheckCircle2
                        className={`w-3.5 h-3.5 shrink-0 ${
                          rule.met ? 'text-emerald-600' : 'text-slate-300'
                        }`}
                      />
                      <span>{rule.label}</span>
                    </div>
                  ))}
                  {confirmPassword.length > 0 && (
                    <div
                      className={`flex items-center gap-1.5 text-[12px] ${
                        newPassword === confirmPassword ? 'text-emerald-700 font-semibold' : 'text-rose-700 font-semibold'
                      }`}
                    >
                      <CheckCircle2
                        className={`w-3.5 h-3.5 shrink-0 ${
                          newPassword === confirmPassword ? 'text-emerald-600' : 'text-rose-500'
                        }`}
                      />
                      <span>{newPassword === confirmPassword ? 'Passwords match' : 'Passwords do not match'}</span>
                    </div>
                  )}
                </div>
              </div>
            )}

            <div className="pt-1 flex justify-end">
              <button
                type="submit"
                disabled={isUpdatingPassword}
                className="h-10 bg-[#2563EB] hover:bg-[#1D4ED8] text-white font-semibold px-4 rounded-[6px] text-xs flex items-center space-x-1.5 transition-colors disabled:opacity-50 cursor-pointer"
              >
                {isUpdatingPassword ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Lock className="w-3.5 h-3.5" />}
                <span>{isStaffSimple ? 'Update PIN / Password' : 'Update Password'}</span>
              </button>
            </div>
          </form>
        </div>

        {/* Two-Factor Authentication (TOTP) Card */}
        <div className="bg-white rounded-lg border border-slate-300 shadow-xs overflow-hidden">
          <div className="bg-slate-100 px-4 py-3 border-b border-slate-200 flex items-center justify-between font-bold text-slate-800 text-xs">
            <span className="flex items-center space-x-2">
              <KeyRound className="w-4 h-4 text-purple-600" />
              <span>Two-Factor Authentication (TOTP / Google Authenticator)</span>
            </span>
            {hasMfaEnrolled ? (
              <span className="bg-emerald-100 text-emerald-800 border border-emerald-300 text-[10px] px-2 py-0.5 rounded font-bold flex items-center space-x-1">
                <CheckCircle2 className="w-3 h-3 text-emerald-600" />
                <span>ENABLED & ACTIVE</span>
              </span>
            ) : (
              <span className="bg-slate-200 text-slate-600 text-[10px] px-2 py-0.5 rounded font-bold">
                DISABLED
              </span>
            )}
          </div>

          <div className="p-5 space-y-4">
            <p className="text-xs text-slate-600 leading-relaxed">
              Two-Factor Authentication adds an extra layer of protection by requiring a 6-digit TOTP code from Google Authenticator, Authy, or Microsoft Authenticator on every login.
            </p>

            {!hasMfaEnrolled && !isEnrollingMfa && (
              <button
                type="button"
                onClick={startTotpEnrollment}
                className="bg-purple-600 hover:bg-purple-700 text-white font-bold py-1.5 px-4 rounded text-xs flex items-center space-x-1.5 transition-colors shadow-xs"
              >
                <KeyRound className="w-3.5 h-3.5" />
                <span>Enroll Authenticator App (TOTP)</span>
              </button>
            )}

            {/* TOTP Enrollment in Progress */}
            {isEnrollingMfa && (
              <div className="bg-slate-50 border border-purple-200 rounded-lg p-4 space-y-4">
                <div className="font-bold text-xs text-purple-900 flex items-center space-x-1.5">
                  <QrCode className="w-4 h-4 text-purple-600" />
                  <span>Scan QR Code with your Authenticator App</span>
                </div>

                <div className="flex flex-col sm:flex-row items-center gap-4">
                  {qrCodeUri && (
                    <div className="bg-white p-2 border border-slate-300 rounded shadow-xs">
                      {/* eslint-disable-next-line @next/next/no-img-element */}
                      <img src={qrCodeUri} alt="TOTP QR Code" className="w-36 h-36" />
                    </div>
                  )}

                  <div className="space-y-2 text-xs flex-1">
                    <p className="text-slate-600">
                      If you cannot scan the QR code, manually enter this secret key into your app:
                    </p>
                    <div className="bg-slate-200 font-mono text-xs px-3 py-1.5 rounded flex items-center justify-between select-all font-bold text-slate-800">
                      <span>{secretKey}</span>
                      <button
                        type="button"
                        onClick={() => {
                          if (secretKey) navigator.clipboard.writeText(secretKey);
                          showFlash('Secret key copied to clipboard!');
                        }}
                        className="text-slate-500 hover:text-slate-800 p-1"
                        title="Copy Key"
                      >
                        <Copy className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  </div>
                </div>

                {/* Verification Form */}
                <form onSubmit={verifyAndActivateTotp} className="space-y-2 pt-2 border-t border-purple-100">
                  <label className="block text-xs font-semibold text-slate-700">
                    Enter 6-Digit Code from App to Confirm:
                  </label>
                  <div className="flex items-center space-x-2">
                    <input
                      type="text"
                      maxLength={6}
                      value={totpVerifyCode}
                      onChange={(e) => setTotpVerifyCode(e.target.value.replace(/\D/g, ''))}
                      placeholder="123456"
                      required
                      className="w-36 bg-white border border-purple-300 rounded px-3 py-1.5 text-center font-mono font-bold tracking-[0.2em] text-sm text-slate-900 focus:outline-none focus:ring-2 focus:ring-purple-600"
                    />
                    <button
                      type="submit"
                      disabled={isVerifyingMfa || totpVerifyCode.length !== 6}
                      className="bg-purple-600 hover:bg-purple-700 disabled:opacity-50 text-white font-bold py-1.5 px-4 rounded text-xs transition-colors flex items-center space-x-1"
                    >
                      {isVerifyingMfa ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <CheckCircle2 className="w-3.5 h-3.5" />}
                      <span>Activate 2FA</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => setIsEnrollingMfa(false)}
                      className="px-3 py-1.5 border border-slate-300 rounded text-slate-600 hover:bg-slate-100 text-xs"
                    >
                      Cancel
                    </button>
                  </div>
                </form>
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}

export default function MyProfilePage() {
  return (
    <ModuleErrorBoundary moduleName="Profile Settings">
      <MyProfilePageContent />
    </ModuleErrorBoundary>
  );
}
