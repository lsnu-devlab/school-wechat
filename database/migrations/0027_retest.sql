BEGIN;

-- 补考全链路（#76）：补测场次标记、补测预约关联原成绩、补测成绩批次、覆盖记录来源。
-- 学院口径：所有人都有补考机会（不按成绩卡资格）；补考只在专门的补测时段/补测场次开放，其他时段不开放补考选项。
-- 补测可报全部性别适用项目；不限次数；补测场次挂原成绩轮次；与原预约可共存；补测成绩发布后覆盖原报告并自动写修订历史。

-- 1) 场次可标记为补测场次（默认否，旧场次不受影响）。
ALTER TABLE fitness.sessions ADD COLUMN is_retest boolean NOT NULL DEFAULT false;

-- 2) 补测预约关联原成绩（原成绩所在轮次即补测场次轮次）；普通预约此列为空。
ALTER TABLE fitness.bookings ADD COLUMN retest_report_id uuid REFERENCES fitness.fitness_reports(id);

-- 3) 补测成绩导入形成 kind='retest' 的批次；发布后覆盖原报告并写修订历史。
ALTER TABLE fitness.result_batches DROP CONSTRAINT result_batches_kind_check;
ALTER TABLE fitness.result_batches ADD CONSTRAINT result_batches_kind_check CHECK (kind IN ('import', 'exempt', 'retest'));

-- 4) 修订历史区分人工修订与补测覆盖（旧记录默认 revise）。
ALTER TABLE fitness.report_revisions ADD COLUMN source text NOT NULL DEFAULT 'revise' CHECK (source IN ('revise', 'retest'));

CREATE INDEX sessions_retest_round_idx ON fitness.sessions (round_id) WHERE is_retest;
CREATE INDEX bookings_retest_report_idx ON fitness.bookings (retest_report_id) WHERE retest_report_id IS NOT NULL;
CREATE INDEX report_revisions_retest_idx ON fitness.report_revisions (occurred_at DESC, id) WHERE source = 'retest';

INSERT INTO fitness.schema_migrations (version) VALUES ('0027_retest');
COMMIT;
