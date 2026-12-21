'use client';

import { ModuleErrorBoundary } from '@/components/ModuleErrorBoundary';
import React, { useState } from 'react';
import Link from 'next/link';
import { 
  Settings, 
  ShieldCheck, 
  Building2, 
  Plus, 
  Save, 
  CreditCard,
  Landmark,
  FileCheck,
  Users,
  KeyRound,
  FileText,
  Printer,
  Lock
} from 'lucide-react';
import { FEATURE_FLAGS } from '@/config/feature-flags';
import { useBusinessIdentity, BusinessIdentity } from '@/config/business-identity';
import { useTenantConfig } from '@/context/TenantConfigContext';
import { CheckCircle2 } from 'lucide-react';
import { useStaffRole } from '@/context/StaffRoleContext';
import { useAuth } from '@/context/AuthContext';
import { isStrictPlatformSuperAdmin } from '@/lib/super-admin';
import CompanyBackupManager from '@/components/admin/CompanyBackupManager';
import SecurityPinManager from '@/components/admin/SecurityPinManager';
import McaAuditTrailViewer from '@/components/admin/McaAuditTrailViewer';
import FinancialYearLockManager from '@/components/admin/FinancialYearLockManager';
import PrinterSettingsPanel from '@/components/admin/PrinterSettingsPanel';
import TaxInvoiceBrandingPanel from '@/components/admin/TaxInvoiceBrandingPanel';
import ApiWebhooksManager from '@/components/admin/ApiWebhooksManager';
import TeamUsersManager from '@/components/admin/TeamUsersManager';
import SubscriptionPlanPanel from '@/components/admin/SubscriptionPlanPanel';

function AdminPageContent() {
  const { business, updateBusiness, resetToDefault } = useBusinessIdentity();
  const {
    activeStore,
    isStockTrackingEnabled,
    updateStoreDetails,
    hasFeature,
    isReadOnlySupportMode,
  } = useTenantConfig();
  const { activeStaff, isCompanyAdmin: staffIsCompanyAdmin } = useStaffRole();
  const { user, isSuperAdmin } = useAuth();
  const isOwner = activeStaff?.role === 'OWNER' || (isSuperAdmin && isStrictPlatformSuperAdmin(user));
  const isCompanyAdmin =
    isOwner ||
    staffIsCompanyAdmin ||
    isReadOnlySupportMode;
  const canUseExternalApi = FEATURE_FLAGS.adminTabs.API && hasFeature('external_api');
  const [activeTab, setActiveTab] = useState<
    | 'IDENTITY'
    | 'TEAM'
    | 'SUBSCRIPTION'
    | 'BRANCHES'
    | 'API'
    | 'DOCS'
    | 'BACKUP'
    | 'PIN'
    | 'AUDIT'
    | 'FY_LOCKS'
    | 'PRINTING'
  >('IDENTITY');

  React.useEffect(() => {
    if (typeof window === 'undefined') return;
    const params = new URLSearchParams(window.location.search);
    const tab = params.get('tab');
    if (
      tab === 'PIN' ||
      tab === 'IDENTITY' ||
      tab === 'TEAM' ||
      tab === 'SUBSCRIPTION' ||
      tab === 'BACKUP' ||
      tab === 'AUDIT' ||
      tab === 'FY_LOCKS' ||
      tab === 'PRINTING'
    ) {
      setActiveTab(tab);
    }
  }, []);
  const [notice, setNotice] = useState<string | null>(null);
  const [isUpdatingStockToggle, setIsUpdatingStockToggle] = useState(false);

  // Form local state for Business Identity
  const [formBiz, setFormBiz] = useState<BusinessIdentity>(business);

  const handleToggleStockTracking = async (nextVal: boolean) => {
    if (!isOwner || isUpdatingStockToggle) return;
    setIsUpdatingStockToggle(true);
    try {
      const ok = await updateStoreDetails({
        track_stock: nextVal,
        track_stock_configured: true,
      });
      if (ok) {
        setNotice(
          nextVal
            ? '✓ Global Stock Tracking enabled! Opening/Current stock columns, stock badges, and auto-deduction are active.'
            : '✓ Global Stock Tracking disabled! Stock columns, stock badges, and low-stock alerts are now hidden across MAS.'
        );
        setTimeout(() => setNotice(null), 5000);
      }
    } finally {
      setIsUpdatingStockToggle(false);
    }
  };

  // Sync state if external changes happen
  React.useEffect(() => {
    setFormBiz(business);
  }, [business]);

  // Support #team, #rbac, #subscription, #plan, #backup, #pin, #audit, #fy-locks, #printing, #api hash in URL
  React.useEffect(() => {
    if (typeof window !== 'undefined') {
      const h = window.location.hash;
      if (h === '#team' || h === '#rbac') {
        setActiveTab('TEAM');
      } else if (h === '#subscription' || h === '#plan') {
        setActiveTab('SUBSCRIPTION');
      } else if (h === '#backup') {
        setActiveTab('BACKUP');
      } else if (h === '#pin') {
        setActiveTab('PIN');
      } else if (h === '#audit') {
        setActiveTab('AUDIT');
      } else if (h === '#fy-locks') {
        setActiveTab('FY_LOCKS');
      } else if (h === '#printing') {
        setActiveTab('PRINTING');
      } else if ((h === '#api' || h === '#webhooks') && canUseExternalApi) {
        setActiveTab('API');
      }
    }
  }, [canUseExternalApi]);

  React.useEffect(() => {
    if (activeTab === 'API' && !canUseExternalApi) {
      setActiveTab('IDENTITY');
    }
  }, [activeTab, canUseExternalApi]);

  const handleSaveIdentity = (e: React.FormEvent) => {
    e.preventDefault();
    updateBusiness(formBiz);
    setNotice('✓ Business Identity & Bank Details saved successfully! All GST invoices and thermal receipts now reflect these details.');
    setTimeout(() => setNotice(null), 5000);
  };

  if (!isCompanyAdmin) {
    return (
      <div className="flex-1 bg-[#F8FAFC] p-6 flex items-center justify-center">
        <div className="bg-white border border-[#E2E8F0] rounded-[6px] p-6 max-w-md w-full text-center space-y-3">
          <div className="w-10 h-10 rounded-[6px] bg-[#FEF2F2] border border-rose-200 flex items-center justify-center mx-auto">
            <Lock className="w-5 h-5 text-rose-600" />
          </div>
          <h1 className="text-[16px] font-bold text-[#0F172A]">403 · Company Admin Access Required</h1>
          <p className="text-xs text-[#475569]">
            Company administration, staff permissions, API keys, subscription details, and audit history are restricted to active Store Owners and Company Admins.
          </p>
          <div className="pt-2">
            <Link
              href="/"
              className="h-10 px-4 bg-[#2563EB] hover:bg-[#1D4ED8] text-white rounded-[6px] text-xs font-semibold inline-flex items-center justify-center"
            >
              Return to Billing Workspace
            </Link>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="flex-1 bg-slate-100 p-6 flex flex-col overflow-y-auto text-[15px]">
      {notice && (
        <div className="mb-4 bg-emerald-100 border border-emerald-300 text-emerald-950 px-4 py-2.5 rounded-lg font-bold flex items-center space-x-2 text-[15px]">
          <CheckCircle2 className="w-4 h-4 text-emerald-800 flex-shrink-0" />
          <span>{notice}</span>
        </div>
      )}

      {/* Header */}
      <div className="bg-slate-200/80 border-2 border-slate-300 rounded-xl p-4 mb-4 flex flex-col gap-3">
        <div>
          <div className="flex items-center space-x-2">
            <Settings className="w-5 h-5 text-slate-900" />
            <h1 className="text-[18px] font-bold text-slate-900">Company Settings &amp; Administration</h1>
          </div>
          <p className="text-slate-700 font-medium mt-1">
            Manage registered identity, staff logins &amp; roles, plan entitlements, activity audit logs, and printer/API settings.
          </p>
        </div>

        {/* Tab Buttons */}
        <div className="flex flex-wrap gap-1.5 border-t border-[#E2E8F0] pt-3">
          <button
            type="button"
            onClick={() => setActiveTab('IDENTITY')}
            className={`h-9 px-3 rounded-[6px] border text-xs font-semibold transition-colors cursor-pointer ${
              activeTab === 'IDENTITY'
                ? 'bg-[#2563EB] border-[#2563EB] text-white'
                : 'bg-white border-[#E2E8F0] text-[#0F172A] hover:bg-[#F1F5F9]'
            }`}
          >
            Business Identity
          </button>
          <button
            type="button"
            onClick={() => setActiveTab('TEAM')}
            className={`h-9 px-3 rounded-[6px] border text-xs font-semibold transition-colors cursor-pointer ${
              activeTab === 'TEAM'
                ? 'bg-[#2563EB] border-[#2563EB] text-white'
                : 'bg-white border-[#E2E8F0] text-[#0F172A] hover:bg-[#F1F5F9]'
            }`}
          >
            Team &amp; Users
          </button>
          <button
            type="button"
            onClick={() => setActiveTab('SUBSCRIPTION')}
            className={`h-9 px-3 rounded-[6px] border text-xs font-semibold transition-colors cursor-pointer ${
              activeTab === 'SUBSCRIPTION'
                ? 'bg-[#2563EB] border-[#2563EB] text-white'
                : 'bg-white border-[#E2E8F0] text-[#0F172A] hover:bg-[#F1F5F9]'
            }`}
          >
            Subscription &amp; Plan
          </button>
          <button
            type="button"
            onClick={() => setActiveTab('AUDIT')}
            className={`h-9 px-3 rounded-[6px] border text-xs font-semibold transition-colors inline-flex items-center space-x-1.5 cursor-pointer ${
              activeTab === 'AUDIT'
                ? 'bg-[#2563EB] border-[#2563EB] text-white'
                : 'bg-white border-[#E2E8F0] text-[#0F172A] hover:bg-[#F1F5F9]'
            }`}
          >
            <FileText className="w-3.5 h-3.5" />
            <span>Profile Activity Tracker</span>
          </button>
          {FEATURE_FLAGS.adminTabs.BRANCHES && (
            <button
              type="button"
              onClick={() => setActiveTab('BRANCHES')}
              className={`h-9 px-3 rounded-[6px] border text-xs font-semibold transition-colors cursor-pointer ${
                activeTab === 'BRANCHES'
                  ? 'bg-[#2563EB] border-[#2563EB] text-white'
                  : 'bg-white border-[#E2E8F0] text-[#0F172A] hover:bg-[#F1F5F9]'
              }`}
            >
              Multi-Branch Entities
            </button>
          )}
          {canUseExternalApi && (
            <button
              type="button"
              onClick={() => setActiveTab('API')}
              className={`h-9 px-3 rounded-[6px] border text-xs font-semibold transition-colors cursor-pointer ${
                activeTab === 'API'
                  ? 'bg-[#2563EB] border-[#2563EB] text-white'
                  : 'bg-white border-[#E2E8F0] text-[#0F172A] hover:bg-[#F1F5F9]'
              }`}
            >
              Open API &amp; Webhooks
            </button>
          )}
          {FEATURE_FLAGS.adminTabs.DOCS && (
            <button
              type="button"
              onClick={() => setActiveTab('DOCS')}
              className={`h-9 px-3 rounded-[6px] border text-xs font-semibold transition-colors cursor-pointer ${
                activeTab === 'DOCS'
                  ? 'bg-[#2563EB] border-[#2563EB] text-white'
                  : 'bg-white border-[#E2E8F0] text-[#0F172A] hover:bg-[#F1F5F9]'
              }`}
            >
              Document Vault
            </button>
          )}
          <button
            type="button"
            onClick={() => setActiveTab('BACKUP')}
            className={`h-9 px-3 rounded-[6px] border text-xs font-semibold transition-colors cursor-pointer ${
              activeTab === 'BACKUP'
                ? 'bg-[#2563EB] border-[#2563EB] text-white'
                : 'bg-white border-[#E2E8F0] text-[#0F172A] hover:bg-[#F1F5F9]'
            }`}
          >
            Company Backup
          </button>
          <button
            type="button"
            onClick={() => setActiveTab('PIN')}
            className={`h-9 px-3 rounded-[6px] border text-xs font-semibold transition-colors inline-flex items-center space-x-1.5 cursor-pointer ${
              activeTab === 'PIN'
                ? 'bg-[#2563EB] border-[#2563EB] text-white'
                : 'bg-white border-[#E2E8F0] text-[#0F172A] hover:bg-[#F1F5F9]'
            }`}
          >
            <KeyRound className="w-3.5 h-3.5" />
            <span>Owner Approval PIN</span>
          </button>
          <button
            type="button"
            onClick={() => setActiveTab('FY_LOCKS')}
            className={`h-9 px-3 rounded-[6px] border text-xs font-semibold transition-colors inline-flex items-center space-x-1.5 cursor-pointer ${
              activeTab === 'FY_LOCKS'
                ? 'bg-[#2563EB] border-[#2563EB] text-white'
                : 'bg-white border-[#E2E8F0] text-[#0F172A] hover:bg-[#F1F5F9]'
            }`}
          >
            <ShieldCheck className="w-3.5 h-3.5" />
            <span>FY Lock</span>
          </button>
          <button
            type="button"
            onClick={() => setActiveTab('PRINTING')}
            className={`h-9 px-3 rounded-[6px] border text-xs font-semibold transition-colors inline-flex items-center space-x-1.5 cursor-pointer ${
              activeTab === 'PRINTING'
                ? 'bg-[#2563EB] border-[#2563EB] text-white'
                : 'bg-white border-[#E2E8F0] text-[#0F172A] hover:bg-[#F1F5F9]'
            }`}
          >
            <Printer className="w-3.5 h-3.5" />
            <span>Printer Setup</span>
          </button>
        </div>
      </div>

      {/* ========================================================================= */}
      {/* TAB 0: BUSINESS IDENTITY & BANK DETAILS CONFIGURATION */}
      {/* ========================================================================= */}
      {activeTab === 'IDENTITY' && (
        <form onSubmit={handleSaveIdentity} className="space-y-4">
          {/* Card 1: Trade & Legal Entity Details */}
          <div className="bg-white border border-slate-300 rounded-lg p-5 shadow-flat-sm">
            <div className="flex items-center space-x-2 pb-2.5 mb-3 border-b border-slate-200">
              <Building2 className="w-4 h-4 text-blue-600" />
              <h2 className="font-bold text-sm text-slate-900">Trade & Legal Entity Information</h2>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              <div>
                <label className="block text-[11px] font-bold text-slate-700 mb-1">
                  Trade Name / Shop Name * (Printed on Bills)
                </label>
                <input
                  type="text"
                  required
                  value={formBiz.tradeName}
                  onChange={(e) => setFormBiz({ ...formBiz, tradeName: e.target.value })}
                  placeholder="e.g. MCODES ELECTRICALS & DISTRIBUTION"
                  className="w-full px-3 py-2 bg-slate-50 border border-slate-300 rounded text-xs font-semibold text-slate-900 focus:bg-white focus:border-blue-600"
                />
              </div>

              <div>
                <label className="block text-[11px] font-bold text-slate-700 mb-1">
                  Legal Registered Entity Name
                </label>
                <input
                  type="text"
                  value={formBiz.legalName}
                  onChange={(e) => setFormBiz({ ...formBiz, legalName: e.target.value })}
                  placeholder="e.g. MCODES TECHNOLOGIES PRIVATE LIMITED"
                  className="w-full px-3 py-2 bg-slate-50 border border-slate-300 rounded text-xs font-medium text-slate-900 focus:bg-white focus:border-blue-600"
                />
              </div>

              <div>
                <label className="block text-[11px] font-bold text-slate-700 mb-1">
                  GSTIN (15 Digits) *
                </label>
                <input
                  type="text"
                  required
                  value={formBiz.gstin}
                  onChange={(e) => setFormBiz({ ...formBiz, gstin: e.target.value.toUpperCase() })}
                  placeholder="e.g. 27AAACM1234F1Z5"
                  className="w-full px-3 py-2 bg-slate-50 border border-slate-300 rounded text-xs font-mono font-bold text-slate-900 focus:bg-white focus:border-blue-600"
                />
              </div>

              <div>
                <label className="block text-[11px] font-bold text-slate-700 mb-1">
                  PAN Number
                </label>
                <input
                  type="text"
                  value={formBiz.pan}
                  onChange={(e) => setFormBiz({ ...formBiz, pan: e.target.value.toUpperCase() })}
                  placeholder="e.g. AAACM1234F"
                  className="w-full px-3 py-2 bg-slate-50 border border-slate-300 rounded text-xs font-mono font-bold text-slate-900 focus:bg-white focus:border-blue-600"
                />
              </div>

              <div>
                <label className="block text-[11px] font-bold text-slate-700 mb-1">
                  Phone / Counter Contact
                </label>
                <input
                  type="text"
                  value={formBiz.phone}
                  onChange={(e) => setFormBiz({ ...formBiz, phone: e.target.value })}
                  placeholder="e.g. +91 98200 12345"
                  className="w-full px-3 py-2 bg-slate-50 border border-slate-300 rounded text-xs text-slate-900 focus:bg-white focus:border-blue-600"
                />
              </div>

              <div>
                <label className="block text-[11px] font-bold text-slate-700 mb-1">
                  Billing Email Address
                </label>
                <input
                  type="email"
                  value={formBiz.email}
                  onChange={(e) => setFormBiz({ ...formBiz, email: e.target.value })}
                  placeholder="e.g. billing@mcodes.in"
                  className="w-full px-3 py-2 bg-slate-50 border border-slate-300 rounded text-xs text-slate-900 focus:bg-white focus:border-blue-600"
                />
              </div>

              <div className="md:col-span-2">
                <label className="block text-[11px] font-bold text-slate-700 mb-1">
                  Registered Address Line 1
                </label>
                <input
                  type="text"
                  value={formBiz.address.line1}
                  onChange={(e) =>
                    setFormBiz({
                      ...formBiz,
                      address: { ...formBiz.address, line1: e.target.value },
                    })
                  }
                  placeholder="e.g. Plot 42, Commercial Zone, LBS Marg, Bhandup West"
                  className="w-full px-3 py-2 bg-slate-50 border border-slate-300 rounded text-xs text-slate-900 focus:bg-white focus:border-blue-600"
                />
              </div>

              <div>
                <label className="block text-[11px] font-bold text-slate-700 mb-1">City</label>
                <input
                  type="text"
                  value={formBiz.address.city}
                  onChange={(e) =>
                    setFormBiz({
                      ...formBiz,
                      address: { ...formBiz.address, city: e.target.value },
                    })
                  }
                  className="w-full px-3 py-2 bg-slate-50 border border-slate-300 rounded text-xs text-slate-900 focus:bg-white"
                />
              </div>

              <div className="grid grid-cols-2 gap-2">
                <div>
                  <label className="block text-[11px] font-bold text-slate-700 mb-1">State</label>
                  <input
                    type="text"
                    value={formBiz.address.state}
                    onChange={(e) =>
                      setFormBiz({
                        ...formBiz,
                        address: { ...formBiz.address, state: e.target.value },
                      })
                    }
                    className="w-full px-3 py-2 bg-slate-50 border border-slate-300 rounded text-xs text-slate-900 focus:bg-white"
                  />
                </div>
                <div>
                  <label className="block text-[11px] font-bold text-slate-700 mb-1">State Code</label>
                  <input
                    type="text"
                    value={formBiz.address.stateCode}
                    onChange={(e) =>
                      setFormBiz({
                        ...formBiz,
                        address: { ...formBiz.address, stateCode: e.target.value },
                      })
                    }
                    placeholder="27"
                    className="w-full px-3 py-2 bg-slate-50 border border-slate-300 rounded text-xs font-mono font-bold text-slate-900 focus:bg-white"
                  />
                </div>
              </div>
            </div>
          </div>

          {/* Card 2: Bank Account Details for A4 Invoices */}
          <div className="bg-white border border-slate-300 rounded-lg p-5 shadow-flat-sm">
            <div className="flex items-center space-x-2 pb-2.5 mb-3 border-b border-slate-200">
              <Landmark className="w-4 h-4 text-emerald-600" />
              <h2 className="font-bold text-sm text-slate-900">
                Bank Account Details (Printed on Pakka GST Invoices for Wire/RTGS Transfer)
              </h2>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              <div>
                <label className="block text-[11px] font-bold text-slate-700 mb-1">
                  Bank Name *
                </label>
                <input
                  type="text"
                  required
                  value={formBiz.bankDetails.bankName}
                  onChange={(e) =>
                    setFormBiz({
                      ...formBiz,
                      bankDetails: { ...formBiz.bankDetails, bankName: e.target.value },
                    })
                  }
                  placeholder="e.g. HDFC Bank Ltd or State Bank of India"
                  className="w-full px-3 py-2 bg-slate-50 border border-slate-300 rounded text-xs font-semibold text-slate-900 focus:bg-white focus:border-blue-600"
                />
              </div>

              <div>
                <label className="block text-[11px] font-bold text-slate-700 mb-1">
                  Account Name / Beneficiary Name *
                </label>
                <input
                  type="text"
                  required
                  value={formBiz.bankDetails.accountName}
                  onChange={(e) =>
                    setFormBiz({
                      ...formBiz,
                      bankDetails: { ...formBiz.bankDetails, accountName: e.target.value },
                    })
                  }
                  placeholder="e.g. MCODES TECHNOLOGIES PVT LTD"
                  className="w-full px-3 py-2 bg-slate-50 border border-slate-300 rounded text-xs font-semibold text-slate-900 focus:bg-white focus:border-blue-600"
                />
              </div>

              <div>
                <label className="block text-[11px] font-bold text-slate-700 mb-1">
                  Account Number *
                </label>
                <input
                  type="text"
                  required
                  value={formBiz.bankDetails.accountNumber}
                  onChange={(e) =>
                    setFormBiz({
                      ...formBiz,
                      bankDetails: { ...formBiz.bankDetails, accountNumber: e.target.value },
                    })
                  }
                  placeholder="e.g. 50200088991122"
                  className="w-full px-3 py-2 bg-slate-50 border border-slate-300 rounded text-xs font-mono font-bold text-slate-900 focus:bg-white focus:border-blue-600"
                />
              </div>

              <div>
                <label className="block text-[11px] font-bold text-slate-700 mb-1">
                  IFSC Code (11 Digits) *
                </label>
                <input
                  type="text"
                  required
                  value={formBiz.bankDetails.ifscCode}
                  onChange={(e) =>
                    setFormBiz({
                      ...formBiz,
                      bankDetails: { ...formBiz.bankDetails, ifscCode: e.target.value.toUpperCase() },
                    })
                  }
                  placeholder="e.g. HDFC0000123"
                  className="w-full px-3 py-2 bg-slate-50 border border-slate-300 rounded text-xs font-mono font-bold text-slate-900 focus:bg-white focus:border-blue-600"
                />
              </div>

              <div>
                <label className="block text-[11px] font-bold text-slate-700 mb-1">
                  Branch Name
                </label>
                <input
                  type="text"
                  value={formBiz.bankDetails.branchName}
                  onChange={(e) =>
                    setFormBiz({
                      ...formBiz,
                      bankDetails: { ...formBiz.bankDetails, branchName: e.target.value },
                    })
                  }
                  placeholder="e.g. Fort Corporate Branch, Mumbai"
                  className="w-full px-3 py-2 bg-slate-50 border border-slate-300 rounded text-xs text-slate-900 focus:bg-white focus:border-blue-600"
                />
              </div>

              <div>
                <label className="block text-[11px] font-bold text-slate-700 mb-1">
                  UPI ID (Optional)
                </label>
                <input
                  type="text"
                  value={formBiz.bankDetails.upiId || ''}
                  onChange={(e) =>
                    setFormBiz({
                      ...formBiz,
                      bankDetails: { ...formBiz.bankDetails, upiId: e.target.value },
                    })
                  }
                  placeholder="e.g. mcodes@hdfcbank"
                  className="w-full px-3 py-2 bg-slate-50 border border-slate-300 rounded text-xs font-mono text-slate-900 focus:bg-white focus:border-blue-600"
                />
              </div>
            </div>
          </div>

          {/* Card 3: Owner-Only Global Stock Tracking Toggle */}
          <div className="bg-white border border-slate-300 rounded-lg p-5 shadow-flat-sm">
            <div className="flex flex-wrap items-center justify-between gap-4">
              <div>
                <div className="flex items-center space-x-2">
                  <ShieldCheck className="w-4 h-4 text-blue-600" />
                  <h2 className="font-bold text-sm text-slate-900">
                    Global Stock Tracking ({isStockTrackingEnabled ? 'Yes — Enabled' : 'No — Disabled'})
                  </h2>
                  <span className="text-[10px] font-bold uppercase px-2 py-0.5 rounded bg-slate-100 text-slate-700 border border-slate-300">
                    Owner-Only Control
                  </span>
                </div>
                <p className="text-[11px] text-slate-500 mt-1">
                  Controls stock visibility and auto-deduction across Item Master, Billing Counter, A–Z Lookup, Sales Returns, and Low-Stock Alerts for{' '}
                  <strong className="text-slate-800">{activeStore.trade_name || activeStore.name}</strong>.
                  {!isOwner && ' Only an Owner account can modify this setting.'}
                </p>
              </div>

              <div className="inline-flex rounded-lg border border-slate-300 overflow-hidden shadow-sm">
                <button
                  type="button"
                  disabled={!isOwner || isUpdatingStockToggle}
                  onClick={() => handleToggleStockTracking(true)}
                  className={`px-4 py-1.5 text-xs font-bold transition-colors ${
                    isStockTrackingEnabled
                      ? 'bg-emerald-600 text-white'
                      : 'bg-white text-slate-700 hover:bg-slate-50'
                  } disabled:opacity-60 disabled:cursor-not-allowed`}
                >
                  Track Stock: Yes
                </button>
                <button
                  type="button"
                  disabled={!isOwner || isUpdatingStockToggle}
                  onClick={() => handleToggleStockTracking(false)}
                  className={`px-4 py-1.5 text-xs font-bold transition-colors ${
                    !isStockTrackingEnabled
                      ? 'bg-amber-600 text-white'
                      : 'bg-white text-slate-700 hover:bg-slate-50'
                  } disabled:opacity-60 disabled:cursor-not-allowed`}
                >
                  Track Stock: No
                </button>
              </div>
            </div>
          </div>

          {/* Save Action */}
          <div className="flex items-center justify-between pt-2">
            <button
              type="button"
              onClick={resetToDefault}
              className="text-slate-500 hover:text-red-600 text-xs font-semibold hover:underline"
            >
              Reset to Factory Defaults
            </button>

            <button
              type="submit"
              className="bg-blue-600 hover:bg-blue-700 text-white font-bold px-6 py-2.5 rounded-lg text-xs shadow-flat flex items-center space-x-2 transition-colors"
            >
              <Save className="w-4 h-4" />
              <span>Save Company Settings</span>
            </button>
          </div>
        </form>
      )}

      {/* ========================================================================= */}
      {/* TAB: TEAM & USERS (LIVE DB RBAC + SEAT CAPS) */}
      {/* ========================================================================= */}
      {activeTab === 'TEAM' && <TeamUsersManager />}

      {/* ========================================================================= */}
      {/* TAB: SUBSCRIPTION & PLAN */}
      {/* ========================================================================= */}
      {activeTab === 'SUBSCRIPTION' && <SubscriptionPlanPanel />}

      {/* TAB 2, 3, 4 gated behind FEATURE_FLAGS.adminTabs & entitlements */}
      {FEATURE_FLAGS.adminTabs.BRANCHES && activeTab === 'BRANCHES' && (
        <div className="bg-white border border-[#E2E8F0] rounded-[6px] p-5 text-[14px] text-[#475569]">
          Multi-Branch Entities are not enabled for this workspace.
        </div>
      )}

      {canUseExternalApi && activeTab === 'API' && <ApiWebhooksManager />}

      {FEATURE_FLAGS.adminTabs.DOCS && activeTab === 'DOCS' && (
        <div className="bg-white border border-[#E2E8F0] rounded-[6px] p-5 text-[14px] text-[#475569]">
          Statutory Document Vault is not enabled for this workspace.
        </div>
      )}
      {/* TAB 5: FULL COMPANY BACKUP & DATA PORTABILITY */}
      {/* ========================================================================= */}
      {activeTab === 'BACKUP' && <CompanyBackupManager />}

      {/* ========================================================================= */}
      {/* TAB 6: SECURITY & MANAGER APPROVAL PIN GATEWAY */}
      {/* ========================================================================= */}
      {activeTab === 'PIN' && (
        <div id="memo-pins">
          <SecurityPinManager />
        </div>
      )}

      {/* ========================================================================= */}
      {/* TAB 7: FINANCIAL YEAR LOCK & BACKDATING GUARD */}
      {/* ========================================================================= */}
      {activeTab === 'FY_LOCKS' && <FinancialYearLockManager />}

      {/* ========================================================================= */}
      {/* TAB 8: MCA RULE 11(g) IMMUTABLE AUDIT TRAIL */}
      {/* ========================================================================= */}
      {activeTab === 'AUDIT' && <McaAuditTrailViewer />}

      {/* ========================================================================= */}
      {/* TAB 9: WORKSTATION PRINTER SETUP */}
      {/* ========================================================================= */}
      {activeTab === 'PRINTING' && (
        <>
          <PrinterSettingsPanel />
          <TaxInvoiceBrandingPanel />
        </>
      )}
    </div>
  );
}

export default function AdminPage() {
  return (
    <ModuleErrorBoundary moduleName="Admin & Settings">
      <AdminPageContent />
    </ModuleErrorBoundary>
  );
}
