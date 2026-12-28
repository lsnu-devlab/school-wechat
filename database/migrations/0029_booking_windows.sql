BEGIN;

CREATE TABLE fitness.booking_windows (
    id uuid PRIMARY KEY,
    round_id uuid NOT NULL REFERENCES fitness.test_rounds(id),
    title text NOT NULL CHECK (char_length(title) BETWEEN 1 AND 50),
    campus text NOT NULL CHECK (campus IN ('海棠校区', '苏稽校区')),
    start_at timestamptz NOT NULL,
    end_at timestamptz NOT NULL,
    booking_deadline timestamptz NOT NULL,
    capacity integer NOT NULL CHECK (capacity BETWEEN 1 AND 1000),
    state text NOT NULL CHECK (state IN ('open','closed')),
    version integer NOT NULL DEFAULT 1,
    CHECK (booking_deadline <= start_at AND start_at < end_at)
);
CREATE INDEX booking_windows_schedule_idx ON fitness.booking_windows (campus, start_at, id);

ALTER TABLE fitness.sessions ADD COLUMN booking_window_id uuid REFERENCES fitness.booking_windows(id);
CREATE INDEX sessions_booking_window_idx ON fitness.sessions (booking_window_id, start_at, id)
    WHERE booking_window_id IS NOT NULL;

CREATE TABLE fitness.booking_window_reservations (
    window_id uuid NOT NULL REFERENCES fitness.booking_windows(id),
    student_id uuid NOT NULL REFERENCES fitness.students(id),
    reserved_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    cancelled_at timestamptz,
    PRIMARY KEY (window_id, student_id)
);
CREATE INDEX booking_window_reservations_student_idx ON fitness.booking_window_reservations (student_id, window_id)
    WHERE cancelled_at IS NULL;

ALTER TABLE fitness.booking_windows ENABLE ROW LEVEL SECURITY;
ALTER TABLE fitness.booking_window_reservations ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON fitness.booking_windows, fitness.booking_window_reservations FROM PUBLIC;
DO $$
DECLARE role_name text;
BEGIN
    FOREACH role_name IN ARRAY ARRAY['anon', 'authenticated'] LOOP
        IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = role_name) THEN
            EXECUTE format('REVOKE ALL ON fitness.booking_windows, fitness.booking_window_reservations FROM %I', role_name);
        END IF;
    END LOOP;
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname='fitness_runtime') THEN
        GRANT SELECT, INSERT, UPDATE ON fitness.booking_windows, fitness.booking_window_reservations TO fitness_runtime;
        CREATE POLICY backend_runtime ON fitness.booking_windows TO fitness_runtime USING (true) WITH CHECK (true);
        CREATE POLICY backend_runtime ON fitness.booking_window_reservations TO fitness_runtime USING (true) WITH CHECK (true);
    END IF;
END $$;

INSERT INTO fitness.schema_migrations(version) VALUES ('0029_booking_windows');
COMMIT;
