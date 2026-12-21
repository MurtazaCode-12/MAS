-- 1033_memo_pins_hash_sync_rpc.sql
-- Extends public.set_store_memo_pins to accept pre-computed 64-char hex domain-salted SHA-256 hashes
-- (for instant local-first save + offline queue sync) as well as raw 4-6 digit PINs,
-- while preserving strict OWNER/COMPANY_ADMIN/Super Admin authorization and audit logging.

ALTER TABLE public.store_settings
    ADD COLUMN IF NOT EXISTS memo_modify_pin_hash TEXT,
    ADD COLUMN IF NOT EXISTS memo_delete_pin_hash TEXT;

DROP FUNCTION IF EXISTS public.set_store_memo_pins(UUID, TEXT, TEXT);

CREATE OR REPLACE FUNCTION public.set_store_memo_pins(
    p_store_id UUID,
    p_modify_pin TEXT DEFAULT NULL,
    p_delete_pin TEXT DEFAULT NULL,
    p_modify_pin_hash TEXT DEFAULT NULL,
    p_delete_pin_hash TEXT DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions, pg_temp
AS $$
DECLARE
    v_actor UUID := auth.uid();
    v_role TEXT;
    v_mod_pin TEXT := NULLIF(btrim(COALESCE(p_modify_pin, '')), '');
    v_del_pin TEXT := NULLIF(btrim(COALESCE(p_delete_pin, '')), '');
    v_mod_hash_in TEXT := NULLIF(lower(btrim(COALESCE(p_modify_pin_hash, ''))), '');
    v_del_hash_in TEXT := NULLIF(lower(btrim(COALESCE(p_delete_pin_hash, ''))), '');
    v_existing_mod TEXT;
    v_existing_del TEXT;
    v_new_mod_hash TEXT;
    v_new_del_hash TEXT;
BEGIN
    PERFORM public.assert_store_access(p_store_id, NULL, NULL, TRUE);

    IF NOT public.is_platform_super_admin() THEN
        SELECT UPPER(COALESCE(role, ''))
        INTO v_role
        FROM public.user_stores
        WHERE store_id = p_store_id
          AND user_id = v_actor
          AND COALESCE(member_status, 'ACTIVE') = 'ACTIVE'
        LIMIT 1;

        IF v_role NOT IN ('OWNER', 'COMPANY_ADMIN') THEN
            RAISE EXCEPTION 'FORBIDDEN: Only Store Owner or Company Admin can update Memo PINs.';
        END IF;
    END IF;

    IF v_mod_pin IS NULL AND v_del_pin IS NULL AND v_mod_hash_in IS NULL AND v_del_hash_in IS NULL THEN
        RAISE EXCEPTION 'Provide at least one PIN or hash (Modify Memo PIN or Delete Memo PIN).';
    END IF;

    IF v_mod_pin IS NOT NULL AND v_mod_pin !~ '^[0-9]{4,6}$' THEN
        RAISE EXCEPTION 'Modify Memo PIN must be 4 to 6 numeric digits.';
    END IF;

    IF v_del_pin IS NOT NULL AND v_del_pin !~ '^[0-9]{4,6}$' THEN
        RAISE EXCEPTION 'Delete Memo PIN must be 4 to 6 numeric digits.';
    END IF;

    IF v_mod_hash_in IS NOT NULL AND v_mod_hash_in !~ '^[0-9a-f]{64}$' THEN
        RAISE EXCEPTION 'Invalid Modify Memo PIN hash format.';
    END IF;

    IF v_del_hash_in IS NOT NULL AND v_del_hash_in !~ '^[0-9a-f]{64}$' THEN
        RAISE EXCEPTION 'Invalid Delete Memo PIN hash format.';
    END IF;

    IF v_mod_pin IS NOT NULL AND v_del_pin IS NOT NULL AND v_mod_pin = v_del_pin THEN
        RAISE EXCEPTION 'Modify Memo PIN and Delete Memo PIN must be different.';
    END IF;

    IF v_mod_hash_in IS NOT NULL AND v_del_hash_in IS NOT NULL AND v_mod_hash_in = v_del_hash_in THEN
        RAISE EXCEPTION 'Modify Memo PIN and Delete Memo PIN must be different.';
    END IF;

    SELECT
        NULLIF(btrim(ss.memo_modify_pin_hash), ''),
        COALESCE(
            NULLIF(btrim(ss.memo_delete_pin_hash), ''),
            NULLIF(btrim(ss.owner_approval_pin_hash), '')
        )
    INTO v_existing_mod, v_existing_del
    FROM public.store_settings ss
    WHERE ss.store_id = p_store_id;

    -- Sequential same-PIN check across domains when raw PINs are supplied
    IF v_mod_pin IS NOT NULL AND v_del_pin IS NULL AND v_del_hash_in IS NULL AND v_existing_del IS NOT NULL THEN
        IF v_existing_del ~ '^\$2[aby]\$' THEN
            IF extensions.crypt(v_mod_pin, v_existing_del) = v_existing_del THEN
                RAISE EXCEPTION 'Modify Memo PIN and Delete Memo PIN must be different.';
            END IF;
        ELSIF lower(v_existing_del) = public.compute_memo_pin_sha256(p_store_id, 'delete', v_mod_pin) THEN
            RAISE EXCEPTION 'Modify Memo PIN and Delete Memo PIN must be different.';
        END IF;
    END IF;

    IF v_del_pin IS NOT NULL AND v_mod_pin IS NULL AND v_mod_hash_in IS NULL AND v_existing_mod IS NOT NULL THEN
        IF lower(v_existing_mod) = public.compute_memo_pin_sha256(p_store_id, 'modify', v_del_pin) THEN
            RAISE EXCEPTION 'Modify Memo PIN and Delete Memo PIN must be different.';
        END IF;
    END IF;

    v_new_mod_hash := COALESCE(
        v_mod_hash_in,
        CASE WHEN v_mod_pin IS NOT NULL THEN public.compute_memo_pin_sha256(p_store_id, 'modify', v_mod_pin) ELSE NULL END,
        v_existing_mod
    );
    v_new_del_hash := COALESCE(
        v_del_hash_in,
        CASE WHEN v_del_pin IS NOT NULL THEN public.compute_memo_pin_sha256(p_store_id, 'delete', v_del_pin) ELSE NULL END,
        v_existing_del
    );

    INSERT INTO public.store_settings (
        store_id,
        memo_modify_pin_hash,
        memo_delete_pin_hash,
        owner_approval_pin_hash,
        is_pin_configured,
        updated_at
    ) VALUES (
        p_store_id,
        v_new_mod_hash,
        v_new_del_hash,
        v_new_del_hash,
        (v_new_mod_hash IS NOT NULL OR v_new_del_hash IS NOT NULL),
        NOW()
    )
    ON CONFLICT (store_id) DO UPDATE SET
        memo_modify_pin_hash = COALESCE(EXCLUDED.memo_modify_pin_hash, public.store_settings.memo_modify_pin_hash),
        memo_delete_pin_hash = COALESCE(EXCLUDED.memo_delete_pin_hash, public.store_settings.memo_delete_pin_hash),
        owner_approval_pin_hash = COALESCE(EXCLUDED.memo_delete_pin_hash, public.store_settings.owner_approval_pin_hash),
        is_pin_configured = TRUE,
        updated_at = NOW();

    INSERT INTO public.audit_logs (
        store_id, user_id, entity_name, entity_id, table_name, record_id,
        action, new_state, created_at, timestamp
    ) VALUES (
        p_store_id, v_actor, 'store_settings', p_store_id::TEXT, 'store_settings', p_store_id::TEXT,
        'MEMO_PINS_UPDATED',
        jsonb_build_object(
            'updated_modify_pin', (v_mod_pin IS NOT NULL OR v_mod_hash_in IS NOT NULL),
            'updated_delete_pin', (v_del_pin IS NOT NULL OR v_del_hash_in IS NOT NULL),
            'has_modify_pin', v_new_mod_hash IS NOT NULL,
            'has_delete_pin', v_new_del_hash IS NOT NULL
        ),
        NOW(), NOW()
    );

    RETURN jsonb_build_object(
        'success', TRUE,
        'has_modify_pin', v_new_mod_hash IS NOT NULL,
        'has_delete_pin', v_new_del_hash IS NOT NULL,
        'memo_modify_pin_hash', v_new_mod_hash,
        'memo_delete_pin_hash', v_new_del_hash
    );
END;
$$;

REVOKE ALL ON FUNCTION public.set_store_memo_pins(UUID, TEXT, TEXT, TEXT, TEXT) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.set_store_memo_pins(UUID, TEXT, TEXT, TEXT, TEXT) TO authenticated;

NOTIFY pgrst, 'reload schema';
