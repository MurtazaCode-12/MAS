-- ============================================================================
-- MIGRATION 1036: ADD show_mrp_discount_in_items TO profile_config WHITELIST
-- Preserves store_settings anti-tamper trigger & strict Super Admin gate.
-- ============================================================================

DO $$
BEGIN
    PERFORM set_config('app.allow_profile_config_update', 'true', true);
    UPDATE public.store_settings
    SET profile_config = profile_config || jsonb_build_object(
        'show_mrp_discount_in_items',
        COALESCE((profile_config->>'show_mrp_discount_in_items')::boolean, FALSE)
    )
    WHERE NOT (profile_config ? 'show_mrp_discount_in_items');
END $$;

CREATE OR REPLACE FUNCTION public.admin_update_store_profile_config(
    p_store_id UUID,
    p_profile_config JSONB
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
    v_actor_uid UUID := auth.uid();
    v_clean_config JSONB;
    v_old_config JSONB;
BEGIN
    IF NOT public.is_platform_super_admin() THEN
        RAISE EXCEPTION 'FORBIDDEN: Only Platform Super Admin (murtaza@mcodes.tech) can modify profile_config.';
    END IF;

    IF p_store_id IS NULL THEN
        RAISE EXCEPTION 'store_id is required.';
    END IF;

    IF NOT EXISTS (SELECT 1 FROM public.stores WHERE id = p_store_id) THEN
        RAISE EXCEPTION 'Store % not found.', p_store_id;
    END IF;

    SELECT profile_config INTO v_old_config
    FROM public.store_settings
    WHERE store_id = p_store_id;

    v_clean_config := jsonb_build_object(
        'enable_b2b_documents', COALESCE((p_profile_config->>'enable_b2b_documents')::boolean, FALSE),
        'enable_advanced_tax_invoice', COALESCE((p_profile_config->>'enable_advanced_tax_invoice')::boolean, FALSE),
        'enable_extended_pricing', COALESCE((p_profile_config->>'enable_extended_pricing')::boolean, FALSE),
        'show_mrp_discount_in_items', COALESCE((p_profile_config->>'show_mrp_discount_in_items')::boolean, FALSE)
    );

    PERFORM set_config('app.allow_profile_config_update', 'true', true);

    INSERT INTO public.store_settings (store_id, profile_config, updated_at)
    VALUES (p_store_id, v_clean_config, NOW())
    ON CONFLICT (store_id) DO UPDATE
        SET profile_config = EXCLUDED.profile_config,
            updated_at = NOW();

    INSERT INTO public.audit_logs (
        store_id, user_id, entity_name, entity_id, table_name, record_id,
        action, old_state, new_state, created_at, timestamp
    ) VALUES (
        p_store_id,
        v_actor_uid,
        'store_settings',
        p_store_id::TEXT,
        'store_settings',
        p_store_id::TEXT,
        'PROFILE_CONFIG_UPDATED',
        COALESCE(v_old_config, '{}'::jsonb),
        v_clean_config,
        NOW(),
        NOW()
    );

    RETURN jsonb_build_object(
        'success', TRUE,
        'store_id', p_store_id,
        'profile_config', v_clean_config
    );
END;
$function$;

REVOKE ALL ON FUNCTION public.admin_update_store_profile_config(UUID, JSONB) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.admin_update_store_profile_config(UUID, JSONB) TO authenticated;

NOTIFY pgrst, 'reload schema';
