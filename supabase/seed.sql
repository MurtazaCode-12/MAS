-- ==============================================================================
-- MAS (Mcodes Accounting Software) - Initial Seed Data
-- seed.sql
-- ==============================================================================

-- 1. Create Default Store
INSERT INTO stores (
    id, code, name, legal_name, gstin, pan, phone, email,
    address_line1, city, state, state_code, pincode
) VALUES (
    'a0000000-0000-0000-0000-000000000001',
    'STORE-HQ',
    'MAS Trading & Distribution',
    'MAS Private Limited',
    '27AAAAA0000A1Z5',
    'AAAAA0000A',
    '+91-9876543210',
    'billing@mcodes-mas.com',
    'Plot 42, Commercial Hub, Sector 18',
    'Mumbai',
    'Maharashtra',
    '27',
    '400001'
) ON CONFLICT (code) DO NOTHING;

-- 2. Areas & Routes
INSERT INTO areas (id, store_id, code, name, city, assigned_salesman, route_sequence)
VALUES 
    ('b0000000-0000-0000-0000-000000000001', 'a0000000-0000-0000-0000-000000000001', 'AREA-A', 'Route A - Central Market', 'Mumbai', 'Rahul Sharma', 1),
    ('b0000000-0000-0000-0000-000000000002', 'a0000000-0000-0000-0000-000000000001', 'AREA-B', 'Route B - Industrial Zone', 'Mumbai', 'Amit Verma', 2),
    ('b0000000-0000-0000-0000-000000000003', 'a0000000-0000-0000-0000-000000000001', 'AREA-C', 'Route C - Western Outskirts', 'Mumbai', 'Suresh Patel', 3)
ON CONFLICT (store_id, code) DO NOTHING;

-- 3. Standard Account Groups
INSERT INTO account_groups (id, store_id, code, name, category)
VALUES 
    ('c0000000-0000-0000-0000-000000000001', 'a0000000-0000-0000-0000-000000000001', 'GRP-CURR-ASSET', 'Current Assets', 'ASSET'),
    ('c0000000-0000-0000-0000-000000000002', 'a0000000-0000-0000-0000-000000000001', 'GRP-DEBTORS', 'Sundry Debtors', 'ASSET'),
    ('c0000000-0000-0000-0000-000000000003', 'a0000000-0000-0000-0000-000000000001', 'GRP-CREDITORS', 'Sundry Creditors', 'LIABILITY'),
    ('c0000000-0000-0000-0000-000000000004', 'a0000000-0000-0000-0000-000000000001', 'GRP-TAXES', 'Duties & Taxes', 'LIABILITY'),
    ('c0000000-0000-0000-0000-000000000005', 'a0000000-0000-0000-0000-000000000001', 'GRP-SALES', 'Sales Accounts', 'REVENUE'),
    ('c0000000-0000-0000-0000-000000000006', 'a0000000-0000-0000-0000-000000000001', 'GRP-DIRECT-EXP', 'Direct Expenses', 'EXPENSE')
ON CONFLICT (store_id, code) DO NOTHING;

-- 4. Standard Chart of Accounts
INSERT INTO accounts (id, store_id, group_id, code, name, account_type, is_system_account)
VALUES 
    ('d0000000-0000-0000-0000-000000000001', 'a0000000-0000-0000-0000-000000000001', 'c0000000-0000-0000-0000-000000000001', 'ACC-CASH', 'Cash-in-Hand Counter', 'ASSET', TRUE),
    ('d0000000-0000-0000-0000-000000000002', 'a0000000-0000-0000-0000-000000000001', 'c0000000-0000-0000-0000-000000000001', 'ACC-BANK', 'HDFC Bank Current A/c', 'ASSET', TRUE),
    ('d0000000-0000-0000-0000-000000000003', 'a0000000-0000-0000-0000-000000000001', 'c0000000-0000-0000-0000-000000000002', 'ACC-DEBTORS', 'Sundry Trade Debtors Control', 'ASSET', TRUE),
    ('d0000000-0000-0000-0000-000000000004', 'a0000000-0000-0000-0000-000000000001', 'c0000000-0000-0000-0000-000000000005', 'ACC-SALES', 'General Sales Revenue', 'REVENUE', TRUE),
    ('d0000000-0000-0000-0000-000000000005', 'a0000000-0000-0000-0000-000000000001', 'c0000000-0000-0000-0000-000000000004', 'ACC-CGST-OUT', 'Output CGST Account', 'LIABILITY', TRUE),
    ('d0000000-0000-0000-0000-000000000006', 'a0000000-0000-0000-0000-000000000001', 'c0000000-0000-0000-0000-000000000004', 'ACC-SGST-OUT', 'Output SGST Account', 'LIABILITY', TRUE),
    ('d0000000-0000-0000-0000-000000000007', 'a0000000-0000-0000-0000-000000000001', 'c0000000-0000-0000-0000-000000000004', 'ACC-IGST-OUT', 'Output IGST Account', 'LIABILITY', TRUE),
    ('d0000000-0000-0000-0000-000000000008', 'a0000000-0000-0000-0000-000000000001', 'c0000000-0000-0000-0000-000000000006', 'ACC-ROUNDOFF', 'Round Off Account', 'EXPENSE', TRUE)
ON CONFLICT (store_id, code) DO NOTHING;

-- 5. Standard Units of Measure
INSERT INTO units_of_measure (id, store_id, code, name, is_fractional)
VALUES 
    ('e0000000-0000-0000-0000-000000000001', 'a0000000-0000-0000-0000-000000000001', 'PCS', 'Pieces', FALSE),
    ('e0000000-0000-0000-0000-000000000002', 'a0000000-0000-0000-0000-000000000001', 'SET', 'Sets', FALSE),
    ('e0000000-0000-0000-0000-000000000003', 'a0000000-0000-0000-0000-000000000001', 'BOX', 'Boxes', FALSE),
    ('e0000000-0000-0000-0000-000000000004', 'a0000000-0000-0000-0000-000000000001', 'KG', 'Kilograms', TRUE),
    ('e0000000-0000-0000-0000-000000000005', 'a0000000-0000-0000-0000-000000000001', 'CTN', 'Carton', FALSE)
ON CONFLICT (store_id, code) DO NOTHING;

-- 6. Sample Customers in Routes
INSERT INTO parties (
    id, store_id, area_id, code, name, trade_name, party_type, gstin, phone, city, state, state_code,
    credit_limit_paise, credit_days, opening_balance_paise, current_balance_paise
) VALUES 
    (
        'f0000000-0000-0000-0000-000000000001', 'a0000000-0000-0000-0000-000000000001', 'b0000000-0000-0000-0000-000000000001',
        'CUST-001', 'Vikas Electronics & Hardware', 'Vikas Trading Co.', 'CUSTOMER', '27AABCV1234D1Z8',
        '9820112233', 'Mumbai', 'Maharashtra', '27',
        50000000, 30, 0, 1450000 -- 5 Lakh credit limit, 14,500 INR balance
    ),
    (
        'f0000000-0000-0000-0000-000000000002', 'a0000000-0000-0000-0000-000000000001', 'b0000000-0000-0000-0000-000000000002',
        'CUST-002', 'Apex Industrial Supplies', 'Apex Corp', 'CUSTOMER', '27BBBCP5678E1Z4',
        '9833445566', 'Mumbai', 'Maharashtra', '27',
        100000000, 45, 0, 4820000 -- 10 Lakh credit limit, 48,200 INR balance
    ),
    (
        'f0000000-0000-0000-0000-000000000003', 'a0000000-0000-0000-0000-000000000001', NULL,
        'CUST-CASH', 'Walk-in Counter Customer', 'Cash Sales', 'CUSTOMER', NULL,
        '9000000000', 'Mumbai', 'Maharashtra', '27',
        0, 0, 0, 0
    )
ON CONFLICT (store_id, code) DO NOTHING;

-- 7. Sample Products with Multi-Tier UOM (1 Box = 12 Sets = 144 Pieces)
INSERT INTO products (
    id, store_id, sku, barcode, name, description, hsn_code, gst_rate, base_uom_id, current_stock_base_qty, min_stock_alert_qty
) VALUES 
    (
        '10000000-0000-0000-0000-000000000001', 'a0000000-0000-0000-0000-000000000001',
        'SKU-BULB-12W', '8901234567890', 'Havells 12W LED Cool Day Bulb', 'High lumen energy saving B22 base',
        '85395200', 18.00, 'e0000000-0000-0000-0000-000000000001', 1440.000, 144.000 -- 1440 Pieces = 10 Boxes
    ),
    (
        '10000000-0000-0000-0000-000000000002', 'a0000000-0000-0000-0000-000000000001',
        'SKU-SW-16A', '8901234567891', 'Anchor Roma 16A 1-Way Modular Switch', 'Heavy duty poly-carbonate modular switch',
        '85365020', 18.00, 'e0000000-0000-0000-0000-000000000001', 2880.000, 288.000 -- 2880 Pieces = 20 Boxes
    ),
    (
        '10000000-0000-0000-0000-000000000003', 'a0000000-0000-0000-0000-000000000001',
        'SKU-WIRE-1.5MM', '8901234567892', 'Polycab 1.5 sq mm FR Copper Wire Coil', 'Flame retardant 90 meter coil',
        '85444999', 18.00, 'e0000000-0000-0000-0000-000000000001', 500.000, 50.000 -- 500 Coils
    )
ON CONFLICT (store_id, sku) DO NOTHING;

-- Nested Multi-Tier Pricing for Havells Bulb: 1 Box = 12 Sets = 144 Pieces
-- Tier 1: Box (144 pcs) -> Wholesale: 11,520 INR (1152000 paise), Retail: 12,960 INR, MRP: 14,400 INR
-- Tier 2: Set (12 pcs)  -> Wholesale: 1,020 INR (102000 paise), Retail: 1,140 INR, MRP: 1,200 INR
-- Tier 3: Piece (1 pc)  -> Wholesale: 90 INR (9000 paise), Retail: 105 INR (10500 paise), MRP: 120 INR (12000 paise)
INSERT INTO product_uom_tiers (
    product_id, uom_id, tier_level, conversion_multiplier, wholesale_price_paise, retail_price_paise, mrp_paise, is_default_sales_uom
) VALUES 
    ('10000000-0000-0000-0000-000000000001', 'e0000000-0000-0000-0000-000000000003', 1, 144.0000, 1152000, 1296000, 1440000, FALSE),
    ('10000000-0000-0000-0000-000000000001', 'e0000000-0000-0000-0000-000000000002', 2, 12.0000,  102000,  114000,  120000,  FALSE),
    ('10000000-0000-0000-0000-000000000001', 'e0000000-0000-0000-0000-000000000001', 3, 1.0000,   9000,    10500,   12000,   TRUE),

    -- Anchor Switch: 1 Box = 10 Sets = 100 Pieces
    ('10000000-0000-0000-0000-000000000002', 'e0000000-0000-0000-0000-000000000003', 1, 100.0000, 450000,  520000,  600000,  FALSE),
    ('10000000-0000-0000-0000-000000000002', 'e0000000-0000-0000-0000-000000000002', 2, 10.0000,  48000,   55000,   60000,   FALSE),
    ('10000000-0000-0000-0000-000000000002', 'e0000000-0000-0000-0000-000000000001', 3, 1.0000,   5200,    6000,    6500,    TRUE),

    -- Polycab Wire (Coil is Base)
    ('10000000-0000-0000-0000-000000000003', 'e0000000-0000-0000-0000-000000000001', 1, 1.0000,   145000,  165000,  189000,  TRUE)
ON CONFLICT (product_id, uom_id) DO NOTHING;
