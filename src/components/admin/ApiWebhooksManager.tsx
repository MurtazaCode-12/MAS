'use client';

import React, { useCallback, useEffect, useState } from 'react';
import {
  Key,
  Webhook,
  Plus,
  Copy,
  CheckCircle2,
  AlertTriangle,
  Eye,
  EyeOff,
  Send,
  Trash2,
  RefreshCw,
  ShieldAlert,
  ChevronDown,
  ChevronUp,
  Loader2,
  X,
} from 'lucide-react';
import { supabase, isSupabaseConfigured } from '@/lib/supabase';
import { useTenantConfig } from '@/context/TenantConfigContext';
import { useAuth } from '@/context/AuthContext';
import {
  API_KEY_SCOPES,
  WEBHOOK_EVENTS,
  generateApiKeyPair,
  generateWebhookSecret,
  validateSsrfSafeHttpsUrl,
} from '@/lib/integration-crypto';
import { formatDate } from '@/lib/formatters';

interface ApiKeyRow {
  id: string;
  store_id: string;
  name: string;
  key_prefix: string;
  scopes: string[];
  is_active: boolean;
  last_used_at: string | null;
  revoked_at: string | null;
  created_at: string;
}

interface WebhookRow {
  id: string;
  store_id: string;
  url: string;
  signing_secret: string;
  events: string[];
  is_active: boolean;
  created_at: string;
}

interface WebhookDeliveryRow {
  id: string;
  webhook_id: string;
  store_id: string;
  event_type: string;
  payload: Record<string, unknown>;
  response_status: number | null;
  response_body: string | null;
  error_message: string | null;
  delivered_at: string;
}

export default function ApiWebhooksManager() {
  const { activeStore } = useTenantConfig();
  const { user, profile } = useAuth();
  const storeId = activeStore?.id;

  const [keys, setKeys] = useState<ApiKeyRow[]>([]);
  const [webhooks, setWebhooks] = useState<WebhookRow[]>([]);
  const [deliveries, setDeliveries] = useState<WebhookDeliveryRow[]>([]);
  const [isLoading, setIsLoading] = useState(false);

  // Create API Key Form
  const [keyName, setKeyName] = useState('');
  const [selectedScopes, setSelectedScopes] = useState<string[]>(['catalog:read', 'parties:read']);
  const [isCreatingKey, setIsCreatingKey] = useState(false);
  const [oneTimeKeyModal, setOneTimeKeyModal] = useState<{
    name: string;
    rawKey: string;
    scopes: string[];
  } | null>(null);
  const [copiedModalKey, setCopiedModalKey] = useState(false);
  const [confirmRevokeKeyId, setConfirmRevokeKeyId] = useState<string | null>(null);
  const [revokingKeyId, setRevokingKeyId] = useState<string | null>(null);

  // Add Webhook Form
  const [webhookUrl, setWebhookUrl] = useState('');
  const [selectedEvents, setSelectedEvents] = useState<string[]>(['order.created', 'ping.test']);
  const [isCreatingWebhook, setIsCreatingWebhook] = useState(false);
  const [revealedSecrets, setRevealedSecrets] = useState<Record<string, boolean>>({});
  const [pingingWebhookId, setPingingWebhookId] = useState<string | null>(null);
  const [deletingWebhookId, setDeletingWebhookId] = useState<string | null>(null);
  const [expandedDeliveryId, setExpandedDeliveryId] = useState<string | null>(null);

  // Visible Feedback Banner (Loud Errors / Success)
  const [banner, setBanner] = useState<{ type: 'success' | 'error'; text: string } | null>(null);

  const showBanner = (type: 'success' | 'error', text: string) => {
    setBanner({ type, text });
    if (type === 'success') {
      setTimeout(() => setBanner(null), 5000);
    }
  };

  const loadIntegrationState = useCallback(async () => {
    if (!storeId || !isSupabaseConfigured() || !supabase) return;
    setIsLoading(true);
    try {
      const [keysRes, hooksRes, delivRes] = await Promise.all([
        supabase
          .from('store_api_keys')
          .select('id, store_id, name, key_prefix, scopes, is_active, last_used_at, revoked_at, created_at')
          .eq('store_id', storeId)
          .order('created_at', { ascending: false }),
        supabase
          .from('store_webhooks')
          .select('id, store_id, url, signing_secret, events, is_active, created_at')
          .eq('store_id', storeId)
          .order('created_at', { ascending: false }),
        supabase
          .from('webhook_deliveries')
          .select('id, webhook_id, store_id, event_type, payload, response_status, response_body, error_message, delivered_at')
          .eq('store_id', storeId)
          .order('delivered_at', { ascending: false })
          .limit(10),
      ]);

      if (keysRes.error) throw keysRes.error;
      if (hooksRes.error) throw hooksRes.error;
      if (delivRes.error) throw delivRes.error;

      setKeys((keysRes.data || []) as ApiKeyRow[]);
      setWebhooks((hooksRes.data || []) as WebhookRow[]);
      setDeliveries((delivRes.data || []) as WebhookDeliveryRow[]);
    } catch (err: any) {
      showBanner('error', err?.message || 'Failed to load API keys and webhooks from Supabase.');
    } finally {
      setIsLoading(false);
    }
  }, [storeId]);

  useEffect(() => {
    void loadIntegrationState();
  }, [loadIntegrationState]);

  const toggleScope = (scope: string) => {
    setSelectedScopes((prev) =>
      prev.includes(scope) ? prev.filter((s) => s !== scope) : [...prev, scope]
    );
  };

  const toggleEvent = (evt: string) => {
    setSelectedEvents((prev) =>
      prev.includes(evt) ? prev.filter((e) => e !== evt) : [...prev, evt]
    );
  };

  const handleCreateApiKey = async (e: React.FormEvent) => {
    e.preventDefault();
    const cleanName = keyName.trim();
    if (!cleanName) {
      showBanner('error', 'Enter a descriptive label for the API key (e.g. "Shopify Sync").');
      return;
    }
    if (selectedScopes.length === 0) {
      showBanner('error', 'Select at least one permission scope for this API key.');
      return;
    }
    if (!storeId || !isSupabaseConfigured() || !supabase) {
      showBanner('error', 'Live Supabase connection is required to generate API keys.');
      return;
    }

    setIsCreatingKey(true);
    setBanner(null);
    try {
      const { rawKey, keyPrefix, keyHash } = await generateApiKeyPair();

      const { data: created, error: insErr } = await supabase
        .from('store_api_keys')
        .insert({
          store_id: storeId,
          name: cleanName,
          key_prefix: keyPrefix,
          key_hash: keyHash,
          scopes: selectedScopes,
          is_active: true,
          created_by: user?.id || null,
        })
        .select('id, store_id, name, key_prefix, scopes, is_active, last_used_at, revoked_at, created_at')
        .single();

      if (insErr || !created?.id) {
        throw new Error(insErr?.message || '0 rows created on store_api_keys.');
      }

      const { error: auditErr } = await supabase.from('audit_logs').insert({
        store_id: storeId,
        user_id: user?.id || null,
        user_role: profile?.role || 'OWNER',
        entity_name: 'store_api_keys',
        entity_id: created.id,
        action: 'API_KEY_CREATED',
        table_name: 'store_api_keys',
        record_id: created.id,
        after_data: { name: cleanName, key_prefix: keyPrefix, scopes: selectedScopes },
        new_state: { name: cleanName, key_prefix: keyPrefix, scopes: selectedScopes },
      });
      if (auditErr) {
        throw new Error(`Key created, but audit log failed: ${auditErr.message}`);
      }

      setKeys((prev) => [created as ApiKeyRow, ...prev]);
      setKeyName('');
      setCopiedModalKey(false);
      setOneTimeKeyModal({
        name: cleanName,
        rawKey,
        scopes: [...selectedScopes],
      });
      showBanner('success', `API key "${cleanName}" generated cleanly. Copy it from the modal now.`);
    } catch (err: any) {
      showBanner('error', err?.message || 'Failed to generate API key.');
    } finally {
      setIsCreatingKey(false);
    }
  };

  const handleRevokeKey = async (keyRow: ApiKeyRow) => {
    if (!storeId || !isSupabaseConfigured() || !supabase) return;
    setRevokingKeyId(keyRow.id);
    try {
      const revokedAt = new Date().toISOString();
      const { data: updated, error: revErr } = await supabase
        .from('store_api_keys')
        .update({ is_active: false, revoked_at: revokedAt })
        .eq('id', keyRow.id)
        .eq('store_id', storeId)
        .select('id')
        .single();

      if (revErr || !updated?.id) {
        throw new Error(revErr?.message || '0 rows updated revoking API key.');
      }

      await supabase.from('audit_logs').insert({
        store_id: storeId,
        user_id: user?.id || null,
        user_role: profile?.role || 'OWNER',
        entity_name: 'store_api_keys',
        entity_id: keyRow.id,
        action: 'API_KEY_REVOKED',
        table_name: 'store_api_keys',
        record_id: keyRow.id,
        previous_state: { is_active: true, key_prefix: keyRow.key_prefix },
        new_state: { is_active: false, revoked_at: revokedAt },
      });

      setKeys((prev) =>
        prev.map((k) => (k.id === keyRow.id ? { ...k, is_active: false, revoked_at: revokedAt } : k))
      );
      setConfirmRevokeKeyId(null);
      showBanner('success', `API key "${keyRow.name}" (${keyRow.key_prefix}) has been revoked.`);
    } catch (err: any) {
      showBanner('error', err?.message || 'Failed to revoke API key.');
    } finally {
      setRevokingKeyId(null);
    }
  };

  const handleAddWebhook = async (e: React.FormEvent) => {
    e.preventDefault();
    const ssrfCheck = validateSsrfSafeHttpsUrl(webhookUrl);
    if (!ssrfCheck.valid || !ssrfCheck.normalizedUrl) {
      showBanner('error', ssrfCheck.reason || 'Enter a valid external https:// endpoint URL.');
      return;
    }
    if (selectedEvents.length === 0) {
      showBanner('error', 'Select at least one webhook event subscription.');
      return;
    }
    if (!storeId || !isSupabaseConfigured() || !supabase) {
      showBanner('error', 'Live Supabase session is required to register webhooks.');
      return;
    }

    setIsCreatingWebhook(true);
    setBanner(null);
    try {
      const signingSecret = generateWebhookSecret();
      const { data: created, error: hookErr } = await supabase
        .from('store_webhooks')
        .insert({
          store_id: storeId,
          url: ssrfCheck.normalizedUrl,
          signing_secret: signingSecret,
          events: selectedEvents,
          is_active: true,
          created_by: user?.id || null,
        })
        .select('id, store_id, url, signing_secret, events, is_active, created_at')
        .single();

      if (hookErr || !created?.id) {
        throw new Error(hookErr?.message || '0 rows inserted on store_webhooks.');
      }

      setWebhooks((prev) => [created as WebhookRow, ...prev]);
      setWebhookUrl('');
      showBanner('success', 'HTTPS webhook endpoint saved with HMAC-SHA256 signing secret.');
    } catch (err: any) {
      showBanner('error', err?.message || 'Failed to add webhook endpoint.');
    } finally {
      setIsCreatingWebhook(false);
    }
  };

  const handleToggleWebhookActive = async (wh: WebhookRow) => {
    if (!storeId || !isSupabaseConfigured() || !supabase) return;
    try {
      const nextActive = !wh.is_active;
      const { data: updated, error } = await supabase
        .from('store_webhooks')
        .update({ is_active: nextActive })
        .eq('id', wh.id)
        .eq('store_id', storeId)
        .select('id')
        .single();
      if (error || !updated?.id) {
        throw new Error(error?.message || '0 rows updated on store_webhooks.');
      }
      setWebhooks((prev) => prev.map((x) => (x.id === wh.id ? { ...x, is_active: nextActive } : x)));
      showBanner('success', nextActive ? 'Webhook re-enabled.' : 'Webhook paused.');
    } catch (err: any) {
      showBanner('error', err?.message || 'Could not update webhook status.');
    }
  };

  const handleDeleteWebhook = async (wh: WebhookRow) => {
    if (!storeId || !isSupabaseConfigured() || !supabase) return;
    setDeletingWebhookId(wh.id);
    try {
      const { data: deleted, error } = await supabase
        .from('store_webhooks')
        .delete()
        .eq('id', wh.id)
        .eq('store_id', storeId)
        .select('id')
        .single();
      if (error || !deleted?.id) {
        throw new Error(error?.message || '0 rows deleted on store_webhooks.');
      }
      setWebhooks((prev) => prev.filter((x) => x.id !== wh.id));
      showBanner('success', 'Webhook endpoint removed.');
    } catch (err: any) {
      showBanner('error', err?.message || 'Failed to remove webhook endpoint.');
    } finally {
      setDeletingWebhookId(null);
    }
  };

  const handleSendTestPing = async (wh: WebhookRow) => {
    if (!storeId || !isSupabaseConfigured() || !supabase) return;
    setPingingWebhookId(wh.id);
    setBanner(null);
    try {
      const { data, error } = await supabase.functions.invoke('dispatch-webhooks', {
        body: {
          store_id: storeId,
          webhook_id: wh.id,
          event_type: 'ping.test',
          payload: {
            message: 'MAS ERP signed webhook test ping',
            store_id: storeId,
            webhook_id: wh.id,
            sent_at: new Date().toISOString(),
          },
        },
      });
      if (error) {
        throw new Error(error.message || 'dispatch-webhooks failed.');
      }
      const firstResult = data?.results?.[0];
      if (firstResult && !firstResult.ok) {
        showBanner(
          'error',
          `Test ping logged error: ${firstResult.error || `HTTP ${firstResult.status ?? 'N/A'}`}`
        );
      } else {
        showBanner(
          'success',
          `Test ping delivered cleanly (HTTP ${firstResult?.status ?? 200}).`
        );
      }
      await loadIntegrationState();
    } catch (err: any) {
      showBanner('error', err?.message || 'Failed to invoke dispatch-webhooks.');
    } finally {
      setPingingWebhookId(null);
    }
  };

  const supabaseBaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL || '';
  const gatewayUrl = supabaseBaseUrl ? `${supabaseBaseUrl}/functions/v1/external-api` : 'https://<project>.supabase.co/functions/v1/external-api';

  return (
    <div className="space-y-4 text-[13px] text-[#0F172A]">
      {banner && (
        <div
          className={`px-4 py-2.5 rounded-[6px] border flex items-center justify-between gap-3 font-medium ${
            banner.type === 'error'
              ? 'bg-[#FEF2F2] border-rose-200 text-[#B91C1C]'
              : 'bg-[#ECFDF5] border-emerald-200 text-[#047857]'
          }`}
        >
          <div className="flex items-center gap-2 min-w-0">
            {banner.type === 'error' ? (
              <AlertTriangle className="w-4 h-4 shrink-0" />
            ) : (
              <CheckCircle2 className="w-4 h-4 shrink-0" />
            )}
            <span className="truncate">{banner.text}</span>
          </div>
          <button
            type="button"
            onClick={() => setBanner(null)}
            className="text-xs opacity-70 hover:opacity-100 cursor-pointer shrink-0"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
      )}

      {/* Gateway Endpoint Strip */}
      <div className="bg-white border border-[#E2E8F0] rounded-[6px] px-4 py-3 flex flex-wrap items-center justify-between gap-3">
        <div>
          <div className="text-[11px] font-semibold text-[#475569] uppercase tracking-wider">
            External Integration Gateway (`x-api-key`)
          </div>
          <div className="font-mono text-xs text-[#0F172A] mt-0.5 break-all">{gatewayUrl}</div>
        </div>
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => {
              navigator.clipboard?.writeText(gatewayUrl);
              showBanner('success', 'Gateway base URL copied to clipboard.');
            }}
            className="h-10 px-3 bg-white hover:bg-[#F1F5F9] border border-[#E2E8F0] rounded-[6px] text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer"
          >
            <Copy className="w-3.5 h-3.5 text-[#475569]" />
            <span>Copy Endpoint</span>
          </button>
          <button
            type="button"
            disabled={isLoading}
            onClick={() => void loadIntegrationState()}
            className="h-10 px-3 bg-white hover:bg-[#F1F5F9] border border-[#E2E8F0] rounded-[6px] text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer"
          >
            <RefreshCw className={`w-3.5 h-3.5 text-[#475569] ${isLoading ? 'animate-spin' : ''}`} />
            <span>Refresh</span>
          </button>
        </div>
      </div>

      {/* SECTION 1: API KEYS */}
      <div className="bg-white border border-[#E2E8F0] rounded-[6px] divide-y divide-[#E2E8F0]">
        <div className="px-4 py-3 flex items-center justify-between">
          <div className="flex items-center gap-2">
            <Key className="w-4 h-4 text-[#2563EB]" />
            <div>
              <h2 className="text-[15px] font-semibold text-[#0F172A]">API Keys (SHA-256 Hashed)</h2>
              <p className="text-xs text-[#475569]">
                Keys are generated in-browser with Web Crypto and stored exclusively as SHA-256 digests.
              </p>
            </div>
          </div>
        </div>

        {/* Create Key Form */}
        <form onSubmit={handleCreateApiKey} className="p-4 space-y-3 bg-[#F8FAFC]">
          <div className="grid grid-cols-1 md:grid-cols-12 gap-3 items-end">
            <div className="md:col-span-5">
              <label className="block text-xs font-semibold text-[#475569] mb-1">
                Key Label / App Name
              </label>
              <input
                type="text"
                value={keyName}
                onChange={(e) => setKeyName(e.target.value)}
                placeholder="e.g. Warehouse Scanner App"
                className="w-full h-10 bg-white border border-[#E2E8F0] rounded-[6px] px-3 text-[15px] text-[#0F172A] mas-focus-ring"
              />
            </div>
            <div className="md:col-span-5">
              <div className="block text-xs font-semibold text-[#475569] mb-1">Scopes</div>
              <div className="flex flex-wrap gap-2">
                {API_KEY_SCOPES.map((sc) => (
                  <label
                    key={sc.key}
                    title={sc.desc}
                    className={`h-10 px-2.5 rounded-[6px] border text-xs font-medium inline-flex items-center gap-1.5 cursor-pointer select-none ${
                      selectedScopes.includes(sc.key)
                        ? 'bg-[#EFF6FF] border-[#2563EB] text-[#2563EB]'
                        : 'bg-white border-[#E2E8F0] text-[#475569]'
                    }`}
                  >
                    <input
                      type="checkbox"
                      checked={selectedScopes.includes(sc.key)}
                      onChange={() => toggleScope(sc.key)}
                      className="rounded border-[#CBD5E1]"
                    />
                    <span className="font-mono text-[11px]">{sc.key}</span>
                  </label>
                ))}
              </div>
            </div>
            <div className="md:col-span-2">
              <button
                type="submit"
                disabled={isCreatingKey}
                className="w-full h-10 bg-[#2563EB] hover:bg-[#1D4ED8] disabled:bg-slate-300 text-white rounded-[6px] text-xs font-semibold inline-flex items-center justify-center gap-1.5 cursor-pointer"
              >
                {isCreatingKey ? <Loader2 className="w-4 h-4 animate-spin" /> : <Plus className="w-4 h-4" />}
                <span>Create Key</span>
              </button>
            </div>
          </div>
        </form>

        {/* Keys Table */}
        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse text-xs">
            <thead>
              <tr className="bg-[#F8FAFC] border-b border-[#E2E8F0] text-[11px] font-semibold text-[#475569] uppercase">
                <th className="py-2.5 px-4">Label</th>
                <th className="py-2.5 px-4">Prefix</th>
                <th className="py-2.5 px-4">Scopes</th>
                <th className="py-2.5 px-4">Last Used</th>
                <th className="py-2.5 px-4 text-center">Status</th>
                <th className="py-2.5 px-4 text-right">Action</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#E2E8F0]">
              {keys.length === 0 ? (
                <tr>
                  <td colSpan={6} className="py-6 px-4 text-center text-[#475569]">
                    No API keys generated for this store yet.
                  </td>
                </tr>
              ) : (
                keys.map((k) => (
                  <tr key={k.id} className="hover:bg-[#F1F5F9]">
                    <td className="py-2.5 px-4 font-semibold text-[#0F172A]">{k.name}</td>
                    <td className="py-2.5 px-4 font-mono text-[#475569]">{k.key_prefix}...</td>
                    <td className="py-2.5 px-4">
                      <div className="flex flex-wrap gap-1">
                        {(k.scopes || []).map((s) => (
                          <span
                            key={s}
                            className="px-1.5 py-0.5 rounded bg-[#F8FAFC] border border-[#E2E8F0] font-mono text-[10px] text-[#334155]"
                          >
                            {s}
                          </span>
                        ))}
                      </div>
                    </td>
                    <td className="py-2.5 px-4 font-mono tabular-nums text-[#475569]">
                      {k.last_used_at ? formatDate(k.last_used_at) : 'Never'}
                    </td>
                    <td className="py-2.5 px-4 text-center">
                      {k.is_active && !k.revoked_at ? (
                        <span className="inline-flex px-2 py-0.5 rounded-full bg-emerald-50 border border-emerald-200 text-[#047857] font-semibold text-[10px]">
                          ACTIVE
                        </span>
                      ) : (
                        <span className="inline-flex px-2 py-0.5 rounded-full bg-rose-50 border border-rose-200 text-[#B91C1C] font-semibold text-[10px]">
                          REVOKED
                        </span>
                      )}
                    </td>
                    <td className="py-2.5 px-4 text-right">
                      {k.is_active && !k.revoked_at ? (
                        confirmRevokeKeyId === k.id ? (
                          <div className="inline-flex items-center gap-1.5">
                            <button
                              type="button"
                              disabled={revokingKeyId === k.id}
                              onClick={() => void handleRevokeKey(k)}
                              className="h-8 px-2.5 rounded-[6px] bg-[#B91C1C] hover:bg-rose-800 text-white text-[11px] font-semibold cursor-pointer"
                            >
                              {revokingKeyId === k.id ? 'Revoking...' : 'Confirm Revoke'}
                            </button>
                            <button
                              type="button"
                              onClick={() => setConfirmRevokeKeyId(null)}
                              className="h-8 px-2 rounded-[6px] border border-[#E2E8F0] bg-white text-[11px] text-[#475569] cursor-pointer"
                            >
                              Cancel
                            </button>
                          </div>
                        ) : (
                          <button
                            type="button"
                            onClick={() => setConfirmRevokeKeyId(k.id)}
                            className="h-8 px-2.5 rounded-[6px] border border-rose-200 bg-white hover:bg-[#FEF2F2] text-[#B91C1C] text-[11px] font-semibold cursor-pointer"
                          >
                            Revoke
                          </button>
                        )
                      ) : (
                        <span className="text-[11px] text-[#64748B]">
                          {k.revoked_at ? formatDate(k.revoked_at) : 'Revoked'}
                        </span>
                      )}
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </div>

      {/* SECTION 2: WEBHOOKS + RECENT DELIVERIES */}
      <div className="bg-white border border-[#E2E8F0] rounded-[6px] divide-y divide-[#E2E8F0]">
        <div className="px-4 py-3 flex items-center gap-2">
          <Webhook className="w-4 h-4 text-[#2563EB]" />
          <div>
            <h2 className="text-[15px] font-semibold text-[#0F172A]">Signed HTTPS Webhooks</h2>
            <p className="text-xs text-[#475569]">
              Every payload includes `X-MAS-Signature: t=&lt;unix&gt;,v1=&lt;hmac_sha256&gt;` verified against your `whsec_` secret.
            </p>
          </div>
        </div>

        {/* Add Webhook Form */}
        <form onSubmit={handleAddWebhook} className="p-4 space-y-3 bg-[#F8FAFC]">
          <div className="grid grid-cols-1 md:grid-cols-12 gap-3 items-end">
            <div className="md:col-span-5">
              <label className="block text-xs font-semibold text-[#475569] mb-1">
                Endpoint URL (HTTPS Only)
              </label>
              <input
                type="url"
                value={webhookUrl}
                onChange={(e) => setWebhookUrl(e.target.value)}
                placeholder="https://example.com/webhooks/mas"
                className="w-full h-10 bg-white border border-[#E2E8F0] rounded-[6px] px-3 text-[15px] font-mono text-[#0F172A] mas-focus-ring"
              />
            </div>
            <div className="md:col-span-5">
              <div className="block text-xs font-semibold text-[#475569] mb-1">Subscribed Events</div>
              <div className="flex flex-wrap gap-2">
                {WEBHOOK_EVENTS.map((ev) => (
                  <label
                    key={ev.key}
                    title={ev.desc}
                    className={`h-10 px-2.5 rounded-[6px] border text-xs font-medium inline-flex items-center gap-1.5 cursor-pointer select-none ${
                      selectedEvents.includes(ev.key)
                        ? 'bg-[#EFF6FF] border-[#2563EB] text-[#2563EB]'
                        : 'bg-white border-[#E2E8F0] text-[#475569]'
                    }`}
                  >
                    <input
                      type="checkbox"
                      checked={selectedEvents.includes(ev.key)}
                      onChange={() => toggleEvent(ev.key)}
                      className="rounded border-[#CBD5E1]"
                    />
                    <span className="font-mono text-[11px]">{ev.label}</span>
                  </label>
                ))}
              </div>
            </div>
            <div className="md:col-span-2">
              <button
                type="submit"
                disabled={isCreatingWebhook}
                className="w-full h-10 bg-[#2563EB] hover:bg-[#1D4ED8] disabled:bg-slate-300 text-white rounded-[6px] text-xs font-semibold inline-flex items-center justify-center gap-1.5 cursor-pointer"
              >
                {isCreatingWebhook ? <Loader2 className="w-4 h-4 animate-spin" /> : <Plus className="w-4 h-4" />}
                <span>Add Webhook</span>
              </button>
            </div>
          </div>
        </form>

        {/* Registered Webhooks List */}
        <div className="divide-y divide-[#E2E8F0]">
          {webhooks.length === 0 ? (
            <div className="py-6 px-4 text-center text-xs text-[#475569]">
              No webhooks registered yet.
            </div>
          ) : (
            webhooks.map((wh) => {
              const revealed = Boolean(revealedSecrets[wh.id]);
              return (
                <div key={wh.id} className="p-4 flex flex-wrap items-center justify-between gap-3 hover:bg-[#F8FAFC]">
                  <div className="space-y-1 min-w-0 flex-1">
                    <div className="flex items-center gap-2 flex-wrap">
                      <span className="font-mono font-semibold text-xs text-[#0F172A] break-all">{wh.url}</span>
                      <span
                        className={`px-2 py-0.5 rounded-full text-[10px] font-semibold border ${
                          wh.is_active
                            ? 'bg-emerald-50 border-emerald-200 text-[#047857]'
                            : 'bg-slate-100 border-[#E2E8F0] text-[#475569]'
                        }`}
                      >
                        {wh.is_active ? 'ACTIVE' : 'PAUSED'}
                      </span>
                    </div>

                    <div className="flex flex-wrap items-center gap-1.5">
                      {(wh.events || []).map((ev) => (
                        <span
                          key={ev}
                          className="px-1.5 py-0.5 rounded bg-white border border-[#E2E8F0] font-mono text-[10px] text-[#334155]"
                        >
                          {ev}
                        </span>
                      ))}
                      <span className="text-[11px] text-[#64748B] mx-1">&bull;</span>
                      <span className="font-mono text-[11px] text-[#475569]">
                        {revealed ? wh.signing_secret : `${wh.signing_secret.slice(0, 10)}••••••••••••`}
                      </span>
                      <button
                        type="button"
                        onClick={() => setRevealedSecrets((prev) => ({ ...prev, [wh.id]: !prev[wh.id] }))}
                        className="p-1 text-[#475569] hover:text-[#0F172A] cursor-pointer"
                        title={revealed ? 'Hide secret' : 'Reveal signing secret'}
                      >
                        {revealed ? <EyeOff className="w-3.5 h-3.5" /> : <Eye className="w-3.5 h-3.5" />}
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          navigator.clipboard?.writeText(wh.signing_secret);
                          showBanner('success', 'Webhook signing secret copied.');
                        }}
                        className="p-1 text-[#475569] hover:text-[#0F172A] cursor-pointer"
                        title="Copy signing secret"
                      >
                        <Copy className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  </div>

                  <div className="flex items-center gap-2 shrink-0">
                    <button
                      type="button"
                      onClick={() => void handleToggleWebhookActive(wh)}
                      className="h-9 px-3 bg-white hover:bg-[#F1F5F9] border border-[#E2E8F0] rounded-[6px] text-xs font-medium text-[#0F172A] cursor-pointer"
                    >
                      {wh.is_active ? 'Pause' : 'Enable'}
                    </button>

                    <button
                      type="button"
                      disabled={pingingWebhookId === wh.id || !wh.is_active}
                      onClick={() => void handleSendTestPing(wh)}
                      className="h-9 px-3 bg-white hover:bg-[#EFF6FF] border border-[#E2E8F0] hover:border-[#2563EB] text-[#2563EB] disabled:opacity-50 rounded-[6px] text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer"
                    >
                      {pingingWebhookId === wh.id ? (
                        <Loader2 className="w-3.5 h-3.5 animate-spin" />
                      ) : (
                        <Send className="w-3.5 h-3.5" />
                      )}
                      <span>Send Test Ping</span>
                    </button>

                    <button
                      type="button"
                      disabled={deletingWebhookId === wh.id}
                      onClick={() => void handleDeleteWebhook(wh)}
                      className="h-9 w-9 bg-white hover:bg-[#FEF2F2] border border-[#E2E8F0] hover:border-rose-200 text-[#B91C1C] rounded-[6px] inline-flex items-center justify-center cursor-pointer"
                      title="Delete webhook"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </div>
                </div>
              );
            })
          )}
        </div>

        {/* Recent Deliveries (Last 10) */}
        <div className="p-4 space-y-2 bg-[#F8FAFC]">
          <div className="text-xs font-semibold text-[#475569] uppercase tracking-wider">
            Recent Webhook Deliveries (Last 10)
          </div>
          <div className="bg-white border border-[#E2E8F0] rounded-[6px] overflow-hidden">
            <table className="w-full text-left border-collapse text-xs">
              <thead>
                <tr className="bg-[#F8FAFC] border-b border-[#E2E8F0] text-[11px] font-semibold text-[#475569] uppercase">
                  <th className="py-2 px-3">Event</th>
                  <th className="py-2 px-3 text-center">Status</th>
                  <th className="py-2 px-3">Delivered At</th>
                  <th className="py-2 px-3 text-right">Response</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#E2E8F0]">
                {deliveries.length === 0 ? (
                  <tr>
                    <td colSpan={4} className="py-5 px-3 text-center text-[#475569]">
                      No webhook deliveries recorded yet. Use &ldquo;Send Test Ping&rdquo; above to test connectivity.
                    </td>
                  </tr>
                ) : (
                  deliveries.map((d) => {
                    const isOk = d.response_status !== null && d.response_status >= 200 && d.response_status < 300;
                    const expanded = expandedDeliveryId === d.id;
                    return (
                      <React.Fragment key={d.id}>
                        <tr className="hover:bg-[#F1F5F9]">
                          <td className="py-2 px-3 font-mono font-semibold text-[#0F172A]">{d.event_type}</td>
                          <td className="py-2 px-3 text-center">
                            {isOk ? (
                              <span className="inline-flex px-2 py-0.5 rounded-full bg-emerald-50 border border-emerald-200 text-[#047857] font-mono tabular-nums text-[10px] font-bold">
                                {d.response_status}
                              </span>
                            ) : (
                              <span className="inline-flex px-2 py-0.5 rounded-full bg-rose-50 border border-rose-200 text-[#B91C1C] font-mono tabular-nums text-[10px] font-bold">
                                {d.response_status ?? 'ERR'}
                              </span>
                            )}
                          </td>
                          <td className="py-2 px-3 font-mono tabular-nums text-[#475569]">
                            {new Date(d.delivered_at).toLocaleString()}
                          </td>
                          <td className="py-2 px-3 text-right">
                            <button
                              type="button"
                              onClick={() => setExpandedDeliveryId(expanded ? null : d.id)}
                              className="inline-flex items-center gap-1 text-xs font-medium text-[#2563EB] cursor-pointer"
                            >
                              <span>{expanded ? 'Hide' : 'Details'}</span>
                              {expanded ? <ChevronUp className="w-3.5 h-3.5" /> : <ChevronDown className="w-3.5 h-3.5" />}
                            </button>
                          </td>
                        </tr>
                        {expanded && (
                          <tr className="bg-[#F8FAFC]">
                            <td colSpan={4} className="p-3 font-mono text-[11px] text-[#334155] space-y-1">
                              {d.error_message && (
                                <div className="text-[#B91C1C] font-semibold">Error: {d.error_message}</div>
                              )}
                              <div className="whitespace-pre-wrap break-all bg-white border border-[#E2E8F0] rounded p-2 max-h-36 overflow-y-auto">
                                {d.response_body || '(Empty response body)'}
                              </div>
                            </td>
                          </tr>
                        )}
                      </React.Fragment>
                    );
                  })
                )}
              </tbody>
            </table>
          </div>
        </div>
      </div>

      {/* ONE-TIME RAW API KEY COPY MODAL */}
      {oneTimeKeyModal && (
        <div className="fixed inset-0 z-50 bg-slate-900/50 flex items-center justify-center p-4">
          <div className="bg-white border border-[#E2E8F0] rounded-[6px] max-w-lg w-full overflow-hidden">
            <div className="px-4 py-3 border-b border-[#E2E8F0] flex items-center justify-between bg-[#F8FAFC]">
              <div className="flex items-center gap-2 font-semibold text-sm text-[#0F172A]">
                <ShieldAlert className="w-4 h-4 text-[#2563EB]" />
                <span>API Key Created: {oneTimeKeyModal.name}</span>
              </div>
              <button
                type="button"
                onClick={() => setOneTimeKeyModal(null)}
                className="text-[#475569] hover:text-[#0F172A] cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="p-4 space-y-3">
              <div className="bg-[#FFFBEB] border border-amber-200 rounded-[6px] px-3 py-2 text-xs text-amber-900 font-semibold">
                Copy now &mdash; this key will never be shown again. Only its SHA-256 hash is stored in MAS.
              </div>
              <div className="bg-[#F8FAFC] border border-[#E2E8F0] rounded-[6px] p-3 font-mono text-xs text-[#0F172A] break-all select-all">
                {oneTimeKeyModal.rawKey}
              </div>
              <div className="flex justify-end gap-2 pt-1">
                <button
                  type="button"
                  onClick={() => {
                    navigator.clipboard?.writeText(oneTimeKeyModal.rawKey);
                    setCopiedModalKey(true);
                  }}
                  className="h-10 px-4 bg-[#2563EB] hover:bg-[#1D4ED8] text-white rounded-[6px] text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer"
                >
                  {copiedModalKey ? <CheckCircle2 className="w-4 h-4" /> : <Copy className="w-4 h-4" />}
                  <span>{copiedModalKey ? 'Copied!' : 'Copy Secret Key'}</span>
                </button>
                <button
                  type="button"
                  onClick={() => setOneTimeKeyModal(null)}
                  className="h-10 px-4 bg-white hover:bg-[#F1F5F9] border border-[#E2E8F0] text-[#0F172A] rounded-[6px] text-xs font-semibold cursor-pointer"
                >
                  Done
                </button>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
