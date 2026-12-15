/**
 * Isolated Thermal ESC/POS Hardware Bridge (Tauri Spooler/TCP + QZ Tray Probe)
 * with Automatic Isolated 80mm / 58mm Browser Print Fallback.
 *
 * Zero third-party npm dependencies: reuses pure ASCII ESC/POS byte builder
 * and isolated HTML iframe renderer from ./escpos-builder.
 */

import type { BillPrintData } from './printer';
import {
  PrintPaperFormat,
  WorkstationPrinterConfig,
  isTauriRuntime,
} from './printer-config';
import {
  EscPosStoreInfo,
  buildEscPosReceipt,
  buildEscPosTestSlip,
  formatThermalPlainText,
} from './escpos-builder';
import { buildTestPrintHtml, buildThermalReceiptHtml } from './invoice-templates';
import { printHtmlDocumentSafely } from './print-engine';

export interface ThermalBridgeResult {
  ok: boolean;
  format: 'THERMAL_80MM' | 'THERMAL_58MM';
  channel: 'THERMAL_IFRAME' | 'TAURI_WINDOWS_SPOOLER' | 'TAURI_LAN_TCP' | 'QZ_TRAY';
  usedFallback?: boolean;
  fallbackReason?: string;
  message: string;
  error?: string;
}

function uint8ArrayToBase64(bytes: Uint8Array): string {
  if (typeof Buffer !== 'undefined') {
    return Buffer.from(bytes).toString('base64');
  }
  let binary = '';
  for (let i = 0; i < bytes.length; i++) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary);
}

/**
 * Fast non-blocking probe for local QZ Tray daemon (`window.qz` JS API or localhost WebSocket 8181/8182).
 */
export async function probeQzTrayAvailability(timeoutMs = 700): Promise<{
  available: boolean;
  hasJsApi: boolean;
  endpoint?: string;
  reason?: string;
}> {
  if (typeof window === 'undefined') {
    return { available: false, hasJsApi: false, reason: 'Browser runtime unavailable.' };
  }

  const qz = (window as any).qz;
  if (qz?.websocket) {
    try {
      if (typeof qz.websocket.isActive === 'function' && qz.websocket.isActive()) {
        return { available: true, hasJsApi: true, endpoint: 'window.qz' };
      }
      await Promise.race([
        qz.websocket.connect({ retries: 0, delay: 0 }),
        new Promise((_, reject) => setTimeout(() => reject(new Error('QZ Tray connect timed out.')), timeoutMs)),
      ]);
      return { available: true, hasJsApi: true, endpoint: 'window.qz' };
    } catch (err: any) {
      return {
        available: false,
        hasJsApi: true,
        reason: err?.message || 'QZ Tray websocket unreachable.',
      };
    }
  }

  if (typeof WebSocket === 'undefined') {
    return { available: false, hasJsApi: false, reason: 'WebSocket API unavailable.' };
  }

  const endpoints = ['wss://localhost:8181', 'ws://localhost:8182'];
  for (const url of endpoints) {
    const ok = await new Promise<boolean>((resolve) => {
      let settled = false;
      const done = (val: boolean) => {
        if (settled) return;
        settled = true;
        resolve(val);
      };
      const timer = setTimeout(() => done(false), timeoutMs);
      try {
        const ws = new WebSocket(url);
        ws.onopen = () => {
          clearTimeout(timer);
          try {
            ws.close();
          } catch {}
          done(true);
        };
        ws.onerror = () => {
          clearTimeout(timer);
          done(false);
        };
      } catch {
        clearTimeout(timer);
        done(false);
      }
    });
    if (ok) {
      return {
        available: true,
        hasJsApi: false,
        endpoint: url,
        reason: 'QZ Tray socket detected without window.qz client script.',
      };
    }
  }

  return {
    available: false,
    hasJsApi: false,
    reason: 'QZ Tray service is not running on localhost:8181/8182.',
  };
}

async function sendViaQzTray(
  bytes: Uint8Array,
  printerName: string
): Promise<{ ok: boolean; error?: string }> {
  const probe = await probeQzTrayAvailability(700);
  if (!probe.available) {
    return { ok: false, error: probe.reason || 'QZ Tray offline.' };
  }

  const qz = typeof window !== 'undefined' ? (window as any).qz : undefined;
  if (!qz?.configs?.create || !qz?.print) {
    return {
      ok: false,
      error: 'QZ Tray JS API (window.qz) not loaded in page.',
    };
  }

  try {
    let targetPrinter = printerName.trim();
    if (!targetPrinter && qz.printers?.getDefault) {
      targetPrinter = await qz.printers.getDefault();
    }
    if (!targetPrinter) {
      return { ok: false, error: 'No QZ Tray default printer configured.' };
    }
    const cfg = qz.configs.create(targetPrinter);
    const payload = [
      {
        type: 'raw',
        format: 'base64',
        data: uint8ArrayToBase64(bytes),
      },
    ];
    await qz.print(cfg, payload);
    return { ok: true };
  } catch (err: any) {
    return { ok: false, error: err?.message || String(err) };
  }
}

async function sendViaTauri(
  bytes: Uint8Array,
  mode: 'TAURI_WINDOWS_SPOOLER' | 'TAURI_LAN_TCP',
  printerName: string,
  lanIp: string,
  lanPort: number
): Promise<{ ok: boolean; error?: string }> {
  if (!isTauriRuntime()) {
    return { ok: false, error: 'Tauri desktop runtime is not active.' };
  }

  try {
    const { invoke } = await import('@tauri-apps/api/core');
    if (mode === 'TAURI_LAN_TCP') {
      if (!lanIp.trim()) {
        return { ok: false, error: 'Thermal LAN printer IP is empty.' };
      }
      await invoke('print_raw_escpos_tcp', {
        ip: lanIp.trim(),
        port: lanPort || 9100,
        data: Array.from(bytes),
      });
      return { ok: true };
    }

    if (!printerName.trim()) {
      return { ok: false, error: 'No Windows printer selected in Printer Setup.' };
    }
    await invoke('print_raw_escpos_windows', {
      printerName: printerName.trim(),
      data: Array.from(bytes),
    });
    return { ok: true };
  } catch (err: any) {
    return { ok: false, error: err?.message || String(err) };
  }
}

/**
 * Dispatches 80mm / 58mm thermal printing via configured ESC/POS bridge
 * (Tauri Spooler, Tauri LAN TCP, or QZ Tray), automatically falling back
 * to the isolated 80mm/58mm Browser Print iframe if any bridge is unavailable.
 */
export async function dispatchThermalWithBridge(
  voucher: BillPrintData,
  cfg: WorkstationPrinterConfig,
  storeMeta: EscPosStoreInfo = {},
  options?: {
    format?: 'THERMAL_80MM' | 'THERMAL_58MM';
    forceBrowserFallback?: boolean;
    isTestSlip?: boolean;
  }
): Promise<ThermalBridgeResult> {
  const format: 'THERMAL_80MM' | 'THERMAL_58MM' =
    options?.format ||
    (cfg.estimateMemoFormat === 'THERMAL_58MM' ? 'THERMAL_58MM' : 'THERMAL_80MM');
  const widthChars: 48 | 32 = format === 'THERMAL_58MM' ? 32 : 48;
  const widthMm: 80 | 58 = format === 'THERMAL_58MM' ? 58 : 80;

  let bridgeFailureReason: string | undefined;

  if (!options?.forceBrowserFallback && cfg.thermalMode !== 'BROWSER_DIALOG') {
    const bytes = options?.isTestSlip
      ? buildEscPosTestSlip(storeMeta, widthChars, {
          autoCut: cfg.thermalAutoCut,
          openDrawer: cfg.thermalOpenDrawer,
        })
      : buildEscPosReceipt(voucher, storeMeta, widthChars, {
          autoCut: cfg.thermalAutoCut,
          openDrawer: cfg.thermalOpenDrawer,
        });

    if (cfg.thermalMode === 'TAURI_WINDOWS_SPOOLER' || cfg.thermalMode === 'TAURI_LAN_TCP') {
      const tauriRes = await sendViaTauri(
        bytes,
        cfg.thermalMode,
        cfg.thermalPrinterName,
        cfg.thermalLanIp,
        cfg.thermalLanPort
      );
      if (tauriRes.ok) {
        return {
          ok: true,
          format,
          channel: cfg.thermalMode,
          message: `Printed silently via ${
            cfg.thermalMode === 'TAURI_LAN_TCP'
              ? `LAN ${cfg.thermalLanIp}:${cfg.thermalLanPort}`
              : cfg.thermalPrinterName
          } (${widthMm}mm ESC/POS).`,
        };
      }
      bridgeFailureReason = tauriRes.error || 'Tauri ESC/POS printer unreachable.';
    } else if (cfg.thermalMode === 'QZ_TRAY') {
      const qzRes = await sendViaQzTray(bytes, cfg.thermalPrinterName);
      if (qzRes.ok) {
        return {
          ok: true,
          format,
          channel: 'QZ_TRAY',
          message: `Printed silently via QZ Tray (${widthMm}mm ESC/POS).`,
        };
      }
      bridgeFailureReason = qzRes.error || 'QZ Tray bridge unavailable.';
    }
  }

  // Standard Browser Print (or automatic seamless fallback when bridge is unavailable)
  const thermalWidth = widthMm === 58 ? '58mm' : '80mm';
  try {
    const html = options?.isTestSlip
      ? buildTestPrintHtml(storeMeta, thermalWidth)
      : buildThermalReceiptHtml(voucher, storeMeta, thermalWidth);
    const docTitle = options?.isTestSlip ? `TestSlip-${thermalWidth}` : voucher.invoiceNumber;
    const iframeRes = await printHtmlDocumentSafely(html, thermalWidth, docTitle);
    const isFallback = Boolean(bridgeFailureReason);

    return {
      ok: iframeRes.ok,
      format,
      channel: 'THERMAL_IFRAME',
      usedFallback: isFallback,
      fallbackReason: bridgeFailureReason,
      message: iframeRes.ok
        ? isFallback
          ? `Silent bridge unavailable (${bridgeFailureReason}) — opened isolated ${widthMm}mm browser print automatically.`
          : `Opened isolated ${widthMm}mm thermal receipt print dialog.`
        : `Thermal browser print failed: ${iframeRes.error || 'Unknown error'}`,
      error: iframeRes.error,
    };
  } catch (err: unknown) {
    const errMsg = err instanceof Error ? err.message : String(err);
    return {
      ok: false,
      format,
      channel: 'THERMAL_IFRAME',
      usedFallback: Boolean(bridgeFailureReason),
      fallbackReason: bridgeFailureReason,
      message: `Thermal print failed: ${errMsg}`,
      error: errMsg,
    };
  }
}

export {
  buildEscPosReceipt,
  buildEscPosTestSlip,
  buildThermalReceiptHtml,
  formatThermalPlainText,
};
export type { PrintPaperFormat };
