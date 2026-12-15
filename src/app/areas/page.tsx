'use client';

import { ModuleErrorBoundary } from '@/components/ModuleErrorBoundary';
import React, { useMemo, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import {
  AlertCircle,
  Check,
  Edit3,
  MapPin,
  Navigation,
  Plus,
  Search,
  Trash2,
  Users,
  X,
} from 'lucide-react';
import { useMasterData } from '@/context/MasterDataContext';
import { useTenantConfig } from '@/context/TenantConfigContext';
import { formatINR } from '@/lib/money';
import { supabase, isSupabaseConfigured } from '@/lib/supabase';
import { formatUserError } from '@/lib/format-user-error';
import {
  CachedArea,
  CachedRoute,
  generateUUID,
} from '@/lib/offline-store';
import {
  buildAreaLookupMap,
  normalizeRouteAreaIds,
  partyMatchesRoute,
  summarizeRouteAreas,
} from '@/lib/route-area-utils';
import MultiSelectAreaPicker from '@/components/areas/MultiSelectAreaPicker';

type MasterTab = 'ROUTES' | 'AREAS';

function AreasPageContent() {
  const queryClient = useQueryClient();
  const { parties, areas, routes } = useMasterData();
  const { activeStore, isReadOnlyLicense } = useTenantConfig();
  const storeId = activeStore?.id;

  const [activeTab, setActiveTab] = useState<MasterTab>('ROUTES');
  const [searchQuery, setSearchQuery] = useState('');
  const [selectedRouteFilterId, setSelectedRouteFilterId] = useState<string>('ALL');
  const [feedback, setFeedback] = useState<{ type: 'success' | 'error'; text: string } | null>(null);

  // Route Create/Edit Form State
  const [editingRouteId, setEditingRouteId] = useState<string | null>(null);
  const [routeName, setRouteName] = useState('');
  const [routeCode, setRouteCode] = useState('');
  const [routeSalesman, setRouteSalesman] = useState('');
  const [routeDescription, setRouteDescription] = useState('');
  const [selectedAreaIds, setSelectedAreaIds] = useState<string[]>([]);
  const [isSavingRoute, setIsSavingRoute] = useState(false);

  // Area Create/Edit Form State
  const [editingAreaId, setEditingAreaId] = useState<string | null>(null);
  const [areaName, setAreaName] = useState('');
  const [areaCity, setAreaCity] = useState('');
  const [areaCode, setAreaCode] = useState('');
  const [areaSequence, setAreaSequence] = useState('1');
  const [isSavingArea, setIsSavingArea] = useState(false);

  const areaById = useMemo(() => buildAreaLookupMap(areas), [areas]);

  const showToast = (type: 'success' | 'error', text: string) => {
    setFeedback({ type, text });
    if (type === 'success') {
      setTimeout(() => {
        setFeedback((curr) => (curr?.text === text ? null : curr));
      }, 4000);
    }
  };

  const resetRouteForm = () => {
    setEditingRouteId(null);
    setRouteName('');
    setRouteCode('');
    setRouteSalesman('');
    setRouteDescription('');
    setSelectedAreaIds([]);
  };

  const handleStartEditRoute = (route: CachedRoute) => {
    setActiveTab('ROUTES');
    setEditingRouteId(route.id);
    setRouteName(route.name || '');
    setRouteCode(route.code || '');
    setRouteSalesman(route.assigned_salesman || '');
    setRouteDescription(route.description || '');
    setSelectedAreaIds(normalizeRouteAreaIds(route));
  };

  const handleSaveRoute = async (e: React.FormEvent) => {
    e.preventDefault();
    if (isReadOnlyLicense) {
      showToast('error', 'Read-Only Support / Restricted Mode: Route changes are locked.');
      return;
    }
    const cleanName = routeName.trim();
    if (!cleanName) {
      showToast('error', 'Route Name is required.');
      return;
    }
    if (selectedAreaIds.length === 0) {
      showToast('error', 'Select at least one Area for this Route.');
      return;
    }
    if (!storeId) {
      showToast('error', 'Active store context missing. Please reload.');
      return;
    }

    const cleanAreaIds = Array.from(new Set(selectedAreaIds));
    const derivedCode =
      routeCode.trim().toUpperCase() ||
      `RTE-${cleanName.replace(/[^A-Za-z0-9]+/g, '-').replace(/^-|-$/g, '').toUpperCase().slice(0, 16) || Date.now().toString().slice(-4)}`;

    const recordId = editingRouteId || generateUUID();
    const nextRoute: CachedRoute = {
      id: recordId,
      store_id: storeId,
      code: derivedCode,
      name: cleanName,
      description: routeDescription.trim() || undefined,
      assigned_salesman: routeSalesman.trim() || undefined,
      area_id: cleanAreaIds[0] || null,
      area_ids: cleanAreaIds,
      is_active: true,
      deleted_at: null,
    };

    setIsSavingRoute(true);
    setFeedback(null);
    try {
      if (isSupabaseConfigured() && supabase) {
        const { error } = await supabase.from('routes').upsert(
          {
            id: nextRoute.id,
            store_id: storeId,
            code: nextRoute.code,
            name: nextRoute.name,
            description: nextRoute.description || null,
            assigned_salesman: nextRoute.assigned_salesman || null,
            area_id: cleanAreaIds[0] || null,
            area_ids: cleanAreaIds,
            is_active: true,
            deleted_at: null,
            updated_at: new Date().toISOString(),
          },
          { onConflict: 'id' }
        );
        if (error) {
          throw error;
        }
        await queryClient.invalidateQueries({ queryKey: ['routes', storeId] });
      } else {
        queryClient.setQueryData<CachedRoute[]>(['routes', storeId], (prev = []) => {
          const exists = prev.some((r) => r.id === nextRoute.id);
          return exists
            ? prev.map((r) => (r.id === nextRoute.id ? nextRoute : r))
            : [...prev, nextRoute].sort((a, b) => a.name.localeCompare(b.name));
        });
      }

      showToast(
        'success',
        `${editingRouteId ? 'Updated' : 'Created'} Route "${cleanName}" with ${cleanAreaIds.length} area${cleanAreaIds.length === 1 ? '' : 's'}.`
      );
      resetRouteForm();
    } catch (err) {
      showToast('error', formatUserError(err).message);
    } finally {
      setIsSavingRoute(false);
    }
  };

  const handleDeleteRoute = async (route: CachedRoute) => {
    if (isReadOnlyLicense || !storeId) {
      showToast('error', 'Read-Only Support / Restricted Mode: Cannot delete Route.');
      return;
    }
    try {
      if (isSupabaseConfigured() && supabase) {
        const { error } = await supabase
          .from('routes')
          .update({
            is_active: false,
            deleted_at: new Date().toISOString(),
            updated_at: new Date().toISOString(),
          })
          .eq('id', route.id)
          .eq('store_id', storeId);
        if (error) throw error;
        await queryClient.invalidateQueries({ queryKey: ['routes', storeId] });
      } else {
        queryClient.setQueryData<CachedRoute[]>(['routes', storeId], (prev = []) =>
          prev.filter((r) => r.id !== route.id)
        );
      }
      if (selectedRouteFilterId === route.id) {
        setSelectedRouteFilterId('ALL');
      }
      if (editingRouteId === route.id) {
        resetRouteForm();
      }
      showToast('success', `Removed Route "${route.name}".`);
    } catch (err) {
      showToast('error', formatUserError(err).message);
    }
  };

  const resetAreaForm = () => {
    setEditingAreaId(null);
    setAreaName('');
    setAreaCity('');
    setAreaCode('');
    setAreaSequence('1');
  };

  const handleStartEditArea = (area: CachedArea) => {
    setActiveTab('AREAS');
    setEditingAreaId(area.id);
    setAreaName(area.name || '');
    setAreaCity(area.city || '');
    setAreaCode(area.code || '');
    setAreaSequence(String(area.route_sequence ?? 1));
  };

  const handleSaveArea = async (e: React.FormEvent) => {
    e.preventDefault();
    if (isReadOnlyLicense) {
      showToast('error', 'Read-Only Support / Restricted Mode: Area changes are locked.');
      return;
    }
    const cleanName = areaName.trim();
    if (!cleanName) {
      showToast('error', 'Area Name is required.');
      return;
    }
    if (!storeId) {
      showToast('error', 'Active store context missing.');
      return;
    }
    const duplicate = areas.find(
      (a) => a.name.trim().toLowerCase() === cleanName.toLowerCase() && a.id !== editingAreaId
    );
    if (duplicate) {
      showToast('error', `Area "${cleanName}" already exists in this store.`);
      return;
    }

    const cleanCode =
      areaCode.trim().toUpperCase() ||
      `AREA-${cleanName.replace(/[^A-Za-z0-9]+/g, '').toUpperCase().slice(0, 10) || Date.now().toString().slice(-4)}`;
    const seqNum = Math.max(1, parseInt(areaSequence, 10) || 1);
    const areaId = editingAreaId || generateUUID();

    setIsSavingArea(true);
    setFeedback(null);
    try {
      const nextArea: CachedArea = {
        id: areaId,
        store_id: storeId,
        code: cleanCode,
        name: cleanName,
        city: areaCity.trim() || undefined,
        route_sequence: seqNum,
        is_active: true,
      };

      if (isSupabaseConfigured() && supabase) {
        const { error } = await supabase.from('areas').upsert(
          {
            id: nextArea.id,
            store_id: storeId,
            code: nextArea.code,
            name: nextArea.name,
            city: nextArea.city || null,
            route_sequence: nextArea.route_sequence,
            is_active: true,
            deleted_at: null,
            updated_at: new Date().toISOString(),
          },
          { onConflict: 'id' }
        );
        if (error) throw error;
        await Promise.all([
          queryClient.invalidateQueries({ queryKey: ['areas', storeId] }),
          queryClient.invalidateQueries({ queryKey: ['routes', storeId] }),
        ]);
      } else {
        queryClient.setQueryData<CachedArea[]>(['areas', storeId], (prev = []) => {
          const exists = prev.some((a) => a.id === nextArea.id);
          return exists
            ? prev.map((a) => (a.id === nextArea.id ? nextArea : a))
            : [...prev, nextArea].sort((a, b) => a.name.localeCompare(b.name));
        });
      }

      showToast('success', `${editingAreaId ? 'Updated' : 'Added'} Area "${cleanName}".`);
      resetAreaForm();
    } catch (err) {
      showToast('error', formatUserError(err).message);
    } finally {
      setIsSavingArea(false);
    }
  };

  const handleDeleteArea = async (area: CachedArea) => {
    if (isReadOnlyLicense || !storeId) {
      showToast('error', 'Read-Only Support / Restricted Mode: Cannot delete Area.');
      return;
    }
    try {
      if (isSupabaseConfigured() && supabase) {
        const { error } = await supabase
          .from('areas')
          .update({
            is_active: false,
            deleted_at: new Date().toISOString(),
            updated_at: new Date().toISOString(),
          })
          .eq('id', area.id)
          .eq('store_id', storeId);
        if (error) throw error;
        await Promise.all([
          queryClient.invalidateQueries({ queryKey: ['areas', storeId] }),
          queryClient.invalidateQueries({ queryKey: ['routes', storeId] }),
        ]);
      } else {
        queryClient.setQueryData<CachedArea[]>(['areas', storeId], (prev = []) =>
          prev.filter((a) => a.id !== area.id)
        );
      }
      setSelectedAreaIds((prev) => prev.filter((id) => id.toLowerCase() !== area.id.toLowerCase()));
      if (editingAreaId === area.id) resetAreaForm();
      showToast('success', `Removed Area "${area.name}".`);
    } catch (err) {
      showToast('error', formatUserError(err).message);
    }
  };

  // Enrich Routes with resolved Area chips + matched customers + receivables
  const enrichedRoutes = useMemo(() => {
    return routes.map((route) => {
      const matchedAreas = summarizeRouteAreas(route, areaById);
      const matchedParties = parties.filter((p) => partyMatchesRoute(p, route, areaById));
      const receivablesPaise = matchedParties.reduce(
        (sum, p) => sum + ((p.current_balance_paise || 0) > 0 ? p.current_balance_paise : 0),
        0
      );
      return {
        route,
        matchedAreas,
        matchedParties,
        receivablesPaise,
      };
    });
  }, [routes, parties, areaById]);

  const filteredRoutes = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return enrichedRoutes.filter(({ route, matchedAreas }) => {
      if (selectedRouteFilterId !== 'ALL' && route.id !== selectedRouteFilterId) {
        return false;
      }
      if (!q) return true;
      return (
        route.name.toLowerCase().includes(q) ||
        (route.code || '').toLowerCase().includes(q) ||
        (route.assigned_salesman || '').toLowerCase().includes(q) ||
        matchedAreas.some((a) => a.name.toLowerCase().includes(q) || (a.city || '').toLowerCase().includes(q))
      );
    });
  }, [enrichedRoutes, searchQuery, selectedRouteFilterId]);

  const filteredAreas = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    const sorted = [...areas].sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: 'base' }));
    if (!q) return sorted;
    return sorted.filter(
      (a) =>
        a.name.toLowerCase().includes(q) ||
        (a.code || '').toLowerCase().includes(q) ||
        (a.city || '').toLowerCase().includes(q)
    );
  }, [areas, searchQuery]);

  const activeRouteCustomers = useMemo(() => {
    if (selectedRouteFilterId === 'ALL') return [];
    const entry = enrichedRoutes.find((r) => r.route.id === selectedRouteFilterId);
    return entry?.matchedParties || [];
  }, [enrichedRoutes, selectedRouteFilterId]);

  const areaCustomerStats = useMemo(() => {
    const map = new Map<string, { count: number; receivablesPaise: number }>();
    for (const area of areas) {
      const matched = parties.filter(
        (p) =>
          (p.area_id && p.area_id.toLowerCase() === area.id.toLowerCase()) ||
          (p.area_name && p.area_name.trim().toLowerCase() === area.name.trim().toLowerCase())
      );
      map.set(area.id, {
        count: matched.length,
        receivablesPaise: matched.reduce(
          (sum, p) => sum + ((p.current_balance_paise || 0) > 0 ? p.current_balance_paise : 0),
          0
        ),
      });
    }
    return map;
  }, [areas, parties]);

  const totalReceivablesPaise = useMemo(
    () =>
      parties.reduce(
        (sum, p) => sum + ((p.current_balance_paise || 0) > 0 ? p.current_balance_paise : 0),
        0
      ),
    [parties]
  );

  return (
    <div className="flex-1 bg-[#F8FAFC] p-4 sm:p-5 overflow-y-auto space-y-4 text-xs">
      {/* Header */}
      <div className="bg-white border border-[#E2E8F0] rounded-[6px] px-4 py-3 flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-[15px] font-semibold text-[#0F172A] flex items-center gap-2">
            <Navigation className="w-4 h-4 text-[#2563EB]" />
            <span>Area &amp; Route Master</span>
          </h1>
          <p className="text-[11px] text-[#64748B] mt-0.5">
            Assign multiple Areas per delivery Route and track customer coverage &amp; receivables.
          </p>
        </div>

        <div className="flex items-center gap-2">
          <div className="inline-flex bg-[#F8FAFC] border border-[#E2E8F0] rounded-[6px] p-0.5">
            <button
              type="button"
              onClick={() => setActiveTab('ROUTES')}
              className={`h-8 px-3 rounded-[5px] text-xs font-semibold cursor-pointer transition-colors ${
                activeTab === 'ROUTES'
                  ? 'bg-[#2563EB] text-white'
                  : 'text-[#475569] hover:text-[#0F172A]'
              }`}
            >
              Routes ({routes.length})
            </button>
            <button
              type="button"
              onClick={() => setActiveTab('AREAS')}
              className={`h-8 px-3 rounded-[5px] text-xs font-semibold cursor-pointer transition-colors ${
                activeTab === 'AREAS'
                  ? 'bg-[#2563EB] text-white'
                  : 'text-[#475569] hover:text-[#0F172A]'
              }`}
            >
              Areas ({areas.length})
            </button>
          </div>
        </div>
      </div>

      {/* Feedback Banner */}
      {feedback && (
        <div
          className={`px-4 py-2.5 rounded-[6px] border text-xs font-semibold flex items-center justify-between gap-2 ${
            feedback.type === 'error'
              ? 'bg-[#FEF2F2] border-red-200 text-[#B91C1C]'
              : 'bg-[#ECFDF5] border-emerald-200 text-[#047857]'
          }`}
        >
          <div className="flex items-center gap-2">
            {feedback.type === 'error' ? (
              <AlertCircle className="w-4 h-4 shrink-0" />
            ) : (
              <Check className="w-4 h-4 shrink-0" />
            )}
            <span>{feedback.text}</span>
          </div>
          <button
            type="button"
            onClick={() => setFeedback(null)}
            className="opacity-70 hover:opacity-100 cursor-pointer"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      )}

      {/* KPI Strip */}
      <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
        <div className="bg-white border border-[#E2E8F0] rounded-[6px] p-3.5">
          <div className="text-[11px] font-semibold uppercase text-[#64748B]">Active Routes</div>
          <div className="text-xl font-bold text-[#0F172A] tabular-nums mt-1">{routes.length}</div>
        </div>
        <div className="bg-white border border-[#E2E8F0] rounded-[6px] p-3.5">
          <div className="text-[11px] font-semibold uppercase text-[#64748B]">Configured Areas</div>
          <div className="text-xl font-bold text-[#0F172A] tabular-nums mt-1">{areas.length}</div>
        </div>
        <div className="bg-white border border-[#E2E8F0] rounded-[6px] p-3.5">
          <div className="text-[11px] font-semibold uppercase text-[#64748B]">Total Receivables</div>
          <div className="text-xl font-bold font-mono text-[#0F172A] tabular-nums mt-1">
            {formatINR(totalReceivablesPaise)}
          </div>
        </div>
      </div>

      {/* Main Split Workspace */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-4 items-start">
        {/* LEFT COLUMN: Create / Edit Route or Area Form */}
        <div className="lg:col-span-5 bg-white border border-[#E2E8F0] rounded-[6px] p-4 space-y-4">
          {activeTab === 'ROUTES' ? (
            <form onSubmit={handleSaveRoute} className="space-y-3.5">
              <div className="flex items-center justify-between border-b border-[#E2E8F0] pb-2.5">
                <div>
                  <h2 className="text-sm font-semibold text-[#0F172A]">
                    {editingRouteId ? 'Edit Route & Assigned Areas' : 'Create New Route'}
                  </h2>
                  <p className="text-[11px] text-[#64748B]">
                    Link multiple Areas to one Route using checkboxes &amp; chips.
                  </p>
                </div>
                {editingRouteId && (
                  <button
                    type="button"
                    onClick={resetRouteForm}
                    className="text-xs font-semibold text-[#475569] hover:text-[#0F172A] px-2 py-1 border border-[#E2E8F0] rounded-[6px] cursor-pointer"
                  >
                    New Route
                  </button>
                )}
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
                <div className="sm:col-span-2">
                  <label className="block text-[11px] font-semibold text-[#475569] mb-1">
                    Route Name <span className="text-red-500">*</span>
                  </label>
                  <input
                    type="text"
                    value={routeName}
                    onChange={(e) => setRouteName(e.target.value)}
                    placeholder="e.g. Pune South & Saswad Beat"
                    className="w-full h-10 px-3 bg-white border border-[#E2E8F0] rounded-[6px] text-[15px] text-[#0F172A] mas-focus-ring"
                  />
                </div>
                <div>
                  <label className="block text-[11px] font-semibold text-[#475569] mb-1">Code</label>
                  <input
                    type="text"
                    value={routeCode}
                    onChange={(e) => setRouteCode(e.target.value.toUpperCase())}
                    placeholder="RTE-01"
                    className="w-full h-10 px-2.5 bg-white border border-[#E2E8F0] rounded-[6px] font-mono text-[14px] text-[#0F172A] mas-focus-ring"
                  />
                </div>
              </div>

              <div>
                <div className="flex items-center justify-between mb-1">
                  <label className="block text-[11px] font-semibold text-[#475569]">
                    Areas Covered by Route <span className="text-red-500">*</span>
                  </label>
                  <button
                    type="button"
                    onClick={() => setActiveTab('AREAS')}
                    className="text-[11px] font-semibold text-[#2563EB] hover:underline cursor-pointer"
                  >
                    + Manage Areas
                  </button>
                </div>
                <MultiSelectAreaPicker
                  areas={areas}
                  selectedAreaIds={selectedAreaIds}
                  onChange={setSelectedAreaIds}
                  disabled={isReadOnlyLicense}
                />
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                <div>
                  <label className="block text-[11px] font-semibold text-[#475569] mb-1">
                    Assigned Salesman / Driver
                  </label>
                  <input
                    type="text"
                    value={routeSalesman}
                    onChange={(e) => setRouteSalesman(e.target.value)}
                    placeholder="Optional route rep"
                    className="w-full h-10 px-3 bg-white border border-[#E2E8F0] rounded-[6px] text-[14px] text-[#0F172A] mas-focus-ring"
                  />
                </div>
                <div>
                  <label className="block text-[11px] font-semibold text-[#475569] mb-1">
                    Dispatch Notes
                  </label>
                  <input
                    type="text"
                    value={routeDescription}
                    onChange={(e) => setRouteDescription(e.target.value)}
                    placeholder="e.g. Tue / Fri Beat"
                    className="w-full h-10 px-3 bg-white border border-[#E2E8F0] rounded-[6px] text-[14px] text-[#0F172A] mas-focus-ring"
                  />
                </div>
              </div>

              <div className="flex items-center justify-end gap-2 pt-1">
                {editingRouteId && (
                  <button
                    type="button"
                    onClick={resetRouteForm}
                    className="h-10 px-3.5 bg-white hover:bg-[#F1F5F9] border border-[#E2E8F0] rounded-[6px] text-xs font-semibold text-[#0F172A] cursor-pointer"
                  >
                    Cancel
                  </button>
                )}
                <button
                  type="submit"
                  disabled={isSavingRoute || isReadOnlyLicense}
                  className="h-10 px-4 bg-[#2563EB] hover:bg-[#1D4ED8] disabled:opacity-50 text-white rounded-[6px] text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer"
                >
                  <Plus className="w-4 h-4" />
                  <span>{isSavingRoute ? 'Saving...' : editingRouteId ? 'Update Route' : 'Save Route'}</span>
                </button>
              </div>
            </form>
          ) : (
            <form onSubmit={handleSaveArea} className="space-y-3.5">
              <div className="flex items-center justify-between border-b border-[#E2E8F0] pb-2.5">
                <div>
                  <h2 className="text-sm font-semibold text-[#0F172A]">
                    {editingAreaId ? 'Edit Area' : 'Add New Area'}
                  </h2>
                  <p className="text-[11px] text-[#64748B]">
                    Areas can be assigned to one or more delivery Routes.
                  </p>
                </div>
                {editingAreaId && (
                  <button
                    type="button"
                    onClick={resetAreaForm}
                    className="text-xs font-semibold text-[#475569] hover:text-[#0F172A] px-2 py-1 border border-[#E2E8F0] rounded-[6px] cursor-pointer"
                  >
                    New Area
                  </button>
                )}
              </div>

              <div>
                <label className="block text-[11px] font-semibold text-[#475569] mb-1">
                  Area Name <span className="text-red-500">*</span>
                </label>
                <input
                  type="text"
                  value={areaName}
                  onChange={(e) => setAreaName(e.target.value)}
                  placeholder="e.g. Kondhwa / Raviwar Peth / Saswad"
                  className="w-full h-10 px-3 bg-white border border-[#E2E8F0] rounded-[6px] text-[15px] text-[#0F172A] mas-focus-ring"
                />
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
                <div>
                  <label className="block text-[11px] font-semibold text-[#475569] mb-1">City</label>
                  <input
                    type="text"
                    value={areaCity}
                    onChange={(e) => setAreaCity(e.target.value)}
                    placeholder="e.g. Pune"
                    className="w-full h-10 px-3 bg-white border border-[#E2E8F0] rounded-[6px] text-[14px] text-[#0F172A] mas-focus-ring"
                  />
                </div>
                <div>
                  <label className="block text-[11px] font-semibold text-[#475569] mb-1">Code</label>
                  <input
                    type="text"
                    value={areaCode}
                    onChange={(e) => setAreaCode(e.target.value.toUpperCase())}
                    placeholder="AREA-01"
                    className="w-full h-10 px-2.5 bg-white border border-[#E2E8F0] rounded-[6px] font-mono text-[14px] text-[#0F172A] mas-focus-ring"
                  />
                </div>
                <div>
                  <label className="block text-[11px] font-semibold text-[#475569] mb-1">Seq #</label>
                  <input
                    type="number"
                    min={1}
                    value={areaSequence}
                    onChange={(e) => setAreaSequence(e.target.value)}
                    className="w-full h-10 px-2.5 bg-white border border-[#E2E8F0] rounded-[6px] font-mono text-[14px] text-[#0F172A] mas-focus-ring"
                  />
                </div>
              </div>

              <div className="flex items-center justify-end gap-2 pt-1">
                {editingAreaId && (
                  <button
                    type="button"
                    onClick={resetAreaForm}
                    className="h-10 px-3.5 bg-white hover:bg-[#F1F5F9] border border-[#E2E8F0] rounded-[6px] text-xs font-semibold text-[#0F172A] cursor-pointer"
                  >
                    Cancel
                  </button>
                )}
                <button
                  type="submit"
                  disabled={isSavingArea || isReadOnlyLicense}
                  className="h-10 px-4 bg-[#2563EB] hover:bg-[#1D4ED8] disabled:opacity-50 text-white rounded-[6px] text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer"
                >
                  <Plus className="w-4 h-4" />
                  <span>{isSavingArea ? 'Saving...' : editingAreaId ? 'Update Area' : 'Add Area'}</span>
                </button>
              </div>
            </form>
          )}
        </div>

        {/* RIGHT COLUMN: Directory, Route Filter, Multi-Area Chips & Customer Breakdown */}
        <div className="lg:col-span-7 space-y-4">
          <div className="bg-white border border-[#E2E8F0] rounded-[6px] overflow-hidden">
            <div className="p-3 bg-[#F8FAFC] border-b border-[#E2E8F0] flex flex-wrap items-center justify-between gap-2.5">
              <div className="relative flex-1 min-w-[200px]">
                <Search className="w-4 h-4 text-[#94A3B8] absolute left-3 top-1/2 -translate-y-1/2" />
                <input
                  type="text"
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  placeholder={activeTab === 'ROUTES' ? 'Search route, area, salesman...' : 'Search area name, city, code...'}
                  className="w-full h-10 pl-9 pr-3 bg-white border border-[#E2E8F0] rounded-[6px] text-xs text-[#0F172A] mas-focus-ring"
                />
              </div>

              {activeTab === 'ROUTES' && (
                <select
                  value={selectedRouteFilterId}
                  onChange={(e) => setSelectedRouteFilterId(e.target.value)}
                  className="h-10 px-3 bg-white border border-[#E2E8F0] rounded-[6px] text-xs font-semibold text-[#0F172A] mas-focus-ring cursor-pointer"
                >
                  <option value="ALL">All Routes ({routes.length})</option>
                  {routes.map((r) => (
                    <option key={r.id} value={r.id}>
                      {r.name}
                    </option>
                  ))}
                </select>
              )}
            </div>

            {activeTab === 'ROUTES' ? (
              <div className="overflow-x-auto">
                <table className="w-full text-left border-collapse">
                  <thead className="bg-[#F8FAFC] border-b border-[#E2E8F0] text-[11px] font-semibold uppercase text-[#475569]">
                    <tr>
                      <th className="py-2.5 px-3">Route &amp; Code</th>
                      <th className="py-2.5 px-3">Assigned Areas (Multi-Select)</th>
                      <th className="py-2.5 px-3 text-right">Parties</th>
                      <th className="py-2.5 px-3 text-right">Receivable</th>
                      <th className="py-2.5 px-3 text-right">Actions</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[#E2E8F0]">
                    {filteredRoutes.length === 0 ? (
                      <tr>
                        <td colSpan={5} className="py-10 text-center text-[#64748B]">
                          {routes.length === 0
                            ? 'No routes configured yet. Select one or more Areas on the left to create your first Route.'
                            : 'No routes match your current filter.'}
                        </td>
                      </tr>
                    ) : (
                      filteredRoutes.map(({ route, matchedAreas, matchedParties, receivablesPaise }) => (
                        <tr
                          key={route.id}
                          onClick={() =>
                            setSelectedRouteFilterId((curr) => (curr === route.id ? 'ALL' : route.id))
                          }
                          className={`cursor-pointer transition-colors ${
                            selectedRouteFilterId === route.id
                              ? 'bg-[#EFF6FF]/60'
                              : 'hover:bg-[#F8FAFC]'
                          }`}
                        >
                          <td className="py-3 px-3 align-top">
                            <div className="font-semibold text-[#0F172A] text-[13px]">{route.name}</div>
                            <div className="text-[11px] text-[#64748B] flex flex-wrap items-center gap-1.5 mt-0.5">
                              {route.code && (
                                <span className="font-mono bg-[#F1F5F9] px-1.5 py-0.2 rounded">
                                  {route.code}
                                </span>
                              )}
                              {route.assigned_salesman && <span>• {route.assigned_salesman}</span>}
                            </div>
                          </td>
                          <td className="py-3 px-3 align-top">
                            <div className="flex flex-wrap gap-1">
                              {matchedAreas.length === 0 ? (
                                <span className="text-[11px] text-[#94A3B8] italic">No areas linked</span>
                              ) : (
                                matchedAreas.map((area) => (
                                  <span
                                    key={area.id}
                                    className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-[#F1F5F9] border border-[#E2E8F0] text-[#0F172A] text-[11px] font-medium"
                                  >
                                    <MapPin className="w-2.5 h-2.5 text-[#2563EB]" />
                                    {area.name}
                                  </span>
                                ))
                              )}
                            </div>
                          </td>
                          <td className="py-3 px-3 text-right font-mono tabular-nums font-semibold text-[#0F172A] align-top">
                            {matchedParties.length}
                          </td>
                          <td className="py-3 px-3 text-right font-mono tabular-nums font-semibold text-[#B91C1C] align-top">
                            {formatINR(receivablesPaise)}
                          </td>
                          <td className="py-3 px-3 text-right align-top" onClick={(e) => e.stopPropagation()}>
                            <div className="inline-flex items-center gap-1.5">
                              <button
                                type="button"
                                onClick={() => handleStartEditRoute(route)}
                                className="h-8 px-2 bg-white hover:bg-[#EFF6FF] border border-[#E2E8F0] rounded-[6px] text-[#2563EB] text-xs font-semibold inline-flex items-center gap-1 cursor-pointer"
                              >
                                <Edit3 className="w-3.5 h-3.5" />
                                <span>Edit</span>
                              </button>
                              <button
                                type="button"
                                disabled={isReadOnlyLicense}
                                onClick={() => void handleDeleteRoute(route)}
                                className="h-8 w-8 inline-flex items-center justify-center bg-white hover:bg-[#FEF2F2] border border-[#E2E8F0] rounded-[6px] text-[#B91C1C] cursor-pointer disabled:opacity-50"
                                title="Delete Route"
                              >
                                <Trash2 className="w-3.5 h-3.5" />
                              </button>
                            </div>
                          </td>
                        </tr>
                      ))
                    )}
                  </tbody>
                </table>
              </div>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-left border-collapse">
                  <thead className="bg-[#F8FAFC] border-b border-[#E2E8F0] text-[11px] font-semibold uppercase text-[#475569]">
                    <tr>
                      <th className="py-2.5 px-3">Area Name</th>
                      <th className="py-2.5 px-3">City / Code</th>
                      <th className="py-2.5 px-3 text-right">Parties</th>
                      <th className="py-2.5 px-3 text-right">Receivable</th>
                      <th className="py-2.5 px-3 text-right">Actions</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[#E2E8F0]">
                    {filteredAreas.length === 0 ? (
                      <tr>
                        <td colSpan={5} className="py-10 text-center text-[#64748B]">
                          No areas found. Add your first Area on the left.
                        </td>
                      </tr>
                    ) : (
                      filteredAreas.map((area) => {
                        const stats = areaCustomerStats.get(area.id) || { count: 0, receivablesPaise: 0 };
                        return (
                          <tr key={area.id} className="hover:bg-[#F8FAFC]">
                            <td className="py-3 px-3 font-semibold text-[#0F172A] text-[13px]">
                              {area.name}
                            </td>
                            <td className="py-3 px-3 text-[#475569]">
                              {[area.code, area.city].filter(Boolean).join(' • ') || '—'}
                            </td>
                            <td className="py-3 px-3 text-right font-mono tabular-nums font-semibold text-[#0F172A]">
                              {stats.count}
                            </td>
                            <td className="py-3 px-3 text-right font-mono tabular-nums font-semibold text-[#B91C1C]">
                              {formatINR(stats.receivablesPaise)}
                            </td>
                            <td className="py-3 px-3 text-right">
                              <div className="inline-flex items-center gap-1.5">
                                <button
                                  type="button"
                                  onClick={() => handleStartEditArea(area)}
                                  className="h-8 px-2 bg-white hover:bg-[#EFF6FF] border border-[#E2E8F0] rounded-[6px] text-[#2563EB] text-xs font-semibold inline-flex items-center gap-1 cursor-pointer"
                                >
                                  <Edit3 className="w-3.5 h-3.5" />
                                  <span>Edit</span>
                                </button>
                                <button
                                  type="button"
                                  disabled={isReadOnlyLicense}
                                  onClick={() => void handleDeleteArea(area)}
                                  className="h-8 w-8 inline-flex items-center justify-center bg-white hover:bg-[#FEF2F2] border border-[#E2E8F0] rounded-[6px] text-[#B91C1C] cursor-pointer disabled:opacity-50"
                                  title="Delete Area"
                                >
                                  <Trash2 className="w-3.5 h-3.5" />
                                </button>
                              </div>
                            </td>
                          </tr>
                        );
                      })
                    )}
                  </tbody>
                </table>
              </div>
            )}
          </div>

          {/* Drilldown Panel when a specific Route is filtered */}
          {selectedRouteFilterId !== 'ALL' && (
            <div className="bg-white border border-[#E2E8F0] rounded-[6px] overflow-hidden">
              <div className="px-4 py-2.5 bg-[#EFF6FF]/60 border-b border-[#E2E8F0] flex items-center justify-between">
                <div className="flex items-center gap-2 font-semibold text-[#0F172A]">
                  <Users className="w-4 h-4 text-[#2563EB]" />
                  <span>
                    Customers on Selected Route ({activeRouteCustomers.length})
                  </span>
                </div>
                <button
                  type="button"
                  onClick={() => setSelectedRouteFilterId('ALL')}
                  className="text-xs font-semibold text-[#2563EB] hover:underline cursor-pointer"
                >
                  Show All Routes
                </button>
              </div>
              {activeRouteCustomers.length === 0 ? (
                <div className="p-4 text-xs text-[#64748B]">
                  No customers are currently assigned to the areas in this Route.
                </div>
              ) : (
                <div className="divide-y divide-[#E2E8F0] max-h-60 overflow-y-auto">
                  {activeRouteCustomers.map((party) => (
                    <div key={party.id} className="px-4 py-2.5 flex items-center justify-between gap-2">
                      <div>
                        <div className="font-semibold text-[#0F172A]">{party.name}</div>
                        <div className="text-[11px] text-[#64748B]">
                          {[party.area_name, party.main_area, party.city].filter(Boolean).join(' • ') || 'General'}
                        </div>
                      </div>
                      <div className="font-mono tabular-nums font-semibold text-[#0F172A]">
                        {formatINR(Math.abs(party.current_balance_paise || 0))} {(party.current_balance_paise || 0) < 0 ? 'Cr' : 'Dr'}
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

export default function AreasPage() {
  return (
    <ModuleErrorBoundary moduleName="Area & Route Master">
      <AreasPageContent />
    </ModuleErrorBoundary>
  );
}
