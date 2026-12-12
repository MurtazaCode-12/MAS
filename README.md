# MAS (Mcodes Accounting Software) - Enterprise ERP Suite

**MAS (Mcodes Accounting Software)** is an ultra-fast, robust, and highly scalable hybrid accounting and ERP system designed for fast-paced retail, wholesale, distribution, and manufacturing environments. Built with **Next.js 14 (App Router)**, **TypeScript**, **Tailwind CSS**, **Supabase (PostgreSQL)**, and **Tauri** desktop wrapping.

---

## Complete Enterprise Module Matrix

### 1. Core Bookkeeping & Financials
* **General Ledger (GL):** Central double-entry repository for all financial transactions.
* **Chart of Accounts (COA):** Structured list of Assets, Liabilities, Equity, Revenue, and Expenses with strict debits = credits check.
* **Journal Entries:** Real-time general day book recording sales, receipts, contra vouchers, and reversing journal entries with audit trails (`/daybook`).
* **Accounts Payable (AP):** Inward bill tracking, credit periods, vendor profiles, and 30/60/90+ days aging (`/vendor-bills`).
* **Accounts Receivable (AR):** Customer ledgers, credit limits, route delivery grouping, and statement generation (`/areas`).
* **Bank Reconciliation:** Matching book transactions against imported bank statement feeds (OFX/CSV) to resolve discrepancies (`/banking`).
* **Multi-Currency Support:** Foreign currency transactions (USD, EUR, AED) with dynamic exchange rates and realized/unrealized FX gain/loss tracking (`/currencies`).

### 2. Invoicing & Billing
* **100% Keyboard-First Counter:** Zero-latency retail/wholesale billing with chained cursor movement (<kbd>Enter</kbd> as strictly next field) and instant product search (`/`).
* **Quotes & Estimates:** Commercial proposals with 1-click conversion to sales invoices (`/quotes`).
* **Recurring Billing:** Automated subscription retainers and recurring billing schedules with email dispatch (`/recurring`).
* **Credit Notes & Refunds:** Issuing credits for returned goods or price corrections, with direct application to customer ledger (`/credit-notes`).
* **Hardware Printing:** Instant silent thermal printing (ESC/POS) bypassing the browser print dialog, plus standard statutory A4 Indian GST tax invoices.

### 3. Purchases & Expense Management
* **Purchase Orders (POs):** Vendor order tracking with expected delivery dates and 1-click conversion to vendor bills (`/purchases`).
* **Receipt Capture & OCR:** Photographing or uploading expense receipts with automated extraction of merchant, date, and amount (`/expenses`).
* **Expense Approval Workflows:** Multi-tier manager approval and reimbursement tracking for employee claims (`/expenses`).
* **Bill Tracking & AP Aging:** Scheduling payments and monitoring aging buckets (0-30, 31-60, 61-90, 90+ days).

### 4. Inventory & Supply Chain Management
* **Multi-Tier UOM Logic:** Nested packaging hierarchies (e.g. *1 Box = 12 Sets = 144 Pieces*) tracking stock strictly in atomic base units to prevent fractional loss (`/products`).
* **Costing Methods:** Perpetual inventory valuation supporting FIFO (First-In, First-Out), Weighted Average Cost (WAC), and LIFO (`/warehouses`).
* **Multi-Warehouse Management:** Tracking stock across Central Distribution Depots, Storefront Bins, and Regional Transit Hubs (`/warehouses`).
* **Bill of Materials (BOM) & Kitting:** Bundling components and raw materials into finished kits with labor and overhead costing (`/bom`).
* **Barcode Label Generator:** Printing standard EAN-13 / Code 128 thermal sticker sheets for individual items and packaging tiers (`/barcodes`).

### 5. Payroll & Human Resources
* **Salary & Wage Calculation:** Monthly payroll runs for salaried and hourly staff (`/payroll`).
* **Statutory Deductions:** Automatic calculation of Provident Fund (PF), Professional Tax (PT), and TDS income tax.
* **Direct Deposit / Bank Bulk Payouts:** 1-click generation of bank NEFT/RTGS batch payout CSV files for direct salary transfer.
* **Employee Payslips:** Standardized statutory payslips.

### 6. Taxation & Statutory Compliance
* **Tax Calculation Engine:** Automatic CGST, SGST, IGST, and VAT calculation based on state codes and product HSN codes.
* **Statutory Returns (GSTR-1 & GSTR-3B):** Pre-formatted tax summaries and GSTN JSON export for direct portal filing (`/taxation`).
* **E-Way Bills & E-Invoicing:** Indian GST NIC Schema v1.03 IRN payload generation and transport logistics metadata.
* **Immutable Audit Trail:** Tamper-proof, timestamped audit log of all transaction creations, modifications, and voids (`/taxation`).
* **Year-End Closing Wizard:** Financial year period locking, net profit calculation, and retained earnings rollover to owner equity.

### 7. Financial Reporting & Analytics
* **Executive KPI Dashboard:** Real-time visibility into revenue trends, net operating margins, liquid cash runway, and DSO (`/reports`).
* **Profit & Loss (Income Statement):** Real-time tracking of gross sales, COGS, gross margin, operating expenses, and net profit (`/reports`).
* **Balance Sheet:** Complete snapshot of Assets, Liabilities, and Equity as of any selected date (`/reports`).
* **Cash Flow Statement:** Operating, investing, and financing cash flow analysis (`/reports`).
* **Trial Balance:** Mathematical debit/credit balance verification across all general ledger accounts (`/trial-balance`).

### 8. Project & Job Costing
* **Job Estimates vs Actuals:** Comparing projected costs against actual accumulated material and labor expenses (`/projects`).
* **Project Profitability Tracking:** Real-time margin and cost-burn percentage monitoring.
* **Milestone Progressive Billing:** Invoicing clients progressively as project phases are completed (`/projects`).

### 9. Fixed Asset Management
* **Asset Register:** Centralized tracking of capital vehicles, machinery, and IT hardware (`/assets`).
* **Depreciation Schedules:** Automated straight-line and written-down value (WDV) depreciation calculation and ledger posting.
* **Asset Disposal:** Accounting for capital gain or loss when assets are sold or retired.

### 10. System Architecture & Administration
* **Role-Based Access Control (RBAC):** Granular permission matrix across Store Owner, Chief Accountant, Cashier, Warehouse Lead, and Sales Reps (`/admin`).
* **Multi-Branch & Entities:** Managing books for multiple operating companies or branches (Mumbai HQ, Delhi Hub, Bengaluru) with consolidated reporting (`/admin`).
* **Open API & Webhooks:** RESTful API keys and real-time webhook endpoints (`invoice.created`, `payment.settled`, `stock.low`) for CRM and eCommerce integration (`/admin`).
* **Document Vault:** Cloud repository for vendor invoices, contracts, and proof-of-delivery receipts (`/admin`).

---

## Running the Application

### Live Development Server:
```bash
npm run dev -- -p 3001
```
Access at **http://localhost:3001**

### Production Build:
```bash
npm run build
```

### Tauri Native Desktop Build (.exe / .dmg):
```bash
npm run build:tauri
npm run tauri:build
```
