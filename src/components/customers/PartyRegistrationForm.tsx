'use client';

import React, { useState, useEffect, useMemo, useRef, useCallback } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { resolveGstinPartyNames, stripPartyCodePrefix } from '@/lib/party-name';
import {
  ShieldCheck,
  Eye,
  Loader2,
  AlertCircle,
  CheckCircle2,
  Sparkles,
  Plus,
  X,
  Save,
  Trash2,
  Phone,
  Truck,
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
  upsertAreaAutoSave,
} from '@/lib/offline-store';
import {
  extractEditableContactPhones,
  extractPartyPhoneNumbers,
} from '@/lib/dispatch-utils';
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
import { toPaise, toRupees } from '@/lib/money';
import { formatUserError } from '@/lib/format-user-error';
import { partySchema, formatZodError } from '@/lib/validators';
import { supabase, isSupabaseConfigured } from '@/lib/supabase';
import { syncAccountingState } from '@/lib/sync-accounting-state';
import { useTenantConfig } from '@/context/TenantConfigContext';
import { useMasterData } from '@/context/MasterDataContext';
import { handleFormEnterNavigation } from '@/lib/enter-navigation';
import AutoCompleteInput, { AutoCompleteOption } from '@/components/AutoCompleteInput';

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
  transportName: string;
  salespersonId: string;
  salespersonName: string;
  whatsappNo: string;
  accountsEmail: string;
  additionalPhones: string[];
  contacts: PartyContactsJson;
  creditLimitRupees: string;
  creditDays: number;
  followupDays: number;
  openingBalanceRupees: string;
  openingBalanceType: 'DR' | 'CR';
  pricingTier: 'RETAILER' | 'SUPER_STOCKIST' | 'WHOLESALER' | 'SEMI_WHOLESALER' | 'SPECIAL';
  tips: string;
}

export function buildPartyContactsPayload(
  primaryPhone: string,
  additionalPhones: string[],
  accountsEmail?: string
): PartyContactsJson {
  const uniqueNorm = new Set<string>();
  const cleanPhones: string[] = [];
  for (const raw of [primaryPhone, ...additionalPhones]) {
    const trimmed = String(raw || '').replace(/[^\d+\s-]/g, '').trim();
    const digits = trimmed.replace(/\D/g, '').replace(/^0+/, '');
    if (!digits) continue;
    const norm = digits.length === 10 ? `91${digits}` : digits;
    if (uniqueNorm.has(norm)) continue;
    uniqueNorm.add(norm);
    cleanPhones.push(digits.length === 12 && digits.startsWith('91') ? digits.slice(2) : trimmed);
  }
  const email = (accountsEmail || '').trim();
  return {
    phones: cleanPhones,
    ...(email
      ? {
          accounts_person: {
            name: '',
            contact: '',
            email,
          },
        }
      : {}),
  };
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
  const partyNameTrimmed = (party?.name || '').trim();
  const rawDisplay = (party?.display_name || '').trim();
  const rawTrade = (party?.trade_name || '').trim();
  const resolvedDisplay =
    rawDisplay && rawDisplay !== partyNameTrimmed
      ? rawDisplay
      : rawTrade && rawTrade !== partyNameTrimmed
      ? rawTrade
      : '';

  const allCandidates = extractPartyPhoneNumbers(party);
  const primaryPhone = (party?.whatsapp_no || party?.phone || allCandidates[0]?.raw || '').trim();
  const extraPhones = extractEditableContactPhones(party);
  const fixedAdditional = [extraPhones[0] || '', extraPhones[1] || ''];
  const emailResolved =
    c.accounts_person?.email ||
    c.contact_person?.email ||
    c.owner?.email ||
    party?.email ||
    '';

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
    displayName: '',
    legalName: party?.name || sanitizedInitialName,
    marathiEnabled: Boolean(party?.marathi_enabled),
    marname: party?.marname || '',
    marAddress: party?.mar_address || '',
    logoUrl: '',
    gstType: party?.gst_type || (rawGstin ? 'Regular' : 'Unregistered'),
    gstin: rawGstin,
    gstStatus: party?.gst_status || (rawGstin ? 'ACTIVE' : 'UNREGISTERED'),
    einvoiceEnabled: Boolean(party?.einvoice_enabled),
    panNo: party?.pan_no || (rawGstin ? extractPanFromGstin(rawGstin) || '' : ''),
    gidNo: '',
    fssaiNo: '',
    firmRegNo: '',
    tcsApplicable: party?.tcs_applicable || 'No',
    mainArea: '',
    areaName: party?.area_name || '',
    officeAddress:
      party?.office_address || party?.address_line1 || party?.billing_address || '',
    residenceAddress: '',
    city: party?.city || '',
    stateCode: resolvedStateCode,
    state: party?.state || GST_STATE_MAP[resolvedStateCode] || 'Maharashtra',
    pincode: party?.pincode || '',
    bookingStation: party?.booking_station || party?.logistics_details?.booking_station || '',
    transportName: party?.transport_name || party?.logistics_details?.transporter_name || '',
    salespersonId: party?.salesperson_id || party?.default_salesman_id || '',
    salespersonName: party?.salesperson_name || '',
    whatsappNo: primaryPhone,
    accountsEmail: emailResolved,
    additionalPhones: fixedAdditional,
    contacts: buildPartyContactsPayload(primaryPhone, fixedAdditional, emailResolved),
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
  onTransportNameSync?: (transportName: string) => void;
  /** Render self-contained footer (used by + New Account modal or standalone usage) */
  showFooter?: boolean;
  onSaved?: (savedParty: CachedParty) => void;
  onCancel?: () => void;
  isReadOnly?: boolean;
  submitButtonLabel?: string;
  firstInputRef?: React.RefObject<HTMLInputElement>;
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
  onTransportNameSync,
  showFooter = false,
  onSaved,
  onCancel,
  isReadOnly = false,
  submitButtonLabel,
  firstInputRef,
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

  const internalCompanyInputRef = useRef<HTMLInputElement>(null);
  const companyNameInputRef = firstInputRef || internalCompanyInputRef;
  const whatsappInputRef = useRef<HTMLInputElement>(null);
  const inlineAreaInputRef = useRef<HTMLInputElement>(null);
  const gstinInputRef = useRef<HTMLInputElement>(null);
  const formBodyRef = useRef<HTMLDivElement>(null);

  // Live Salespeople options from Supabase salesmen + party records
  const [salesmenOptions, setSalesmenOptions] = useState<{ id: string; name: string }[]>([]);
  useEffect(() => {
    let cancelled = false;
    async function loadSalesmen() {
      const mergedMap = new Map<string, { id: string; name: string }>();
      existingParties.forEach((p) => {
        const spName = (p.salesperson_name || '').trim();
        if (spName && !mergedMap.has(spName.toLowerCase())) {
          mergedMap.set(spName.toLowerCase(), {
            id: p.salesperson_id || '',
            name: spName,
          });
        }
      });
      if (isSupabaseConfigured() && supabase && storeId) {
        try {
          const { data } = await supabase
            .from('salesmen')
            .select('id, name')
            .eq('store_id', storeId)
            .eq('is_active', true)
            .order('name');
          if (Array.isArray(data)) {
            data.forEach((row: any) => {
              const nm = String(row.name || '').trim();
              if (nm) {
                mergedMap.set(nm.toLowerCase(), { id: String(row.id), name: nm });
              }
            });
          }
        } catch {
          // Ignore network glitches
        }
      }
      if (!cancelled) {
        setSalesmenOptions(Array.from(mergedMap.values()).sort((a, b) => a.name.localeCompare(b.name)));
      }
    }
    void loadSalesmen();
    return () => {
      cancelled = true;
    };
  }, [storeId, existingParties]);

  // Live Areas & Routes Master + Inline Quick Area Add
  const { areas: ctxAreas, routes: ctxRoutes } = useMasterData();
  const [areasMaster, setAreasMaster] = useState<CachedArea[]>(() =>
    ctxAreas.length > 0 ? ctxAreas : isSupabaseConfigured() ? [] : INITIAL_MOCK_AREAS
  );
  const [suggestedUnlistedArea, setSuggestedUnlistedArea] = useState<string | null>(null);
  const [showInlineAreaCreator, setShowInlineAreaCreator] = useState(false);
  const [inlineAreaInput, setInlineAreaInput] = useState('');
  const [isAddingArea, setIsAddingArea] = useState(false);
  const [areaSavedBanner, setAreaSavedBanner] = useState<string | null>(null);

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
    updateFields((prev) => ({
      ...prev,
      name: val,
      marname: prev.marathiEnabled && !marnameManual ? transliterateToMarathi(val) : prev.marname,
    }));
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

  const handleQuickAddAreaToMaster = async (explicitName?: string) => {
    const newAreaLabel = (explicitName ?? suggestedUnlistedArea ?? inlineAreaInput ?? fields.areaName ?? '').trim();
    if (!newAreaLabel) {
      setShowInlineAreaCreator(true);
      setTimeout(() => inlineAreaInputRef.current?.focus(), 30);
      return;
    }
    setIsAddingArea(true);
    setFormError(null);
    try {
      const { area: upsertedArea, created } = await upsertAreaAutoSave(storeId, newAreaLabel, {
        city: fields.city || fields.mainArea || null,
        districtName: fields.mainArea || fields.city || null,
        existingAreas: areasMaster,
      });

      if (upsertedArea) {
        setAreasMaster((prev) => {
          const exists = prev.some(
            (a) => a.name.trim().toLowerCase() === upsertedArea.name.trim().toLowerCase()
          );
          return exists ? prev : [...prev, upsertedArea];
        });
        queryClient.setQueryData<CachedArea[]>(['areas', storeId], (prev = []) => {
          const exists = prev.some(
            (a) => a.name.trim().toLowerCase() === upsertedArea.name.trim().toLowerCase()
          );
          return exists
            ? prev
            : [...prev, upsertedArea].sort((a, b) => a.name.localeCompare(b.name));
        });
        void queryClient.invalidateQueries({ queryKey: ['areas', storeId] });
        updateFields({ areaName: upsertedArea.name });
        setAreaSavedBanner(
          created ? `Added "${upsertedArea.name}" to Area Master.` : `Selected existing area "${upsertedArea.name}".`
        );
      } else {
        updateFields({ areaName: newAreaLabel });
      }
      setSuggestedUnlistedArea(null);
      setInlineAreaInput('');
      setShowInlineAreaCreator(false);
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

          const gstNames = resolveGstinPartyNames({
            tradeName: res.tradeName,
            tradeNam: (res as any).data?.tradeNam,
            legalName: res.legalName,
            lgnm: (res as any).data?.lgnm,
          });
          const resolvedPan = res.pan || validation.pan || extractPanFromGstin(clean) || '';

          const combinedOfficeAddr =
            [res.addressLine1, res.addressLine2, res.city, res.state, res.pincode]
              .filter(Boolean)
              .join(', ')
              .trim() || (res.fullAddress || '').trim();

          const resolvedArea = (res.area || res.locality || '').trim();
          const resolvedCity = (res.city || res.district || '').trim();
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

          const apiPhone = (res.phone || '').trim();
          const mobile1RemainsEmpty = !fields.whatsappNo.trim() && !apiPhone;

          updateFields((prev) => {
            const nextCompanyName = gstNames.partyName || prev.name;
            const nextFullAddress = combinedOfficeAddr || prev.officeAddress;
            const nextMobile1 = prev.whatsappNo || apiPhone;
            return {
              ...prev,
              name: nextCompanyName,
              legalName: gstNames.legalName || nextCompanyName,
              displayName: '',
              panNo: resolvedPan || prev.panNo,
              gstStatus: res.gstStatus || prev.gstStatus,
              einvoiceEnabled:
                res.einvoiceEnabled !== undefined ? Boolean(res.einvoiceEnabled) : prev.einvoiceEnabled,
              gstType: res.taxpayerType
                ? res.taxpayerType.toLowerCase().includes('comp')
                  ? 'Composition'
                  : 'Regular'
                : prev.gstType,
              officeAddress: nextFullAddress,
              residenceAddress: '',
              mainArea: '',
              areaName: resolvedArea || prev.areaName,
              city: resolvedCity || prev.city,
              stateCode: resolvedStateCode || prev.stateCode,
              state: resolvedStateName || prev.state,
              pincode: resolvedPincode || prev.pincode,
              whatsappNo: nextMobile1,
              contacts: buildPartyContactsPayload(nextMobile1, prev.additionalPhones, prev.accountsEmail),
              marname:
                prev.marathiEnabled && !marnameManual && nextCompanyName
                  ? transliterateToMarathi(nextCompanyName)
                  : prev.marname,
              marAddress:
                prev.marathiEnabled && !marAddrManual && nextFullAddress
                  ? transliterateToMarathi(nextFullAddress)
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
                    } — Company Name, Full Address & State auto-filled.`,
              type: res.source === 'local_fallback' ? 'info' : 'success',
            });

            // Auto-focus Mobile 1 only if still empty after GSTIN lookup
            if (mobile1RemainsEmpty) {
              setTimeout(() => {
                whatsappInputRef.current?.focus();
              }, 60);
            }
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

      const cleanContacts = buildPartyContactsPayload(
        fields.whatsappNo,
        fields.additionalPhones,
        fields.accountsEmail
      );
      const resolvedPhone =
        fields.whatsappNo.trim() ||
        cleanContacts.phones?.[0] ||
        '';
      const resolvedEmail = fields.accountsEmail.trim() || '';

      const resolvedAcCode = fields.acCode.trim() || generateNextPartyAcCode(existingParties);
      const cleanStation = fields.bookingStation.trim() || logisticsDetails?.booking_station || '';
      const cleanTransport = fields.transportName.trim() || logisticsDetails?.transporter_name || '';

      // Auto-save any newly entered Area name case-insensitively into areas table
      let resolvedAreaObj: CachedArea | undefined = areasMaster.find(
        (a) => a.name.trim().toLowerCase() === fields.areaName.trim().toLowerCase()
      );
      if (!resolvedAreaObj && fields.areaName.trim()) {
        const areaRes = await upsertAreaAutoSave(storeId, fields.areaName.trim(), {
          city: fields.city || fields.mainArea || null,
          districtName: fields.mainArea || fields.city || null,
          existingAreas: areasMaster,
        });
        if (areaRes.area) {
          resolvedAreaObj = areaRes.area;
          setAreasMaster((prev) =>
            prev.some((a) => a.id === areaRes.area!.id) ? prev : [...prev, areaRes.area!]
          );
          queryClient.setQueryData<CachedArea[]>(['areas', storeId], (prev = []) =>
            prev.some((a) => a.id === areaRes.area!.id)
              ? prev
              : [...prev, areaRes.area!].sort((a, b) => a.name.localeCompare(b.name))
          );
          void queryClient.invalidateQueries({ queryKey: ['areas', storeId] });
        }
      }

      const finalAreaName = resolvedAreaObj?.name || fields.areaName.trim();
      const fullAddressCombined =
        fields.officeAddress.trim() ||
        [finalAreaName, fields.city.trim(), fields.state.trim(), fields.pincode.trim()]
          .filter(Boolean)
          .join(', ');

      const newPartyId = party?.id || generateUUID();
      const matchedArea = resolvedAreaObj;
      const matchedRoute = matchedArea
        ? ctxRoutes.find((r) =>
            (r.area_ids || []).some((aid) => aid.toLowerCase() === matchedArea.id.toLowerCase())
          )
        : undefined;

      const resolvedSalespersonName = fields.salespersonName.trim() || undefined;
      const matchedSalesperson = salesmenOptions.find(
        (s) => s.name.toLowerCase() === (resolvedSalespersonName || '').toLowerCase()
      );
      const resolvedSalespersonId =
        fields.salespersonId.trim() || matchedSalesperson?.id || undefined;

      const cleanedPartyName = stripPartyCodePrefix(fields.name, {
        isSystemCash: Boolean(party?.is_system_cash),
      });
      const resolvedLegalName =
        (fields.legalName || '').trim() || cleanedPartyName;
      const gstContactPerson =
        verifiedGstinProfile?.legalName &&
        verifiedGstinProfile.legalName.trim().toLowerCase() !== cleanedPartyName.toLowerCase()
          ? verifiedGstinProfile.legalName.trim()
          : undefined;

      const savedParty: CachedParty = {
        ...(party || {}),
        id: newPartyId,
        store_id: storeId,
        code: party?.code || resolvedAcCode,
        ac_code: resolvedAcCode,
        short_code: fields.shortCode.trim() || undefined,
        name: cleanedPartyName,
        display_name: undefined,
        trade_name: cleanedPartyName,
        legal_name: resolvedLegalName,
        party_type: fields.accountType,
        account_type: fields.accountType,
        group_name: fields.accountType === 'SUPPLIER' ? 'Sundry Creditors' : 'Sundry Debtors',
        category: undefined,
        goods_or_service: 'GOODS',
        grade: '0',
        account_status: fields.accountStatus,
        is_blacklisted: fields.accountStatus === 'BLACKLISTED',
        marathi_enabled: fields.marathiEnabled,
        marname: fields.marathiEnabled ? fields.marname.trim() || undefined : undefined,
        mar_address: fields.marathiEnabled ? fields.marAddress.trim() || undefined : undefined,
        route_id: matchedRoute?.id || party?.route_id || undefined,
        area_id: matchedArea?.id || party?.area_id || undefined,
        main_area: undefined,
        district_name: fields.city.trim() || undefined,
        area_name: finalAreaName || undefined,
        office_address: fields.officeAddress.trim() || undefined,
        address_line1: fields.officeAddress.trim() || undefined,
        residence_address: undefined,
        city: fields.city.trim() || undefined,
        state: fields.state.trim() || undefined,
        state_code: fields.stateCode.trim() || '27',
        pincode: fields.pincode.trim() || undefined,
        booking_station: cleanStation || undefined,
        transport_name: cleanTransport || undefined,
        salesperson_id: resolvedSalespersonId,
        salesperson_name: resolvedSalespersonName,
        default_salesman_id: resolvedSalespersonId,
        billing_address: fullAddressCombined || fields.officeAddress.trim() || undefined,
        shipping_address:
          siteDetails.find((s) => s.is_default)?.address || fullAddressCombined || undefined,
        shipping_same_as_billing: siteDetails.length === 0,
        phone: resolvedPhone || undefined,
        whatsapp_no: fields.whatsappNo.trim() || resolvedPhone || undefined,
        email: resolvedEmail || undefined,
        contacts_json: cleanContacts,
        gst_type: fields.gstType,
        gstin: fields.gstin.trim().toUpperCase() || undefined,
        gst_status: fields.gstin.trim() ? fields.gstStatus || 'ACTIVE' : 'UNREGISTERED',
        einvoice_enabled: Boolean(fields.gstin.trim() && fields.einvoiceEnabled),
        logo_url: undefined,
        pan_no: fields.panNo.trim().toUpperCase() || undefined,
        gid_no: undefined,
        fssai_no: undefined,
        firm_reg_no: undefined,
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
        logistics_details: {
          ...(logisticsDetails || {}),
          transporter_name: cleanTransport || undefined,
          booking_station: cleanStation,
        },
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
    <div
      ref={formBodyRef}
      data-enter-container="true"
      onKeyDown={(e) => handleFormEnterNavigation(e, formBodyRef.current)}
      className="space-y-4 w-full"
    >
      {formError && (
        <div className="bg-[#FEF2F2] border border-red-200 text-[#B91C1C] px-3.5 py-2.5 rounded-[6px] text-xs font-semibold flex items-center gap-2">
          <AlertCircle className="w-4 h-4 shrink-0" />
          <span>{formError}</span>
        </div>
      )}

      {/* SECTION 1: ACCOUNT CLASSIFICATION & STATUS */}
      <div className="bg-white border border-[#E2E8F0] rounded-[6px] p-4">
        <div className="text-[11px] font-bold uppercase tracking-wider text-[#475569] mb-3">
          1. Account Classification &amp; Status
        </div>
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs">
          <div>
            <label className="block text-[11px] font-semibold text-[#475569] mb-1">Account Type</label>
            <AutoCompleteInput
              ariaLabel="Account Type"
              value={fields.accountType}
              allowCustom={false}
              options={[
                { value: 'CUSTOMER', label: 'Customer' },
                { value: 'SUPPLIER', label: 'Supplier' },
                { value: 'BOTH', label: 'Both (Customer & Supplier)' },
              ]}
              onChange={(val) =>
                handleAccountTypeChange((val as 'CUSTOMER' | 'SUPPLIER' | 'BOTH') || 'CUSTOMER')
              }
              className="w-full h-10 px-2.5 border border-[#E2E8F0] rounded-[6px] bg-white text-[15px] font-semibold text-[#0F172A] mas-focus-ring"
            />
          </div>

          <div>
            <label className="block text-[11px] font-semibold text-[#475569] mb-1">Status</label>
            <AutoCompleteInput
              ariaLabel="Account Status"
              value={fields.accountStatus}
              allowCustom={false}
              options={[
                { value: 'OPEN', label: 'OPEN' },
                { value: 'CLOSE', label: 'CLOSE' },
                { value: 'BLACKLISTED', label: 'BLACKLISTED' },
              ]}
              onChange={(val) =>
                updateFields({
                  accountStatus: ((val as 'OPEN' | 'CLOSE' | 'BLACKLISTED') || 'OPEN'),
                })
              }
              className={`w-full h-10 px-2.5 border rounded-[6px] text-[15px] font-bold mas-focus-ring ${
                fields.accountStatus === 'BLACKLISTED'
                  ? 'bg-red-50 border-red-300 text-red-800'
                  : fields.accountStatus === 'CLOSE'
                  ? 'bg-slate-100 border-[#E2E8F0] text-[#475569]'
                  : 'bg-emerald-50 border-emerald-200 text-emerald-800'
              }`}
            />
          </div>
        </div>
      </div>

      {/* SECTION 2: COMPANY NAME & INTERNAL MARATHI SEARCH */}
      <div className="bg-white border border-[#E2E8F0] rounded-[6px] p-4 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="text-[11px] font-bold uppercase tracking-wider text-[#475569]">
            2. Company Name
          </div>
          <div className="flex items-center space-x-2">
            <span className="text-[11px] text-[#64748B] italic">
              Internal search tag only (never printed on PDFs)
            </span>
            <button
              type="button"
              tabIndex={-1}
              data-enter-skip="true"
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

        <div>
          <label className="block text-[12px] font-semibold text-[#334155] mb-1">
            Company Name <span className="text-red-500">*</span>
          </label>
          <input
            ref={companyNameInputRef}
            type="text"
            autoFocus={!party}
            value={fields.name}
            onChange={(e) => handleNameChange(e.target.value)}
            placeholder="e.g. Shree Ganesh Electricals"
            className="w-full h-11 px-3 border border-[#E2E8F0] rounded-[6px] text-[15px] font-semibold text-[#0F172A] mas-focus-ring"
          />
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
                  tabIndex={-1}
                  data-enter-skip="true"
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
                  tabIndex={-1}
                  data-enter-skip="true"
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
            <AutoCompleteInput
              ariaLabel="GST Type"
              value={fields.gstType}
              allowCustom={false}
              options={[
                { value: 'Regular', label: 'Regular' },
                { value: 'Composition', label: 'Composition' },
                { value: 'Unregistered', label: 'Unregistered' },
              ]}
              onChange={(val) => updateFields({ gstType: val || 'Regular' })}
              className="w-full h-10 px-2.5 border border-[#E2E8F0] rounded-[6px] bg-white text-[15px] font-semibold text-[#0F172A] mas-focus-ring"
            />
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
                    e.stopPropagation();
                    handleVerifyGstin(fields.gstin);
                  }
                }}
                placeholder="15-char GSTIN (Auto-Verifies)"
                className="flex-1 h-10 px-2.5 border border-[#E2E8F0] rounded-[6px] font-mono text-[15px] uppercase font-semibold text-[#0F172A] mas-focus-ring"
              />
              <button
                type="button"
                tabIndex={-1}
                data-enter-skip="true"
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
                tabIndex={-1}
                data-enter-skip="true"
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
            <AutoCompleteInput
              ariaLabel="TCS Applicable"
              value={fields.tcsApplicable}
              allowCustom={false}
              options={[
                { value: 'No', label: 'No' },
                { value: 'Yes - 0.1% (206C(1H))', label: 'Yes - 0.1% (206C(1H))' },
                { value: 'Yes - 1% (Scrap)', label: 'Yes - 1% (Scrap)' },
              ]}
              onChange={(val) => updateFields({ tcsApplicable: val || 'No' })}
              className="w-full h-10 px-2.5 border border-[#E2E8F0] rounded-[6px] bg-white text-[15px] text-[#0F172A] mas-focus-ring"
            />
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
      </div>

      {/* SECTION 4: AREA, SALESPERSON, TRANSPORT & FULL ADDRESS */}
      <div className="bg-white border border-[#E2E8F0] rounded-[6px] p-4 space-y-3 text-xs">
        <div className="text-[11px] font-bold uppercase tracking-wider text-[#475569]">
          4. Area, Salesperson, Transport &amp; Full Address
        </div>

        <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
          <div>
            <div className="flex items-center justify-between mb-1">
              <label className="block text-[12px] font-semibold text-[#334155]">Area</label>
              <button
                type="button"
                tabIndex={-1}
                data-enter-skip="true"
                disabled={isAddingArea}
                onClick={() => {
                  const candidate = (suggestedUnlistedArea || '').trim();
                  if (candidate) {
                    void handleQuickAddAreaToMaster(candidate);
                  } else {
                    setShowInlineAreaCreator((v) => !v);
                    setTimeout(() => inlineAreaInputRef.current?.focus(), 30);
                  }
                }}
                className="text-[11px] font-semibold text-[#2563EB] hover:text-[#1D4ED8] inline-flex items-center gap-0.5 cursor-pointer disabled:opacity-50"
              >
                {isAddingArea ? (
                  <Loader2 className="w-3 h-3 animate-spin" />
                ) : (
                  <Plus className="w-3 h-3" />
                )}
                <span>Add Area</span>
              </button>
            </div>
            <AutoCompleteInput
              ariaLabel="Area"
              value={fields.areaName}
              allowCustom={true}
              placeholder="Type or select Area..."
              options={areaSuggestions.map((a): AutoCompleteOption => ({
                value: a,
                label: a,
              }))}
              onChange={(val) => {
                setAreaSavedBanner(null);
                setSuggestedUnlistedArea(null);
                updateFields({ areaName: val });
              }}
              className="w-full h-11 px-2.5 border border-[#E2E8F0] rounded-[6px] bg-white text-[15px] font-medium text-[#0F172A] mas-focus-ring"
            />
            {showInlineAreaCreator && (
              <div className="mt-1.5 flex items-center gap-1.5">
                <input
                  ref={inlineAreaInputRef}
                  type="text"
                  data-enter-ignore="true"
                  value={inlineAreaInput}
                  onChange={(e) => setInlineAreaInput(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') {
                      e.preventDefault();
                      e.stopPropagation();
                      if (inlineAreaInput.trim()) {
                        void handleQuickAddAreaToMaster(inlineAreaInput.trim());
                      }
                    } else if (e.key === 'Escape') {
                      e.stopPropagation();
                      setShowInlineAreaCreator(false);
                    }
                  }}
                  placeholder="New area name..."
                  className="flex-1 h-9 px-2.5 border border-[#2563EB] rounded-[6px] text-sm text-[#0F172A] bg-white"
                />
                <button
                  type="button"
                  tabIndex={-1}
                  data-enter-skip="true"
                  disabled={isAddingArea || !inlineAreaInput.trim()}
                  onClick={() => void handleQuickAddAreaToMaster(inlineAreaInput.trim())}
                  className="h-9 px-3 rounded-[6px] bg-[#2563EB] hover:bg-[#1D4ED8] text-white text-xs font-semibold cursor-pointer disabled:opacity-50"
                >
                  Save
                </button>
              </div>
            )}
            {suggestedUnlistedArea && !showInlineAreaCreator && (
              <button
                type="button"
                tabIndex={-1}
                data-enter-skip="true"
                disabled={isAddingArea}
                onClick={() => void handleQuickAddAreaToMaster(suggestedUnlistedArea)}
                className="mt-1.5 inline-flex items-center space-x-1 px-2.5 py-1 rounded-[6px] bg-emerald-50 hover:bg-emerald-100 text-emerald-800 border border-emerald-200 text-[11px] font-semibold transition-colors cursor-pointer disabled:opacity-50"
              >
                {isAddingArea ? (
                  <Loader2 className="w-3 h-3 animate-spin" />
                ) : (
                  <Plus className="w-3 h-3" />
                )}
                <span>Add &ldquo;{suggestedUnlistedArea}&rdquo; to Area Master</span>
              </button>
            )}
            {areaSavedBanner && (
              <div className="mt-1 text-[11px] font-medium text-[#047857]">{areaSavedBanner}</div>
            )}
          </div>

          <div>
            <label className="block text-[12px] font-semibold text-[#334155] mb-1">
              <span className="inline-flex items-center gap-1">
                <Truck className="w-3.5 h-3.5 text-[#475569]" />
                <span>Transport Name</span>
              </span>
            </label>
            <input
              type="text"
              value={fields.transportName}
              onChange={(e) => {
                updateFields({ transportName: e.target.value });
                onTransportNameSync?.(e.target.value);
              }}
              placeholder="e.g. VRL Logistics / Mahajan Transport"
              className="w-full h-11 px-3 border border-[#E2E8F0] rounded-[6px] text-[15px] font-medium text-[#0F172A] mas-focus-ring"
            />
          </div>

          <div>
            <label className="block text-[12px] font-semibold text-[#334155] mb-1">Salesperson</label>
            <AutoCompleteInput
              ariaLabel="Salesperson"
              value={fields.salespersonName}
              allowCustom={false}
              placeholder="Unassigned / Type Salesperson..."
              options={[
                { value: '', label: 'Unassigned / None' },
                ...(fields.salespersonName &&
                !salesmenOptions.some(
                  (s) => s.name.toLowerCase() === fields.salespersonName.trim().toLowerCase()
                )
                  ? [{ value: fields.salespersonName, label: fields.salespersonName }]
                  : []),
                ...salesmenOptions.map((sp) => ({
                  value: sp.name,
                  label: sp.name,
                })),
              ]}
              onChange={(chosenName) => {
                const matched = salesmenOptions.find(
                  (s) => s.name.toLowerCase() === chosenName.toLowerCase()
                );
                updateFields({
                  salespersonName: chosenName,
                  salespersonId: matched?.id || '',
                });
              }}
              className="w-full h-11 px-2.5 border border-[#E2E8F0] rounded-[6px] bg-white text-[15px] font-medium text-[#0F172A] mas-focus-ring"
            />
          </div>
        </div>

        <div>
          <label className="block text-[12px] font-semibold text-[#334155] mb-1">
            Full Address
          </label>
          <textarea
            rows={3}
            value={fields.officeAddress}
            onChange={(e) => handleOfficeAddressChange(e.target.value)}
            placeholder="Shop / Gala No, Building Name, Market / Street, Landmark, City, Pincode..."
            className="w-full p-3 border border-[#E2E8F0] rounded-[6px] text-[15px] font-medium text-[#0F172A] mas-focus-ring"
          />
          <p className="mt-1 text-[11px] text-[#64748B]">
            Shift + Enter for new line &bull; Enter moves to next field
          </p>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-4 gap-3">
          <div>
            <label className="block text-[12px] font-semibold text-[#334155] mb-1">City</label>
            <input
              type="text"
              value={fields.city}
              onChange={(e) => updateFields({ city: e.target.value })}
              placeholder="e.g. Pune"
              className="w-full h-11 px-3 border border-[#E2E8F0] rounded-[6px] text-[15px] text-[#0F172A] mas-focus-ring"
            />
          </div>
          <div>
            <label className="block text-[12px] font-semibold text-[#334155] mb-1">State &amp; Code</label>
            <AutoCompleteInput
              ariaLabel="State & Code"
              value={fields.stateCode}
              allowCustom={false}
              placeholder="Type state name or code (e.g. 27 / Maharashtra)"
              options={Object.entries(GST_STATE_MAP).map(([code, stName]): AutoCompleteOption => ({
                value: code,
                label: `${code} — ${stName}`,
                keywords: `${code} ${stName}`,
              }))}
              onChange={(code) => {
                updateFields({ stateCode: code, state: GST_STATE_MAP[code] || '' });
              }}
              className="w-full h-11 px-2.5 border border-[#E2E8F0] rounded-[6px] bg-white text-[15px] font-medium text-[#0F172A] mas-focus-ring"
            />
          </div>
          <div>
            <label className="block text-[12px] font-semibold text-[#334155] mb-1">Pincode</label>
            <input
              type="text"
              maxLength={6}
              value={fields.pincode}
              onChange={(e) => updateFields({ pincode: e.target.value.replace(/[^0-9]/g, '') })}
              placeholder="411002"
              className="w-full h-11 px-3 border border-[#E2E8F0] rounded-[6px] font-mono text-[15px] tabular-nums text-[#0F172A] mas-focus-ring"
            />
          </div>
          <div>
            <label className="block text-[12px] font-semibold text-[#334155] mb-1">Booking Station (LR Hub)</label>
            <input
              type="text"
              value={fields.bookingStation}
              onChange={(e) => {
                updateFields({ bookingStation: e.target.value });
                onBookingStationSync?.(e.target.value);
              }}
              placeholder="e.g. Satara Transport Hub"
              className="w-full h-11 px-3 border border-[#E2E8F0] rounded-[6px] text-[15px] text-[#0F172A] mas-focus-ring"
            />
          </div>
        </div>
      </div>

      {/* SECTION 5: 3 FIXED MOBILE NUMBERS & EMAIL */}
      <div className="bg-white border border-[#E2E8F0] rounded-[6px] p-4 space-y-3 text-xs">
        <div className="text-[11px] font-bold uppercase tracking-wider text-[#475569]">
          5. Mobile Numbers &amp; WhatsApp Contacts
        </div>

        <div className="grid grid-cols-1 md:grid-cols-4 gap-3">
          <div>
            <label className="block text-[12px] font-semibold text-[#047857] mb-1">
              Mobile 1 (Primary WhatsApp)
            </label>
            <div className="relative">
              <Phone className="w-3.5 h-3.5 text-[#047857] absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
              <input
                ref={whatsappInputRef}
                type="tel"
                inputMode="tel"
                value={fields.whatsappNo}
                onChange={(e) => {
                  const clean = e.target.value.replace(/[^\d+\s-]/g, '');
                  updateFields((prev) => ({
                    ...prev,
                    whatsappNo: clean,
                    contacts: buildPartyContactsPayload(clean, prev.additionalPhones, prev.accountsEmail),
                  }));
                }}
                placeholder="10-digit Mobile 1"
                className="w-full h-11 pl-8 pr-3 border border-emerald-300 bg-emerald-50/30 rounded-[6px] font-mono text-[15px] font-semibold text-[#0F172A] mas-focus-ring"
              />
            </div>
          </div>

          <div>
            <label className="block text-[12px] font-semibold text-[#334155] mb-1">
              Mobile 2
            </label>
            <input
              type="tel"
              inputMode="tel"
              value={fields.additionalPhones[0] || ''}
              onChange={(e) => {
                const clean = e.target.value.replace(/[^\d+\s-]/g, '');
                updateFields((prev) => {
                  const nextList = [clean, prev.additionalPhones[1] || ''];
                  return {
                    ...prev,
                    additionalPhones: nextList,
                    contacts: buildPartyContactsPayload(prev.whatsappNo, nextList, prev.accountsEmail),
                  };
                });
              }}
              placeholder="Optional Mobile 2"
              className="w-full h-11 px-3 border border-[#E2E8F0] rounded-[6px] font-mono text-[15px] text-[#0F172A] mas-focus-ring"
            />
          </div>

          <div>
            <label className="block text-[12px] font-semibold text-[#334155] mb-1">
              Mobile 3
            </label>
            <input
              type="tel"
              inputMode="tel"
              value={fields.additionalPhones[1] || ''}
              onChange={(e) => {
                const clean = e.target.value.replace(/[^\d+\s-]/g, '');
                updateFields((prev) => {
                  const nextList = [prev.additionalPhones[0] || '', clean];
                  return {
                    ...prev,
                    additionalPhones: nextList,
                    contacts: buildPartyContactsPayload(prev.whatsappNo, nextList, prev.accountsEmail),
                  };
                });
              }}
              placeholder="Optional Mobile 3"
              className="w-full h-11 px-3 border border-[#E2E8F0] rounded-[6px] font-mono text-[15px] text-[#0F172A] mas-focus-ring"
            />
          </div>

          <div>
            <label className="block text-[12px] font-semibold text-[#334155] mb-1">
              Accounts Email (Optional)
            </label>
            <input
              type="email"
              value={fields.accountsEmail}
              onChange={(e) => {
                const emailVal = e.target.value;
                updateFields((prev) => ({
                  ...prev,
                  accountsEmail: emailVal,
                  contacts: buildPartyContactsPayload(prev.whatsappNo, prev.additionalPhones, emailVal),
                }));
              }}
              placeholder="accounts@company.com"
              className="w-full h-11 px-3 border border-[#E2E8F0] rounded-[6px] text-[15px] text-[#0F172A] mas-focus-ring"
            />
          </div>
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
              <div className="w-20 shrink-0">
                <AutoCompleteInput
                  ariaLabel="Opening Balance Dr/Cr"
                  value={fields.openingBalanceType}
                  disabled={openingBills.length > 0}
                  allowCustom={false}
                  options={[
                    { value: 'DR', label: 'Dr' },
                    { value: 'CR', label: 'Cr' },
                  ]}
                  onChange={(val) =>
                    updateFields({ openingBalanceType: (val as 'DR' | 'CR') || 'DR' })
                  }
                  className="w-full h-10 px-2 border border-[#E2E8F0] rounded-[6px] bg-white text-[15px] font-semibold text-[#0F172A] mas-focus-ring"
                />
              </div>
            </div>
          </div>
          <div>
            <label className="block text-[11px] font-semibold text-[#475569] mb-1">Rate Tier</label>
            <AutoCompleteInput
              ariaLabel="Rate Tier"
              value={fields.pricingTier}
              allowCustom={false}
              options={[
                { value: 'RETAILER', label: 'Retailer' },
                { value: 'WHOLESALER', label: 'Wholesaler' },
                { value: 'SEMI_WHOLESALER', label: 'Semi-Wholesaler' },
                { value: 'SUPER_STOCKIST', label: 'Super Stockist' },
                { value: 'SPECIAL', label: 'Special' },
              ]}
              onChange={(val) =>
                updateFields({ pricingTier: (val as PartyRegistrationFields['pricingTier']) || 'RETAILER' })
              }
              className="w-full h-10 px-2.5 border border-[#E2E8F0] rounded-[6px] bg-white text-[15px] font-semibold text-[#0F172A] mas-focus-ring"
            />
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
                  <strong>{verifiedGstinProfile?.tradeName || fields.name || '—'}</strong>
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
              tabIndex={-1}
              data-enter-skip="true"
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
