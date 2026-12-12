import { createClient, SupabaseClient } from '@supabase/supabase-js';

const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://demo-mas-accounting.supabase.co';
const supabaseAnonKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY || 'demo-anon-key-placeholder';

// Run once at module init BEFORE creating Supabase client:
// Strictly clean legacy localStorage sb-* keys so desktop/browser restart requires fresh login.
// NEVER touch window.sessionStorage so active tab sessions and F5 refreshes remain authenticated.
if (typeof window !== 'undefined') {
  try {
    const keysToRemove: string[] = [];
    for (let i = 0; i < window.localStorage.length; i++) {
      const key = window.localStorage.key(i);
      if (key && (key.startsWith('sb-') || key.startsWith('supabase.auth.'))) {
        keysToRemove.push(key);
      }
    }
    keysToRemove.forEach((k) => window.localStorage.removeItem(k));
  } catch (e) {
    console.warn('[MAS Auth] Unable to clean legacy localStorage auth keys:', e);
  }
}

// True singleton Supabase client across Next.js HMR reloads with sessionStorage session persistence
declare global {
  var __masSupabaseClient: SupabaseClient<any> | undefined;
}

export const supabase: SupabaseClient<any> =
  globalThis.__masSupabaseClient ||
  createClient<any>(supabaseUrl, supabaseAnonKey, {
    auth: {
      storage: typeof window !== 'undefined' ? window.sessionStorage : undefined,
      persistSession: true,
      autoRefreshToken: true,
      detectSessionInUrl: true,
    },
  });

if (process.env.NODE_ENV !== 'production') {
  globalThis.__masSupabaseClient = supabase;
}

export const isSupabaseConfigured = () => {
  return (
    process.env.NEXT_PUBLIC_SUPABASE_URL &&
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY &&
    process.env.NEXT_PUBLIC_SUPABASE_URL !== 'https://demo-mas-accounting.supabase.co'
  );
};

/**
 * Verifies the user's current password using an isolated, ephemeral Supabase client
 * (persistSession: false) so verifying never overwrites window.sessionStorage
 * or downgrades an active aal2 MFA session on the main client.
 */
export async function verifyCurrentPasswordIsolated(email: string, password: string): Promise<void> {
  if (!isSupabaseConfigured()) return;
  if (!email) {
    throw new Error('Account email is unavailable for password verification.');
  }
  const verifierClient = createClient<any>(supabaseUrl, supabaseAnonKey, {
    auth: {
      persistSession: false,
      autoRefreshToken: false,
      detectSessionInUrl: false,
    },
  });
  const { error } = await verifierClient.auth.signInWithPassword({
    email,
    password,
  });
  if (error) {
    throw new Error('Current password is incorrect.');
  }
}
