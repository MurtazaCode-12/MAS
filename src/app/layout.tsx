import type { Metadata } from 'next';
import './globals.css';
import { QueryProvider } from '@/components/QueryProvider';
import { AuthProvider } from '@/context/AuthContext';
import { TenantConfigProvider } from '@/context/TenantConfigContext';
import { StaffRoleProvider } from '@/context/StaffRoleContext';
import { MasterDataProvider } from '@/context/MasterDataContext';
import AppShell from '@/components/layout/AppShell';

export const metadata: Metadata = {
  title: 'MAS (Mcodes Accounting Software)',
  description: 'Ultra-fast, high-precision retail and wholesale billing & accounting engine',
  manifest: '/manifest.json',
};

export default function RootLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return (
    <html lang="en">
      <body className="bg-slate-100 text-slate-900 min-h-screen max-w-full overflow-x-clip flex flex-col font-sans select-none">
        <QueryProvider>
          <AuthProvider>
            <TenantConfigProvider>
              <StaffRoleProvider>
                <MasterDataProvider>
                  <AppShell>{children}</AppShell>
                </MasterDataProvider>
              </StaffRoleProvider>
            </TenantConfigProvider>
          </AuthProvider>
        </QueryProvider>
      </body>
    </html>
  );
}
