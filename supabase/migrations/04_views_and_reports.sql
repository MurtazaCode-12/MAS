-- ==============================================================================
-- MAS (Mcodes Accounting Software) - Accounting Views & Reports
-- 04_views_and_reports.sql
-- Trial Balance, Day Book, Profit & Loss, Balance Sheet, and Area Outstanding
-- ==============================================================================

-- ------------------------------------------------------------------------------
-- 1. TRIAL BALANCE FUNCTION
-- ------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION get_trial_balance(p_store_id UUID, p_as_of_date DATE DEFAULT CURRENT_DATE)
RETURNS TABLE (
    account_id UUID,
    account_code VARCHAR(50),
    account_name VARCHAR(255),
    group_name VARCHAR(150),
    category VARCHAR(20),
    total_debit_paise BIGINT,
    total_credit_paise BIGINT,
    net_debit_paise BIGINT,
    net_credit_paise BIGINT
)
LANGUAGE sql
STABLE
AS $$
    SELECT 
        a.id AS account_id,
        a.code AS account_code,
        a.name AS account_name,
        ag.name AS group_name,
        ag.category,
        COALESCE(SUM(jl.debit_paise), 0) + CASE WHEN a.opening_balance_paise > 0 THEN a.opening_balance_paise ELSE 0 END AS total_debit_paise,
        COALESCE(SUM(jl.credit_paise), 0) + CASE WHEN a.opening_balance_paise < 0 THEN ABS(a.opening_balance_paise) ELSE 0 END AS total_credit_paise,
        CASE 
            WHEN (COALESCE(SUM(jl.debit_paise), 0) + CASE WHEN a.opening_balance_paise > 0 THEN a.opening_balance_paise ELSE 0 END) >=
                 (COALESCE(SUM(jl.credit_paise), 0) + CASE WHEN a.opening_balance_paise < 0 THEN ABS(a.opening_balance_paise) ELSE 0 END)
            THEN (COALESCE(SUM(jl.debit_paise), 0) + CASE WHEN a.opening_balance_paise > 0 THEN a.opening_balance_paise ELSE 0 END) -
                 (COALESCE(SUM(jl.credit_paise), 0) + CASE WHEN a.opening_balance_paise < 0 THEN ABS(a.opening_balance_paise) ELSE 0 END)
            ELSE 0 
        END AS net_debit_paise,
        CASE 
            WHEN (COALESCE(SUM(jl.credit_paise), 0) + CASE WHEN a.opening_balance_paise < 0 THEN ABS(a.opening_balance_paise) ELSE 0 END) >
                 (COALESCE(SUM(jl.debit_paise), 0) + CASE WHEN a.opening_balance_paise > 0 THEN a.opening_balance_paise ELSE 0 END)
            THEN (COALESCE(SUM(jl.credit_paise), 0) + CASE WHEN a.opening_balance_paise < 0 THEN ABS(a.opening_balance_paise) ELSE 0 END) -
                 (COALESCE(SUM(jl.debit_paise), 0) + CASE WHEN a.opening_balance_paise > 0 THEN a.opening_balance_paise ELSE 0 END)
            ELSE 0 
        END AS net_credit_paise
    FROM accounts a
    JOIN account_groups ag ON a.group_id = ag.id
    LEFT JOIN journal_lines jl ON jl.account_id = a.id
    LEFT JOIN journal_entries je ON jl.journal_entry_id = je.id AND je.entry_date <= p_as_of_date AND je.status = 'POSTED'
    WHERE a.store_id = p_store_id
    GROUP BY a.id, a.code, a.name, ag.name, ag.category, a.opening_balance_paise
    ORDER BY ag.category, a.code;
$$;

-- ------------------------------------------------------------------------------
-- 2. DAY BOOK FUNCTION
-- ------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION get_day_book(p_store_id UUID, p_date DATE DEFAULT CURRENT_DATE)
RETURNS TABLE (
    entry_id UUID,
    voucher_no VARCHAR(100),
    voucher_type VARCHAR(30),
    entry_date DATE,
    narration TEXT,
    account_code VARCHAR(50),
    account_name VARCHAR(255),
    debit_paise BIGINT,
    credit_paise BIGINT,
    line_narration TEXT
)
LANGUAGE sql
STABLE
AS $$
    SELECT 
        je.id AS entry_id,
        je.voucher_no,
        je.voucher_type,
        je.entry_date,
        je.narration,
        a.code AS account_code,
        a.name AS account_name,
        jl.debit_paise,
        jl.credit_paise,
        jl.line_narration
    FROM journal_entries je
    JOIN journal_lines jl ON jl.journal_entry_id = je.id
    JOIN accounts a ON jl.account_id = a.id
    WHERE je.store_id = p_store_id AND je.entry_date = p_date AND je.status = 'POSTED'
    ORDER BY je.created_at ASC, jl.debit_paise DESC;
$$;

-- ------------------------------------------------------------------------------
-- 3. AREA-WISE OUTSTANDING RECEIVABLES REPORT
-- ------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION get_area_outstanding_report(p_store_id UUID)
RETURNS TABLE (
    area_id UUID,
    area_code VARCHAR(50),
    area_name VARCHAR(150),
    salesman_name VARCHAR(150),
    customer_count BIGINT,
    total_credit_limit_paise BIGINT,
    total_outstanding_paise BIGINT
)
LANGUAGE sql
STABLE
AS $$
    SELECT 
        ar.id AS area_id,
        ar.code AS area_code,
        ar.name AS area_name,
        ar.assigned_salesman AS salesman_name,
        COUNT(p.id) AS customer_count,
        COALESCE(SUM(p.credit_limit_paise), 0) AS total_credit_limit_paise,
        COALESCE(SUM(CASE WHEN p.current_balance_paise > 0 THEN p.current_balance_paise ELSE 0 END), 0) AS total_outstanding_paise
    FROM areas ar
    LEFT JOIN parties p ON p.area_id = ar.id AND p.is_active = TRUE AND p.party_type IN ('CUSTOMER', 'BOTH')
    WHERE ar.store_id = p_store_id
    GROUP BY ar.id, ar.code, ar.name, ar.assigned_salesman
    ORDER BY total_outstanding_paise DESC;
$$;
