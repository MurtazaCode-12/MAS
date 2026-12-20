'use client';

import B2BDocumentsWorkspace from '@/components/b2b/B2BDocumentsWorkspace';
import { ModuleErrorBoundary } from '@/components/ModuleErrorBoundary';

export default function ProformaInvoicesPage() {
  return (
    <ModuleErrorBoundary moduleName="Proforma Invoices">
      <B2BDocumentsWorkspace docType="PROFORMA_INVOICE" />
    </ModuleErrorBoundary>
  );
}
