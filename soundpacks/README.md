# 预置试听音色包（Sound Packs）

本目录存放 NBS2schematic 网页端 Web Audio 试听栏的内置预置资源包脚本（支持直接双击 `index.html` 在 `file://` 下离线加载，也支持 GitHub Pages 在线加载）。

## Ballad Plus 资源包（`ballad-plus.js`）

- **来源与署名**：`Adapted from xwj's Ballad · Modified by 短杆菌肽`
- **适用曲风**：流行抒情红石音乐（如《雨爱》《贝加尔湖畔》等）
- **包含音色**：完整 16 种原版音符盒乐器采样（`assets/minecraft/sounds/note/*.ogg`）、`fill/crash.ogg` 以及 `sounds.json` 中的 `block.note.basedrum` 音高参数（`pitch: 2`）。
- **使用声明**：仅供红石音乐制作学习，禁止翻录。

## 添加个人私有资源包

如需在不提交到 Git 的前提下添加个人本地音色包，可在仓库根目录放置 `local-soundpacks.js`（已加入 `.gitignore`），或直接在网页试听栏点击「📁 导入文件夹」/「🎵 导入 .zip/.ogg」（自动保存至浏览器 IndexedDB 预置列表）。
