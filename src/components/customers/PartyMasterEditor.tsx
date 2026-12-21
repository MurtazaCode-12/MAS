'use client';

import React, { useState, useEffect, useMemo, useRef } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { useTenantConfig } from '@/context/TenantConfigContext';
import { useMasterData } from '@/context/MasterDataContext';
import { printHtmlDocument } from '@/lib/print-engine';
import { buildPartyEnvelopeHtml, buildPartyProfileHtml } from '@/lib/invoice-templates';
import Decimal from 'decimal.js';
import {
  User,
  Landmark,
  FileSpreadsheet,
  Truck,
  MapPin,
  FileText,
  Car,
  Plus,
  Save,
  X,
  Search,
  Printer,
  Mail,
  MessageCircle,
  BookOpen,
  ChevronLeft,
  ChevronRight,
  Trash2,
  Loader2,
  AlertCircle,
  CheckCircle2,
  Upload,
} from 'lucide-react';
import {
  CachedArea,
  CachedParty,
  PartyBankDetails,
  PartyContactsJson,
  PartyDocumentMeta,
  PartyLogisticsDetails,
  PartyOpeningBill,
  PartyOtherDetails,
  PartyPromotionalPrefs,
  PartySiteDetail,
  addCachedParty,
  deletePartyAtomic,
  generateNextPartyAcCode,
  generateUUID,
  sanitizePaise,
  sanitizeNumber,
  upsertAreaAutoSave,
} from '@/lib/offline-store';
import { formatUserError } from '@/lib/format-user-error';
import { formatINR, toPaise, toRupees } from '@/lib/money';
import PartyRegistrationForm, {
  PartyRegistrationFields,
  buildPartyContactsPayload,
  createInitialPartyRegistrationFields,
} from '@/components/customers/PartyRegistrationForm';
import SkeletonLoader from '@/components/ui/SkeletonLoader';
import { supabase, isSupabaseConfigured } from '@/lib/supabase';
import { syncAccountingState } from '@/lib/sync-accounting-state';
import { partySchema, formatZodError } from '@/lib/validators';
import { generatePartyStatementPdfBlob } from '@/lib/pdf-blob-generator';
import { sendDocumentOnWhatsApp, sanitizeStorageDocNumber } from '@/lib/whatsapp-share';
import {
  extractPartyPhoneNumbers,
  formatPartyPhoneList,
  type PartyPhoneCandidate,
} from '@/lib/dispatch-utils';
import WhatsAppMultiNumberModal from '@/components/modals/WhatsAppMultiNumberModal';
import { handleFormEnterNavigation } from '@/lib/enter-navigation';
import AutoCompleteInput from '@/components/AutoCompleteInput';

type PartyTabKey =
  | 'INFO'
  | 'BANK'
  | 'OPENING'
  | 'LOGISTICS'
  | 'SITES'
  | 'OTHER_DOCS'
  | 'VEHICLES_PROMO';

const MAX_ATTACHMENT_BYTES = 150 * 1024; // 150 KB strict guard for free-tier storage safety

interface PartyMasterEditorProps {
  party: CachedParty | null; // null => creating a brand-new party
  existingParties: CachedParty[];
  storeId: string;
  storeName: string;
  canGoPrev: boolean;
  canGoNext: boolean;
  onNewAccount: () => void;
  onSaved: (saved: CachedParty) => void;
  onDeleted?: (deletedId: string) => void;
  onCancel: () => void;
  onFocusSearch: () => void;
  onOpenLedger: () => void;
  onPrev: () => void;
  onNext: () => void;
  controlledTab?: PartyTabKey;
  onTabChange?: (tab: PartyTabKey) => void;
  hideTabBar?: boolean;
}

function defaultContacts(party: CachedParty | null): PartyContactsJson {
  const c = party?.contacts_json || {};
  return {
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
  };
}

export default function PartyMasterEditor({
  party,
  existingParties,
  storeId,
  storeName,
  canGoPrev,
  canGoNext,
  onNewAccount,
  onSaved,
  onDeleted,
  onCancel,
  onFocusSearch,
  onOpenLedger,
  onPrev,
  onNext,
  controlledTab,
  onTabChange,
  hideTabBar = false,
}: PartyMasterEditorProps) {
  const queryClient = useQueryClient();
  const { activeStore, isReadOnlyLicense } = useTenantConfig();
  const { areas, routes } = useMasterData();
  const isNew = !party;
  const [activeTab, setActiveTab] = useState<PartyTabKey>(controlledTab || 'INFO');

  useEffect(() => {
    if (controlledTab && controlledTab !== activeTab) {
      setActiveTab(controlledTab);
    }
  }, [controlledTab, activeTab]);

  const handleSelectTab = (nextTab: PartyTabKey) => {
    setActiveTab(nextTab);
    onTabChange?.(nextTab);
  };
  const [showDeleteConfirm, setShowDeleteConfirm] = useState(false);
  const [isDeleting, setIsDeleting] = useState(false);

  // Unified 6-Section Customer Registration State (Shared by + New Account & Profile & GST)
  const [regFields, setRegFields] = useState<PartyRegistrationFields>(() =>
    createInitialPartyRegistrationFields(party, existingParties)
  );

  // Tab 2: Bank Details
  const [bankDetails, setBankDetails] = useState<PartyBankDetails>({
    bank_name: party?.bank_details?.bank_name || '',
    account_no: party?.bank_details?.account_no || '',
    ifsc: party?.bank_details?.ifsc || '',
    branch: party?.bank_details?.branch || '',
    upi_id: party?.bank_details?.upi_id || '',
  });

  // Tab 3: Opening Bill-Wise Breakup
  const [openingBills, setOpeningBills] = useState<PartyOpeningBill[]>(party?.opening_bills || []);
  const [isLoadingOpeningBills, setIsLoadingOpeningBills] = useState<boolean>(false);

  // Tab 4: Logistics
  const [logisticsDetails, setLogisticsDetails] = useState<PartyLogisticsDetails>({
    transporter_name:
      party?.transport_name || party?.logistics_details?.transporter_name || '',
    transport_mode: party?.logistics_details?.transport_mode || 'Road',
    booking_station: party?.logistics_details?.booking_station || party?.booking_station || '',
    delivery_instructions: party?.logistics_details?.delivery_instructions || '',
  });

  // Tab 5: Site Details
  const [siteDetails, setSiteDetails] = useState<PartySiteDetail[]>(party?.site_details || []);

  // Tab 6: Other Details & Document Attachments
  const [otherDetails, setOtherDetails] = useState<PartyOtherDetails>({
    msme_no: party?.other_details?.msme_no || '',
    tan_no: party?.other_details?.tan_no || '',
    cin_no: party?.other_details?.cin_no || '',
    trade_license: party?.other_details?.trade_license || '',
    custom_notes: party?.other_details?.custom_notes || '',
  });
  const [documentsMeta, setDocumentsMeta] = useState<PartyDocumentMeta[]>(party?.documents_meta || []);

  // Tab 7: Vehicle Names & Promotional
  const [vehicleNames, setVehicleNames] = useState<string[]>(party?.vehicle_names || []);
  const [newVehicleInput, setNewVehicleInput] = useState('');
  const [promotionalPrefs, setPromotionalPrefs] = useState<PartyPromotionalPrefs>({
    whatsapp_opt_in: party?.promotional_prefs?.whatsapp_opt_in ?? true,
    email_opt_in: party?.promotional_prefs?.email_opt_in ?? true,
    diwali_greeting: party?.promotional_prefs?.diwali_greeting ?? true,
    new_year_greeting: party?.promotional_prefs?.new_year_greeting ?? true,
    preferred_language: party?.promotional_prefs?.preferred_language || 'ENGLISH',
    festival_notes: party?.promotional_prefs?.festival_notes || '',
  });

  // Action Modals (Envelope, Print Summary, WhatsApp Greeting)
  const [showEnvelopeModal, setShowEnvelopeModal] = useState(false);
  const [showPrintProfileModal, setShowPrintProfileModal] = useState(false);
  const [showGreetingModal, setShowGreetingModal] = useState(false);
  const [greetingText, setGreetingText] = useState('');
  const [waMultiCandidates, setWaMultiCandidates] = useState<PartyPhoneCandidate[]>([]);
  const [showWaMultiModal, setShowWaMultiModal] = useState(false);

  // Save state
  const [isSaving, setIsSaving] = useState(false);
  const [saveNotice, setSaveNotice] = useState<{ text: string; type: 'success' | 'error' } | null>(null);
  const editorContainerRef = useRef<HTMLDivElement>(null);
  const firstCompanyInputRef = useRef<HTMLInputElement>(null);

  // Load existing opening bills from Supabase for existing party
  useEffect(() => {
    let cancelled = false;
    async function fetchOpeningBills() {
      if (!party?.id || !isSupabaseConfigured() || !supabase) return;
      setIsLoadingOpeningBills(true);
      try {
        const { data, error } = await supabase
          .from('party_opening_bills')
          .select('*')
          .eq('party_id', party.id)
          .eq('store_id', storeId)
          .order('bill_date', { ascending: true });
        if (!cancelled && !error && data) {
          setOpeningBills(
            data.map((r: any) => ({
              id: r.id,
              store_id: r.store_id,
              party_id: r.party_id,
              bill_no: r.bill_no,
              bill_date: r.bill_date,
              due_date: r.due_date || '',
              scope: r.scope === 'MEMO' ? 'MEMO' : 'TAX',
              original_amount_paise: Number(r.original_amount_paise || 0),
              paid_amount_paise: Number(r.paid_amount_paise || 0),
              balance_due_paise: Number(r.balance_due_paise ?? (Number(r.original_amount_paise || 0) - Number(r.paid_amount_paise || 0))),
              status: r.status || 'UNPAID',
            }))
          );
        }
      } catch (e) {
        console.warn('Could not load party opening bills:', e);
      } finally {
        if (!cancelled) setIsLoadingOpeningBills(false);
      }
    }
    fetchOpeningBills();
    return () => {
      cancelled = true;
    };
  }, [party?.id, storeId]);

  // Auto-sum bill-wise opening breakup whenever openingBills has rows
  const openingBreakupTotalPaise = useMemo(() => {
    return openingBills.reduce((acc, row) => {
      const pending = Math.max(0, (row.original_amount_paise || 0) - (row.paid_amount_paise || 0));
      return acc.plus(pending);
    }, new Decimal(0)).toNumber();
  }, [openingBills]);

  useEffect(() => {
    if (openingBills.length > 0) {
      setRegFields((prev) => ({
        ...prev,
        openingBalanceRupees: toRupees(openingBreakupTotalPaise),
        openingBalanceType: 'DR',
      }));
    }
  }, [openingBills.length, openingBreakupTotalPaise]);

  const isBlockedGstStatus = Boolean(
    regFields.gstin.trim() && /cancel|suspend/i.test(regFields.gstStatus || '')
  );

  // Opening Bills Handlers
  const handleAddOpeningBill = () => {
    const today = new Date().toISOString().split('T')[0];
    setOpeningBills((prev) => [
      ...prev,
      {
        id: generateUUID(),
        store_id: storeId,
        party_id: party?.id || '',
        bill_no: '',
        bill_date: today,
        due_date: today,
        scope: 'TAX',
        original_amount_paise: 0,
        paid_amount_paise: 0,
        balance_due_paise: 0,
        status: 'UNPAID',
      },
    ]);
  };

  const handleUpdateOpeningBill = (idx: number, patch: Partial<PartyOpeningBill>) => {
    setOpeningBills((prev) =>
      prev.map((row, i) => {
        if (i !== idx) return row;
        const next = { ...row, ...patch };
        next.balance_due_paise = Math.max(0, (next.original_amount_paise || 0) - (next.paid_amount_paise || 0));
        next.status =
          next.balance_due_paise <= 0 && next.original_amount_paise > 0
            ? 'PAID'
            : (next.paid_amount_paise || 0) > 0
            ? 'PARTIAL'
            : 'UNPAID';
        return next;
      })
    );
  };

  const handleRemoveOpeningBill = (idx: number) => {
    setOpeningBills((prev) => prev.filter((_, i) => i !== idx));
  };

  // Site Handlers
  const handleAddSite = () => {
    setSiteDetails((prev) => [
      ...prev,
      {
        id: generateUUID(),
        site_name: '',
        address: '',
        gstin: '',
        contact_name: '',
        contact_phone: '',
        is_default: prev.length === 0,
      },
    ]);
  };

  // Attachment Upload with <= 150 KB Guard
  const handleDocumentUpload = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    if (file.size > MAX_ATTACHMENT_BYTES) {
      setSaveNotice({
        text: `File "${file.name}" is ${(file.size / 1024).toFixed(1)} KB, exceeding the 150 KB free-tier attachment limit. Compress the file or enter a reference number instead.`,
        type: 'error',
      });
      return;
    }

    const reader = new FileReader();
    reader.onload = () => {
      setDocumentsMeta((prev) => [
        ...prev,
        {
          id: generateUUID(),
          name: file.name,
          doc_type: 'KYC / Certificate',
          reference_no: '',
          file_size_bytes: file.size,
          mime_type: file.type,
          data_url: typeof reader.result === 'string' ? reader.result : undefined,
          uploaded_at: new Date().toISOString().split('T')[0],
        },
      ]);
    };
    reader.readAsDataURL(file);
  };

  const handleAddVehicle = () => {
    const clean = newVehicleInput.trim().toUpperCase();
    if (!clean) return;
    if (!vehicleNames.includes(clean)) {
      setVehicleNames((prev) => [...prev, clean]);
    }
    setNewVehicleInput('');
  };

  // Open WhatsApp Statement & Greeting modal (strictly English-only; ZERO Marathi fields)
  const [isSendingGreetingPdf, setIsSendingGreetingPdf] = useState(false);

  const handleOpenWhatsAppGreeting = () => {
    const recipientName = regFields.name.trim() || regFields.displayName.trim() || 'Valued Partner';
    const defaultMsg = `Dear ${recipientName},\nGreetings from ${storeName}. Please find your Account Summary Statement PDF via WhatsApp.`;
    setGreetingText(defaultMsg);
    setShowGreetingModal(true);
  };

  const sendGreetingPdfToPhone = async (
    targetPhone: string,
    existingSignedUrl?: string | null
  ): Promise<{ ok: boolean; signedUrl?: string; error?: string; popupBlocked?: boolean }> => {
    const cleanName = regFields.name.trim() || party?.name || 'Customer';
    const openBills = openingBills
      .filter((ob) => Math.max(0, Number(ob.original_amount_paise || 0) - Number(ob.paid_amount_paise || 0)) > 0)
      .map((ob) => ({
        docNumber: ob.bill_no,
        billDate: ob.bill_date,
        dueDate: ob.due_date || ob.bill_date,
        docType: ob.scope,
        totalPaise: Number(ob.original_amount_paise || 0),
        paidPaise: Number(ob.paid_amount_paise || 0),
        balanceDuePaise: Math.max(0, Number(ob.original_amount_paise || 0) - Number(ob.paid_amount_paise || 0)),
      }));

    const balPaise = Number(party?.current_balance_paise || 0);
    setIsSendingGreetingPdf(true);
    try {
      const pdfBlob = generatePartyStatementPdfBlob(
        {
          ...(party || {}),
          name: cleanName,
          legal_name: cleanName,
          ac_code: regFields.acCode || party?.ac_code || undefined,
          gstin: regFields.gstin || undefined,
          whatsapp_no: targetPhone || regFields.whatsappNo || undefined,
          marname: undefined,
          mar_address: undefined,
          office_address: regFields.officeAddress || party?.office_address || party?.address_line1 || undefined,
          city: regFields.city || undefined,
          state: regFields.state || undefined,
          pincode: regFields.pincode || undefined,
          current_balance_paise: balPaise,
        },
        activeStore || { name: storeName },
        openBills,
        []
      );

      const safeCode = sanitizeStorageDocNumber(regFields.acCode || party?.code || party?.id || 'SUMMARY');
      const res = await sendDocumentOnWhatsApp({
        storeId,
        storeName: activeStore?.trade_name || activeStore?.name || storeName,
        phone: targetPhone,
        partyId: party?.id || null,
        partyName: cleanName,
        docId: party?.id || safeCode,
        docNumber: `ACCT-${safeCode}`,
        docType: 'STATEMENT',
        amountFormatted: formatINR(Math.abs(balPaise)),
        summaryLines: greetingText
          .split('\n')
          .map((l) => l.trim())
          .filter(Boolean),
        pdfBlob,
        existingSignedUrl,
        queryClient,
        onProgress: (m) => setSaveNotice({ text: m, type: 'success' }),
      });

      if (!res.ok) {
        setSaveNotice({ text: res.error || 'No valid 10-digit WhatsApp number on file.', type: 'error' });
        return { ok: false, error: res.error };
      }
      setShowGreetingModal(false);
      setSaveNotice({
        text: res.popupBlocked
          ? `Account Summary PDF uploaded for ${cleanName} — click Open WhatsApp or Copy PDF Link.`
          : `✓ Uploaded Account Summary PDF & opened WhatsApp for ${cleanName}.`,
        type: 'success',
      });
      return {
        ok: true,
        signedUrl: res.signedUrl,
        popupBlocked: res.popupBlocked,
      };
    } finally {
      setIsSendingGreetingPdf(false);
    }
  };

  const handleSendWhatsAppGreeting = async () => {
    const cleanContacts = buildPartyContactsPayload(
      regFields.whatsappNo,
      regFields.additionalPhones,
      regFields.accountsEmail
    );
    const candidates = extractPartyPhoneNumbers(
      {
        whatsapp_no: regFields.whatsappNo,
        contacts_json: cleanContacts,
      },
      regFields.whatsappNo
    );
    if (candidates.length === 0) {
      setSaveNotice({ text: 'No valid 10-digit WhatsApp number on file.', type: 'error' });
      return;
    }
    if (candidates.length > 1) {
      setShowGreetingModal(false);
      setWaMultiCandidates(candidates);
      setShowWaMultiModal(true);
      return;
    }
    await sendGreetingPdfToPhone(candidates[0].normalized);
  };

  // Master Save Handler
  const handleSave = async () => {
    if (isReadOnlyLicense) {
      setSaveNotice({ text: 'Disabled in Read-Only Support / Restricted Mode.', type: 'error' });
      return;
    }
    const parsedParty = partySchema.safeParse({
      name: regFields.name,
      gstin: regFields.gstin.trim() || null,
      credit_limit_paise: toPaise(regFields.creditLimitRupees || '0'),
      credit_days: Math.max(0, Number(regFields.creditDays) || 0),
    });
    if (!parsedParty.success) {
      setActiveTab('INFO');
      setSaveNotice({ text: formatZodError(parsedParty.error), type: 'error' });
      return;
    }

    if (isBlockedGstStatus) {
      setSaveNotice({
        text: `Onboarding blocked: GSTIN status is "${regFields.gstStatus}". Correct or clear the GSTIN before saving.`,
        type: 'error',
      });
      return;
    }

    setIsSaving(true);
    setSaveNotice(null);

    try {
      const partyId = party?.id || generateUUID();
      const resolvedAcCode = regFields.acCode.trim() || generateNextPartyAcCode(existingParties);
      const legacyCode = party?.code || `${regFields.accountType === 'SUPPLIER' ? 'VEND' : 'CUST'}-${resolvedAcCode}`;
      const openingMagPaise = toPaise(regFields.openingBalanceRupees || '0');
      const signedOpeningPaise = regFields.openingBalanceType === 'CR' ? -openingMagPaise : openingMagPaise;
      const previousOpeningSigned = party?.opening_balance_paise || 0;
      const openingDelta = signedOpeningPaise - previousOpeningSigned;
      const updatedCurrentBalance = isNew
        ? signedOpeningPaise
        : (party?.current_balance_paise || 0) + openingDelta;

      const cleanContacts = buildPartyContactsPayload(
        regFields.whatsappNo,
        regFields.additionalPhones,
        regFields.accountsEmail
      );
      const resolvedPhone =
        regFields.whatsappNo.trim() ||
        cleanContacts.phones?.[0] ||
        '';
      const resolvedEmail =
        regFields.accountsEmail.trim() ||
        party?.email ||
        '';

      const cleanBills: PartyOpeningBill[] = openingBills
        .filter((b) => b.bill_no.trim() && sanitizePaise(b.original_amount_paise) >= 0)
        .map((b) => ({
          ...b,
          party_id: partyId,
          store_id: storeId,
          original_amount_paise: Math.max(0, sanitizePaise(b.original_amount_paise)),
          paid_amount_paise: Math.max(0, sanitizePaise(b.paid_amount_paise)),
        }));

      const cleanStation = (regFields.bookingStation || logisticsDetails.booking_station || '').trim();
      const cleanTransport = (regFields.transportName || logisticsDetails.transporter_name || '').trim();

      // Auto-save any newly entered Area name case-insensitively into areas table
      let matchedArea = areas.find(
        (a) => a.name.trim().toLowerCase() === regFields.areaName.trim().toLowerCase()
      );
      if (!matchedArea && regFields.areaName.trim()) {
        const areaRes = await upsertAreaAutoSave(storeId, regFields.areaName.trim(), {
          city: regFields.city || regFields.mainArea || null,
          districtName: regFields.mainArea || regFields.city || null,
          existingAreas: areas,
        });
        if (areaRes.area) {
          matchedArea = areaRes.area;
          queryClient.setQueryData<CachedArea[]>(['areas', storeId], (prev = []) =>
            prev.some((a) => a.id === areaRes.area!.id)
              ? prev
              : [...prev, areaRes.area!].sort((a, b) => a.name.localeCompare(b.name))
          );
          void queryClient.invalidateQueries({ queryKey: ['areas', storeId] });
        }
      }

      const finalAreaName = matchedArea?.name || regFields.areaName.trim();
      const fullAddressCombined =
        regFields.officeAddress.trim() ||
        [finalAreaName, regFields.city.trim(), regFields.state.trim(), regFields.pincode.trim()]
          .filter(Boolean)
          .join(', ');

      const matchedRoute = matchedArea
        ? routes.find((r) =>
            (r.area_ids || []).some((aid) => aid.toLowerCase() === matchedArea!.id.toLowerCase())
          )
        : undefined;

      const savedParty: CachedParty = {
        ...(party || {}),
        id: partyId,
        store_id: storeId,
        code: legacyCode,
        ac_code: resolvedAcCode,
        short_code: regFields.shortCode.trim() || undefined,
        name: regFields.name.trim(),
        display_name: undefined,
        trade_name: regFields.name.trim(),
        legal_name: regFields.name.trim(),
        party_type: regFields.accountType,
        account_type: regFields.accountType,
        group_name: regFields.accountType === 'SUPPLIER' ? 'Sundry Creditors' : 'Sundry Debtors',
        category: undefined,
        goods_or_service: 'GOODS',
        grade: '0',
        account_status: regFields.accountStatus,
        is_blacklisted: regFields.accountStatus === 'BLACKLISTED',
        credit_hold: Boolean(party?.credit_hold),
        marathi_enabled: regFields.marathiEnabled,
        marname: regFields.marname.trim() || undefined,
        mar_address: regFields.marAddress.trim() || undefined,
        route_id: matchedRoute?.id || party?.route_id || undefined,
        area_id: matchedArea?.id || party?.area_id || undefined,
        main_area: undefined,
        district_name: regFields.city.trim() || undefined,
        area_name: finalAreaName || undefined,
        office_address: regFields.officeAddress.trim() || undefined,
        address_line1: regFields.officeAddress.trim() || undefined,
        residence_address: undefined,
        city: regFields.city.trim() || undefined,
        state: regFields.state.trim() || undefined,
        state_code: regFields.stateCode.trim() || '27',
        pincode: regFields.pincode.trim() || undefined,
        booking_station: cleanStation || undefined,
        transport_name: cleanTransport || undefined,
        salesperson_id: regFields.salespersonId.trim() || undefined,
        salesperson_name: regFields.salespersonName.trim() || undefined,
        default_salesman_id: regFields.salespersonId.trim() || undefined,
        billing_address: fullAddressCombined || regFields.officeAddress.trim() || undefined,
        shipping_address: siteDetails.find((s) => s.is_default)?.address || fullAddressCombined || undefined,
        shipping_same_as_billing: siteDetails.length === 0,
        phone: resolvedPhone || undefined,
        whatsapp_no: regFields.whatsappNo.trim() || resolvedPhone || undefined,
        email: resolvedEmail || undefined,
        contacts_json: cleanContacts,
        gst_type: regFields.gstType,
        gstin: regFields.gstin.trim().toUpperCase() || undefined,
        gst_status: regFields.gstin.trim() ? regFields.gstStatus || 'ACTIVE' : 'UNREGISTERED',
        einvoice_enabled: Boolean(regFields.gstin.trim() && regFields.einvoiceEnabled),
        logo_url: undefined,
        pan_no: regFields.panNo.trim().toUpperCase() || undefined,
        gid_no: undefined,
        fssai_no: undefined,
        firm_reg_no: undefined,
        tcs_applicable: regFields.tcsApplicable,
        credit_limit_paise: Math.max(0, sanitizePaise(toPaise(regFields.creditLimitRupees || '0'))),
        credit_days: Math.max(0, Math.trunc(sanitizeNumber(regFields.creditDays, 0))),
        credit_limit_days: Math.max(0, Math.trunc(sanitizeNumber(regFields.creditDays, 0))),
        followup_days: Math.max(0, Math.trunc(sanitizeNumber(regFields.followupDays, 0))),
        opening_balance_paise: sanitizePaise(signedOpeningPaise),
        opening_balance_type: regFields.openingBalanceType,
        current_balance_paise: sanitizePaise(updatedCurrentBalance),
        pricing_tier: regFields.pricingTier,
        tips: regFields.tips.trim() || undefined,
        bank_details: bankDetails,
        logistics_details: {
          ...logisticsDetails,
          transporter_name: cleanTransport || undefined,
          booking_station: cleanStation,
        },
        site_details: siteDetails,
        other_details: otherDetails,
        documents_meta: documentsMeta,
        vehicle_names: vehicleNames,
        promotional_prefs: promotionalPrefs,
        opening_bills: cleanBills,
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
      void queryClient.invalidateQueries({ queryKey: ['bill-wise-outstanding', storeId, savedParty.id] });

      setSaveNotice({
        text: `Party saved: "${savedParty.name}" (A/C ${resolvedAcCode}).`,
        type: 'success',
      });
      onSaved(savedParty);
      if (isNew) {
        setTimeout(() => {
          firstCompanyInputRef.current?.focus();
        }, 40);
      }
    } catch (err: any) {
      setSaveNotice({ text: formatUserError(err).message, type: 'error' });
    } finally {
      setIsSaving(false);
    }
  };

  const handleConfirmDeleteParty = async () => {
    if (!party || isDeleting) return;
    setIsDeleting(true);
    setSaveNotice(null);
    try {
      const res = await deletePartyAtomic(party.id, storeId);
      if (!res.success) {
        setSaveNotice({
          text: res.error || 'Could not delete party account. Check balances and permissions.',
          type: 'error',
        });
        setShowDeleteConfirm(false);
        return;
      }
      setShowDeleteConfirm(false);
      await syncAccountingState(queryClient, storeId, {
        partyId: party.id,
        scope: 'PARTY_DELETED',
      });
      onDeleted?.(party.id);
    } catch (err: any) {
      setSaveNotice({ text: formatUserError(err).message, type: 'error' });
      setShowDeleteConfirm(false);
    } finally {
      setIsDeleting(false);
    }
  };

  const tabs: { key: PartyTabKey; label: string; icon: React.ReactNode; badge?: string }[] = [
    { key: 'INFO', label: 'Info', icon: <User className="w-3.5 h-3.5" /> },
    {
      key: 'OPENING',
      label: 'Opening Bills',
      icon: <FileSpreadsheet className="w-3.5 h-3.5" />,
      badge: openingBills.length > 0 ? String(openingBills.length) : undefined,
    },
    { key: 'BANK', label: 'Bank Details', icon: <Landmark className="w-3.5 h-3.5" /> },
    { key: 'LOGISTICS', label: 'Logistics', icon: <Truck className="w-3.5 h-3.5" /> },
    {
      key: 'SITES',
      label: 'Sites & Docs',
      icon: <MapPin className="w-3.5 h-3.5" />,
      badge:
        siteDetails.length + documentsMeta.length > 0
          ? String(siteDetails.length + documentsMeta.length)
          : undefined,
    },
  ];

  return (
    <div
      ref={editorContainerRef}
      data-enter-container="true"
      onKeyDown={(e) => {
        if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') {
          e.preventDefault();
          void handleSave();
          return;
        }
        handleFormEnterNavigation(e, editorContainerRef.current);
      }}
      className="mas-editor-surface w-full flex-1 flex flex-col min-h-0 bg-[#F8FAFC]"
    >
      {/* Horizontally Scrollable Underlined Tab Navigation (Standalone fallback when not controlled by parent 7-tab strip) */}
      {!hideTabBar && (
        <div className="bg-white border-b border-[#E2E8F0] px-4 flex items-center gap-5 mas-scroll-x shrink-0">
          {tabs.map((t) => {
            const isActive = activeTab === t.key;
            return (
              <button
                key={t.key}
                type="button"
                tabIndex={-1}
                data-enter-skip="true"
                onClick={() => handleSelectTab(t.key)}
                className={`min-h-[44px] lg:min-h-[40px] px-1 py-2 text-xs font-semibold flex items-center gap-1.5 border-b-2 whitespace-nowrap transition-colors duration-150 cursor-pointer shrink-0 ${
                  isActive
                    ? 'border-[#2563EB] text-[#2563EB]'
                    : 'border-transparent text-[#475569] hover:text-[#0F172A]'
                }`}
              >
                {t.icon}
                <span>{t.label}</span>
                {t.badge && (
                  <span
                    className={`px-1.5 py-0.2 rounded text-[11px] font-mono tabular-nums ${
                      isActive ? 'bg-[#EFF6FF] text-[#2563EB]' : 'bg-[#F1F5F9] text-[#475569]'
                    }`}
                  >
                    {t.badge}
                  </span>
                )}
              </button>
            );
          })}
        </div>
      )}

      {/* Sub-navigation inside grouped "Bank & Logistics" tab when parent renders unified 7-tab strip */}
      {hideTabBar && (activeTab === 'BANK' || activeTab === 'LOGISTICS' || activeTab === 'SITES') && (
        <div className="bg-white border-b border-[#E2E8F0] px-4 py-2 flex flex-wrap items-center gap-2 shrink-0">
          <span className="text-[11px] font-semibold text-[#475569] uppercase tracking-wider mr-1">
            Section:
          </span>
          {(
            [
              { key: 'BANK' as PartyTabKey, label: 'Bank Details', icon: <Landmark className="w-3.5 h-3.5" /> },
              { key: 'LOGISTICS' as PartyTabKey, label: 'Transport & Logistics', icon: <Truck className="w-3.5 h-3.5" /> },
              {
                key: 'SITES' as PartyTabKey,
                label: `Sites & Docs${siteDetails.length + documentsMeta.length > 0 ? ` (${siteDetails.length + documentsMeta.length})` : ''}`,
                icon: <MapPin className="w-3.5 h-3.5" />,
              },
            ]
          ).map((sub) => {
            const subActive = activeTab === sub.key;
            return (
              <button
                key={sub.key}
                type="button"
                tabIndex={-1}
                data-enter-skip="true"
                onClick={() => handleSelectTab(sub.key)}
                className={`min-h-[40px] lg:h-9 px-3 rounded-[6px] border text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer transition-colors ${
                  subActive
                    ? 'bg-[#EFF6FF] border-[#2563EB] text-[#2563EB]'
                    : 'bg-white border-[#E2E8F0] text-[#475569] hover:bg-[#F8FAFC] hover:text-[#0F172A]'
                }`}
              >
                {sub.icon}
                <span>{sub.label}</span>
              </button>
            );
          })}
        </div>
      )}

      {/* Save / Validation Banner */}
      {saveNotice && (
        <div
          className={`px-4 py-2 text-xs font-semibold border-b flex items-center justify-between shrink-0 ${
            saveNotice.type === 'error'
              ? 'bg-red-50 text-red-800 border-red-200'
              : 'bg-emerald-50 text-emerald-900 border-emerald-200'
          }`}
        >
          <div className="flex items-center space-x-2">
            {saveNotice.type === 'error' ? (
              <AlertCircle className="w-4 h-4 shrink-0" />
            ) : (
              <CheckCircle2 className="w-4 h-4 shrink-0" />
            )}
            <span>{saveNotice.text}</span>
          </div>
          <button type="button" tabIndex={-1} data-enter-skip="true" onClick={() => setSaveNotice(null)} className="hover:opacity-70">
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      )}

      {/* Scrollable Active Tab Form Body */}
      <div className="flex-1 overflow-y-auto p-4 space-y-4">
        {/* ======================== TAB 1: PROFILE & GST (SHARED 6-SECTION REGISTRATION FORM) ======================== */}
        {activeTab === 'INFO' && (
          <PartyRegistrationForm
            key={party?.id || 'new'}
            party={party}
            existingParties={existingParties}
            storeId={storeId}
            fields={regFields}
            onFieldsChange={setRegFields}
            openingBills={openingBills}
            firstInputRef={firstCompanyInputRef}
            onBookingStationSync={(station) =>
              setLogisticsDetails((prev) => ({ ...prev, booking_station: station }))
            }
            onTransportNameSync={(transport) =>
              setLogisticsDetails((prev) => ({ ...prev, transporter_name: transport }))
            }
          />
        )}

        {/* ======================== TAB 2: BANK ACCOUNT DET ======================== */}
        {activeTab === 'BANK' && (
          <div className="bg-white border border-slate-300 rounded-lg p-5 shadow-flat-sm w-full space-y-4 text-xs">
            <div className="text-sm font-bold text-slate-900 border-b border-slate-200 pb-2">
              Party Bank Account Details
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div>
                <label className="block text-[11px] font-bold text-slate-700 mb-1">Bank Name</label>
                <input
                  type="text"
                  value={bankDetails.bank_name || ''}
                  onChange={(e) => setBankDetails((p) => ({ ...p, bank_name: e.target.value }))}
                  placeholder="e.g. HDFC Bank / State Bank of India"
                  className="w-full px-3 py-2 border border-slate-300 rounded"
                />
              </div>
              <div>
                <label className="block text-[11px] font-bold text-slate-700 mb-1">Account Number</label>
                <input
                  type="text"
                  value={bankDetails.account_no || ''}
                  onChange={(e) => setBankDetails((p) => ({ ...p, account_no: e.target.value }))}
                  placeholder="Bank Account No"
                  className="w-full px-3 py-2 border border-slate-300 rounded font-mono font-bold"
                />
              </div>
              <div>
                <label className="block text-[11px] font-bold text-slate-700 mb-1">IFSC Code</label>
                <input
                  type="text"
                  value={bankDetails.ifsc || ''}
                  onChange={(e) => setBankDetails((p) => ({ ...p, ifsc: e.target.value.toUpperCase() }))}
                  placeholder="e.g. HDFC0000123"
                  className="w-full px-3 py-2 border border-slate-300 rounded font-mono uppercase"
                />
              </div>
              <div>
                <label className="block text-[11px] font-bold text-slate-700 mb-1">Branch Name</label>
                <input
                  type="text"
                  value={bankDetails.branch || ''}
                  onChange={(e) => setBankDetails((p) => ({ ...p, branch: e.target.value }))}
                  placeholder="Branch City / Locality"
                  className="w-full px-3 py-2 border border-slate-300 rounded"
                />
              </div>
              <div className="sm:col-span-2">
                <label className="block text-[11px] font-bold text-slate-700 mb-1">UPI ID (For Payouts / Refunds)</label>
                <input
                  type="text"
                  value={bankDetails.upi_id || ''}
                  onChange={(e) => setBankDetails((p) => ({ ...p, upi_id: e.target.value }))}
                  placeholder="partyname@hdfcbank"
                  className="w-full px-3 py-2 border border-slate-300 rounded font-mono"
                />
              </div>
            </div>
          </div>
        )}

        {/* ======================== TAB 3: OPENING BILL-WISE BREAKUP ======================== */}
        {activeTab === 'OPENING' && (
          <div className="bg-white border border-slate-300 rounded-lg p-5 shadow-flat-sm space-y-4 text-xs">
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200 pb-3">
              <div>
                <h3 className="text-sm font-bold text-slate-900">
                  Bill-Wise Opening Breakup (Historical Unpaid Bills)
                </h3>
                <p className="text-[11px] text-slate-500">
                  Add prior historical Tax Invoices or Estimate Memos pending before go-live. Total auto-sums into Opening Balance and feeds F6 bill settlement.
                </p>
              </div>
              <div className="flex items-center space-x-3">
                <div className="bg-blue-50 border border-blue-200 px-3 py-1 rounded text-right">
                  <div className="text-[10px] text-blue-700 uppercase font-bold">Total Pending Breakup</div>
                  <div className="font-mono font-bold text-sm text-blue-900">
                    {formatINR(openingBreakupTotalPaise)} Dr
                  </div>
                </div>
                <button
                  type="button"
                  tabIndex={-1}
                  data-enter-skip="true"
                  onClick={handleAddOpeningBill}
                  className="px-3 py-2 bg-blue-600 hover:bg-blue-700 text-white rounded font-bold flex items-center space-x-1 cursor-pointer"
                >
                  <Plus className="w-3.5 h-3.5" />
                  <span>Add Opening Bill</span>
                </button>
              </div>
            </div>

            {isLoadingOpeningBills ? (
              <SkeletonLoader variant="table" rows={4} columns={6} />
            ) : openingBills.length === 0 ? (
              <div className="py-10 text-center border border-dashed border-slate-300 rounded-lg text-slate-500">
                No historical bill-wise breakup rows defined. Manual Opening Balance ({formatINR(toPaise(regFields.openingBalanceRupees || '0'))} {regFields.openingBalanceType}) will be used.
              </div>
            ) : (
              <div className="border border-slate-200 rounded-lg overflow-hidden">
                <table className="w-full text-left border-collapse text-xs">
                  <thead className="bg-slate-100 text-slate-700 font-bold text-[11px] border-b border-slate-200">
                    <tr>
                      <th className="py-2 px-3">Bill No</th>
                      <th className="py-2 px-3">Bill Date</th>
                      <th className="py-2 px-3">Due Date</th>
                      <th className="py-2 px-3">Scope</th>
                      <th className="py-2 px-3 text-right">Original Amount (₹)</th>
                      <th className="py-2 px-3 text-right">Paid (₹)</th>
                      <th className="py-2 px-3 text-right">Pending Due (₹)</th>
                      <th className="py-2 px-2 text-center w-12">Del</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {openingBills.map((bill, idx) => {
                      const pendingPaise = Math.max(0, (bill.original_amount_paise || 0) - (bill.paid_amount_paise || 0));
                      return (
                        <tr key={bill.id || idx} className="hover:bg-slate-50">
                          <td className="p-2">
                            <input
                              type="text"
                              value={bill.bill_no}
                              onChange={(e) => handleUpdateOpeningBill(idx, { bill_no: e.target.value })}
                              placeholder="INV/25-26/104"
                              className="w-full px-2 py-1 border border-slate-300 rounded font-mono font-bold"
                            />
                          </td>
                          <td className="p-2">
                            <input
                              type="date"
                              value={bill.bill_date}
                              onChange={(e) => handleUpdateOpeningBill(idx, { bill_date: e.target.value })}
                              className="w-full px-2 py-1 border border-slate-300 rounded font-mono"
                            />
                          </td>
                          <td className="p-2">
                            <input
                              type="date"
                              value={bill.due_date || ''}
                              onChange={(e) => handleUpdateOpeningBill(idx, { due_date: e.target.value })}
                              className="w-full px-2 py-1 border border-slate-300 rounded font-mono"
                            />
                          </td>
                          <td className="p-2">
                            <AutoCompleteInput
                              ariaLabel="Opening Bill Scope"
                              value={bill.scope}
                              allowCustom={false}
                              options={[
                                { value: 'TAX', label: 'Tax Invoice' },
                                { value: 'MEMO', label: 'Estimate Memo' },
                              ]}
                              onChange={(val) =>
                                handleUpdateOpeningBill(idx, { scope: (val as 'TAX' | 'MEMO') || 'TAX' })
                              }
                              className="w-full px-2 py-1 border border-slate-300 rounded bg-white font-semibold"
                            />
                          </td>
                          <td className="p-2">
                            <input
                              type="number"
                              min="0"
                              step="any"
                              value={toRupees(bill.original_amount_paise || 0)}
                              onChange={(e) =>
                                handleUpdateOpeningBill(idx, {
                                  original_amount_paise: toPaise(parseFloat(e.target.value) || 0),
                                })
                              }
                              className="w-full px-2 py-1 border border-slate-300 rounded font-mono font-bold text-right"
                            />
                          </td>
                          <td className="p-2">
                            <input
                              type="number"
                              min="0"
                              step="any"
                              value={toRupees(bill.paid_amount_paise || 0)}
                              onChange={(e) =>
                                handleUpdateOpeningBill(idx, {
                                  paid_amount_paise: toPaise(parseFloat(e.target.value) || 0),
                                })
                              }
                              className="w-full px-2 py-1 border border-slate-300 rounded font-mono text-right text-emerald-700"
                            />
                          </td>
                          <td className="p-2 text-right font-mono font-bold text-amber-800">
                            {formatINR(pendingPaise)}
                          </td>
                          <td className="p-2 text-center">
                            <button
                              type="button"
                              tabIndex={-1}
                              data-enter-skip="true"
                              disabled={(bill.paid_amount_paise || 0) > 0}
                              onClick={() => handleRemoveOpeningBill(idx)}
                              className="text-slate-400 hover:text-red-600 disabled:opacity-30 cursor-pointer"
                              title={(bill.paid_amount_paise || 0) > 0 ? 'Cannot remove partially paid bill' : 'Delete row'}
                            >
                              <Trash2 className="w-4 h-4" />
                            </button>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        )}

        {/* ======================== TAB 4: LOGISTICS ======================== */}
        {activeTab === 'LOGISTICS' && (
          <div className="bg-white border border-slate-300 rounded-lg p-5 shadow-flat-sm max-w-3xl space-y-4 text-xs">
            <div className="text-sm font-bold text-slate-900 border-b border-slate-200 pb-2">
              Transport & Dispatch Logistics
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div>
                <label className="block text-[11px] font-bold text-slate-700 mb-1">Transport Name</label>
                <input
                  type="text"
                  value={regFields.transportName}
                  onChange={(e) => {
                    const v = e.target.value;
                    setRegFields((p) => ({ ...p, transportName: v }));
                    setLogisticsDetails((p) => ({ ...p, transporter_name: v }));
                  }}
                  placeholder="e.g. VRL Logistics / Mahajan Transport"
                  className="w-full px-3 py-2 border border-slate-300 rounded"
                />
              </div>
              <div>
                <label className="block text-[11px] font-bold text-slate-700 mb-1">Transport Mode</label>
                <AutoCompleteInput
                  ariaLabel="Transport Mode"
                  value={logisticsDetails.transport_mode || 'Road'}
                  allowCustom={false}
                  options={[
                    { value: 'Road', label: 'Road (Tempo / Truck)' },
                    { value: 'Rail', label: 'Rail / Parcel' },
                    { value: 'Air', label: 'Air Express' },
                    { value: 'Courier', label: 'Courier' },
                    { value: 'Self Pickup', label: 'Customer Self Pickup' },
                  ]}
                  onChange={(val) =>
                    setLogisticsDetails((p) => ({ ...p, transport_mode: val || 'Road' }))
                  }
                  className="w-full px-3 py-2 border border-slate-300 rounded bg-white font-semibold"
                />
              </div>
              <div className="sm:col-span-2">
                <label className="block text-[11px] font-bold text-slate-700 mb-1">Booking Station (LR Destination)</label>
                <input
                  type="text"
                  value={regFields.bookingStation}
                  onChange={(e) => {
                    const val = e.target.value;
                    setRegFields((prev) => ({ ...prev, bookingStation: val }));
                    setLogisticsDetails((p) => ({ ...p, booking_station: val }));
                  }}
                  placeholder="Transport booking station / godown drop point"
                  className="w-full px-3 py-2 border border-slate-300 rounded"
                />
              </div>
              <div className="sm:col-span-2">
                <label className="block text-[11px] font-bold text-slate-700 mb-1">Delivery Instructions</label>
                <textarea
                  rows={3}
                  value={logisticsDetails.delivery_instructions || ''}
                  onChange={(e) => setLogisticsDetails((p) => ({ ...p, delivery_instructions: e.target.value }))}
                  placeholder="Packing notes, unloading timing, gate pass requirements..."
                  className="w-full px-3 py-2 border border-slate-300 rounded"
                />
              </div>
            </div>
          </div>
        )}

        {/* ======================== TAB 5: SITES, DOCS & VEHICLES ======================== */}
        {activeTab === 'SITES' && (
          <div className="space-y-4">
          <div className="bg-white border border-[#E2E8F0] rounded-xl p-5 shadow-[0_1px_3px_rgba(15,23,42,0.04)] space-y-4 text-xs">
            <div className="flex items-center justify-between border-b border-slate-200 pb-3">
              <div>
                <h3 className="text-sm font-bold text-slate-900">Shipping & Delivery Branch Sites</h3>
                <p className="text-[11px] text-slate-500">
                  Manage multiple project sites, warehouses, or retail branches with optional site-level GSTINs.
                </p>
              </div>
              <button
                type="button"
                tabIndex={-1}
                data-enter-skip="true"
                onClick={handleAddSite}
                className="px-3 py-1.5 bg-blue-600 hover:bg-blue-700 text-white rounded font-bold flex items-center space-x-1 cursor-pointer"
              >
                <Plus className="w-3.5 h-3.5" />
                <span>Add Site</span>
              </button>
            </div>

            {siteDetails.length === 0 ? (
              <div className="py-8 text-center border border-dashed border-slate-300 rounded text-slate-500">
                No extra shipping sites configured. Default billing/office address will be used.
              </div>
            ) : (
              <div className="space-y-3">
                {siteDetails.map((site, idx) => (
                  <div key={site.id || idx} className="border border-slate-200 rounded-lg p-3 bg-slate-50/70 space-y-2">
                    <div className="grid grid-cols-1 sm:grid-cols-4 gap-2">
                      <input
                        type="text"
                        placeholder="Site / Branch Name *"
                        value={site.site_name}
                        onChange={(e) =>
                          setSiteDetails((prev) =>
                            prev.map((s, i) => (i === idx ? { ...s, site_name: e.target.value } : s))
                          )
                        }
                        className="px-2.5 py-1.5 border border-slate-300 bg-white rounded font-semibold"
                      />
                      <input
                        type="text"
                        placeholder="Site GSTIN (optional)"
                        maxLength={15}
                        value={site.gstin || ''}
                        onChange={(e) =>
                          setSiteDetails((prev) =>
                            prev.map((s, i) => (i === idx ? { ...s, gstin: e.target.value.toUpperCase() } : s))
                          )
                        }
                        className="px-2.5 py-1.5 border border-slate-300 bg-white rounded font-mono uppercase"
                      />
                      <input
                        type="text"
                        placeholder="Site Contact Name"
                        value={site.contact_name || ''}
                        onChange={(e) =>
                          setSiteDetails((prev) =>
                            prev.map((s, i) => (i === idx ? { ...s, contact_name: e.target.value } : s))
                          )
                        }
                        className="px-2.5 py-1.5 border border-slate-300 bg-white rounded"
                      />
                      <input
                        type="text"
                        placeholder="Site Phone"
                        value={site.contact_phone || ''}
                        onChange={(e) =>
                          setSiteDetails((prev) =>
                            prev.map((s, i) => (i === idx ? { ...s, contact_phone: e.target.value } : s))
                          )
                        }
                        className="px-2.5 py-1.5 border border-slate-300 bg-white rounded font-mono"
                      />
                    </div>
                    <div className="flex items-center gap-3">
                      <input
                        type="text"
                        placeholder="Full Site Delivery Address"
                        value={site.address}
                        onChange={(e) =>
                          setSiteDetails((prev) =>
                            prev.map((s, i) => (i === idx ? { ...s, address: e.target.value } : s))
                          )
                        }
                        className="flex-1 px-2.5 py-1.5 border border-slate-300 bg-white rounded"
                      />
                      <label className="flex items-center space-x-1.5 font-semibold text-slate-700 cursor-pointer shrink-0">
                        <input
                          type="checkbox"
                          checked={Boolean(site.is_default)}
                          onChange={(e) =>
                            setSiteDetails((prev) =>
                              prev.map((s, i) => ({
                                ...s,
                                is_default: i === idx ? e.target.checked : false,
                              }))
                            )
                          }
                        />
                        <span>Default Ship-To</span>
                      </label>
                      <button
                        type="button"
                        tabIndex={-1}
                        data-enter-skip="true"
                        onClick={() => setSiteDetails((prev) => prev.filter((_, i) => i !== idx))}
                        className="text-red-600 hover:bg-red-50 p-1 rounded cursor-pointer"
                      >
                        <Trash2 className="w-4 h-4" />
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>

          {/* Section 2: Other Details & Document Attachments */}
          <div className="space-y-4 text-xs">
            <div className="bg-white border border-slate-300 rounded-lg p-5 shadow-flat-sm space-y-3">
              <div className="text-sm font-bold text-slate-900 border-b border-slate-200 pb-2">
                Other Statutory Licenses & Details
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
                <div>
                  <label className="block text-[11px] font-bold text-slate-700 mb-1">MSME / Udyam No</label>
                  <input
                    type="text"
                    value={otherDetails.msme_no || ''}
                    onChange={(e) => setOtherDetails((p) => ({ ...p, msme_no: e.target.value.toUpperCase() }))}
                    className="w-full px-2.5 py-1.5 border border-slate-300 rounded font-mono"
                  />
                </div>
                <div>
                  <label className="block text-[11px] font-bold text-slate-700 mb-1">TAN No</label>
                  <input
                    type="text"
                    value={otherDetails.tan_no || ''}
                    onChange={(e) => setOtherDetails((p) => ({ ...p, tan_no: e.target.value.toUpperCase() }))}
                    className="w-full px-2.5 py-1.5 border border-slate-300 rounded font-mono"
                  />
                </div>
                <div>
                  <label className="block text-[11px] font-bold text-slate-700 mb-1">CIN No</label>
                  <input
                    type="text"
                    value={otherDetails.cin_no || ''}
                    onChange={(e) => setOtherDetails((p) => ({ ...p, cin_no: e.target.value.toUpperCase() }))}
                    className="w-full px-2.5 py-1.5 border border-slate-300 rounded font-mono"
                  />
                </div>
                <div>
                  <label className="block text-[11px] font-bold text-slate-700 mb-1">Shop Act / Trade License</label>
                  <input
                    type="text"
                    value={otherDetails.trade_license || ''}
                    onChange={(e) => setOtherDetails((p) => ({ ...p, trade_license: e.target.value }))}
                    className="w-full px-2.5 py-1.5 border border-slate-300 rounded font-mono"
                  />
                </div>
              </div>
              <div>
                <label className="block text-[11px] font-bold text-slate-700 mb-1">Custom Notes / Terms</label>
                <textarea
                  rows={2}
                  value={otherDetails.custom_notes || ''}
                  onChange={(e) => setOtherDetails((p) => ({ ...p, custom_notes: e.target.value }))}
                  className="w-full px-2.5 py-1.5 border border-slate-300 rounded"
                />
              </div>
            </div>

            <div className="bg-white border border-slate-300 rounded-lg p-5 shadow-flat-sm space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200 pb-2">
                <div>
                  <div className="text-sm font-bold text-slate-900">Document Attachments (KYC / GST Certificate)</div>
                  <div className="text-[11px] text-slate-500">
                    Lightweight attachments strictly capped at <strong>150 KB</strong> per file to stay within free storage limits.
                  </div>
                </div>
                <div className="flex items-center space-x-2">
                  <button
                    type="button"
                    tabIndex={-1}
                    data-enter-skip="true"
                    onClick={() =>
                      setDocumentsMeta((prev) => [
                        ...prev,
                        {
                          id: generateUUID(),
                          name: 'GST Certificate Reference',
                          doc_type: 'GST Certificate',
                          reference_no: regFields.gstin || '',
                          uploaded_at: new Date().toISOString().split('T')[0],
                        },
                      ])
                    }
                    className="px-2.5 py-1.5 border border-slate-300 bg-white hover:bg-slate-100 rounded font-semibold cursor-pointer"
                  >
                    + Add Ref Entry
                  </button>
                  <label className="px-3 py-1.5 bg-blue-600 hover:bg-blue-700 text-white rounded font-bold flex items-center space-x-1 cursor-pointer">
                    <Upload className="w-3.5 h-3.5" />
                    <span>Upload (&le;150 KB)</span>
                    <input
                      type="file"
                      accept=".pdf,.png,.jpg,.jpeg,.webp"
                      onChange={handleDocumentUpload}
                      className="hidden"
                    />
                  </label>
                </div>
              </div>

              {documentsMeta.length === 0 ? (
                <div className="py-6 text-center text-slate-500 border border-dashed border-slate-300 rounded">
                  No KYC documents or references attached yet.
                </div>
              ) : (
                <div className="space-y-2">
                  {documentsMeta.map((doc, idx) => (
                    <div
                      key={doc.id || idx}
                      className="flex flex-wrap items-center gap-2 p-2.5 border border-slate-200 rounded bg-slate-50"
                    >
                      <input
                        type="text"
                        value={doc.name}
                        onChange={(e) =>
                          setDocumentsMeta((prev) =>
                            prev.map((d, i) => (i === idx ? { ...d, name: e.target.value } : d))
                          )
                        }
                        placeholder="Document Name"
                        className="flex-1 min-w-[160px] px-2 py-1 border border-slate-300 bg-white rounded font-semibold"
                      />
                      <div className="min-w-[160px]">
                        <AutoCompleteInput
                          ariaLabel="Document Type"
                          value={doc.doc_type}
                          allowCustom={false}
                          options={[
                            { value: 'GST Certificate', label: 'GST Certificate' },
                            { value: 'PAN Card', label: 'PAN Card' },
                            { value: 'Aadhaar / KYC', label: 'Aadhaar / KYC' },
                            { value: 'Cancelled Cheque', label: 'Cancelled Cheque' },
                            { value: 'KYC / Certificate', label: 'KYC / Certificate' },
                            { value: 'Other', label: 'Other' },
                          ]}
                          onChange={(val) =>
                            setDocumentsMeta((prev) =>
                              prev.map((d, i) => (i === idx ? { ...d, doc_type: val || 'Other' } : d))
                            )
                          }
                          className="px-2 py-1 border border-slate-300 bg-white rounded"
                        />
                      </div>
                      <input
                        type="text"
                        value={doc.reference_no || ''}
                        onChange={(e) =>
                          setDocumentsMeta((prev) =>
                            prev.map((d, i) => (i === idx ? { ...d, reference_no: e.target.value } : d))
                          )
                        }
                        placeholder="Ref / Certificate No"
                        className="w-40 px-2 py-1 border border-slate-300 bg-white rounded font-mono"
                      />
                      {doc.file_size_bytes && (
                        <span className="text-[10px] font-mono text-slate-500">
                          {(doc.file_size_bytes / 1024).toFixed(1)} KB
                        </span>
                      )}
                      {doc.data_url && (
                        <a
                          href={doc.data_url}
                          download={doc.name}
                          className="text-blue-600 font-bold hover:underline px-1.5"
                        >
                          Download
                        </a>
                      )}
                      <button
                        type="button"
                        tabIndex={-1}
                        data-enter-skip="true"
                        onClick={() => setDocumentsMeta((prev) => prev.filter((_, i) => i !== idx))}
                        className="text-red-600 hover:bg-red-100 p-1 rounded cursor-pointer"
                      >
                        <Trash2 className="w-4 h-4" />
                      </button>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>

          {/* Section 3: Regular Delivery Vehicles & Promotional */}
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-4 text-xs">
            {/* Regular Delivery Vehicles */}
            <div className="bg-white border border-slate-300 rounded-lg p-5 shadow-flat-sm space-y-3">
              <div className="text-sm font-bold text-slate-900 border-b border-slate-200 pb-2">
                Regular Delivery Vehicles
              </div>
              <div className="flex space-x-2">
                <input
                  type="text"
                  value={newVehicleInput}
                  onChange={(e) => setNewVehicleInput(e.target.value.toUpperCase())}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') {
                      e.preventDefault();
                      handleAddVehicle();
                    }
                  }}
                  placeholder="e.g. MH-12-AB-4321 (Ashok Leyland)"
                  className="flex-1 px-3 py-1.5 border border-slate-300 rounded font-mono uppercase font-bold"
                />
                <button
                  type="button"
                  tabIndex={-1}
                  data-enter-skip="true"
                  onClick={handleAddVehicle}
                  className="px-3 py-1.5 bg-blue-600 hover:bg-blue-700 text-white rounded font-bold cursor-pointer"
                >
                  Add Vehicle
                </button>
              </div>
              {vehicleNames.length === 0 ? (
                <div className="py-6 text-center text-slate-500 border border-dashed border-slate-300 rounded">
                  No regular vehicle numbers saved yet.
                </div>
              ) : (
                <div className="flex flex-wrap gap-2">
                  {vehicleNames.map((v, idx) => (
                    <span
                      key={`${v}-${idx}`}
                      className="inline-flex items-center space-x-1.5 bg-slate-100 border border-slate-300 px-2.5 py-1 rounded font-mono font-bold text-slate-800"
                    >
                      <span>{v}</span>
                      <button
                        type="button"
                        tabIndex={-1}
                        data-enter-skip="true"
                        onClick={() => setVehicleNames((prev) => prev.filter((_, i) => i !== idx))}
                        className="text-slate-400 hover:text-red-600 cursor-pointer"
                      >
                        <X className="w-3.5 h-3.5" />
                      </button>
                    </span>
                  ))}
                </div>
              )}
            </div>

            {/* Promotional & Festival Preferences */}
            <div className="bg-white border border-slate-300 rounded-lg p-5 shadow-flat-sm space-y-3">
              <div className="text-sm font-bold text-slate-900 border-b border-slate-200 pb-2">
                Promotional & Greeting Preferences
              </div>
              <div className="grid grid-cols-2 gap-2.5">
                <label className="flex items-center space-x-2 p-2 rounded border border-slate-200 cursor-pointer hover:bg-slate-50">
                  <input
                    type="checkbox"
                    checked={Boolean(promotionalPrefs.whatsapp_opt_in)}
                    onChange={(e) =>
                      setPromotionalPrefs((p) => ({ ...p, whatsapp_opt_in: e.target.checked }))
                    }
                  />
                  <span className="font-semibold">WhatsApp Updates Opt-In</span>
                </label>
                <label className="flex items-center space-x-2 p-2 rounded border border-slate-200 cursor-pointer hover:bg-slate-50">
                  <input
                    type="checkbox"
                    checked={Boolean(promotionalPrefs.email_opt_in)}
                    onChange={(e) =>
                      setPromotionalPrefs((p) => ({ ...p, email_opt_in: e.target.checked }))
                    }
                  />
                  <span className="font-semibold">Email Broadcasts Opt-In</span>
                </label>
                <label className="flex items-center space-x-2 p-2 rounded border border-slate-200 cursor-pointer hover:bg-slate-50">
                  <input
                    type="checkbox"
                    checked={Boolean(promotionalPrefs.diwali_greeting)}
                    onChange={(e) =>
                      setPromotionalPrefs((p) => ({ ...p, diwali_greeting: e.target.checked }))
                    }
                  />
                  <span className="font-semibold">Diwali Festival Greeting</span>
                </label>
                <label className="flex items-center space-x-2 p-2 rounded border border-slate-200 cursor-pointer hover:bg-slate-50">
                  <input
                    type="checkbox"
                    checked={Boolean(promotionalPrefs.new_year_greeting)}
                    onChange={(e) =>
                      setPromotionalPrefs((p) => ({ ...p, new_year_greeting: e.target.checked }))
                    }
                  />
                  <span className="font-semibold">New Year Greeting</span>
                </label>
              </div>
              <div>
                <label className="block text-[11px] font-bold text-slate-700 mb-1">
                  Greeting Language Preference
                </label>
                <AutoCompleteInput
                  ariaLabel="Greeting Language Preference"
                  value={promotionalPrefs.preferred_language || 'ENGLISH'}
                  allowCustom={false}
                  options={[
                    { value: 'ENGLISH', label: 'English' },
                    { value: 'MARATHI', label: 'Marathi (Uses Marname if enabled)' },
                    { value: 'BOTH', label: 'Bilingual (English + Marathi)' },
                  ]}
                  onChange={(val) =>
                    setPromotionalPrefs((p) => ({
                      ...p,
                      preferred_language: (val as 'ENGLISH' | 'MARATHI' | 'BOTH') || 'ENGLISH',
                    }))
                  }
                  className="w-full px-3 py-1.5 border border-slate-300 rounded bg-white font-semibold"
                />
              </div>
              <div>
                <label className="block text-[11px] font-bold text-slate-700 mb-1">Festival / Gift Notes</label>
                <input
                  type="text"
                  value={promotionalPrefs.festival_notes || ''}
                  onChange={(e) =>
                    setPromotionalPrefs((p) => ({ ...p, festival_notes: e.target.value }))
                  }
                  placeholder="e.g. Send wall calendar & Diwali sweets"
                  className="w-full px-3 py-1.5 border border-slate-300 rounded"
                />
              </div>
            </div>
          </div>
          </div>
        )}
      </div>

      {/* ======================== FIXED / STICKY BOTTOM ACTION BAR ======================== */}
      <div className="sticky bottom-0 z-20 bg-white text-[#0F172A] px-4 sm:px-6 py-3 border-t border-[#E2E8F0] flex flex-wrap items-center justify-between gap-2 shrink-0 select-none no-print">
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            disabled={isSaving || isBlockedGstStatus || isReadOnlyLicense}
            onClick={handleSave}
            title={
              isReadOnlyLicense
                ? 'Disabled in Read-Only Support / Restricted Mode'
                : isBlockedGstStatus
                ? `Blocked: GSTIN status is ${regFields.gstStatus}`
                : 'Save Party Master (Ctrl+S)'
            }
            className="min-h-[44px] lg:min-h-[42px] px-5 bg-[#2563EB] hover:bg-[#1D4ED8] text-white rounded-[6px] font-semibold text-sm inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed transition-colors"
          >
            {isSaving ? <Loader2 className="w-4 h-4 animate-spin" /> : <Save className="w-4 h-4" />}
            <span>Save</span>
          </button>

          <button
            type="button"
            tabIndex={-1}
            data-enter-skip="true"
            onClick={() => {
              onNewAccount();
              setTimeout(() => firstCompanyInputRef.current?.focus(), 40);
            }}
            className="min-h-[44px] lg:min-h-[42px] px-4 bg-white hover:bg-[#F1F5F9] border border-[#E2E8F0] text-[#0F172A] rounded-[6px] font-semibold text-sm inline-flex items-center gap-1.5 cursor-pointer transition-colors"
          >
            <Plus className="w-4 h-4 text-[#2563EB]" />
            <span>New</span>
          </button>

          {!isNew && party && ((party as any).is_system_cash || (party as any).is_cash_counter || party.name?.trim().toUpperCase() === 'CASH') ? (
            <span className="min-h-[38px] px-3 bg-sky-100 border border-sky-300 text-sky-900 rounded-[6px] font-bold text-xs inline-flex items-center">
              Built-in
            </span>
          ) : !isNew && party && onDeleted ? (
            <button
              type="button"
              tabIndex={-1}
              data-enter-skip="true"
              disabled={isDeleting || isReadOnlyLicense}
              onClick={() => setShowDeleteConfirm(true)}
              className="min-h-[44px] lg:min-h-[42px] px-4 bg-white hover:bg-[#FEF2F2] border border-[#E2E8F0] hover:border-red-200 text-[#B91C1C] rounded-[6px] font-semibold text-sm inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50 transition-colors"
            >
              <Trash2 className="w-4 h-4" />
              <span>Delete</span>
            </button>
          ) : null}

          <button
            type="button"
            tabIndex={-1}
            data-enter-skip="true"
            onClick={onCancel}
            className="min-h-[44px] lg:min-h-[42px] px-4 bg-white hover:bg-[#F1F5F9] border border-[#E2E8F0] text-[#475569] rounded-[6px] font-semibold text-sm inline-flex items-center gap-1.5 cursor-pointer transition-colors"
          >
            <X className="w-4 h-4" />
            <span>Cancel</span>
          </button>

          <button
            type="button"
            tabIndex={-1}
            data-enter-skip="true"
            onClick={() => setShowPrintProfileModal(true)}
            className="min-h-[44px] lg:min-h-[42px] px-3.5 bg-white hover:bg-[#F1F5F9] border border-[#E2E8F0] text-[#0F172A] rounded-[6px] font-semibold text-xs inline-flex items-center gap-1 cursor-pointer transition-colors"
          >
            <Printer className="w-3.5 h-3.5 text-[#475569]" />
            <span>Print</span>
          </button>

          <button
            type="button"
            tabIndex={-1}
            data-enter-skip="true"
            onClick={() => setShowEnvelopeModal(true)}
            className="min-h-[44px] lg:min-h-[42px] px-3.5 bg-white hover:bg-[#F1F5F9] border border-[#E2E8F0] text-[#0F172A] rounded-[6px] font-semibold text-xs inline-flex items-center gap-1 cursor-pointer transition-colors"
          >
            <Mail className="w-3.5 h-3.5 text-[#475569]" />
            <span>Envelope</span>
          </button>

          <button
            type="button"
            tabIndex={-1}
            data-enter-skip="true"
            onClick={handleOpenWhatsAppGreeting}
            className="min-h-[44px] lg:min-h-[42px] px-3.5 bg-[#ECFDF5] hover:bg-emerald-100 border border-emerald-200 text-[#047857] rounded-[6px] font-semibold text-xs inline-flex items-center gap-1 cursor-pointer transition-colors"
          >
            <MessageCircle className="w-3.5 h-3.5" />
            <span>WhatsApp Greeting</span>
          </button>

          {!isNew && (
            <button
              type="button"
              tabIndex={-1}
              data-enter-skip="true"
              onClick={onOpenLedger}
              className="min-h-[44px] lg:min-h-[42px] px-3.5 bg-[#EFF6FF] hover:bg-blue-100 border border-[#DBEAFE] text-[#2563EB] rounded-[6px] font-semibold text-xs inline-flex items-center gap-1 cursor-pointer transition-colors"
            >
              <BookOpen className="w-3.5 h-3.5" />
              <span>Ledger</span>
            </button>
          )}
        </div>

        <div className="flex items-center space-x-1.5">
          <button
            type="button"
            tabIndex={-1}
            data-enter-skip="true"
            disabled={!canGoPrev}
            onClick={onPrev}
            className="min-h-[44px] lg:min-h-[40px] px-3 bg-white hover:bg-[#F1F5F9] border border-[#E2E8F0] text-[#0F172A] rounded-[6px] font-semibold text-xs flex items-center space-x-1 cursor-pointer disabled:opacity-40 transition-colors"
          >
            <ChevronLeft className="w-3.5 h-3.5" />
            <span>Prev</span>
          </button>
          <button
            type="button"
            tabIndex={-1}
            data-enter-skip="true"
            disabled={!canGoNext}
            onClick={onNext}
            className="min-h-[44px] lg:min-h-[40px] px-3 bg-white hover:bg-[#F1F5F9] border border-[#E2E8F0] text-[#0F172A] rounded-[6px] font-semibold text-xs flex items-center space-x-1 cursor-pointer disabled:opacity-40 transition-colors"
          >
            <span>Next</span>
            <ChevronRight className="w-3.5 h-3.5" />
          </button>
        </div>
      </div>

      {/* ENVELOPE ADDRESS LABEL PRINT MODAL (Strict English Commercial Output) */}
      {showEnvelopeModal && (
        <div className="fixed inset-0 z-50 bg-slate-900/60 flex items-center justify-center p-4">
          <div className="bg-white rounded-xl border border-slate-300 shadow-2xl max-w-md w-full overflow-hidden text-xs">
            <div className="bg-slate-900 text-white px-4 py-3 flex items-center justify-between no-print">
              <span className="font-bold text-sm">Postal Envelope Address Label</span>
              <button type="button" onClick={() => setShowEnvelopeModal(false)}>
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="p-6 space-y-2 border-b border-slate-200">
              <div className="text-[10px] uppercase tracking-wider text-slate-500 font-bold">To,</div>
              <div className="text-base font-bold text-slate-900">{regFields.name || regFields.displayName || 'Party Name'}</div>
              <div className="text-slate-700 leading-relaxed">
                {[regFields.officeAddress, regFields.areaName, regFields.mainArea, regFields.city, regFields.state].filter(Boolean).join(', ')}
                {regFields.pincode ? ` - ${regFields.pincode}` : ''}
              </div>
              {(regFields.whatsappNo || regFields.contacts.owner?.contact) && (
                <div className="font-mono text-slate-800 pt-1">
                  Contact: {regFields.whatsappNo || regFields.contacts.owner?.contact}
                </div>
              )}
              {regFields.bookingStation && (
                <div className="text-[11px] font-semibold text-slate-600">
                  Booking Station: {regFields.bookingStation}
                </div>
              )}
            </div>
            <div className="p-3 bg-slate-50 flex justify-end space-x-2 no-print">
              <button
                type="button"
                onClick={() => setShowEnvelopeModal(false)}
                className="px-3 py-1.5 border border-slate-300 rounded font-semibold"
              >
                Close
              </button>
              <button
                type="button"
                onClick={async () => {
                  try {
                    const html = buildPartyEnvelopeHtml({
                      name: regFields.name,
                      displayName: regFields.displayName,
                      addressParts: [
                        regFields.officeAddress,
                        regFields.areaName,
                        regFields.mainArea,
                        regFields.city,
                        regFields.state,
                      ],
                      pincode: regFields.pincode,
                      contact: regFields.whatsappNo || regFields.contacts.owner?.contact,
                      bookingStation: regFields.bookingStation,
                    });
                    await printHtmlDocument(html, 'A4', `Envelope_${regFields.name || 'Party'}`);
                  } catch (err) {
                    setSaveNotice({ type: 'error', text: formatUserError(err).message });
                  }
                }}
                className="px-4 py-1.5 bg-blue-600 text-white rounded font-bold flex items-center space-x-1"
              >
                <Printer className="w-3.5 h-3.5" />
                <span>Print Label</span>
              </button>
            </div>
          </div>
        </div>
      )}

      {/* CLEAN ENGLISH PARTY PROFILE PRINT MODAL (Strict Zero-Marathi Output) */}
      {showPrintProfileModal && (
        <div className="fixed inset-0 z-50 bg-slate-900/60 flex items-center justify-center p-4">
          <div className="bg-white rounded-xl border border-slate-300 shadow-2xl max-w-2xl w-full overflow-hidden text-xs">
            <div className="bg-slate-900 text-white px-4 py-3 flex items-center justify-between no-print">
              <span className="font-bold text-sm">Party Account Profile Sheet (English Print)</span>
              <button type="button" onClick={() => setShowPrintProfileModal(false)}>
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="p-6 space-y-3">
              <div className="flex justify-between items-start border-b border-slate-300 pb-3">
                <div>
                  <h2 className="text-base font-bold text-slate-900">{regFields.name}</h2>
                  {regFields.displayName && regFields.displayName !== regFields.name && (
                    <div className="text-slate-600">{regFields.displayName}</div>
                  )}
                </div>
                <div className="text-right font-mono">
                  <div>GSTIN: <strong>{regFields.gstin || 'Unregistered'}</strong></div>
                  <div>PAN: <strong>{regFields.panNo || '—'}</strong></div>
                </div>
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <div className="font-bold text-slate-700">Address & Route</div>
                  <div>{[regFields.officeAddress, regFields.areaName, regFields.mainArea, regFields.city, regFields.state].filter(Boolean).join(', ')}{regFields.pincode ? ` - ${regFields.pincode}` : ''}</div>
                </div>
                <div>
                  <div className="font-bold text-slate-700">Contacts & Credit</div>
                  <div>
                    Phones:{' '}
                    {formatPartyPhoneList({
                      whatsapp_no: regFields.whatsappNo,
                      contacts_json: buildPartyContactsPayload(
                        regFields.whatsappNo,
                        regFields.additionalPhones,
                        regFields.accountsEmail
                      ),
                    }).join(', ') || '—'}{' '}
                    | Credit Days: {regFields.creditDays}d | Limit:{' '}
                    {formatINR(toPaise(regFields.creditLimitRupees || '0'))}
                  </div>
                </div>
              </div>
            </div>
            <div className="p-3 bg-slate-50 border-t border-slate-200 flex justify-end space-x-2 no-print">
              <button
                type="button"
                onClick={() => setShowPrintProfileModal(false)}
                className="px-3 py-1.5 border border-slate-300 rounded font-semibold"
              >
                Close
              </button>
              <button
                type="button"
                onClick={async () => {
                  try {
                    const html = buildPartyProfileHtml({
                      name: regFields.name,
                      acCode: regFields.acCode,
                      groupName: regFields.groupName,
                      accountType: regFields.accountType,
                      gstin: regFields.gstin,
                      panNo: regFields.panNo,
                      addressParts: [
                        regFields.officeAddress,
                        regFields.areaName,
                        regFields.mainArea,
                        regFields.city,
                        regFields.state,
                      ],
                      pincode: regFields.pincode,
                      whatsappNo: regFields.whatsappNo,
                      creditDays: Number(regFields.creditDays || 0),
                      creditLimitPaise: toPaise(regFields.creditLimitRupees || '0'),
                    });
                    await printHtmlDocument(html, 'A4', `Profile_${regFields.name || 'Party'}`);
                  } catch (err) {
                    setSaveNotice({ type: 'error', text: formatUserError(err).message });
                  }
                }}
                className="px-4 py-1.5 bg-blue-600 text-white rounded font-bold flex items-center space-x-1"
              >
                <Printer className="w-3.5 h-3.5" />
                <span>Print Profile</span>
              </button>
            </div>
          </div>
        </div>
      )}

      {/* PARTY DELETE CONFIRMATION MODAL */}
      {showDeleteConfirm && party && (
        <div className="fixed inset-0 z-50 bg-slate-900/60 flex items-center justify-center p-4">
          <div className="bg-white rounded-xl border border-slate-300 shadow-2xl max-w-md w-full overflow-hidden text-xs">
            <div className="bg-red-600 text-white px-4 py-3 flex items-center justify-between">
              <div className="flex items-center space-x-2">
                <Trash2 className="w-4 h-4" />
                <span className="font-bold text-sm">Delete Party Account?</span>
              </div>
              <button
                type="button"
                disabled={isDeleting}
                onClick={() => setShowDeleteConfirm(false)}
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="p-4 space-y-3">
              <p className="text-slate-700">
                Confirm removing <strong>{party.name}</strong> (A/C{' '}
                <strong className="font-mono">{party.ac_code || party.code}</strong>) from active ledgers?
              </p>
              <p className="text-[11px] bg-amber-50 border border-amber-200 text-amber-900 rounded p-2 font-medium">
                Accounts with a non-zero live balance or unpaid bills are blocked automatically. Historical closed accounts are safely archived for audit compliance.
              </p>
              <div className="flex justify-end space-x-2 pt-1">
                <button
                  type="button"
                  disabled={isDeleting}
                  onClick={() => setShowDeleteConfirm(false)}
                  className="px-3 py-1.5 border border-slate-300 rounded font-semibold cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="button"
                  disabled={isDeleting || isReadOnlyLicense}
                  onClick={handleConfirmDeleteParty}
                  className="px-4 py-1.5 bg-red-600 hover:bg-red-700 text-white rounded font-bold flex items-center space-x-1 cursor-pointer disabled:opacity-60"
                >
                  {isDeleting ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Trash2 className="w-3.5 h-3.5" />}
                  <span>{isDeleting ? 'Deleting...' : 'Yes, Delete Account'}</span>
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* WHATSAPP GREETING MODAL */}
      {showGreetingModal && (
        <div className="fixed inset-0 z-50 bg-slate-900/60 flex items-center justify-center p-4">
          <div className="bg-white rounded-xl border border-slate-300 shadow-2xl max-w-md w-full overflow-hidden text-xs">
            <div className="bg-emerald-700 text-white px-4 py-3 flex items-center justify-between">
              <div className="flex items-center space-x-2">
                <MessageCircle className="w-4 h-4" />
                <span className="font-bold text-sm">Send WhatsApp Greeting</span>
              </div>
              <button type="button" onClick={() => setShowGreetingModal(false)}>
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="p-4 space-y-3">
              <div className="text-slate-600">
                To: <strong className="text-slate-900">{regFields.name}</strong> ({regFields.whatsappNo || 'No WhatsApp # set'})
              </div>
              <textarea
                rows={4}
                value={greetingText}
                onChange={(e) => setGreetingText(e.target.value)}
                className="w-full p-2.5 border border-slate-300 rounded text-xs"
              />
              <div className="flex justify-end space-x-2">
                <button
                  type="button"
                  onClick={() => setShowGreetingModal(false)}
                  className="px-3 py-1.5 border border-slate-300 rounded font-semibold"
                >
                  Cancel
                </button>
                <button
                  type="button"
                  disabled={isSendingGreetingPdf}
                  onClick={() => void handleSendWhatsAppGreeting()}
                  className="px-4 py-1.5 bg-emerald-600 hover:bg-emerald-700 disabled:opacity-50 text-white rounded font-bold flex items-center space-x-1 cursor-pointer"
                >
                  <MessageCircle className="w-3.5 h-3.5" />
                  <span>{isSendingGreetingPdf ? 'Uploading PDF...' : 'Send PDF on WhatsApp'}</span>
                </button>
              </div>
            </div>
          </div>
        </div>
      )}
      <WhatsAppMultiNumberModal
        isOpen={showWaMultiModal}
        partyName={regFields.name || party?.name || 'Customer'}
        docLabel="Account Summary PDF"
        candidates={waMultiCandidates}
        onSendToPhone={(phone, existingSignedUrl) =>
          sendGreetingPdfToPhone(phone, existingSignedUrl)
        }
        onClose={() => setShowWaMultiModal(false)}
      />
    </div>
  );
}
