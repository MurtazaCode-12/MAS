'use client';

import B2BDocumentsWorkspace from '@/components/b2b/B2BDocumentsWorkspace';
import { ModuleErrorBoundary } from '@/components/ModuleErrorBoundary';

export default function CustomerPOsPage() {
  return (
    <ModuleErrorBoundary moduleName="Received Customer POs">
      <B2BDocumentsWorkspace docType="CUSTOMER_PO" />
    </ModuleErrorBoundary>
  );
}
