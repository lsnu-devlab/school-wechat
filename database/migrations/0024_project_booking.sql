BEGIN;

-- 预约项目目录（2026-12-23 学院确认口径）。
-- 与成绩评分项不是同一份字典：预约目录包含身高、体重两个独立项目，
-- 并按性别区分引体向上/仰卧起坐、1000 米跑/800 米跑，同时带室内/室外场地类别。
CREATE TABLE fitness.booking_projects (
    code text PRIMARY KEY CHECK (btrim(code) <> ''),
    name text NOT NULL CHECK (btrim(name) <> ''),
    sex text NOT NULL CHECK (sex IN ('male', 'female', 'all')),
    category text NOT NULL CHECK (category IN ('indoor', 'outdoor')),
    score_code text NOT NULL CHECK (btrim(score_code) <> ''),
    sort_order integer NOT NULL CHECK (sort_order > 0),
    UNIQUE (sort_order)
);
INSERT INTO fitness.booking_projects (code, name, sex, category, score_code, sort_order) VALUES
    ('height', '身高', 'all', 'indoor', 'height', 1),
    ('weight', '体重', 'all', 'indoor', 'weight', 2),
    ('vital', '肺活量', 'all', 'indoor', 'vital', 3),
    ('jump', '立定跳远', 'all', 'indoor', 'jump', 4),
    ('reach', '坐位体前屈', 'all', 'indoor', 'reach', 5),
    ('situp', '仰卧起坐', 'female', 'indoor', 'situp', 6),
    ('pullup', '引体向上', 'male', 'outdoor', 'pullup', 7),
    ('sprint', '50米跑', 'all', 'outdoor', 'sprint', 8),
    ('run800', '800米跑', 'female', 'outdoor', 'run800', 9),
    ('run1000', '1000米跑', 'male', 'outdoor', 'run1000', 10);

-- 场次项目名额：配置了项目的场次按项目独立占用，总容量为各项目容量之和；
-- 未配置项目的旧场次继续按整场容量预约（兼容历史数据）。
CREATE TABLE fitness.session_items (
    session_id uuid NOT NULL REFERENCES fitness.sessions(id) ON DELETE CASCADE,
    item_code text NOT NULL REFERENCES fitness.booking_projects(code),
    capacity integer NOT NULL CHECK (capacity BETWEEN 1 AND 1000),
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (session_id, item_code)
);
CREATE INDEX session_items_item_idx ON fitness.session_items (item_code, session_id);

-- 预约单项目明细：一张预约单（一次提交）可包含一个或多个项目。
-- 同一学生同一轮同一项目的唯一性由预约事务按学生加锁校验（跨场次），
-- 同一学生同一时段只允许一条有效预约（见下方唯一索引）。
CREATE TABLE fitness.booking_items (
    booking_id uuid NOT NULL REFERENCES fitness.bookings(id) ON DELETE CASCADE,
    item_code text NOT NULL REFERENCES fitness.booking_projects(code),
    created_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (booking_id, item_code)
);
CREATE INDEX booking_items_item_idx ON fitness.booking_items (item_code, booking_id);

-- 兼容 #80 合并进来的 0023_booking_item_project.sql：旧占位列 bookings.item_code 的 CHECK 原只含 8 个计分项，
-- 本目录为 10 个预约项目（含身高、体重两个独立项目），补齐约束；新模型以 booking_items 为准，item_code 仅作旧数据兼容。
ALTER TABLE fitness.bookings DROP CONSTRAINT bookings_item_code_check;
ALTER TABLE fitness.bookings ADD CONSTRAINT bookings_item_code_check CHECK (
    item_code IS NULL OR item_code IN ('height', 'weight', 'vital', 'sprint', 'reach', 'jump', 'pullup', 'situp', 'run800', 'run1000')
);

-- 一轮可有多条有效预约（不同时段、不同项目），但同一时段只能有一条。
DROP INDEX fitness.bookings_active_student_round_uq;
CREATE UNIQUE INDEX bookings_active_student_session_uq
    ON fitness.bookings (student_id, round_id, session_id)
    WHERE status IN ('reserved', 'checked_in');

-- 项目名额实时占用：口径与整场视图一致（取消/超时/补位后的有效占用）。
CREATE VIEW fitness.session_item_attendance AS
SELECT si.session_id, si.item_code, si.capacity,
       count(u.booking_id) FILTER (WHERE u.effective_status <> 'cancelled') AS occupied_count,
       count(u.booking_id) FILTER (WHERE u.effective_status = 'checked_in') AS checked_in_count,
       si.capacity - count(u.booking_id) FILTER (WHERE u.effective_status <> 'cancelled') AS remaining,
       greatest(0, least(
           si.capacity - count(u.booking_id) FILTER (WHERE u.effective_status <> 'cancelled'),
           count(u.booking_id) FILTER (WHERE u.backfill_at IS NULL AND u.effective_status = 'cancelled'
               AND (u.effective_cancel_reason = 'timeout' OR u.updated_at >= s.booking_deadline))
           - count(u.booking_id) FILTER (WHERE u.backfill_at IS NOT NULL AND u.effective_status <> 'cancelled')
       )) AS backfill_remaining
FROM fitness.session_items si
JOIN fitness.sessions s ON s.id = si.session_id
LEFT JOIN (
    SELECT bi.item_code, bl.id AS booking_id, bl.session_id, bl.effective_status,
           bl.effective_cancel_reason, bl.backfill_at, bl.updated_at
    FROM fitness.booking_items bi
    JOIN fitness.booking_lifecycle bl ON bl.id = bi.booking_id
) u ON u.session_id = si.session_id AND u.item_code = si.item_code
GROUP BY si.session_id, si.item_code, si.capacity, s.booking_deadline;

-- 场次总占用：项目场次取各项目之和（等于投影到项目名额的座位数），
-- 未配置项目的旧场次沿用原整场口径。
DROP VIEW fitness.session_attendance;
CREATE VIEW fitness.session_attendance AS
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

ALTER TABLE fitness.booking_projects ENABLE ROW LEVEL SECURITY;
ALTER TABLE fitness.session_items ENABLE ROW LEVEL SECURITY;
ALTER TABLE fitness.booking_items ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON fitness.booking_projects, fitness.session_items, fitness.booking_items FROM PUBLIC;
REVOKE ALL ON fitness.session_item_attendance FROM PUBLIC;
DO $$
DECLARE role_name text;
BEGIN
    FOREACH role_name IN ARRAY ARRAY['anon', 'authenticated'] LOOP
        IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = role_name) THEN
            EXECUTE format('REVOKE ALL ON fitness.booking_projects, fitness.session_items, fitness.booking_items FROM %I', role_name);
            EXECUTE format('REVOKE ALL ON fitness.session_item_attendance FROM %I', role_name);
        END IF;
    END LOOP;
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'fitness_runtime') THEN
        GRANT SELECT ON fitness.booking_projects TO fitness_runtime;
        GRANT SELECT, INSERT, UPDATE, DELETE ON fitness.session_items TO fitness_runtime;
        GRANT SELECT, INSERT, DELETE ON fitness.booking_items TO fitness_runtime;
        GRANT SELECT ON fitness.session_item_attendance TO fitness_runtime;
        CREATE POLICY backend_runtime ON fitness.booking_projects TO fitness_runtime USING (true) WITH CHECK (true);
        CREATE POLICY backend_runtime ON fitness.session_items TO fitness_runtime USING (true) WITH CHECK (true);
        CREATE POLICY backend_runtime ON fitness.booking_items TO fitness_runtime USING (true) WITH CHECK (true);
    END IF;
END $$;

INSERT INTO fitness.schema_migrations (version) VALUES ('0024_project_booking');
COMMIT;
