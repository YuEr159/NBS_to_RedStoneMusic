# NBS2schematic

把 Note Block Studio 的 `.nbs` 音乐一键转换成 Litematica 投影（`.litematic`），在 Minecraft 中搭出能自动演奏的红石音乐。

![许可证](https://img.shields.io/badge/license-MIT-green)
![零依赖](https://img.shields.io/badge/dependencies-zero-brightgreen)
![Minecraft](https://img.shields.io/badge/Minecraft-1.19.4--1.21.11-blue)

![界面截图](docs/assets/screenshot.png)

## 目录

- [功能一览](#功能一览)
- [快速开始](#快速开始)
- [使用指南](#使用指南)
- [版本兼容](#版本兼容)
- [常见问题](#常见问题)
- [已知限制](#已知限制)
- [开发与测试](#开发与测试)
- [致谢与第三方](#致谢与第三方)
- [许可证](#许可证)

## 功能一览

- 单文件、零依赖：双击 `index.html` 即可在浏览器离线使用。
- 多车道编排：拖拽分配音轨，实时提供冲突分析、合并建议与无冲突打包。
- 可视化布局：在 Y-Z 截面拖拽起点并支持负坐标，内置单行、网格、放射与声像四种预置排布。
- 矿车监听系统：一键同步启动全部车道，乘坐隐形矿车沿 +X 同速跟随，支持 BossBar 与循环播放。
- 粒子特效与歌词：配合 [AnotherColorBlock](https://github.com/YuEr159/AnotherColorBlock)（`particleex`）模组导出完整数据包，支持四类特效与粒子歌词。
- 自定义乐器：`playsound` 命令方块直写，配合自备资源包播放原版音色以外的声音。
- 音量还原：利用 48 格线性衰减，按距离近似还原 NBS 音符力度。
- 预览、试听与备料：提供 2D 三视图、3D WebGL 交互预览、材料清单 CSV、浏览器试听与 MiauNoteBlock 嵌入面板。
- 工程存档与产物自检：支持 `.nbsproj` 完整打包导入导出，生成后自动解码比对校验。

## 快速开始

1. 用现代浏览器（Chrome / Edge 80+、Firefox 113+、Safari 16.4+）打开 `index.html`。
2. 拖入 `.nbs` 音乐文件或 `.nbsproj` 工程文件。
3. 在「设置」中选择目标版本，按需开启「矿车监听系统」或调整车道与布局。
4. 点击「生成 schematic」，自动自检通过后下载 `.litematic`（及配套数据包或资源包）。
5. 把投影放入 `.minecraft/schematics/` 摆放，按页面提示执行 `/tick rate <R>` 后触发播放。

> [!TIP]
> 开启「矿车监听系统」可免去手动铺设总线，按下启动按钮即可同步触发全部车道并乘坐监听矿车跟随播放。

## 使用指南

| 主题 | 文档 |
| --- | --- |
| 详细上手与界面布局 | [docs/guide/01-quick-start.md](docs/guide/01-quick-start.md) |
| 音轨池、车道池与简并建议 | [docs/guide/02-tracks-and-lanes.md](docs/guide/02-tracks-and-lanes.md) |
| 起点布局编辑器与预置模板 | [docs/guide/03-layout-editor.md](docs/guide/03-layout-editor.md) |
| 参考车道、粒子特效与自定义乐器 | [docs/guide/04-reference-lanes.md](docs/guide/04-reference-lanes.md) |
| 粒子歌词（LRC 与纯文本） | [docs/guide/05-lyrics.md](docs/guide/05-lyrics.md) |
| 跟随播放、矿车监听与隐形资源包 | [docs/guide/06-listener.md](docs/guide/06-listener.md) |
| 音量还原 | [docs/guide/07-volume.md](docs/guide/07-volume.md) |
| 工程文件 `.nbsproj` 与状态保存 | [docs/guide/08-project-file.md](docs/guide/08-project-file.md) |
| 2D / 3D 预览、试听与 MiauNoteBlock 嵌入 | [docs/guide/09-preview.md](docs/guide/09-preview.md) |

原理与参考文档：[电路设计](docs/design/circuit.md)、[速度模型](docs/design/timing.md)、[音量衰减](docs/design/sound-falloff.md)、[术语表](docs/glossary.md)、[游戏内验证清单](docs/ingame-checklist.md)。

## 版本兼容

生成文件统一写入 `Version = 6 / SubVersion = 1`，所使用方块均为跨版本通用命名。

| 目标版本 | DataVersion | 资源包格式 | 数据包格式 | 备注 |
| --- | --- | --- | --- | --- |
| 1.19.4 | 3337 | `pack_format: 13` | `13`（`functions/`） | Litematica LTS/1.19.4 |
| 1.20.1 | 3465 | `pack_format: 15` | `15`（`functions/`） | Litematica LTS/1.20.1 |
| 1.20.4 | 3700 | `pack_format: 22` | `26`（`functions/`） | Litematica LTS/1.20.4 |
| 1.21 | 3953 | `pack_format: 34` | `48`（`function/`） | 函数目录改名为 `function/` |
| 1.21.3 | 4082 | `pack_format: 42` | `57`（`function/`） | Litematica LTS/1.21.3 |
| 1.21.4 | 4189 | `pack_format: 46` | `61`（`function/`） | Litematica LTS/1.21.4 |
| 1.21.5 | 4325 | `pack_format: 55` | `71`（`function/`） | Litematica LTS/1.21.5 |
| 1.21.8 | 4440 | `pack_format: 64` | `81`（`function/`） | Litematica LTS/1.21.8 |
| 1.21.10 | 4556 | `min/max_format: 69` | `88`（`function/`） | 改用 `min_format` / `max_format` |
| 1.21.11 | 4671 | `min/max_format: 75` | `94.1`（`function/`） | 默认目标版本 |

## 常见问题

<details>
<summary>播放到一半声音突然断了怎么办？</summary>

音符盒可听范围约 48 格，且红石信号需要处在已加载区块内。
当链长超过 300 格时，建议开启「矿车监听系统」自动跟随并常加载关键区块，或在游戏内拉大模拟距离。

</details>

<details>
<summary>没有 `/tick rate` 权限时还能播放吗？</summary>

可以播放，但链会按默认 20 tps 运行，即每秒 10 个 NBS tick。
原曲 tempo 不等于 10 时会出现变速，多人服务器需请服主执行 `/tick rate <R>`，播放结束后改回 `/tick rate 20`。

</details>

<details>
<summary>粒子特效或粒子歌词在游戏内不显示？</summary>

请先确认已安装 [AnotherColorBlock](https://github.com/YuEr159/AnotherColorBlock)（`particleex` 分支维护版，支持 Fabric 与 NeoForge，多人游戏需服务端与客户端两端均安装），并把数据包 zip 解压到 `.minecraft/datapacks/` 后执行 `/reload`。
若使用了粒子歌词，还需把数据包内 `data/nbs2sfx/lyric/` 目录复制到 `.minecraft/particleImages/lyric/`。

</details>

<details>
<summary>导入 `.nbs` 时提示解析失败怎么排查？</summary>

工具会在解析前校验版本号（仅支持 v0 / v4 / v5 / v6）与规模上限，并报告失败的字节偏移与已解析统计。
你可以展开错误区的「诊断信息」并导出 JSON 文件，用于定位损坏位置或反馈问题。

</details>

<details>
<summary>列表中没有我的 Minecraft 小版本应该选哪个？</summary>

选择最接近且不高于你当前游戏版本的条目即可。
在更高版本的 Litematica 中打开时，内置 DataFixer 会平滑加载这些基础方块。

</details>

## 已知限制

- 目标版本下拉覆盖 1.19.4 至 1.21.11 共 10 个分支，其他小版本可尝试选接近的较低版本。
- `/tick rate` 会同时改变世界内实体、玩家与昼夜速率，重新进图后需再次执行。
- 默认方块转换不表达 NBS 的力度、声像与微音移调；需按需启用「声像」预置或「音量还原」。
- 粒子特效与粒子歌词依赖 [AnotherColorBlock](https://github.com/YuEr159/AnotherColorBlock)（`particleex`）模组，未安装时命令方块静默失败但不影响红石演奏。
- NBS 自定义乐器默认映射到竖琴，可在「设置」中修改内置音色或配置 `playsound` 声音 ID。
- NBS v6 新增的 4 个小号音色（ID 16 至 19）在当前目标版本中暂无对应音符盒，会自动回退为竖琴。
- 当 X 跨度超过 300 格时需留意模拟距离，超过 2000 格时界面会直接提示风险。

## 开发与测试

在仓库根目录运行一条命令即可执行全部自动化校验套件：

```bash
node testdata/run-all.mjs
```

文件结构、测试说明与内部实现细节见 [docs/dev.md](docs/dev.md)，提交与协作规范见 [CONTRIBUTING.md](CONTRIBUTING.md)，历史变更见 [CHANGELOG.md](CHANGELOG.md)。

## 致谢与第三方

- [MiauNoteBlock](https://github.com/omninbs/MiauNoteBlock)（omninbs，AGPL-3.0）：以 `iframe` 方式按需调用的外部在线编辑器，本项目未包含其代码。
- LXGW WenKai Lite（SIL OFL-1.1）：通过 CDN 按需加载的歌词与界面字体，离线时自动回退系统楷体。
- [minecraft.wiki](https://minecraft.wiki/)：红石机制、音符盒与方块属性参考资料。
- [AnotherColorBlock](https://github.com/YuEr159/AnotherColorBlock)（YuEr159 维护的 `particleex` 分支版本，GPL-3.0）：提供游戏内粒子特效与粒子图片指令支持（Fabric / NeoForge，1.14.4 至 26.3）。

## 许可证

本项目采用 [MIT 许可证](LICENSE) 开源。
