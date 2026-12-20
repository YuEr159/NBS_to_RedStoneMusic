# NBS2schematic

[简体中文](README.md) | English

Turn any Note Block Studio `.nbs` song into a playable Minecraft Litematica redstone music schematic (`.litematic`) — complete with datapacks, invisible listener vehicles, particle shows, and ReplayMod camera paths. Zero installation required.

![License](https://img.shields.io/badge/license-MIT-green)
![Zero Dependencies](https://img.shields.io/badge/dependencies-zero-brightgreen)
![Minecraft](https://img.shields.io/badge/Minecraft-1.19.4--1.21.11-blue)
![Languages](https://img.shields.io/badge/UI-中文%20%2F%20English-blueviolet)

![Studio Interface](docs/assets/screenshot.png)

## 1-Minute Quick Start (No Git Required)

### Step 1: Open the Studio (Pick Either Way)

- **Online (Easiest, No Download)**: Open [https://yuer159.github.io/NBS_to_RedStoneMusic/](https://yuer159.github.io/NBS_to_RedStoneMusic/) directly in your browser. Everything runs locally on your machine — no files are ever uploaded.
- **Offline (Works Without Internet)**: Click the green `Code` button on GitHub -> click `Download ZIP` -> extract the folder -> double-click `index.html` to open it in Edge, Chrome, Firefox, or Safari.

### Step 2: Generate Your Schematic in 3 Clicks

1. Drag and drop any `.nbs` song (or `.nbsproj` project file) into the drop zone. Use the top-right `EN` button to switch between Chinese and English anytime.
2. Pick your target **Minecraft Version** under Settings. Enable **Listener Vehicle** (pick `item_display` or `armor_stand` for a natively invisible rideable entity with no resource pack needed). Hover any `?` badge to inspect detailed tips without clutter.
3. Click **Generate Schematic**, then click **Full Bundle** (or download `.litematic` and the datapack separately).

### Step 3: Put Files Into Minecraft

| Downloaded File | Where to Put It | In-Game Action |
| --- | --- | --- |
| `*.litematic` | `.minecraft/schematics/` | Paste the schematic in your world with Litematica |
| `*_datapack.zip` | `saves/<world>/datapacks/` | Run `/reload`, then `/function nbs2sfx:setup` to set exact speed |
| Invisible Minecart RP (optional) | `.minecraft/resourcepacks/` | Only needed if you chose classic Minecart; enable in Resource Packs |
| `*_timelines.json` (optional) | Inside your ReplayMod `.mcpr` | Or click **Inject .mcpr** in the tool to patch a recording losslessly |

> [!TIP]
> With **Listener Vehicle** enabled, press the stone button beside the start command block to mount the invisible vehicle, glide smoothly along `+X`, and trigger every chain in sync. Run `/function nbs2sfx:doctor` anytime to inspect playback health.

## Key Features

- **Zero-Dependency Single File**: Runs offline by double-clicking `index.html`; includes Chinese / English UI, Dark / Light themes, Undo / Redo (`Ctrl+Z`), and Command Palette (`Ctrl+K`).
- **Smart Lane Packing & Visual Layout**: Drag tracks into lanes with live conflict detection and 1-click conflict-free packing; Y-Z cross-section editor with Line, Grid, Radial, Stereo, and Ring presets.
- **Invisible Listener & ReplayMod Camera**: Rideable `item_display`, `armor_stand`, or classic minecart for clean audio capture, BossBar progress, looping, plus ReplayMod `timelines.json` export and lossless `.mcpr` injection.
- **Show Visuals**: Dynamic invisible `minecraft:light` blocks beside active note blocks, built-in drifting firefly & ambient particle presets (via [AnotherColorBlock](https://github.com/YuEr159/AnotherColorBlock)), vanilla time / weather scene cues, and particle lyrics.
- **Fast 3D & 2D Preview (Low-End PC Friendly)**: Zero-dependency WebGL 3D viewer with vanilla-styled procedural redstone dust & repeaters, 6-plane frustum culling, automatic low-end GPU detection, and an **Eco (Low-End)** mode, plus synced 2D views and BOM CSV export.
- **3D Spatial Audio & Local Sound Packs**: Offline Web Audio preview with Minecraft 48-block linear falloff, live 3D-camera-linked stereo panning, and local Minecraft / OpenNBS note block sound pack import.
- **MiauNoteBlock Embed & Project Archives**: On-demand MiauNoteBlock editor embed, `.nbsproj` project files, and 1-click full show bundle `.zip` export.

## Supported Minecraft Versions

All `.litematic` files write `Version = 6 / SubVersion = 1` using cross-version vanilla block names.

| Target MC | DataVersion | Resource Pack Format | Datapack Format | Notes |
| --- | --- | --- | --- | --- |
| 1.19.4 | 3337 | `pack_format: 13` | `13` (`functions/`) | Litematica LTS/1.19.4 |
| 1.20.1 | 3465 | `pack_format: 15` | `15` (`functions/`) | Litematica LTS/1.20.1 |
| 1.20.4 | 3700 | `pack_format: 22` | `26` (`functions/`) | Litematica LTS/1.20.4 |
| 1.21 | 3953 | `pack_format: 34` | `48` (`function/`) | Datapack folder renamed to `function/` |
| 1.21.3 | 4082 | `pack_format: 42` | `57` (`function/`) | Litematica LTS/1.21.3 |
| 1.21.4 | 4189 | `pack_format: 46` | `61` (`function/`) | Litematica LTS/1.21.4 |
| 1.21.5 | 4325 | `pack_format: 55` | `71` (`function/`) | Litematica LTS/1.21.5 |
| 1.21.8 | 4440 | `pack_format: 64` | `81` (`function/`) | Litematica LTS/1.21.8 |
| 1.21.10 | 4556 | `min/max_format: 69` | `88` (`function/`) | Uses `min_format` / `max_format` |
| 1.21.11 | 4671 | `min/max_format: 75` | `94.1` (`function/`) | Default target version |

## FAQ

<details>
<summary>The 3D preview feels slow on an older laptop or integrated GPU — what should I do?</summary>

The 3D viewer defaults to **Auto Perf** with 6-plane frustum culling and low-end hardware detection.
Switch the toolbar dropdown to **Eco (Low-End)** for capped resolution, simplified repeaters, and 30fps playback, or switch to the zero-GPU **2D Views** tab anytime.

</details>

<details>
<summary>Why did the music stop midway in Minecraft?</summary>

Note blocks are audible within 48 blocks, and redstone chains only tick inside loaded chunks.
Enable **Listener Vehicle** (which follows the chain and forceloads key start chunks) or increase your simulation distance.

</details>

<details>
<summary>Can I play songs without OP permissions for `/tick rate`?</summary>

Yes, though the circuit will run at default 20 tps (10 NBS ticks/sec).
Songs whose tempo is not 10 will play faster or slower unless an admin runs `/tick rate <R>` (and `/tick rate 20` afterward).

</details>

<details>
<summary>Why are particle effects or particle lyrics not showing up?</summary>

Particle FX require [AnotherColorBlock](https://github.com/YuEr159/AnotherColorBlock) (maintained `particleex` fork for Fabric / NeoForge, installed on both server and client), plus placing the datapack zip in `saves/<world>/datapacks/` and running `/reload`.
For particle lyrics, also copy `data/nbs2sfx/lyric/` from the datapack into `.minecraft/particleImages/lyric/`.

</details>

## Documentation & Development

- Detailed Chinese guides: [docs/guide/](docs/guide/01-quick-start.md) and technical design notes: [docs/design/circuit.md](docs/design/circuit.md), [docs/design/timing.md](docs/design/timing.md), [docs/design/sound-falloff.md](docs/design/sound-falloff.md).
- Developer test suite (Node.js required):

```bash
node testdata/run-all.mjs
```

See [docs/dev.md](docs/dev.md), [CONTRIBUTING.md](CONTRIBUTING.md), and [CHANGELOG.md](CHANGELOG.md) for architecture and history.

## Credits & Third-Party Projects

- [MiauNoteBlock](https://github.com/omninbs/MiauNoteBlock) (omninbs, AGPL-3.0): Optional external editor loaded on demand via `iframe`; no code is bundled here.
- LXGW WenKai Lite (SIL OFL-1.1): Optional CDN font for particle lyrics, falling back to system fonts offline.
- [minecraft.wiki](https://minecraft.wiki/): Reference for redstone mechanics, note blocks, and block states.
- [AnotherColorBlock](https://github.com/YuEr159/AnotherColorBlock) (maintained `particleex` fork by YuEr159, GPL-3.0): In-game particle effects & image particles (Fabric / NeoForge, 1.14.4–26.3).

## License

Released under the [MIT License](LICENSE).
