'use client';

import React, { useEffect, useState } from 'react';
import {
  CreditCard,
  CheckCircle2,
  XCircle,
  Calendar,
  Users,
  MessageCircle,
  Send,
  AlertTriangle,
  Sparkles,
  Loader2,
} from 'lucide-react';
import { useTenantConfig } from '@/context/TenantConfigContext';
import { supabase, isSupabaseConfigured } from '@/lib/supabase';
import {
  evaluateEffectiveFeature,
  FEATURE_ENTITLEMENT_DEFS,
  PlanCode,
} from '@/lib/rbac';
import { formatDate } from '@/lib/formatters';

export default function SubscriptionPlanPanel() {
  const {
    activeStore,
    lifecycleState,
    effectiveLicenseStatus,
    entitlementOverrides,
    isReadOnlySupportMode,
  } = useTenantConfig();

  const [usedSeats, setUsedSeats] = useState<number | null>(null);
  const [upgradeNote, setUpgradeNote] = useState('');
  const [isSubmittingUpgrade, setIsSubmittingUpgrade] = useState(false);
  const [notice, setNotice] = useState<{ text: string; isError: boolean } | null>(null);

  useEffect(() => {
    let cancelled = false;
    async function loadSeatCount() {
      if (!activeStore?.id || !isSupabaseConfigured() || !supabase) return;
      const { data, error } = await supabase.rpc('get_store_team_members', {
        p_store_id: activeStore.id,
      });
      if (!cancelled && !error && Array.isArray(data)) {
        const count = data.filter((r: { member_status?: string }) => r.member_status !== 'SUSPENDED').length;
        setUsedSeats(count);
      }
    }
    void loadSeatCount();
    return () => {
      cancelled = true;
    };
  }, [activeStore?.id]);

  const planCode = ((activeStore?.plan_code || 'STANDARD').toUpperCase() as PlanCode);
  const maxUsers = activeStore?.max_users ?? 5;
  const expiryRaw = activeStore?.subscription_expires_at || activeStore?.license_expires_at;
  const expiryDays = lifecycleState.expiryDaysRemaining;

  const statusBadgeClass =
    effectiveLicenseStatus === 'ACTIVE'
      ? 'bg-[#ECFDF5] text-[#047857] border-emerald-200'
      : effectiveLicenseStatus === 'GRACE_PERIOD' || effectiveLicenseStatus === 'PENDING_ONBOARDING'
      ? 'bg-amber-50 text-amber-800 border-amber-200'
      : 'bg-[#FEF2F2] text-rose-700 border-rose-200';

  const whatsappHref = (() => {
    const companyName = activeStore?.trade_name || activeStore?.name || 'MAS Workspace';
    const text = encodeURIComponent(
      `Hello MCodes Support,\n\nWe would like to request a plan upgrade / AMC renewal for:\n` +
        `• Company: ${companyName}\n` +
        `• GSTIN: ${activeStore?.gstin || 'Unregistered'}\n` +
        `• Current Plan: ${planCode} (${effectiveLicenseStatus})\n` +
        `• Seats Used: ${usedSeats ?? '—'} / ${maxUsers}\n` +
        `${upgradeNote.trim() ? `• Request Note: ${upgradeNote.trim()}\n` : ''}\n` +
        `Please share renewal / upgrade pricing.`
    );
    return `https://wa.me/?text=${text}`;
  })();

  const handleRequestUpgrade = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!activeStore?.id || isReadOnlySupportMode) return;
    setNotice(null);
    setIsSubmittingUpgrade(true);
    try {
      if (!isSupabaseConfigured() || !supabase) {
        throw new Error('Supabase is not connected.');
      }
      const { data, error } = await supabase.rpc('request_store_upgrade_atomic', {
        p_store_id: activeStore.id,
        p_note: upgradeNote.trim() || null,
      });
      if (error) {
        throw new Error(error.message || 'Failed to record upgrade request.');
      }
      if (!data?.success) {
        throw new Error('Upgrade request was not confirmed by server.');
      }
      setNotice({
        text: 'Upgrade / renewal request logged to your organization audit trail. You can also send details directly via WhatsApp below.',
        isError: false,
      });
      setUpgradeNote('');
    } catch (err: unknown) {
      setNotice({
        text: err instanceof Error ? err.message : 'Unable to submit upgrade request.',
        isError: true,
      });
    } finally {
      setIsSubmittingUpgrade(false);
    }
  };

  return (
    <div className="space-y-4">
      {notice && (
        <div
          className={`px-4 py-2.5 rounded-[6px] border text-xs font-medium flex items-center gap-2 ${
            notice.isError
              ? 'bg-[#FEF2F2] border-rose-200 text-rose-900'
              : 'bg-[#ECFDF5] border-emerald-200 text-emerald-900'
          }`}
        >
          {notice.isError ? (
            <AlertTriangle className="w-4 h-4 shrink-0 text-rose-600" />
          ) : (
            <CheckCircle2 className="w-4 h-4 shrink-0 text-emerald-600" />
          )}
          <span>{notice.text}</span>
        </div>
      )}

      {/* Live Subscription Summary Grid */}
      <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
        <div className="bg-white border border-[#E2E8F0] rounded-[6px] p-5 space-y-2">
          <div className="flex items-center justify-between">
            <span className="text-[11px] font-semibold uppercase tracking-wider text-[#475569]">
              Active Plan &amp; Status
            </span>
            <CreditCard className="w-4 h-4 text-[#2563EB]" />
          </div>
          <div className="flex items-center gap-2 flex-wrap">
            <span className="text-xl font-bold text-[#0F172A]">{planCode}</span>
            <span className={`px-2.5 py-0.5 rounded-full text-[11px] font-semibold border ${statusBadgeClass}`}>
              {effectiveLicenseStatus.replace(/_/g, ' ')}
            </span>
          </div>
          <p className="text-xs text-[#475569]">
            Billing Cycle: <strong className="text-[#0F172A]">{activeStore?.billing_cycle || 'YEARLY'}</strong>
          </p>
        </div>

        <div className="bg-white border border-[#E2E8F0] rounded-[6px] p-5 space-y-2">
          <div className="flex items-center justify-between">
            <span className="text-[11px] font-semibold uppercase tracking-wider text-[#475569]">
              AMC / Renewal Expiry
            </span>
            <Calendar className="w-4 h-4 text-[#475569]" />
          </div>
          <div className="text-xl font-bold text-[#0F172A] tabular-nums">
            {expiryRaw ? formatDate(expiryRaw) : 'Perpetual / No Fixed Expiry'}
          </div>
          <p className="text-xs text-[#475569]">
            {expiryDays !== null
              ? expiryDays >= 0
                ? `${expiryDays} day(s) remaining in current term`
                : `Term ended ${Math.abs(expiryDays)} day(s) ago`
              : 'Managed by MCodes Platform Super Admin'}
          </p>
        </div>

        <div className="bg-white border border-[#E2E8F0] rounded-[6px] p-5 space-y-2">
          <div className="flex items-center justify-between">
            <span className="text-[11px] font-semibold uppercase tracking-wider text-[#475569]">
              User Seats Used
            </span>
            <Users className="w-4 h-4 text-[#475569]" />
          </div>
          <div className="text-xl font-bold text-[#0F172A] tabular-nums">
            {usedSeats ?? '—'} / {maxUsers}
          </div>
          <p className="text-xs text-[#475569]">
            Enforced strictly at database provisioning &amp; staff invite time.
          </p>
        </div>
      </div>

      {/* Live Feature Entitlements Grid */}
      <div className="bg-white border border-[#E2E8F0] rounded-[6px] overflow-hidden">
        <div className="px-5 py-4 border-b border-[#E2E8F0] bg-[#F8FAFC] flex flex-wrap items-center justify-between gap-2">
          <div>
            <h3 className="text-[15px] font-semibold text-[#0F172A]">Live Feature Entitlements</h3>
            <p className="text-xs text-[#475569]">
              Capabilities active for <strong>{activeStore?.name}</strong> (Plan defaults merged with Platform overrides).
            </p>
          </div>
          <span className="text-[11px] font-mono text-[#475569]">
            Overrides: {entitlementOverrides.length}
          </span>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 divide-y md:divide-y-0 md:gap-px bg-[#E2E8F0]">
          {FEATURE_ENTITLEMENT_DEFS.map((def) => {
            const evaluation = evaluateEffectiveFeature({
              planCode,
              featureKey: def.key,
              overrides: entitlementOverrides,
              enabledModules: activeStore?.enabled_modules as unknown as Record<string, boolean> | undefined,
            });
            return (
              <div
                key={def.key}
                className="bg-white px-5 py-3.5 flex items-start justify-between gap-3"
              >
                <div className="min-w-0">
                  <div className="flex items-center gap-2">
                    <span className="text-[13px] font-semibold text-[#0F172A]">{def.label}</span>
                    {evaluation.source === 'OVERRIDE' && (
                      <span className="px-2 py-0.5 rounded-full text-[10px] font-semibold bg-[#EFF6FF] text-[#1D4ED8] border border-blue-200">
                        Platform Override
                      </span>
                    )}
                  </div>
                  <p className="text-xs text-[#475569] mt-0.5">{def.desc}</p>
                  {evaluation.reason && (
                    <p className="text-[11px] text-[#64748B] mt-1">Note: {evaluation.reason}</p>
                  )}
                </div>

                <span
                  className={`shrink-0 inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[11px] font-semibold border ${
                    evaluation.enabled
                      ? 'bg-[#ECFDF5] text-[#047857] border-emerald-200'
                      : 'bg-[#F8FAFC] text-[#475569] border-[#E2E8F0]'
                  }`}
                >
                  {evaluation.enabled ? (
                    <>
                      <CheckCircle2 className="w-3.5 h-3.5" />
                      <span>Enabled</span>
                    </>
                  ) : (
                    <>
                      <XCircle className="w-3.5 h-3.5" />
                      <span>Disabled</span>
                    </>
                  )}
                </span>
              </div>
            );
          })}
        </div>
      </div>

      {/* Request Upgrade / Renewal */}
      <form
        onSubmit={handleRequestUpgrade}
        className="bg-white border border-[#E2E8F0] rounded-[6px] p-5 space-y-3"
      >
        <div className="flex items-center gap-2">
          <Sparkles className="w-4 h-4 text-[#2563EB]" />
          <h3 className="text-[15px] font-semibold text-[#0F172A]">Request Upgrade or AMC Renewal</h3>
        </div>
        <p className="text-xs text-[#475569]">
          Need additional staff seats, Multi-Godown Inventory, or an AMC renewal? Submit a tracked request or message MCodes Support directly on WhatsApp.
        </p>

        <div className="flex flex-col md:flex-row gap-2.5">
          <input
            type="text"
            value={upgradeNote}
            disabled={isReadOnlySupportMode}
            onChange={(e) => setUpgradeNote(e.target.value)}
            placeholder="Optional note (e.g. Increase max seats to 10 & renew for 1 year)"
            className="h-10 flex-1 px-3 border border-[#E2E8F0] rounded-[6px] text-[15px] text-[#0F172A] mas-focus-ring"
          />

          <button
            type="submit"
            disabled={isSubmittingUpgrade || isReadOnlySupportMode}
            className="h-10 px-4 bg-[#2563EB] hover:bg-[#1D4ED8] disabled:bg-slate-300 text-white rounded-[6px] text-xs font-semibold inline-flex items-center justify-center gap-1.5 cursor-pointer shrink-0"
          >
            {isSubmittingUpgrade ? <Loader2 className="w-4 h-4 animate-spin" /> : <Send className="w-4 h-4" />}
            <span>Request Upgrade / Renewal</span>
          </button>

          <a
            href={whatsappHref}
            target="_blank"
            rel="noopener noreferrer"
            className="h-10 px-4 bg-[#ECFDF5] hover:bg-emerald-100 border border-emerald-200 text-[#047857] rounded-[6px] text-xs font-semibold inline-flex items-center justify-center gap-1.5 shrink-0"
          >
            <MessageCircle className="w-4 h-4" />
            <span>WhatsApp Support</span>
          </a>
        </div>
      </form>
    </div>
  );
}
