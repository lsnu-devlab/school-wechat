BEGIN;

-- 模拟项目字段：先记录预约所属体测项目，旧整场预约保持为空。
-- 项目容量、时段冲突和预约规则由项目预约后端任务接入后扩展。
ALTER TABLE fitness.bookings
    ADD COLUMN item_code text,
    ADD CONSTRAINT bookings_item_code_check CHECK (
        item_code IS NULL OR item_code IN ('vital', 'sprint', 'reach', 'jump', 'pullup', 'situp', 'run800', 'run1000')
    );

-- b.* 视图在创建时展开列，新增字段后重建以包含 item_code；依赖视图先移除。
DROP VIEW fitness.session_attendance;
DROP VIEW fitness.booking_lifecycle;
CREATE VIEW fitness.booking_lifecycle AS
SELECT b.*, deadline.checkin_deadline,
       CASE WHEN expiry.timed_out THEN 'cancelled' ELSE b.status END AS effective_status,
       CASE WHEN expiry.timed_out THEN 'timeout' ELSE b.cancel_reason END AS effective_cancel_reason
FROM fitness.bookings b
JOIN fitness.sessions s ON s.id = b.session_id
CROSS JOIN LATERAL (
    SELECT least(s.end_at, greatest(s.start_at, b.backfill_at) + interval '15 minutes') AS checkin_deadline
) deadline
CROSS JOIN LATERAL (
    SELECT b.status = 'reserved' AND deadline.checkin_deadline <= statement_timestamp() AS timed_out
) expiry;

CREATE VIEW fitness.session_attendance AS
SELECT s.id AS session_id,
       count(b.id) FILTER (WHERE b.effective_status <> 'cancelled') AS occupied_count,
       count(b.id) FILTER (WHERE b.effective_status = 'checked_in') AS checked_in_count,
       s.capacity - count(b.id) FILTER (WHERE b.effective_status <> 'cancelled') AS remaining,
       -- 常规截止后，只开放截止后腾出的名额。补位取消会归还同一个名额。
       greatest(0, least(
           s.capacity - count(b.id) FILTER (WHERE b.effective_status <> 'cancelled'),
           count(b.id) FILTER (WHERE b.backfill_at IS NULL AND b.effective_status = 'cancelled'
               AND (b.effective_cancel_reason = 'timeout' OR b.updated_at >= s.booking_deadline))
           - count(b.id) FILTER (WHERE b.backfill_at IS NOT NULL AND b.effective_status <> 'cancelled')
       )) AS backfill_remaining
FROM fitness.sessions s
LEFT JOIN fitness.booking_lifecycle b ON b.session_id = s.id
GROUP BY s.id, s.capacity;

REVOKE ALL ON fitness.booking_lifecycle FROM PUBLIC;
REVOKE ALL ON fitness.session_attendance FROM PUBLIC;
DO $$
DECLARE role_name text;
BEGIN
    FOREACH role_name IN ARRAY ARRAY['anon', 'authenticated'] LOOP
        IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname = role_name) THEN
            EXECUTE format('REVOKE ALL ON fitness.booking_lifecycle FROM %I', role_name);
            EXECUTE format('REVOKE ALL ON fitness.session_attendance FROM %I', role_name);
        END IF;
    END LOOP;
    IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname = 'fitness_runtime') THEN
        GRANT SELECT ON fitness.booking_lifecycle TO fitness_runtime;
        GRANT SELECT ON fitness.session_attendance TO fitness_runtime;
    END IF;
END $$;

INSERT INTO fitness.schema_migrations(version) VALUES ('0022_booking_item_project');
COMMIT;
