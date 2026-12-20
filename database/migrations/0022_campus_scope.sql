BEGIN;

-- 校区列由学院确认：只允许 海棠校区 / 苏稽校区。空串仅用于兼容历史数据与未设置场次的旧测试数据。
ALTER TABLE fitness.students ADD COLUMN campus text NOT NULL DEFAULT ''
  CHECK (campus = '' OR campus IN ('海棠校区', '苏稽校区'));
ALTER TABLE fitness.sessions ADD COLUMN campus text NOT NULL DEFAULT ''
  CHECK (campus = '' OR campus IN ('海棠校区', '苏稽校区'));

-- 存量测试数据：学生按学院映射回填；场次不做猜测，保持空值按旧兼容处理。
UPDATE fitness.students SET campus = CASE
  WHEN college IN ('生命科学学院','新能源材料与化学学院','物理与光电工程学院','体育学院','音乐学院','马克思主义学院','文学与历史文化学院','外国语学院','食品工程与营养科学学院','教育科学学院') THEN '苏稽校区'
  WHEN college IN ('特殊教育学院','新闻与传媒学院','旅游与地理科学学院','法学与公共管理学院','经济管理学院','美术与设计学院','数学与统计学院','人工智能与机器人学院','智能控制与低空技术学院') THEN '海棠校区'
  ELSE campus END
WHERE campus = '';

-- 现场教师（checkin_staff）按「人 × 校区」绑定，一人只能负责一个校区。
CREATE TABLE fitness.staff_campuses (
  account_id uuid PRIMARY KEY REFERENCES fitness.accounts(id),
  campus text NOT NULL CHECK (campus IN ('海棠校区', '苏稽校区')),
  granted_by uuid REFERENCES fitness.accounts(id),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp()
);

CREATE INDEX students_campus_idx ON fitness.students(campus);
CREATE INDEX sessions_campus_idx ON fitness.sessions(campus);

ALTER TABLE fitness.staff_campuses ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON fitness.staff_campuses FROM PUBLIC;
DO $$ DECLARE r text; BEGIN
  FOREACH r IN ARRAY ARRAY['anon','authenticated'] LOOP
    IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname=r) THEN EXECUTE format('REVOKE ALL ON fitness.staff_campuses FROM %I',r); END IF;
  END LOOP;
  IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='fitness_runtime') THEN
    GRANT SELECT,INSERT,UPDATE,DELETE ON fitness.staff_campuses TO fitness_runtime;
    CREATE POLICY backend_runtime ON fitness.staff_campuses TO fitness_runtime USING (true) WITH CHECK (true);
  END IF;
END $$;

INSERT INTO fitness.schema_migrations(version) VALUES('0022_campus_scope');
COMMIT;
