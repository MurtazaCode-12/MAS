'use client';

import React, { useEffect } from 'react';
import { useRouter, usePathname } from 'next/navigation';
import { useAuth } from '@/context/AuthContext';
import { useStaffRole } from '@/context/StaffRoleContext';
import { useTenantConfig } from '@/context/TenantConfigContext';
import { ShieldAlert, Loader2, LogOut, PhoneCall } from 'lucide-react';
import { MasLogo } from '@/components/BrandLogo';
import { normalizeAppPath } from '@/lib/route-path';
import { isStrictPlatformSuperAdmin } from '@/lib/super-admin';

export default function AuthGuard({ children }: { children: React.ReactNode }) {
  const router = useRouter();
  const pathname = normalizeAppPath(usePathname());
  const { user, profile, isLoading, isProfileLoading, isAuthInitialized, isSuperAdmin, isMfaVerified, mfaFactorId, signOut } = useAuth();
  const { activeStaff, isCompanyAdmin } = useStaffRole();
  const { activeStore, lifecycleState, isLoading: isTenantLoading } = useTenantConfig();

  const isStrictSuperAdmin = Boolean(
    isSuperAdmin === true && isStrictPlatformSuperAdmin(user)
  );
  const isPublicRoute = pathname === '/login' || pathname === '/signup';
  const isSuperAdminRoute = pathname === '/super-admin';
  const isAdminRoute = pathname === '/admin' || pathname === '/staff' || pathname === '/settings/staff';
  const canAccessAdminRoutes = Boolean(
    isStrictSuperAdmin ||
    isCompanyAdmin ||
    profile?.role === 'OWNER' ||
    profile?.role === 'COMPANY_ADMIN' ||
    profile?.role === 'ADMIN' ||
    activeStaff?.custom_permissions?.can_manage_staff
  );

  const isStoreOnboardingAdmin = Boolean(
    !profile?.store_id ||
      isCompanyAdmin ||
      ['OWNER', 'COMPANY_ADMIN', 'ADMIN'].includes(String(profile?.role || '').toUpperCase())
  );

  const needsOnboarding = Boolean(
    profile &&
      !isStrictSuperAdmin &&
      isStoreOnboardingAdmin &&
      (profile.has_completed_onboarding === false ||
        (!isTenantLoading &&
          activeStore?.id &&
          (lifecycleState.isPendingOnboarding || activeStore.onboarding_completed === false)))
  );

  useEffect(() => {
    // Strictly wait until auth session AND profile resolution have completed
    if (!isAuthInitialized || isLoading || isProfileLoading) return;

    // 1. Unauthenticated users redirected to /login
    if (!user) {
      if (!isPublicRoute) {
        router.replace('/login');
      }
      return;
    }

    // Wait for user profile to resolve before making route decisions
    if (!profile) {
      return;
    }

    // Strict /super-admin route isolation (murtaza@mcodes.tech + app_metadata.is_super_admin ONLY)
    if (isSuperAdminRoute && !isStrictSuperAdmin) {
      router.replace('/');
      return;
    }

    // 2. MFA enforcement (Super-Admin handles inline MFA prompt inside /super-admin without triggering 403/redirect flash)
    if (mfaFactorId && !isMfaVerified) {
      if (pathname !== '/login' && !(isSuperAdminRoute && isStrictSuperAdmin)) {
        router.replace('/login?mfa=true');
      }
      return;
    }

    // 3. First-login profile / company onboarding check (also triggered for PENDING_ONBOARDING stores)
    if (needsOnboarding && !isSuperAdminRoute) {
      if (pathname !== '/onboarding') {
        router.replace('/onboarding');
      }
      return;
    }

    // 4. Authenticated users visiting public login/signup routes
    if (isPublicRoute) {
      router.replace('/');
      return;
    }

    // 5. If onboarding is already completed and user visits /onboarding
    if (pathname === '/onboarding' && !needsOnboarding) {
      router.replace('/');
      return;
    }

    // 6. Admin and Staff RBAC route protection
    if (isAdminRoute && !canAccessAdminRoutes) {
      router.replace('/');
      return;
    }
  }, [
    user,
    profile,
    isLoading,
    isProfileLoading,
    isAuthInitialized,
    isPublicRoute,
    pathname,
    router,
    isSuperAdminRoute,
    isStrictSuperAdmin,
    mfaFactorId,
    isMfaVerified,
    isAdminRoute,
    canAccessAdminRoutes,
    needsOnboarding,
  ]);

  // Loading state during initial session bootstrap or profile load (never show 403 while loading)
  if (!isAuthInitialized || isLoading || isProfileLoading || (user && !profile)) {
    return (
      <div className="min-h-screen bg-slate-900 flex flex-col items-center justify-center text-slate-300">
        <div className="flex flex-col items-center space-y-4">
          <MasLogo variant="dark" />
          <div className="flex items-center space-x-2 text-xs font-semibold tracking-wider text-slate-400">
            <Loader2 className="w-4 h-4 animate-spin text-blue-500" />
            <span>AUTHENTICATING SECURE ERP SESSION...</span>
          </div>
        </div>
      </div>
    );
  }

  // Allow public routes through; only allow /super-admin when strictly authorized
  if (isPublicRoute) {
    return <>{children}</>;
  }

  if (isSuperAdminRoute) {
    if (isStrictSuperAdmin) {
      return <>{children}</>;
    }
    return (
      <div className="min-h-screen bg-[#F8FAFC] flex flex-col items-center justify-center text-[#475569]">
        <div className="flex items-center space-x-2 text-xs font-semibold tracking-wider">
          <Loader2 className="w-4 h-4 animate-spin text-[#2563EB]" />
          <span>REDIRECTING TO WORKSPACE...</span>
        </div>
      </div>
    );
  }

  // Block rendering private routes until authenticated (render spinner instead of blank page while redirecting)
  if (!user || (mfaFactorId && !isMfaVerified) || (needsOnboarding && pathname !== '/onboarding' && pathname !== '/super-admin')) {
    return (
      <div className="min-h-screen bg-slate-900 flex flex-col items-center justify-center text-slate-300">
        <div className="flex flex-col items-center space-y-4">
          <MasLogo variant="dark" />
          <div className="flex items-center space-x-2 text-xs font-semibold tracking-wider text-slate-400">
            <Loader2 className="w-4 h-4 animate-spin text-blue-500" />
            <span>REDIRECTING TO SECURE WORKSPACE...</span>
          </div>
        </div>
      </div>
    );
  }

  // Full-screen Hard Lock Screen for SUSPENDED / REVOKED / Expired past grace_until (Super Admin bypasses)
  if (!isStrictSuperAdmin && !isTenantLoading && lifecycleState.isLocked && pathname !== '/super-admin') {
    const statusLabel =
      lifecycleState.effectiveStatus === 'REVOKED'
        ? 'License Revoked'
        : 'Subscription Suspended';
    return (
      <div className="min-h-screen bg-[#F8FAFC] flex flex-col items-center justify-center p-4 select-none">
        <div className="w-full max-w-md bg-white border border-[#E2E8F0] rounded-[10px] p-6 space-y-5 text-center">
          <div className="flex justify-center">
            <MasLogo variant="light" />
          </div>
          <div className="w-12 h-12 rounded-full bg-rose-50 border border-rose-200 flex items-center justify-center mx-auto">
            <ShieldAlert className="w-6 h-6 text-rose-600" />
          </div>
          <div className="space-y-1.5">
            <span className="inline-block px-2 py-0.5 text-[10px] font-bold uppercase tracking-wider bg-rose-100 text-rose-800 border border-rose-200 rounded-[4px]">
              {lifecycleState.effectiveStatus}
            </span>
            <h1 className="text-[16px] font-bold text-[#0F172A]">
              {statusLabel} — Contact MCodes Support
            </h1>
            <p className="text-[13px] text-[#475569] leading-relaxed">
              {lifecycleState.lockReason ||
                'Access to this organization workspace is currently disabled due to subscription or licensing status.'}
            </p>
          </div>
          <div className="bg-[#F8FAFC] border border-[#E2E8F0] rounded-[8px] p-3 text-left text-[12px] space-y-1 text-[#334155]">
            <div className="flex justify-between">
              <span className="text-[#64748B]">Organization:</span>
              <span className="font-semibold text-[#0F172A]">{activeStore?.trade_name || activeStore?.name}</span>
            </div>
            <div className="flex justify-between">
              <span className="text-[#64748B]">Signed in as:</span>
              <span className="font-mono text-[#0F172A]">{profile?.email || user.email}</span>
            </div>
            {activeStore?.subscription_expires_at && (
              <div className="flex justify-between">
                <span className="text-[#64748B]">Term Ended:</span>
                <span className="font-mono text-rose-700">{activeStore.subscription_expires_at.split('T')[0]}</span>
              </div>
            )}
          </div>
          <div className="flex items-center justify-between gap-3 pt-1">
            <a
              href="mailto:support@mcodes.tech?subject=MAS%20License%20Renewal"
              className="flex-1 inline-flex items-center justify-center gap-1.5 px-3 py-2 bg-[#2563EB] hover:bg-[#1D4ED8] text-white text-[12px] font-semibold rounded-[6px] transition"
            >
              <PhoneCall className="w-3.5 h-3.5" />
              <span>Contact MCodes Support</span>
            </a>
            <button
              type="button"
              onClick={() => signOut()}
              className="inline-flex items-center justify-center gap-1.5 px-3.5 py-2 bg-white hover:bg-[#F1F5F9] text-[#0F172A] border border-[#CBD5E1] text-[12px] font-semibold rounded-[6px] transition cursor-pointer"
            >
              <LogOut className="w-3.5 h-3.5" />
              <span>Sign Out</span>
            </button>
          </div>
        </div>
      </div>
    );
  }

  // Block super-admin if unauthorized
  if (pathname === '/super-admin' && !isSuperAdmin) {
    return (
      <div className="min-h-screen bg-slate-900 flex flex-col items-center justify-center p-4">
        <div className="bg-slate-800 border border-rose-500/40 p-6 rounded-lg max-w-md text-center space-y-3">
          <ShieldAlert className="w-10 h-10 text-rose-500 mx-auto" />
          <h2 className="text-base font-bold text-white">403 — Super-Admin Access Denied</h2>
          <p className="text-xs text-slate-400">
            Your account does not have validated Super-Admin authority. Access to the global multi-tenant console is restricted.
          </p>
          <button
            onClick={() => router.push('/')}
            className="px-4 py-2 bg-blue-600 hover:bg-blue-700 text-white text-xs font-bold rounded"
          >
            Return to Dashboard
          </button>
        </div>
      </div>
    );
  }

  // Block admin & staff routes if unauthorized
  if (isAdminRoute && !canAccessAdminRoutes) {
    return (
      <div className="min-h-screen bg-slate-900 flex flex-col items-center justify-center p-4">
        <div className="bg-slate-800 border border-rose-500/40 p-6 rounded-lg max-w-md text-center space-y-3">
          <ShieldAlert className="w-10 h-10 text-rose-500 mx-auto" />
          <h2 className="text-base font-bold text-white">403 — Administrative Access Denied</h2>
          <p className="text-xs text-slate-400">
            Access to System Administration and Staff RBAC settings is restricted to Organization Owners, Administrators, and Super-Admins.
          </p>
          <button
            onClick={() => router.push('/')}
            className="px-4 py-2 bg-blue-600 hover:bg-blue-700 text-white text-xs font-bold rounded"
          >
            Return to Billing Counter
          </button>
        </div>
      </div>
    );
  }

  return <>{children}</>;
}
