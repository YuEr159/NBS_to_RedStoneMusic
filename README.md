# NBS2schematic

简体中文 | [English](README.en.md)

把 Note Block Studio 的 `.nbs` 音乐一键变成 Minecraft Litematica 红石音乐投影（`.litematic`），附带数据包、隐形载具、粒子演出与 ReplayMod 运镜轨迹。无需安装软件，打开网页就能用。

![许可证](https://img.shields.io/badge/license-MIT-green)
![零依赖](https://img.shields.io/badge/dependencies-zero-brightgreen)
![Minecraft](https://img.shields.io/badge/Minecraft-1.19.4--1.21.11-blue)
![语言](https://img.shields.io/badge/UI-中文%20%2F%20English-blueviolet)

![界面截图](docs/assets/screenshot.png)

## 1 分钟上手（无需懂 Git）

### 第一步：打开工具（二选一）

- **在线打开（最简单，免下载）**：直接点击 [https://yuer159.github.io/NBS_to_RedStoneMusic/](https://yuer159.github.io/NBS_to_RedStoneMusic/)，所有文件仅在你本机浏览器中处理，不上传服务器。
- **离线使用（断网也能用）**：在本页右上方点绿色按钮 `Code` -> 点击 `Download ZIP` -> 解压压缩包 -> 双击里面的 `index.html` 用浏览器（Edge / Chrome / Firefox / Safari）打开。

### 第二步：3 步生成投影

1. 把 `.nbs` 曲目文件（或 `.nbsproj` 工程文件）直接拖进网页虚线框，右上角可一键切换中 / 英文界面与深 / 浅色主题。
2. 在「设置」里选好你的 Minecraft 版本；建议勾选「矿车监听系统」（选 `item_display` 或 `armor_stand` 可免资源包隐形乘坐收音）。页面里所有详细参数说明都藏在标题旁的 `?` 图标中，鼠标移上去即可查看。
3. 点击底部绿色按钮「生成 schematic」，自动校验通过后点「一键整包」（或分别下载 `.litematic` 与数据包）。

### 第三步：放进 Minecraft 播放

| 下载的文件 | 放到哪里 | 游戏内怎么做 |
| --- | --- | --- |
| `*.litematic` | `.minecraft/schematics/` | 用 Litematica 模组粘贴投影到世界 |
| `*_datapack.zip` | `saves/<世界名>/datapacks/` | 进入世界执行 `/reload`，再执行 `/function nbs2sfx:setup` 自动校准倍速 |
| 隐形矿车资源包（可选） | `.minecraft/resourcepacks/` | 仅选择经典矿车时需要；游戏内资源包界面启用 |
| `*_timelines.json`（可选） | ReplayMod 录像 `.mcpr` 内 | 在工具里点「注入 .mcpr」即可无损写入运镜轨迹 |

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

- **零安装、单文件离线**：双击 `index.html` 即用，内置中 / 英文界面与深 / 浅色主题，支持 `Ctrl+Z` 撤销重做与 `Ctrl+K` 快捷命令面板。
- **智能多车道与布局**：音轨池拖拽分配车道，实时检测冲突并一键无冲突打包；Y-Z 截面支持单行、网格、放射、声像、圆环预置。
- **隐形监听与 ReplayMod 运镜**：支持 `item_display` / `armor_stand`（免资源包隐形）与经典矿车收音，支持 BossBar 与循环播放，并可导出或无损注入 ReplayMod 镜头轨迹。
- **演出级视觉效果**：支持演奏时放置隐形 `minecraft:light` 动态光源、内置路线萤火虫等背景粒子模板（基于 [AnotherColorBlock](https://github.com/YuEr159/AnotherColorBlock)）、原版时间 / 天气场景转场与粒子歌词。
- **流畅 3D 与 2D 预览**：内置零依赖 3D WebGL 视图（仿原版简化红石粉与中继器、视锥剔除、低配电脑「极速低配」模式自动适配）与 2D 三视图双向联动，附材料清单 CSV。
- **空间试听与本地音色包**：浏览器离线试听支持 48 格线性衰减、随 3D 摄像机视角实时变声像，并可导入 Minecraft / OpenNBS 音符盒材质包。
- **外部编辑与工程存档**：按需嵌入 MiauNoteBlock 在线编曲，支持 `.nbsproj` 打包存档与一键演出整包导出。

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
- NBS v6 新增的 4 个小号音色（ID 16 至 19）在当前目标版本中暂无对应音符盒，会自动回退为竖琴。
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
