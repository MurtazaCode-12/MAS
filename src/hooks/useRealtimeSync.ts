'use client';

import { useEffect, useRef, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import type { RealtimeChannel } from '@supabase/supabase-js';
import { supabase, isSupabaseConfigured } from '@/lib/supabase';
import { useAuth } from '@/context/AuthContext';
import type { LicenseStatus6 } from '@/lib/rbac';
import {
  computeRealtimeInvalidationPlan,
  REALTIME_DEBOUNCE_MS,
  REALTIME_SYNC_TABLES,
  WAKE_SYNC_COOLDOWN_MS,
  type RealtimeInvalidationPlan,
} from '@/lib/realtime-sync-plan';

export {
  computeRealtimeInvalidationPlan,
  REALTIME_DEBOUNCE_MS,
  REALTIME_SYNC_TABLES,
  WAKE_SYNC_COOLDOWN_MS,
  type RealtimeInvalidationPlan,
};

interface UseRealtimeSyncOptions {
  storeId?: string | null;
  effectiveLicenseStatus?: LicenseStatus6 | string | null;
  trackStock: boolean;
}

/**
 * Store-scoped single-channel Supabase Realtime listener + wake-from-sleep safety net.
 * Mounted once inside MasterDataProvider; collects table updates in an 800ms window
 * to coalesce multi-row commits/imports without ever clearing unsaved billing drafts.
 */
export function useRealtimeSync({
  storeId,
  effectiveLicenseStatus,
  trackStock,
}: UseRealtimeSyncOptions): void {
  const queryClient = useQueryClient();
  const { session, isAuthInitialized } = useAuth();

  const [reconnectNonce, setReconnectNonce] = useState(0);

  const trackStockRef = useRef(trackStock);
  trackStockRef.current = trackStock;

  const sessionTokenRef = useRef<string | null>(session?.access_token ?? null);
  sessionTokenRef.current = session?.access_token ?? null;

  const pendingTablesRef = useRef<Set<string>>(new Set());
  const debounceTimerRef = useRef<number | null>(null);
  const channelRef = useRef<RealtimeChannel | null>(null);
  const lastWakeSyncAtRef = useRef<number>(0);

  const isSuspendedOrRevoked =
    effectiveLicenseStatus === 'SUSPENDED' || effectiveLicenseStatus === 'REVOKED';
  const hasAuthenticatedSession = Boolean(session?.access_token);
  const isRealtimeEnabled = Boolean(
    isAuthInitialized &&
      hasAuthenticatedSession &&
      storeId &&
      !isSuspendedOrRevoked &&
      isSupabaseConfigured() &&
      supabase
  );

  // Propagate JWT to Supabase Realtime on mount & token refresh without leaking tokens
  useEffect(() => {
    if (!isSupabaseConfigured() || !supabase) return;
    const client = supabase;

    if (session?.access_token && !isSuspendedOrRevoked) {
      client.realtime.setAuth(session.access_token);
    }

    const { data: authListener } = client.auth.onAuthStateChange((event, nextSession) => {
      if ((event === 'TOKEN_REFRESHED' || event === 'SIGNED_IN') && nextSession?.access_token) {
        client.realtime.setAuth(nextSession.access_token);
      } else if (event === 'SIGNED_OUT') {
        if (debounceTimerRef.current !== null && typeof window !== 'undefined') {
          window.clearTimeout(debounceTimerRef.current);
          debounceTimerRef.current = null;
        }
        pendingTablesRef.current.clear();
        if (channelRef.current) {
          client.removeChannel(channelRef.current);
          channelRef.current = null;
        }
      }
    });

    return () => {
      authListener?.subscription?.unsubscribe();
    };
  }, [session?.access_token, isSuspendedOrRevoked]);

  // Single store-scoped Realtime channel with 800ms table-aware debounced flush
  useEffect(() => {
    if (!isRealtimeEnabled || !storeId || !supabase) {
      return;
    }

    const client = supabase;
    const pendingTables = pendingTablesRef.current;
    if (sessionTokenRef.current) {
      client.realtime.setAuth(sessionTokenRef.current);
    }

    const flushPendingTables = () => {
      debounceTimerRef.current = null;
      if (pendingTables.size === 0) return;

      const snapshot = new Set(pendingTables);
      pendingTables.clear();

      const plan = computeRealtimeInvalidationPlan(snapshot, storeId, {
        trackStock: trackStockRef.current,
      });

      for (const queryKey of plan.queryKeys) {
        queryClient.invalidateQueries({ queryKey });
      }

      if (typeof window !== 'undefined') {
        if (plan.emitFinancialInvalidated) {
          const detail = {
            scope: 'REALTIME_SYNC',
            source: 'realtime',
            skipProducts: plan.skipProductsInEvent,
            skipParties: true,
            keys: ['parties', 'party-ledger', 'bill-wise-outstanding'],
            timestamp: Date.now(),
          };
          window.dispatchEvent(new CustomEvent('mas-financial-invalidated', { detail }));
          window.dispatchEvent(new CustomEvent('mas-party-ledger-invalidated', { detail }));
          window.dispatchEvent(new CustomEvent('mas-bill-wise-outstanding-invalidated', { detail }));
          window.dispatchEvent(new CustomEvent('mas-sync-updated', { detail }));
          window.dispatchEvent(new CustomEvent('mas-invoice-created', { detail }));
        }

        if (plan.emitSalesOrdersInvalidated) {
          window.dispatchEvent(
            new CustomEvent('mas-sales-orders-invalidated', {
              detail: { storeId, source: 'realtime', timestamp: Date.now() },
            })
          );
        }
      }
    };

    const queueTableChange = (tableName: string) => {
      pendingTables.add(tableName);
      if (typeof window === 'undefined') return;
      if (debounceTimerRef.current !== null) {
        window.clearTimeout(debounceTimerRef.current);
      }
      debounceTimerRef.current = window.setTimeout(flushPendingTables, REALTIME_DEBOUNCE_MS);
    };

    const filterClause = `store_id=eq.${storeId}`;
    let channel = client.channel(`mas-sync-${storeId}`);
    for (const table of REALTIME_SYNC_TABLES) {
      channel = channel.on(
        'postgres_changes',
        {
          event: '*',
          schema: 'public',
          table,
          filter: filterClause,
        },
        () => {
          queueTableChange(table);
        }
      );
    }

    channel.subscribe();
    channelRef.current = channel;

    return () => {
      if (debounceTimerRef.current !== null && typeof window !== 'undefined') {
        window.clearTimeout(debounceTimerRef.current);
        debounceTimerRef.current = null;
      }
      pendingTables.clear();
      client.removeChannel(channel);
      if (channelRef.current === channel) {
        channelRef.current = null;
      }
    };
  }, [isRealtimeEnabled, storeId, queryClient, reconnectNonce]);

  // Throttled wake-from-sleep & reconnect safety net (minimum 30s cooldown)
  useEffect(() => {
    if (!isRealtimeEnabled || !storeId || !supabase || typeof window === 'undefined') {
      return;
    }

    const client = supabase;

    const triggerWakeSync = () => {
      if (typeof document !== 'undefined' && document.visibilityState === 'hidden') {
        return;
      }

      const now = Date.now();
      if (now - lastWakeSyncAtRef.current < WAKE_SYNC_COOLDOWN_MS) {
        return;
      }
      lastWakeSyncAtRef.current = now;

      if (sessionTokenRef.current) {
        client.realtime.setAuth(sessionTokenRef.current);
      }

      const activeKeys: string[][] = [
        ['invoices', storeId],
        ['ledger', storeId],
        ['bill-wise-outstanding', storeId],
        ['parties', storeId],
        ['dashboard', storeId],
        ['reports', storeId],
        ['sales-orders', storeId],
      ];

      for (const queryKey of activeKeys) {
        queryClient.invalidateQueries({ queryKey });
      }

      const detail = {
        scope: 'WAKE_RECONNECT_SYNC',
        source: 'wake',
        skipProducts: true,
        skipParties: true,
        timestamp: now,
      };
      window.dispatchEvent(new CustomEvent('mas-financial-invalidated', { detail }));
      window.dispatchEvent(new CustomEvent('mas-sales-orders-invalidated', { detail }));

      const currentState = (channelRef.current as unknown as { state?: string } | null)?.state;
      if (!channelRef.current || currentState === 'closed' || currentState === 'errored') {
        setReconnectNonce((n) => n + 1);
      }
    };

    const handleVisibilityChange = () => {
      if (document.visibilityState === 'visible') {
        triggerWakeSync();
      }
    };

    const handleOnline = () => {
      triggerWakeSync();
    };

    document.addEventListener('visibilitychange', handleVisibilityChange);
    window.addEventListener('online', handleOnline);

    return () => {
      document.removeEventListener('visibilitychange', handleVisibilityChange);
      window.removeEventListener('online', handleOnline);
    };
  }, [isRealtimeEnabled, storeId, queryClient]);
}
