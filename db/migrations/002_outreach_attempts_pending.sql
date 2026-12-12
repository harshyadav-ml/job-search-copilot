-- Allow intermediate atomic 'pending' status in outreach_attempts.status CHECK constraint
DO $$
BEGIN
    IF EXISTS (
        SELECT 1 FROM information_schema.tables
        WHERE table_name = 'outreach_attempts'
    ) THEN
        ALTER TABLE outreach_attempts DROP CONSTRAINT IF EXISTS outreach_attempts_status_check;
        ALTER TABLE outreach_attempts ADD CONSTRAINT outreach_attempts_status_check
            CHECK (status IN ('pending', 'dry_run', 'drafted', 'sent', 'skipped', 'failed', 'opted_out', 'skipped_duplicate', 'skipped_limit'));
    END IF;
END
$$;
