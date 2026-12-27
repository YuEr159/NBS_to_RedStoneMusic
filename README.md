# NBS2schematic

简体中文 | [English](README.en.md)

把 Note Block Studio 的 `.nbs` 或标准 `.mid`（MIDI）音乐一键变成 **可直接游玩的 Minecraft 成品世界存档**（`.zip`）或 Litematica 红石音乐投影（`.litematic`），附带 16 套宏大可复制场景建筑、粒子演出、中英粒子歌词与 ReplayMod 6 视角批量运镜。无需安装软件，打开网页就能用。

![许可证](https://img.shields.io/badge/license-MIT-green)
![零依赖](https://img.shields.io/badge/dependencies-zero-brightgreen)
![Minecraft](https://img.shields.io/badge/Minecraft-1.19.4--1.21.11-blue)
![语言](https://img.shields.io/badge/UI-中文%20%2F%20English-blueviolet)

![界面截图](docs/assets/screenshot.png)

## 1 分钟上手（无需懂 Git）

### 第一步：打开工具（二选一）

- **在线打开（最简单，免下载）**：直接点击 [https://yuer159.github.io/NBS_to_RedStoneMusic/](https://yuer159.github.io/NBS_to_RedStoneMusic/)，所有文件仅在你本机浏览器中处理，不上传服务器。
- **离线使用（断网也能用）**：在本页右上方点绿色按钮 `Code` -> 点击 `Download ZIP` -> 解压压缩包 -> 双击里面的 `index.html` 用浏览器（Edge / Chrome / Firefox / Safari）打开。

### 第二步：3 步生成成品地图或投影

1. 把 `.nbs`、`.mid`（MIDI）或 `.nbsproj` 文件直接拖进网页虚线框，右上角可一键切换中 / 英文界面与深 / 浅色主题；试听栏已内置原版近似合成与流行抒情 16/16 真实采样音色包。
2. 在「设置」里选好 Minecraft 版本，可一键启用「监听系统（载具收音）」、「屏障方块」隐形红石基底、16 套宏大场景建筑（支持换材质/玻璃/灯具并单独导出可平铺单跨 `.litematic`）以及「🏰 攻城车」声音还原布局。页面详细说明均收纳在 `?` 悬停提示中。
3. 点击底部绿色按钮「生成 schematic」，自动校验通过后推荐直接点 **「🗺 成品地图 .zip」**（免装 Litematica、免粘贴、进图自动校准 `/tick rate`），或点「📦 演出整包」/ 分别下载。

### 第三步：放进 Minecraft 播放

| 下载的文件 | 放到哪里 | 游戏内怎么做 |
| --- | --- | --- |
| `*_world.zip`（推荐，零门槛） | 解压到 `.minecraft/saves/` | 单人游戏直接进图，自动执行 `/tick rate`，按眼前石质按钮开演 |
| `*.litematic` | `.minecraft/schematics/` | 用 Litematica 模组粘贴投影到已有世界 |
| `*_datapack.zip` | `saves/<世界名>/datapacks/` | 进入世界执行 `/reload`，再执行 `/function nbs2sfx:setup` 自动校准倍速 |
| `*_timelines.json` / `.mcpr` | ReplayMod 录像 `.mcpr` 内 | 在工具里勾选多套视角并点「🎬 注入 .mcpr」无损批量生成多视角录像 |

> [!TIP]
> 开启「矿车监听系统」后，走到投影起跑命令方块旁按下石质按钮，系统会自动让你坐上隐形载具沿轨道平滑前行并同步启动所有音轨；如遇异常可运行 `/function nbs2sfx:doctor` 一键排查。

## 目录

- [1 分钟上手（无需懂 Git）](#1-分钟上手无需懂-git)
- [核心功能](#核心功能)
- [进阶指南](#进阶指南)
- [版本兼容](#版本兼容)
- [常见问题](#常见问题)
- [已知限制](#已知限制)
- [开发与测试](#开发与测试)
- [致谢与第三方](#致谢与第三方)
- [许可证](#许可证)

## 核心功能

- **一键直出可玩成品地图（Anvil 存档）**：零依赖直接生成 `level.dat`、`region/r.*.mca` 与自动启用数据包，进图自动校准 `/tick rate` 并提供聊天栏快捷按钮，彻底免去粘贴投影烦恼。
- **零安装、单文件离线 & MIDI 直导**：双击 `index.html` 即用，支持直接拖入 `.nbs`、标准 `.mid`（自动 GM 映射 MC 16 乐器）与 `.nbsproj`；内置中 / 英双语与深 / 浅色主题，沙盒环境零报错。
- **16 套宏大可复制场景建筑 + 换色微调**：涵盖星空、赛博、和风、音乐厅、深海、虚空、哥特、宫廷、冰雪、沙漠、地狱、天空、精灵林、蒸汽朋克、星环天文、末地圣城 16 套独立形制，三档规模（紧凑 / 宏大 / 史诗）与主材 / 玻璃 / 灯具换色，支持一键导出可无限 `//stack` 平铺的单跨 `.litematic` 模块。
- **「攻城车」音量还原 & 屏障隐形基底**：一键部署左右对称 `±16` 格垂直分层攻城车布局（自动拆轨零丢音），红石线路基底可选经典雪块或 `minecraft:barrier`（隐形悬浮线路）。
- **隐形监听与 ReplayMod 6 视角批量导出**：支持 `item_display` / `armor_stand` 免资源包隐形收音，支持多选 6 套摄像机视角（含左侧横移与低空宏大仰拍），一次无损批量输出多份独立 `.mcpr` 或多轨 `timelines.json`。
- **演出级视觉、风格模板与 17 款中英歌词字体**：内置 6 套整套 `.nbsstyle.json` 演出风格模板、动态隐形 `minecraft:light` 光源、[AnotherColorBlock](https://github.com/YuEr159/AnotherColorBlock) 粒子库与 17 款中英文粒子歌词字体。
- **流畅 3D 与 2D 预览**：零依赖 WebGL 3D 视图支持 6 类独立显隐（含独立「场景建筑」开关）、轻量化屏障与细柱渲染、低配电脑「极速低配」模式与 2D 三视图双向联动。
- **空间试听与内置流行抒情音色包**：单文件直接内置 16/16 真实采样音色包（并行解码，另支持导入文件夹 / `.zip` 并自动保存至 IndexedDB），支持 48 格线性衰减与随 3D 视角实时变声像。

## 进阶指南

| 主题 | 文档 |
| --- | --- |
| 详细上手与界面分区 | [docs/guide/01-quick-start.md](docs/guide/01-quick-start.md) |
| 音轨池、车道池与简并建议 | [docs/guide/02-tracks-and-lanes.md](docs/guide/02-tracks-and-lanes.md) |
| 起点布局编辑器与预置模板 | [docs/guide/03-layout-editor.md](docs/guide/03-layout-editor.md) |
| 参考车道、粒子特效与自定义乐器 | [docs/guide/04-reference-lanes.md](docs/guide/04-reference-lanes.md) |
| 粒子歌词（LRC 与纯文本） | [docs/guide/05-lyrics.md](docs/guide/05-lyrics.md) |
| 跟随播放、监听系统与隐形资源包 | [docs/guide/06-listener.md](docs/guide/06-listener.md) |
| 音量还原 | [docs/guide/07-volume.md](docs/guide/07-volume.md) |
| 工程文件 `.nbsproj` 与状态保存 | [docs/guide/08-project-file.md](docs/guide/08-project-file.md) |
| 2D / 3D 预览、试听与 MiauNoteBlock 嵌入 | [docs/guide/09-preview.md](docs/guide/09-preview.md) |

原理与参考：[电路设计](docs/design/circuit.md)、[速度模型](docs/design/timing.md)、[音量衰减](docs/design/sound-falloff.md)、[术语表](docs/glossary.md)、[游戏内验证清单](docs/ingame-checklist.md)。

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
<summary>老旧电脑 / 集显笔记本打开 3D 预览卡顿怎么办？</summary>

3D 视图默认开启「智能省电」模式，会自动启用视锥剔除并探测低配硬件。
你也可以在 3D 工具栏右上角手动切换为「极速低配」模式（降低分辨率倍率、简化中继器模型、锁定 30fps），或直接切回零 GPU 开销的「2D 三视图」。

</details>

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

请先确认已安装 [AnotherColorBlock](https://github.com/YuEr159/AnotherColorBlock)（支持 Fabric 与 NeoForge，多人游戏需服务端与客户端两端均安装），并把数据包 zip 放入 `saves/<世界名>/datapacks/` 后执行 `/reload`。
若使用了粒子歌词，还需把数据包内 `data/nbs2sfx/lyric/` 目录复制到 `.minecraft/particleImages/lyric/`。

</details>

<details>
<summary>导入 `.nbs` 时提示解析失败怎么排查？</summary>

工具会在解析前校验版本号（支持 v0 / v4 / v5 / v6）与规模上限，并报告失败的字节偏移与已解析统计。
你可以展开错误区的「诊断信息」并导出 JSON 文件，用于定位损坏位置或反馈问题。

</details>

<details>
<summary>列表中没有我的 Minecraft 小版本应该选哪个？</summary>

选择最接近且不高于你当前游戏版本的条目即可。
在更高版本的 Litematica 中打开时，内置 DataFixer 会平滑加载这些基础方块。

</details>

## 已知限制

- 目标版本下拉覆盖 1.19.4 至 1.21.11 共 10 个分支，其他小版本可尝试选接近的较低版本。
- `/tick rate` 会同时改变世界内实体、玩家与昼夜速率，重新进图后需再次执行（或运行 `/function nbs2sfx:setup`）。
- 默认方块转换不表达 NBS 的力度、声像与微音移调；需按需启用「声像」预置或「音量还原」。
- 粒子特效与粒子歌词依赖 [AnotherColorBlock](https://github.com/YuEr159/AnotherColorBlock) 模组，未安装时命令方块静默失败但不影响红石演奏。
- NBS 自定义乐器默认映射到竖琴，可在「设置」中修改内置音色或配置 `playsound` 声音 ID。
- NBS v6 新增的 4 个铜喇叭音色（ID 16 至 19）会自动放置涂蜡铜块底座（MC 26.1+ 自动生效），在 MC 1.19.4–1.21.11 中兼容写入 `harp` 避免无效方块状态。
- 当 X 跨度超过 300 格时需留意模拟距离，超过 2000 格时界面会直接提示风险。

## 开发与测试

如果你是开发者，安装 Node.js 后在仓库根目录运行一条命令即可执行全部自动化校验：

```bash
node testdata/run-all.mjs
```

更多结构与测试说明见 [docs/dev.md](docs/dev.md)，提交规范见 [CONTRIBUTING.md](CONTRIBUTING.md)，历史变更见 [CHANGELOG.md](CHANGELOG.md)。

## 致谢与第三方

- [MiauNoteBlock](https://github.com/omninbs/MiauNoteBlock)（omninbs，AGPL-3.0）：以 `iframe` 方式按需调用的外部在线编辑器，本项目未包含其代码。
- LXGW WenKai Lite（SIL OFL-1.1）：通过 CDN 按需加载的歌词与界面字体，离线时自动回退系统楷体。
- [minecraft.wiki](https://minecraft.wiki/)：红石机制、音符盒与方块属性参考资料。
- [AnotherColorBlock](https://github.com/YuEr159/AnotherColorBlock)（YuEr159 维护的 `particleex` 分支版本，GPL-3.0）：提供游戏内粒子特效与粒子图片指令支持（Fabric / NeoForge，1.14.4 至 26.3）。

## 许可证

本项目采用 [MIT 许可证](LICENSE) 开源。
