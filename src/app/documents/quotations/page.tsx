'use client';

import B2BDocumentsWorkspace from '@/components/b2b/B2BDocumentsWorkspace';
import { ModuleErrorBoundary } from '@/components/ModuleErrorBoundary';

export default function QuotationsPage() {
  return (
    <ModuleErrorBoundary moduleName="Quotations">
      <B2BDocumentsWorkspace docType="QUOTATION" />
    </ModuleErrorBoundary>
  );
}
