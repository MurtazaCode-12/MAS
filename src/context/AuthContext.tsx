'use client';

import React, { createContext, useContext, useState, useEffect, useCallback, useRef } from 'react';
import { User, Session } from '@supabase/supabase-js';
import { useRouter, usePathname } from 'next/navigation';
import { supabase, isSupabaseConfigured } from '@/lib/supabase';
import { toSupabaseStaffPassword, type ProfileAuthMode } from '@/lib/staff-auth';
import { STRICT_SUPER_ADMIN_EMAIL, isStrictPlatformSuperAdmin } from '@/lib/super-admin';
import {
  clearOfflineSessionSnapshot,
  getOfflineSessionSnapshot,
  isNetworkOfflineError,
  isOfflineSnapshotValid,
  saveOfflineSessionSnapshot,
} from '@/lib/offline-store';
import { formatUserError } from '@/lib/format-user-error';

export interface UserProfile {
  id: string;
  email: string;
  full_name?: string;
  phone?: string;
  username?: string;
  auth_mode?: ProfileAuthMode;
  role?: string;
  store_id?: string;
  is_super_admin?: boolean;
  has_completed_onboarding?: boolean;
}

interface AuthContextValue {
  user: User | null;
  session: Session | null;
  profile: UserProfile | null;
  isLoading: boolean;
  isProfileLoading: boolean;
  isAuthInitialized: boolean;
  isOfflineSession: boolean;
  offlineReverifyNeeded: boolean;
  isSuperAdmin: boolean;
  isMfaVerified: boolean;
  mfaFactorId: string | null;
  signIn: (emailOrUsername: string, password: string) => Promise<{ success: boolean; error?: string; requiresMfa?: boolean }>;
  verifyMfaOtp: (code: string) => Promise<{ success: boolean; error?: string }>;
  signUp: (email: string, password: string, fullName: string, phone?: string) => Promise<{ success: boolean; error?: string }>;
  signOut: () => Promise<void>;
  refreshProfile: (opts?: { silent?: boolean }) => Promise<UserProfile | null>;
}

const AuthContext = createContext<AuthContextValue | undefined>(undefined);

// Inactivity limits (120 mins for production stability; disabled in development)
const INACTIVITY_TIMEOUT_MS = 120 * 60 * 1000; // 120 mins

export function AuthProvider({ children }: { children: React.ReactNode }) {
  const router = useRouter();
  const pathname = usePathname();

  const [user, setUser] = useState<User | null>(null);
  const [session, setSession] = useState<Session | null>(null);
  const [profile, setProfile] = useState<UserProfile | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const [isProfileLoading, setIsProfileLoading] = useState(false);
  const [isAuthInitialized, setIsAuthInitialized] = useState(false);
  const [isOfflineSession, setIsOfflineSession] = useState(false);
  const [offlineReverifyNeeded, setOfflineReverifyNeeded] = useState(false);
  const [isMfaVerified, setIsMfaVerified] = useState(false);
  const [mfaFactorId, setMfaFactorId] = useState<string | null>(null);

  const lastActivityRef = useRef<number>(Date.now());
  const inactivityTimerRef = useRef<NodeJS.Timeout | null>(null);
  const hasLoadedProfileForUserIdRef = useRef<string | null>(null);

  // Strict Single Source of Truth: server-signed JWT app_metadata.is_super_admin === true AND email === murtaza@mcodes.tech
  // NEVER read user_metadata or mutable profile flags for Super Admin privileges
  const isSuperAdmin = isStrictPlatformSuperAdmin(session?.user ?? user);

  // 1. Fetch Profile and Role Data (Decoupled from Sign-Out / Auth redirects)
  const fetchUserProfile = useCallback(
    async (currentUser: User, opts?: { silent?: boolean }): Promise<UserProfile | null> => {
      const shouldShowLoader =
        !opts?.silent && hasLoadedProfileForUserIdRef.current !== currentUser.id;
      if (shouldShowLoader) {
        setIsProfileLoading(true);
      }
      try {
        if (!isSupabaseConfigured() || !supabase) {
          const mockProfile: UserProfile = {
            id: currentUser.id,
            email: currentUser.email || 'demo@mcodes.tech',
            full_name: currentUser.user_metadata?.full_name || 'Admin User',
            phone: currentUser.user_metadata?.phone || '',
            is_super_admin: currentUser.app_metadata?.is_super_admin === true,
            has_completed_onboarding: true,
          };
          setProfile(mockProfile);
          hasLoadedProfileForUserIdRef.current = currentUser.id;
          setIsMfaVerified(true);
          return mockProfile;
        }

        let profileRow: any = null;
        let staffData: any = null;
        let userStoreRows: any[] = [];
        let storeOwnerData: any = null;
        let encounteredOfflineErr = typeof navigator !== 'undefined' && !navigator.onLine;

        if (!encounteredOfflineErr) {
          try {
            const { data, error } = await supabase
              .from('profiles')
              .select('id, email, full_name, phone, username, auth_mode, is_super_admin, onboarding_completed')
              .eq('id', currentUser.id)
              .maybeSingle();
            if (error) {
              if (isNetworkOfflineError(error)) {
                encounteredOfflineErr = true;
              } else {
                const fb = await supabase
                  .from('profiles')
                  .select('id, email, full_name, phone, is_super_admin')
                  .eq('id', currentUser.id)
                  .maybeSingle();
                profileRow = fb.data ?? null;
              }
            } else {
              profileRow = data;
            }
          } catch (e: any) {
            if (isNetworkOfflineError(e)) encounteredOfflineErr = true;
            console.warn('[MAS Auth] Notice: profiles lookup failed:', e.message);
          }

          if (!encounteredOfflineErr) {
            try {
              const { data, error } = await supabase
                .from('staff_members')
                .select('*')
                .eq('email', currentUser.email)
                .limit(5);
              if (error && isNetworkOfflineError(error)) encounteredOfflineErr = true;
              else if (error) console.warn('[MAS Auth] Notice: staff_members lookup warning:', error.message);
              staffData = Array.isArray(data) && data.length > 0 ? data[0] : null;
            } catch (e: any) {
              if (isNetworkOfflineError(e)) encounteredOfflineErr = true;
              console.warn('[MAS Auth] Notice: staff_members lookup failed:', e.message);
            }

            try {
              const { data, error } = await supabase
                .from('user_stores')
                .select('*')
                .eq('user_id', currentUser.id)
                .eq('is_active', true)
                .limit(20);
              if (error && isNetworkOfflineError(error)) encounteredOfflineErr = true;
              else if (error) console.warn('[MAS Auth] Notice: user_stores lookup warning:', error.message);
              userStoreRows = Array.isArray(data) ? data : [];
            } catch (e: any) {
              if (isNetworkOfflineError(e)) encounteredOfflineErr = true;
              console.warn('[MAS Auth] Notice: user_stores lookup failed:', e.message);
            }

            try {
              const { data, error } = await supabase
                .from('stores')
                .select('id, name, license_status, onboarding_completed')
                .eq('owner_email', currentUser.email)
                .limit(5);
              if (error && isNetworkOfflineError(error)) encounteredOfflineErr = true;
              else if (error) console.warn('[MAS Auth] Notice: stores lookup warning:', error.message);
              storeOwnerData = Array.isArray(data) && data.length > 0 ? data[0] : null;
            } catch (e: any) {
              if (isNetworkOfflineError(e)) encounteredOfflineErr = true;
              console.warn('[MAS Auth] Notice: stores lookup failed:', e.message);
            }
          }
        }

        if (encounteredOfflineErr) {
          const snap = await getOfflineSessionSnapshot();
          if (snap && isOfflineSnapshotValid(snap) && snap.user_id === currentUser.id) {
            const offlineProfile: UserProfile = {
              id: snap.user_id,
              email: snap.email || currentUser.email || '',
              full_name: snap.full_name || currentUser.user_metadata?.full_name || 'Authorized User',
              phone: snap.phone || currentUser.user_metadata?.phone || '',
              username: snap.username,
              auth_mode: snap.auth_mode || 'STANDARD',
              role: snap.role || 'OWNER',
              store_id: snap.active_store_id,
              is_super_admin: Boolean(snap.app_metadata?.is_super_admin && isStrictPlatformSuperAdmin(currentUser)),
              has_completed_onboarding: snap.onboarding_completed,
            };
            setProfile(offlineProfile);
            setIsOfflineSession(true);
            hasLoadedProfileForUserIdRef.current = currentUser.id;
            setMfaFactorId(null);
            setIsMfaVerified(true);
            return offlineProfile;
          }
        }

        // Strict Super-Admin evaluation (JWT app_metadata.is_super_admin + murtaza@mcodes.tech ONLY)
        const isSuper = isStrictPlatformSuperAdmin(currentUser);

        const primaryUserStore =
          userStoreRows.find((r) => r.is_super_admin || r.role === 'OWNER' || r.role === 'COMPANY_ADMIN') ||
          userStoreRows[0] ||
          null;

        const storeId = staffData?.store_id || primaryUserStore?.store_id || storeOwnerData?.id;
        const authMode: ProfileAuthMode =
          profileRow?.auth_mode === 'STAFF_SIMPLE' ||
          currentUser.user_metadata?.auth_mode === 'STAFF_SIMPLE'
            ? 'STAFF_SIMPLE'
            : 'STANDARD';
        const resolvedUsername =
          typeof profileRow?.username === 'string' && profileRow.username.trim()
            ? profileRow.username.trim()
            : typeof currentUser.user_metadata?.username === 'string'
            ? currentUser.user_metadata.username.trim()
            : undefined;

        const completedOnboarding = isSuper
          ? true
          : typeof profileRow?.onboarding_completed === 'boolean'
          ? profileRow.onboarding_completed
          : authMode === 'STAFF_SIMPLE'
          ? true
          : Boolean(
              storeId &&
                storeOwnerData?.license_status !== 'PENDING_ONBOARDING' &&
                currentUser.user_metadata?.onboarding_completed
            );

        const nextProfile: UserProfile = {
          id: currentUser.id,
          email: profileRow?.email || currentUser.email || '',
          full_name: profileRow?.full_name || currentUser.user_metadata?.full_name || staffData?.name || 'Authorized User',
          phone: profileRow?.phone || currentUser.user_metadata?.phone || staffData?.phone || '',
          username: resolvedUsername,
          auth_mode: authMode,
          role: isSuper ? 'SUPER_ADMIN' : (staffData?.role || primaryUserStore?.role || 'OWNER'),
          store_id: storeId,
          is_super_admin: isSuper,
          has_completed_onboarding: completedOnboarding,
        };
        setProfile(nextProfile);
        setIsOfflineSession(false);
        hasLoadedProfileForUserIdRef.current = currentUser.id;

        // Check MFA enrollment & assurance status cleanly
        let mfaPassed = true;
        try {
          const { data: factors } = await supabase.auth.mfa.listFactors();
          const totpFactor = factors?.totp?.find((f) => f.status === 'verified');
          if (totpFactor) {
            setMfaFactorId(totpFactor.id);
            const { data: aal } = await supabase.auth.mfa.getAuthenticatorAssuranceLevel();
            mfaPassed = aal?.currentLevel === 'aal2';
            setIsMfaVerified(mfaPassed);
          } else {
            setMfaFactorId(null);
            setIsMfaVerified(true); // No MFA factor enrolled yet
          }
        } catch (mfaErr: any) {
          console.warn('[MAS Auth] MFA check notice:', mfaErr.message);
          setMfaFactorId(null);
          setIsMfaVerified(true);
        }

        // Persist non-secret 14-day offline snapshot once verified (never stores passwords/tokens)
        if (!encounteredOfflineErr && mfaPassed) {
          await saveOfflineSessionSnapshot({
            user_id: currentUser.id,
            email: nextProfile.email,
            full_name: nextProfile.full_name,
            phone: nextProfile.phone,
            username: nextProfile.username,
            role: nextProfile.role,
            auth_mode: nextProfile.auth_mode,
            app_metadata: { is_super_admin: Boolean(currentUser.app_metadata?.is_super_admin) },
            active_store_id: storeId,
            onboarding_completed: completedOnboarding,
            verified_at: new Date().toISOString(),
          });
        }
        return nextProfile;
      } catch (err: any) {
        console.warn('[MAS Auth] Profile load fallback:', err.message);
        const fallbackProfile: UserProfile = {
          id: currentUser.id,
          email: currentUser.email || '',
          full_name: currentUser.user_metadata?.full_name || 'MAS User',
          is_super_admin: isStrictPlatformSuperAdmin(currentUser),
          has_completed_onboarding: Boolean(currentUser.user_metadata?.onboarding_completed),
        };
        setProfile(fallbackProfile);
        return fallbackProfile;
      } finally {
        setIsProfileLoading(false);
      }
    },
    []
  );

  const refreshProfile = useCallback(
    async (opts?: { silent?: boolean }): Promise<UserProfile | null> => {
      if (user) {
        return await fetchUserProfile(user, { silent: opts?.silent ?? true });
      }
      return null;
    },
    [user, fetchUserProfile]
  );

  // 2. Initial Session Check on App Mount
  useEffect(() => {
    let mounted = true;

    async function initAuth() {
      try {
        if (!isSupabaseConfigured() || !supabase) {
          if (mounted) {
            setIsAuthInitialized(true);
            setIsLoading(false);
          }
          return;
        }

        const { data, error } = await supabase.auth.getSession();
        if (error) {
          console.warn('[MAS Auth] getSession returned error:', error.message);
        }

        if (mounted) {
          if (data?.session?.user) {
            setSession(data.session);
            setUser(data.session.user);
            setIsOfflineSession(false);
            setOfflineReverifyNeeded(false);
            lastActivityRef.current = Date.now();
            await fetchUserProfile(data.session.user);
          } else if (typeof navigator !== 'undefined' && !navigator.onLine) {
            const snap = await getOfflineSessionSnapshot();
            if (snap && isOfflineSnapshotValid(snap)) {
              const syntheticUser = {
                id: snap.user_id,
                email: snap.email,
                aud: 'authenticated',
                role: 'authenticated',
                created_at: snap.verified_at,
                app_metadata: snap.app_metadata || {},
                user_metadata: {
                  full_name: snap.full_name,
                  phone: snap.phone,
                  username: snap.username,
                  auth_mode: snap.auth_mode,
                  onboarding_completed: snap.onboarding_completed,
                },
              } as unknown as User;
              setUser(syntheticUser);
              setSession(null);
              setProfile({
                id: snap.user_id,
                email: snap.email,
                full_name: snap.full_name,
                phone: snap.phone,
                username: snap.username,
                auth_mode: snap.auth_mode || 'STANDARD',
                role: snap.role || 'OWNER',
                store_id: snap.active_store_id,
                is_super_admin: Boolean(
                  snap.app_metadata?.is_super_admin && isStrictPlatformSuperAdmin(syntheticUser)
                ),
                has_completed_onboarding: snap.onboarding_completed,
              });
              setIsOfflineSession(true);
              setOfflineReverifyNeeded(false);
              setMfaFactorId(null);
              setIsMfaVerified(true);
              hasLoadedProfileForUserIdRef.current = snap.user_id;
            } else {
              setSession(null);
              setUser(null);
            }
          } else {
            setSession(null);
            setUser(null);
          }
        }
      } catch (err: any) {
        console.warn('[MAS Auth] Auth initialization check error:', err.message);
      } finally {
        if (mounted) {
          setIsAuthInitialized(true);
          setIsLoading(false);
        }
      }
    }

    initAuth();

    const handleOnlineReverify = async () => {
      if (!mounted || !isSupabaseConfigured() || !supabase) return;
      try {
        const { data } = await supabase.auth.getSession();
        if (data?.session?.user) {
          setSession(data.session);
          setUser(data.session.user);
          setIsOfflineSession(false);
          setOfflineReverifyNeeded(false);
          await fetchUserProfile(data.session.user, { silent: true });
        } else {
          const snap = await getOfflineSessionSnapshot();
          if (snap && isOfflineSnapshotValid(snap)) {
            setOfflineReverifyNeeded(true);
          }
        }
      } catch {
        // Ignore transient reconnect check errors
      }
    };
    if (typeof window !== 'undefined') {
      window.addEventListener('online', handleOnlineReverify);
    }

    // Listen to Supabase auth state transitions
    const { data: authListener } = supabase.auth.onAuthStateChange(async (event, newSession) => {
      if (!mounted) return;

      if (event === 'SIGNED_IN' || event === 'TOKEN_REFRESHED' || event === 'USER_UPDATED') {
        lastActivityRef.current = Date.now();
        setIsOfflineSession(false);
        setOfflineReverifyNeeded(false);
      }

      if (event === 'SIGNED_OUT') {
        setSession(null);
        setUser(null);
        hasLoadedProfileForUserIdRef.current = null;
        setProfile(null);
        setIsOfflineSession(false);
        setOfflineReverifyNeeded(false);
        setIsMfaVerified(false);
        setIsAuthInitialized(true);
        setIsLoading(false);
        return;
      }

      if (newSession?.user) {
        setSession(newSession);
        setUser(newSession.user);
        const silent = event === 'USER_UPDATED' || event === 'TOKEN_REFRESHED';
        await fetchUserProfile(newSession.user, { silent });
      } else if (typeof navigator === 'undefined' || navigator.onLine) {
        setSession(null);
        setUser(null);
        hasLoadedProfileForUserIdRef.current = null;
        setProfile(null);
        setIsMfaVerified(false);
      }

      setIsAuthInitialized(true);
      setIsLoading(false);
    });

    return () => {
      mounted = false;
      if (typeof window !== 'undefined') {
        window.removeEventListener('online', handleOnlineReverify);
      }
      authListener?.subscription?.unsubscribe();
    };
  }, [fetchUserProfile]);

  // 3. User Sign Out
  const signOut = useCallback(async () => {
    try {
      if (isSupabaseConfigured() && supabase) {
        await supabase.auth.signOut({ scope: 'local' });
      }
    } catch (err: any) {
      console.warn('[MAS Auth] Sign out warning:', err.message);
    } finally {
      await clearOfflineSessionSnapshot();
      if (typeof window !== 'undefined') {
        window.sessionStorage.clear();
        window.localStorage.removeItem('mas_active_store_id');
      }
      hasLoadedProfileForUserIdRef.current = null;
      setUser(null);
      setSession(null);
      setProfile(null);
      setIsOfflineSession(false);
      setOfflineReverifyNeeded(false);
      setIsMfaVerified(false);
      router.push('/login');
    }
  }, [router]);

  // 4. Inactivity Session Timeout Monitor (120 mins, disabled in dev mode)
  const resetInactivity = useCallback(() => {
    lastActivityRef.current = Date.now();
  }, []);

  useEffect(() => {
    if (!user || !isAuthInitialized) return;
    if (process.env.NODE_ENV === 'development') return;

    // Reset timestamp whenever an active session mounts
    lastActivityRef.current = Date.now();

    const checkInactivity = () => {
      const now = Date.now();
      const elapsed = now - (lastActivityRef.current || now);
      if (elapsed >= INACTIVITY_TIMEOUT_MS) {
        console.warn(`[MAS Security] Session timed out after 120 minutes of inactivity.`);
        signOut();
      }
    };

    inactivityTimerRef.current = setInterval(checkInactivity, 60000); // Check every 60s

    const activityEvents = ['pointerdown', 'keydown', 'mousedown', 'touchstart', 'scroll', 'input'];
    activityEvents.forEach((ev) => window.addEventListener(ev, resetInactivity, { passive: true }));

    return () => {
      if (inactivityTimerRef.current) clearInterval(inactivityTimerRef.current);
      activityEvents.forEach((ev) => window.removeEventListener(ev, resetInactivity));
    };
  }, [user, isAuthInitialized, resetInactivity, signOut]);

  // 5. Sign In (Support Email or Username)
  const signIn = async (emailOrUsername: string, password: string) => {
    if (!isSupabaseConfigured() || !supabase) {
      // Offline/Local mock simulation
      const mockUser: User = {
        id: 'mock-user-001',
        app_metadata: {},
        user_metadata: { full_name: 'Store Manager', phone: '9820112233' },
        aud: 'authenticated',
        created_at: new Date().toISOString(),
        email: emailOrUsername.includes('@') ? emailOrUsername : `${emailOrUsername}@mas.local`,
      } as any;
      lastActivityRef.current = Date.now();
      setUser(mockUser);
      setProfile({
        id: mockUser.id,
        email: mockUser.email || '',
        full_name: 'Store Manager',
        has_completed_onboarding: true,
      });
      setIsMfaVerified(true);
      return { success: true };
    }

    try {
      const trimmedIdent = emailOrUsername.trim();
      if (!trimmedIdent) {
        return { success: false, error: 'Invalid username or password.' };
      }

      const superAdminShortcutEmail =
        trimmedIdent.toLowerCase() === 'mcodes' ? STRICT_SUPER_ADMIN_EMAIL : null;

      let resolvedEmail = superAdminShortcutEmail || '';
      let resolvedAuthMode: ProfileAuthMode = 'STANDARD';

      if (!superAdminShortcutEmail) {
        const { data: resolvedRows, error: resolveErr } = await supabase.rpc(
          'resolve_login_identity',
          { p_identifier: trimmedIdent }
        );
        const resolved = Array.isArray(resolvedRows) ? resolvedRows[0] : resolvedRows;
        if (resolveErr || !resolved?.email) {
          return { success: false, error: 'Invalid username or password.' };
        }
        resolvedEmail = String(resolved.email).trim().toLowerCase();
        resolvedAuthMode = resolved.auth_mode === 'STAFF_SIMPLE' ? 'STAFF_SIMPLE' : 'STANDARD';
      }

      const authPassword =
        resolvedAuthMode === 'STAFF_SIMPLE' ? toSupabaseStaffPassword(password) : password;

      const { data, error } = await supabase.auth.signInWithPassword({
        email: resolvedEmail,
        password: authPassword,
      });

      if (error) {
        const errMsg = String(error.message || '');
        if (/invalid login credentials/i.test(errMsg)) {
          return { success: false, error: 'Invalid username or password.' };
        }
        return { success: false, error: errMsg || 'Invalid username or password.' };
      }

      if (data.user) {
        if (typeof window !== 'undefined') {
          // Clear any cached store ID from a prior user on this workstation before hydrating the signed-in tenant
          window.localStorage.removeItem('mas_active_store_id');
        }
        lastActivityRef.current = Date.now();
        setUser(data.user);
        setSession(data.session);
        await fetchUserProfile(data.user);

        // Check if TOTP MFA is enrolled
        const { data: factors } = await supabase.auth.mfa.listFactors();
        const totp = factors?.totp?.find((f) => f.status === 'verified');
        if (totp) {
          setMfaFactorId(totp.id);
          setIsMfaVerified(false);
          return { success: true, requiresMfa: true };
        } else {
          setIsMfaVerified(true);
        }
      }

      return { success: true };
    } catch (err: any) {
      if (isNetworkOfflineError(err) || (typeof navigator !== 'undefined' && !navigator.onLine)) {
        return {
          success: false,
          error: 'Offline: connect to the internet for initial sign-in.',
        };
      }
      return { success: false, error: formatUserError(err).message || err.message || 'Authentication error occurred.' };
    }
  };

  // 6. Verify TOTP MFA
  const verifyMfaOtp = async (code: string) => {
    if (!mfaFactorId || !supabase) {
      setIsMfaVerified(true);
      return { success: true };
    }

    try {
      const challengeRes = await supabase.auth.mfa.challenge({ factorId: mfaFactorId });
      if (challengeRes.error) {
        return { success: false, error: challengeRes.error.message };
      }

      const verifyRes = await supabase.auth.mfa.verify({
        factorId: mfaFactorId,
        challengeId: challengeRes.data.id,
        code,
      });

      if (verifyRes.error) {
        return { success: false, error: verifyRes.error.message };
      }

      lastActivityRef.current = Date.now();
      setIsMfaVerified(true);
      if (user) {
        await fetchUserProfile(user, { silent: true });
      }
      return { success: true };
    } catch (err: any) {
      return { success: false, error: err.message || 'MFA verification failed' };
    }
  };

  // 7. Self-Service Sign Up
  const signUp = async (email: string, password: string, fullName: string, phone?: string) => {
    if (!isSupabaseConfigured() || !supabase) {
      return { success: false, error: 'Database connection is not configured.' };
    }

    try {
      const { data, error } = await supabase.auth.signUp({
        email: email.trim(),
        password,
        options: {
          data: {
            full_name: fullName.trim(),
            phone: phone?.trim() || '',
            onboarding_completed: false,
          },
        },
      });

      if (error) {
        return { success: false, error: error.message };
      }

      if (data.user) {
        if (typeof window !== 'undefined') {
          // Clear any cached store ID from a prior user on this workstation before hydrating the signed-in tenant
          window.localStorage.removeItem('mas_active_store_id');
        }
        lastActivityRef.current = Date.now();
        setUser(data.user);
        setSession(data.session);
        await fetchUserProfile(data.user);
      }

      return { success: true };
    } catch (err: any) {
      return { success: false, error: err.message || 'Account registration failed' };
    }
  };

  return (
    <AuthContext.Provider
      value={{
        user,
        session,
        profile,
        isLoading,
        isProfileLoading,
        isAuthInitialized,
        isOfflineSession,
        offlineReverifyNeeded,
        isSuperAdmin,
        isMfaVerified,
        mfaFactorId,
        signIn,
        verifyMfaOtp,
        signUp,
        signOut,
        refreshProfile,
      }}
    >
      {children}
    </AuthContext.Provider>
  );
}

export function useAuth() {
  const context = useContext(AuthContext);
  if (!context) {
    throw new Error('useAuth must be used within an AuthProvider');
  }
  return context;
}
