BEGIN;

-- 未签到即放弃的项目预约释放名额。旧整场场次沿用整场规则。
CREATE OR REPLACE VIEW fitness.session_item_attendance AS
SELECT si.session_id, si.item_code, si.capacity,
       count(u.booking_id) FILTER (WHERE u.occupies_seat) AS occupied_count,
       count(u.booking_id) FILTER (WHERE u.signed) AS checked_in_count,
       si.capacity - count(u.booking_id) FILTER (WHERE u.occupies_seat) AS remaining,
       greatest(0, least(
           si.capacity - count(u.booking_id) FILTER (WHERE u.occupies_seat),
           count(u.booking_id) FILTER (WHERE u.backfill_at IS NULL AND NOT u.occupies_seat
               AND (u.effective_cancel_reason = 'timeout' OR u.updated_at >= s.booking_deadline))
           - count(u.booking_id) FILTER (WHERE u.backfill_at IS NOT NULL AND u.occupies_seat)
       )) AS backfill_remaining
FROM fitness.session_items si
JOIN fitness.sessions s ON s.id = si.session_id
LEFT JOIN (
    SELECT bi.item_code, bl.id AS booking_id, bl.session_id,
           bl.effective_cancel_reason, bl.backfill_at, bl.updated_at,
           (bl.effective_status NOT IN ('cancelled','withdrawn')
               OR (bl.effective_status='withdrawn' AND bl.checked_in_at IS NOT NULL)) AS occupies_seat,
           (bl.effective_status='checked_in'
               OR (bl.effective_status='withdrawn' AND bl.checked_in_at IS NOT NULL)) AS signed
    FROM fitness.booking_items bi
    JOIN fitness.booking_lifecycle bl ON bl.id = bi.booking_id
) u ON u.session_id = si.session_id AND u.item_code = si.item_code
GROUP BY si.session_id, si.item_code, si.capacity, s.booking_deadline;

-- 场次总占用：项目场次取各项目之和（等于投影到项目名额的座位数），
-- 未配置项目的旧场次沿用原整场口径。
CREATE OR REPLACE VIEW fitness.session_attendance AS
SELECT s.id AS session_id,
       coalesce(i.occupied_count, l.occupied_count) AS occupied_count,
       coalesce(i.checked_in_count, l.checked_in_count) AS checked_in_count,
       coalesce(i.remaining, l.remaining) AS remaining,
       coalesce(i.backfill_remaining, l.backfill_remaining) AS backfill_remaining
FROM fitness.sessions s
LEFT JOIN (
    SELECT session_id,
           sum(occupied_count)::bigint AS occupied_count,
           sum(checked_in_count)::bigint AS checked_in_count,
           sum(remaining)::bigint AS remaining,
           sum(backfill_remaining)::bigint AS backfill_remaining
    FROM fitness.session_item_attendance
    GROUP BY session_id
) i ON i.session_id = s.id
LEFT JOIN (
    SELECT s2.id AS session_id,
           count(b.id) FILTER (WHERE b.effective_status <> 'cancelled') AS occupied_count,
           count(b.id) FILTER (WHERE b.effective_status = 'checked_in') AS checked_in_count,
           s2.capacity - count(b.id) FILTER (WHERE b.effective_status <> 'cancelled') AS remaining,
           greatest(0, least(
               s2.capacity - count(b.id) FILTER (WHERE b.effective_status <> 'cancelled'),
               count(b.id) FILTER (WHERE b.backfill_at IS NULL AND b.effective_status = 'cancelled'
                   AND (b.effective_cancel_reason = 'timeout' OR b.updated_at >= s2.booking_deadline))
               - count(b.id) FILTER (WHERE b.backfill_at IS NOT NULL AND b.effective_status <> 'cancelled')
           )) AS backfill_remaining
    FROM fitness.sessions s2
    LEFT JOIN fitness.booking_lifecycle b ON b.session_id = s2.id
        AND NOT EXISTS (SELECT 1 FROM fitness.booking_items bi WHERE bi.booking_id = b.id)
    WHERE NOT EXISTS (SELECT 1 FROM fitness.session_items si WHERE si.session_id = s2.id)
    GROUP BY s2.id, s2.capacity
) l ON l.session_id = s.id;

DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'fitness_runtime') THEN
        GRANT SELECT ON fitness.session_attendance TO fitness_runtime;
    END IF;
END $$;

INSERT INTO fitness.schema_migrations (version) VALUES ('0028_attendance_corrections');
COMMIT;
