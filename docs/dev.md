# 开发与内部实现

面向维护者与贡献者，说明项目文件结构、自动化测试、多版本协议、持久化格式与诊断机制。

## 文件结构

| 文件 / 目录 | 说明 |
| --- | --- |
| `index.html` | 唯一运行时交付物，全部 HTML / CSS / JS 内联，零外部依赖，可在 `file://` 直接打开 |
| `testdata/run-all.mjs` | 统一测试入口，顺序运行全部校验套件并汇总耗时与结果 |
| `testdata/brace-scan.mjs` | 使用 V8 `vm.Script` 校验 `index.html` 内联脚本的语法与括号平衡 |
| `testdata/verify-m1.mjs` | NBS 解析器校验，覆盖 v0 / v4 / v5 / v6 样本与头部嗅探、规模上限、截断等异常输入 |
| `testdata/validate.mjs` | 纯函数与端到端校验：`.litematic` 生成与 NBT 解码逐格比对、多版本矩阵、矿车监听、四类粒子、粒子歌词、声像预置、音量还原、位打包优化、资源包、BOM、MiauNoteBlock URL 与 3D 网格 / 拾取 |
| `testdata/smoke-ui.mjs` | 无头 DOM 冒烟测试，模拟载歌、编排、布局双窗口、特效模板、工程文件往返、主题美化、Web Audio、MiauNoteBlock 桥接与 3D 预览降级 |
| `testdata/gen-example.mjs` | 根据测试 `.nbs` 样本重新生成示例 `.litematic` 文件 |
| `testdata/*.nbs` | 自动化测试使用的 NBS 样本（含 v0 / v4 / v5 / v6） |
| `ref/` | 48 格线性衰减图表、CSV 与红石充能反编译验证笔记 |
| `.github/workflows/` | GitHub Actions CI 自动测试与 GitHub Pages 静态发布工作流 |

## 运行测试

在仓库根目录执行：

```bash
node testdata/run-all.mjs
```

也可单独运行某个套件或重新生成示例投影：

```bash
node testdata/brace-scan.mjs
node testdata/verify-m1.mjs
node testdata/validate.mjs
node testdata/smoke-ui.mjs
node testdata/gen-example.mjs
```

## 多版本兼容实现

- **Litematica 文件头**：统一写入 `Version = 6 / SubVersion = 1`。经各 LTS 分支读取器核验，1.20.4 及以下分支上限为 6，1.21 及以上为 7，且不校验 `SubVersion`，写入 6 可全版本打开。
- **方块跨版本一致**：所有输出方块（音符盒、中继器、红石粉、雪块、底座方块与 1.19 新增的赭黄蛙灯）在 1.19.4 至 1.21.11 之间名称与状态键完全稳定，无需转换。
- **数据包与资源包格式**：`DataVersion`、`SFX_PACKFORMAT` 与 `RP_PACKFORMAT` 均核验自 Mojang 官方 `server.jar` 内嵌的 `version.json`。1.21 起数据包函数目录由 `functions/` 改为 `function/`；1.21.10 起 `pack.mcmeta` 自动改用 `min_format` / `max_format` 字段。

## 状态持久化与工程文件结构

### `localStorage` 键说明

| 键名 | 作用域 | 内容与迁移说明 |
| --- | --- | --- |
| `nbs2schematic:v1:<fnv1a>` | 按曲目隔离 | `<fnv1a>` 为 `文件名:字节数` 的 FNV-1a 32 位哈希；防抖 300 ms 写入完整编辑载荷 |
| `nbs2schematic:sfxpresets` | 全局跨曲目 | 触发型预设模板库 JSON 数组 `[{ name, params }]`，经 `normSfxParams` 校验入库 |
| `nbs2schematic:ui` | 全局界面状态 | 记录深色 / 浅色主题、侧栏折叠、侧栏宽度与区块折叠状态 |

### 载荷版本与兼容迁移

- 载荷当前为 `v = 2`，兼容读取 `v = 1` 旧存档。
- 读取 `v = 1` 存档时，独立式参考车道的旧占位起点会被重置为 `(0, 0)`，绑定式参考车道起点原样保留。
- 旧版布尔型 `refLayers` 自动迁移为 `{ type: 'independent', sound }` 结构；缺省的 `effects`、`lyrics`、`listener`、`soundIdMap` 均按安全默认值补齐。

### `.nbsproj` 内部结构

`.nbsproj` 为零依赖 STORE 压缩 zip，包含以下条目：
- `song.nbs`：原始 `.nbs` 字节（逐字节不变）。
- `project.json`：`{ format, formatVersion, meta, state }`，其中 `state` 与 `localStorage` 载荷同构。
- `assets/lyric-font.ttf`（可选）：本地上传的歌词字体原始字节。

因为 `crypto.subtle` 在 `file://` 下不可用，工程文件不附加 SHA-256，而是依赖 zip 内置 CRC32、条目长度及 `validateStatePayload` 完整性校验。

## 错误诊断与 NBS 格式防护

- **格式嗅探与规模上限**：NBS 无文件魔数，解析前校验版本号仅接受 v0 / v4 / v5 / v6，声部数上限 4096，音符数上限 200 万，文件大小上限 256 MB，提前拦截选错的文本或随机二进制文件。
- **NBS v6 兼容**：v6 字节布局与 v5 一致，仅 `first_custom_index` 由 16 变为 20（预留 ID 16 至 19 为小号）；当前目标版本暂不支持小号音符盒，解析后会将其回退为竖琴并在歌曲信息区提示，自定义乐器从 ID 20 起映射。
- **诊断输出**：解析失败抛出带字节偏移与已解析统计的 `ParseError`；错误区支持展开 JSON 诊断并一键导出文件，渲染全程使用 `createElement` / `textContent` 与 `escHtml` 防止注入。

## 3D 视图与测试钩子

`window.__NBS2SCHEMATIC` 向无头测试脚本暴露全部纯函数与状态访问器，包括 3D 预览核心模块：
- `Mat4`：列主序 4 × 4 矩阵运算（`perspective`、`lookAt`、`multiply`、`invert`、`project`、`unproject`）。
- `buildVoxelMesh(grid, size, palette, opts)`：按 32 格 X 分段构建暴露面网格，支持非完整方块缩盒、方向光与顶点 AO，零 DOM 依赖。
- `raycastVoxel(grid, size, origin, dir, maxDist, filterFn)`：Amanatides–Woo 3D 体素 DDA 拾取，支持可见性过滤。
