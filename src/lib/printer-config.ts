/**
 * Per-Workstation Printer Hardware Configuration (localStorage-scoped).
 * Never stored in Supabase `stores` so multi-counter PCs keep independent
 * A4/A5 laser vs. 80mm/58mm thermal hardware setups.
 */

export type PrintPaperFormat =
  | 'MEMO_100x148'
  | 'A4'
  | 'A5'
  | 'THERMAL_80MM'
  | 'THERMAL_58MM';

export type ThermalTransportMode =
  | 'BROWSER_DIALOG'
  | 'QZ_TRAY'
  | 'TAURI_WINDOWS_SPOOLER'
  | 'TAURI_LAN_TCP';

export interface WorkstationPrinterConfig {
  taxInvoiceFormat: PrintPaperFormat;
  estimateMemoFormat: PrintPaperFormat;
  autoPrintOnSave: boolean;
  autoDownloadWhatsappPdf: boolean;
  thermalMode: ThermalTransportMode;
  thermalPrinterName: string;
  thermalLanIp: string;
  thermalLanPort: number;
  thermalAutoCut: boolean;
  thermalOpenDrawer: boolean;
}

export const WORKSTATION_PRINTER_STORAGE_KEY = 'mas_workstation_printer_config';

export function isTauriRuntime(): boolean {
  if (typeof window === 'undefined') return false;
  return Boolean((window as any).__TAURI_INTERNALS__ || (window as any).__TAURI__);
}

export function getDefaultWorkstationPrinterConfig(): WorkstationPrinterConfig {
  return {
    taxInvoiceFormat: 'A4',
    estimateMemoFormat: 'MEMO_100x148',
    autoPrintOnSave: false,
    autoDownloadWhatsappPdf: false,
    thermalMode: isTauriRuntime() ? 'TAURI_WINDOWS_SPOOLER' : 'BROWSER_DIALOG',
    thermalPrinterName: '',
    thermalLanIp: '',
    thermalLanPort: 9100,
    thermalAutoCut: true,
    thermalOpenDrawer: false,
  };
}

function normalizeFormat(val: unknown, fallback: PrintPaperFormat): PrintPaperFormat {
  if (
    val === 'MEMO_100x148' ||
    val === 'A4' ||
    val === 'A5' ||
    val === 'THERMAL_80MM' ||
    val === 'THERMAL_58MM'
  ) {
    return val;
  }
  return fallback;
}

function normalizeThermalMode(val: unknown, fallback: ThermalTransportMode): ThermalTransportMode {
  if (
    val === 'BROWSER_DIALOG' ||
    val === 'QZ_TRAY' ||
    val === 'TAURI_WINDOWS_SPOOLER' ||
    val === 'TAURI_LAN_TCP'
  ) {
    return val;
  }
  return fallback;
}

export function loadWorkstationPrinterConfig(): WorkstationPrinterConfig {
  const defaults = getDefaultWorkstationPrinterConfig();
  if (typeof window === 'undefined') return defaults;

  try {
    const raw = window.localStorage.getItem(WORKSTATION_PRINTER_STORAGE_KEY);
    if (!raw) return defaults;
    const parsed = JSON.parse(raw) as Partial<WorkstationPrinterConfig>;
    const portNum = Number(parsed.thermalLanPort);
    return {
      taxInvoiceFormat: normalizeFormat(parsed.taxInvoiceFormat, defaults.taxInvoiceFormat),
      estimateMemoFormat: normalizeFormat(parsed.estimateMemoFormat, defaults.estimateMemoFormat),
      autoPrintOnSave:
        typeof parsed.autoPrintOnSave === 'boolean'
          ? parsed.autoPrintOnSave
          : defaults.autoPrintOnSave,
      autoDownloadWhatsappPdf:
        typeof parsed.autoDownloadWhatsappPdf === 'boolean'
          ? parsed.autoDownloadWhatsappPdf
          : defaults.autoDownloadWhatsappPdf,
      thermalMode: normalizeThermalMode(parsed.thermalMode, defaults.thermalMode),
      thermalPrinterName:
        typeof parsed.thermalPrinterName === 'string' ? parsed.thermalPrinterName : '',
      thermalLanIp: typeof parsed.thermalLanIp === 'string' ? parsed.thermalLanIp : '',
      thermalLanPort:
        Number.isFinite(portNum) && portNum >= 1 && portNum <= 65535 ? Math.round(portNum) : 9100,
      thermalAutoCut:
        typeof parsed.thermalAutoCut === 'boolean'
          ? parsed.thermalAutoCut
          : defaults.thermalAutoCut,
      thermalOpenDrawer:
        typeof parsed.thermalOpenDrawer === 'boolean'
          ? parsed.thermalOpenDrawer
          : defaults.thermalOpenDrawer,
    };
  } catch {
    return defaults;
  }
}

export function saveWorkstationPrinterConfig(
  updates: Partial<WorkstationPrinterConfig>
): WorkstationPrinterConfig {
  const current = loadWorkstationPrinterConfig();
  const next: WorkstationPrinterConfig = {
    ...current,
    ...updates,
    thermalLanPort:
      Number.isFinite(Number(updates.thermalLanPort ?? current.thermalLanPort)) &&
      Number(updates.thermalLanPort ?? current.thermalLanPort) >= 1 &&
      Number(updates.thermalLanPort ?? current.thermalLanPort) <= 65535
        ? Math.round(Number(updates.thermalLanPort ?? current.thermalLanPort))
        : 9100,
  };
  if (typeof window !== 'undefined') {
    try {
      window.localStorage.setItem(WORKSTATION_PRINTER_STORAGE_KEY, JSON.stringify(next));
    } catch {
      // Ignore storage quota errors cleanly
    }
  }
  return next;
}

export function resetWorkstationPrinterConfig(): WorkstationPrinterConfig {
  const defaults = getDefaultWorkstationPrinterConfig();
  if (typeof window !== 'undefined') {
    try {
      window.localStorage.removeItem(WORKSTATION_PRINTER_STORAGE_KEY);
    } catch {
      // Ignore
    }
  }
  return defaults;
}

/**
 * Enumerates installed OS printers inside Tauri Desktop (falls back cleanly in browser).
 */
export async function listOsPrinters(): Promise<{
  printers: string[];
  isTauri: boolean;
  error?: string;
}> {
  const inTauri = isTauriRuntime();
  if (!inTauri) {
    try {
      const qz = typeof window !== 'undefined' ? (window as any).qz : undefined;
      if (qz?.printers?.find) {
        if (qz.websocket && typeof qz.websocket.isActive === 'function' && !qz.websocket.isActive()) {
          await qz.websocket.connect({ retries: 0, delay: 0 });
        }
        const qzList = await qz.printers.find();
        return {
          printers: Array.isArray(qzList) ? qzList.filter(Boolean) : [],
          isTauri: false,
        };
      }
    } catch {
      // Ignore unavailable QZ Tray silently during passive listing
    }
    return { printers: [], isTauri: false };
  }

  try {
    const { invoke } = await import('@tauri-apps/api/core');
    try {
      const names = await invoke<string[]>('list_os_printers');
      return {
        printers: Array.isArray(names) ? names.filter(Boolean) : [],
        isTauri: true,
      };
    } catch (primaryErr: any) {
      // Legacy fallback if Phase 2 Rust command isn't registered yet
      try {
        const devices = await invoke<Array<{ name: string } | string>>('list_printers');
        const names = Array.isArray(devices)
          ? devices.map((d) => (typeof d === 'string' ? d : d?.name)).filter(Boolean)
          : [];
        return { printers: names, isTauri: true };
      } catch {
        return {
          printers: [],
          isTauri: true,
          error: primaryErr?.message || String(primaryErr),
        };
      }
    }
  } catch (err: any) {
    return {
      printers: [],
      isTauri: true,
      error: err?.message || String(err),
    };
  }
}
