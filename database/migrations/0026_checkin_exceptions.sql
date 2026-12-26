BEGIN;

-- 签到异常登记（#75）：只留记录，不改变预约/签到状态。
-- 现场教师按负责校区填写原因，记录处理人；异常列表按场次/校区查阅。
CREATE TABLE fitness.checkin_exceptions (
    id uuid PRIMARY KEY,
    booking_id uuid NOT NULL REFERENCES fitness.bookings(id),
    session_id uuid NOT NULL REFERENCES fitness.sessions(id),
    student_id uuid NOT NULL REFERENCES fitness.students(id),
    reason text NOT NULL CHECK (char_length(btrim(reason)) BETWEEN 2 AND 200),
    handled_by uuid NOT NULL REFERENCES fitness.accounts(id),
    created_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE INDEX checkin_exceptions_session_idx ON fitness.checkin_exceptions (session_id, created_at DESC, id);
CREATE INDEX checkin_exceptions_created_idx ON fitness.checkin_exceptions (created_at DESC, id);
CREATE INDEX checkin_exceptions_booking_idx ON fitness.checkin_exceptions (booking_id, created_at DESC);

ALTER TABLE fitness.checkin_exceptions ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON fitness.checkin_exceptions FROM PUBLIC;
DO $$
DECLARE role_name text;
BEGIN
    FOREACH role_name IN ARRAY ARRAY['anon', 'authenticated'] LOOP
        IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = role_name) THEN
            EXECUTE format('REVOKE ALL ON fitness.checkin_exceptions FROM %I', role_name);
        END IF;
    END LOOP;
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'fitness_runtime') THEN
        GRANT SELECT, INSERT ON fitness.checkin_exceptions TO fitness_runtime;
        CREATE POLICY backend_runtime ON fitness.checkin_exceptions TO fitness_runtime USING (true) WITH CHECK (true);
    END IF;
END $$;

INSERT INTO fitness.schema_migrations (version) VALUES ('0026_checkin_exceptions');
COMMIT;
