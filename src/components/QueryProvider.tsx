'use client';

import React, { useState } from 'react';
import { QueryClientProvider } from '@tanstack/react-query';
import { getSharedQueryClient } from '@/lib/sync-accounting-state';

export function QueryProvider({ children }: { children: React.ReactNode }) {
  const [queryClient] = useState(() => getSharedQueryClient());

  return (
    <QueryClientProvider client={queryClient}>
      {children}
    </QueryClientProvider>
  );
}
