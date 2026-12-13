# 粒子歌词

将 LRC 时间轴歌词或纯文本渲染为整行 PNG 字图，并通过 `particleex image` 指令随演奏逐句显示。

**适用场景**：希望在红石音乐播放过程中同步展示空中粒子歌词（需要安装 [AnotherColorBlock](https://github.com/YuEr159/AnotherColorBlock) 提供的 `particleex` 模组，多人游戏需服务端与客户端两端同时安装）。

## 开启方法

1. 载入 `.nbs` 文件后，滚动到「粒子歌词」分区。
2. 点击「选择 LRC / 文本」导入文件，或在文本框直接粘贴歌词内容后点击「解析」。
3. 在句列表中微调每句的起始 / 结束 tick（悬停可查看换算秒数）与文本，或点击「添加句」手动增补。
4. 在下方配置字体、字号、字距、每行字数、粒子类型、旋转与俯仰角度，并在「歌词位置」窗口拖动中心点。
5. 点击「生成 schematic」，随后下载「粒子数据包 (.zip)」。
6. 将数据包解压到 `.minecraft/datapacks/` 并执行 `/reload`，同时把数据包内 `data/nbs2sfx/lyric/` 目录整体复制到 `.minecraft/particleImages/lyric/`。

## 导入格式规则

- **LRC 格式**：识别 `[mm:ss.xx]` 时间戳，按 `round(sec × tempo)` 换算为 NBS tick；单行允许多个时间戳，`ti:`、`ar:` 等元数据行自动跳过。
- **纯文本格式**：不含时间戳时，按非空行均分全曲时长。
- **边界处理**：缺省结束时间为下一句起点（末句为曲长）；重叠、超曲长、空文本或非法时间只给出提示，不阻断生成。

## 参数说明

| 参数 | 默认值 | 说明 |
| --- | --- | --- |
| 字体源 | CDN LXGW WenKai Lite | 可选系统楷体或本地上传 `.ttf` / `.otf`；CDN 超时 5 秒自动回退系统楷体 |
| 字号 | 32 px | 可选 16 / 24 / 32 / 48 / 64 px，渲染缩放固定 1 格 = 32 px |
| 字距 | 2 px | 单行字符间距 |
| 每行字数 | 8 | 超过时自动折行并以中心垂直堆叠 |
| 粒子名 | `minecraft:end_rod` | `particleex image` 使用的粒子 ID |
| 旋转 / 俯仰 | 0° / 0° | 各支持 0°、90°、180°、270° 四档，命令按 90 度步进序列化 |
| 歌词位置 | `(0, 3, 0)` | X 坐标输入框控制水平居中基准，Y / Z 在「歌词位置」画布拖动 |

## 生成指令与数据包

每行文字在画布上渲染为白字透明底并裁剪为 `lyric/s{句序号04d}_l{行}.png`（画布上限 2000 × 1000 px）。构建时在该句起始 tick 的 `<t>.mcfunction` 写入 18 token 指令，并通过轨道 0 底座命令方块触发：

```text
particleex image <粒子> <X> <Y> <Z> <path> 0.03125 <pitch> <rotate> 0 not 10 0 0 0 <age> null 1 null
```

其中存活时间 `age = (end - start) × 2` 游戏刻，到期由模组自动销毁，句末无需额外清除命令。即使没有勾选参考车道，只要存在歌词也会生成配套数据包 zip。

## 游戏内效果

演奏到达每句起始 tick 时，整行粒子歌词出现在设定空间位置，并在句子结束时刻自动消散。

> [!WARNING]
> 数据包中的 `data/nbs2sfx/lyric/` 必须手动复制到客户端 `.minecraft/particleImages/lyric/`，与 `datapacks/` 部署相互独立；本地上传的字体不会写入 `localStorage`（刷新需重传，导出 `.nbsproj` 时可随工程打包）。

**延伸阅读**：参考车道粒子系统见 [参考车道](04-reference-lanes.md)；工程文件打包字体见 [工程文件](08-project-file.md)；游戏内核验见 [docs/ingame-checklist.md](../ingame-checklist.md)。
