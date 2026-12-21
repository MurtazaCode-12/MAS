import {
  CachedProduct,
  CachedParty,
  CachedDistrict,
  CachedArea,
  CachedProductCategory,
} from './offline-store';

export const INITIAL_MOCK_STORE = {
  id: 'a0000000-0000-0000-0000-000000000001',
  code: 'STORE-HQ',
  name: 'MAS Trading & Distribution',
  legal_name: 'MAS Enterprise Pvt Ltd',
  gstin: '27AAAAA0000A1Z5',
  pan: 'AAAAA0000A',
  phone: '+91-9876543210',
  email: 'billing@mcodes-mas.com',
  address_line1: 'Plot 42, Commercial Hub, Sector 18',
  address_line2: 'Near APMC Market',
  city: 'Mumbai',
  state: 'Maharashtra',
  state_code: '27',
  pincode: '400001',
};

export interface Branch {
  id: string;
  code: string;
  name: string;
  city: string;
  state: string;
  state_code: string;
  isMain: boolean;
}

export const MOCK_BRANCHES: Branch[] = [];

export interface CurrencyRate {
  code: string;
  name: string;
  symbol: string;
  rateToInr: number;
}

export const MOCK_CURRENCIES: CurrencyRate[] = [
  { code: 'INR', name: 'Indian Rupee', symbol: '₹', rateToInr: 1.0 },
];

export const INITIAL_MOCK_DISTRICTS: CachedDistrict[] = [
  { id: 'd0000000-0000-0000-0000-000000000001', code: 'DIST-PUNE', name: 'Pune', state: 'Maharashtra', state_code: '27', is_active: true },
  { id: 'd0000000-0000-0000-0000-000000000002', code: 'DIST-SATARA', name: 'Satara', state: 'Maharashtra', state_code: '27', is_active: true },
  { id: 'd0000000-0000-0000-0000-000000000003', code: 'DIST-MUMBAI', name: 'Mumbai City', state: 'Maharashtra', state_code: '27', is_active: true },
];

export const INITIAL_MOCK_AREAS: CachedArea[] = [
  { id: 'b0000000-0000-0000-0000-000000000001', district_id: 'd0000000-0000-0000-0000-000000000001', district_name: 'Pune', code: 'AREA-GENERAL', name: 'Local Route', city: 'Pune' },
];

export const INITIAL_MOCK_CATEGORIES: CachedProductCategory[] = [
  { id: 'c0000000-0000-0000-0000-000000000001', code: 'CAT-FITTINGS', name: 'Fittings & Valves', description: 'Pipes, joints, elbows and brass fittings', is_active: true },
  { id: 'c0000000-0000-0000-0000-000000000002', code: 'CAT-SWITCHES', name: 'Switches & Sockets', description: 'Modular switches, plates, and gang boxes', is_active: true },
  { id: 'c0000000-0000-0000-0000-000000000003', code: 'CAT-LIGHTING', name: 'Lighting & Fixtures', description: 'LED bulbs, panel lights, and tube lights', is_active: true },
  { id: 'c0000000-0000-0000-0000-000000000004', code: 'CAT-WIRES', name: 'Wires & Cables', description: 'FR & FRLS building wires and cables', is_active: true },
];

export const COUNTER_CASH_PARTY: CachedParty = {
  id: 'f0000000-0000-0000-0000-000000000003',
  code: 'CUST-CASH',
  name: 'CASH',
  is_system_cash: true,
  is_cash_counter: true,
  trade_name: 'Walk-in Sale',
  party_type: 'CUSTOMER',
  phone: '9000000000',
  district_id: 'd0000000-0000-0000-0000-000000000001',
  district_name: 'Local',
  area_name: 'Walk-in Counter',
  credit_limit_paise: 0,
  current_balance_paise: 0,
  credit_limit_days: 0,
  state_code: '27',
};

export const INITIAL_MOCK_PARTIES: CachedParty[] = [COUNTER_CASH_PARTY];

export const INITIAL_MOCK_PRODUCTS: CachedProduct[] = [];

export interface QuoteItem {
  id: string;
  quoteNumber: string;
  partyName: string;
  partyPhone: string;
  quoteDate: string;
  validUntil: string;
  totalPaise: number;
  status: 'DRAFT' | 'SENT' | 'ACCEPTED' | 'CONVERTED';
}

export const MOCK_QUOTES: QuoteItem[] = [];

export interface RecurringBillingProfile {
  id: string;
  partyName: string;
  planName: string;
  frequency: 'MONTHLY' | 'QUARTERLY' | 'ANNUALLY';
  nextBillingDate: string;
  amountPaise: number;
  autoSendEmail: boolean;
  status: 'ACTIVE' | 'PAUSED';
}

export const MOCK_RECURRING: RecurringBillingProfile[] = [];

export interface CreditNoteItem {
  id: string;
  creditNoteNumber: string;
  invoiceNumber: string;
  partyName: string;
  issueDate: string;
  reason: string;
  amountPaise: number;
  remainingPaise: number;
  status: 'ISSUED' | 'APPLIED' | 'REFUNDED';
}

export const MOCK_CREDIT_NOTES: CreditNoteItem[] = [];

export interface PurchaseOrder {
  id: string;
  poNumber: string;
  vendorName: string;
  vendorPhone: string;
  poDate: string;
  expectedDate: string;
  totalPaise: number;
  status: 'DRAFT' | 'ORDERED' | 'RECEIVED' | 'BILLED';
}

export const MOCK_PURCHASE_ORDERS: PurchaseOrder[] = [];

export interface VendorBill {
  id: string;
  billNumber: string;
  poNumber?: string;
  vendorName: string;
  billDate: string;
  dueDate: string;
  totalPaise: number;
  paidPaise: number;
  balancePaise: number;
  agingDays: number;
  status: 'UNPAID' | 'PARTIALLY_PAID' | 'PAID';
}

export const MOCK_VENDOR_BILLS: VendorBill[] = [];

export interface ExpenseRecord {
  id: string;
  category: string;
  vendorName: string;
  date: string;
  amountPaise: number;
  submittedBy: string;
  receiptUrl?: string;
  approvalStatus: 'PENDING' | 'APPROVED' | 'REIMBURSED' | 'REJECTED';
}

export const MOCK_EXPENSES: ExpenseRecord[] = [];

export interface Warehouse {
  id: string;
  code: string;
  name: string;
  location: string;
  totalSkus: number;
  totalValuationPaise: number;
  isDefault: boolean;
}

export const MOCK_WAREHOUSES: Warehouse[] = [];

export interface BomKit {
  id: string;
  kitSku: string;
  name: string;
  yieldQuantity: number;
  components: { componentSku: string; componentName: string; qty: number; unitCostPaise: number }[];
  laborCostPaise: number;
  overheadCostPaise: number;
  totalCostPaise: number;
}

export const MOCK_BOM_KITS: BomKit[] = [];

export interface BankStatementLine {
  id: string;
  date: string;
  description: string;
  referenceNo: string;
  withdrawalPaise: number;
  depositPaise: number;
  balancePaise: number;
  isReconciled: boolean;
}

export const MOCK_BANK_STATEMENT: BankStatementLine[] = [];

export interface Employee {
  id: string;
  empCode: string;
  name: string;
  designation: string;
  department: string;
  payType: 'SALARY' | 'HOURLY';
  baseSalaryPaise: number;
  pfPaise: number;
  ptPaise: number;
  tdsPaise: number;
  netPayPaise: number;
  bankAccount: string;
}

export const MOCK_EMPLOYEES: Employee[] = [];

export interface ProjectJob {
  id: string;
  code: string;
  title: string;
  customerName: string;
  budgetPaise: number;
  actualCostPaise: number;
  billedRevenuePaise: number;
  status: 'IN_PROGRESS' | 'COMPLETED' | 'ON_HOLD';
  milestones: { title: string; amountPaise: number; status: 'PENDING' | 'INVOICED' | 'PAID' }[];
}

export const MOCK_PROJECTS: ProjectJob[] = [];

export interface FixedAsset {
  id: string;
  assetCode: string;
  name: string;
  category: string;
  purchaseDate: string;
  purchaseCostPaise: number;
  salvageValuePaise: number;
  usefulLifeYears: number;
  method: 'STRAIGHT_LINE' | 'WRITTEN_DOWN_VALUE';
  accumulatedDepreciationPaise: number;
  currentBookValuePaise: number;
  status: 'ACTIVE' | 'DISPOSED';
}

export const MOCK_FIXED_ASSETS: FixedAsset[] = [];

export interface AuditLogItem {
  id: string;
  timestamp: string;
  user: string;
  action: 'CREATE' | 'UPDATE' | 'VOID' | 'RECONCILE' | 'LOCK_PERIOD';
  entity: string;
  referenceId: string;
  details: string;
}

export const MOCK_AUDIT_LOGS: AuditLogItem[] = [];
