'use client';

import React, { useState, useEffect, useRef } from 'react';
import { useRouter, usePathname } from 'next/navigation';
import { 
  Search, 
  Users, 
  Package, 
  Receipt, 
  FileText, 
  FileCheck, 
  Layers, 
  Settings, 
  ArrowRight, 
  History, 
  Copy, 
  Truck, 
  Trash2, 
  X,
  CreditCard,
  PieChart,
  ShieldAlert,
  Camera
} from 'lucide-react';
import { getCachedParties, getCachedProducts, CachedParty, CachedProduct } from '@/lib/offline-store';
import { useTenantConfig } from '@/context/TenantConfigContext';
import { useAuth } from '@/context/AuthContext';
import { isRouteEnabled } from '@/config/feature-flags';
import { isStrictPlatformSuperAdmin } from '@/lib/super-admin';

interface CommandItem {
  id: string;
  category: 'PAGES' | 'CUSTOMERS' | 'PRODUCTS' | 'ACTIONS';
  title: string;
  subtitle?: string;
  icon: any;
  action: () => void;
}

const STATIC_PAGES = [
  // 1. Billing & Sales (F2)
  { title: 'Billing Counter (F2)', path: '/', subtitle: 'POS & Fast Invoice Generation (Tax / Memo)', icon: Receipt, hub: 'Billing & Sales' },
  { title: 'Cash Entry (FIFO Receipts)', path: '/cash-entry', subtitle: 'Customer cash/bank/UPI receipt allocation & discounts', icon: CreditCard, hub: 'Billing & Sales' },
  { title: 'Master Bill Register & Recovery Desk', path: '/invoices', subtitle: 'All bills repository, partial payments & recovery queue', icon: FileText, hub: 'Billing & Sales' },
  { title: 'Sales Orders Pipeline', path: '/orders', subtitle: 'Order-to-dispatch workflow', icon: FileCheck, hub: 'Billing & Sales' },
  { title: 'Packing Slips Queue', path: '/packing-slips', subtitle: 'Warehouse dispatch & packing', icon: Truck, hub: 'Billing & Sales' },
  { title: 'Sales Returns (Credit Notes)', path: '/credit-notes', subtitle: 'Goods return credit vouchers', icon: FileText, hub: 'Billing & Sales' },
  { title: 'Purchase Returns (Debit Notes)', path: '/debit-notes', subtitle: 'Supplier debit notes & returns', icon: FileText, hub: 'Billing & Sales' },
  { title: 'Recurring Billing Retainers', path: '/recurring', subtitle: 'Repeat subscriptions & contracts', icon: History, hub: 'Billing & Sales' },

  // 2. Parties (F4)
  { title: 'Customer Accounts & Ledgers (F4)', path: '/customers', subtitle: 'Party accounts, balances & statements', icon: Users, hub: 'Parties' },
  { title: 'Supplier Accounts & Bills', path: '/vendor-bills', subtitle: 'Vendor purchase records & payables', icon: Users, hub: 'Parties' },
  { title: 'District & Area Routes Master', path: '/areas', subtitle: 'Geographic salesman delivery routes', icon: Layers, hub: 'Parties' },
  { title: 'Salesmen & Commissions', path: '/salesmen', subtitle: 'Field agents performance tracking', icon: Users, hub: 'Parties' },

  // 3. Inventory & Purchases
  { title: 'Stock Master & Items Catalog', path: '/products', subtitle: 'Item → Type & Size pricing, HSN & UOM matrix', icon: Package, hub: 'Inventory & Purchases' },
  { title: 'Purchase Orders & Supplier Inward', path: '/purchases', subtitle: 'Purchase orders & goods receipts', icon: Package, hub: 'Inventory & Purchases' },
  { title: 'Multi-Godown Transfers & Challans', path: '/transfers', subtitle: 'Inter-warehouse stock movements', icon: Truck, hub: 'Inventory & Purchases' },
  { title: 'Godown Locations Master', path: '/warehouses', subtitle: 'Multiple store & godown sites', icon: Layers, hub: 'Inventory & Purchases' },
  { title: 'Low Stock & Reorder Alerts', path: '/inventory-alerts', subtitle: 'Threshold monitoring & replenishment', icon: Package, hub: 'Inventory & Purchases' },
  { title: 'Item Assembly & BOM', path: '/bom', subtitle: 'Bill of Materials & component yield', icon: Package, hub: 'Inventory & Purchases' },

  // 4. Accounts & Finance
  { title: 'Cash & Bank Book (Daily Hisab)', path: '/daybook', subtitle: 'Double-entry daily inflow/outflow ledger', icon: History, hub: 'Accounts & Finance' },
  { title: 'Bank Reconciliation & Match', path: '/banking', subtitle: 'Bank statement statement matching', icon: CreditCard, hub: 'Accounts & Finance' },
  { title: 'PDC Cheque Register', path: '/pdc', subtitle: 'Post-dated cheque lifecycle & banking', icon: CreditCard, hub: 'Accounts & Finance' },
  { title: 'Shop Expenses Register', path: '/expenses', subtitle: 'Operating expenses with receipt attachments', icon: History, hub: 'Accounts & Finance' },
  { title: 'Fixed Assets Register', path: '/assets', subtitle: 'Depreciation & equipment tracking', icon: Layers, hub: 'Accounts & Finance' },
  { title: 'Projects & Job Costing', path: '/projects', subtitle: 'Client project revenue & expense audit', icon: Layers, hub: 'Accounts & Finance' },

  // 5. Reports, Ledgers & GST
  { title: 'Customer-Based Ledger', path: '/ledgers/customer', subtitle: 'Party statement, debit/credit rows & closing balance', icon: FileText, hub: 'Ledgers' },
  { title: 'Area-Based Ledger', path: '/ledgers/area', subtitle: 'Area totals, party-wise collections & dues', icon: Layers, hub: 'Ledgers' },
  { title: 'Salesperson-Based Ledger', path: '/ledgers/salesperson', subtitle: 'Salesperson sales, collections & pending balances', icon: Users, hub: 'Ledgers' },
  { title: 'Product-Wise Sales Report', path: '/reports/product-wise', subtitle: 'Quantity & net billed totals grouped by product/type & month', icon: PieChart, hub: 'Reports & GST' },
  { title: 'Sales & Product Reports (Day/Month)', path: '/reports', subtitle: 'Day-wise & month-wise analytics and trends', icon: PieChart, hub: 'Reports & GST' },
  { title: 'Outstanding Aging & Recovery Analysis', path: '/aging', subtitle: '0-30, 31-60, 61-90, 90+ days credit audit', icon: PieChart, hub: 'Reports & GST' },
  { title: 'Taxation & Statutory Filings', path: '/taxation', subtitle: 'GSTR-1, GSTR-3B & fiscal year period locking', icon: FileCheck, hub: 'Reports & GST' },
  { title: 'Trial Balance & Financial Statements', path: '/trial-balance', subtitle: 'Double-entry trial balance ledger verification', icon: PieChart, hub: 'Reports & GST' },

  // 6. Settings & Admin
  { title: 'Company Profile & Shop Settings', path: '/admin', subtitle: 'Legal branding, GSTIN, invoice prefixes & bank A/c', icon: Settings, hub: 'Settings & Admin' },
  { title: 'Local Backups (3-Copy Rolling)', path: '/settings/backups', subtitle: 'Daily & pre-bulk offline snapshots + JSON restore', icon: Package, hub: 'Settings & Admin' },
  { title: 'Staff Logins & Role Permissions (RBAC)', path: '/staff', subtitle: 'Cashier logins, PIN override & permission toggles', icon: Users, hub: 'Settings & Admin' },
  { title: 'Full Company Backup (JSON & Excel)', path: '/admin#backup', subtitle: '1-click client-side export of entire organization', icon: Package, hub: 'Settings & Admin' },
  { title: 'Pending Approvals Queue', path: '/approvals', subtitle: 'Rate, discount & expense approval requests', icon: FileCheck, hub: 'Settings & Admin' },
  { title: 'Recycle Bin & Void Archive', path: '/recycle-bin', subtitle: 'Soft-deleted bills & void audit trail', icon: Trash2, hub: 'Settings & Admin' },
  { title: 'Super-Admin Multi-Tenant Console', path: '/super-admin', subtitle: 'Manage organization tenants, licenses & modules', icon: ShieldAlert, hub: 'Settings & Admin', superAdminOnly: true },
];

export default function CommandPalette() {
  const router = useRouter();
  const pathname = usePathname();
  const { isStockTrackingEnabled, isReadOnlyLicense } = useTenantConfig();
  const { user, isSuperAdmin, isAuthInitialized, isLoading: authLoading, isProfileLoading } = useAuth();
  const canShowSuperAdminConsole = Boolean(
    isAuthInitialized &&
      !authLoading &&
      !isProfileLoading &&
      isSuperAdmin === true &&
      isStrictPlatformSuperAdmin(user)
  );
  const [isOpen, setIsOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [selectedIndex, setSelectedIndex] = useState(0);
  const [parties, setParties] = useState<CachedParty[]>([]);
  const [products, setProducts] = useState<CachedProduct[]>([]);

  const inputRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLDivElement>(null);

  // Global Ctrl+K / Cmd+K listener
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setIsOpen((prev) => !prev);
      } else if (e.key === 'Escape' && isOpen) {
        e.preventDefault();
        setIsOpen(false);
      }
    };

    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [isOpen]);

  // Load parties and products on modal open
  useEffect(() => {
    if (isOpen) {
      setQuery('');
      setSelectedIndex(0);
      setTimeout(() => inputRef.current?.focus(), 50);

      Promise.all([getCachedParties(), getCachedProducts()]).then(([pts, prods]) => {
        setParties(pts);
        setProducts(prods);
      });
    }
  }, [isOpen]);

  // Build filtered items
  const items: CommandItem[] = [];
  const q = query.trim().toLowerCase();

  // 1. Pages matching query
  const matchingPages = STATIC_PAGES.filter((p: any) => {
    if (!isRouteEnabled(p.path)) return false;
    if (p.superAdminOnly && !canShowSuperAdminConsole) return false;
    if (!isStockTrackingEnabled && p.path === '/inventory-alerts') return false;
    return !q || p.title.toLowerCase().includes(q) || p.subtitle.toLowerCase().includes(q);
  }).slice(0, 5);

  matchingPages.forEach((p) => {
    items.push({
      id: `page-${p.path}`,
      category: 'PAGES',
      title: p.title,
      subtitle: p.subtitle,
      icon: p.icon,
      action: () => {
        setIsOpen(false);
        router.push(p.path);
      },
    });
  });

  // Quick Action: AI Scan Bill / Memo (shown by default & on matching keywords when write-enabled)
  if (
    !isReadOnlyLicense &&
    (!q ||
      'scan bill memo ai ocr photo camera invoice'.includes(q) ||
      q.includes('scan') ||
      q.includes('memo') ||
      q.includes('photo'))
  ) {
    items.push({
      id: 'action-scan-bill',
      category: 'ACTIONS',
      title: 'Scan Bill / Memo with AI',
      subtitle: 'Upload photo of handwritten memo or printed Tax Invoice',
      icon: Camera,
      action: () => {
        setIsOpen(false);
        if (pathname === '/') {
          window.dispatchEvent(new CustomEvent('mas-open-scan-bill'));
        } else {
          router.push('/?open_scan=1');
        }
      },
    });
  }

  // 2. Customers matching query
  if (q) {
    const matchingParties = parties
      .filter((party) => 
        party.name.toLowerCase().includes(q) || 
        (party.phone && party.phone.includes(q)) ||
        (party.gstin && party.gstin.toLowerCase().includes(q))
      )
      .slice(0, 4);

    matchingParties.forEach((party) => {
      items.push({
        id: `party-${party.id}`,
        category: 'CUSTOMERS',
        title: party.name,
        subtitle: `Phone: ${party.phone || 'N/A'} • GST: ${party.gstin || 'Unregistered'} • Area: ${party.area_name || 'N/A'}`,
        icon: Users,
        action: () => {
          setIsOpen(false);
          router.push(`/customers?party_id=${party.id}`);
        },
      });
    });

    // 3. Products matching query
    const matchingProds = products
      .filter((prod) => {
        const code = prod.item_code || prod.sku || '';
        return prod.name.toLowerCase().includes(q) || code.toLowerCase().includes(q);
      })
      .slice(0, 4);

    matchingProds.forEach((prod) => {
      const code = prod.item_code || prod.sku;
      items.push({
        id: `prod-${prod.id}`,
        category: 'PRODUCTS',
        title: prod.name,
        subtitle: isStockTrackingEnabled
          ? `Code: ${code} • Stock: ${prod.current_stock_base_qty} ${prod.base_uom_code}`
          : `Code: ${code} • UOM: ${prod.base_uom_code}`,
        icon: Package,
        action: () => {
          setIsOpen(false);
          router.push(`/products?search=${encodeURIComponent(code)}`);
        },
      });
    });

    // 4. Quick Actions
    if (q.startsWith('inv-') || q.startsWith('est-') || !isNaN(Number(q))) {
      items.push({
        id: `action-clone-${q}`,
        category: 'ACTIONS',
        title: `Search & Clone Bill #${q.toUpperCase()}`,
        subtitle: 'Load bill items and party into fresh draft counter',
        icon: Copy,
        action: () => {
          setIsOpen(false);
          router.push(`/?duplicate_invoice_number=${encodeURIComponent(q.toUpperCase())}`);
        },
      });
    }
  }

  // Keyboard navigation
  const handleKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      setSelectedIndex((prev) => (prev < items.length - 1 ? prev + 1 : 0));
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      setSelectedIndex((prev) => (prev > 0 ? prev - 1 : items.length - 1));
    } else if (e.key === 'Enter') {
      e.preventDefault();
      if (items[selectedIndex]) {
        items[selectedIndex].action();
      }
    }
  };

  // Scroll active item into view
  useEffect(() => {
    if (listRef.current) {
      const activeEl = listRef.current.querySelector(`[data-index="${selectedIndex}"]`);
      if (activeEl) {
        activeEl.scrollIntoView({ block: 'nearest' });
      }
    }
  }, [selectedIndex]);

  if (!isOpen) return null;

  return (
    <div 
      className="fixed inset-0 z-50 flex items-start justify-center pt-20 bg-slate-900/50 p-4 animate-in fade-in duration-100 select-none"
      onClick={() => setIsOpen(false)}
    >
      <div 
        className="bg-white border border-slate-300 rounded-xl max-w-2xl w-full shadow-2xl overflow-hidden animate-in zoom-in-95 duration-100 flex flex-col max-h-[75vh]"
        onClick={(e) => e.stopPropagation()}
        onKeyDown={handleKeyDown}
      >
        {/* Search Input Bar */}
        <div className="flex items-center px-4 py-3.5 border-b border-slate-200 bg-slate-50">
          <Search className="w-5 h-5 text-slate-400 mr-3" />
          <input
            ref={inputRef}
            type="text"
            value={query}
            onChange={(e) => {
              setQuery(e.target.value);
              setSelectedIndex(0);
            }}
            placeholder="Type a page, customer name, item code (ITM-...), or Doc#..."
            className="flex-1 bg-transparent text-sm font-semibold text-slate-900 focus:outline-none placeholder:text-slate-400"
          />
          <span className="bg-slate-200 text-slate-600 px-1.5 py-0.5 rounded text-[10px] font-mono font-bold">
            ESC to close
          </span>
        </div>

        {/* Results List */}
        <div ref={listRef} className="overflow-y-auto divide-y divide-slate-100 p-2 flex-1">
          {items.length === 0 ? (
            <div className="p-8 text-center text-slate-400 text-xs">
              No matching pages, customers, products, or actions found for &quot;{query}&quot;.
            </div>
          ) : (
            items.map((item, idx) => {
              const Icon = item.icon;
              const isSelected = idx === selectedIndex;
              return (
                <div
                  key={item.id}
                  data-index={idx}
                  onClick={() => item.action()}
                  onMouseEnter={() => setSelectedIndex(idx)}
                  className={`px-3 py-2.5 rounded-lg flex items-center justify-between cursor-pointer transition-colors text-xs ${
                    isSelected ? 'bg-blue-600 text-white' : 'hover:bg-slate-50 text-slate-800'
                  }`}
                >
                  <div className="flex items-center space-x-3">
                    <div className={`p-1.5 rounded-md ${isSelected ? 'bg-blue-500 text-white' : 'bg-slate-100 text-slate-600'}`}>
                      <Icon className="w-4 h-4" />
                    </div>
                    <div>
                      <div className="font-bold flex items-center space-x-2">
                        <span>{item.title}</span>
                        <span className={`text-[9px] px-1 py-0.2 rounded font-mono uppercase ${
                          isSelected ? 'bg-blue-700 text-blue-100' : 'bg-slate-100 text-slate-500'
                        }`}>
                          {item.category}
                        </span>
                      </div>
                      {item.subtitle && (
                        <div className={`text-[11px] truncate max-w-md mt-0.5 ${
                          isSelected ? 'text-blue-100' : 'text-slate-500'
                        }`}>
                          {item.subtitle}
                        </div>
                      )}
                    </div>
                  </div>
                  <ArrowRight className={`w-3.5 h-3.5 ${isSelected ? 'text-white' : 'text-slate-400'}`} />
                </div>
              );
            })
          )}
        </div>

        {/* Footer shortcuts */}
        <div className="bg-slate-100 border-t border-slate-200 px-4 py-2 flex items-center justify-between text-[11px] text-slate-500 font-mono">
          <div className="flex items-center space-x-3">
            <span><kbd className="bg-white border border-slate-300 px-1 py-0.5 rounded shadow-sm">↑</kbd> <kbd className="bg-white border border-slate-300 px-1 py-0.5 rounded shadow-sm">↓</kbd> Navigate</span>
            <span><kbd className="bg-white border border-slate-300 px-1.5 py-0.5 rounded shadow-sm">Enter</kbd> Select</span>
            <span><kbd className="bg-white border border-slate-300 px-1.5 py-0.5 rounded shadow-sm">Esc</kbd> Dismiss</span>
          </div>
          <span>MAS Universal Command Palette</span>
        </div>
      </div>
    </div>
  );
}
