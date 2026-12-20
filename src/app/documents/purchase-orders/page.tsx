'use client';

import B2BDocumentsWorkspace from '@/components/b2b/B2BDocumentsWorkspace';
import { ModuleErrorBoundary } from '@/components/ModuleErrorBoundary';

export default function PurchaseOrdersPage() {
  return (
    <ModuleErrorBoundary moduleName="Purchase Orders">
      <B2BDocumentsWorkspace docType="PURCHASE_ORDER" />
    </ModuleErrorBoundary>
  );
}
