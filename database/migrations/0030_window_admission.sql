BEGIN;
ALTER TABLE fitness.booking_window_reservations
 ADD COLUMN admission_id uuid NOT NULL DEFAULT gen_random_uuid() UNIQUE,
 ADD COLUMN credential_hash text UNIQUE,
 ADD COLUMN credential_ciphertext text,
 ADD COLUMN checked_in_at timestamptz,
 ADD COLUMN checked_in_by uuid REFERENCES fitness.accounts(id),
 ADD COLUMN admission_version integer NOT NULL DEFAULT 1;
INSERT INTO fitness.schema_migrations(version) VALUES ('0030_window_admission');
COMMIT;
