'use client';

import React from 'react';
import { ModuleErrorBoundary } from '@/components/ModuleErrorBoundary';
import PrinterSettingsPanel from '@/components/admin/PrinterSettingsPanel';

export default function WorkstationPrintingSettingsPage() {
  return (
    <ModuleErrorBoundary moduleName="Printer Setup">
      <div className="flex-1 bg-slate-100 p-4 sm:p-6 overflow-y-auto text-[15px]">
        <div className="max-w-4xl mx-auto">
          <PrinterSettingsPanel />
        </div>
      </div>
    </ModuleErrorBoundary>
  );
}
