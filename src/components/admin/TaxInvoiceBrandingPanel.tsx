'use client';

import React, { useEffect, useRef, useState } from 'react';
import { Building2, Upload, Trash2, Save, Loader2, CheckCircle2, AlertTriangle, Image as ImageIcon } from 'lucide-react';
import { supabase, isSupabaseConfigured } from '@/lib/supabase';
import { useTenantConfig } from '@/context/TenantConfigContext';
import { useProfileConfig } from '@/hooks/useProfileConfig';
import { cacheStoreSettingsForOffline, getCachedStoreSettingsForOffline } from '@/lib/offline-store';
import { formatUserError } from '@/lib/format-user-error';

const MAX_STAMP_BYTES = 500 * 1024; // 500 KB

function fileToDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || ''));
    reader.onerror = () => reject(new Error('Failed to read image file.'));
    reader.readAsDataURL(file);
  });
}

export default function TaxInvoiceBrandingPanel() {
  const { activeStore, isReadOnlyLicense, refreshTenantConfig } = useTenantConfig();
  const { enable_advanced_tax_invoice } = useProfileConfig();

  const [bankName, setBankName] = useState('');
  const [bankAccountNo, setBankAccountNo] = useState('');
  const [bankIfsc, setBankIfsc] = useState('');
  const [bankBranch, setBankBranch] = useState('');
  const [upiId, setUpiId] = useState('');
  const [defaultTerms, setDefaultTerms] = useState('');
  const [stampUrl, setStampUrl] = useState<string | null>(null);
  const [stampDataUrl, setStampDataUrl] = useState<string | null>(null);

  const [saving, setSaving] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [feedback, setFeedback] = useState<{ type: 'success' | 'error'; text: string } | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!activeStore) return;
    setBankName(activeStore.bank_name || '');
    setBankAccountNo(activeStore.bank_account_no || '');
    setBankIfsc(activeStore.bank_ifsc || '');
    setBankBranch(activeStore.bank_branch || '');
    setUpiId(activeStore.upi_id || '');
    setDefaultTerms(activeStore.default_terms_conditions || '');
    setStampUrl(activeStore.stamp_signature_url || null);
    setStampDataUrl(activeStore.stamp_signature_data_url || null);
  }, [activeStore]);

  if (!enable_advanced_tax_invoice || !activeStore?.id) {
    return null;
  }

  const handleSaveDetails = async (e: React.FormEvent) => {
    e.preventDefault();
    if (isReadOnlyLicense) {
      setFeedback({ type: 'error', text: 'Read-only mode active; cannot modify settings.' });
      return;
    }
    if (!isSupabaseConfigured() || !supabase) {
      setFeedback({ type: 'error', text: 'Internet connection required to save Tax Invoice branding.' });
      return;
    }
    setSaving(true);
    setFeedback(null);
    try {
      const payload = {
        store_id: activeStore.id,
        bank_name: bankName.trim() || null,
        bank_account_no: bankAccountNo.trim() || null,
        bank_ifsc: bankIfsc.trim().toUpperCase() || null,
        bank_branch: bankBranch.trim() || null,
        upi_id: upiId.trim() || null,
        default_terms_conditions: defaultTerms.trim() || null,
        updated_at: new Date().toISOString(),
      };
      const { error } = await supabase
        .from('store_settings')
        .upsert(payload, { onConflict: 'store_id' });
      if (error) throw error;

      const prev = (await getCachedStoreSettingsForOffline(activeStore.id)) || {};
      await cacheStoreSettingsForOffline(activeStore.id, {
        ...prev,
        ...payload,
        stamp_signature_url: stampUrl,
        stamp_signature_data_url: stampDataUrl,
      });
      await refreshTenantConfig();
      setFeedback({ type: 'success', text: 'Saved Bank Details and Default Terms & Conditions.' });
    } catch (err) {
      setFeedback({ type: 'error', text: formatUserError(err).message });
    } finally {
      setSaving(false);
    }
  };

  const handleStampUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    if (isReadOnlyLicense) {
      setFeedback({ type: 'error', text: 'Read-only mode active; cannot upload stamp.' });
      return;
    }
    if (file.type !== 'image/png' && file.type !== 'image/webp') {
      setFeedback({ type: 'error', text: 'Only PNG or WebP images are allowed for Stamp & Signature.' });
      return;
    }
    if (file.size > MAX_STAMP_BYTES) {
      setFeedback({ type: 'error', text: 'Image must be 500 KB or smaller.' });
      return;
    }
    if (!isSupabaseConfigured() || !supabase) {
      setFeedback({ type: 'error', text: 'Internet connection required to upload Stamp & Signature.' });
      return;
    }

    setUploading(true);
    setFeedback(null);
    try {
      const ext = file.type === 'image/webp' ? 'webp' : 'png';
      const storagePath = `${activeStore.id}/stamp-signature.${ext}`;
      const dataUrl = await fileToDataUrl(file);

      const { error: upErr } = await supabase.storage
        .from('store-assets')
        .upload(storagePath, file, { upsert: true, contentType: file.type });
      if (upErr) throw upErr;

      const { error: dbErr } = await supabase
        .from('store_settings')
        .upsert(
          {
            store_id: activeStore.id,
            stamp_signature_url: storagePath,
            updated_at: new Date().toISOString(),
          },
          { onConflict: 'store_id' }
        );
      if (dbErr) throw dbErr;

      const prev = (await getCachedStoreSettingsForOffline(activeStore.id)) || {};
      await cacheStoreSettingsForOffline(activeStore.id, {
        ...prev,
        stamp_signature_url: storagePath,
        stamp_signature_data_url: dataUrl,
      });

      setStampUrl(storagePath);
      setStampDataUrl(dataUrl);
      await refreshTenantConfig();
      setFeedback({ type: 'success', text: 'Stamp & Signature uploaded and cached for offline A4 prints.' });
    } catch (err) {
      setFeedback({ type: 'error', text: formatUserError(err).message });
    } finally {
      setUploading(false);
    }
  };

  const handleRemoveStamp = async () => {
    if (isReadOnlyLicense || !isSupabaseConfigured() || !supabase) return;
    setUploading(true);
    setFeedback(null);
    try {
      if (stampUrl) {
        await supabase.storage.from('store-assets').remove([stampUrl]);
      }
      const { error: dbErr } = await supabase
        .from('store_settings')
        .upsert(
          {
            store_id: activeStore.id,
            stamp_signature_url: null,
            updated_at: new Date().toISOString(),
          },
          { onConflict: 'store_id' }
        );
      if (dbErr) throw dbErr;

      const prev = (await getCachedStoreSettingsForOffline(activeStore.id)) || {};
      await cacheStoreSettingsForOffline(activeStore.id, {
        ...prev,
        stamp_signature_url: null,
        stamp_signature_data_url: null,
      });
      setStampUrl(null);
      setStampDataUrl(null);
      await refreshTenantConfig();
      setFeedback({ type: 'success', text: 'Removed Stamp & Signature.' });
    } catch (err) {
      setFeedback({ type: 'error', text: formatUserError(err).message });
    } finally {
      setUploading(false);
    }
  };

  return (
    <div className="mt-6 bg-white border border-[#E2E8F0] rounded-[8px] overflow-hidden">
      <div className="px-5 py-3.5 border-b border-[#E2E8F0] bg-[#F8FAFC] flex items-center justify-between">
        <div className="flex items-center gap-2">
          <Building2 className="w-4 h-4 text-[#2563EB]" />
          <div>
            <h3 className="text-sm font-bold text-[#0F172A]">Tax Invoice &amp; Bank Branding</h3>
            <p className="text-[11px] text-[#64748B]">
              Printed on A4 Tax Invoices &amp; B2B Documents (never printed on 10.06 × 14.8 cm Estimate Memos).
            </p>
          </div>
        </div>
      </div>

      <div className="p-5 space-y-6">
        {feedback && (
          <div
            className={`px-3.5 py-2.5 rounded-[6px] border text-xs font-medium flex items-center gap-2 ${
              feedback.type === 'success'
                ? 'bg-[#ECFDF5] border-emerald-200 text-[#047857]'
                : 'bg-[#FEF2F2] border-red-200 text-[#B91C1C]'
            }`}
          >
            {feedback.type === 'success' ? (
              <CheckCircle2 className="w-4 h-4 shrink-0" />
            ) : (
              <AlertTriangle className="w-4 h-4 shrink-0" />
            )}
            <span>{feedback.text}</span>
          </div>
        )}

        <form onSubmit={handleSaveDetails} className="space-y-4">
          <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
            <div>
              <label className="block text-xs font-semibold text-[#0F172A] mb-1">Bank Name</label>
              <input
                type="text"
                value={bankName}
                onChange={(e) => setBankName(e.target.value)}
                placeholder="e.g. HDFC Bank"
                className="w-full h-10 px-3 border border-[#E2E8F0] rounded-[6px] text-sm text-[#0F172A]"
              />
            </div>
            <div>
              <label className="block text-xs font-semibold text-[#0F172A] mb-1">Account No.</label>
              <input
                type="text"
                value={bankAccountNo}
                onChange={(e) => setBankAccountNo(e.target.value)}
                placeholder="e.g. 50200012345678"
                className="w-full h-10 px-3 border border-[#E2E8F0] rounded-[6px] text-sm font-mono text-[#0F172A]"
              />
            </div>
            <div>
              <label className="block text-xs font-semibold text-[#0F172A] mb-1">IFSC Code</label>
              <input
                type="text"
                value={bankIfsc}
                onChange={(e) => setBankIfsc(e.target.value.toUpperCase())}
                placeholder="e.g. HDFC0001234"
                className="w-full h-10 px-3 border border-[#E2E8F0] rounded-[6px] text-sm font-mono uppercase text-[#0F172A]"
              />
            </div>
            <div>
              <label className="block text-xs font-semibold text-[#0F172A] mb-1">Branch</label>
              <input
                type="text"
                value={bankBranch}
                onChange={(e) => setBankBranch(e.target.value)}
                placeholder="e.g. Pune Main Branch"
                className="w-full h-10 px-3 border border-[#E2E8F0] rounded-[6px] text-sm text-[#0F172A]"
              />
            </div>
            <div>
              <label className="block text-xs font-semibold text-[#0F172A] mb-1">UPI ID</label>
              <input
                type="text"
                value={upiId}
                onChange={(e) => setUpiId(e.target.value)}
                placeholder="e.g. business@hdfcbank"
                className="w-full h-10 px-3 border border-[#E2E8F0] rounded-[6px] text-sm font-mono text-[#0F172A]"
              />
            </div>
          </div>

          <div>
            <label className="block text-xs font-semibold text-[#0F172A] mb-1">
              Default Terms &amp; Conditions
            </label>
            <textarea
              rows={3}
              value={defaultTerms}
              onChange={(e) => setDefaultTerms(e.target.value)}
              placeholder="e.g. 1. Goods once sold will not be taken back. 2. Subject to local jurisdiction."
              className="w-full px-3 py-2 border border-[#E2E8F0] rounded-[6px] text-sm text-[#0F172A]"
            />
          </div>

          <div className="flex justify-end">
            <button
              type="submit"
              disabled={saving || isReadOnlyLicense}
              className="h-10 px-4 rounded-[6px] bg-[#2563EB] hover:bg-[#1D4ED8] disabled:opacity-50 text-white text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer"
            >
              {saving ? <Loader2 className="w-4 h-4 animate-spin" /> : <Save className="w-4 h-4" />}
              <span>{saving ? 'Saving...' : 'Save Bank & Terms'}</span>
            </button>
          </div>
        </form>

        <div className="border-t border-[#E2E8F0] pt-5">
          <h4 className="text-xs font-bold text-[#0F172A] uppercase tracking-wider mb-2">
            Authorised Stamp &amp; Signature (PNG / WebP, max 500 KB)
          </h4>
          <div className="flex flex-wrap items-center gap-4">
            <div className="w-48 h-24 rounded-[6px] border border-dashed border-[#CBD5E1] bg-[#F8FAFC] flex items-center justify-center overflow-hidden p-2">
              {stampDataUrl ? (
                <img
                  src={stampDataUrl}
                  alt="Stamp & Signature Preview"
                  className="max-h-full max-w-full object-contain"
                />
              ) : (
                <div className="text-[11px] text-[#94A3B8] flex flex-col items-center gap-1">
                  <ImageIcon className="w-5 h-5" />
                  <span>{stampUrl ? 'Cached on next print' : 'No stamp uploaded'}</span>
                </div>
              )}
            </div>

            <div className="flex items-center gap-2">
              <input
                ref={fileInputRef}
                type="file"
                accept="image/png,image/webp"
                onChange={handleStampUpload}
                className="hidden"
              />
              <button
                type="button"
                disabled={uploading || isReadOnlyLicense}
                onClick={() => fileInputRef.current?.click()}
                className="h-10 px-4 rounded-[6px] border border-[#CBD5E1] bg-white hover:bg-[#F8FAFC] text-xs font-semibold text-[#0F172A] inline-flex items-center gap-1.5 cursor-pointer"
              >
                {uploading ? <Loader2 className="w-4 h-4 animate-spin" /> : <Upload className="w-4 h-4" />}
                <span>{stampUrl ? 'Replace Stamp & Sign' : 'Upload Stamp & Sign'}</span>
              </button>
              {stampUrl && (
                <button
                  type="button"
                  disabled={uploading || isReadOnlyLicense}
                  onClick={handleRemoveStamp}
                  className="h-10 px-3 rounded-[6px] border border-red-200 bg-white hover:bg-[#FEF2F2] text-xs font-semibold text-[#B91C1C] inline-flex items-center gap-1.5 cursor-pointer"
                >
                  <Trash2 className="w-4 h-4" />
                  <span>Remove</span>
                </button>
              )}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
