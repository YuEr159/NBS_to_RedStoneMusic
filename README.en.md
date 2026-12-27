# NBS2schematic

[简体中文](README.md) | English

Turn any Note Block Studio `.nbs` or standard `.mid` (MIDI) song into a **directly playable Minecraft World Save (`.zip`)** or Litematica redstone music schematic (`.litematic`) — complete with 16 grand modular scenic stages, particle shows, 17 CN/EN lyric fonts, built-in real sample audio preview, and multi-angle ReplayMod camera paths. Zero installation required.

![License](https://img.shields.io/badge/license-MIT-green)
![Zero Dependencies](https://img.shields.io/badge/dependencies-zero-brightgreen)
![Minecraft](https://img.shields.io/badge/Minecraft-1.19.4--1.21.11-blue)
![Languages](https://img.shields.io/badge/UI-中文%20%2F%20English-blueviolet)

![Studio Interface](docs/assets/screenshot.png)

## 1-Minute Quick Start (No Git Required)

### Step 1: Open the Studio (Pick Either Way)

- **Online (Easiest, No Download)**: Open [https://yuer159.github.io/NBS_to_RedStoneMusic/](https://yuer159.github.io/NBS_to_RedStoneMusic/) directly in your browser. Everything runs locally on your machine — no files are ever uploaded.
- **Offline (Works Without Internet)**: Click the green `Code` button on GitHub -> click `Download ZIP` -> extract the folder -> double-click `index.html` to open it in Edge, Chrome, Firefox, or Safari.

### Step 2: Generate a Playable World or Schematic in 3 Clicks

1. Drag and drop any `.nbs`, `.mid` (MIDI), or `.nbsproj` file into the drop zone. Switch languages (`EN / 中文`) or Dark/Light themes at top-right, and preview using either the built-in synth or the built-in 16/16 pop acoustic real-sample sound pack.
2. Under Settings, pick your Minecraft version, enable **Listener Vehicle**, choose Snow Block or invisible **Barrier Block** (`minecraft:barrier`) circuit base, browse the **16-Theme Scenic Stage Gallery** (with stone/glass/light recolor & tileable single-bay `.litematic` export), or click **🏰 Siege Engine** for 1-click zero-drop volume-restoration layout.
3. Click **Generate Schematic**, then click **🗺 Playable World .zip** (no Litematica pasting needed!) or **📦 Full Bundle**.

### Step 3: Open Directly in Minecraft

| Downloaded File | Where to Put It | In-Game Action |
| --- | --- | --- |
| `*_world.zip` (Recommended) | Extract into `.minecraft/saves/` | Open the world in Singleplayer — `/tick rate` runs automatically; press the stone button in front of you! |
| `*.litematic` | `.minecraft/schematics/` | Paste the schematic in an existing world with Litematica |
| `*_datapack.zip` | `saves/<world>/datapacks/` | Run `/reload`, then `/function nbs2sfx:setup` to set exact speed |
| `*_timelines.json` / `.mcpr` | Inside ReplayMod `.mcpr` | Multi-select up to 6 angles and click **🎬 Inject .mcpr** to output separate or merged `.mcpr` recordings losslessly |

> [!TIP]
> With **Listener Vehicle** enabled, press the stone button beside the start command block to mount the invisible vehicle, glide smoothly along `+X`, and trigger every chain in sync. Run `/function nbs2sfx:doctor` anytime to inspect playback health.

## Key Features

- **1-Click Playable Minecraft World Export (Anvil `.mca`)**: Generates standard `level.dat`, `region/r.*.mca`, auto-enabled datapack with `minecraft:load` `/tick rate` calibration, clickable `tellraw` controls, and a spawn platform facing the start button.
- **Zero-Dependency Single File & Direct MIDI Import**: Runs offline by double-clicking `index.html`; imports `.nbs` (v0–v6), `.mid`/`.midi` (auto GM-to-MC mapping), and `.nbsproj`; sandbox-safe storage fallback.
- **16 Grand Modular Scenic Stage Themes + Palette Recolor**: 16 distinct monumental architectures (Starlight, Cyber, Eastern Blossom, Concert Hall, Ocean, Void, Gothic, Imperial, Glacier, Desert, Nether, Sky, Emerald Forest, Steampunk, Astral Observatory, End Citadel) with Compact/Grand/Epic scales, stone/glass/light overrides, and tileable 1-bay `.litematic` export.
- **Siege-Engine Volume Restoration & Invisible Barrier Base**: 1-click **🏰 Siege Engine** symmetric vertical-tier layout (auto-splits overlapping tracks for zero dropped notes) plus optional `minecraft:barrier` invisible redstone circuit support.
- **Invisible Listener & 6-Angle Batch ReplayMod**: Rideable `item_display`, `armor_stand`, or minecart plus 6 selectable camera angles (including Left Pan & Low Hero Vault angle) for lossless batch `.mcpr` injection.
- **Show Visuals, Style Templates & 17 CN/EN Lyric Fonts**: 6 built-in `.nbsstyle.json` show styles, dynamic `minecraft:light` blocks, [AnotherColorBlock](https://github.com/YuEr159/AnotherColorBlock) particle presets, and 17 Chinese & English particle lyric fonts.
- **Fast 3D & 2D Preview (Low-End PC Friendly)**: Zero-dependency WebGL 3D viewer with 6 independent visibility toggles (including dedicated **Stage** toggle), slender `end_rod`/`lantern` shapes, frustum culling, **Eco** mode, and synced 2D views.
- **3D Spatial Audio & Built-In Real Sample Pack**: Built-in 16/16 pop acoustic real-sample preview pack (parallel decoded) plus folder/zip import persisted in IndexedDB and live 3D-camera spatial audio.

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
