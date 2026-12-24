BEGIN;

-- 校区场地口径修正：苏稽校区室内项目在文体中心一楼、室外项目在田径场。
-- 旧的整场场次只有一个地点字段，历史上苏稽室内外都写成“田径场”，无法从数据自动区分室内外；
-- 未设置项目明细的整场记录统一改为两个场地，具体项目场地由项目预约按校区+项目类别解析（后续项目预约任务接入）。
UPDATE fitness.sessions
SET location = '文体中心一楼 / 田径场'
WHERE campus = '苏稽校区' AND location = '田径场';

INSERT INTO fitness.schema_migrations(version) VALUES ('0024_campus_venues');
COMMIT;
