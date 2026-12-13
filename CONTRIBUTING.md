# 贡献指南

欢迎参与 NBS2schematic 的改进与维护。提交代码或文档前，请遵循以下约定。

## 提交身份与信息规范

- 提交作者统一使用：`YuEr159 <340942111+YuEr159@users.noreply.github.com>`。
- 提交信息中**禁止出现任何 AI 或 Claude 的 `Co-Authored-By` 行**。
- 提交说明请简明描述本次改动的目的与影响范围。

## 测试要求

提交前必须在仓库根目录运行完整自动化测试套件，全部通过后才可提交：

```bash
node testdata/run-all.mjs
```

如果修改了以下内容，请额外确认对应验证项：
- 修改 NBS 解析、电路布局、NBT 打包、数据包或 3D 网格纯函数：补充 `testdata/validate.mjs` 单元测试。
- 修改界面交互、持久化或嵌入桥接逻辑：补充 `testdata/smoke-ui.mjs` 冒烟测试。
- 涉及游戏内红石、粒子或矿车行为改动：按 [docs/ingame-checklist.md](docs/ingame-checklist.md) 抽查核验。

## 架构与文档约定

- `index.html` 是唯一运行时交付物，须保持**单文件、零外部运行时依赖、`file://` 可直接运行**且界面为中文。
- 文档拆分在 `docs/` 下，不受单文件限制。
- 任何面向用户的功能变更，提交时请同步更新：
  1. 对应的 `docs/guide/*.md` 使用指南（遵循 [docs/glossary.md](docs/glossary.md) 中的统一术语）。
  2. [CHANGELOG.md](CHANGELOG.md) 中新增一条「新增 / 变更 / 修复」记录。
  3. 若界面出现可见变化，按 [docs/assets/README.md](docs/assets/README.md) 更新截图。
- 正文文档只描述当前行为，历史背景与修复过程一律写入 `CHANGELOG.md`。
