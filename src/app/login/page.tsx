'use client';

import React, { useState, useEffect, Suspense } from 'react';
import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import { useAuth } from '@/context/AuthContext';
import { MasLogo } from '@/components/BrandLogo';
import { supabase, isSupabaseConfigured } from '@/lib/supabase';
import { PASSWORD_POLICY_HINT, validateStrongPassword } from '@/lib/validators';
import { 
  Lock, 
  User, 
  KeyRound, 
  ArrowRight, 
  ShieldCheck, 
  AlertCircle, 
  Eye, 
  EyeOff, 
  Loader2,
  Building2,
  ShieldAlert
} from 'lucide-react';

function LoginForm() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const { signIn, verifyMfaOtp, user, mfaFactorId, isMfaVerified } = useAuth();

  const [identifier, setIdentifier] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [totpCode, setTotpCode] = useState('');
  const [isMfaStep, setIsMfaStep] = useState(false);
  const [isResetMode, setIsResetMode] = useState(false);
  const [isRecoveryStep, setIsRecoveryStep] = useState(false);
  const [newResetPassword, setNewResetPassword] = useState('');
  const [confirmResetPassword, setConfirmResetPassword] = useState('');
  const [resetEmailSent, setResetEmailSent] = useState<string | null>(null);
  const [failedAttempts, setFailedAttempts] = useState(0);
  const [lockedUntilMs, setLockedUntilMs] = useState<number | null>(null);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  const isTimeout = searchParams.get('timeout') === 'true';

  useEffect(() => {
    if (searchParams.get('mfa') === 'true' || (user && mfaFactorId && !isMfaVerified)) {
      setIsMfaStep(true);
    }
    if (typeof window !== 'undefined' && window.location.hash.includes('type=recovery')) {
      setIsRecoveryStep(true);
    }
  }, [searchParams, user, mfaFactorId, isMfaVerified]);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMessage(null);
    setResetEmailSent(null);

    if (isRecoveryStep) {
      const pwCheck = validateStrongPassword(newResetPassword);
      if (!pwCheck.valid) {
        setErrorMessage(pwCheck.reason || PASSWORD_POLICY_HINT);
        return;
      }
      if (newResetPassword !== confirmResetPassword) {
        setErrorMessage('Passwords do not match.');
        return;
      }
      setIsSubmitting(true);
      try {
        if (isSupabaseConfigured() && supabase) {
          const { error } = await supabase.auth.updateUser({ password: newResetPassword });
          if (error) throw error;
        }
        setIsRecoveryStep(false);
        setNewResetPassword('');
        setConfirmResetPassword('');
        setResetEmailSent('Password updated cleanly. Sign in with your new strong password.');
      } catch (err: any) {
        setErrorMessage(err.message || 'Could not update password.');
      } finally {
        setIsSubmitting(false);
      }
      return;
    }

    if (isResetMode) {
      if (!identifier.trim() || !identifier.includes('@')) {
        setErrorMessage('Enter a valid email address to receive a password reset link.');
        return;
      }
      setIsSubmitting(true);
      try {
        if (isSupabaseConfigured() && supabase) {
          const redirectTo = typeof window !== 'undefined' ? `${window.location.origin}/login` : undefined;
          const { error } = await supabase.auth.resetPasswordForEmail(identifier.trim().toLowerCase(), { redirectTo });
          if (error) throw error;
        }
        setResetEmailSent('If an account matches that email, a password reset link has been sent.');
      } catch (err: any) {
        setErrorMessage(err.message || 'Could not initiate password reset.');
      } finally {
        setIsSubmitting(false);
      }
      return;
    }

    if (isMfaStep) {
      if (totpCode.trim().length !== 6) {
        setErrorMessage('Please enter a valid 6-digit authentication code.');
        return;
      }
      setIsSubmitting(true);
      const res = await verifyMfaOtp(totpCode.trim());
      setIsSubmitting(false);

      if (res.success) {
        router.replace('/');
      } else {
        setErrorMessage(res.error || 'Invalid 6-digit TOTP code.');
      }
      return;
    }

    if (lockedUntilMs && Date.now() < lockedUntilMs) {
      const secs = Math.ceil((lockedUntilMs - Date.now()) / 1000);
      setErrorMessage(`Too many failed login attempts. Try again in ${secs}s.`);
      return;
    }

    if (!identifier.trim() || password.trim().length < 4) {
      setErrorMessage('Please enter your Username or Email and a 4+ character PIN / Password.');
      return;
    }

    setIsSubmitting(true);
    const res = await signIn(identifier.trim(), password);
    setIsSubmitting(false);

    if (res.success) {
      setFailedAttempts(0);
      setLockedUntilMs(null);
      if (res.requiresMfa) {
        setIsMfaStep(true);
      } else {
        router.replace('/');
      }
    } else {
      const nextFails = failedAttempts + 1;
      setFailedAttempts(nextFails);
      if (nextFails >= 5) {
        setLockedUntilMs(Date.now() + 30_000);
        setErrorMessage('Too many failed sign-in attempts (5/5). Login paused for 30 seconds.');
      } else {
        setErrorMessage(res.error || 'Authentication failed. Please verify credentials.');
      }
    }
  };

  return (
    <div className="min-h-screen bg-slate-950 flex flex-col justify-center items-center p-4 select-none relative overflow-hidden">
      {/* Background Glow */}
      <div className="absolute top-1/4 -left-20 w-96 h-96 bg-blue-600/10 rounded-full blur-3xl pointer-events-none" />
      <div className="absolute bottom-1/4 -right-20 w-96 h-96 bg-purple-600/10 rounded-full blur-3xl pointer-events-none" />

      {/* Main Login Card */}
      <div className="w-full max-w-md bg-slate-900 border border-slate-800 rounded-xl shadow-2xl p-8 space-y-6 relative z-10 animate-in fade-in zoom-in-95 duration-200">
        {/* Brand Header */}
        <div className="text-center space-y-2.5 flex flex-col items-center">
          <MasLogo variant="dark" />
          <h1 className="text-xl font-bold text-white tracking-tight pt-1">
            {isMfaStep ? 'Two-Factor Authentication' : 'Mcodes Accounting Software'}
          </h1>
          <p className="text-xs text-slate-400">
            {isMfaStep
              ? 'Enter the 6-digit code from your authenticator app'
              : 'Enter your credentials to access your ERP workspace'}
          </p>
        </div>

        {/* Timeout Notice */}
        {isTimeout && !errorMessage && (
          <div className="bg-amber-500/10 border border-amber-500/30 text-amber-300 text-xs p-3 rounded flex items-center space-x-2">
            <AlertCircle className="w-4 h-4 text-amber-400 flex-shrink-0" />
            <span>Session expired due to inactivity. Please sign in again.</span>
          </div>
        )}

        {/* Error / Success Notice */}
        {resetEmailSent && (
          <div className="bg-emerald-500/10 border border-emerald-500/30 text-emerald-300 text-xs p-3 rounded flex items-center space-x-2">
            <ShieldCheck className="w-4 h-4 text-emerald-400 flex-shrink-0" />
            <span>{resetEmailSent}</span>
          </div>
        )}
        {errorMessage && (
          <div className="bg-rose-500/10 border border-rose-500/30 text-rose-300 text-xs p-3 rounded flex items-center space-x-2 animate-in shake">
            <AlertCircle className="w-4 h-4 text-rose-400 flex-shrink-0" />
            <span>{errorMessage}</span>
          </div>
        )}

        <form onSubmit={handleSubmit} className="space-y-4">
          {isRecoveryStep ? (
            <>
              <div className="space-y-1">
                <label className="block text-xs font-semibold text-slate-300">
                  New Strong Password (min 10 chars)
                </label>
                <input
                  type="password"
                  value={newResetPassword}
                  onChange={(e) => setNewResetPassword(e.target.value)}
                  placeholder="Min 10 chars (upper, lower, number, symbol)"
                  title={PASSWORD_POLICY_HINT}
                  required
                  className="w-full bg-slate-950 border border-slate-700 rounded-lg px-3 py-2 text-xs text-white font-mono focus:outline-none focus:ring-2 focus:ring-blue-600"
                />
              </div>
              <div className="space-y-1">
                <label className="block text-xs font-semibold text-slate-300">Confirm New Password</label>
                <input
                  type="password"
                  value={confirmResetPassword}
                  onChange={(e) => setConfirmResetPassword(e.target.value)}
                  placeholder="Re-enter strong password"
                  required
                  className="w-full bg-slate-950 border border-slate-700 rounded-lg px-3 py-2 text-xs text-white font-mono focus:outline-none focus:ring-2 focus:ring-blue-600"
                />
              </div>
            </>
          ) : isResetMode ? (
            <div className="space-y-1">
              <label className="block text-xs font-semibold text-slate-300">
                Registered Email Address
              </label>
              <div className="relative">
                <div className="absolute inset-y-0 left-0 pl-3 flex items-center pointer-events-none text-slate-500">
                  <User className="w-4 h-4" />
                </div>
                <input
                  type="email"
                  value={identifier}
                  onChange={(e) => setIdentifier(e.target.value)}
                  placeholder="owner@company.com"
                  disabled={isSubmitting}
                  required
                  autoFocus
                  className="w-full bg-slate-950 border border-slate-700 rounded-lg pl-9 pr-3 py-2 text-xs text-white placeholder-slate-500 focus:outline-none focus:ring-2 focus:ring-blue-600"
                />
              </div>
            </div>
          ) : !isMfaStep ? (
            <>
              {/* Username or Email */}
              <div className="space-y-1">
                <label className="block text-xs font-semibold text-slate-300">
                  Username or Email
                </label>
                <div className="relative">
                  <div className="absolute inset-y-0 left-0 pl-3 flex items-center pointer-events-none text-slate-500">
                    <User className="w-4 h-4" />
                  </div>
                  <input
                    type="text"
                    value={identifier}
                    onChange={(e) => setIdentifier(e.target.value)}
                    autoCapitalize="none"
                    autoCorrect="off"
                    autoComplete="username"
                    placeholder="e.g. rahul or owner@company.com"
                    disabled={isSubmitting}
                    required
                    autoFocus
                    className="w-full bg-slate-950 border border-slate-700 rounded-lg pl-9 pr-3 py-2 text-xs text-white placeholder-slate-500 focus:outline-none focus:ring-2 focus:ring-blue-600 focus:border-transparent transition-all font-sans"
                  />
                </div>
              </div>

              {/* Password or PIN */}
              <div className="space-y-1">
                <div className="flex items-center justify-between">
                  <label className="block text-xs font-semibold text-slate-300">Password or PIN</label>
                  <button
                    type="button"
                    onClick={() => {
                      setIsResetMode(true);
                      setErrorMessage(null);
                    }}
                    className="text-[10px] text-blue-400 hover:text-blue-300 underline cursor-pointer"
                  >
                    Forgot / Reset Password?
                  </button>
                </div>
                <div className="relative">
                  <div className="absolute inset-y-0 left-0 pl-3 flex items-center pointer-events-none text-slate-500">
                    <Lock className="w-4 h-4" />
                  </div>
                  <input
                    type={showPassword ? 'text' : 'password'}
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    minLength={4}
                    autoComplete="current-password"
                    placeholder="Password or 4-digit PIN"
                    disabled={isSubmitting}
                    required
                    className="w-full bg-slate-950 border border-slate-700 rounded-lg pl-9 pr-10 py-2 text-xs text-white placeholder-slate-500 focus:outline-none focus:ring-2 focus:ring-blue-600 focus:border-transparent transition-all font-mono"
                  />
                  <button
                    type="button"
                    onClick={() => setShowPassword(!showPassword)}
                    className="absolute inset-y-0 right-0 pr-3 flex items-center text-slate-500 hover:text-slate-300"
                  >
                    {showPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                  </button>
                </div>
              </div>
            </>
          ) : (
            /* TOTP 2FA Input */
            <div className="space-y-2">
              <label className="block text-xs font-semibold text-slate-300">
                6-Digit Authenticator (TOTP) Code
              </label>
              <div className="relative">
                <div className="absolute inset-y-0 left-0 pl-3 flex items-center pointer-events-none text-slate-500">
                  <KeyRound className="w-4 h-4 text-purple-400" />
                </div>
                <input
                  type="text"
                  maxLength={6}
                  value={totpCode}
                  onChange={(e) => setTotpCode(e.target.value.replace(/\D/g, ''))}
                  placeholder="123456"
                  disabled={isSubmitting}
                  autoFocus
                  required
                  className="w-full bg-slate-950 border border-purple-500/40 rounded-lg pl-9 pr-3 py-2.5 text-center font-mono font-bold tracking-[0.4em] text-base text-purple-300 placeholder-slate-600 focus:outline-none focus:ring-2 focus:ring-purple-600"
                />
              </div>
            </div>
          )}

          {/* Submit Button */}
          <button
            type="submit"
            disabled={isSubmitting}
            className="w-full bg-blue-600 hover:bg-blue-700 active:bg-blue-800 disabled:opacity-50 text-white font-bold py-2.5 px-4 rounded-lg text-xs flex items-center justify-center space-x-2 transition-all shadow-md shadow-blue-600/20 mt-2"
          >
            {isSubmitting ? (
              <>
                <Loader2 className="w-4 h-4 animate-spin" />
                <span>Verifying Credentials...</span>
              </>
            ) : (
              <>
                <span>
                  {isRecoveryStep
                    ? 'Save Strong Password'
                    : isResetMode
                    ? 'Send Password Reset Link'
                    : isMfaStep
                    ? 'Verify 2FA Code'
                    : 'Sign In to Workspace'}
                </span>
                <ArrowRight className="w-4 h-4" />
              </>
            )}
          </button>
        </form>

        {/* Footer Links */}
        <div className="pt-4 border-t border-slate-800 text-center space-y-2">
          {isResetMode || isRecoveryStep ? (
            <button
              type="button"
              onClick={() => {
                setIsResetMode(false);
                setIsRecoveryStep(false);
                setErrorMessage(null);
              }}
              className="text-xs text-slate-400 hover:text-white underline cursor-pointer"
            >
              Back to Sign In
            </button>
          ) : !isMfaStep ? (
            <p className="text-xs text-slate-400">
              New business owner?{' '}
              <Link href="/signup" className="text-blue-400 hover:text-blue-300 font-bold underline">
                Create Company Profile
              </Link>
            </p>
          ) : (
            <button
              type="button"
              onClick={() => setIsMfaStep(false)}
              className="text-xs text-slate-400 hover:text-white underline"
            >
              Back to ID & Password Login
            </button>
          )}

          <div className="flex items-center justify-center space-x-4 text-[10px] text-slate-500 pt-2">
            <span className="flex items-center space-x-1">
              <ShieldCheck className="w-3 h-3 text-emerald-400" />
              <span>TLS 256-bit Encrypted</span>
            </span>
            <span>&bull;</span>
            <span className="flex items-center space-x-1">
              <Building2 className="w-3 h-3 text-blue-400" />
              <span>Enterprise Organization RLS</span>
            </span>
          </div>
        </div>
      </div>
    </div>
  );
}

export default function LoginPage() {
  return (
    <Suspense fallback={
      <div className="min-h-screen bg-slate-950 flex items-center justify-center text-slate-400 text-xs">
        <Loader2 className="w-6 h-6 animate-spin text-blue-500" />
      </div>
    }>
      <LoginForm />
    </Suspense>
  );
}
