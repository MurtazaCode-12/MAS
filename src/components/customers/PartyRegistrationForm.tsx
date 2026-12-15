'use client';

import React, { useState, useEffect, useMemo, useRef, useCallback } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import {
  ShieldCheck,
  Eye,
  Loader2,
  AlertCircle,
  CheckCircle2,
  Sparkles,
  Upload,
  MapPin,
  Plus,
  X,
  Save,
} from 'lucide-react';
import {
  CachedParty,
  CachedArea,
  PartyContactsJson,
  PartyBankDetails,
  PartyDocumentMeta,
  PartyLogisticsDetails,
  PartyOpeningBill,
  PartyOtherDetails,
  PartyPromotionalPrefs,
  PartySiteDetail,
  addCachedParty,
  generateNextPartyAcCode,
  generateUUID,
  sanitizePaise,
  sanitizeNumber,
} from '@/lib/offline-store';
import { INITIAL_MOCK_AREAS } from '@/lib/mock-data';
import {
  GST_STATE_MAP,
  GstinLookupResult,
  extractPanFromGstin,
  fetchGstinDetails,
  getStateFromGstin,
  validateGstinDetailed,
} from '@/lib/gstin-utils';
import { transliterateToMarathi } from '@/lib/marathi-transliteration';
import { compressLogoToWebP } from '@/lib/image-compress';
import PartyLogoAvatar from '@/components/customers/PartyLogoAvatar';
import { toPaise, toRupees } from '@/lib/money';
import { formatUserError } from '@/lib/format-user-error';
import { partySchema, formatZodError } from '@/lib/validators';
import { supabase, isSupabaseConfigured } from '@/lib/supabase';
import { syncAccountingState } from '@/lib/sync-accounting-state';
import { useTenantConfig } from '@/context/TenantConfigContext';
import { useMasterData } from '@/context/MasterDataContext';

export interface PartyRegistrationFields {
  accountType: 'CUSTOMER' | 'SUPPLIER' | 'BOTH';
  groupName: string;
  category: string;
  goodsOrService: 'GOODS' | 'SERVICE' | 'BOTH';
  acCode: string;
  shortCode: string;
  grade: string;
  accountStatus: 'OPEN' | 'CLOSE' | 'BLACKLISTED';
  name: string;
  displayName: string;
  legalName: string;
  marathiEnabled: boolean;
  marname: string;
  marAddress: string;
  logoUrl: string;
  gstType: string;
  gstin: string;
  gstStatus: string;
  einvoiceEnabled: boolean;
  panNo: string;
  gidNo: string;
  fssaiNo: string;
  firmRegNo: string;
  tcsApplicable: string;
  mainArea: string;
  areaName: string;
  officeAddress: string;
  residenceAddress: string;
  city: string;
  stateCode: string;
  state: string;
  pincode: string;
  bookingStation: string;
  whatsappNo: string;
  contacts: PartyContactsJson;
  creditLimitRupees: string;
  creditDays: number;
  followupDays: number;
  openingBalanceRupees: string;
  openingBalanceType: 'DR' | 'CR';
  pricingTier: 'RETAILER' | 'SUPER_STOCKIST' | 'WHOLESALER' | 'SEMI_WHOLESALER' | 'SPECIAL';
  tips: string;
}

export function createInitialPartyRegistrationFields(
  party: CachedParty | null,
  existingParties: CachedParty[],
  initialName?: string
): PartyRegistrationFields {
  const isNew = !party;
  const sanitizedInitialName =
    isNew && initialName && !/^counter\s+cash(\s+customer)?$/i.test(initialName.trim())
      ? initialName.trim()
      : '';
  const c = party?.contacts_json || {};
  const accType = party?.account_type || party?.party_type || 'CUSTOMER';
  const rawGstin = party?.gstin || '';
  const resolvedStateCode = party?.state_code || '27';

  return {
    accountType: accType,
    groupName: party?.group_name || (accType === 'SUPPLIER' ? 'Sundry Creditors' : 'Sundry Debtors'),
    category: party?.category || 'Retailer',
    goodsOrService: (party?.goods_or_service as 'GOODS' | 'SERVICE' | 'BOTH') || 'GOODS',
    acCode: party?.ac_code || (isNew ? generateNextPartyAcCode(existingParties) : ''),
    shortCode: party?.short_code || '',
    grade: party?.grade || '0',
    accountStatus:
      (party?.account_status as 'OPEN' | 'CLOSE' | 'BLACKLISTED') ||
      (party?.is_blacklisted ? 'BLACKLISTED' : 'OPEN'),
    name: party?.name || sanitizedInitialName,
    displayName: party?.display_name || party?.trade_name || sanitizedInitialName,
    legalName: party?.legal_name || '',
    marathiEnabled: Boolean(party?.marathi_enabled),
    marname: party?.marname || '',
    marAddress: party?.mar_address || '',
    logoUrl: party?.logo_url || '',
    gstType: party?.gst_type || (rawGstin ? 'Regular' : 'Unregistered'),
    gstin: rawGstin,
    gstStatus: party?.gst_status || (rawGstin ? 'ACTIVE' : 'UNREGISTERED'),
    einvoiceEnabled: Boolean(party?.einvoice_enabled),
    panNo: party?.pan_no || (rawGstin ? extractPanFromGstin(rawGstin) || '' : ''),
    gidNo: party?.gid_no || '',
    fssaiNo: party?.fssai_no || '',
    firmRegNo: party?.firm_reg_no || '',
    tcsApplicable: party?.tcs_applicable || 'No',
    mainArea: party?.main_area || party?.district_name || '',
    areaName: party?.area_name || '',
    officeAddress: party?.office_address || party?.address_line1 || party?.billing_address || '',
    residenceAddress: party?.residence_address || '',
    city: party?.city || '',
    stateCode: resolvedStateCode,
    state: party?.state || GST_STATE_MAP[resolvedStateCode] || 'Maharashtra',
    pincode: party?.pincode || '',
    bookingStation: party?.booking_station || party?.logistics_details?.booking_station || '',
    whatsappNo: party?.whatsapp_no || party?.phone || '',
    contacts: {
      owner: {
        name: c.owner?.name || '',
        contact: c.owner?.contact || '',
        email: c.owner?.email || '',
      },
      contact_person: {
        name: c.contact_person?.name || '',
        contact: c.contact_person?.contact || '',
        email: c.contact_person?.email || '',
      },
      accounts_person: {
        name: c.accounts_person?.name || '',
        contact: c.accounts_person?.contact || '',
        email: c.accounts_person?.email || party?.email || '',
      },
    },
    creditLimitRupees: party?.credit_limit_paise ? toRupees(party.credit_limit_paise) : '0',
    creditDays: party?.credit_days ?? party?.credit_limit_days ?? 0,
    followupDays: party?.followup_days ?? 0,
    openingBalanceRupees: party?.opening_balance_paise
      ? toRupees(Math.abs(party.opening_balance_paise))
      : '0',
    openingBalanceType:
      party?.opening_balance_type || ((party?.opening_balance_paise || 0) < 0 ? 'CR' : 'DR'),
    pricingTier: party?.pricing_tier || 'RETAILER',
    tips: party?.tips || '',
  };
}

interface PartyRegistrationFormProps {
  party: CachedParty | null;
  existingParties: CachedParty[];
  storeId: string;
  initialName?: string;
  /** Controlled mode: when provided, parent owns fields state (used by PartyMasterEditor to share across tabs) */
  fields?: PartyRegistrationFields;
  onFieldsChange?: (updater: PartyRegistrationFields | ((prev: PartyRegistrationFields) => PartyRegistrationFields)) => void;
  /** Optional supplementary tab data when saving directly from standalone Modal */
  openingBills?: PartyOpeningBill[];
  bankDetails?: PartyBankDetails;
  logisticsDetails?: PartyLogisticsDetails;
  siteDetails?: PartySiteDetail[];
  otherDetails?: PartyOtherDetails;
  documentsMeta?: PartyDocumentMeta[];
  vehicleNames?: string[];
  promotionalPrefs?: PartyPromotionalPrefs;
  /** External verification/block state callback */
  onBlockedGstStatusChange?: (blocked: boolean) => void;
  onBookingStationSync?: (station: string) => void;
  /** Render self-contained footer (used by + New Account modal or standalone usage) */
  showFooter?: boolean;
  onSaved?: (savedParty: CachedParty) => void;
  onCancel?: () => void;
  isReadOnly?: boolean;
  submitButtonLabel?: string;
}

export default function PartyRegistrationForm({
  party,
  existingParties,
  storeId,
  initialName,
  fields: controlledFields,
  onFieldsChange,
  openingBills = [],
  bankDetails,
  logisticsDetails,
  siteDetails = [],
  otherDetails,
  documentsMeta = [],
  vehicleNames = [],
  promotionalPrefs,
  onBlockedGstStatusChange,
  onBookingStationSync,
  showFooter = false,
  onSaved,
  onCancel,
  isReadOnly = false,
  submitButtonLabel,
}: PartyRegistrationFormProps) {
  const queryClient = useQueryClient();
  const { hasFeature } = useTenantConfig();
  const canLookupGstin = hasFeature('gstin_lookup');
  const [internalFields, setInternalFields] = useState<PartyRegistrationFields>(() =>
    createInitialPartyRegistrationFields(party, existingParties, initialName)
  );

  const fields = controlledFields ?? internalFields;
  const updateFields = useCallback(
    (patchOrUpdater: Partial<PartyRegistrationFields> | ((prev: PartyRegistrationFields) => PartyRegistrationFields)) => {
      const apply = (prev: PartyRegistrationFields): PartyRegistrationFields =>
        typeof patchOrUpdater === 'function' ? patchOrUpdater(prev) : { ...prev, ...patchOrUpdater };

      if (onFieldsChange) {
        onFieldsChange(apply);
      } else {
        setInternalFields(apply);
      }
    },
    [onFieldsChange]
  );

  const [marnameManual, setMarnameManual] = useState<boolean>(Boolean(fields.marname));
  const [marAddrManual, setMarAddrManual] = useState<boolean>(Boolean(fields.marAddress));

  const whatsappInputRef = useRef<HTMLInputElement>(null);
  const logoFileInputRef = useRef<HTMLInputElement>(null);
  const gstinInputRef = useRef<HTMLInputElement>(null);

  const [logoBytes, setLogoBytes] = useState<number>(0);
  const [logoError, setLogoError] = useState<string | null>(null);
  const [isCompressingLogo, setIsCompressingLogo] = useState(false);

  // Live Areas & Routes Master + Unlisted GSTIN Area Add
  const { areas: ctxAreas, routes: ctxRoutes } = useMasterData();
  const [areasMaster, setAreasMaster] = useState<CachedArea[]>(() =>
    ctxAreas.length > 0 ? ctxAreas : isSupabaseConfigured() ? [] : INITIAL_MOCK_AREAS
  );
  const [suggestedUnlistedArea, setSuggestedUnlistedArea] = useState<string | null>(null);
  const [isAddingArea, setIsAddingArea] = useState(false);

  useEffect(() => {
    if (ctxAreas.length > 0) {
      setAreasMaster(ctxAreas);
    }
  }, [ctxAreas]);

  // GSTIN Verification State & Duplicate-Call Debounce
  const [verifiedGstinProfile, setVerifiedGstinProfile] = useState<GstinLookupResult | null>(null);
  const [isVerifyingGstin, setIsVerifyingGstin] = useState(false);
  const [gstinBanner, setGstinBanner] = useState<{ text: string; type: 'success' | 'error' | 'info' } | null>(null);
  const [showGstViewModal, setShowGstViewModal] = useState(false);
  const lastVerifiedGstinRef = useRef<string>('');
  const verifyingGstinRef = useRef<string>('');
  const autoTriggerTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  // Standalone Submit State (when showFooter === true)
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    async function loadAreas() {
      if (!isSupabaseConfigured() || !supabase || !storeId) return;
      try {
        const { data } = await supabase
          .from('areas')
          .select('*')
          .eq('store_id', storeId)
          .order('name');
        if (!cancelled && Array.isArray(data) && data.length > 0) {
          setAreasMaster((prev) => {
            const seen = new Set(data.map((r: any) => String(r.name || '').toLowerCase()));
            const extras = prev.filter((p) => !seen.has(p.name.toLowerCase()));
            return [...data, ...extras];
          });
        }
      } catch {
        // Silent fallback
      }
    }
    loadAreas();
    return () => {
      cancelled = true;
    };
  }, [storeId]);

  useEffect(() => {
    return () => {
      if (autoTriggerTimerRef.current) clearTimeout(autoTriggerTimerRef.current);
    };
  }, []);

  const mainAreaSuggestions = useMemo(() => {
    const s = new Set<string>();
    ctxRoutes.forEach((r) => {
      if (r.name) s.add(r.name);
    });
    existingParties.forEach((p) => {
      if (p.main_area) s.add(p.main_area);
      if (p.district_name) s.add(p.district_name);
    });
    return Array.from(s).sort((a, b) => a.localeCompare(b));
  }, [ctxRoutes, existingParties]);

  const areaSuggestions = useMemo(() => {
    const s = new Set<string>();
    areasMaster.forEach((a) => {
      if (a.name) s.add(a.name);
    });
    existingParties.forEach((p) => {
      if (p.area_name) s.add(p.area_name);
    });
    return Array.from(s).sort();
  }, [areasMaster, existingParties]);

  const isBlockedGstStatus = Boolean(
    fields.gstin.trim() && /cancel|suspend/i.test(fields.gstStatus || '')
  );

  useEffect(() => {
    onBlockedGstStatusChange?.(isBlockedGstStatus);
  }, [isBlockedGstStatus, onBlockedGstStatusChange]);

  const handleNameChange = (val: string) => {
    updateFields((prev) => {
      const syncDisplay = !prev.displayName.trim() || prev.displayName === prev.name;
      return {
        ...prev,
        name: val,
        displayName: syncDisplay ? val : prev.displayName,
        marname: prev.marathiEnabled && !marnameManual ? transliterateToMarathi(val) : prev.marname,
      };
    });
  };

  const handleOfficeAddressChange = (val: string) => {
    updateFields((prev) => ({
      ...prev,
      officeAddress: val,
      marAddress: prev.marathiEnabled && !marAddrManual ? transliterateToMarathi(val) : prev.marAddress,
    }));
  };

  const handleToggleMarathi = () => {
    updateFields((prev) => {
      const next = !prev.marathiEnabled;
      const nextMarname =
        next && !prev.marname.trim() && prev.name.trim()
          ? transliterateToMarathi(prev.name)
          : prev.marname;
      const nextMarAddr =
        next && !prev.marAddress.trim() && prev.officeAddress.trim()
          ? transliterateToMarathi(prev.officeAddress)
          : prev.marAddress;
      if (next && !prev.marname.trim() && prev.name.trim()) setMarnameManual(false);
      if (next && !prev.marAddress.trim() && prev.officeAddress.trim()) setMarAddrManual(false);
      return {
        ...prev,
        marathiEnabled: next,
        marname: nextMarname,
        marAddress: nextMarAddr,
      };
    });
  };

  const handleAccountTypeChange = (nextType: 'CUSTOMER' | 'SUPPLIER' | 'BOTH') => {
    updateFields((prev) => ({
      ...prev,
      accountType: nextType,
      groupName:
        nextType === 'SUPPLIER'
          ? 'Sundry Creditors'
          : nextType === 'CUSTOMER'
          ? 'Sundry Debtors'
          : prev.groupName,
    }));
  };

  const handleLogoFilePicked = async (file?: File | null) => {
    if (!file) return;
    setIsCompressingLogo(true);
    setLogoError(null);
    try {
      const compressed = await compressLogoToWebP(file, { sizePx: 160, maxBytes: 40 * 1024 });
      updateFields({ logoUrl: compressed.dataUrl });
      setLogoBytes(compressed.bytes);
    } catch (err: any) {
      setLogoError(formatUserError(err).message);
    } finally {
      setIsCompressingLogo(false);
    }
  };

  const handleQuickAddAreaToMaster = async () => {
    const newAreaLabel = (suggestedUnlistedArea || fields.areaName || '').trim();
    if (!newAreaLabel) return;
    setIsAddingArea(true);
    try {
      const slug =
        newAreaLabel
          .replace(/[^A-Za-z0-9]/g, '')
          .toUpperCase()
          .slice(0, 10) || Date.now().toString().slice(-6);
      const newAreaObj: CachedArea = {
        id: generateUUID(),
        store_id: storeId,
        district_name: fields.mainArea || fields.city || undefined,
        code: `AREA-${slug}`,
        name: newAreaLabel,
        city: fields.city || fields.mainArea || undefined,
        is_active: true,
      };
      if (isSupabaseConfigured() && supabase && typeof navigator !== 'undefined' && navigator.onLine) {
        const { error: areaErr } = await supabase.from('areas').insert({
          id: newAreaObj.id,
          store_id: storeId,
          code: newAreaObj.code,
          name: newAreaObj.name,
          city: newAreaObj.city || null,
          is_active: true,
        });
        if (areaErr) {
          throw areaErr;
        }
        await queryClient.invalidateQueries({ queryKey: ['areas', storeId] });
      }
      setAreasMaster((prev) => [...prev, newAreaObj]);
      updateFields({ areaName: newAreaObj.name });
      setSuggestedUnlistedArea(null);
    } catch (err: any) {
      setFormError(formatUserError(err).message);
    } finally {
      setIsAddingArea(false);
    }
  };

  const handleVerifyGstin = useCallback(
    async (explicitGstin?: string, options?: { forceRefresh?: boolean }) => {
      if (!canLookupGstin) {
        setGstinBanner({
          text: 'GSTIN Auto-Fill lookup is disabled for this store by Platform Admin.',
          type: 'error',
        });
        return;
      }
      const clean = (explicitGstin ?? fields.gstin).trim().toUpperCase();
      if (!clean) {
        setGstinBanner({ text: 'Enter a 15-character GSTIN first.', type: 'error' });
        return;
      }

      const validation = validateGstinDetailed(clean);
      if (!validation.valid) {
        setGstinBanner({
          text: validation.reason || 'Invalid GSTIN checksum or format.',
          type: 'error',
        });
        return;
      }

      // Duplicate-call guard
      if (!options?.forceRefresh && (verifyingGstinRef.current === clean || lastVerifiedGstinRef.current === clean)) {
        return;
      }

      verifyingGstinRef.current = clean;
      setIsVerifyingGstin(true);
      setGstinBanner(null);
      setSuggestedUnlistedArea(null);

      // Immediate local State + PAN lock
      updateFields((prev) => ({
        ...prev,
        gstin: clean,
        stateCode: validation.stateCode || prev.stateCode,
        state: validation.stateName || prev.state,
        panNo: validation.pan || prev.panNo,
        gstType: prev.gstType === 'Unregistered' ? 'Regular' : prev.gstType,
      }));

      try {
        const res = await fetchGstinDetails(clean, { forceRefresh: Boolean(options?.forceRefresh) });
        setVerifiedGstinProfile(res);

        if (res.success) {
          lastVerifiedGstinRef.current = clean;

          const officialLegal = (res.legalName || res.tradeName || '').trim();
          const resolvedTrade = (res.tradeName || officialLegal).trim();
          const resolvedPan = res.pan || validation.pan || extractPanFromGstin(clean) || '';

          // Complete structured address extraction:
          // Office Address <- addressLine1 + addressLine2 (bno + flno + bnm + st), falling back to fullAddress if empty
          const combinedOfficeAddr =
            [res.addressLine1, res.addressLine2].filter(Boolean).join(', ').trim() ||
            (res.fullAddress || '').trim();

          const resolvedArea = (res.area || res.locality || '').trim();
          const resolvedCity = (res.city || res.district || '').trim();
          const resolvedMainArea = (res.district || res.city || '').trim();
          const resolvedStateCode = (res.stateCode || clean.slice(0, 2)).padStart(2, '0');
          const resolvedStateName =
            GST_STATE_MAP[resolvedStateCode] || res.stateName || res.state || '';
          const resolvedPincode = (res.pincode || '').trim();

          // Check if resolvedArea exists in Area Master; otherwise offer 1-click "+ Add to Area Master"
          if (resolvedArea) {
            const existsInAreaMaster = areaSuggestions.some(
              (a) => a.toLowerCase() === resolvedArea.toLowerCase()
            );
            setSuggestedUnlistedArea(existsInAreaMaster ? null : resolvedArea);
          }

          updateFields((prev) => {
            const nextOfficialName = officialLegal || prev.name;
            const nextOffice = combinedOfficeAddr || prev.officeAddress;
            return {
              ...prev,
              name: nextOfficialName,
              legalName: officialLegal || prev.legalName,
              displayName: resolvedTrade || prev.displayName,
              panNo: resolvedPan || prev.panNo,
              gstStatus: res.gstStatus || prev.gstStatus,
              einvoiceEnabled:
                res.einvoiceEnabled !== undefined ? Boolean(res.einvoiceEnabled) : prev.einvoiceEnabled,
              gstType: res.taxpayerType
                ? res.taxpayerType.toLowerCase().includes('comp')
                  ? 'Composition'
                  : 'Regular'
                : prev.gstType,
              officeAddress: nextOffice,
              areaName: resolvedArea || prev.areaName,
              city: resolvedCity || prev.city,
              mainArea: resolvedMainArea || prev.mainArea,
              stateCode: resolvedStateCode || prev.stateCode,
              state: resolvedStateName || prev.state,
              pincode: resolvedPincode || prev.pincode,
              whatsappNo: prev.whatsappNo || (res.phone || '').trim(),
              marname:
                prev.marathiEnabled && !marnameManual && nextOfficialName
                  ? transliterateToMarathi(nextOfficialName)
                  : prev.marname,
              marAddress:
                prev.marathiEnabled && !marAddrManual && nextOffice
                  ? transliterateToMarathi(nextOffice)
                  : prev.marAddress,
            };
          });

          const isCancelledOrSuspended = /cancel|suspend/i.test(res.gstStatus || '');
          if (isCancelledOrSuspended) {
            setGstinBanner({
              text: `BLOCKED: GSTIN status is "${res.gstStatus}". Saving or onboarding this GSTIN is disabled until corrected or cleared.`,
              type: 'error',
            });
          } else {
            setGstinBanner({
              text:
                res.source === 'local_fallback'
                  ? res.warning || 'Local state + PAN extracted (GST API unavailable).'
                  : `Verified via ${
                      res.source === 'cache' ? 'GSTIN Cache (₹0)' : res.source?.toUpperCase()
                    } — Legal Name, Display Name & full address auto-filled.`,
              type: res.source === 'local_fallback' ? 'info' : 'success',
            });

            // Zero-mouse transition directly to WhatsApp / Contact No
            setTimeout(() => {
              whatsappInputRef.current?.focus();
              whatsappInputRef.current?.select();
            }, 60);
          }
        } else {
          setGstinBanner({
            text: res.errorMessage || 'GSTIN lookup failed.',
            type: 'error',
          });
        }
      } catch (err: any) {
        setGstinBanner({ text: formatUserError(err).message, type: 'error' });
      } finally {
        verifyingGstinRef.current = '';
        setIsVerifyingGstin(false);
      }
    },
    [canLookupGstin, fields.gstin, areaSuggestions, marnameManual, marAddrManual, updateFields]
  );

  const handleGstinInput = (raw: string) => {
    const clean = raw.toUpperCase().replace(/\s+/g, '');
    setGstinBanner(null);

    if (clean !== lastVerifiedGstinRef.current) {
      lastVerifiedGstinRef.current = '';
    }

    updateFields((prev) => {
      const next = { ...prev, gstin: clean };
      if (!clean) {
        next.gstStatus = 'UNREGISTERED';
        next.einvoiceEnabled = false;
      }
      if (clean.length >= 2) {
        const st = getStateFromGstin(clean);
        if (st) {
          next.stateCode = st.stateCode;
          next.state = st.state;
        }
      }
      if (clean.length >= 12) {
        const extracted = extractPanFromGstin(clean);
        if (extracted) next.panNo = extracted;
      }
      if (clean.length > 0 && next.gstType === 'Unregistered') {
        next.gstType = 'Regular';
      }
      return next;
    });

    if (autoTriggerTimerRef.current) {
      clearTimeout(autoTriggerTimerRef.current);
      autoTriggerTimerRef.current = null;
    }

    // Auto-trigger cleanly on typing the 15th valid character with debounce
    if (clean.length === 15) {
      const check = validateGstinDetailed(clean);
      if (check.valid) {
        if (canLookupGstin) {
          autoTriggerTimerRef.current = setTimeout(() => {
            handleVerifyGstin(clean);
          }, 250);
        }
      } else {
        setGstinBanner({
          text: check.reason || 'Invalid 15-character GSTIN checksum.',
          type: 'error',
        });
      }
    }
  };

  // Standalone Submit (used by + New Account modal)
  const handleStandaloneSave = async (e?: React.FormEvent) => {
    e?.preventDefault();
    if (isReadOnly || isSubmitting) return;
    setFormError(null);

    const parsedParty = partySchema.safeParse({
      name: fields.name,
      gstin: fields.gstin.trim() || null,
      credit_limit_paise: toPaise(fields.creditLimitRupees || '0'),
      credit_days: Math.max(0, Number(fields.creditDays) || 0),
    });

    if (!parsedParty.success) {
      setFormError(formatZodError(parsedParty.error));
      return;
    }

    if (isBlockedGstStatus) {
      setFormError(
        `Onboarding blocked: GSTIN status is "${fields.gstStatus}". Correct or clear the GSTIN before saving.`
      );
      return;
    }

    setIsSubmitting(true);
    try {
      const rawOpeningPaise = toPaise(fields.openingBalanceRupees || '0');
      const signedOpeningPaise =
        fields.openingBalanceType === 'CR' ? -Math.abs(rawOpeningPaise) : Math.abs(rawOpeningPaise);

      const resolvedPhone =
        fields.whatsappNo.trim() ||
        fields.contacts.owner?.contact?.trim() ||
        fields.contacts.contact_person?.contact?.trim() ||
        fields.contacts.accounts_person?.contact?.trim() ||
        '';
      const resolvedEmail =
        fields.contacts.accounts_person?.email?.trim() ||
        fields.contacts.contact_person?.email?.trim() ||
        fields.contacts.owner?.email?.trim() ||
        '';

      const resolvedAcCode = fields.acCode.trim() || generateNextPartyAcCode(existingParties);
      const cleanStation = fields.bookingStation.trim() || logisticsDetails?.booking_station || '';
      const fullAddressCombined = [
        fields.officeAddress.trim(),
        fields.areaName.trim(),
        fields.mainArea.trim(),
        fields.city.trim(),
        fields.state.trim(),
        fields.pincode.trim(),
      ]
        .filter(Boolean)
        .join(', ');

      const newPartyId = party?.id || generateUUID();
      const matchedArea = areasMaster.find(
        (a) => a.name.trim().toLowerCase() === fields.areaName.trim().toLowerCase()
      );
      const matchedRoute =
        ctxRoutes.find((r) => r.name.trim().toLowerCase() === fields.mainArea.trim().toLowerCase()) ||
        (matchedArea
          ? ctxRoutes.find((r) =>
              (r.area_ids || []).some((aid) => aid.toLowerCase() === matchedArea.id.toLowerCase())
            )
          : undefined);

      const savedParty: CachedParty = {
        ...(party || {}),
        id: newPartyId,
        store_id: storeId,
        code: party?.code || resolvedAcCode,
        ac_code: resolvedAcCode,
        short_code: fields.shortCode.trim() || undefined,
        name: fields.name.trim(),
        display_name: fields.displayName.trim() || fields.name.trim(),
        trade_name: fields.displayName.trim() || fields.name.trim(),
        legal_name: fields.legalName.trim() || fields.name.trim(),
        party_type: fields.accountType,
        account_type: fields.accountType,
        group_name: fields.groupName,
        category: fields.category,
        goods_or_service: fields.goodsOrService,
        grade: fields.grade,
        account_status: fields.accountStatus,
        is_blacklisted: fields.accountStatus === 'BLACKLISTED',
        marathi_enabled: fields.marathiEnabled,
        marname: fields.marathiEnabled ? fields.marname.trim() || undefined : undefined,
        mar_address: fields.marathiEnabled ? fields.marAddress.trim() || undefined : undefined,
        route_id: matchedRoute?.id || party?.route_id || undefined,
        area_id: matchedArea?.id || party?.area_id || undefined,
        main_area: fields.mainArea.trim() || undefined,
        district_name: fields.mainArea.trim() || undefined,
        area_name: fields.areaName.trim() || undefined,
        office_address: fields.officeAddress.trim() || undefined,
        address_line1: fields.officeAddress.trim() || undefined,
        residence_address: fields.residenceAddress.trim() || undefined,
        city: fields.city.trim() || undefined,
        state: fields.state.trim() || undefined,
        state_code: fields.stateCode.trim() || '27',
        pincode: fields.pincode.trim() || undefined,
        booking_station: cleanStation || undefined,
        billing_address: fullAddressCombined || fields.officeAddress.trim() || undefined,
        shipping_address:
          siteDetails.find((s) => s.is_default)?.address || fullAddressCombined || undefined,
        shipping_same_as_billing: siteDetails.length === 0,
        phone: resolvedPhone || undefined,
        whatsapp_no: fields.whatsappNo.trim() || resolvedPhone || undefined,
        email: resolvedEmail || undefined,
        contacts_json: fields.contacts,
        gst_type: fields.gstType,
        gstin: fields.gstin.trim().toUpperCase() || undefined,
        gst_status: fields.gstin.trim() ? fields.gstStatus || 'ACTIVE' : 'UNREGISTERED',
        einvoice_enabled: Boolean(fields.gstin.trim() && fields.einvoiceEnabled),
        logo_url: fields.logoUrl || undefined,
        pan_no: fields.panNo.trim().toUpperCase() || undefined,
        gid_no: fields.gidNo.trim() || undefined,
        fssai_no: fields.fssaiNo.trim() || undefined,
        firm_reg_no: fields.firmRegNo.trim() || undefined,
        tcs_applicable: fields.tcsApplicable,
        credit_limit_paise: Math.max(0, sanitizePaise(toPaise(fields.creditLimitRupees || '0'))),
        credit_days: Math.max(0, Math.trunc(sanitizeNumber(fields.creditDays, 0))),
        credit_limit_days: Math.max(0, Math.trunc(sanitizeNumber(fields.creditDays, 0))),
        followup_days: Math.max(0, Math.trunc(sanitizeNumber(fields.followupDays, 0))),
        opening_balance_paise: sanitizePaise(signedOpeningPaise),
        opening_balance_type: fields.openingBalanceType,
        current_balance_paise: sanitizePaise(party ? party.current_balance_paise : signedOpeningPaise),
        pricing_tier: fields.pricingTier,
        tips: fields.tips.trim() || undefined,
        bank_details: bankDetails,
        logistics_details: { ...(logisticsDetails || {}), booking_station: cleanStation },
        site_details: siteDetails,
        other_details: otherDetails,
        documents_meta: documentsMeta,
        vehicle_names: vehicleNames,
        promotional_prefs: promotionalPrefs,
        opening_bills: openingBills,
      };

      await addCachedParty(savedParty, storeId);
      queryClient.setQueryData<CachedParty[]>(['parties', storeId], (prev = []) => {
        const exists = prev.some((p) => p.id === savedParty.id);
        const next = exists
          ? prev.map((p) => (p.id === savedParty.id ? savedParty : p))
          : [...prev, savedParty];
        return [...next].sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: 'base' }));
      });
      void queryClient.invalidateQueries({ queryKey: ['ledger', storeId, savedParty.id] });

      onSaved?.(savedParty);
    } catch (err: any) {
      setFormError(formatUserError(err).message);
    } finally {
      setIsSubmitting(false);
    }
  };

  const content = (
    <div className="space-y-4">
      {formError && (
        <div className="bg-[#FEF2F2] border border-red-200 text-[#B91C1C] px-3.5 py-2.5 rounded-[6px] text-xs font-semibold flex items-center gap-2">
          <AlertCircle className="w-4 h-4 shrink-0" />
          <span>{formError}</span>
        </div>
      )}

      {/* SECTION 1: ACCOUNT CLASSIFICATION & CODES */}
      <div className="bg-white border border-[#E2E8F0] rounded-[6px] p-4">
        <div className="text-[11px] font-bold uppercase tracking-wider text-[#475569] mb-3">
          1. Account Classification &amp; Codes
        </div>
        <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 text-xs">
          <div>
            <label className="block text-[11px] font-semibold text-[#475569] mb-1">Account Type</label>
            <select
              value={fields.accountType}
              onChange={(e) => handleAccountTypeChange(e.target.value as 'CUSTOMER' | 'SUPPLIER' | 'BOTH')}
              className="w-full h-10 px-2.5 border border-[#E2E8F0] rounded-[6px] bg-white text-[15px] font-semibold text-[#0F172A] mas-focus-ring"
            >
              <option value="CUSTOMER">Customer</option>
              <option value="SUPPLIER">Supplier</option>
              <option value="BOTH">Both (Customer &amp; Supplier)</option>
            </select>
          </div>

          <div>
            <label className="block text-[11px] font-semibold text-[#475569] mb-1">Group Name</label>
            <select
              value={fields.groupName}
              onChange={(e) => updateFields({ groupName: e.target.value })}
              className="w-full h-10 px-2.5 border border-[#E2E8F0] rounded-[6px] bg-white text-[15px] font-semibold text-[#0F172A] mas-focus-ring"
            >
              <option value="Sundry Debtors">Sundry Debtors</option>
              <option value="Sundry Creditors">Sundry Creditors</option>
            </select>
          </div>

          <div>
            <label className="block text-[11px] font-semibold text-[#475569] mb-1">Category</label>
            <select
              value={fields.category}
              onChange={(e) => updateFields({ category: e.target.value })}
              className="w-full h-10 px-2.5 border border-[#E2E8F0] rounded-[6px] bg-white text-[15px] font-semibold text-[#0F172A] mas-focus-ring"
            >
              <option value="Retailer">Retailer</option>
              <option value="Wholesaler">Wholesaler</option>
              <option value="Distributor">Distributor</option>
            </select>
          </div>

          <div>
            <label className="block text-[11px] font-semibold text-[#475569] mb-1">Goods / Service</label>
            <select
              value={fields.goodsOrService}
              onChange={(e) => updateFields({ goodsOrService: e.target.value as 'GOODS' | 'SERVICE' | 'BOTH' })}
              className="w-full h-10 px-2.5 border border-[#E2E8F0] rounded-[6px] bg-white text-[15px] font-semibold text-[#0F172A] mas-focus-ring"
            >
              <option value="GOODS">Goods</option>
              <option value="SERVICE">Service</option>
              <option value="BOTH">Goods &amp; Service</option>
            </select>
          </div>

          <div>
            <label className="block text-[11px] font-semibold text-[#475569] mb-1">A/C Code (Auto)</label>
            <input
              type="text"
              value={fields.acCode}
              onChange={(e) => updateFields({ acCode: e.target.value })}
              placeholder="2515"
              className="w-full h-10 px-2.5 border border-[#E2E8F0] rounded-[6px] font-mono text-[15px] font-bold text-[#1D4ED8] bg-[#EFF6FF]/40 mas-focus-ring"
            />
          </div>

          <div>
            <label className="block text-[11px] font-semibold text-[#475569] mb-1">Short Code</label>
            <input
              type="text"
              value={fields.shortCode}
              onChange={(e) => updateFields({ shortCode: e.target.value.toUpperCase() })}
              placeholder="e.g. VIKAS"
              className="w-full h-10 px-2.5 border border-[#E2E8F0] rounded-[6px] font-mono text-[15px] text-[#0F172A] mas-focus-ring"
            />
          </div>

          <div>
            <label className="block text-[11px] font-semibold text-[#475569] mb-1">Grade</label>
            <select
              value={fields.grade}
              onChange={(e) => updateFields({ grade: e.target.value })}
              className="w-full h-10 px-2.5 border border-[#E2E8F0] rounded-[6px] bg-white text-[15px] font-semibold text-[#0F172A] mas-focus-ring"
            >
              <option value="0">0 (Default)</option>
              <option value="A">A (Prime)</option>
              <option value="B">B (Standard)</option>
              <option value="C">C (Watchlist)</option>
            </select>
          </div>

          <div>
            <label className="block text-[11px] font-semibold text-[#475569] mb-1">Status</label>
            <select
              value={fields.accountStatus}
              onChange={(e) =>
                updateFields({ accountStatus: e.target.value as 'OPEN' | 'CLOSE' | 'BLACKLISTED' })
              }
              className={`w-full h-10 px-2.5 border rounded-[6px] text-[15px] font-bold mas-focus-ring ${
                fields.accountStatus === 'BLACKLISTED'
                  ? 'bg-red-50 border-red-300 text-red-800'
                  : fields.accountStatus === 'CLOSE'
                  ? 'bg-slate-100 border-[#E2E8F0] text-[#475569]'
                  : 'bg-emerald-50 border-emerald-200 text-emerald-800'
              }`}
            >
              <option value="OPEN">OPEN</option>
              <option value="CLOSE">CLOSE</option>
              <option value="BLACKLISTED">BLACKLISTED</option>
            </select>
          </div>
        </div>
      </div>

      {/* SECTION 2: NAMES, MARATHI TOGGLE & LOGO */}
      <div className="bg-white border border-[#E2E8F0] rounded-[6px] p-4 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="text-[11px] font-bold uppercase tracking-wider text-[#475569]">
            2. Names, Marathi Toggle &amp; Logo
          </div>
          <div className="flex items-center space-x-2">
            <span className="text-[11px] text-[#64748B] italic">
              Internal lookup only (never printed on PDFs)
            </span>
            <button
              type="button"
              onClick={handleToggleMarathi}
              className={`h-8 px-3 rounded-[6px] text-[11px] font-semibold border transition-colors cursor-pointer ${
                fields.marathiEnabled
                  ? 'bg-orange-600 text-white border-orange-700'
                  : 'bg-[#F8FAFC] text-[#475569] border-[#E2E8F0] hover:bg-[#F1F5F9]'
              }`}
            >
              Marathi Auto-Transliteration: {fields.marathiEnabled ? 'ON' : 'OFF'}
            </button>
          </div>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-3 gap-3 text-xs">
          <div>
            <label className="block text-[11px] font-semibold text-[#475569] mb-1">
              Official Ledger Name <span className="text-red-500">*</span>
            </label>
            <input
              type="text"
              value={fields.name}
              onChange={(e) => handleNameChange(e.target.value)}
              placeholder="e.g. Shree Ganesh Electricals"
              className="w-full h-10 px-3 border border-[#E2E8F0] rounded-[6px] text-[15px] font-semibold text-[#0F172A] mas-focus-ring"
            />
          </div>
          <div>
            <label className="block text-[11px] font-semibold text-[#475569] mb-1">Display / Trade Name</label>
            <input
              type="text"
              value={fields.displayName}
              onChange={(e) => updateFields({ displayName: e.target.value })}
              placeholder="Short billing display name"
              className="w-full h-10 px-3 border border-[#E2E8F0] rounded-[6px] text-[15px] font-medium text-[#0F172A] mas-focus-ring"
            />
          </div>
          <div>
            <label className="block text-[11px] font-semibold text-[#475569] mb-1">Legal Entity Name</label>
            <input
              type="text"
              value={fields.legalName}
              onChange={(e) => updateFields({ legalName: e.target.value })}
              placeholder="Registered GST legal name"
              className="w-full h-10 px-3 border border-[#E2E8F0] rounded-[6px] text-[15px] text-[#0F172A] mas-focus-ring"
            />
          </div>
        </div>

        {fields.marathiEnabled && (
          <div className="grid grid-cols-1 md:grid-cols-2 gap-3 bg-orange-50/50 border border-orange-200 rounded-[6px] p-3 text-xs">
            <div>
              <div className="flex items-center justify-between mb-1">
                <label className="text-[11px] font-semibold text-orange-900">
                  Marname (मराठी नाव — Internal Search Only)
                </label>
                <button
                  type="button"
                  onClick={() => {
                    setMarnameManual(false);
                    updateFields({ marname: transliterateToMarathi(fields.name) });
                  }}
                  className="text-[11px] font-semibold text-orange-700 hover:underline flex items-center space-x-1 cursor-pointer"
                >
                  <Sparkles className="w-3 h-3" />
                  <span>Auto-Fill</span>
                </button>
              </div>
              <input
                type="text"
                value={fields.marname}
                onChange={(e) => {
                  setMarnameManual(true);
                  updateFields({ marname: e.target.value });
                }}
                placeholder="मराठी नाव"
                className="w-full h-10 px-3 bg-white border border-orange-300 rounded-[6px] text-[15px] text-[#0F172A] mas-focus-ring"
              />
            </div>
            <div>
              <div className="flex items-center justify-between mb-1">
                <label className="text-[11px] font-semibold text-orange-900">Mar Address (मराठी पत्ता)</label>
                <button
                  type="button"
                  onClick={() => {
                    setMarAddrManual(false);
                    updateFields({ marAddress: transliterateToMarathi(fields.officeAddress) });
                  }}
                  className="text-[11px] font-semibold text-orange-700 hover:underline flex items-center space-x-1 cursor-pointer"
                >
                  <Sparkles className="w-3 h-3" />
                  <span>Auto-Fill</span>
                </button>
              </div>
              <input
                type="text"
                value={fields.marAddress}
                onChange={(e) => {
                  setMarAddrManual(true);
                  updateFields({ marAddress: e.target.value });
                }}
                placeholder="मराठी पत्ता"
                className="w-full h-10 px-3 bg-white border border-orange-300 rounded-[6px] text-[15px] text-[#0F172A] mas-focus-ring"
              />
            </div>
          </div>
        )}

        {/* 160x160 WebP Logo Upload (< 40 KB) */}
        <div
          onDragOver={(e) => e.preventDefault()}
          onDrop={(e) => {
            e.preventDefault();
            const dropped = e.dataTransfer.files?.[0];
            if (dropped) handleLogoFilePicked(dropped);
          }}
          className="border border-dashed border-[#CBD5E1] hover:border-[#2563EB] bg-[#F8FAFC] rounded-[6px] p-3 flex flex-wrap items-center justify-between gap-3"
        >
          <div className="flex items-center gap-3">
            <PartyLogoAvatar name={fields.displayName || fields.name} logoUrl={fields.logoUrl} sizePx={56} />
            <div>
              <div className="text-xs font-semibold text-[#0F172A]">
                Party Logo (160&times;160px WebP &lt; 40 KB)
              </div>
              <div className="text-[11px] text-[#64748B]">
                {fields.logoUrl
                  ? `Ready${logoBytes > 0 ? ` (${(logoBytes / 1024).toFixed(1)} KB WebP)` : ''} — shown on Billing Cards & Profiles`
                  : 'Drag & drop or upload PNG / JPG / WebP. Auto-compressed in-browser.'}
              </div>
              {logoError && <div className="text-[11px] font-semibold text-[#DC2626] mt-0.5">{logoError}</div>}
            </div>
          </div>
          <div className="flex items-center gap-2">
            <input
              ref={logoFileInputRef}
              type="file"
              accept="image/png,image/jpeg,image/webp"
              className="hidden"
              onChange={(e) => {
                const f = e.target.files?.[0];
                if (f) handleLogoFilePicked(f);
                e.target.value = '';
              }}
            />
            <button
              type="button"
              disabled={isCompressingLogo}
              onClick={() => logoFileInputRef.current?.click()}
              className="h-10 px-3 bg-white hover:bg-[#EFF6FF] border border-[#E2E8F0] hover:border-[#2563EB] text-[#2563EB] rounded-[6px] text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
            >
              {isCompressingLogo ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Upload className="w-3.5 h-3.5" />}
              <span>{fields.logoUrl ? 'Replace Logo' : 'Upload Logo'}</span>
            </button>
            {fields.logoUrl && (
              <button
                type="button"
                onClick={() => {
                  updateFields({ logoUrl: '' });
                  setLogoBytes(0);
                  setLogoError(null);
                }}
                className="h-10 px-3 bg-[#FEF2F2] hover:bg-red-100 border border-red-200 text-[#DC2626] rounded-[6px] text-xs font-semibold cursor-pointer"
              >
                Remove
              </button>
            )}
          </div>
        </div>
      </div>

      {/* SECTION 3: STATUTORY & GSTIN AUTO-FILL */}
      <div className="bg-white border border-[#E2E8F0] rounded-[6px] p-4 space-y-3 text-xs">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="text-[11px] font-bold uppercase tracking-wider text-[#475569]">
            3. Statutory &amp; GSTIN Auto-Fill
          </div>
          <span className="text-[11px] text-[#64748B]">
            Auto-verifies on 15th character or Enter &bull; Jumps to WhatsApp #
          </span>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-12 gap-3 items-end">
          <div className="md:col-span-2">
            <label className="block text-[11px] font-semibold text-[#475569] mb-1">GST Type</label>
            <select
              value={fields.gstType}
              onChange={(e) => updateFields({ gstType: e.target.value })}
              className="w-full h-10 px-2.5 border border-[#E2E8F0] rounded-[6px] bg-white text-[15px] font-semibold text-[#0F172A] mas-focus-ring"
            >
              <option value="Regular">Regular</option>
              <option value="Composition">Composition</option>
              <option value="Unregistered">Unregistered</option>
            </select>
          </div>

          <div className="md:col-span-5">
            <label className="block text-[11px] font-semibold text-[#475569] mb-1">GSTIN No</label>
            <div className="flex space-x-1.5">
              <input
                ref={gstinInputRef}
                type="text"
                maxLength={15}
                value={fields.gstin}
                onChange={(e) => handleGstinInput(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && fields.gstin.trim().length === 15) {
                    e.preventDefault();
                    handleVerifyGstin(fields.gstin);
                  }
                }}
                placeholder="15-char GSTIN (Auto-Verifies)"
                className="flex-1 h-10 px-2.5 border border-[#E2E8F0] rounded-[6px] font-mono text-[15px] uppercase font-semibold text-[#0F172A] mas-focus-ring"
              />
              <button
                type="button"
                disabled={isVerifyingGstin || !canLookupGstin}
                onClick={() => handleVerifyGstin(fields.gstin)}
                title={canLookupGstin ? 'Verify GSTIN & auto-fill party details' : 'GSTIN Auto-Fill disabled by Plan Entitlement'}
                className="h-10 px-3 bg-[#2563EB] hover:bg-[#1D4ED8] text-white rounded-[6px] font-semibold text-xs inline-flex items-center space-x-1.5 cursor-pointer disabled:opacity-60 shrink-0"
              >
                {isVerifyingGstin ? (
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                ) : (
                  <ShieldCheck className="w-3.5 h-3.5" />
                )}
                <span>Verify &amp; Auto-Fill</span>
              </button>
              <button
                type="button"
                onClick={() => setShowGstViewModal(true)}
                disabled={!fields.gstin.trim()}
                className="h-10 px-2.5 bg-white hover:bg-[#F1F5F9] border border-[#E2E8F0] text-[#0F172A] rounded-[6px] font-semibold text-xs inline-flex items-center space-x-1 cursor-pointer disabled:opacity-40 shrink-0"
                title="View GST Registration Profile"
              >
                <Eye className="w-3.5 h-3.5" />
                <span>View</span>
              </button>
            </div>
          </div>

          <div className="md:col-span-2">
            <label className="block text-[11px] font-semibold text-[#475569] mb-1">PAN No (Auto)</label>
            <input
              type="text"
              maxLength={10}
              value={fields.panNo}
              onChange={(e) => updateFields({ panNo: e.target.value.toUpperCase() })}
              placeholder="AAAAA0000A"
              className="w-full h-10 px-2.5 border border-[#E2E8F0] rounded-[6px] font-mono text-[15px] uppercase text-[#0F172A] mas-focus-ring"
            />
          </div>

          <div className="md:col-span-3">
            <label className="block text-[11px] font-semibold text-[#475569] mb-1">TCS %</label>
            <select
              value={fields.tcsApplicable}
              onChange={(e) => updateFields({ tcsApplicable: e.target.value })}
              className="w-full h-10 px-2.5 border border-[#E2E8F0] rounded-[6px] bg-white text-[15px] text-[#0F172A] mas-focus-ring"
            >
              <option value="No">No</option>
              <option value="Yes - 0.1% (206C(1H))">Yes - 0.1% (206C(1H))</option>
              <option value="Yes - 1% (Scrap)">Yes - 1% (Scrap)</option>
            </select>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {fields.gstin.trim() && (
            <span
              className={`px-2.5 py-0.5 rounded-full text-[11px] font-bold border ${
                isBlockedGstStatus
                  ? 'bg-[#FEF2F2] border-red-300 text-[#DC2626]'
                  : /active/i.test(fields.gstStatus || '')
                  ? 'bg-[#ECFDF5] border-emerald-300 text-[#059669]'
                  : 'bg-[#FFFBEB] border-amber-300 text-[#D97706]'
              }`}
            >
              GST Status: {fields.gstStatus || 'UNVERIFIED'}
            </span>
          )}
          <label className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-[6px] border border-[#E2E8F0] bg-[#F8FAFC] text-[11px] font-semibold text-[#334155] cursor-pointer">
            <input
              type="checkbox"
              checked={fields.einvoiceEnabled}
              onChange={(e) => updateFields({ einvoiceEnabled: e.target.checked })}
              className="w-3.5 h-3.5 text-[#2563EB] rounded cursor-pointer"
            />
            <span>E-Invoice Enabled</span>
          </label>
        </div>

        {isBlockedGstStatus && (
          <div className="px-3.5 py-2.5 rounded-[6px] border-2 border-red-300 bg-[#FEF2F2] text-[#DC2626] text-xs font-bold flex items-center gap-2">
            <AlertCircle className="w-4 h-4 shrink-0" />
            <span>
              CRITICAL GSTIN BLOCK: Taxpayer status is &ldquo;{fields.gstStatus}&rdquo;. Saving or onboarding is blocked until a valid active GSTIN is provided or GSTIN is cleared.
            </span>
          </div>
        )}

        {gstinBanner && !isBlockedGstStatus && (
          <div
            className={`px-3 py-2 rounded-[6px] border text-xs font-semibold flex items-center gap-2 ${
              gstinBanner.type === 'error'
                ? 'bg-[#FEF2F2] border-red-200 text-[#DC2626]'
                : gstinBanner.type === 'info'
                ? 'bg-[#FFFBEB] border-amber-200 text-[#D97706]'
                : 'bg-[#ECFDF5] border-emerald-200 text-[#059669]'
            }`}
          >
            {gstinBanner.type === 'success' && <CheckCircle2 className="w-4 h-4 shrink-0" />}
            {gstinBanner.type === 'error' && <AlertCircle className="w-4 h-4 shrink-0" />}
            <span>{gstinBanner.text}</span>
          </div>
        )}

        <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
          <div>
            <label className="block text-[11px] font-semibold text-[#475569] mb-1">FSSAI No</label>
            <input
              type="text"
              value={fields.fssaiNo}
              onChange={(e) => updateFields({ fssaiNo: e.target.value })}
              className="w-full h-10 px-2.5 border border-[#E2E8F0] rounded-[6px] font-mono text-[15px] text-[#0F172A] mas-focus-ring"
            />
          </div>
          <div>
            <label className="block text-[11px] font-semibold text-[#475569] mb-1">GID No</label>
            <input
              type="text"
              value={fields.gidNo}
              onChange={(e) => updateFields({ gidNo: e.target.value })}
              className="w-full h-10 px-2.5 border border-[#E2E8F0] rounded-[6px] font-mono text-[15px] text-[#0F172A] mas-focus-ring"
            />
          </div>
          <div>
            <label className="block text-[11px] font-semibold text-[#475569] mb-1">Firm Reg. No</label>
            <input
              type="text"
              value={fields.firmRegNo}
              onChange={(e) => updateFields({ firmRegNo: e.target.value })}
              className="w-full h-10 px-2.5 border border-[#E2E8F0] rounded-[6px] font-mono text-[15px] text-[#0F172A] mas-focus-ring"
            />
          </div>
        </div>
      </div>

      {/* SECTION 4: AREA & LOGISTICS ADDRESSES */}
      <div className="bg-white border border-[#E2E8F0] rounded-[6px] p-4 space-y-3 text-xs">
        <div className="text-[11px] font-bold uppercase tracking-wider text-[#475569]">
          4. Area &amp; Logistics Addresses
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
          <div>
            <label className="block text-[11px] font-semibold text-[#475569] mb-1">Main Area (Route / District)</label>
            <input
              type="text"
              list="mas-main-areas-shared"
              value={fields.mainArea}
              onChange={(e) => updateFields({ mainArea: e.target.value })}
              placeholder="e.g. Pune Central / MIDC"
              className="w-full h-10 px-2.5 border border-[#E2E8F0] rounded-[6px] text-[15px] font-medium text-[#0F172A] mas-focus-ring"
            />
            <datalist id="mas-main-areas-shared">
              {mainAreaSuggestions.map((m) => (
                <option key={m} value={m} />
              ))}
            </datalist>
          </div>

          <div>
            <label className="block text-[11px] font-semibold text-[#475569] mb-1">Area Name (Locality / Market)</label>
            <input
              type="text"
              list="mas-sub-areas-shared"
              value={fields.areaName}
              onChange={(e) => {
                const v = e.target.value;
                updateFields({ areaName: v });
                const matched = areaSuggestions.some((a) => a.toLowerCase() === v.trim().toLowerCase());
                setSuggestedUnlistedArea(v.trim().length >= 2 && !matched ? v.trim() : null);
              }}
              placeholder="e.g. Raviwar Peth / Kondhwa"
              className="w-full h-10 px-2.5 border border-[#E2E8F0] rounded-[6px] text-[15px] font-medium text-[#0F172A] mas-focus-ring"
            />
            <datalist id="mas-sub-areas-shared">
              {areaSuggestions.map((a) => (
                <option key={a} value={a} />
              ))}
            </datalist>
            {suggestedUnlistedArea && (
              <button
                type="button"
                disabled={isAddingArea}
                onClick={handleQuickAddAreaToMaster}
                className="mt-1.5 inline-flex items-center space-x-1 px-2.5 py-1 rounded-[6px] bg-emerald-50 hover:bg-emerald-100 text-emerald-800 border border-emerald-200 text-[11px] font-semibold transition-colors cursor-pointer disabled:opacity-50"
              >
                {isAddingArea ? (
                  <Loader2 className="w-3 h-3 animate-spin" />
                ) : (
                  <Plus className="w-3 h-3" />
                )}
                <span>+ Add &ldquo;{suggestedUnlistedArea}&rdquo; to Area Master</span>
              </button>
            )}
          </div>

          <div>
            <label className="block text-[11px] font-semibold text-[#475569] mb-1">Booking Station (LR Hub)</label>
            <input
              type="text"
              value={fields.bookingStation}
              onChange={(e) => {
                updateFields({ bookingStation: e.target.value });
                onBookingStationSync?.(e.target.value);
              }}
              placeholder="e.g. Satara Transport Hub"
              className="w-full h-10 px-2.5 border border-[#E2E8F0] rounded-[6px] text-[15px] text-[#0F172A] mas-focus-ring"
            />
          </div>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
          <div>
            <label className="block text-[11px] font-semibold text-[#475569] mb-1">Office Address</label>
            <input
              type="text"
              value={fields.officeAddress}
              onChange={(e) => handleOfficeAddressChange(e.target.value)}
              placeholder="Shop / Gala / Building / Street / Landmark"
              className="w-full h-10 px-2.5 border border-[#E2E8F0] rounded-[6px] text-[15px] text-[#0F172A] mas-focus-ring"
            />
          </div>
          <div>
            <label className="block text-[11px] font-semibold text-[#475569] mb-1">Residence Address</label>
            <input
              type="text"
              value={fields.residenceAddress}
              onChange={(e) => updateFields({ residenceAddress: e.target.value })}
              placeholder="Optional proprietor residence address"
              className="w-full h-10 px-2.5 border border-[#E2E8F0] rounded-[6px] text-[15px] text-[#0F172A] mas-focus-ring"
            />
          </div>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
          <div>
            <label className="block text-[11px] font-semibold text-[#475569] mb-1">City</label>
            <input
              type="text"
              value={fields.city}
              onChange={(e) => updateFields({ city: e.target.value })}
              placeholder="e.g. Pune"
              className="w-full h-10 px-2.5 border border-[#E2E8F0] rounded-[6px] text-[15px] text-[#0F172A] mas-focus-ring"
            />
          </div>
          <div>
            <label className="block text-[11px] font-semibold text-[#475569] mb-1">State &amp; Code</label>
            <select
              value={fields.stateCode}
              onChange={(e) => {
                const code = e.target.value;
                updateFields({ stateCode: code, state: GST_STATE_MAP[code] || '' });
              }}
              className="w-full h-10 px-2.5 border border-[#E2E8F0] rounded-[6px] bg-white text-[15px] font-medium text-[#0F172A] mas-focus-ring"
            >
              {Object.entries(GST_STATE_MAP).map(([code, stName]) => (
                <option key={code} value={code}>
                  {code} — {stName}
                </option>
              ))}
            </select>
          </div>
          <div>
            <label className="block text-[11px] font-semibold text-[#475569] mb-1">Pincode</label>
            <input
              type="text"
              maxLength={6}
              value={fields.pincode}
              onChange={(e) => updateFields({ pincode: e.target.value.replace(/[^0-9]/g, '') })}
              placeholder="411002"
              className="w-full h-10 px-2.5 border border-[#E2E8F0] rounded-[6px] font-mono text-[15px] tabular-nums text-[#0F172A] mas-focus-ring"
            />
          </div>
        </div>
      </div>

      {/* SECTION 5: MULTI-CONTACT TRIPLETS */}
      <div className="bg-white border border-[#E2E8F0] rounded-[6px] p-4 space-y-3 text-xs">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="text-[11px] font-bold uppercase tracking-wider text-[#475569]">
            5. Multi-Contact Triplets &amp; WhatsApp
          </div>
          <div className="flex items-center space-x-2">
            <label className="text-[11px] font-semibold text-[#047857]">WhatsApp / Contact No:</label>
            <input
              ref={whatsappInputRef}
              type="text"
              value={fields.whatsappNo}
              onChange={(e) => updateFields({ whatsappNo: e.target.value })}
              placeholder="10-digit WhatsApp No"
              className="w-48 h-10 px-3 border border-emerald-300 bg-emerald-50/40 rounded-[6px] font-mono text-[15px] font-semibold text-[#0F172A] mas-focus-ring"
            />
          </div>
        </div>

        <div className="space-y-2">
          {(
            [
              { key: 'owner', label: 'Owner' },
              { key: 'contact_person', label: 'Contact Person' },
              { key: 'accounts_person', label: 'Accounts Person' },
            ] as const
          ).map((roleRow) => {
            const person = fields.contacts[roleRow.key] || { name: '', contact: '', email: '' };
            return (
              <div key={roleRow.key} className="grid grid-cols-1 sm:grid-cols-12 gap-2 items-center">
                <div className="sm:col-span-2 font-semibold text-[#475569] text-xs">{roleRow.label}</div>
                <div className="sm:col-span-4">
                  <input
                    type="text"
                    placeholder={`${roleRow.label} Name`}
                    value={person.name}
                    onChange={(e) =>
                      updateFields((prev) => ({
                        ...prev,
                        contacts: {
                          ...prev.contacts,
                          [roleRow.key]: { ...person, name: e.target.value },
                        },
                      }))
                    }
                    className="w-full h-10 px-2.5 border border-[#E2E8F0] rounded-[6px] text-[15px] text-[#0F172A] mas-focus-ring"
                  />
                </div>
                <div className="sm:col-span-3">
                  <input
                    type="text"
                    placeholder="Phone No"
                    value={person.contact}
                    onChange={(e) =>
                      updateFields((prev) => ({
                        ...prev,
                        contacts: {
                          ...prev.contacts,
                          [roleRow.key]: { ...person, contact: e.target.value },
                        },
                      }))
                    }
                    className="w-full h-10 px-2.5 border border-[#E2E8F0] rounded-[6px] font-mono text-[15px] text-[#0F172A] mas-focus-ring"
                  />
                </div>
                <div className="sm:col-span-3">
                  <input
                    type="email"
                    placeholder="Email ID"
                    value={person.email}
                    onChange={(e) =>
                      updateFields((prev) => ({
                        ...prev,
                        contacts: {
                          ...prev.contacts,
                          [roleRow.key]: { ...person, email: e.target.value },
                        },
                      }))
                    }
                    className="w-full h-10 px-2.5 border border-[#E2E8F0] rounded-[6px] text-[15px] text-[#0F172A] mas-focus-ring"
                  />
                </div>
              </div>
            );
          })}
        </div>
      </div>

      {/* SECTION 6: CREDIT, FOLLOW-UP & OPENING BALANCE */}
      <div className="bg-white border border-[#E2E8F0] rounded-[6px] p-4 space-y-3 text-xs">
        <div className="text-[11px] font-bold uppercase tracking-wider text-[#475569]">
          6. Credit, Follow-Up &amp; Opening Balance
        </div>
        <div className="grid grid-cols-2 sm:grid-cols-6 gap-3">
          <div>
            <label className="block text-[11px] font-semibold text-[#475569] mb-1">Credit Limit (₹)</label>
            <input
              type="number"
              min="0"
              step="any"
              value={fields.creditLimitRupees}
              onChange={(e) => updateFields({ creditLimitRupees: e.target.value })}
              className="w-full h-10 px-2.5 border border-[#E2E8F0] rounded-[6px] font-mono text-[15px] font-semibold text-right tabular-nums text-[#0F172A] mas-focus-ring"
            />
          </div>
          <div>
            <label className="block text-[11px] font-semibold text-[#475569] mb-1">Credit Days</label>
            <input
              type="number"
              min="0"
              value={fields.creditDays}
              onChange={(e) => updateFields({ creditDays: parseInt(e.target.value, 10) || 0 })}
              className="w-full h-10 px-2.5 border border-[#E2E8F0] rounded-[6px] font-mono text-[15px] text-right tabular-nums text-[#0F172A] mas-focus-ring"
            />
          </div>
          <div>
            <label className="block text-[11px] font-semibold text-[#475569] mb-1">Follow-Up Days</label>
            <input
              type="number"
              min="0"
              value={fields.followupDays}
              onChange={(e) => updateFields({ followupDays: parseInt(e.target.value, 10) || 0 })}
              className="w-full h-10 px-2.5 border border-[#E2E8F0] rounded-[6px] font-mono text-[15px] text-right tabular-nums text-[#0F172A] mas-focus-ring"
            />
          </div>
          <div className="col-span-2">
            <label className="block text-[11px] font-semibold text-[#475569] mb-1">
              Opening Balance (₹) &amp; Dr/Cr
              {openingBills.length > 0 && <span className="ml-1 text-[#2563EB]">(Auto-summed)</span>}
            </label>
            <div className="flex space-x-1">
              <input
                type="number"
                min="0"
                step="any"
                readOnly={openingBills.length > 0}
                value={fields.openingBalanceRupees}
                onChange={(e) => updateFields({ openingBalanceRupees: e.target.value })}
                className={`flex-1 h-10 px-2.5 border border-[#E2E8F0] rounded-[6px] font-mono text-[15px] font-semibold text-right tabular-nums mas-focus-ring ${
                  openingBills.length > 0 ? 'bg-[#EFF6FF] text-[#1D4ED8]' : 'bg-white text-[#0F172A]'
                }`}
              />
              <select
                value={fields.openingBalanceType}
                disabled={openingBills.length > 0}
                onChange={(e) => updateFields({ openingBalanceType: e.target.value as 'DR' | 'CR' })}
                className="w-16 h-10 px-2 border border-[#E2E8F0] rounded-[6px] bg-white text-[15px] font-semibold text-[#0F172A] mas-focus-ring"
              >
                <option value="DR">Dr</option>
                <option value="CR">Cr</option>
              </select>
            </div>
          </div>
          <div>
            <label className="block text-[11px] font-semibold text-[#475569] mb-1">Rate Tier</label>
            <select
              value={fields.pricingTier}
              onChange={(e) => updateFields({ pricingTier: e.target.value as any })}
              className="w-full h-10 px-2.5 border border-[#E2E8F0] rounded-[6px] bg-white text-[15px] font-semibold text-[#0F172A] mas-focus-ring"
            >
              <option value="RETAILER">Retailer</option>
              <option value="WHOLESALER">Wholesaler</option>
              <option value="SEMI_WHOLESALER">Semi-Wholesaler</option>
              <option value="SUPER_STOCKIST">Super Stockist</option>
              <option value="SPECIAL">Special</option>
            </select>
          </div>
        </div>

        <div>
          <label className="block text-[11px] font-semibold text-[#475569] mb-1">
            Tips / Internal Operator Remarks
          </label>
          <textarea
            rows={2}
            value={fields.tips}
            onChange={(e) => updateFields({ tips: e.target.value })}
            placeholder="Internal remarks: e.g. Always collect cheque on Saturday, calls before 2 PM..."
            className="w-full p-2.5 border border-[#E2E8F0] rounded-[6px] text-[15px] text-[#0F172A] mas-focus-ring"
          />
        </div>
      </div>

      {/* GST PROFILE VIEW MODAL */}
      {showGstViewModal && (
        <div className="fixed inset-0 z-[70] bg-slate-900/60 flex items-center justify-center p-4">
          <div className="bg-white rounded-[6px] border border-[#E2E8F0] shadow-2xl max-w-lg w-full overflow-hidden text-xs">
            <div className="bg-white border-b border-[#E2E8F0] px-4 py-3 flex items-center justify-between">
              <div className="flex items-center space-x-2">
                <ShieldCheck className="w-4 h-4 text-[#059669]" />
                <span className="font-semibold text-sm text-[#0F172A]">GST Registration Profile</span>
              </div>
              <button type="button" onClick={() => setShowGstViewModal(false)} className="text-[#475569] hover:text-[#0F172A]">
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="p-4 space-y-2.5">
              <div className="grid grid-cols-2 gap-2 bg-[#F8FAFC] p-3 rounded-[6px] border border-[#E2E8F0]">
                <div>
                  <span className="text-[#475569] block text-[10px] uppercase">GSTIN</span>
                  <strong className="font-mono text-[#0F172A]">{fields.gstin || '—'}</strong>
                </div>
                <div>
                  <span className="text-[#475569] block text-[10px] uppercase">Status</span>
                  <strong className={isBlockedGstStatus ? 'text-red-700' : 'text-emerald-700'}>
                    {verifiedGstinProfile?.gstStatus || fields.gstStatus}
                  </strong>
                </div>
                <div>
                  <span className="text-[#475569] block text-[10px] uppercase">Legal Name</span>
                  <strong>{verifiedGstinProfile?.legalName || fields.legalName || fields.name || '—'}</strong>
                </div>
                <div>
                  <span className="text-[#475569] block text-[10px] uppercase">Trade Name</span>
                  <strong>{verifiedGstinProfile?.tradeName || fields.displayName || '—'}</strong>
                </div>
                <div>
                  <span className="text-[#475569] block text-[10px] uppercase">PAN</span>
                  <strong className="font-mono">{verifiedGstinProfile?.pan || fields.panNo || '—'}</strong>
                </div>
                <div>
                  <span className="text-[#475569] block text-[10px] uppercase">Taxpayer Type</span>
                  <strong>{verifiedGstinProfile?.taxpayerType || fields.gstType || '—'}</strong>
                </div>
              </div>
              <div>
                <span className="text-[#475569] block text-[10px] uppercase mb-0.5">Registered Address (English)</span>
                <div className="p-2.5 bg-[#F8FAFC] border border-[#E2E8F0] rounded-[6px]">
                  {verifiedGstinProfile?.fullAddress ||
                    [fields.officeAddress, fields.areaName, fields.city, fields.state].filter(Boolean).join(', ') ||
                    '—'}
                </div>
              </div>
              <div className="flex justify-end pt-2">
                <button
                  type="button"
                  onClick={() => setShowGstViewModal(false)}
                  className="h-10 px-4 bg-[#2563EB] hover:bg-[#1D4ED8] text-white rounded-[6px] font-semibold"
                >
                  Close
                </button>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );

  if (!showFooter) {
    return content;
  }

  return (
    <form onSubmit={handleStandaloneSave} className="flex flex-col flex-1 min-h-0">
      <div className="flex-1 overflow-y-auto p-4 sm:p-5 bg-[#F8FAFC]">{content}</div>
      <div className="bg-white border-t border-[#E2E8F0] px-4 sm:px-5 py-3 flex items-center justify-between shrink-0">
        <span className="text-xs text-[#475569]">
          All 6 sections saved atomically to Master Ledger
        </span>
        <div className="flex items-center gap-2">
          {onCancel && (
            <button
              type="button"
              onClick={onCancel}
              className="h-10 px-4 rounded-[6px] border border-[#E2E8F0] bg-white hover:bg-[#F1F5F9] text-[#0F172A] font-semibold text-xs cursor-pointer"
            >
              Cancel (Esc)
            </button>
          )}
          <button
            type="submit"
            disabled={isSubmitting || isBlockedGstStatus || isReadOnly}
            className="h-10 px-5 rounded-[6px] bg-[#2563EB] hover:bg-[#1D4ED8] text-white font-semibold text-xs inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
          >
            {isSubmitting ? <Loader2 className="w-4 h-4 animate-spin" /> : <Save className="w-4 h-4" />}
            <span>{isSubmitting ? 'Saving...' : submitButtonLabel || 'Save Account'}</span>
          </button>
        </div>
      </div>
    </form>
  );
}
