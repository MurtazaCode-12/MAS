'use client';

import React, { useEffect, useState } from 'react';
import {
  Printer,
  RefreshCw,
  CheckCircle2,
  AlertTriangle,
  RotateCcw,
  Monitor,
  Wifi,
  Usb,
} from 'lucide-react';
import {
  PrintPaperFormat,
  ThermalTransportMode,
  WorkstationPrinterConfig,
  isTauriRuntime,
  listOsPrinters,
  loadWorkstationPrinterConfig,
  resetWorkstationPrinterConfig,
  saveWorkstationPrinterConfig,
} from '@/lib/printer-config';
import { printWorkstationTestSlip } from '@/lib/print-dispatcher';
import { formatUserError } from '@/lib/format-user-error';
import { useTenantConfig } from '@/context/TenantConfigContext';

const PAPER_FORMAT_OPTIONS: Array<{ value: PrintPaperFormat; label: string }> = [
  { value: 'MEMO_100x148', label: '10.06 × 14.8 cm Custom Memo (Default)' },
  { value: 'A4', label: 'A4 Laser / PDF (210 × 297 mm)' },
  { value: 'A5', label: 'A5 Half-Page PDF (148 × 210 mm)' },
  { value: 'THERMAL_80MM', label: '80mm Thermal POS (48 cols)' },
  { value: 'THERMAL_58MM', label: '58mm Thermal POS (32 cols)' },
];

export default function PrinterSettingsPanel() {
  const { activeStore, hasFeature } = useTenantConfig();
  const canThermalPrint = hasFeature('thermal_printing');
  const [config, setConfig] = useState<WorkstationPrinterConfig>(() => loadWorkstationPrinterConfig());
  const [inTauri, setInTauri] = useState(false);
  const [osPrinters, setOsPrinters] = useState<string[]>([]);
  const [isRefreshingPrinters, setIsRefreshingPrinters] = useState(false);
  const [isPrintingTest, setIsPrintingTest] = useState(false);
  const [statusBanner, setStatusBanner] = useState<{
    type: 'success' | 'warning' | 'error';
    text: string;
  } | null>(null);

  const handleRefreshPrinters = async () => {
    setIsRefreshingPrinters(true);
    try {
      const res = await listOsPrinters();
      setInTauri(res.isTauri);
      setOsPrinters(res.printers);
      if (res.error) {
        setStatusBanner({
          type: 'warning',
          text: `OS printer list unavailable: ${res.error}`,
        });
      } else if (res.isTauri && res.printers.length > 0 && !config.thermalPrinterName) {
        const updated = saveWorkstationPrinterConfig({ thermalPrinterName: res.printers[0] });
        setConfig(updated);
      }
    } finally {
      setIsRefreshingPrinters(false);
    }
  };

  useEffect(() => {
    setConfig(loadWorkstationPrinterConfig());
    const tauriDetected = isTauriRuntime();
    setInTauri(tauriDetected);
    if (tauriDetected) {
      void handleRefreshPrinters();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const updateField = <K extends keyof WorkstationPrinterConfig>(
    key: K,
    value: WorkstationPrinterConfig[K]
  ) => {
    const updated = saveWorkstationPrinterConfig({ [key]: value });
    setConfig(updated);
    setStatusBanner({
      type: 'success',
      text: 'Workstation printer settings saved locally to this PC.',
    });
    setTimeout(() => setStatusBanner(null), 2500);
  };

  const handlePrintTest = async () => {
    setIsPrintingTest(true);
    setStatusBanner(null);
    try {
      const testFormat: PrintPaperFormat =
        config.estimateMemoFormat === 'THERMAL_58MM' || config.estimateMemoFormat === 'THERMAL_80MM'
          ? config.estimateMemoFormat
          : config.taxInvoiceFormat;

      const res = await printWorkstationTestSlip(
        {
          name: activeStore?.name || 'MAS ENTERPRISE',
          address: activeStore?.full_address || `${activeStore?.city || 'Mumbai'}`,
          phone: activeStore?.phone,
          gstin: activeStore?.gstin,
        },
        testFormat
      );
      setStatusBanner({
        type: res.usedFallback ? 'warning' : res.ok ? 'success' : 'error',
        text: res.message,
      });
    } catch (err: unknown) {
      setStatusBanner({
        type: 'error',
        text: formatUserError(err).message,
      });
    } finally {
      setIsPrintingTest(false);
    }
  };

  const handleReset = () => {
    const def = resetWorkstationPrinterConfig();
    setConfig(def);
    setStatusBanner({
      type: 'success',
      text: 'Reset workstation printer settings to defaults.',
    });
    setTimeout(() => setStatusBanner(null), 2500);
  };

  return (
    <div className="bg-white border border-[#E2E8F0] rounded-[6px] divide-y divide-[#E2E8F0] text-[14px]">
      {/* Header Strip */}
      <div className="px-5 py-4 flex flex-wrap items-center justify-between gap-3">
        <div>
          <div className="flex items-center gap-2">
            <Printer className="w-4 h-4 text-[#2563EB]" />
            <h2 className="text-[16px] font-semibold text-[#0F172A]">
              Workstation Printer Setup
            </h2>
            <span className="px-2 py-0.5 rounded-full text-[11px] font-semibold bg-[#F8FAFC] border border-[#E2E8F0] text-[#475569]">
              {inTauri ? 'Tauri Desktop Runtime' : 'Web Browser Runtime'}
            </span>
          </div>
          <p className="text-xs text-[#475569] mt-1">
            Stored strictly per workstation (`localStorage`) so counter PCs and office PCs can use different A4/A5 laser or 58mm/80mm thermal printers.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={handleReset}
            className="h-10 px-3 bg-white hover:bg-[#F1F5F9] border border-[#E2E8F0] text-[#475569] rounded-[6px] text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer"
          >
            <RotateCcw className="w-3.5 h-3.5" />
            <span>Reset</span>
          </button>

          <button
            type="button"
            disabled={isPrintingTest}
            onClick={() => void handlePrintTest()}
            className="h-10 px-4 bg-[#2563EB] hover:bg-[#1D4ED8] disabled:bg-slate-300 text-white rounded-[6px] text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer"
          >
            <Printer className="w-3.5 h-3.5" />
            <span>{isPrintingTest ? 'Printing...' : 'Print Test Slip'}</span>
          </button>
        </div>
      </div>

      {!canThermalPrint && (
        <div className="px-5 py-3 bg-amber-50 text-amber-900 text-xs font-medium flex items-center gap-2">
          <AlertTriangle className="w-4 h-4 shrink-0 text-amber-600" />
          <span>
            Thermal &amp; ESC/POS receipt printing is disabled for this store by Platform Admin. Standard A4/A5 PDF templates remain available.
          </span>
        </div>
      )}

      {statusBanner && (
        <div
          className={`px-5 py-2.5 text-xs font-medium flex items-center gap-2 ${
            statusBanner.type === 'success'
              ? 'bg-[#ECFDF5] text-[#047857]'
              : statusBanner.type === 'error'
              ? 'bg-[#FEF2F2] text-[#B91C1C]'
              : 'bg-[#FFFBEB] text-[#B45309]'
          }`}
        >
          {statusBanner.type === 'success' ? (
            <CheckCircle2 className="w-4 h-4 shrink-0" />
          ) : (
            <AlertTriangle className="w-4 h-4 shrink-0" />
          )}
          <span>{statusBanner.text}</span>
        </div>
      )}

      {/* Default Voucher Formats & Auto-Print */}
      <div className="p-5 grid grid-cols-1 md:grid-cols-2 gap-4">
        <div>
          <label className="block text-xs font-semibold text-[#475569] mb-1.5">
            Default Tax Invoice Format
          </label>
          <select
            value={config.taxInvoiceFormat}
            onChange={(e) => updateField('taxInvoiceFormat', e.target.value as PrintPaperFormat)}
            className="h-10 w-full bg-white border border-[#E2E8F0] rounded-[6px] px-3 text-[15px] text-[#0F172A] mas-focus-ring"
          >
            {PAPER_FORMAT_OPTIONS.map((opt) => (
              <option
                key={opt.value}
                value={opt.value}
                disabled={!canThermalPrint && opt.value.startsWith('THERMAL_')}
              >
                {opt.label}{!canThermalPrint && opt.value.startsWith('THERMAL_') ? ' (Disabled)' : ''}
              </option>
            ))}
          </select>
        </div>

        <div>
          <label className="block text-xs font-semibold text-[#475569] mb-1.5">
            Default Estimate Memo Format
          </label>
          <select
            value={config.estimateMemoFormat}
            onChange={(e) => updateField('estimateMemoFormat', e.target.value as PrintPaperFormat)}
            className="h-10 w-full bg-white border border-[#E2E8F0] rounded-[6px] px-3 text-[15px] text-[#0F172A] mas-focus-ring"
          >
            {PAPER_FORMAT_OPTIONS.map((opt) => (
              <option
                key={opt.value}
                value={opt.value}
                disabled={!canThermalPrint && opt.value.startsWith('THERMAL_')}
              >
                {opt.label}{!canThermalPrint && opt.value.startsWith('THERMAL_') ? ' (Disabled)' : ''}
              </option>
            ))}
          </select>
        </div>

        <div className="md:col-span-2 flex flex-wrap items-center justify-between gap-3 pt-1">
          <div>
            <div className="text-sm font-medium text-[#0F172A]">Auto-Print Immediately on Save</div>
            <div className="text-xs text-[#475569]">
              When enabled, saving a bill dispatches straight to your configured default format without waiting in a preview modal.
            </div>
          </div>
          <button
            type="button"
            role="switch"
            aria-checked={config.autoPrintOnSave}
            onClick={() => updateField('autoPrintOnSave', !config.autoPrintOnSave)}
            className={`h-10 px-4 rounded-[6px] border text-xs font-semibold cursor-pointer transition-colors ${
              config.autoPrintOnSave
                ? 'bg-[#2563EB] border-[#2563EB] text-white'
                : 'bg-white border-[#E2E8F0] text-[#475569] hover:bg-[#F1F5F9]'
            }`}
          >
            {config.autoPrintOnSave ? 'Enabled' : 'Disabled'}
          </button>
        </div>

        <div className="md:col-span-2 flex flex-wrap items-center justify-between gap-3 pt-2 border-t border-[#E2E8F0]">
          <div>
            <div className="text-sm font-medium text-[#0F172A]">Also Save Local PDF Copy When Sharing on WhatsApp</div>
            <div className="text-xs text-[#475569]">
              By default WhatsApp sharing uploads to private cloud storage and sends a 30-day signed PDF link. Enable this to also download a local PDF copy on this PC.
            </div>
          </div>
          <button
            type="button"
            role="switch"
            aria-checked={config.autoDownloadWhatsappPdf}
            onClick={() => updateField('autoDownloadWhatsappPdf', !config.autoDownloadWhatsappPdf)}
            className={`h-10 px-4 rounded-[6px] border text-xs font-semibold cursor-pointer transition-colors ${
              config.autoDownloadWhatsappPdf
                ? 'bg-[#2563EB] border-[#2563EB] text-white'
                : 'bg-white border-[#E2E8F0] text-[#475569] hover:bg-[#F1F5F9]'
            }`}
          >
            {config.autoDownloadWhatsappPdf ? 'Enabled' : 'Disabled'}
          </button>
        </div>
      </div>

      {/* Thermal Transport Mode & OS/LAN Hardware */}
      <div className={`p-5 space-y-4 ${!canThermalPrint ? 'opacity-50 pointer-events-none select-none' : ''}`}>
        <div>
          <div className="text-xs font-semibold text-[#475569] uppercase tracking-wider mb-2">
            Thermal ESC/POS Hardware Channel
          </div>
          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-2.5">
            {(
              [
                {
                  mode: 'BROWSER_DIALOG',
                  title: 'Standard Browser Print',
                  desc: 'Isolated A4/A5/80mm/58mm iframe dialog (works everywhere & Chrome --kiosk-printing)',
                  icon: Monitor,
                },
                {
                  mode: 'QZ_TRAY',
                  title: 'QZ Tray ESC/POS Bridge',
                  desc: 'Silent WebSocket raw ESC/POS printing in Chrome/Edge with automatic browser fallback',
                  icon: Printer,
                },
                {
                  mode: 'TAURI_WINDOWS_SPOOLER',
                  title: 'Tauri Silent Windows Spooler',
                  desc: 'Direct RAW ESC/POS bytes to USB / shared Windows printer (Tauri Desktop)',
                  icon: Usb,
                },
                {
                  mode: 'TAURI_LAN_TCP',
                  title: 'Tauri Silent LAN / Wi-Fi (9100)',
                  desc: 'Direct TCP/IP ESC/POS stream to network printer IP:9100 (Tauri Desktop)',
                  icon: Wifi,
                },
              ] as Array<{
                mode: ThermalTransportMode;
                title: string;
                desc: string;
                icon: React.ComponentType<{ className?: string }>;
              }>
            ).map((opt) => {
              const Icon = opt.icon;
              const selected = config.thermalMode === opt.mode;
              return (
                <button
                  key={opt.mode}
                  type="button"
                  onClick={() => updateField('thermalMode', opt.mode)}
                  className={`p-3 rounded-[6px] border text-left cursor-pointer transition-colors ${
                    selected
                      ? 'border-[#2563EB] bg-[#EFF6FF]'
                      : 'border-[#E2E8F0] bg-white hover:bg-[#F8FAFC]'
                  }`}
                >
                  <div className="flex items-center gap-2 font-semibold text-xs text-[#0F172A]">
                    <Icon className={`w-4 h-4 ${selected ? 'text-[#2563EB]' : 'text-[#475569]'}`} />
                    <span>{opt.title}</span>
                  </div>
                  <p className="text-[11px] text-[#475569] mt-1 leading-snug">{opt.desc}</p>
                </button>
              );
            })}
          </div>
        </div>

        {/* OS Spooler Picker */}
        <div className="grid grid-cols-1 md:grid-cols-2 gap-4 pt-1">
          <div>
            <label className="block text-xs font-semibold text-[#475569] mb-1.5">
              Thermal Printer Name (Windows Spooler / QZ Tray)
            </label>
            <div className="flex items-center gap-2">
              {osPrinters.length > 0 ? (
                <select
                  value={config.thermalPrinterName}
                  onChange={(e) => updateField('thermalPrinterName', e.target.value)}
                  className="h-10 flex-1 bg-white border border-[#E2E8F0] rounded-[6px] px-3 text-[15px] text-[#0F172A] mas-focus-ring"
                >
                  <option value="">Select installed printer...</option>
                  {osPrinters.map((p) => (
                    <option key={p} value={p}>
                      {p}
                    </option>
                  ))}
                </select>
              ) : (
                <input
                  type="text"
                  value={config.thermalPrinterName}
                  onChange={(e) => updateField('thermalPrinterName', e.target.value)}
                  placeholder="e.g. POS-80 / TVS RP3200"
                  className="h-10 flex-1 bg-white border border-[#E2E8F0] rounded-[6px] px-3 text-[15px] text-[#0F172A] mas-focus-ring"
                />
              )}
              <button
                type="button"
                disabled={isRefreshingPrinters}
                onClick={() => void handleRefreshPrinters()}
                className="h-10 px-3 bg-white hover:bg-[#F1F5F9] border border-[#E2E8F0] text-[#0F172A] rounded-[6px] text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer shrink-0"
                title="Query OS Printers inside Tauri"
              >
                <RefreshCw className={`w-3.5 h-3.5 ${isRefreshingPrinters ? 'animate-spin' : ''}`} />
                <span>Refresh OS Printers</span>
              </button>
            </div>
          </div>

          <div className="grid grid-cols-3 gap-2">
            <div className="col-span-2">
              <label className="block text-xs font-semibold text-[#475569] mb-1.5">
                LAN Thermal Printer IP
              </label>
              <input
                type="text"
                value={config.thermalLanIp}
                onChange={(e) => updateField('thermalLanIp', e.target.value)}
                placeholder="e.g. 192.168.1.200"
                className="h-10 w-full bg-white border border-[#E2E8F0] rounded-[6px] px-3 text-[15px] font-mono text-[#0F172A] mas-focus-ring"
              />
            </div>
            <div>
              <label className="block text-xs font-semibold text-[#475569] mb-1.5">
                Port
              </label>
              <input
                type="number"
                value={config.thermalLanPort}
                onChange={(e) => updateField('thermalLanPort', Number(e.target.value) || 9100)}
                min={1}
                max={65535}
                className="h-10 w-full bg-white border border-[#E2E8F0] rounded-[6px] px-3 text-[15px] font-mono text-right tabular-nums text-[#0F172A] mas-focus-ring"
              />
            </div>
          </div>
        </div>

        {/* ESC/POS Hardware Commands */}
        <div className="flex flex-wrap items-center gap-4 pt-2 border-t border-[#E2E8F0]">
          <label className="inline-flex items-center gap-2 text-xs font-semibold text-[#0F172A] cursor-pointer">
            <input
              type="checkbox"
              checked={config.thermalAutoCut}
              onChange={(e) => updateField('thermalAutoCut', e.target.checked)}
              className="w-4 h-4 rounded border-[#CBD5E1] text-[#2563EB]"
            />
            <span>Auto-Cut Paper After Receipt (ESC/POS `0x1D 0x56`)</span>
          </label>

          <label className="inline-flex items-center gap-2 text-xs font-semibold text-[#0F172A] cursor-pointer">
            <input
              type="checkbox"
              checked={config.thermalOpenDrawer}
              onChange={(e) => updateField('thermalOpenDrawer', e.target.checked)}
              className="w-4 h-4 rounded border-[#CBD5E1] text-[#2563EB]"
            />
            <span>Kick Cash Drawer RJ11 (`0x1B 0x70`)</span>
          </label>
        </div>
      </div>
    </div>
  );
}
