# 开发流程（新人第一周照着做）

> 目标：每个人都能独立完成一个 issue，从拉分支到 PR 合并走一遍完整流程。

## 一、开始之前

1. 认领一个 issue（优先选带 `good first issue` 标签的）
2. 在 issue 下回复「认领」，让其他人知道你在做
3. 读 issue 里的「交付内容」和「验收标准」，不确定的先在 issue 里问

## 二、建分支

从最新 `main` 拉分支，分支名格式：

```bash
git checkout main
git pull
git checkout -b feat/<模块>-<简短说明>
```

| 类型 | 分支名示例 |
|---|---|
| 新功能 | `feat/booking-batch-cancel` |
| 修 bug | `fix/exempt-status-text` |
| 样式调整 | `style/miniprogram-typography` |
| 文档 | `docs/git-flow-guide` |

## 三、开发

- 只改 issue 里列出的范围，**不顺手重构别的代码**
- 提交信息用中文，格式：`feat(booking): 支持按场次批量取消`
- 小步提交，一个逻辑一次提交，方便 review 定位
- 改完自己先跑一遍相关测试

## 四、提 PR

1. 推送分支：

```bash
git push -u origin feat/booking-batch-cancel
```

2. 在 GitHub 上开 PR，**base 选 `main`**
3. PR 标题：`feat(booking): 支持按场次批量取消`
4. 描述按仓库的 PR 模板填五段（模板会自动出现）：
   - 改了什么
   - 为什么改（关联 `#issue 编号`）
   - 新增或更新了哪些测试
   - 本地执行了哪些验证（贴命令与结果）
   - 配置、迁移与兼容性影响

## 五、Review

- reviewer 会在 PR 里逐行评论，按条目回复「已修改」或说明原因
- 改完直接 `git push`，PR 会自动更新
- **合并前至少 1 人通过**，涉及数据库迁移或权限的需要再加 1 人

## 六、合并之后

1. 回到 issue，勾掉「验收标准」里做完的项
2. 全部完成就关闭 issue（或由 reviewer 关闭）
3. 删除本地分支：

```bash
git checkout main
git pull
git branch -d feat/booking-batch-cancel
```

## 七、常见问题

| 问题 | 处理 |
|---|---|
| 忘记拉最新 main，PR 有冲突 | `git fetch origin && git rebase origin/main`，逐个解决冲突后 `git push -f` |
| 改到别人的文件了 | 在 PR 里说明原因，或把改动拆到另一个 issue |
| 测试跑不过但不知道原因 | 在 PR 里贴报错原文，标注「本地未通过」，不要硬合并 |
| 不确定要不要加迁移 | 先问，涉及表结构一律加迁移脚本 |
| 提交了敏感信息 | 立刻告诉负责人，不要只在自己分支里删掉 |

## 八、提交前自查

- [ ] 分支基于最新 `main`
- [ ] 只改了 issue 范围内的文件
- [ ] 提交信息格式正确
- [ ] PR 五段都填了
- [ ] 本地测试跑过
- [ ] 没有真实学生数据、密钥、本地绝对路径

