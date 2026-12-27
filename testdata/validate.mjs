// validate.mjs — 端到端验证：模拟浏览器环境运行 index.html 的脚本，
// 生成 .litematic 字节流 → gzip 解压 → NBT 解码 → 位解包 → 与体素网格逐格比对 + 结构断言
// 用法：node validate.mjs
import { readFileSync, writeFileSync, existsSync, readdirSync, rmSync, mkdirSync } from 'fs';
import { execFileSync } from 'child_process';
import zlib from 'zlib';
import vm from 'vm';
import path from 'path';
import { fileURLToPath } from 'url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

// 跨平台系统 zip 解包（Windows 用 PowerShell Expand-Archive，Linux/macOS 用 unzip 或 python3 -m zipfile）
function extractZipSys(zipPath, destDir) {
  if (process.platform === 'win32') {
    execFileSync('powershell.exe', ['-NoProfile', '-Command',
      `Expand-Archive -LiteralPath '${zipPath}' -DestinationPath '${destDir}' -Force`], { stdio: 'pipe' });
    return;
  }
  try {
    execFileSync('unzip', ['-qq', '-o', zipPath, '-d', destDir], { stdio: 'pipe' });
  } catch {
    execFileSync('python3', ['-m', 'zipfile', '-e', zipPath, destDir], { stdio: 'pipe' });
  }
}

// 预清理：清除上次运行残留的合成 NBS（本脚本每次重建它们，只写不读）
for (const f of readdirSync(__dirname)) if (/^synth_.*\.nbs$/.test(f)) rmSync(path.join(__dirname, f));

// PASS/FAIL 计数（包裹全局 console.log，统计所有断言输出）
let passedCnt = 0, failedCnt = 0;
const _log = console.log.bind(console);
console.log = (...a) => { const s = String(a[0] ?? ''); if (/^PASS\b/.test(s)) passedCnt++; else if (/^FAIL\b/.test(s)) failedCnt++; _log(...a); };

const html = readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8');
const m = html.match(/<script>([\s\S]*)<\/script>/);
if (!m) { console.error('FAIL: 未找到 <script> 块'); process.exit(1); }

// ---------- 最小 DOM stub ----------
const elements = new Map();
function makeEl() {
  return {
    addEventListener() {}, hidden: false, textContent: '', innerHTML: '',
    style: {}, dataset: {}, value: '', checked: false,
    classList: { add() {}, remove() {} },
    appendChild() {}, closest() { return null; },
    getContext() { return null; },
  };
}
const documentStub = {
  getElementById(id) { if (!elements.has(id)) elements.set(id, makeEl()); return elements.get(id); },
  createElement() { return makeEl(); },
  body: makeEl(),
};
const context = {
  document: documentStub, console,
  TextDecoder, TextEncoder, Uint8Array, Uint16Array, Uint8ClampedArray,
  Int8Array, DataView, BigInt64Array, Map, Set, Array, Object, Math, JSON, String, Number,
  BigInt, parseInt, isNaN, isFinite, alert() {}, confirm() { return true; },
  requestAnimationFrame() {}, setTimeout, clearTimeout,
  FileReader: class {}, Blob: class {}, URL: { createObjectURL() { return ''; }, revokeObjectURL() {} },
  CompressionStream: globalThis.CompressionStream, // Node 18+
  DecompressionStream: globalThis.DecompressionStream, // Node 18+
  localStorage: {
    _m: new Map(),
    getItem(k) { return this._m.has(k) ? this._m.get(k) : null; },
    setItem(k, v) { this._m.set(k, String(v)); },
    removeItem(k) { this._m.delete(k); },
    clear() { this._m.clear(); },
    key(i) { return [...this._m.keys()][i] ?? null; },
    get length() { return this._m.size; },
  },
};
context.window = context;
vm.createContext(context);
vm.runInContext(html.match(/<script>([\s\S]*)<\/script>/)[1], context);

const { parseNBS, computeDelays, buildLayout, buildPalette, packBlockStates, buildLitematic, noteFromKey,
  mergeSuggestions, packLanesNoConflict, laneConflictStats, TARGET_VERSIONS, targetEntry, DEFAULT_TARGET_MC,
  lanePanStats, panPreset, ringPreset } =
  context.window.__NBS2SCHEMATIC;

// ---------- NBT 解码器（大端） ----------
class NbtReader {
  constructor(buf) {
    this.buf = buf; this.off = 0;
    this.view = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  }
  u8() { const v = this.view.getUint8(this.off); this.off += 1; return v; }
  i16() { const v = this.view.getInt16(this.off, false); this.off += 2; return v; }
  i32() { const v = this.view.getInt32(this.off, false); this.off += 4; return v; }
  i64() { const v = this.view.getBigInt64(this.off, false); this.off += 8; return v; }
  str() {
    const len = this.i16();
    const s = new TextDecoder('utf-8').decode(this.buf.subarray(this.off, this.off + len));
    this.off += len;
    return s;
  }
  readTag() {
    const type = this.u8();
    if (type === 0) return { type: 0, name: '', value: null };
    const name = this.str();
    return { type, name, value: this.readPayload(type) };
  }
  readPayload(type) {
    switch (type) {
      case 1: return this.u8();
      case 2: return this.i16();
      case 3: return this.i32();
      case 4: return this.i64();
      case 5: { const v = this.view.getFloat32(this.off, false); this.off += 4; return v; }
      case 6: { const v = this.view.getFloat64(this.off, false); this.off += 8; return v; }
      case 7: { const n = this.i32(); const a = []; for (let i = 0; i < n; i++) a.push(this.u8()); return a; }
      case 8: return this.str();
      case 9: {
        const itemType = this.u8();
        const n = this.i32();
        const items = [];
        for (let i = 0; i < n; i++) items.push(this.readPayload(itemType));
        return items;
      }
      case 10: {
        const entries = {};
        while (true) {
          const t = this.readTag();
          if (t.type === 0) break;
          entries[t.name] = t.value;
        }
        return entries;
      }
      case 11: { const n = this.i32(); const a = []; for (let i = 0; i < n; i++) a.push(this.i32()); return a; }
      case 12: { const n = this.i32(); const a = []; for (let i = 0; i < n; i++) a.push(this.i64()); return a; }
      default: throw new Error(`未知 NBT 类型 ${type}`);
    }
  }
  readRoot() {
    // NBT 根 = 具名 compound：type byte(10) + 空名字 + 条目流 + TAG_End
    // （与 level.dat、MC NbtIo / Litematica 读取器一致）
    const type = this.u8();
    if (type !== 10) throw new Error(`根 tag 类型应为 10 (Compound)，实际 ${type}`);
    const rootName = this.str();
    if (rootName !== '') throw new Error(`根 tag 名字应为空，实际 "${rootName}"`);
    const entries = {};
    while (true) {
      const t = this.readTag();
      if (t.type === 0) break;
      entries[t.name] = t.value;
    }
    return { type: 10, name: rootName, entries };
  }
}

// ---------- 位解包（LitematicaBitArray 语义：LSB-first、跨边界） ----------
function decodePacked(longs, bits, count) {
  const mask = (1n << BigInt(bits)) - 1n;
  const out = new Array(count);
  for (let i = 0; i < count; i++) {
    const start = i * bits;
    const li = Math.floor(start / 64);
    const shift = start % 64;
    // BigInt64Array 元素有符号：必须 asUintN 转无符号再右移（Java 用 >>> 无符号移位）
    const L = BigInt.asUintN(64, longs[li]);
    let v = (L >> BigInt(shift)) & mask;
    if (shift + bits > 64 && li + 1 < longs.length) {
      const L2 = BigInt.asUintN(64, longs[li + 1]);
      v = ((L >> BigInt(shift)) | (L2 << BigInt(64 - shift))) & mask;
    }
    out[i] = Number(v);
  }
  return out;
}

// ---------- 端到端流程 ----------
// refLayers：Map<声部下标, {type:'bound'|'independent', sound:bool}>（节奏参考双类型，旧 bool 值按MIDI式迁移）；传入后 buildLayout 在轨道 0 生成命令方块
// refLanes：参考车道池 [{tracks, type, start, effects?}]（纯虚拟：不生成任何物理结构，2026-09-07 起仅粒子锚点几何；传数组即启用 refMode——单线式粒子锚定参考车道虚拟槽位；effects 缺省 = 三类特效全选）
// lyricOpts：歌词第 9 参 {sentences:[{start,end,text}], settings, rowMeta:[[ {widthPx,pixels} …] … ]}（2026-10-06；不传 → 零产出零回归）
function runE2E(nbsFile, { autoGroup = true, groups = null, groupStarts = null, settings = null, targetMc = null, lane0 = null, refLayers = null, refLanes = null, lyricOpts = null } = {}) {
  const bytes = new Uint8Array(readFileSync(path.join(__dirname, nbsFile)));
  const song = parseNBS(bytes);
  let maxTick = song.songLength;
  for (const layer of song.layers) for (const t of layer.notes.keys()) if (t > maxTick) maxTick = t;
  const delays = computeDelays(song.tempo, maxTick + 1);
  // 自动分组：每 3 条有声部的层一组（也可传入自定义 groups，如重复音轨测试）
  const usedLayers = [];
  song.layers.forEach((l, i) => { if (l.notes.size > 0) usedLayers.push(i); });
  const groups2 = groups || (() => {
    const g = [];
    for (let i = 0; i < usedLayers.length; i += 3) g.push({ layers: usedLayers.slice(i, i + 3) });
    return g;
  })();
  const starts = groupStarts || groups2.map((g, i) => ({ dz: i * 3 + 3, dy: 0 }));
  const s = {
    customInstrumentMap: new Map(),
    ...(settings || {}),
  };
  // refLanes 与 UI 同构（{tracks, type, start, effects?, sfxParams?}）；缺省 type=independent；
  //   start 缺省镜像 syncRefLaneStarts 分流（2026-09-07 独立中心可拖）：MIDI式=(0,0)（粒子中心基准默认），单线式=单行 i*3+6 接续；
  //   effects 缺省 = 全选（不传该键）；sfxParams 缺省 = 默认命令（不传该键）
  const refGroups = (refLanes || []).map((l, i) => ({ tracks: [...l.tracks], type: l.type || 'independent',
    start: l.start || ((l.type || 'independent') === 'independent' ? { dz: 0, dy: 0 } : { dz: i * 3 + 6, dy: 0 }),
    ...(Array.isArray(l.effects) ? { effects: [...l.effects] } : {}),
    ...(l.sfxParams && typeof l.sfxParams === 'object' ? { sfxParams: { ...l.sfxParams } } : {}) }));
  const result = buildLayout(song, groups2, starts, delays, s, lane0,
    refLanes === null ? null : refGroups, refLayers, lyricOpts);
  const palette = buildPalette(result.grid);
  const packed = packBlockStates(result.grid.data, palette.length);
  let totalBlocks = 0;
  for (const id of result.grid.data) if (id !== 0) totalBlocks++;
  const size = { x: result.grid.sx, y: result.grid.sy, z: result.grid.sz };
  const target = targetEntry(targetMc || DEFAULT_TARGET_MC);
  // 有参考声道时 NBT 携带命令方块 TileEntities（与浏览器 generate() 同签名）
  const hasSfx = !!(refLayers && refLayers.size > 0);
  const nbtBytes = buildLitematic(song, palette, packed, size, totalBlocks, 0n, target.dataVersion,
    hasSfx ? { tileEntities: result.tileEntities, entities: result.entities } : undefined);
  return { song, result, palette, packed, size, totalBlocks, nbtBytes, target, refLayers: refLayers ?? new Map() };
}

function verifyE2E(label, r, { expectedDataVersion } = {}) {
  const { result, palette, packed, size, totalBlocks, nbtBytes } = r;
  const errors = [];
  const check = (cond, msg) => { if (!cond) errors.push(msg); };

  // gzip 往返（浏览器生成的压缩流，这里验证解压）
  const gz = zlib.gzipSync(Buffer.from(nbtBytes));
  const gunzipped = zlib.gunzipSync(gz);
  check(Buffer.compare(Buffer.from(nbtBytes), gunzipped) === 0, 'gzip 往返不一致');

  // NBT 解码
  const nbt = new NbtReader(gunzipped).readRoot();
  const expDV = expectedDataVersion !== undefined ? expectedDataVersion : 4671;
  check(nbt.entries.MinecraftDataVersion === expDV, `DataVersion=${nbt.entries.MinecraftDataVersion} ≠ ${expDV}`);
  check(nbt.entries.Version === 6, `Version=${nbt.entries.Version} ≠ 6`);
  check(nbt.entries.SubVersion === 1, `SubVersion=${nbt.entries.SubVersion} ≠ 1`);
  check(nbt.entries.Metadata, '缺 Metadata');
  const meta = nbt.entries.Metadata;
  check(meta.TotalVolume === size.x * size.y * size.z, `TotalVolume=${meta.TotalVolume} ≠ ${size.x * size.y * size.z}`);
  check(meta.TotalBlocks === totalBlocks, `TotalBlocks=${meta.TotalBlocks} ≠ ${totalBlocks}`);
  check(meta.EnclosingSize.x === size.x && meta.EnclosingSize.y === size.y && meta.EnclosingSize.z === size.z,
    'EnclosingSize 与网格尺寸不一致');
  check(meta.RegionCount === 1, `RegionCount=${meta.RegionCount}`);
  const region = nbt.entries.Regions && nbt.entries.Regions.MusicBand;
  check(region, '缺 Region MusicBand');
  check(region.Size.x === size.x && region.Size.y === size.y && region.Size.z === size.z, 'Region Size 不一致');
  check(region.Position.x === 0 && region.Position.y === 0 && region.Position.z === 0, 'Position 非原点');
  check(Array.isArray(region.BlockStatePalette) && region.BlockStatePalette.length === palette.length,
    `palette 长度 ${region.BlockStatePalette?.length} ≠ ${palette.length}`);
  check(region.BlockStatePalette[0].Name === 'minecraft:air', 'palette[0] 不是 air');
  check(Array.isArray(region.BlockStates), '缺 BlockStates');
  check(region.BlockStates.length === packed.longs.length, `LongArray 长度 ${region.BlockStates.length} ≠ ${packed.longs.length}`);
  for (const listName of ['PendingBlockTicks', 'PendingFluidTicks', 'Entities']) {
    check(Array.isArray(region[listName]) && region[listName].length === 0, `${listName} 非空 List`);
  }
  // TileEntities：无参考声道时必须为空；有参考声道时应与 result.tileEntities 逐项一致
  // （NBT 解码后 i32 坐标/命令文本/自执行位；TE 所在格方块须与 te.state 一致、坐标为网格坐标含 zOffset）
  {
    const teInFile = region.TileEntities;
    const expTe = Array.isArray(teInFile) ? teInFile : null;
    if (!r.refLayers || r.refLayers.size === 0) {
      check(Array.isArray(expTe) && expTe.length === 0, `TileEntities 非空 List（无参考声道应为空）`);
    } else {
      const expTeList = result.tileEntities;
      check(Array.isArray(expTe) && expTe.length === expTeList.length,
        `TileEntities 数量 ${expTe && expTe.length} ≠ ${expTeList.length}`);
      if (Array.isArray(expTe) && expTe.length === expTeList.length) {
        // 按 (x,y,z) 建索引逐项比对
        const byPos = new Map();
        for (const te of expTe) byPos.set(`${te.x},${te.y},${te.z}`, te);
        let teBad = 0;
        for (const te of expTeList) {
          const got = byPos.get(`${te.x},${te.y},${te.z}`);
          if (!got) { teBad++; errors.push(`TE 缺失 @(${te.x},${te.y},${te.z})`); continue; }
          if (got.id !== te.id) { teBad++; errors.push(`TE ${te.x},${te.y},${te.z} id=${got.id} ≠ ${te.id}`); }
          if (got.Command !== te.Command) { teBad++; errors.push(`TE ${te.x},${te.y},${te.z} Command=${got.Command} ≠ ${te.Command}`); }
          if (got.auto !== (te.auto ? 1 : 0)) { teBad++; errors.push(`TE ${te.x},${te.y},${te.z} auto=${got.auto} ≠ ${te.auto ? 1 : 0}`); }
        }
        check(teBad === 0, `${teBad} 个 TileEntity 字段不一致`);
        // 所在格方块 = te.state（命令方块状态）
        let cellBad = 0;
        for (const te of expTeList) {
          const idx = te.y * size.x * size.z + te.z * size.x + te.x;
          const cellState = palette[result.grid.data[idx]];
          if (cellState !== te.state) { cellBad++; errors.push(`TE @(${te.x},${te.y},${te.z}) 所在格=${cellState} ≠ ${te.state}`); }
        }
        check(cellBad === 0, `${cellBad} 个 TileEntity 所在格方块不一致`);
      }
    }
  }

  // 位解包与网格逐格比对
  const bits = Math.max(2, Math.ceil(Math.log2(palette.length)));
  const decoded = decodePacked(region.BlockStates, bits, size.x * size.y * size.z);
  let firstDiff = -1;
  for (let i = 0; i < decoded.length; i++) {
    if (decoded[i] !== result.grid.data[i]) { firstDiff = i; break; }
  }
  check(firstDiff === -1,
    `位解包与网格不一致：首个差异 index=${firstDiff}（x=${firstDiff % size.x}, y=${Math.floor(firstDiff / (size.x * size.z))}, z=${Math.floor(firstDiff / size.x) % size.z}）`
    + ` grid=${result.grid.data[firstDiff]} decoded=${decoded[firstDiff]} bits=${bits}`);

  // 方块状态断言
  for (const state of palette) {
    if (state.startsWith('minecraft:note_block')) {
      const noteM = state.match(/note=(\d+)/);
      check(noteM && Number(noteM[1]) >= 0 && Number(noteM[1]) <= 24, `音符盒音高越界：${state}`);
      const instM = state.match(/instrument=([a-z_]+)/);
      check(instM && INSTRUMENT_NAMES.includes(instM[1]), `音符盒乐器非法：${state}`);
    }
  }

  // 取消小节标记后的底座不变式：
  //   1) 网格中不得出现蜂蜜块（小节标记已取消）
  //   2) 每个中继器正下方必须是雪块（中心线底座恒为雪块，与音色无关）
  const grid = result.grid;
  const gsx = grid.sx, gsy = grid.sy, gsz = grid.sz;
  let honeyBlocks = 0, badCenterBase = 0;
  for (let x = 0; x < gsx; x++) {
    for (let y = 0; y < gsy; y++) {
      for (let z = 0; z < gsz; z++) {
        const state = palette[grid.data[(y * gsz + z) * gsx + x]];
        if (state === 'minecraft:honey_block') honeyBlocks++;
        if (state && state.startsWith('minecraft:repeater') && y >= 1) {
          const below = palette[grid.data[((y - 1) * gsz + z) * gsx + x]];
          if (below !== 'minecraft:snow_block') badCenterBase++;
        }
      }
    }
  }
  check(honeyBlocks === 0, `网格中残留蜂蜜块 ${honeyBlocks} 个（小节标记应已取消）`);
  check(badCenterBase === 0, `${badCenterBase} 个中继器下方不是雪块（中心线底座应为雪块）`);

  // 每个音符盒下方必须是实体方块（雪块或音色方块）
  let badBase = 0;
  for (let x = 0; x < gsx; x++) {
    for (let y = 1; y < gsy; y++) {
      for (let z = 0; z < gsz; z++) {
        const state = palette[grid.data[(y * gsz + z) * gsx + x]];
        if (state && state.startsWith('minecraft:note_block')) {
          const below = palette[grid.data[((y - 1) * gsz + z) * gsx + x]];
          if (!below || below === 'minecraft:air' || below.startsWith('minecraft:redstone_wire') ||
              below.startsWith('minecraft:repeater')) badBase++;
        }
      }
    }
  }
  check(badBase === 0, `${badBase} 个音符盒下方不是实体底座`);

  // 音符盒上方必须空气
  let badTop = 0;
  for (let x = 0; x < gsx; x++) {
    for (let y = 0; y < gsy - 1; y++) {
      for (let z = 0; z < gsz; z++) {
        const state = palette[grid.data[(y * gsz + z) * gsx + x]];
        if (state && state.startsWith('minecraft:note_block')) {
          const above = palette[grid.data[((y + 1) * gsz + z) * gsx + x]];
          if (above && above !== 'minecraft:air') badTop++;
        }
      }
    }
  }
  check(badTop === 0, `${badTop} 个音符盒上方有方块（无法发声）`);

  // 中继器底座
  let badRep = 0;
  for (let x = 0; x < gsx; x++) {
    for (let y = 1; y < gsy; y++) {
      for (let z = 0; z < gsz; z++) {
        const state = palette[grid.data[(y * gsz + z) * gsx + x]];
        if (state && state.startsWith('minecraft:repeater')) {
          const below = palette[grid.data[((y - 1) * gsz + z) * gsx + x]];
          if (!below || below === 'minecraft:air') badRep++;
        }
      }
    }
  }
  check(badRep === 0, `${badRep} 个中继器下方无支撑`);

  // 中继器 delay ∈ [1,4]
  let badDelay = 0;
  for (const state of palette) {
    if (state.startsWith('minecraft:repeater')) {
      const m = state.match(/delay=(\d+)/);
      if (!m || Number(m[1]) < 1 || Number(m[1]) > 4) badDelay++;
    }
  }
  check(badDelay === 0, `${badDelay} 个中继器挡位非法`);

  // 中继器朝向：facing 是输入侧（wiki：from output side to input side，与放置时面向相反）。
  // 触发区（总线/tap/开关）已按用户要求从产物移除 → 产物中所有中继器都在主链/扩展格，信号流向 +X →
  //   必须 facing=west（输出朝 +X 指向下一段导体）。
  // 真实输入侧（facing 方向相邻格）必须是导体（中继器/音符盒/红石粉），否则断链；
  //   例外：链头（X=0 的中继器）输入侧是网格外沿——触发区由用户手动放置，留空属预期。
  const repDir = { east: [1, 0, 0], west: [-1, 0, 0], south: [0, 0, 1], north: [0, 0, -1] };
  const isConductor = (s) => !!(s && (s.startsWith('minecraft:repeater')
    || s.startsWith('minecraft:note_block') || s.startsWith('minecraft:redstone_wire')));
  const gGeo = result.geometry;
  const gXOff = gGeo.xOffset || 0; // 触发区移除后 xOffset 恒 0（geometry 不再提供该字段）
  const gYOff = gGeo.yOffset || 0; // 布局 Y/Z 负起点 → 网格整体平移（全非负起点时 y=0、z=1）
  const atL = (lx, ly, lz) => (lx + gXOff >= 0 && lx + gXOff < gsx
    && ly + gYOff >= 0 && ly + gYOff < gsy && lz + gGeo.zOffset >= 0 && lz + gGeo.zOffset < gsz)
    ? palette[grid.data[((ly + gYOff) * gsz + (lz + gGeo.zOffset)) * gsx + (lx + gXOff)]] : null;
  let badFacing = 0;
  const facingMsgs = [];
  for (let x = 0; x < gsx; x++) {
    for (let y = 0; y < gsy; y++) {
      for (let z = 0; z < gsz; z++) {
        const state = palette[grid.data[(y * gsz + z) * gsx + x]];
        if (!state || !state.startsWith('minecraft:repeater')) continue;
        const fm = state.match(/facing=(east|west|south|north)/);
        if (!fm) { badFacing++; facingMsgs.push(`(${x},${y},${z}) 缺 facing`); continue; }
        if (fm[1] !== 'west') {
          badFacing++;
          if (facingMsgs.length < 5) facingMsgs.push(`(${x},${y},${z}) facing=${fm[1]} 应为 west（主链）`);
          continue;
        }
        if (x === 0) continue; // 链头：输入侧留空（触发区由用户手动放置）
        const [dx, dy, dz] = repDir[fm[1]];
        const inX = x + dx, inY = y + dy, inZ = z + dz;
        const inS = (inX >= 0 && inX < gsx && inY >= 0 && inY < gsy && inZ >= 0 && inZ < gsz)
          ? palette[grid.data[(inY * gsz + inZ) * gsx + inX]] : null;
        if (!isConductor(inS)) {
          badFacing++;
          if (facingMsgs.length < 5) facingMsgs.push(`(${x},${y},${z}) ${fm[1]} 输入侧=${inS || '越界'}`);
        }
      }
    }
  }
  check(badFacing === 0, `${badFacing} 个中继器朝向/输入侧异常：${facingMsgs.join('；')}`);

  // 触发区已按用户要求从产物移除（总线/tap/启动开关由用户手动放置）：
  //   1) 全网格不得出现任何按钮/拉杆/压力板
  //   2) 每条链的链头必须是 X=0 的中继器（输入侧留空待用户接粉）
  let switchCount = 0;
  for (const state of palette) {
    if (/button|lever|pressure_plate/.test(state) && !state.startsWith('minecraft:note_block')) switchCount++;
  }
  check(switchCount === 0, `触发区已移除：产物中不应有启动开关，实际 ${switchCount} 个`);
  const heads = result.chains.filter(c => !c.isRefLane).map(c => atL(0, c.yb + 1, c.zc));
  check(heads.length > 0 && heads.every(s => s && s.startsWith('minecraft:repeater')),
    `链头应为 X=0 的中继器（输入侧留空待手动接粉），实际 ${heads.map(s => s || '空').join('、')}`);

  if (errors.length) {
    console.log(`FAIL ${label}:`);
    errors.forEach(e => console.log('   ✖ ' + e));
    return false;
  }
  console.log(`PASS ${label}: X=${size.x} Y=${size.y} Z=${size.z} blocks=${totalBlocks} palette=${palette.length} `
    + `chains=${result.chains.length} notesPlaced=${result.stats.notesPlaced} discarded=${result.stats.notesDiscarded}`);
  return true;
}

// 音高映射：note = key − 33（NBS Studio 官方红石导出公式），33 个锚点全覆盖
// key 33=F#3→0、45=F#4→12、57=F#5→24；越界 → -1（不可放置）
for (let k = 33; k <= 57; k++) {
  if (noteFromKey(k) !== k - 33) {
    console.log(`FAIL 音高映射 key=${k} → ${noteFromKey(k)} ≠ ${k - 33}`);
    ok = false;
    break;
  }
}
if (noteFromKey(57) === 24 && noteFromKey(33) === 0 && noteFromKey(45) === 12) {
  console.log('PASS 音高映射：key 33→note 0（F#3）、45→note 12（F#4）、57→note 24（F#5），33 锚点全对');
}
if (noteFromKey(32) !== -1 || noteFromKey(58) !== -1) {
  console.log(`FAIL 音高越界：key 32 → ${noteFromKey(32)}、key 58 → ${noteFromKey(58)}（应均为 -1）`);
  ok = false;
} else {
  console.log('PASS 音高越界：key 32 / 58 → -1（不可放置）');
}

// ---------- 运行 ----------
const INSTRUMENT_NAMES = [
  'harp', 'bass', 'basedrum', 'snare', 'hat', 'guitar', 'flute', 'bell',
  'chime', 'xylophone', 'iron_xylophone', 'cow_bell', 'didgeridoo',
  'bit', 'banjo', 'pling',
];

let ok = true;
try {
  const demo1 = runE2E('demo_song.nbs');
  ok = verifyE2E('Demo1 demo_song', demo1) && ok;
  // Demo1 已知统计断言
  const { song, result } = demo1;
  if (song.songLayers !== 27 || song.songLength !== 287) { console.log('FAIL Demo1 基础统计'); ok = false; }
  else console.log('PASS Demo1 解析统计: 27层 287tick');
  if (result.stats.notesPlaced !== 76) { console.log(`FAIL Demo1 音符放置 ${result.stats.notesPlaced} ≠ 76`); ok = false; }
  else console.log('PASS Demo1 音符全部放置: 76');
} catch (e) {
  console.log('FAIL Demo1 异常:', e.message);
  ok = false;
}

try {
  const demo2 = runE2E('canon in d major Loop.nbs');
  ok = verifyE2E('Demo2 canon', demo2) && ok;
  const { song, result } = demo2;
  if (song.songLayers !== 72 || song.songLength !== 831) { console.log('FAIL Demo2 基础统计'); ok = false; }
  if (result.stats.notesPlaced !== 2225) { console.log(`FAIL Demo2 音符放置 ${result.stats.notesPlaced} ≠ 2225`); ok = false; }
  else console.log('PASS Demo2 音符全部放置: 2225');
} catch (e) {
  console.log('FAIL Demo2 异常:', e.message);
  ok = false;
}

try {
  const v0 = runE2E('old_demo_song.nbs');
  ok = verifyE2E('v0 旧格式', v0) && ok;
} catch (e) {
  console.log('FAIL v0 异常:', e.message);
  ok = false;
}

// ---------- M3：多起点布局（多 Y 起点，触发区已移除） ----------
try {
  // 卡农 11 链，起点沿 Z 单行但部分链抬升到不同 Y
  const starts = [];
  for (let i = 0; i < 11; i++) starts.push({ dz: i * 3, dy: i % 3 === 1 ? 5 : (i % 3 === 2 ? 9 : 0) });
  const multi = runE2E('canon in d major Loop.nbs', { groupStarts: starts });
  ok = verifyE2E('M3 多Y起点布局（卡农）', multi) && ok;
  // 触发区（总线/tap/开关）已按用户要求从产物移除：各链头必须是 X=0 的中继器（输入侧留空待手动接粉）
  const { result } = multi;
  const paletteM3 = multi.palette;
  const gridM3 = result.grid;
  const gG = result.geometry;
  const gXOff = gG.xOffset || 0;
  const gYOff = gG.yOffset || 0; // 布局 Y 负起点 → 网格平移（全非负时 =0）
  const gZOff = gG.zOffset || 1;
  let badHead = 0;
  for (const c of result.chains) {
    const s = paletteM3[gridM3.data[((c.yb + 1 + gYOff) * gridM3.sz + (c.zc + gZOff)) * gridM3.sx + (0 + gXOff)]];
    if (!s || !s.startsWith('minecraft:repeater')) badHead++;
  }
  if (badHead > 0) { console.log(`FAIL M3 ${badHead} 条链头不是 X=0 中继器（触发区移除后链头即产物西边界）`); ok = false; }
  else console.log(`PASS M3 ${result.chains.length} 条链头均为 X=0 中继器（输入侧留空，用户手动接总线）`);
} catch (e) {
  console.log('FAIL M3 异常:', e.message);
  ok = false;
}

// ---------- M3b：负起点布局（车道起点支持负 Y/Z，网格整体平移保证非负） ----------
// zOffset = 1 − min(0,各链 zc)、yOffset = −min(0,各链 yb)：只在最小值确为负时平移，
//   全非负起点退化为旧值 1/0（产物与旧版一致，其余用例即回归保护）。
// 场景 A：轨道 0 {dz:-2,dy:-1} + 组 {dz:-5,dy:-2} → zOffset=6、yOffset=2
//   组链：zb 布局 0→网格 0、信号 1、z 网格 1；轨道 0：底座网格 1、信号 2、z 网格 4、顶层导轨网格 y=3
// 场景 B：轨道 0 dy=-2、组 dy=0 + snare（沙子音色底）→ 底座网格 y=2，托底雪块落在 y=1（负起点平移后仍有托底空间）
try {
  const nbsNeg = makeNbs({ tempoTps: 10, songLength: 4, noteSpecs: [
    { tick: 0, layer: 0, instrument: 3, key: 44 },   // snare=沙子音色底
    { tick: 2, layer: 0, instrument: 0, key: 46 },
  ]});
  const tmpNeg = 'synth_negstart.nbs';
  writeFileSync(path.join(__dirname, tmpNeg), nbsNeg);
  // --- 场景 A：两条链起点全负 ---
  const neg = runE2E(tmpNeg, {
    lane0: { dz: -2, dy: -1 },
    groups: [{ layers: [0] }],
    groupStarts: [{ dz: -5, dy: -2 }],
  });
  ok = verifyE2E('M3b-A 双负起点（lane0 dz=-2/dy=-1、组 dz=-5/dy=-2）', neg) && ok;
  const g = neg.result.geometry;
  const grid = neg.result.grid, pal = neg.palette;
  if (g.zOffset !== 6 || g.yOffset !== 2) { console.log(`FAIL M3b-A 偏移 zOffset=${g.zOffset} yOffset=${g.yOffset}（期望 6/2）`); ok = false; }
  else console.log('PASS M3b-A 偏移：zOffset=1−minZc=6、yOffset=−minYb=2（网格整体平移非负）');
  if (grid.sx !== 10 || grid.sy !== 4 || grid.sz !== 6) { console.log(`FAIL M3b-A 网格 ${grid.sx}×${grid.sy}×${grid.sz}（期望 10×4×6）`); ok = false; }
  else console.log('PASS M3b-A 网格 10×4×6（sy=maxYb+yOffset+3、sz=zMax+zOffset+2）');
  const cellN = (x, y, z) => pal[grid.data[(y * grid.sz + z) * grid.sx + x]];
  const headGroup = cellN(0, 1, 1), headRail = cellN(0, 2, 4);
  const noteA = cellN(1, 1, 1);
  if (!headGroup || !headGroup.startsWith('minecraft:repeater')) { console.log(`FAIL M3b-A 组链头 @网格(0,1,1)=${headGroup}`); ok = false; }
  if (!headRail || !headRail.startsWith('minecraft:repeater')) { console.log(`FAIL M3b-A 轨道0链头 @网格(0,2,4)=${headRail}`); ok = false; }
  if (!noteA || !noteA.startsWith('minecraft:note_block')) { console.log(`FAIL M3b-A 组音符盒 @网格(1,1,1)=${noteA}`); ok = false; }
  if (headGroup && headGroup.startsWith('minecraft:repeater') && headRail && headRail.startsWith('minecraft:repeater') && noteA && noteA.startsWith('minecraft:note_block'))
    console.log('PASS M3b-A 链头/音符盒均在平移后网格坐标（组 (0,1,1)/(1,1,1)、轨道 0 (0,2,4)）');
  // 轨道 0 顶层导轨：布局 yb+2=1 → 网格 y=3，布局 zc=-2 → 网格 z=4
  if (cellN(0, 3, 4) !== 'minecraft:snow_block') { console.log(`FAIL M3b-A 轨道0顶层导轨 @网格(0,3,4)=${cellN(0, 3, 4)}`); ok = false; }
  else console.log('PASS M3b-A 轨道 0 顶层导轨在平移后网格 (0,3,4)');
  // --- 场景 B：负 lane0 dy + 组 dy=0（沙子音色底在网格 y=2，托底空间保留） ---
  const negB = runE2E(tmpNeg, {
    lane0: { dz: -2, dy: -2 },
    groups: [{ layers: [0] }],
    groupStarts: [{ dz: -5, dy: 0 }],
  });
  ok = verifyE2E('M3b-B 负 lane0 dy=-2 + snare 托底', negB) && ok;
  const gB = negB.result.geometry, gridB = negB.result.grid, palB = negB.palette;
  if (gB.zOffset !== 6 || gB.yOffset !== 2) { console.log(`FAIL M3b-B 偏移 zOffset=${gB.zOffset} yOffset=${gB.yOffset}（期望 6/2）`); ok = false; }
  const cellB = (x, y, z) => palB[gridB.data[(y * gridB.sz + z) * gridB.sx + x]];
  const sandB = cellB(1, 2, 1), snowB = cellB(1, 1, 1), noteB = cellB(1, 3, 1);
  if (sandB !== 'minecraft:sand') { console.log(`FAIL M3b-B snare 音色底 @网格(1,2,1)=${sandB}`); ok = false; }
  if (snowB !== 'minecraft:snow_block') { console.log(`FAIL M3b-B 沙子托底雪块 @网格(1,1,1)=${snowB}`); ok = false; }
  if (!noteB || !noteB.startsWith('minecraft:note_block')) { console.log(`FAIL M3b-B 音符盒 @网格(1,3,1)=${noteB}`); ok = false; }
  if (sandB === 'minecraft:sand' && snowB === 'minecraft:snow_block' && noteB && noteB.startsWith('minecraft:note_block'))
    console.log('PASS M3b-B 负起点平移后托底空间保留：沙子 (1,2,1) 下补雪块 (1,1,1)、音符盒 (1,3,1)');
  // --- 场景 C：全非负退化（偏移回到旧值 1/0，产物与旧版一致） ---
  const negC = runE2E(tmpNeg, {
    lane0: { dz: 0, dy: 0 },
    groups: [{ layers: [0] }],
    groupStarts: [{ dz: 3, dy: 0 }],
  });
  const gC = negC.result.geometry;
  if (gC.zOffset !== 1 || gC.yOffset !== 0) { console.log(`FAIL M3b-C 全非负退化 zOffset=${gC.zOffset} yOffset=${gC.yOffset}（期望 1/0）`); ok = false; }
  else console.log('PASS M3b-C 全非负起点退化：zOffset=1、yOffset=0（产物与旧版一致）');
} catch (e) {
  console.log('FAIL M3b 异常:', e.stack || e.message);
  ok = false;
}

// ---------- M3：合成 NBS 文件测固定挡位 D=1 / D=8 扩展 ----------
function makeNbs({ version = 5, tempoTps = 20, layers = 1, songLength = 8, noteSpecs = [], timeSig = 4, customInstruments = null }) {
  // noteSpecs: [{tick, layer, instrument, key, velocity=100}]
  // customInstruments: [{name, soundFile, pitch, pressKey}]（默认空，NBS 自定义乐器 ID = defaultInstruments + idx）
  const out = [];
  const u8 = v => out.push(v & 0xFF);
  const u16 = v => { out.push(v & 0xFF, (v >> 8) & 0xFF); };
  const u32 = v => { out.push(v & 0xFF, (v >> 8) & 0xFF, (v >> 16) & 0xFF, (v >> 24) & 0xFF); };
  const i16 = v => u16(v & 0xFFFF);
  const str = s => {
    const enc = Buffer.from(s, 'latin1'); // Node 无 cp1252 编码名，测试字符串为 ASCII 等价
    u32(enc.length);
    for (const b of enc) u8(b);
  };
  u16(0);            // 新格式标记
  u8(version);       // version
  u8(16);            // default_instruments
  u16(songLength);   // song_length (v3+)
  u16(layers);       // song_layers
  str('synth'); str(''); str(''); str(''); // 4 字符串
  u16(Math.round(tempoTps * 100)); // tempo
  u8(0); u8(1); u8(timeSig);         // autosave, duration, timesig (默认 4/4；L5 用 3)
  u32(0); u32(0); u32(0); u32(0); u32(0); // 统计
  str('');           // origin
  u8(0); u8(0); u16(0); // loop 字段 (v4+)
  // notes：按 tick 分组
  const byTick = new Map();
  for (const n of noteSpecs) {
    if (!byTick.has(n.tick)) byTick.set(n.tick, []);
    byTick.get(n.tick).push(n);
  }
  const ticks = [...byTick.keys()].sort((a, b) => a - b);
  let prevTick = -1; // 增量基准 -1（首轮 delta = tick + 1）
  for (const t of ticks) {
    u16(t - prevTick);
    prevTick = t;
    const ns = byTick.get(t).sort((a, b) => a.layer - b.layer);
    let prevLayer = -1;
    for (const n of ns) {
      u16(n.layer - prevLayer);
      prevLayer = n.layer;
      u8(n.instrument); u8(n.key);
      u8(n.velocity !== undefined ? n.velocity : 100); u8(100); i16(0); // velocity, panning+100, pitch (v4+)
    }
    u16(0);
  }
  u16(0);
  // layers 元数据
  for (let i = 0; i < layers; i++) { str('L' + i); u8(0); u8(100); u8(100); }
  const ci = customInstruments || [];
  u8(ci.length); // custom instruments count
  for (const c of ci) { str(c.name); str(c.soundFile); u8(c.pitch); u8(c.pressKey ? 1 : 0); }
  return Buffer.from(out);
}

// 主链 1 档中继器：任何 tempo 均为 1 档（R=2×tempo 校正速度）
{
  const nbs = makeNbs({ tempoTps: 20, songLength: 8, noteSpecs: [
    { tick: 0, layer: 0, instrument: 0, key: 45 },
    { tick: 1, layer: 0, instrument: 1, key: 40 },
    { tick: 3, layer: 0, instrument: 0, key: 42 },
    { tick: 4, layer: 0, instrument: 0, key: 48 },
  ]});
  const tmpFile = 'synth_d1.nbs';
  writeFileSync(path.join(__dirname, tmpFile), nbs);
  try {
    const d1 = runE2E(tmpFile);
    ok = verifyE2E('M3 主链 1 档中继器（20tps）', d1) && ok;
    // tickCount = max(songLength=8, maxTick=4)+1 = 9；每段 2 格 → X = 18
    if (d1.result.geometry.xMax !== 18) { console.log(`FAIL M3 X 跨度 ${d1.result.geometry.xMax} ≠ 18`); ok = false; }
    else console.log('PASS M3 X 跨度 18（每段 2 格）');
    if (d1.result.stats.notesPlaced !== 4) { console.log(`FAIL M3 音符 ${d1.result.stats.notesPlaced} ≠ 4`); ok = false; }
    else console.log('PASS M3 音符全部放置');
    // 恒 1 档：任何 tempo 延迟均为 1（computeDelays 现返回 tick 数，延迟由 playbackPlan 承载），R = 2×tempo
    const plan20 = context.playbackPlan(20);
    if (!(plan20.delay === 1 && Math.abs(plan20.tickRate - 40) < 1e-9)) {
      console.log(`FAIL M3 playbackPlan(20) D=${plan20.delay} R=${plan20.tickRate}（期望 1/40）`); ok = false;
    } else console.log('PASS M3 playbackPlan(20) → D=1、R=40（R=2×tempo）');
  } catch (e) {
    console.log('FAIL M3 主链1档 异常:', e.message);
    ok = false;
  }
}

// 无扩展格：主链恒 1 档中继器，任何 tempo 每段恒 2 格（原「d=8 扩展格」用例已废弃——扩展逻辑保留于代码但不再触发）
{
  const nbs = makeNbs({ tempoTps: 2.5, songLength: 4, noteSpecs: [
    { tick: 0, layer: 0, instrument: 1, key: 40 },
    { tick: 2, layer: 0, instrument: 1, key: 42 },
  ]});
  const tmpFile = 'synth_lowtempo.nbs';
  writeFileSync(path.join(__dirname, tmpFile), nbs);
  try {
    const ext = runE2E(tmpFile);
    ok = verifyE2E('M3 慢 tempo 恒 1 档（2.5tps）', ext) && ok;
    // tickCount = max(songLength=4, maxTick=2)+1 = 5；每段 2 格 → X = 10
    if (ext.result.geometry.xMax !== 10) { console.log(`FAIL M3 慢tempo X 跨度 ${ext.result.geometry.xMax} ≠ 10（恒 1 档应无扩展格）`); ok = false; }
    else console.log('PASS M3 慢 tempo 每段 2 格、无扩展格（X 跨度 10）');
    const plan25 = context.playbackPlan(2.5);
    if (!(plan25.delay === 1 && Math.abs(plan25.tickRate - 5) < 1e-9)) {
      console.log(`FAIL M3 playbackPlan(2.5) D=${plan25.delay} R=${plan25.tickRate}（期望 1/5）`); ok = false;
    } else console.log('PASS M3 playbackPlan(2.5) → D=1、R=5（慢速靠 /tick rate 5，非扩展格）');
  } catch (e) {
    console.log('FAIL M3 慢tempo 异常:', e.message);
    ok = false;
  }
}

// 重复音轨 = 双倍音量：同一音轨在一车道出现两次 → 同 tick 音符放两个位（主位 + 第2位）齐响
{
  const nbs = makeNbs({ tempoTps: 10, songLength: 4, noteSpecs: [
    { tick: 0, layer: 0, instrument: 0, key: 45 },
    { tick: 2, layer: 0, instrument: 1, key: 48 },
  ]});
  const tmpFile = 'synth_dup.nbs';
  writeFileSync(path.join(__dirname, tmpFile), nbs);
  try {
    const dup = runE2E(tmpFile, { groups: [{ layers: [0, 0] }] });
    ok = verifyE2E('M3 重复音轨（双倍音量）', dup) && ok;
    // 2 个音符 × 2 个位（主位 zc + 第2位 zc+1）= 4 个音符盒
    if (dup.result.stats.notesPlaced !== 4) { console.log(`FAIL M3 重复音轨放置 ${dup.result.stats.notesPlaced} ≠ 4`); ok = false; }
    else console.log('PASS M3 重复音轨：2 音符 × 2 位 = 4 个音符盒（双倍音量）');
    if (dup.result.stats.noteBlocks !== 4) { console.log(`FAIL M3 重复音轨音符盒 ${dup.result.stats.noteBlocks} ≠ 4`); ok = false; }
    else console.log('PASS M3 重复音轨音符盒数 4');
  } catch (e) {
    console.log('FAIL M3 重复音轨异常:', e.message);
    ok = false;
  }
}

// bit 乐器（instrument 13）：音色底为绿宝石块（emerald_block，已恢复）
{
  const nbs = makeNbs({ tempoTps: 10, songLength: 4, noteSpecs: [
    { tick: 0, layer: 0, instrument: 13, key: 50 },
    { tick: 2, layer: 0, instrument: 13, key: 52 },
  ]});
  const tmpFile = 'synth_bit.nbs';
  writeFileSync(path.join(__dirname, tmpFile), nbs);
  try {
    const bit = runE2E(tmpFile);
    ok = verifyE2E('M3 bit 音色底为绿宝石块', bit) && ok;
    // bit 音符盒下方底座必须全为绿宝石块（bit 是唯一乐器）
    const grid = bit.result.grid, pal = bit.palette;
    let emeraldBase = 0, nonEmeraldBase = 0;
    for (let x = 0; x < grid.sx; x++) for (let y = 1; y < grid.sy; y++) for (let z = 0; z < grid.sz; z++) {
      const s = pal[grid.data[(y * grid.sz + z) * grid.sx + x]];
      if (s && s.startsWith('minecraft:note_block')) {
        const below = pal[grid.data[((y - 1) * grid.sz + z) * grid.sx + x]];
        if (below === 'minecraft:emerald_block') emeraldBase++;
        else nonEmeraldBase++;
      }
    }
    if (emeraldBase !== 2 || nonEmeraldBase !== 0) { console.log(`FAIL M3 bit 底座绿宝石 ${emeraldBase}/2，非绿宝石 ${nonEmeraldBase}`); ok = false; }
    else console.log('PASS M3 bit 音符盒下方底座全为绿宝石块（2 个）');
  } catch (e) {
    console.log('FAIL M3 bit 异常:', e.message);
    ok = false;
  }
}

// snare 防掉落托底：音色底为沙子（重力方块）→ 正下方自动补雪块托住
{
  const nbs = makeNbs({ tempoTps: 10, songLength: 4, noteSpecs: [
    { tick: 0, layer: 0, instrument: 3, key: 44 },
    { tick: 2, layer: 0, instrument: 3, key: 46 },
  ]});
  const tmpFile = 'synth_snare.nbs';
  writeFileSync(path.join(__dirname, tmpFile), nbs);
  try {
    const sn = runE2E(tmpFile, { groupStarts: [{ dz: 0, dy: 2 }] }); // 抬升 dy=2 → 底座 y=2，有托底空间
    ok = verifyE2E('M3 snare 沙子托底', sn) && ok;
    const grid = sn.result.grid, pal = sn.palette;
    let sandOnSnow = 0, sandFloating = 0;
    for (let x = 0; x < grid.sx; x++) for (let y = 1; y < grid.sy; y++) for (let z = 0; z < grid.sz; z++) {
      const s = pal[grid.data[(y * grid.sz + z) * grid.sx + x]];
      if (s !== 'minecraft:sand') continue;
      const below = pal[grid.data[((y - 1) * grid.sz + z) * grid.sx + x]];
      if (below === 'minecraft:snow_block') sandOnSnow++;
      else sandFloating++;
    }
    if (sandOnSnow !== 2 || sandFloating !== 0) {
      console.log(`FAIL M3 snare 托底：沙子 ${sandOnSnow}/2 个下方为雪块，悬空 ${sandFloating}`); ok = false;
    } else console.log('PASS M3 snare 音色底沙子正下方全为雪块托底（2 个）');
  } catch (e) {
    console.log('FAIL M3 snare 异常:', e.message);
    ok = false;
  }
}

// 音高越界（key<33 / >57）：该音跳过、主位红石粉代位保通路、计数进 notesDiscarded
{
  const nbs = makeNbs({ tempoTps: 10, songLength: 6, noteSpecs: [
    { tick: 0, layer: 0, instrument: 0, key: 30 }, // < 33 → 跳过（红石粉代位）
    { tick: 2, layer: 0, instrument: 0, key: 59 }, // > 57 → 跳过（红石粉代位）
    { tick: 4, layer: 0, instrument: 0, key: 45 }, // 范围内 → 正常放置
  ]});
  const tmpFile = 'synth_oob.nbs';
  writeFileSync(path.join(__dirname, tmpFile), nbs);
  try {
    const oob = runE2E(tmpFile);
    ok = verifyE2E('M3 音高越界（key 30/59/45）', oob) && ok;
    if (oob.result.stats.notesPlaced !== 1) { console.log(`FAIL M3 越界 notesPlaced ${oob.result.stats.notesPlaced} ≠ 1`); ok = false; }
    else console.log('PASS M3 越界：仅 key 45 放置（1 个音符盒）');
    if (oob.result.stats.notesDiscarded !== 2) { console.log(`FAIL M3 越界 notesDiscarded ${oob.result.stats.notesDiscarded} ≠ 2`); ok = false; }
    else console.log('PASS M3 越界：key 30/59 各计 1 次丢弃');
    if (oob.result.stats.discardedDetails.filter(d => d.includes('音域')).length !== 2) {
      console.log(`FAIL M3 越界明细 ${JSON.stringify(oob.result.stats.discardedDetails)}`); ok = false;
    } else console.log('PASS M3 越界明细含音域原因 ×2');
    // 被跳过的 2 个 tick 主位（tick 0 → X=1、tick 2 → X=5）必须是红石粉（导电路径未断）
    const { grid, palette } = { grid: oob.result.grid, palette: oob.palette };
    const g = oob.result.geometry;
    const gXOff = g.xOffset || 0; // 触发区移除后 xOffset 恒 0
    const gYOff = g.yOffset || 0; // 布局 Y 负起点 → 网格平移（全非负时 =0）
    const atL = (lx, y, lz) => (lx + gXOff >= 0 && lx + gXOff < grid.sx
      && y + gYOff >= 0 && y + gYOff < grid.sy && lz + g.zOffset >= 0 && lz + g.zOffset < grid.sz)
      ? palette[grid.data[((y + gYOff) * grid.sz + (lz + g.zOffset)) * grid.sx + (lx + gXOff)]] : null;
    // 单链 yb=0 → ySig=1；zc=3（runE2E 默认起点 i*3+3，为轨道 0 让位）
    const w0 = atL(1, 1, 3), w2 = atL(5, 1, 3), w4 = atL(9, 1, 3);
    if (w0 !== 'minecraft:redstone_wire' || w2 !== 'minecraft:redstone_wire'
      || !(w4 && w4.startsWith('minecraft:note_block'))) {
      console.log(`FAIL M3 越界代位：tick0=${w0} tick2=${w2} tick4=${w4}`); ok = false;
    } else {
      const nm = String(w4).match(/note=(\d+)/);
      if (!nm || Number(nm[1]) !== 12) { console.log(`FAIL M3 key45 应为 note=12，实际 ${w4}`); ok = false; }
      else console.log('PASS M3 越界代位：跳过 tick 红石粉保通路，key 45 → note=12');
    }
  } catch (e) {
    console.log('FAIL M3 越界异常:', e.stack || e.message);
    ok = false;
  }
}

// Demo3：WFXLC.nbs — 简并建议 + 无冲突打包 + 端到端（tempo 8.52 → 挡位 2，/tick rate 17.04）
{
  try {
    const song = parseNBS(new Uint8Array(readFileSync(path.join(__dirname, 'WFXLC.nbs'))));
    const pool = [];
    song.layers.forEach((l, i) => { if (l.notes.size > 0) pool.push(i); });
    // 简并建议断言
    const sug = mergeSuggestions(song, pool);
    const piano = sug.find(s => s.text.includes('Piano 1'));
    const main = sug.find(s => s.text.includes('Main'));
    if (!piano || !piano.text.includes('合并为 2 条车道')) { console.log(`FAIL M3 简并建议 Piano 组: ${piano && piano.text}`); ok = false; }
    else console.log('PASS M3 简并建议：Piano 1 ×7 → 建议合并为 2 条车道');
    if (!main || !main.text.includes('#0/#1')) { console.log(`FAIL M3 简并建议 Main 组: ${main && main.text}`); ok = false; }
    else console.log('PASS M3 简并建议：Main/Main2 相似名归组（#0/#1 放同一车道）');
    // 车道冲突分析断言：Piano 全并一条 → 丢弃 102（>3 位被丢弃）
    const pianoAll = laneConflictStats(song, [2, 6, 7, 8, 9, 10, 11]);
    if (pianoAll.discarded !== 102) { console.log(`FAIL M3 Piano 全并丢弃 ${pianoAll.discarded} ≠ 102`); ok = false; }
    else console.log('PASS M3 车道冲突分析：Piano ×7 全并一条 → 丢弃 102');
    // 无冲突打包断言
    const packed = packLanesNoConflict(song, pool);
    let packDiscard = 0;
    for (const tr of packed) packDiscard += laneConflictStats(song, tr).discarded;
    if (packed.length !== 5 || packDiscard !== 0) { console.log(`FAIL M3 打包 ${packed.length} 车道 丢弃 ${packDiscard}（期望 5 车道 0 丢弃）`); ok = false; }
    else console.log('PASS M3 无冲突打包：15 音轨 → 5 车道 0 丢弃');
    // 名称重复优先（用户要求）：Main 相似名组聚同车道、Piano 1 组尽量聚拢（超容量才分 2 车道）
    const pianoIdx = pool.filter(i => (song.layers[i].name || '').toLowerCase().includes('piano'));
    const pianoLanes = new Set();
    packed.forEach((tr, li) => { if (tr.some(i => pianoIdx.includes(i))) pianoLanes.add(li); });
    if (packed.some(tr => tr.includes(0) && tr.includes(1)) && pianoLanes.size === 2)
      console.log('PASS M3 打包名称重复优先：Main/Main2 聚同车道、Piano 1 ×7 分 2 车道');
    else { console.log(`FAIL M3 打包名称聚集：Main 同车道=${packed.some(tr => tr.includes(0) && tr.includes(1))} Piano 车道数=${pianoLanes.size}`); ok = false; }
    // 端到端：用打包方案生成并验证（0 丢弃、1126 音符全放置）
    const r = runE2E('WFXLC.nbs', { groups: packed.map(t => ({ layers: t })) });
    ok = verifyE2E('M3 Demo3 WFXLC（打包方案）', r) && ok;
    if (r.result.stats.notesDiscarded !== 0) { console.log(`FAIL M3 WFXLC 丢弃 ${r.result.stats.notesDiscarded} ≠ 0`); ok = false; }
    else console.log('PASS M3 WFXLC 生成 0 丢弃');
    if (r.result.stats.notesPlaced !== 1126) { console.log(`FAIL M3 WFXLC 放置 ${r.result.stats.notesPlaced} ≠ 1126`); ok = false; }
    else console.log('PASS M3 WFXLC 全部 1126 音符放置');
  } catch (e) {
    console.log('FAIL M3 WFXLC 异常:', e.message);
    ok = false;
  }
}

// ---------- M4：目标 Litematica 版本矩阵（10 个目标各生成一次 → 完整解析 + 内容一致性） ----------
{
  // 合成小歌：固定 tickCount=9、延迟恒定，跨目标内容完全可比
  const nbs = makeNbs({ tempoTps: 20, songLength: 8, noteSpecs: [
    { tick: 0, layer: 0, instrument: 0, key: 45 },
    { tick: 1, layer: 0, instrument: 1, key: 40 },
    { tick: 3, layer: 0, instrument: 0, key: 42 },
    { tick: 4, layer: 0, instrument: 0, key: 48 },
  ]});
  const tmpFile = 'synth_targets.nbs';
  writeFileSync(path.join(__dirname, tmpFile), nbs);
  try {
    const perTarget = [];
    for (const t of TARGET_VERSIONS) {
      const r = runE2E(tmpFile, { targetMc: t.mc });
      if (!verifyE2E(`M4 目标 ${t.mc}（DV ${t.dataVersion}）`, r, { expectedDataVersion: t.dataVersion })) ok = false;
      perTarget.push({ t, r });
    }
    // 内容一致性：10 个目标的 NBT 字节流，仅 MinecraftDataVersion 的 i32 值字节
    // （偏移 26..29：根头 0A+空名 3B + 条目头 0x03 + 名字 22B = 26）允许不同，
    // 其余字节必须逐位一致（nowMs=0n 保证 TimeCreated/TimeModified 恒定）
    const base = perTarget[0];
    for (let i = 1; i < perTarget.length; i++) {
      const a = base.r.nbtBytes, b = perTarget[i].r.nbtBytes;
      const same = a.length === b.length
        && Buffer.compare(Buffer.from(a.subarray(0, 26)), Buffer.from(b.subarray(0, 26))) === 0
        && Buffer.compare(Buffer.from(a.subarray(30)), Buffer.from(b.subarray(30))) === 0;
      if (!same) { console.log(`FAIL M4 目标 ${perTarget[i].t.mc} 与 ${base.t.mc} 的 NBT 内容不一致（应仅 DataVersion 4 字节不同）`); ok = false; }
    }
    if (ok) console.log('PASS M4 10 目标矩阵：各目标 DataVersion 正确、结构与方块内容逐位一致（仅版本头 4 字节不同）');
    // 默认目标回退：未知 mc 字符串应回退 1.21.11
    const fb = targetEntry('nonexistent-mc');
    if (!fb || fb.mc !== DEFAULT_TARGET_MC) { console.log(`FAIL M4 未知目标回退：${fb && fb.mc}`); ok = false; }
    else console.log('PASS M4 未知目标回退默认 1.21.11');
  } catch (e) {
    console.log('FAIL M4 异常:', e.message);
    ok = false;
  }
}

// ---------- V：产物自检（verifyLitematic 全量比对 + 性能 + 三种破坏用例） ----------
try {
  const { verifyLitematic } = context.window.__NBS2SCHEMATIC;
  const vDemo = runE2E('demo_song.nbs');
  const opts = () => ({
    grid: vDemo.result.grid, palette: vDemo.palette, size: vDemo.size,
    totalBlocks: vDemo.totalBlocks, dataVersion: vDemo.target.dataVersion, packed: vDemo.packed,
  });
  const t0 = performance.now();
  const v1 = verifyLitematic(vDemo.nbtBytes, opts());
  const ms = performance.now() - t0;
  if (!v1.ok) { console.log(`FAIL V 自检未通过：${v1.message}`); ok = false; }
  else if (ms >= 200) { console.log(`FAIL V 自检耗时 ${ms.toFixed(1)}ms ≥ 200ms`); ok = false; }
  else console.log(`PASS V 自检 ok:true（demo_song，全量逐格比对，${ms.toFixed(1)}ms < 200ms）`);
  // 破坏1：篡改 DataVersion 头（固定偏移 26..29 的 i32）→ 版本断言失败
  const bad1 = vDemo.nbtBytes.slice();
  new DataView(bad1.buffer, bad1.byteOffset, bad1.byteLength).setInt32(26, 1, false);
  const v1b = verifyLitematic(bad1, opts());
  if (v1b.ok || !/DataVersion/.test(v1b.message)) { console.log(`FAIL V 破坏1（DV 篡改）未捕获：${JSON.stringify(v1b)}`); ok = false; }
  else console.log(`PASS V 破坏1：DV 篡改被捕获（${v1b.message}）`);
  // 破坏2：截断字节流 → NBT 解码失败
  const bad2 = vDemo.nbtBytes.slice(0, Math.floor(vDemo.nbtBytes.length * 0.6));
  const v2b = verifyLitematic(bad2, opts());
  if (v2b.ok || !/解码失败/.test(v2b.message)) { console.log(`FAIL V 破坏2（截断）未捕获：${JSON.stringify(v2b)}`); ok = false; }
  else console.log(`PASS V 破坏2：截断流解码失败被捕获（${v2b.message.slice(0, 60)}…）`);
  // 破坏3：网格与文件不一致 → 报出首个不一致坐标
  const saved = vDemo.result.grid.data[5];
  vDemo.result.grid.data[5] = saved === 0 ? 1 : 0;
  const v3b = verifyLitematic(vDemo.nbtBytes, opts());
  vDemo.result.grid.data[5] = saved;
  if (v3b.ok || !/坐标 \(5,0,0\)/.test(v3b.message)) { console.log(`FAIL V 破坏3（方块不一致）未报坐标：${JSON.stringify(v3b)}`); ok = false; }
  else console.log(`PASS V 破坏3：方块不一致报出坐标（${v3b.message}）`);
} catch (e) {
  console.log('FAIL V 异常:', e.message);
  ok = false;
}

// ---------- D1：错误期诊断（截断文件 → 字节偏移 + partial 统计 + 诊断 JSON 渲染） ----------
try {
  const full = new Uint8Array(readFileSync(path.join(__dirname, 'demo_song.nbs')));
  const cut = full.subarray(0, Math.floor(full.length * 0.6));
  let thrown = null;
  try { parseNBS(cut); } catch (e) { thrown = e; }
  if (!thrown || thrown.name !== 'ParseError') { console.log('FAIL D1 截断文件未抛 ParseError'); ok = false; }
  else if (typeof thrown.offset !== 'number' || thrown.offset < 0 || thrown.offset >= cut.length) {
    console.log(`FAIL D1 错误字节偏移缺失/越界（offset=${thrown.offset}）`); ok = false;
  } else if (!thrown.partial || thrown.partial.layers !== 27 || thrown.partial.notes >= 76
    || thrown.partial.bytesTotal !== cut.length) {
    console.log(`FAIL D1 partial 统计缺失或错误（${JSON.stringify(thrown.partial)}）`); ok = false;
  } else {
    console.log(`PASS D1 截断文件 ParseError 带 offset=${thrown.offset}/${cut.length}、partial=${JSON.stringify(thrown.partial)}`);
    // showError 扩签：错误框追加偏移/partial 文本 + 诊断 JSON 容器
    context.showError(thrown.message, thrown);
    const errText = elements.get('errors').textContent;
    const diagBox = elements.get('error-diag');
    if (!errText.includes(`字节偏移 ${thrown.offset}/${cut.length}`)) {
      console.log(`FAIL D1 错误框未含偏移文本（"${errText}"）`); ok = false;
    } else if (!errText.includes('已解析部分')) {
      console.log('FAIL D1 错误框未含 partial 摘要'); ok = false;
    } else if (typeof diagBox.innerHTML !== 'string' || diagBox.innerHTML === undefined) {
      console.log('FAIL D1 诊断容器不可访问'); ok = false;
    } else {
      console.log(`PASS D1 showError 渲染偏移+partial 摘要（诊断容器就绪）`);
    }
    context.clearError();
    if (elements.get('errors').textContent !== '' || elements.get('error-diag').innerHTML !== '') {
      console.log('FAIL D1 clearError 未清空错误框/诊断容器'); ok = false;
    } else {
      console.log('PASS D1 clearError 清空错误框与诊断容器');
    }
  }
} catch (e) {
  console.log('FAIL D1 异常:', e.message);
  ok = false;
}

// 默认轨道 0：顶层雪块导轨 + 每 32 格赭黄蛙灯（命令方块预留）
{
  // 40 tick → xMax=80 → 蛙灯落在 X=32,64（共 2 个）
  const nbs = makeNbs({ tempoTps: 10, songLength: 40, noteSpecs: [
    { tick: 0, layer: 0, instrument: 0, key: 45 },
    { tick: 10, layer: 0, instrument: 1, key: 47 },
  ]});
  const tmpFile = 'synth_lane0.nbs';
  writeFileSync(path.join(__dirname, tmpFile), nbs);
  try {
    // 音轨车道在 dz=3（syncLaneStarts 默认 +3），轨道 0 在 dz=0 → 不重叠
    const r = runE2E(tmpFile, { lane0: { dz: 0, dy: 0 } });
    ok = verifyE2E('默认轨道 0（雪块导轨 + 每 32 格蛙灯）', r) && ok;
    const { result } = r;
    const grid = result.grid, palette = r.palette;
    const g = result.geometry;
    const dr = g.defaultRail;
    if (!dr || dr.zc !== 0 || dr.yb !== 0) { console.log(`FAIL 轨道0 geometry.defaultRail=${JSON.stringify(dr)}`); ok = false; }
    else console.log(`PASS 轨道0 几何：zc=${dr.zc} yb=${dr.yb}（顶层导轨 y=${dr.yb + 2}）`);
    // 扫描顶层导轨层 y=yb+2：x=0..xMax-1 应全为雪块，除 X=32,64 为赭黄蛙灯
    const yRail = dr.yb + 2 + (g.yOffset || 0), zc = dr.zc + g.zOffset, gXOff = g.xOffset || 0;
    let snow = 0, frog = 0, other = 0; const frogX = [];
    for (let x = 0; x < g.xMax; x++) {
      const s = palette[grid.data[(yRail * grid.sz + zc) * grid.sx + (x + gXOff)]];
      if (s === 'minecraft:snow_block') snow++;
      else if (s === 'minecraft:ochre_froglight') { frog++; frogX.push(x); }
      else other++;
    }
    if (frog !== 2 || frogX.join(',') !== '32,64' || other !== 0) {
      console.log(`FAIL 轨道0 顶层：蛙灯 ${frog} 个 @${frogX.join(',')}，其他 ${other}，雪块 ${snow}（期望蛙灯 2 个 @32,64）`); ok = false;
    } else {
      console.log(`PASS 轨道0 顶层每 32 格 1 蛙灯（X=${frogX.join(',')}），其余 ${snow} 格雪块、无杂块`);
    }
    // 顶层导轨下方（y=yb+1，轨道 0 信号层）必须是导体（中继器/红石粉），证明轨道 0 是真实链
    let conductor = 0;
    for (let x = 0; x < g.xMax; x += 4) {
      const s = palette[grid.data[((dr.yb + 1) * grid.sz + zc) * grid.sx + (x + gXOff)]];
      if (s && (s.startsWith('minecraft:repeater') || s.startsWith('minecraft:redstone_wire'))) conductor++;
    }
    if (conductor === 0) { console.log('FAIL 轨道0 信号层无导体（应为真实中继器链）'); ok = false; }
    else console.log(`PASS 轨道0 信号层含 ${conductor} 个导体格（真实中继器链）`);
    // 无音轨车道（lanes=[]）也可生成：仅轨道 0 链（触发区由用户手动放置）
    const rEmpty = runE2E(tmpFile, { groups: [], lane0: { dz: 0, dy: 0 } });
    if (rEmpty.result.chains.length !== 1 || rEmpty.result.stats.noteBlocks !== 0) {
      console.log(`FAIL 空车道池生成：chains=${rEmpty.result.chains.length} noteBlocks=${rEmpty.result.stats.noteBlocks}（期望 1 链 0 音符盒）`); ok = false;
    } else console.log('PASS 空车道池可生成（仅轨道 0 链，0 音符盒）');
  } catch (e) {
    console.log('FAIL 默认轨道 0 异常:', e.message);
    ok = false;
  }
}

// ---------- SFX：节奏参考声道双类型（统一轨道 0 CB + nbs2sfx 数据包 zip，偏移构建时求解） ----------
// 混合场景（4 层，refLanes 未传 = 旧模式）：layer 0 单线式（锚定音轨车道盒）、layer 1 MIDI式静音（不进车道池）、
//   layer 2 MIDI式发声、layer 3 普通 —— 三层同组 [0,1,2]（1 车道 dz=3,dy=0）+ layer 3 单独组 [3]（dz=6）
{
  const { SFX_NAMESPACE, SFX_PARTICLE_CMD, SFX_CB_STATE, buildSfxPackMcmeta,
    buildSfxFunctions, buildZip, zipCrc32, buildSfxDatapackZip, sfxParticleCmd } = context.window.__NBS2SCHEMATIC;
  // tick 0/2/4 三层同刻（绑定+独立×2）、tick 6 仅 layer 0（绑定）
  const nbs = makeNbs({ tempoTps: 20, songLength: 8, layers: 4, noteSpecs: [
    { tick: 0, layer: 0, instrument: 0, key: 45 },
    { tick: 0, layer: 1, instrument: 1, key: 44 },
    { tick: 0, layer: 2, instrument: 2, key: 43 },
    { tick: 0, layer: 3, instrument: 3, key: 57 },
    { tick: 2, layer: 0, instrument: 0, key: 47 },
    { tick: 2, layer: 1, instrument: 1, key: 46 },
    { tick: 2, layer: 2, instrument: 2, key: 45 },
    { tick: 4, layer: 0, instrument: 0, key: 50 },
    { tick: 4, layer: 1, instrument: 1, key: 49 },
    { tick: 4, layer: 2, instrument: 2, key: 48 },
    { tick: 6, layer: 0, instrument: 0, key: 52 },
  ]});
  const tmpFile = 'synth_sfx.nbs';
  writeFileSync(path.join(__dirname, tmpFile), nbs);
  const ref = new Map([
    [0, { type: 'bound', sound: true }],       // 单线式（旧模式：锚定音轨车道盒）
    [1, { type: 'independent', sound: false }], // MIDI式静音：不进车道池、只贡献粒子时序
    [2, { type: 'independent', sound: true }],  // MIDI式发声：进车道池
  ]);
  // 期望行（布局：轨道 0 dz=0/dy=0；组1 dz=3/dy=0；组2 dz=6/dy=0；zOffset=1）：
  //   绑定行 = 音符盒坐标 − 轨道 0 CB 坐标（仅单线式层产）：本场景只有 layer 0 绑定 → 恒 P0→(0,1,3)
  //   独立行 = (0, 0, (clamp(note,0,24)−12)×step)，note=key−33：layer 1/2 逐音符（声部升序，layer 1 在前）
  const P0 = sfxParticleCmd(0, 1, 3);
  const I = k => sfxParticleCmd(0, 0, (Math.max(0, Math.min(24, k - 33)) - 12));
  try {
    // buildLayout：轨道 0 在 dz=0，tick t 段长 2 格 → CB 在 X=2t+1, Y=yb, 网格 Z=1
    const r = runE2E(tmpFile, {
      lane0: { dz: 0, dy: 0 }, refLayers: ref,
      groups: [{ layers: [0, 1, 2] }, { layers: [3] }],
      groupStarts: [{ dz: 3, dy: 0 }, { dz: 6, dy: 0 }],
    });
    ok = verifyE2E('SFX 双类型参考声道（CB+TE 逐 tick）', r) && ok;
    const { result } = r;
    const grid = result.grid, palette = r.palette;
    const g = result.geometry;
    const zcGrid = 0 + g.zOffset; // TE/网格坐标含 zOffset
    const expCbs = [{ x: 1, tick: 0 }, { x: 5, tick: 2 }, { x: 9, tick: 4 }, { x: 13, tick: 6 }];
    // 1) 网格中命令方块恰在期望位置、状态 facing=up（全部在轨道 0 主位底座）
    let cbCells = 0;
    for (let x = 0; x < grid.sx; x++) for (let y = 0; y < grid.sy; y++) for (let z = 0; z < grid.sz; z++) {
      const s = palette[grid.data[(y * grid.sz + z) * grid.sx + x]];
      if (s === SFX_CB_STATE) { cbCells++;
        const hit = expCbs.find(e => e.x === x);
        if (!hit || y !== 0 || z !== zcGrid) { console.log(`FAIL SFX 网格 CB 位置异常 @(${x},${y},${z})（应全在轨道 0 主位底座 yb 层）`); ok = false; }
      }
    }
    if (cbCells !== 4) { console.log(`FAIL SFX 网格 CB 数量 ${cbCells} ≠ 4`); ok = false; }
    else console.log('PASS SFX 网格 4 个命令方块 @X=1/5/9/13（统一轨道 0 主位底座，facing=up）');
    // 2) TE 列表：4 条，Command = function nbs2sfx:<tick>，坐标含 zOffset
    const tes = result.tileEntities;
    if (tes.length !== 4) { console.log(`FAIL SFX TE 数量 ${tes.length} ≠ 4`); ok = false; }
    else {
      let teOk = true;
      for (const e of expCbs) {
        const te = tes.find(t => t.x === e.x && t.y === 0 && t.z === zcGrid);
        const want = `function ${SFX_NAMESPACE}:${e.tick}`;
        if (!te || te.Command !== want || te.id !== 'minecraft:command_block' || te.auto !== false || te.state !== SFX_CB_STATE) {
          console.log(`FAIL SFX TE @X=${e.x}: ${JSON.stringify(te)}（期望 Command="${want}"）`); teOk = false;
        }
      }
      if (teOk) console.log(`PASS SFX TE 命令逐 tick 正确：function ${SFX_NAMESPACE}:0/2/4/6（auto=false，facing=up）`);
      else ok = false;
    }
    // 3) 声道去向：单线式发声（4 音）、MIDI式静音不发声（0 音）、MIDI式发声（3 音）、普通（1 音）→ 8
    if (result.stats.notesPlaced !== 8) { console.log(`FAIL SFX 音符放置 ${result.stats.notesPlaced} ≠ 8（静音MIDI式不应发声，单线式发声 4 音）`); ok = false; }
    else console.log('PASS SFX 音符放置 8（绑定 4 + 独立发声 3 + 普通 1；静音MIDI式 3 音不发声）');
    // 4) 统计拆分：绑定 4 行、独立 6 行、总 10；无丢弃、无空 tick 回退
    if (result.stats.sfxBoundNotes !== 4 || result.stats.sfxStandaloneNotes !== 6 || result.stats.sfxNotes !== 10) {
      console.log(`FAIL SFX 统计拆分 bound=${result.stats.sfxBoundNotes}/indep=${result.stats.sfxStandaloneNotes}/total=${result.stats.sfxNotes}（期望 4/6/10）`); ok = false;
    } else if (result.stats.sfxDiscarded !== 0 || result.stats.sfxEmptyTicks !== 0) {
      console.log(`FAIL SFX discarded=${result.stats.sfxDiscarded} emptyTicks=${result.stats.sfxEmptyTicks}（期望 0/0）`); ok = false;
    } else if (result.stats.commandBlocks !== 4) { console.log(`FAIL SFX commandBlocks ${result.stats.commandBlocks} ≠ 4`); ok = false; }
    else console.log('PASS SFX 统计：bound=4、indep=6、sfxNotes=10、commandBlocks=4、无丢弃无空 tick');
    // 5) sfxTickList：tick 升序、行序 = 绑定行在前（车道放置顺序 P0/P1/P2）+ 独立行在后（声部升序）
    const tl = result.sfxTickList;
    if (!Array.isArray(tl) || tl.length !== 4 || JSON.stringify(tl.map(e => e.tick)) !== JSON.stringify([0, 2, 4, 6])) {
      console.log(`FAIL SFX sfxTickList tick 序列 ${JSON.stringify(tl && tl.map(e => e.tick))}（期望 [0,2,4,6]）`); ok = false;
    } else {
      const exp = [
        [P0, I(44), I(43)],
        [P0, I(46), I(45)],
        [P0, I(49), I(48)],
        [P0],
      ];
      let linesOk = true;
      tl.forEach((e, i) => {
        if (JSON.stringify(e.lines) !== JSON.stringify(exp[i])) {
          console.log(`FAIL SFX tick ${e.tick} 行 ${JSON.stringify(e.lines)} ≠ ${JSON.stringify(exp[i])}`); linesOk = false;
        }
      });
      if (linesOk) console.log('PASS SFX sfxTickList 逐 tick 行内容：绑定行=音符盒偏移、独立行=音高偏移（行序 绑定→独立）');
      else ok = false;
    }
    // 6) 无参考回归：同一首歌不传 refLayers → 0 CB、0 TE、全部 11 音符发声（含原静音层）
    const rNoRef = runE2E(tmpFile, {
      lane0: { dz: 0, dy: 0 },
      groups: [{ layers: [0, 1, 2] }, { layers: [3] }],
      groupStarts: [{ dz: 3, dy: 0 }, { dz: 6, dy: 0 }],
    });
    if (rNoRef.result.stats.commandBlocks !== 0 || rNoRef.result.tileEntities.length !== 0
      || rNoRef.result.stats.notesPlaced !== 11) {
      console.log(`FAIL SFX 无参考回归：CB=${rNoRef.result.stats.commandBlocks} TE=${rNoRef.result.tileEntities.length} notes=${rNoRef.result.stats.notesPlaced}（期望 0/0/11）`); ok = false;
    } else console.log('PASS SFX 无参考回归：0 CB、0 TE、全部 11 音符发声');
    // 7) buildSfxFunctions 旧回退（不传 sfxTickList）：每参考音符一行、逐字 SFX_PARTICLE_CMD
    const song = r.song;
    const funcs = buildSfxFunctions(song, ref);
    if (funcs.length !== 4) { console.log(`FAIL SFX functions 回退 tick 数 ${funcs.length} ≠ 4`); ok = false; }
    else {
      const linesPer = funcs.map(f => f.lines.length).join(',');
      if (linesPer !== '3,3,3,1') { console.log(`FAIL SFX functions 回退行数 ${linesPer} ≠ 3,3,3,1`); ok = false; }
      else if (!funcs.every(f => f.lines.every(l => l === SFX_PARTICLE_CMD))) { console.log('FAIL SFX mcfunction 回退行应与参考命令逐字相等'); ok = false; }
      else console.log('PASS SFX functions 回退（无 sfxTickList）：行数 3,3,3,1，每行 = 参考命令逐字原文');
    }
    // 8) pack.mcmeta 两种写法
    const mcOld = JSON.parse(buildSfxPackMcmeta('1.19.4', 'test'));
    if (mcOld.pack.pack_format !== 13 || mcOld.pack.min_format !== undefined) {
      console.log(`FAIL SFX mcmeta 1.19.4: ${JSON.stringify(mcOld.pack)}`); ok = false;
    } else console.log('PASS SFX mcmeta 1.19.4 → pack_format:13（整数写法）');
    const mcNew = JSON.parse(buildSfxPackMcmeta('1.21.11', 'test'));
    if (mcNew.pack.pack_format !== undefined || String(mcNew.pack.min_format) !== '94.1' || String(mcNew.pack.max_format) !== '94.1') {
      console.log(`FAIL SFX mcmeta 1.21.11: ${JSON.stringify(mcNew.pack)}`); ok = false;
    } else console.log('PASS SFX mcmeta 1.21.11 → min_format/max_format:94.1（新写法）');
    // 9) zip 结构：EOCD 魔数、条目数、local/central 偏移、CRC、mcfunction 逐字内容（sfxTickList 版）
    const { bytes: zip, fileCount } = buildSfxDatapackZip(song, ref, '1.21.11', result.sfxTickList);
    if (fileCount !== 5) { console.log(`FAIL SFX zip 条目 ${fileCount} ≠ 5（1 mcmeta + 4 mcfunction）`); ok = false; }
    else console.log('PASS SFX zip 条目数 5');
    const dv = new DataView(zip.buffer, zip.byteOffset, zip.byteLength);
    // EOCD：从尾部找 0x06054b50（zip 魔数为小端字节序 50 4B 05 06 → 须按小端读 u32）
    let eocd = -1;
    for (let i = zip.length - 22; i >= 0; i--) {
      if (dv.getUint32(i, true) === 0x06054b50) { eocd = i; break; }
    }
    if (eocd < 0) { console.log('FAIL SFX zip 缺 EOCD 魔数'); ok = false; }
    else {
      // EOCD / local header 字段均为小端（PKZIP 规范）
      const totalEntries = dv.getUint16(eocd + 10, true);
      const centralSize = dv.getUint32(eocd + 12, true);
      const centralOff = dv.getUint32(eocd + 16, true);
      if (totalEntries !== 5) { console.log(`FAIL SFX EOCD 条目数 ${totalEntries} ≠ 5`); ok = false; }
      // EOCD 紧跟 central 目录之后：centralOff + centralSize 应恰好指向 EOCD 起点
      if (centralOff + centralSize !== eocd) { console.log(`FAIL SFX EOCD central 偏移/大小不衔接（${centralOff}+${centralSize} ≠ ${eocd}）`); ok = false; }
      // 逐 local header：签名 0x04034b50、CRC、名字、数据逐字比对
      let off = 0; let entriesOk = true; const found = new Map();
      for (let i = 0; i < 5; i++) {
        if (dv.getUint32(off, true) !== 0x04034b50) { console.log(`FAIL SFX local[i] 签名 @${off}`); entriesOk = false; break; }
        const crc = dv.getUint32(off + 14, true);
        const compSize = dv.getUint32(off + 18, true);
        const nameLen = dv.getUint16(off + 26, true);
        const name = new TextDecoder().decode(zip.subarray(off + 30, off + 30 + nameLen));
        const dataStart = off + 30 + nameLen;
        const dataCrc = zipCrc32(zip.subarray(dataStart, dataStart + compSize));
        if (dataCrc !== crc) { console.log(`FAIL SFX zip CRC 不匹配 ${name}（${dataCrc.toString(16)} ≠ ${crc.toString(16)}）`); entriesOk = false; }
        found.set(name, zip.slice(dataStart, dataStart + compSize));
        off = dataStart + compSize;
      }
      if (entriesOk && off === centralOff) console.log('PASS SFX zip 5 个 local header 签名/名字/CRC 全对、central 偏移衔接');
      else { console.log(`FAIL SFX zip 解析（off=${off} centralOff=${centralOff}）`); ok = false; }
      // mcfunction 内容逐字（sfxTickList 行：绑定行音符盒偏移、独立行音高偏移）
      const f0 = found.get('data/nbs2sfx/function/0.mcfunction');
      const f6 = found.get('data/nbs2sfx/function/6.mcfunction');
      if (!f0 || !f6) { console.log('FAIL SFX zip 缺 1.21.11 function 目录 mcfunction（应为 data/nbs2sfx/function/<tick>.mcfunction）'); ok = false; }
      else {
        const d0 = new TextDecoder().decode(f0);
        const d6 = new TextDecoder().decode(f6);
        if (d0 !== `${P0}\n${I(44)}\n${I(43)}\n`) { console.log(`FAIL SFX 0.mcfunction 内容（绑定 P0 + 独立 key44/key43）`); ok = false; }
        if (d6 !== `${P0}\n`) { console.log(`FAIL SFX 6.mcfunction 内容（仅绑定 P0）`); ok = false; }
        if (ok) console.log('PASS SFX mcfunction 文件逐字内容正确（1.21.11 → function/ 目录，偏移已计算）');
        // mcmeta 在 zip 内可解析
        const mm = new TextDecoder().decode(found.get('pack.mcmeta'));
        JSON.parse(mm);
      }
      // 旧版目标：1.19.4 → functions/ 目录
      const { bytes: zipOld } = buildSfxDatapackZip(song, ref, '1.19.4', result.sfxTickList);
      const txtOld = new TextDecoder().decode(zipOld);
      if (!txtOld.includes('functions/0.mcfunction') || txtOld.includes('function/0.mcfunction')) {
        console.log('FAIL SFX 1.19.4 zip 应使用 functions/ 目录名'); ok = false;
      } else console.log('PASS SFX 1.19.4 zip 使用 functions/ 目录名（1.21 改名前）');
    }
    // 10) 系统级校验：Windows PowerShell Expand-Archive / Linux unzip 真实解包
    const { bytes: zipSys } = buildSfxDatapackZip(song, ref, '1.21.11', result.sfxTickList);
    const tmpZip = path.join(__dirname, 'sfx_selftest.zip');
    const tmpDir = path.join(__dirname, 'sfx_selftest_out');
    try {
      writeFileSync(tmpZip, Buffer.from(zipSys));
      rmSync(tmpDir, { recursive: true, force: true });
      mkdirSync(tmpDir, { recursive: true });
      extractZipSys(tmpZip, tmpDir);
      const walk = d => readdirSync(d, { withFileTypes: true }).flatMap(e =>
        e.isDirectory() ? walk(path.join(d, e.name)) : [path.join(d, e.name)]);
      const files = walk(tmpDir).map(f => path.relative(tmpDir, f).replace(/\\/g, '/')).sort();
      // 参考声道 tick：layer 0/1/2 在 0/2/4（每 tick 3 行），layer 0 在 6（1 行）→ 4 个 mcfunction + pack.mcmeta
      const expectFiles = [
        'data/nbs2sfx/function/0.mcfunction', 'data/nbs2sfx/function/2.mcfunction',
        'data/nbs2sfx/function/4.mcfunction', 'data/nbs2sfx/function/6.mcfunction', 'pack.mcmeta',
      ].sort();
      if (files.length !== expectFiles.length || files.join('\n') !== expectFiles.join('\n')) {
        console.log(`FAIL SFX 系统解包文件清单不符（${files.length} 个）：${files.slice(0, 5).join(', ')}`); ok = false;
      } else {
        const c0 = readFileSync(path.join(tmpDir, 'data/nbs2sfx/function/0.mcfunction'), 'utf8');
        const c6 = readFileSync(path.join(tmpDir, 'data/nbs2sfx/function/6.mcfunction'), 'utf8');
        const mm = readFileSync(path.join(tmpDir, 'pack.mcmeta'), 'utf8');
        JSON.parse(mm);
        if (c0 !== `${P0}\n${I(44)}\n${I(43)}\n` || c6 !== `${P0}\n`) {
          console.log('FAIL SFX 系统解包内容不符'); ok = false;
        } else if (ok) console.log('PASS SFX zip 经系统 Expand-Archive 真实解包：5 文件齐全、内容逐字一致');
      }
    } catch (e) {
      console.log(`FAIL SFX 系统解包异常：${String(e.message).split('\n')[0]}`); ok = false;
    } finally {
      try { rmSync(tmpZip, { force: true }); rmSync(tmpDir, { recursive: true, force: true }); } catch {}
    }
    // 11) 纯单线式场景：粒子行只来自音符盒偏移（无独立行）；组 dy 抬升 → 绑定行 dy 含抬升量
    {
      const nbs2 = makeNbs({ tempoTps: 20, songLength: 8, layers: 1, noteSpecs: [
        { tick: 0, layer: 0, instrument: 0, key: 45 },
        { tick: 2, layer: 0, instrument: 0, key: 50 },
      ]});
      writeFileSync(path.join(__dirname, tmpFile), nbs2);
      const refB = new Map([[0, { type: 'bound', sound: true }]]);
      // 组 [0] 起点 dz=3, dy=1 → 绑定行偏移 = (0, (1+1)−0, 3−0) = (0, 2, 3)
      const rB = runE2E(tmpFile, {
        lane0: { dz: 0, dy: 0 }, refLayers: refB,
        groups: [{ layers: [0] }], groupStarts: [{ dz: 3, dy: 1 }],
      });
      const tlb = rB.result.sfxTickList;
      const PB = sfxParticleCmd(0, 2, 3);
      if (!Array.isArray(tlb) || tlb.length !== 2 || tlb[0].tick !== 0 || tlb[1].tick !== 2
        || JSON.stringify(tlb[0].lines) !== JSON.stringify([PB]) || JSON.stringify(tlb[1].lines) !== JSON.stringify([PB])) {
        console.log(`FAIL SFX 纯绑定场景 sfxTickList ${JSON.stringify(tlb)}（期望 tick 0/2 各 1 行 ${PB.slice(0, 40)}…）`); ok = false;
      } else if (rB.result.stats.sfxBoundNotes !== 2 || rB.result.stats.sfxStandaloneNotes !== 0
        || rB.result.stats.commandBlocks !== 2) {
        console.log(`FAIL SFX 纯绑定场景统计 bound=${rB.result.stats.sfxBoundNotes} indep=${rB.result.stats.sfxStandaloneNotes} CB=${rB.result.stats.commandBlocks}（期望 2/0/2）`); ok = false;
      } else if (rB.result.stats.notesPlaced !== 2) {
        console.log(`FAIL SFX 纯绑定场景 notesPlaced ${rB.result.stats.notesPlaced} ≠ 2`); ok = false;
      } else console.log('PASS SFX 纯绑定场景：dy 抬升(1)+1 层差=2、dz=3 全部按轨道设定求解（非常数）');
      // 12) 单线式未分配车道 → 空 tick 回退：CB/TE 移除、统计回退、明细警告
      {
        // groups 不含 layer 0 → boundRefLayers[0] 无车道；sfxEntries 仍有 tick 0/2
        const rE = runE2E(tmpFile, {
          lane0: { dz: 0, dy: 0 }, refLayers: refB,
          groups: [{ layers: [] }], groupStarts: [{ dz: 3, dy: 0 }],
        });
        const se = rE.result.stats;
        if (se.commandBlocks !== 0 || rE.result.tileEntities.length !== 0
          || se.sfxEmptyTicks !== 2 || se.sfxDiscarded !== 2
          || se.sfxNotes !== 0 || !Array.isArray(rE.result.sfxTickList) || rE.result.sfxTickList.length !== 0) {
          console.log(`FAIL SFX 空 tick 回退：CB=${se.commandBlocks} TE=${rE.result.tileEntities.length} empty=${se.sfxEmptyTicks} disc=${se.sfxDiscarded}（期望 0/0/2/2）`); ok = false;
        } else {
          let cbCount = 0;
          const gE = rE.result, palE = rE.palette;
          for (let x = 0; x < gE.grid.sx; x++) for (let y = 0; y < gE.grid.sy; y++) for (let z = 0; z < gE.grid.sz; z++)
            if (palE[gE.grid.data[(y * gE.grid.sz + z) * gE.grid.sx + x]] === SFX_CB_STATE) cbCount++;
          if (cbCount !== 0) { console.log(`FAIL SFX 空 tick 回退后网格仍含 CB ${cbCount} 个（底座应还原雪块）`); ok = false; }
          else if (!rE.result.stats.discardedDetails.some(d => d.includes('未分配车道'))) {
            console.log('FAIL SFX 空 tick 回退缺「未分配车道」警告明细'); ok = false;
          } else console.log('PASS SFX 单线式未分配车道 → 空 tick 回退（底座还原雪块、TE 移除、警告留痕）');
        }
      }
    }
  } catch (e) {
    console.log('FAIL SFX 异常:', e.stack || e.message);
    ok = false;
  }
}

// ---------- 参考车道池：纯虚拟（2026-09-07 虚拟化）——零物理结构 + 绑定粒子锚定虚拟槽位 ----------
// 布局：轨道 0 dz=0/dy=0；音轨车道 dz=3/dy=0；参考车道 dz=6/dy=1（全非负 → zOffset=1、yOffset=0，
//   尺寸只由真实链决定）
{
  const { SFX_NAMESPACE, SFX_CB_STATE, sfxParticleCmd, sfxParticleCmdFromParts,
    SFX_PARTICLE_FIELDS, sfxParticleCmdWithGroup, normSfxParams, normConnectParams,
    SFX_CONNECT_DEFAULTS, SFX_CONNECT_POINT_GAP, SFX_CONNECT_NEAR_DT, sfxConnectCmd, sfxChordPairs,
    sfxArcCmd, sfxArcLen, sfxConnectPacing,
    SFX_VANISH_DEFAULTS, sfxVanishCmd, normVanishParams, SFX_EXTRA_DEFAULT_CMD,
    sfxBarLen, sfxNormBackground } = context.window.__NBS2SCHEMATIC;
  // 单线式连接线（2026-09-07c「连接前后节奏」）：端点 = 车道虚拟主位（中间槽位），沿链 +X（每 NBS tick 2 格）。
  //   A/D/E2/H/H2 用 refLanes start {dz:6,dy:1} → mid=(0,2,6)；F 用 {dz:3,dy:0} → mid=(0,1,3)
  //   分 tick 生成按**游戏 tick**（模组任务每游戏 tick 跑一批、1 NBS tick = 2 游戏 tick）：
  //   cpt=⌈(N0+1)/(2Δt+1)⌉、P=(2Δt+1)·cpt → 笔尖 1 格/游戏 tick、与链同速（2026-09-25 用户实测 2× 修正）
  const boundConn = (my, mz, dt) => {
    const L = dt * 2;
    const n0 = Math.ceil(L / SFX_CONNECT_POINT_GAP);
    const cpt = Math.max(1, Math.ceil((n0 + 1) / (2 * dt + 1)));
    const P = (2 * dt + 1) * cpt;
    return sfxConnectCmd([0, my, mz], [L, 0, 0], L, P, cpt,
      SFX_CONNECT_DEFAULTS.m, SFX_CONNECT_DEFAULTS.alpha, SFX_CONNECT_DEFAULTS);
  };
  const BC_26 = boundConn(2, 6, 2);   // (0,2,6) 沿 X 4 格、Δt=2 → N0=40 cpt=9 P=45
  const BC_13 = boundConn(1, 3, 2);
  // 触发型追加命令缺省 = 内置 conditional 默认命令（2026-09-25 用户提供）：绑定行恒在主行后追加，
  //   坐标段（~ ~ ~）替换为本车道偏移 → (0,2,6)/(0,1,3) 两条期望行
  const exParts = (() => {
    const parts = SFX_EXTRA_DEFAULT_CMD.split(' ');
    const ci = parts.findIndex((p, i) => i >= 3 && p.startsWith('~'));
    return { head: parts.slice(0, ci).join(' '), x: parts[ci], y: parts[ci + 1], z: parts[ci + 2], tail: parts.slice(ci + 3).join(' ') };
  })();
  const EX26 = sfxParticleCmdFromParts(0, 2, 6, exParts);
  const EX13 = sfxParticleCmdFromParts(0, 1, 3, exParts);
  // MIDI式独立行默认追加行（2026-09-26 扩展）：锚点 = 独立行偏移 (0, dy, dz)，默认命令坐标段替换
  const EXI = (dy, dz) => sfxParticleCmdFromParts(0, dy, dz, exParts);
  // layer 0：tick0 key45（音高 12）、tick2 key50（音高 17）
  const nbs = makeNbs({ tempoTps: 20, songLength: 8, layers: 1, noteSpecs: [
    { tick: 0, layer: 0, instrument: 0, key: 45 },
    { tick: 2, layer: 0, instrument: 0, key: 50 },
  ]});
  const tmpFile = 'synth_reflane.nbs';
  writeFileSync(path.join(__dirname, tmpFile), nbs);
  const REF = new Map([[0, { type: 'bound', sound: true }]]);
  // 期望网格（真实链 = 轨道 0 dz0/dy0 + 音轨车道 dz3/dy0）：sx=16, sy=3, sz=6
  const GRID = { sx: 18, sy: 3, sz: 6 };
  try {
    // A) 单线式 + 参考车道：参考车道零方块（虚拟），音轨车道照常 2 盒；
    //    绑定粒子行锚定参考车道**虚拟槽位**：dy=(1+1)−0=2、dz=6−0=6（槽 0）
    const rA = runE2E(tmpFile, {
      lane0: { dz: 0, dy: 0 }, refLayers: REF,
      groups: [{ layers: [0] }], groupStarts: [{ dz: 3, dy: 0 }],
      refLanes: [{ tracks: [0], type: 'bound', start: { dz: 6, dy: 1 } }],
    });
    ok = verifyE2E('参考车道池·虚拟绑定', rA) && ok;
    const gA = rA.result;
    const palA = rA.palette, gridA = gA.grid;
    const cellA = (x, y, z) => palA[gridA.data[(y * gridA.sz + z) * gridA.sx + x]];
    if (gA.chains.length !== 3) {
      console.log(`FAIL 参考车道 chains=${gA.chains.length}（期望 轨道0+音轨车道+虚拟参考车道=3）`); ok = false;
    } else console.log('PASS 参考车道为虚拟链（chains=3，含 1 条不产方块的参考链）');
    const statA = gA.stats;
    if (statA.noteBlocks !== 2 || statA.noteBlocks !== statA.notesPlaced) {
      console.log(`FAIL 参考车道虚拟化 noteBlocks=${statA.noteBlocks}（期望 2：仅音轨车道 2 tick；参考车道零盒）`); ok = false;
    } else console.log('PASS 参考车道零物理结构：音符盒只剩音轨车道的 2 个（旧版 4 个双盒已消除）');
    // 网格尺寸只由真实链决定（参考车道 dz=6/dy=1 虚拟起点不扩格）
    if (gridA.sx !== GRID.sx || gridA.sy !== GRID.sy || gridA.sz !== GRID.sz) {
      console.log(`FAIL 参考车道网格尺寸 ${gridA.sx}×${gridA.sy}×${gridA.sz}（期望 ${GRID.sx}×${GRID.sy}×${GRID.sz}，参考车道虚拟不扩格）`); ok = false;
    }
    // 参考车道零物理结构的硬指标：中继器总数 = 2 条真实链 × 9 tick = 18（旧版含参考链会是 27）
    if (statA.repeaters !== 18) {
      console.log(`FAIL 参考车道零物理结构：中继器 ${statA.repeaters} 个（期望 18 = 2 真实链 × 9 tick；参考链不产中继器）`); ok = false;
    }
    // 音轨车道盒仍在 (1,1,4)（网格 z=3+1）
    if (cellA(1, 1, 4) !== 'minecraft:note_block[instrument=harp,note=12,powered=false]') {
      console.log(`FAIL 音轨车道盒缺失/错位 (1,1,4)=${cellA(1, 1, 4)}`); ok = false;
    }
    // 绑定行 = 虚拟槽位 − 轨道 0 CB：(0, 2, 6)；音轨车道重叠不再产行（无盒可锚）；
    //   2026-09-07c 起单线式连线恒产生（缺省全选）：tick0 追加沿链 X 的 A→B 线段（t0→t2，Δt=2 → X 移 4 格）
    const P0R = sfxParticleCmd(0, 2, 6);
    const tlbA = gA.sfxTickList;
    if (tlbA.length !== 2 || JSON.stringify(tlbA[0].lines) !== JSON.stringify([P0R, EX26, BC_26])
      || JSON.stringify(tlbA[1].lines) !== JSON.stringify([P0R, EX26])) {
      console.log(`FAIL 参考车道虚拟绑定行 ${JSON.stringify(tlbA)}（期望 tick0 [绑定行, 连接线] / tick2 [绑定行]）`); ok = false;
    } else if (statA.sfxBoundNotes !== 2 || statA.sfxStandaloneNotes !== 0 || statA.sfxConnectLines !== 1 || statA.commandBlocks !== 2) {
      console.log(`FAIL 参考车道统计 bound=${statA.sfxBoundNotes} indep=${statA.sfxStandaloneNotes} conn=${statA.sfxConnectLines} CB=${statA.commandBlocks}（期望 2/0/1/2）`); ok = false;
    } else console.log('PASS 单线式锚定参考车道虚拟槽位：dy=2（dy=1 抬升+1 层差）、dz=6 按参考车道起点求解（+沿链 X 连接线）');
    // B) 参考车道池为空（refLanes=[]，refMode 生效）：绑定层无锚点 → 粒子全跳 + 空 tick 回退
    const rB = runE2E(tmpFile, {
      lane0: { dz: 0, dy: 0 }, refLayers: REF,
      groups: [{ layers: [0] }], groupStarts: [{ dz: 3, dy: 0 }],
      refLanes: [],
    });
    ok = verifyE2E('参考车道池·空池绑定跳过', rB) && ok;
    const statB = rB.result.stats;
    if (statB.commandBlocks !== 0 || rB.result.tileEntities.length !== 0
      || statB.sfxEmptyTicks !== 2 || statB.sfxDiscarded !== 2 || statB.sfxNotes !== 0) {
      console.log(`FAIL 空参考车道池回退：CB=${statB.commandBlocks} TE=${rB.result.tileEntities.length} empty=${statB.sfxEmptyTicks} disc=${statB.sfxDiscarded}（期望 0/0/2/2）`); ok = false;
    } else if (statB.noteBlocks !== 2 || rB.result.sfxTickList.length !== 0
      || !statB.discardedDetails.some(d => d.includes('未分配参考车道'))) {
      console.log('FAIL 空参考车道池：音轨车道应仍发声（2 盒）、无粒子行、留「未分配参考车道」警告'); ok = false;
    } else {
      console.log('PASS 参考车道池空 → 绑定粒子整体跳过+空 tick 回退（CB 还原雪块、TE 移除），音轨车道照常发声');
    }
    // C) MIDI式 + 参考车道：参考车道零方块，音轨车道 2 盒；
    //    粒子行 = 轨道 0 CB + 所属MIDI式参考车道 start（中心基准）+ (0,0,音高偏移)——start (0,0) 时行恒 (0,0,音高偏移)
    const rC = runE2E(tmpFile, {
      lane0: { dz: 0, dy: 0 },
      refLayers: new Map([[0, { type: 'independent', sound: true }]]),
      groups: [{ layers: [0] }], groupStarts: [{ dz: 3, dy: 0 }],
      refLanes: [{ tracks: [0], start: { dz: 0, dy: 0 }, effects: ['trigger'] }],
    });
    ok = verifyE2E('参考车道池·MIDI式', rC) && ok;
    const statC = rC.result.stats;
    const tlbC = rC.result.sfxTickList;
    const I12 = sfxParticleCmd(0, 0, 0), I17 = sfxParticleCmd(0, 0, 5);
    if (statC.noteBlocks !== 2 || statC.sfxStandaloneNotes !== 2 || statC.sfxBoundNotes !== 0
      || tlbC.length !== 2 || JSON.stringify(tlbC[0].lines) !== JSON.stringify([I12, EXI(0, 0)])
      || JSON.stringify(tlbC[1].lines) !== JSON.stringify([I17, EXI(0, 5)])) {
      console.log(`FAIL MIDI式参考车道：盒=${statC.noteBlocks} indep=${statC.sfxStandaloneNotes} 行=${JSON.stringify(tlbC)}（期望 2 盒、tick0 dz=0/tick2 dz=5）`); ok = false;
    } else {
      console.log('PASS MIDI式：参考车道零方块，音轨车道 2 盒，粒子行按音高偏移（start=(0,0) 缺省基准），独立行后跟默认追加行');
    }
    // C2) MIDI式中心基准平移（2026-09-07 独立中心可拖）：start (dz=4,dy=2) → 行 = (0, 2, 4+音高偏移)
    const rC2 = runE2E(tmpFile, {
      lane0: { dz: 0, dy: 0 },
      refLayers: new Map([[0, { type: 'independent', sound: true }]]),
      groups: [{ layers: [0] }], groupStarts: [{ dz: 3, dy: 0 }],
      refLanes: [{ tracks: [0], start: { dz: 4, dy: 2 }, effects: ['trigger'] }],
    });
    ok = verifyE2E('参考车道池·MIDI式中心平移', rC2) && ok;
    const statC2 = rC2.result.stats;
    const tlbC2 = rC2.result.sfxTickList;
    if (statC2.noteBlocks !== 2 || statC2.sfxStandaloneNotes !== 2 || statC2.sfxBoundNotes !== 0
      || tlbC2.length !== 2 || JSON.stringify(tlbC2[0].lines) !== JSON.stringify([sfxParticleCmd(0, 2, 4), EXI(2, 4)])
      || JSON.stringify(tlbC2[1].lines) !== JSON.stringify([sfxParticleCmd(0, 2, 9), EXI(2, 9)])) {
      console.log(`FAIL MIDI式中心平移：盒=${statC2.noteBlocks} indep=${statC2.sfxStandaloneNotes} 行=${JSON.stringify(tlbC2)}（期望 2 盒、(0,2,4)/(0,2,9)）`); ok = false;
    } else {
      console.log('PASS MIDI式中心平移：start (4,2) → 粒子行 (0,2,4+音高偏移)，中心基准整体平移+音高 Z 展开');
    }
    // C3) 小数音高步长（2026-09-07 用户放开，步进 0.1）：sfxPitchStep=2.5 → dz = 4 + (note−12)×2.5
    //     音高 12 → 4（偏移 0）；音高 17 → 4+12.5=16.5（浮点噪声须在产物命令中不出现）
    const rC3 = runE2E(tmpFile, {
      lane0: { dz: 0, dy: 0 },
      settings: { sfxPitchStep: 2.5 },
      refLayers: new Map([[0, { type: 'independent', sound: true }]]),
      groups: [{ layers: [0] }], groupStarts: [{ dz: 3, dy: 0 }],
      refLanes: [{ tracks: [0], start: { dz: 4, dy: 2 }, effects: ['trigger'] }],
    });
    ok = verifyE2E('参考车道池·MIDI式小数步长', rC3) && ok;
    const statC3 = rC3.result.stats;
    const tlbC3 = rC3.result.sfxTickList;
    if (statC3.noteBlocks !== 2 || statC3.sfxStandaloneNotes !== 2 || statC3.sfxBoundNotes !== 0
      || !tlbC3 || tlbC3.length !== 2
      || JSON.stringify(tlbC3[0].lines) !== JSON.stringify([sfxParticleCmd(0, 2, 4), EXI(2, 4)])
      || JSON.stringify(tlbC3[1].lines) !== JSON.stringify([sfxParticleCmd(0, 2, 16.5), EXI(2, 16.5)])
      || !tlbC3[1].lines[0].includes('~16.5') || tlbC3[1].lines[0].includes('16.50000')) {
      console.log(`FAIL MIDI式小数步长：indep=${statC3.sfxStandaloneNotes} 行=${JSON.stringify(tlbC3)}（期望 (0,2,4)/(0,2,16.5)，命令文本 ~16.5 无浮点噪声）`); ok = false;
    } else {
      console.log('PASS MIDI式小数步长 2.5：粒子行 (0,2,4)/(0,2,16.5)，命令文本无浮点噪声');
    }
    // C4) MIDI式超音域外推 + 中心自适应（2026-10-10 用户定案）：
    //    中心 = 距车道全部音符 key 中位数最近的 F# 系音（F#3/F#4/F#5 → note 0/12/24，平手取较低）。
    //    本歌曲 keys [20,33,35]（超低音 + F#3 + D3）：中位数 33 → note 0 → 中心 F#3（note 0）——
    //    低音区车道不再以 F#4 为中心；超低音 key 20 不再夹到 note 0（旧行为 z=−12），按原音高外推
    //    z = 20−33−0 = −13；生成明细提醒音域外音符（外推显示，与普通轨道「跳过该音」语义不同）
    const nbsC4 = makeNbs({ tempoTps: 20, songLength: 8, layers: 1, noteSpecs: [
      { tick: 0, layer: 0, instrument: 0, key: 20 },
      { tick: 2, layer: 0, instrument: 0, key: 33 },
      { tick: 4, layer: 0, instrument: 0, key: 35 },
    ]});
    const tmpC4 = 'synth_midi_outer.nbs';
    writeFileSync(path.join(__dirname, tmpC4), nbsC4);
    const rC4 = runE2E(tmpC4, {
      lane0: { dz: 0, dy: 0 },
      refLayers: new Map([[0, { type: 'independent', sound: true }]]),
      groups: [{ layers: [0] }], groupStarts: [{ dz: 3, dy: 0 }],
      refLanes: [{ tracks: [0], start: { dz: 0, dy: 0 }, effects: ['trigger'] }],
    });
    ok = verifyE2E('参考车道池·MIDI式超音域外推', rC4) && ok;
    const statC4 = rC4.result.stats;
    const tlbC4 = rC4.result.sfxTickList;
    if (statC4.sfxStandaloneNotes !== 3 || tlbC4.length !== 3
      || JSON.stringify(tlbC4[0].lines) !== JSON.stringify([sfxParticleCmd(0, 0, -13), EXI(0, -13)])
      || JSON.stringify(tlbC4[1].lines) !== JSON.stringify([sfxParticleCmd(0, 0, 0), EXI(0, 0)])
      || JSON.stringify(tlbC4[2].lines) !== JSON.stringify([sfxParticleCmd(0, 0, 2), EXI(0, 2)])) {
      console.log(`FAIL MIDI式超音域外推：行=${JSON.stringify(tlbC4)}（期望 key20→z=−13、key33→0、key35→2，中心 F#3）`); ok = false;
    } else if (!statC4.discardedDetails.some(d => d.includes('MIDI式参考车道') && d.includes('外推'))
      || !statC4.discardedDetails.some(d => d.includes('音域外音符') && d.includes('1 个'))) {
      console.log(`FAIL MIDI式超音域提醒：明细=${JSON.stringify(statC4.discardedDetails)}`); ok = false;
    } else {
      console.log('PASS MIDI式超音域外推：key 20 → z=−13（不再夹到边界）、中心取距中位数最近的 F#3、明细提醒 1 个音域外音符');
    }
    // C5) 高音区中心贴 F#5（note 24）：keys [55,57,60] → 中位数 57 → note 24 → 中心 F#5；
    //    超高音 key 60 外推 z = 60−33−24 = +3（旧行为夹到 note 24 时 z=+12）
    const nbsC5 = makeNbs({ tempoTps: 20, songLength: 8, layers: 1, noteSpecs: [
      { tick: 0, layer: 0, instrument: 0, key: 55 },
      { tick: 2, layer: 0, instrument: 0, key: 57 },
      { tick: 4, layer: 0, instrument: 0, key: 60 },
    ]});
    const tmpC5 = 'synth_midi_high.nbs';
    writeFileSync(path.join(__dirname, tmpC5), nbsC5);
    const rC5 = runE2E(tmpC5, {
      lane0: { dz: 0, dy: 0 },
      refLayers: new Map([[0, { type: 'independent', sound: true }]]),
      groups: [{ layers: [0] }], groupStarts: [{ dz: 3, dy: 0 }],
      refLanes: [{ tracks: [0], start: { dz: 0, dy: 0 }, effects: ['trigger'] }],
    });
    ok = verifyE2E('参考车道池·MIDI式高音区中心', rC5) && ok;
    const tlbC5 = rC5.result.sfxTickList;
    if (JSON.stringify(tlbC5[0].lines) !== JSON.stringify([sfxParticleCmd(0, 0, -2), EXI(0, -2)])
      || JSON.stringify(tlbC5[1].lines) !== JSON.stringify([sfxParticleCmd(0, 0, 0), EXI(0, 0)])
      || JSON.stringify(tlbC5[2].lines) !== JSON.stringify([sfxParticleCmd(0, 0, 3), EXI(0, 3)])) {
      console.log(`FAIL MIDI式高音区中心：行=${JSON.stringify(tlbC5)}（期望 key55→z=−2、key57→0、key60→+3，中心 F#5）`); ok = false;
    } else {
      console.log('PASS MIDI式高音区中心贴 F#5：key 57 → z=0，超高音 key 60 外推 z=+3，明细含 1 个音域外音符提醒');
    }
    // D) 类型选型按参考车道：refLayers 记MIDI式、但参考车道 lane.type='bound' → 绑定语义胜出，
    //    粒子锚定参考车道虚拟槽位（dz=6/dy=1 → (0,2,6)）
    const rD = runE2E(tmpFile, {
      lane0: { dz: 0, dy: 0 },
      refLayers: new Map([[0, { type: 'independent', sound: true }]]),
      groups: [{ layers: [0] }], groupStarts: [{ dz: 3, dy: 0 }],
      refLanes: [{ tracks: [0], type: 'bound', start: { dz: 6, dy: 1 } }],
    });
    ok = verifyE2E('参考车道池·车道级单线式', rD) && ok;
    const statD = rD.result.stats;
    const tlbD = rD.result.sfxTickList;
    if (statD.sfxBoundNotes !== 2 || statD.sfxStandaloneNotes !== 0 || statD.sfxConnectLines !== 1
      || tlbD.length !== 2 || JSON.stringify(tlbD[0].lines) !== JSON.stringify([P0R, EX26, BC_26])
      || JSON.stringify(tlbD[1].lines) !== JSON.stringify([P0R, EX26])) {
      console.log(`FAIL 车道级单线式：bound=${statD.sfxBoundNotes} indep=${statD.sfxStandaloneNotes} conn=${statD.sfxConnectLines} 行=${JSON.stringify(tlbD)}（期望 2/0/1、tick0 [绑定行, 连接线] / tick2 [绑定行]）`); ok = false;
    } else {
      console.log('PASS 类型选型按车道：车道 type=bound 时声道级MIDI式被覆盖、粒子锚定参考车道虚拟槽位（+沿链 X 连接线）');
    }
    // E) 单线式车道 + 成员 sound=false（2026-09-07 起可自由取消发声）：
    //    音轨车道无盒（零发声）但粒子行**恒产生**（参考意义，按虚拟槽位）；连接线同理恒产生
    const rE2 = runE2E(tmpFile, {
      lane0: { dz: 0, dy: 0 },
      refLayers: new Map([[0, { type: 'bound', sound: false }]]),
      groups: [{ layers: [0] }], groupStarts: [{ dz: 3, dy: 0 }],
      refLanes: [{ tracks: [0], type: 'bound', start: { dz: 6, dy: 1 } }],
    });
    const statE2 = rE2.result.stats;
    const tlbE2 = rE2.result.sfxTickList;
    if (statE2.noteBlocks !== 0 || statE2.sfxBoundNotes !== 2 || statE2.sfxStandaloneNotes !== 0
      || statE2.sfxConnectLines !== 1 || statE2.commandBlocks !== 2 || tlbE2.length !== 2
      || JSON.stringify(tlbE2[0].lines) !== JSON.stringify([P0R, EX26, BC_26])
      || JSON.stringify(tlbE2[1].lines) !== JSON.stringify([P0R, EX26])) {
      console.log(`FAIL 绑定车道 sound=false 成员：盒=${statE2.noteBlocks} bound=${statE2.sfxBoundNotes} conn=${statE2.sfxConnectLines} CB=${statE2.commandBlocks}（期望 0 盒、2 绑定行、1 连接线、2 CB——粒子恒产生）`); ok = false;
    } else {
      console.log('PASS 单线式取消发声：普通轨道零盒（纯参考），粒子行+连接线恒产生（虚拟槽位锚定）');
    }
    // F) 参考车道与普通车道同起点（物理并排）：生成不报错（虚拟化后参考车道不参与碰撞；
    //    网格只含普通车道结构，参考车道虚拟起点不产方块）
    const rF = runE2E(tmpFile, {
      lane0: { dz: 0, dy: 0 }, refLayers: REF,
      groups: [{ layers: [0] }], groupStarts: [{ dz: 3, dy: 0 }],
      refLanes: [{ tracks: [0], type: 'bound', start: { dz: 3, dy: 0 } }],
    });
    const statF = rF.result.stats;
    const tlbF = rF.result.sfxTickList;
    if (statF.noteBlocks !== 2 || tlbF.length !== 2
      || JSON.stringify(tlbF[0].lines) !== JSON.stringify([sfxParticleCmd(0, 1, 3), EX13, BC_13])
      || JSON.stringify(tlbF[1].lines) !== JSON.stringify([sfxParticleCmd(0, 1, 3), EX13])
      || statF.sfxConnectLines !== 1) {
      console.log(`FAIL 参考/普通同起点：盒=${statF.noteBlocks} conn=${statF.sfxConnectLines} 行=${JSON.stringify(tlbF)}（期望 2 盒、1 连接线、绑定行按虚拟槽位 (0,1,3) + 沿链 X 连线）`); ok = false;
    } else console.log('PASS 参考车道与普通车道同起点：生成正常（零结构、不参与碰撞、粒子按虚拟槽位 + 沿链 X 连线）');
    // G) 车道级特效勾选：refLanes[0].effects 不含 'trigger' → 绑定行不生成；但**连接型勾选（含 connect）
    //    仍产单线式连接线**（连线自持 tA 的 function/CB）→ tick0 [连接线]、tick2 无行 → 空 tick 回退
    //    （缺省（无 effects 字段）= 全选，场景 A 已覆盖）
    const rG = runE2E(tmpFile, {
      lane0: { dz: 0, dy: 0 }, refLayers: REF,
      groups: [{ layers: [0] }], groupStarts: [{ dz: 3, dy: 0 }],
      refLanes: [{ tracks: [0], type: 'bound', start: { dz: 6, dy: 1 }, effects: ['connect'] }],
    });
    const statG = rG.result.stats;
    const tlbG = rG.result.sfxTickList;
    if (statG.noteBlocks !== 2 || statG.sfxBoundNotes !== 0 || statG.sfxConnectLines !== 1
      || statG.commandBlocks !== 1 || statG.sfxEmptyTicks !== 1 || tlbG.length !== 1
      || JSON.stringify(tlbG[0].lines) !== JSON.stringify([BC_26])) {
      console.log(`FAIL 触发型勾选关闭：盒=${statG.noteBlocks} bound=${statG.sfxBoundNotes} conn=${statG.sfxConnectLines} CB=${statG.commandBlocks} empty=${statG.sfxEmptyTicks} 行=${JSON.stringify(tlbG)}（期望 2/0/1/1/1，tick0 [连接线]、tick2 空 tick 回退）`); ok = false;
    } else {
      console.log('PASS 触发型勾选关闭（effects 不含 trigger）：绑定行不生成、单线式连接线仍产（自持 tA 的 function/CB）');
    }
    // H) 车道级触发模板（lane.sfxParams 结构化 5 字段）：绑定行按本车道模板生成（命令头/尾参逐字、
    //    坐标段仍按虚拟槽位替换）；独立行不受车道模板影响（属声道级，仍用默认命令）
    const FIELDS = { head: 'particleex custom minecraft:totem_of_undying', x: '~', y: '~', z: '~',
      tail: '1 0.95 0.89 1 0 0 0 -10 10 0.1 20 1.0 null' };
    const lineH = sfxParticleCmdFromParts(0, 2, 6, FIELDS);
    const rH = runE2E(tmpFile, {
      lane0: { dz: 0, dy: 0 }, refLayers: REF,
      groups: [{ layers: [0] }], groupStarts: [{ dz: 3, dy: 0 }],
      refLanes: [{ tracks: [0], type: 'bound', start: { dz: 6, dy: 1 }, sfxParams: FIELDS }],
    });
    const statH = rH.result.stats;
    const tlbH = rH.result.sfxTickList;
    if (statH.noteBlocks !== 2 || statH.sfxBoundNotes !== 2 || statH.sfxConnectLines !== 1 || tlbH.length !== 2
      || JSON.stringify(tlbH[0].lines) !== JSON.stringify([lineH, EX26, BC_26])
      || JSON.stringify(tlbH[1].lines) !== JSON.stringify([lineH, EX26])) {
      console.log(`FAIL 车道级触发模板：bound=${statH.sfxBoundNotes} conn=${statH.sfxConnectLines} 行=${JSON.stringify(tlbH)}（期望 tick0 [自定义模板行, 连接线] / tick2 [自定义模板行]，坐标段仍按虚拟槽位替换）`); ok = false;
    } else console.log('PASS 车道级触发模板：绑定行按本车道 5 字段模板生成（连接线不受触发模板影响，仍默认命令）');
    // H2) 模板残缺（5 字段不全）→ normSfxParams 判无效 → 回退默认命令（产物与缺省逐位一致）
    const rH2 = runE2E(tmpFile, {
      lane0: { dz: 0, dy: 0 }, refLayers: REF,
      groups: [{ layers: [0] }], groupStarts: [{ dz: 3, dy: 0 }],
      refLanes: [{ tracks: [0], type: 'bound', start: { dz: 6, dy: 1 }, sfxParams: { head: 'x', tail: 'y' } }],
    });
    if (JSON.stringify(rH2.result.sfxTickList[0].lines) !== JSON.stringify([sfxParticleCmd(0, 2, 6), EX26, BC_26])
      || JSON.stringify(rH2.result.sfxTickList[1].lines) !== JSON.stringify([sfxParticleCmd(0, 2, 6), EX26])) {
      console.log(`FAIL 模板残缺回退默认：${JSON.stringify(rH2.result.sfxTickList[0].lines)}（期望默认命令 (0,2,6) + 连接线）`); ok = false;
    } else console.log('PASS 模板残缺（字段不全）：回退默认命令，产物与缺省逐位一致（连接线在位）');
    // H3) 命令头含 ~ 占位（用户把坐标段误留在头里）→ 本车道绑定行不生成 + 告警一次（避免空 function 方块）；
    //    连接型独立于触发模板，连接线仍产（自持 tA 的 function/CB，tick2 无行 → 空 tick 回退）
    const rH3 = runE2E(tmpFile, {
      lane0: { dz: 0, dy: 0 }, refLayers: REF,
      groups: [{ layers: [0] }], groupStarts: [{ dz: 3, dy: 0 }],
      refLanes: [{ tracks: [0], type: 'bound', start: { dz: 6, dy: 1 },
        sfxParams: { head: 'particleex custom minecraft:end_rod ~ ~2 ~', x: '~', y: '~', z: '~', tail: '1 0.1 20 null' } }],
    });
    const statH3 = rH3.result.stats;
    const tlbH3 = rH3.result.sfxTickList;
    if (statH3.sfxBoundNotes !== 0 || statH3.sfxConnectLines !== 1 || tlbH3.length !== 1
      || JSON.stringify(tlbH3[0].lines) !== JSON.stringify([BC_26]) || statH3.sfxEmptyTicks !== 1
      || !rH3.result.stats.discardedDetails.some(s => s.includes('命令头含 ~ 占位'))) {
      console.log(`FAIL 模板头含~：bound=${statH3.sfxBoundNotes} conn=${statH3.sfxConnectLines} empty=${statH3.sfxEmptyTicks} 行=${JSON.stringify(tlbH3)} 告警=${JSON.stringify(rH3.result.stats.discardedDetails)}（期望 bound=0、conn=1、tick0 [连接线]、tick2 空 tick 回退）`); ok = false;
    } else console.log('PASS 模板命令头含 ~ 占位：绑定行跳过 + 告警，连接线独立照产（自持 tA 的 function/CB）');
    // H4) 触发型追加命令（2026-09-25）：主行后逐行追加（整行原文、坐标段替换为与主命令相同偏移 (0,2,6)）；
    //    无坐标段行跳过 + 一次性告警；litematic 与 H 场景逐位一致（纯函数行增量，零改动）
    const EXTRA_CMD = "particleex conditional minecraft:end_rod ~ ~ ~ 1 0.95 0.89 1 0 0 0 0.5 0.5 0.5 '(abs(y)==0.5&!(abs(z)<0.5))|(abs(x)==0.5&(!(abs(z)<0.5)|!(abs(y)<0.5)))' 0.1 0 'vy=0.2' 1 null";
    const rH4 = runE2E(tmpFile, {
      lane0: { dz: 0, dy: 0 }, refLayers: REF,
      groups: [{ layers: [0] }], groupStarts: [{ dz: 3, dy: 0 }],
      refLanes: [{ tracks: [0], type: 'bound', start: { dz: 6, dy: 1 }, sfxParams: { extra: EXTRA_CMD + '\nnot-a-cmd' } }],
    });
    const statH4 = rH4.result.stats;
    const tlbH4 = rH4.result.sfxTickList;
    const expH4line = "particleex conditional minecraft:end_rod ~0 ~2 ~6 1 0.95 0.89 1 0 0 0 0.5 0.5 0.5 '(abs(y)==0.5&!(abs(z)<0.5))|(abs(x)==0.5&(!(abs(z)<0.5)|!(abs(y)<0.5)))' 0.1 0 'vy=0.2' 1 null";
    if (statH4.sfxBoundNotes !== 2 || tlbH4.length !== 2
      || JSON.stringify(tlbH4[0].lines) !== JSON.stringify([sfxParticleCmd(0, 2, 6), expH4line, BC_26])
      || JSON.stringify(tlbH4[1].lines) !== JSON.stringify([sfxParticleCmd(0, 2, 6), expH4line])
      || !rH4.result.stats.discardedDetails.some(d => d.includes('无坐标段'))
      || rH4.packed.longs.length !== rH.packed.longs.length || !rH.packed.longs.every((v, i) => v === rH4.packed.longs[i])) {
      console.log(`FAIL 触发型追加命令：bound=${statH4.sfxBoundNotes} 行=${JSON.stringify(tlbH4)} 告警=${JSON.stringify(rH4.result.stats.discardedDetails)}（期望 tick0 [主行, 追加行(0,2,6), 连接线] / tick2 [主行, 追加行]；无坐标段行跳过+告警；litematic 与 H 逐位一致）`); ok = false;
    } else console.log('PASS 触发型追加命令：主行后逐行追加（整行原文、坐标段同偏移替换）；无坐标段行跳过+告警；litematic 零改动');
    // I) 触发粒子只取主位（2026-09-07d 用户定）：bound 车道 2 成员同 tick 齐响 → 仅主位 1 行（不展开第2/3位）；
    //    车道级演奏 tick 序列不变 → 连接线照常（tick0→tick2，BC_26）
    const nbsI = makeNbs({ tempoTps: 20, songLength: 8, layers: 2, noteSpecs: [
      { tick: 0, layer: 0, instrument: 0, key: 45 },
      { tick: 0, layer: 1, instrument: 0, key: 50 },
      { tick: 2, layer: 1, instrument: 0, key: 45 },
    ]});
    const tmpI = 'synth_reflane_multi.nbs';
    writeFileSync(path.join(__dirname, tmpI), nbsI);
    const REF2 = new Map([[0, { type: 'bound', sound: true }], [1, { type: 'bound', sound: true }]]);
    const rI = runE2E(tmpI, {
      lane0: { dz: 0, dy: 0 }, refLayers: REF2,
      groups: [{ layers: [0, 1] }], groupStarts: [{ dz: 3, dy: 0 }],
      refLanes: [{ tracks: [0, 1], type: 'bound', start: { dz: 6, dy: 1 } }],
    });
    ok = verifyE2E('参考车道池·多成员只主位', rI) && ok;
    const statI = rI.result.stats;
    const tlbI = rI.result.sfxTickList;
    if (statI.sfxBoundNotes !== 2 || statI.sfxConnectLines !== 1 || tlbI.length !== 2
      || JSON.stringify(tlbI[0].lines) !== JSON.stringify([P0R, EX26, BC_26])
      || JSON.stringify(tlbI[1].lines) !== JSON.stringify([P0R, EX26])) {
      console.log(`FAIL 多成员只主位：bound=${statI.sfxBoundNotes} conn=${statI.sfxConnectLines} 行=${JSON.stringify(tlbI)}（期望 bound=2：t0 双成员齐响仅主位 1 行 / t2 1 行；tick0 [P0R, 连接线]、tick2 [P0R]）`); ok = false;
    } else {
      console.log('PASS 触发粒子只取主位：多成员同 tick 齐响不展开第2/3位（每 tick 每车道至多 1 行），连接线照产');
    }
    // K) 连接型（2026-09-07 用户定规格：MIDI式相邻音符对 A→B 线段，tB 时刻笔尖恰好抵达 B）：
    //    K1 缺省全选（触发+连接）：独立行 + 连接线；K2 取消连接（effects 仅 trigger）→ 无连接线、
    //    网格与 K1 逐位一致（连接线零 litematic 改动）；K3 仅连接（effects 仅 connect）→ 无独立行、
    //    行全为连接线；K4 车道级连接模板（sfxParams.connect）；K5 短 Δt（cpt>1）+ L<0.05 跳过
    //    （tick0/2 同音高 A≡B 不连线、tick2/6 连）；K7/K8/K9 弧线风格（2026-09-28：抛物线拱 +Y + 轻阻力，
    //    tickparameter 直角坐标，端点恰抵 B 不变式；K8 显式 line 护栏；K9 lift/p 覆盖 + norm 回缺省）
    {
      // K1 期望（默认模板）：A=(0,0,0) → B=(4,0,5)（音高 12→17，B 端沿链前移 2Δt=4 格，真空间斜线）
      //   d=(4,0,5)、L=√41、Δt=2、N0=⌈√41/0.1⌉=65、cpt=⌈66/5⌉=14、P=70、step=1/69、end=1.007246377、age=m=10
      //   （分 tick 按游戏 tick：1 NBS tick = 2 游戏 tick → 跨 2Δt+1=5 游戏 tick 铺完，笔尖 1 格/游戏 tick）
      const expK1 = sfxConnectCmd([0, 0, 0], [4, 0, 5], Math.sqrt(41), 70, 14,
        SFX_CONNECT_DEFAULTS.m, SFX_CONNECT_DEFAULTS.alpha, SFX_CONNECT_DEFAULTS);
      const k1Opts = {
        lane0: { dz: 0, dy: 0 },
        refLayers: new Map([[0, { type: 'independent', sound: true }]]),
        groups: [{ layers: [0] }], groupStarts: [{ dz: 3, dy: 0 }],
        refLanes: [{ tracks: [0], start: { dz: 0, dy: 0 } }],
      };
      const rK1 = runE2E(tmpFile, k1Opts);
      ok = verifyE2E('参考车道池·连接线缺省', rK1) && ok;
      const statK1 = rK1.result.stats;
      const tlbK1 = rK1.result.sfxTickList;
      if (statK1.sfxStandaloneNotes !== 2 || statK1.sfxConnectLines !== 1 || statK1.commandBlocks !== 2
        || tlbK1.length !== 2
        || JSON.stringify(tlbK1[0].lines) !== JSON.stringify([sfxParticleCmd(0, 0, 0), EXI(0, 0), expK1])
        || JSON.stringify(tlbK1[1].lines) !== JSON.stringify([sfxParticleCmd(0, 0, 5), EXI(0, 5)])
        || !expK1.startsWith('particleex tickpolarparameter minecraft:end_rod ~0 ~0 ~0 1 0.95 0.89 1 0 0 0 0 1.007246377')
        || !expK1.includes('"s1,s2,dis=0.896055385,0,6.403124237*t" 0.014492754 14 10 null 1.0 null')) {
        console.log(`FAIL 连接线缺省：indep=${statK1.sfxStandaloneNotes} conn=${statK1.sfxConnectLines} CB=${statK1.commandBlocks} 行=${JSON.stringify(tlbK1)}（期望 tick0 [独立行, 连接线] / tick1 [独立行]；命令 A=(0,0,0)→B=(4,0,5) 真空间斜线：φ=atan2(5,4)、L=√41、step=1/69、P=70、age=10）`); ok = false;
      } else {
        console.log('PASS 连接线缺省（全选）：tA 行 = 独立行+连接线（B 端沿链前移 2Δt，真空间斜线，t_B=t_A+2 笔尖抵达 B 粒子中心，无缝衔接），litematic 结构不变');
      }
      // K1b 分 tick 语义不变式（2026-09-12 cpt 修正 + 2026-09-25 游戏 tick 修正的回归护栏）：
      //   连接线命令第 10 字段必须是 **cpt（每游戏 tick 生成点数）**——模组任务每游戏 tick 跑一批
      //   （ParticleUtil.TickParticleTask.run 由客户端 tick 事件驱动、t<=end 时自调度下一游戏 tick；
      //   1 NBS tick = 2 游戏 tick），总点数 P 跨 ⌈P/cpt⌉ 游戏 tick 铺完；
      //   曾误传 P（总点数）→ 整条线在 t_A 一个 tick 内全部生成；曾误按 NBS tick 计 P=(Δt+1)·cpt
      //   → 实际速度 2×（用户 2026-09-25 游戏实测：笔尖领先链头）。
      //   由命令自身反推：P = 1/step + 1；铺完游戏 tick 数 = ⌈P/cpt⌉（须 = 2Δt+1）。
      {
        const fC = expK1.split(' ');                 // 末 6 段 = step cpt age speedExpression speedStep group
        const fStep = Number(fC[fC.length - 6]);
        const fCpt = Number(fC[fC.length - 5]);
        const pTotal = Math.round(1 / fStep) + 1;    // step = 1/(P−1)
        const ticksUsed = Math.ceil(pTotal / fCpt);
        if (!(Number.isInteger(fCpt) && fCpt === 14 && pTotal === 70 && ticksUsed === 5 && Math.abs(fStep * 69 - 1) < 1e-6)) {
          console.log(`FAIL 连接线分 tick 语义：第 10 字段=${fCpt}（期望 cpt=14=⌈(N0+1)/(2Δt+1)⌉）、由 step 反推 P=${pTotal}（期望 70）、铺完游戏 tick 数=${ticksUsed}（期望 2Δt+1=5）——传总点数会让整条线在 t_A 一次生成、按 NBS tick 计会让速度 2×`); ok = false;
        } else {
          console.log('PASS 连接线分 tick 语义：第 10 字段 = cpt=14（每游戏 tick 点数），总点数 P=70 恰跨 2Δt+1=5 游戏 tick 铺完（= Δt 个 NBS tick，笔尖 1 格/游戏 tick 与链同速，末点落 t_B）');
        }
      }
      // K2 取消连接（effects 仅 trigger）：无连接线；网格/盒/中继器与 K1 逐位一致（零 litematic 改动）
      const rK2 = runE2E(tmpFile, { ...k1Opts, refLanes: [{ tracks: [0], start: { dz: 0, dy: 0 }, effects: ['trigger'] }] });
      ok = verifyE2E('参考车道池·连接线关闭', rK2) && ok;
      const statK2 = rK2.result.stats;
      if (statK2.sfxConnectLines !== 0 || statK2.sfxStandaloneNotes !== 2
        || rK2.packed.longs.length !== rK1.packed.longs.length || !rK1.packed.longs.every((v, i) => v === rK2.packed.longs[i])
        || rK2.totalBlocks !== rK1.totalBlocks) {
        console.log(`FAIL 连接线关闭：conn=${statK2.sfxConnectLines} 网格差异（期望 conn=0、网格与 K1 逐位一致）`); ok = false;
      } else console.log('PASS 连接线关闭（effects 仅 trigger）：零连接线，litematic 网格与缺省全选逐位一致');
      // K3 仅连接（effects 仅 connect）：无独立触发行；tick0 行=连接线（CB 自持）；
      //   tick2 无任何行 → 空 tick 回退（CB 还原雪块、TE 移除）
      const rK3 = runE2E(tmpFile, { ...k1Opts, refLanes: [{ tracks: [0], start: { dz: 0, dy: 0 }, effects: ['connect'] }] });
      const statK3 = rK3.result.stats;
      const tlbK3 = rK3.result.sfxTickList;
      if (statK3.sfxStandaloneNotes !== 0 || statK3.sfxConnectLines !== 1 || statK3.commandBlocks !== 1
        || statK3.sfxEmptyTicks !== 1 || tlbK3.length !== 1
        || JSON.stringify(tlbK3[0].lines) !== JSON.stringify([expK1])) {
        console.log(`FAIL 连接线单独开（仅 connect）：indep=${statK3.sfxStandaloneNotes} conn=${statK3.sfxConnectLines} CB=${statK3.commandBlocks} empty=${statK3.sfxEmptyTicks} 行=${JSON.stringify(tlbK3)}（期望 tick0 [连接线]、tick2 空 tick 回退）`); ok = false;
      } else {
        console.log('PASS 连接线单独开（effects 仅 connect）：无触发独立行；tB tick 无行 → 空 tick 回退（连线自持 tA 的 function/CB）');
      }
      // K4 车道级连接模板（sfxParams.connect）：粒子/颜色/m/α 逐字进命令（α=0.1 → 速度 α·d/L = (0.062469505, 0, 0.078086881)，
      //   沿 AB 方向的漂移）；独立行（声道级触发命令）不受车道连接模板影响
      const connK4 = { particle: 'minecraft:dragon_breath', color: '0.5 0.5 0.5 1', m: 20, alpha: 0.1 };
      const rK4 = runE2E(tmpFile, { ...k1Opts, refLanes: [{ tracks: [0], start: { dz: 0, dy: 0 }, sfxParams: { connect: connK4 } }] });
      const tlbK4 = rK4.result.sfxTickList;
      const expK4 = sfxConnectCmd([0, 0, 0], [4, 0, 5], Math.sqrt(41), 70, 14, 20, 0.1, { particle: 'minecraft:dragon_breath', color: '0.5 0.5 0.5 1' });
      if (JSON.stringify(tlbK4[0].lines) !== JSON.stringify([sfxParticleCmd(0, 0, 0), EXI(0, 0), expK4])
        || !expK4.startsWith('particleex tickpolarparameter minecraft:dragon_breath ~0 ~0 ~0 0.5 0.5 0.5 1 0.062469505 0 0.078086881 0 1.007246377')
        || !expK4.includes('"s1,s2,dis=0.896055385,0,6.403124237*t" 0.014492754 14 20 null 1.0 null')) {
        console.log(`FAIL 车道级连接模板：行=${JSON.stringify(tlbK4[0].lines)}（期望 dragon_breath、色 0.5 0.5 0.5 1、漂移 α·d/L=(0.062469505,0,0.078086881)、age=20）`); ok = false;
      } else {
        console.log('PASS 车道级连接模板（sfxParams.connect）：粒子/颜色/m/α 定制进命令，独立行不受影响');
      }
      // K5 短 Δt + 真空间斜线回归：tick0 k45(12)、tick2 k45(12)、tick6 k40(7)
      //   对 (0,2)：A=(0,0,0)→B=(4,0,0)（同音高 → 沿链 +X 水平线）、L=4、Δt=2、N0=40、cpt=⌈41/5⌉=9、P=45、step=1/44
      //   对 (2,6)：A=(0,0,0)→B=(8,0,−5)（斜线）、L=√89、Δt=4、N0=95、cpt=⌈96/9⌉=11、P=99、step=1/98
      const nbsK5 = makeNbs({ tempoTps: 20, songLength: 8, layers: 1, noteSpecs: [
        { tick: 0, layer: 0, instrument: 0, key: 45 },
        { tick: 2, layer: 0, instrument: 0, key: 45 },
        { tick: 6, layer: 0, instrument: 0, key: 40 },
      ]});
      const tmpK5 = 'synth_connect_short.nbs';
      writeFileSync(path.join(__dirname, tmpK5), nbsK5);
      const rK5 = runE2E(tmpK5, k1Opts);
      ok = verifyE2E('参考车道池·连接线短Δt', rK5) && ok;
      const statK5 = rK5.result.stats;
      const tlbK5 = rK5.result.sfxTickList;
      const expK5a = sfxConnectCmd([0, 0, 0], [4, 0, 0], 4, 45, 9,
        SFX_CONNECT_DEFAULTS.m, SFX_CONNECT_DEFAULTS.alpha, SFX_CONNECT_DEFAULTS);
      const expK5b = sfxConnectCmd([0, 0, 0], [8, 0, -5], Math.sqrt(89), 99, 11,
        SFX_CONNECT_DEFAULTS.m, SFX_CONNECT_DEFAULTS.alpha, SFX_CONNECT_DEFAULTS);
      if (statK5.sfxStandaloneNotes !== 3 || statK5.sfxConnectLines !== 2
        || tlbK5.length !== 3
        || JSON.stringify(tlbK5[0].lines) !== JSON.stringify([sfxParticleCmd(0, 0, 0), EXI(0, 0), expK5a])
        || JSON.stringify(tlbK5[1].lines) !== JSON.stringify([sfxParticleCmd(0, 0, 0), EXI(0, 0), expK5b])
        || JSON.stringify(tlbK5[2].lines) !== JSON.stringify([sfxParticleCmd(0, 0, -5), EXI(0, -5)])
        || !expK5a.includes('"s1,s2,dis=0,0,4*t" 0.022727273 9 10 null 1.0 null')
        || !expK5b.includes('"s1,s2,dis=-0.558599315,0,9.433981132*t" 0.010204082 11 10 null 1.0 null')) {
        console.log(`FAIL 连接线短Δt：indep=${statK5.sfxStandaloneNotes} conn=${statK5.sfxConnectLines} 行=${JSON.stringify(tlbK5)}（期望 (0,2) 同音高沿链水平线 L=4/P=45、(2,6) 斜线 L=√89/P=99；行落各 t_A）`); ok = false;
      } else {
        console.log('PASS 连接线短Δt：真空间斜线（同音高退化为沿链 +X 水平线）；cpt=⌈(N0+1)/(2Δt+1)⌉ 量化点距 ≤0.1（按游戏 tick 分批次，笔尖 1 格/游戏 tick）；L<0.05 跳过仍生效');
      }
      // K7 弧线风格 e2e（2026-09-28：style='arc'，缺省 lift=0.15/p=1.4）：
      //   同 K1 几何 A=(0,0,0)→B=(4,0,5)（L=√41、Δt=2），但命令改 tickparameter（直角坐标）+
      //   二次 Bézier（C = 弦中点 + 2·lift·L·ŷ，顶点偏离弦高 = lift·L，垂直向上拱起）+ 重参数化
      //   s(t)=1−(1−t)^p（端点仍恰在 t_B 抵达 B）。点数预算 N0=⌈p·arcLen/0.1⌉（64 采样弧长）、
      //   cpt/P 与直线共享公式（每游戏 tick 一批、跨 2Δt+1 游戏 tick 铺完）。
      //   期望行测试内实算（sfxArcCmd 同式），不硬编码字面量（同 K1/K6c 口径）
      {
        const cpK7 = { ...SFX_CONNECT_DEFAULTS, style: 'arc' };
        const arcK7 = sfxArcLen([4, 0, 5], Math.sqrt(41), cpK7.lift);   // 64 采样折线弧长
        const { n0: n0K7, cpt: cptK7, P: Pk7 } = sfxConnectPacing(arcK7, cpK7.p, 2);
        const expK7 = sfxArcCmd([0, 0, 0], [4, 0, 5], Math.sqrt(41), Pk7, cptK7,
          cpK7.m, cpK7.alpha, cpK7);
        const rK7 = runE2E(tmpFile, { ...k1Opts, refLanes: [{ tracks: [0], start: { dz: 0, dy: 0 }, sfxParams: { connect: cpK7 } }] });
        ok = verifyE2E('参考车道池·连接线弧线', rK7) && ok;
        const statK7 = rK7.result.stats;
        const tlbK7 = rK7.result.sfxTickList;
        const fK7 = expK7.split(' ');
        const stepK7 = Number(fK7[fK7.length - 6]), cptF = Number(fK7[fK7.length - 5]);
        const pK7 = Math.round(1 / stepK7) + 1;   // step = 1/(P−1) 反推总点数
        if (statK7.sfxStandaloneNotes !== 2 || statK7.sfxConnectLines !== 1 || statK7.commandBlocks !== 2
          || tlbK7.length !== 2
          || JSON.stringify(tlbK7[0].lines) !== JSON.stringify([sfxParticleCmd(0, 0, 0), EXI(0, 0), expK7])
          || JSON.stringify(tlbK7[1].lines) !== JSON.stringify([sfxParticleCmd(0, 0, 5), EXI(0, 5)])
          || !expK7.startsWith('particleex tickparameter minecraft:end_rod ~0 ~0 ~0 1 0.95 0.89 1 0 0 0 0')
          || !expK7.includes('"(x,y,z)=((1-pow(abs(1-t),1.4))*(2*2+(1-pow(abs(1-t),1.4))*0),'
              + '(1-pow(abs(1-t),1.4))*(2*1.920937271+(1-pow(abs(1-t),1.4))*-3.841874542),'
              + '(1-pow(abs(1-t),1.4))*(2*2.5+(1-pow(abs(1-t),1.4))*0))"')
          || fK7[13] !== '0' || Math.abs(Number(fK7[14]) - (1 + 0.5 / (Pk7 - 1))) > 1e-9
          || !(cptF === cptK7 && pK7 === Pk7 && Math.ceil(pK7 / cptF) === 5 && Math.abs(stepK7 * (Pk7 - 1) - 1) < 1e-6)
          || fK7[fK7.length - 1] !== 'null'
          || rK7.packed.longs.length !== rK1.packed.longs.length || !rK1.packed.longs.every((v, i) => v === rK7.packed.longs[i])) {
          console.log(`FAIL 连接线弧线：indep=${statK7.sfxStandaloneNotes} conn=${statK7.sfxConnectLines} 行=${JSON.stringify(tlbK7)}（期望 tick0 [独立行, 弧线线] / tick1 [独立行]；tickparameter 直角坐标 + Bézier 表达式 + pow(abs(1-t),1.4)；N0=⌈1.4·arcLen/0.1⌉=${n0K7}、cpt=${cptK7}、P=${Pk7}、跨 2Δt+1=5 游戏 tick；litematic 与 K1 逐位一致）`); ok = false;
        } else {
          console.log('PASS 连接线弧线（style=arc，缺省 lift=0.15/p=1.4）：抛物线拱 +Y（顶点高 lift·L）+ 近 B 端减速（轻阻力感，端点仍恰抵 B）；tickparameter 直角坐标、表达式单条矩阵赋值双引号包裹（与 tickpolarparameter 同约定）无局部变量；litematic 与直线逐位一致（零改动）');
        }
        // K8 显式 style='line' 护栏：产物与 K1 缺省（无 style 键）逐位一致 → 缺省语义未被风格键扰动
        const rK8 = runE2E(tmpFile, { ...k1Opts, refLanes: [{ tracks: [0], start: { dz: 0, dy: 0 }, sfxParams: { connect: { ...SFX_CONNECT_DEFAULTS, style: 'line' } } }] });
        ok = verifyE2E('参考车道池·连接线显式直线', rK8) && ok;
        const statK8 = rK8.result.stats;
        const tlbK8 = rK8.result.sfxTickList;
        if (statK8.sfxConnectLines !== 1 || tlbK8.length !== 2
          || JSON.stringify(tlbK8[0].lines) !== JSON.stringify([sfxParticleCmd(0, 0, 0), EXI(0, 0), expK1])
          || JSON.stringify(tlbK8[1].lines) !== JSON.stringify([sfxParticleCmd(0, 0, 5), EXI(0, 5)])) {
          console.log(`FAIL 显式直线护栏：conn=${statK8.sfxConnectLines} 行=${JSON.stringify(tlbK8)}（期望与 K1 缺省逐位一致）`); ok = false;
        } else {
          console.log('PASS 显式 style=line 护栏：产物与缺省（无 style 键）逐位一致（tickpolarparameter 直线命令零漂移）');
        }
        // K9 lift/p 覆盖 + normConnectParams 风格三键行为：
        //   a) 车道模板 lift=0.3/p=1.2（表达式字面量 0.3/1.2、顶点高 0.3·L）；
        //   b) 非法 style → 回 line（整模板其余字段保留，产物回直线）；
        //   c) 非法 lift/p → 回各自缺省（不冲其余字段）；缺省（无三键）= line/0.15/1.4
        {
          const cpK9 = { ...SFX_CONNECT_DEFAULTS, style: 'arc', lift: 0.3, p: 1.2 };
          const arcK9 = sfxArcLen([4, 0, 5], Math.sqrt(41), cpK9.lift);
          const { cpt: cptK9, P: Pk9 } = sfxConnectPacing(arcK9, cpK9.p, 2);
          const expK9 = sfxArcCmd([0, 0, 0], [4, 0, 5], Math.sqrt(41), Pk9, cptK9,
            cpK9.m, cpK9.alpha, cpK9);
          const rK9 = runE2E(tmpFile, { ...k1Opts, refLanes: [{ tracks: [0], start: { dz: 0, dy: 0 }, sfxParams: { connect: cpK9 } }] });
          ok = verifyE2E('参考车道池·连接线弧线参数', rK9) && ok;
          const tlbK9 = rK9.result.sfxTickList;
          const nA = normConnectParams({ particle: 'minecraft:end_rod', color: '1 0.95 0.89 1', m: 10, alpha: 0 });
          const nB = normConnectParams({ ...SFX_CONNECT_DEFAULTS, style: 'zzz' });
          const nC = normConnectParams({ ...SFX_CONNECT_DEFAULTS, lift: 5 });
          const nD = normConnectParams({ ...SFX_CONNECT_DEFAULTS, p: 3 });
          const nE = normConnectParams({ ...SFX_CONNECT_DEFAULTS, style: 'arc', group: 'g9' });
          if (JSON.stringify(tlbK9[0].lines) !== JSON.stringify([sfxParticleCmd(0, 0, 0), EXI(0, 0), expK9])
            || JSON.stringify(nA) !== JSON.stringify({ particle: 'minecraft:end_rod', color: '1 0.95 0.89 1', m: 10, alpha: 0,
              style: 'line', lift: 0.15, p: 1.4 })
            || nB.style !== 'line' || nB.m !== 10
            || nC.lift !== 0.15 || nC.style !== 'line' || nC.p !== 1.4
            || nD.p !== 1.4 || nD.lift !== 0.15
            || nE.style !== 'arc' || nE.group !== 'g9' || nE.lift !== 0.15 || nE.p !== 1.4) {
            console.log(`FAIL 弧线参数/校验：行=${JSON.stringify(tlbK9[0].lines)}（期望 lift=0.3/p=1.2 字面量进表达式）norm 缺省=${JSON.stringify(nA)} 非法style→${nB.style} 非法lift→${nC.lift} p=3→${nD.p}`); ok = false;
          } else {
            console.log('PASS 弧线参数 + norm 三键：lift/p 逐字进表达式与点数预算；缺省 = line/0.15/1.4；非法 style→line（其余字段保留）、非法 lift/p→回各自缺省（不冲其余字段）、group 与三键可并存');
          }
        }
      }
      // K6 和弦连线（2026-09-07c）：sfxChordPairs 单元断言 + 近/远距端到端
      {
        // 单元：近距 3→1 / 1→3 / 远距严格 1:1
        const p1 = sfxChordPairs([44, 50], [45, 50, 55], true);
        const p2 = sfxChordPairs([45], [45, 48, 52], true);
        const p3 = sfxChordPairs([45], [45, 48, 52], false);
        const p4 = sfxChordPairs([44, 50, 55], [45], true);
        const p5 = sfxChordPairs([44, 50, 55], [45], false);
        if (JSON.stringify(p1) !== JSON.stringify([[44, 45], [50, 50], [50, 55]])
          || JSON.stringify(p2) !== JSON.stringify([[45, 45], [45, 48], [45, 52]])
          || JSON.stringify(p3) !== JSON.stringify([[45, 45]])
          || JSON.stringify(p4) !== JSON.stringify([[44, 45], [50, 45], [55, 45]])
          || JSON.stringify(p5) !== JSON.stringify([[44, 45]])) {
          console.log(`FAIL sfxChordPairs 单元：p1=${JSON.stringify(p1)} p2=${JSON.stringify(p2)} p3=${JSON.stringify(p3)} p4=${JSON.stringify(p4)} p5=${JSON.stringify(p5)}`); ok = false;
        } else console.log('PASS sfxChordPairs 单元：近距 1:1+落单挂靠（1:3/3:1）、远距严格 1:1（落单不连）');
        // K6a 近距 Δt=4：MIDI式车道 [layer0, layer1, layer2]；
        //   A t0 = [44(L0), 50(L1)] → B t4 = [45(L0), 50(L1), 55(L2)]（NBS 每 (声道,tick) 至多 1 音 →
        //   和弦 = 多成员跨声道同 tick）：1:1 (44→45,L=1)、(50→50,L=0 跳过)、落单 B=55 挂靠 A=50（L=5，1:3）
        //   → 3 条真空间斜线（2026-09-10：B 端沿链前移 8 格，旧 (50→50) L=0 跳过已消失）
        const nbsK6a = makeNbs({ tempoTps: 20, songLength: 8, layers: 3, noteSpecs: [
          { tick: 0, layer: 0, instrument: 0, key: 44 },
          { tick: 0, layer: 1, instrument: 0, key: 50 },
          { tick: 4, layer: 0, instrument: 0, key: 45 },
          { tick: 4, layer: 1, instrument: 0, key: 50 },
          { tick: 4, layer: 2, instrument: 0, key: 55 },
        ]});
        const tmpK6a = 'synth_chord_near.nbs';
        writeFileSync(path.join(__dirname, tmpK6a), nbsK6a);
        const refK6 = new Map([[0, { type: 'independent', sound: true }],
          [1, { type: 'independent', sound: true }], [2, { type: 'independent', sound: true }]]);
        const rK6a = runE2E(tmpK6a, { ...k1Opts, refLayers: refK6, refLanes: [{ tracks: [0, 1, 2], start: { dz: 0, dy: 0 } }] });
        ok = verifyE2E('参考车道池·和弦连线近距', rK6a) && ok;
        const statK6a = rK6a.result.stats;
        const tlbK6a = rK6a.result.sfxTickList;
        // 独立行：t0 I(44)=(0,0,-1)、I(50)=(0,0,5)；t4 I(45)=(0,0,0)、I(50)=(0,0,5)、I(55)=(0,0,10)
        const I24 = (n) => sfxParticleCmd(0, 0, n);
        const expK6a1 = sfxConnectCmd([0, 0, -1], [8, 0, 1], Math.sqrt(65), 90, 10,
          SFX_CONNECT_DEFAULTS.m, SFX_CONNECT_DEFAULTS.alpha, SFX_CONNECT_DEFAULTS); // (44→45) Δt=4 → N0=81 cpt=⌈82/9⌉=10 P=90
        const expK6a2 = sfxConnectCmd([0, 0, 5], [8, 0, 0], 8, 81, 9,
          SFX_CONNECT_DEFAULTS.m, SFX_CONNECT_DEFAULTS.alpha, SFX_CONNECT_DEFAULTS); // (50→50 同音高) 沿链水平线 L=8 N0=80 cpt=⌈81/9⌉=9 P=81
        const expK6a3 = sfxConnectCmd([0, 0, 5], [8, 0, 5], Math.sqrt(89), 99, 11,
          SFX_CONNECT_DEFAULTS.m, SFX_CONNECT_DEFAULTS.alpha, SFX_CONNECT_DEFAULTS); // (50→55 挂靠) L=√89 → N0=95 cpt=⌈96/9⌉=11 P=99
        if (statK6a.sfxStandaloneNotes !== 5 || statK6a.sfxConnectLines !== 3
          || JSON.stringify(tlbK6a[0].lines) !== JSON.stringify([I24(-1), EXI(0, -1), I24(5), EXI(0, 5), expK6a1, expK6a2, expK6a3])
          || JSON.stringify(tlbK6a[1].lines) !== JSON.stringify([I24(0), EXI(0, 0), I24(5), EXI(0, 5), I24(10), EXI(0, 10)])) {
          console.log(`FAIL 和弦连线近距：indep=${statK6a.sfxStandaloneNotes} conn=${statK6a.sfxConnectLines} 行=${JSON.stringify(tlbK6a)}（期望 t0 [I(44),I(50),斜线(44→45),水平线(50→50),斜线(50→55 挂靠)] / t4 [I(45),I(50),I(55)]；真空间斜线：B 端沿链前移 8 格，同音高对退化为水平线）`); ok = false;
        } else {
          console.log('PASS 和弦连线近距（Δt≤32）：1:1 最近邻 + 落单音就近挂靠（1:3）；真空间斜线（同音高对 → 沿链水平线，旧 L=0 跳过消失）；和弦每音独立粒子行');
        }
        // K6b 远距 Δt=40：MIDI式车道 [layer0, layer1, layer2]；
        //   A t0 = [45(L0)] → B t40 = [45(L0), 48(L1), 52(L2)]：严格 1:1 仅 (45→45)
        //   → 真空间斜线下同音高对退化为沿链 +X 水平线（d=(80,0,0)、L=80、N0=800、cpt=⌈801/81⌉=10、P=810）→ 1 条线
        const nbsK6b = makeNbs({ tempoTps: 20, songLength: 48, layers: 3, noteSpecs: [
          { tick: 0, layer: 0, instrument: 0, key: 45 },
          { tick: 40, layer: 0, instrument: 0, key: 45 },
          { tick: 40, layer: 1, instrument: 0, key: 48 },
          { tick: 40, layer: 2, instrument: 0, key: 52 },
        ]});
        const tmpK6b = 'synth_chord_far.nbs';
        writeFileSync(path.join(__dirname, tmpK6b), nbsK6b);
        const rK6b = runE2E(tmpK6b, { ...k1Opts, refLayers: refK6, refLanes: [{ tracks: [0, 1, 2], start: { dz: 0, dy: 0 } }] });
        ok = verifyE2E('参考车道池·和弦连线远距', rK6b) && ok;
        const statK6b = rK6b.result.stats;
        const tlbK6b = rK6b.result.sfxTickList;
        const expK6b1 = sfxConnectCmd([0, 0, 0], [80, 0, 0], 80, 810, 10,
          SFX_CONNECT_DEFAULTS.m, SFX_CONNECT_DEFAULTS.alpha, SFX_CONNECT_DEFAULTS); // (45→45 同音高) Δt=40 → L=80 N0=800 cpt=⌈801/81⌉=10 P=810
        if (statK6b.sfxStandaloneNotes !== 4 || statK6b.sfxConnectLines !== 1
          || JSON.stringify(tlbK6b[0].lines) !== JSON.stringify([I24(0), EXI(0, 0), expK6b1])
          || JSON.stringify(tlbK6b[1].lines) !== JSON.stringify([I24(0), EXI(0, 0), I24(3), EXI(0, 3), I24(7), EXI(0, 7)])) {
          console.log(`FAIL 和弦连线远距：indep=${statK6b.sfxStandaloneNotes} conn=${statK6b.sfxConnectLines} 行=${JSON.stringify(tlbK6b)}（期望 conn=1：Δt=40>32 严格 1:1、(45→45) 同音高退化为沿链水平线 L=80/P=810、落单 48/52 不连）`); ok = false;
        } else {
          console.log('PASS 和弦连线远距（Δt>32）：严格 1:1、落单音不连；(45→45) 同音高对 → 沿链 +X 水平线（真空间斜线退化）');
        }
        // K6c 密集和弦边界（2026-09-10 e2e 回归 + 真空间斜线改造）：Δt=31（≤32 近距）1:3/3:1 挂靠 + Δt=33（>32）严格 1:1；
        //   同 tick 3 声部和弦 + 跨 32 边界两档（31/33）+ 落单音挂靠顺序；斜线下同音高对不再 L=0 跳过（→ 沿链水平线）
        //   t0 [44,45,48] → t4 [45]：1:1 (44→45)+落单 45→45、48→45（3 线）
        //   t4 [45] → t35 [48,50,44]：1:1 (45→44)+落单 B 45→48、45→50（3 线）
        //   t35 [44,48,50] → t37 [48]：1:1 (44→48)+落单 48→48、50→48（3 线）
        //   t37 [48] → t70 [48,50]：Δt=33 严格 1:1 仅 (48→48)（1 线落 t37，同音高水平线）、50 落单不连
        const nbsK6c = makeNbs({ tempoTps: 20, songLength: 72, layers: 4, noteSpecs: [
          { tick: 0, layer: 0, instrument: 0, key: 44 },
          { tick: 0, layer: 1, instrument: 0, key: 45 },
          { tick: 0, layer: 2, instrument: 0, key: 48 },
          { tick: 4, layer: 0, instrument: 0, key: 45 },
          { tick: 35, layer: 1, instrument: 0, key: 48 },
          { tick: 35, layer: 2, instrument: 0, key: 50 },
          { tick: 35, layer: 3, instrument: 0, key: 44 },
          { tick: 37, layer: 0, instrument: 0, key: 48 },
          { tick: 70, layer: 0, instrument: 0, key: 48 },
          { tick: 70, layer: 2, instrument: 0, key: 50 },
        ]});
        const tmpK6c = 'synth_chord_edge.nbs';
        writeFileSync(path.join(__dirname, tmpK6c), nbsK6c);
        const refK6c = new Map([[0, { type: 'independent', sound: true }],
          [1, { type: 'independent', sound: true }], [2, { type: 'independent', sound: true }],
          [3, { type: 'independent', sound: true }]]);
        const rK6c = runE2E(tmpK6c, { ...k1Opts, refLayers: refK6c, refLanes: [{ tracks: [0, 1, 2, 3], start: { dz: 0, dy: 0 } }] });
        ok = verifyE2E('参考车道池·和弦连线边界', rK6c) && ok;
        const statK6c = rK6c.result.stats;
        const tlbK6c = rK6c.result.sfxTickList;
        const I24c = (n) => sfxParticleCmd(0, 0, n);
        const connZ = (za, zb, dt) => {
          // 真空间斜线（2026-09-10）：A=(0,0,za) → B=(2Δt,0,zb)，d=[2Δt,0,zb−za]
          // 分 tick 按游戏 tick（2026-09-25 修正）：cpt=⌈(N0+1)/(2Δt+1)⌉、P=(2Δt+1)·cpt
          const d = [2 * dt, 0, zb - za], L = Math.hypot(d[0], d[1], d[2]);
          const n0 = Math.ceil(L / SFX_CONNECT_POINT_GAP);
          const cpt = Math.max(1, Math.ceil((n0 + 1) / (2 * dt + 1)));
          const P = (2 * dt + 1) * cpt;
          return sfxConnectCmd([0, 0, za], d, L, P, cpt,
            SFX_CONNECT_DEFAULTS.m, SFX_CONNECT_DEFAULTS.alpha, SFX_CONNECT_DEFAULTS);
        };
        // Z(key) = key − 45：44→−1、45→0、48→3、50→5；端点 A=(0,0,Z(ka)) → B=(2Δt,0,Z(kb))
        const eC1 = connZ(-1, 0, 4);  // 44→45 Δt=4 L=√65 P=90
        const eC2 = connZ(0, 0, 4);   // 45→45 落单 Δt=4 同音高 → 水平线 L=8 P=81
        const eC3 = connZ(3, 0, 4);   // 48→45 落单 Δt=4 L=√73 P=90
        const eC4 = connZ(0, -1, 31); // 45→44 Δt=31 L=√62.008… P=630
        const eC5 = connZ(0, 3, 31);  // 45→48 落单 Δt=31 L=√62.072… P=630
        const eC6 = connZ(0, 5, 31);  // 45→50 落单 Δt=31 L=√62.201… P=630
        const eC7 = connZ(-1, 3, 2);  // 44→48 Δt=2 L=4√2 P=60
        const eC8 = connZ(3, 3, 2);   // 48→48 落单 Δt=2 同音高 → 水平线 L=4 P=45
        const eC9 = connZ(5, 3, 2);   // 50→48 落单 Δt=2 L=√20 P=50
        const eC10 = connZ(3, 3, 33); // 48→48 Δt=33 同音高 → 水平线 L=66 P=670
        if (statK6c.sfxStandaloneNotes !== 10 || statK6c.sfxConnectLines !== 10
          || statK6c.commandBlocks !== 5 || tlbK6c.length !== 5
          || tlbK6c[0].tick !== 0 || tlbK6c[1].tick !== 4 || tlbK6c[2].tick !== 35
          || tlbK6c[3].tick !== 37 || tlbK6c[4].tick !== 70
          || JSON.stringify(tlbK6c[0].lines) !== JSON.stringify([I24c(-1), EXI(0, -1), I24c(0), EXI(0, 0), I24c(3), EXI(0, 3), eC1, eC2, eC3])
          || JSON.stringify(tlbK6c[1].lines) !== JSON.stringify([I24c(0), EXI(0, 0), eC4, eC5, eC6])
          || JSON.stringify(tlbK6c[2].lines) !== JSON.stringify([I24c(3), EXI(0, 3), I24c(5), EXI(0, 5), I24c(-1), EXI(0, -1), eC7, eC8, eC9])
          || JSON.stringify(tlbK6c[3].lines) !== JSON.stringify([I24c(3), EXI(0, 3), eC10])
          || JSON.stringify(tlbK6c[4].lines) !== JSON.stringify([I24c(3), EXI(0, 3), I24c(5), EXI(0, 5)])) {
          console.log(`FAIL 和弦连线边界：indep=${statK6c.sfxStandaloneNotes} conn=${statK6c.sfxConnectLines} CB=${statK6c.commandBlocks} 行=${JSON.stringify(tlbK6c)}（期望 10 线：Δt=4 三条 / Δt=31 三条（3:1 挂靠）/ Δt=2 三条 / Δt=33 一条（48→48 同音高水平线，50 远距落单不连）；真空间斜线下同音高对不再 L=0 跳过）`); ok = false;
        } else {
          console.log('PASS 和弦连线边界（Δt 31/33 跨 32）：近距 3:1/1:3 挂靠、远距严格 1:1（落单不连）；真空间斜线（同音高对 → 沿链 +X 水平线）；行序独立行按声部升序 + 连接线在后');
        }
      }
      // K10 和弦-弧线（2×2 组合 = MIDI式×弧线）：K6a 同几何（3 声部和弦、Δt=4），
      //    车道级 style='arc' → 3 条配对线全改弧线（端点/和弦配对逻辑与风格无关，自动成立）
      {
        const refK6K = new Map([[0, { type: 'independent', sound: true }],
          [1, { type: 'independent', sound: true }], [2, { type: 'independent', sound: true }]]);
        const nbsK10 = makeNbs({ tempoTps: 20, songLength: 8, layers: 3, noteSpecs: [
          { tick: 0, layer: 0, instrument: 0, key: 44 },
          { tick: 0, layer: 1, instrument: 0, key: 50 },
          { tick: 4, layer: 0, instrument: 0, key: 45 },
          { tick: 4, layer: 1, instrument: 0, key: 50 },
          { tick: 4, layer: 2, instrument: 0, key: 55 },
        ]});
        const tmpK10 = 'synth_chord_arc.nbs';
        writeFileSync(path.join(__dirname, tmpK10), nbsK10);
        const I24K = (n) => sfxParticleCmd(0, 0, n);
        const arcK10 = (za, zb, dt) => {   // 真空间斜线弧线：A=(0,0,za)→B=(2Δt,0,zb)
          const d = [2 * dt, 0, zb - za], L = Math.hypot(d[0], d[1], d[2]);
          const cpA = { ...SFX_CONNECT_DEFAULTS, style: 'arc' };
          const { cpt, P } = sfxConnectPacing(sfxArcLen(d, L, cpA.lift), cpA.p, dt);
          return sfxArcCmd([0, 0, za], d, L, P, cpt, cpA.m, cpA.alpha, cpA);
        };
        const rK10 = runE2E(tmpK10, { ...k1Opts, refLayers: refK6K,
          refLanes: [{ tracks: [0, 1, 2], start: { dz: 0, dy: 0 }, sfxParams: { connect: { ...SFX_CONNECT_DEFAULTS, style: 'arc' } } }] });
        ok = verifyE2E('参考车道池·和弦连线弧线', rK10) && ok;
        const statK10 = rK10.result.stats;
        const tlbK10 = rK10.result.sfxTickList;
        const aC1 = arcK10(-1, 0, 4);   // (44→45) L=√65
        const aC2 = arcK10(5, 5, 4);    // (50→50 同音高) 水平线 L=8
        const aC3 = arcK10(5, 10, 4);   // (50→55 挂靠) L=√89
        if (statK10.sfxStandaloneNotes !== 5 || statK10.sfxConnectLines !== 3
          || JSON.stringify(tlbK10[0].lines) !== JSON.stringify([I24K(-1), EXI(0, -1), I24K(5), EXI(0, 5), aC1, aC2, aC3])
          || JSON.stringify(tlbK10[1].lines) !== JSON.stringify([I24K(0), EXI(0, 0), I24K(5), EXI(0, 5), I24K(10), EXI(0, 10)])
          || !aC1.startsWith('particleex tickparameter') || !aC1.includes('pow(abs(1-t),1.4)')
          || !aC2.startsWith('particleex tickparameter') || !aC3.startsWith('particleex tickparameter')) {
          console.log(`FAIL 和弦连线弧线：indep=${statK10.sfxStandaloneNotes} conn=${statK10.sfxConnectLines} 行=${JSON.stringify(tlbK10)}（期望 t0 [I(44),I(50),弧线(44→45),弧线(50→50),弧线(50→55 挂靠)] 三条 tickparameter；t4 独立行不变）`); ok = false;
        } else {
          console.log('PASS 和弦连线弧线（MIDI式×弧线）：3 条配对线全改弧线（端点/和弦配对与风格无关），独立行不受影响；2×2 组合之 MIDI式×弧线成立');
        }
      }
      // K11 单线式-弧线（2×2 组合 = 单线式×弧线）：bound 车道 + style='arc' → 沿链 +X 弧线
      //    （端点 = 虚拟主位 (0,2,6)，B 沿 +X 前移 2Δt=4 格；对照直线场景 BC_26）
      {
        const rK11 = runE2E(tmpFile, {
          lane0: { dz: 0, dy: 0 }, refLayers: REF,
          groups: [{ layers: [0] }], groupStarts: [{ dz: 3, dy: 0 }],
          refLanes: [{ tracks: [0], type: 'bound', start: { dz: 6, dy: 1 },
            sfxParams: { connect: { ...SFX_CONNECT_DEFAULTS, style: 'arc' } } }],
        });
        ok = verifyE2E('参考车道池·单线式弧线', rK11) && ok;
        const statK11 = rK11.result.stats;
        const tlbK11 = rK11.result.sfxTickList;
        const arcB = (() => {   // 单线式弧线：A=(0,2,6)→B=(4,2,6)、L=4、Δt=2
          const d = [4, 0, 0], L = 4;
          const cpA = { ...SFX_CONNECT_DEFAULTS, style: 'arc' };
          const { cpt, P } = sfxConnectPacing(sfxArcLen(d, L, cpA.lift), cpA.p, 2);
          return sfxArcCmd([0, 2, 6], d, L, P, cpt, cpA.m, cpA.alpha, cpA);
        })();
        if (statK11.sfxBoundNotes !== 2 || statK11.sfxStandaloneNotes !== 0 || statK11.sfxConnectLines !== 1
          || tlbK11.length !== 2
          || JSON.stringify(tlbK11[0].lines) !== JSON.stringify([P0R, EX26, arcB])
          || JSON.stringify(tlbK11[1].lines) !== JSON.stringify([P0R, EX26])
          || !arcB.startsWith('particleex tickparameter minecraft:end_rod ~0 ~2 ~6')
          || !arcB.includes('pow(abs(1-t),1.4)') || arcB.includes('tickpolarparameter')) {
          console.log(`FAIL 单线式弧线：bound=${statK11.sfxBoundNotes} conn=${statK11.sfxConnectLines} 行=${JSON.stringify(tlbK11)}（期望 tick0 [绑定行, 弧线线] / tick1 [绑定行]；弧线沿链 +X、起点 (0,2,6)）`); ok = false;
        } else {
          console.log('PASS 单线式弧线（单线式×弧线）：沿链 +X 弧线（起点 = 虚拟主位 (0,2,6)）；2×2 组合之 单线式×弧线成立');
        }
      }
    }
    // J) 消失型（2026-09-07e 用户定规格：演奏 tick 前 N tick 提前出现、恰在演奏 tick 消亡）：
    //    t−N 生成 #Cube conditional 行（寿命 = 实际提前量，构建替换原型 age 字段）；钳位 t−N<0 → tick 0；
    //    门控 = effects 显式含 'vanish'（默认不勾选，opt-in）；锚点 bound=虚拟主位 / independent=车道 start。
    //    J1 默认不勾选不产；J2 bound N=10 钳位（t0 跳过 / t2 寿命 2 落 tick0）；
    //    J3 MIDI式 start 锚点 + 音高展开（演奏 tick 挂保险 remove）；J4 N=0 全跳过；
    //    J5 仅 vanish → sfxVanishTicks 支撑孤立 CB + 演奏 tick 保险 remove。
    //    2026-10-10：生成行组位并入 nbs2sfx_vanish_<t> 保险组，演奏 tick 追加 group remove 兜底清除。
    {
      // 命令字面量（与 SFX_VANISH_PROTO 逐字对照，几何写死、仅坐标段与寿命替换）
      const VANISH = (dy, dz, N) => sfxVanishCmd(0, dy, dz, N, SFX_VANISH_DEFAULTS);
      // 保险组版（2026-10-10：生成行组位并入 nbs2sfx_vanish_<t>，演奏 tick 挂 group remove 兜底）
      const VANINS = (dy, dz, N, t) => sfxVanishCmd(0, dy, dz, N, SFX_VANISH_DEFAULTS, t);
      const RMV = (t) => `particleex group remove nbs2sfx_vanish_${t}`;
      const vanLite = (dy, dz, N) => `particleex conditional minecraft:end_rod ~0 ~${dy} ~${dz} 1 0.95 0.89 1 0 0 0 0.5 0.5 0.5 '(abs(y)==0.5&!(abs(z)<0.5))|(abs(x)==0.5&(!(abs(z)<0.5)|!(abs(y)<0.5)))' 0.1 ${N} 'vy=0.05' 1.0 null`;
      // 单元：寿命字段 = age（原型索引 10 的 '20'），step '0.1' 不动 + normVanishParams 3 字段校验
      if (VANISH(2, 6, 7) !== vanLite(2, 6, 7) || !VANISH(2, 6, 7).includes(' 0.1 7 \'vy=0.05\'')
        || JSON.stringify(normVanishParams({ particle: 'minecraft:heart', color: '0.5 0.5 0.5 1', ahead: 3 }))
          !== JSON.stringify({ particle: 'minecraft:heart', color: '0.5 0.5 0.5 1', ahead: 3 })
        || normVanishParams({ particle: 'x', color: '1 0.95 0.89 1', ahead: -1 }) !== undefined
        || normVanishParams({ particle: 'x', color: '1 0.95 0.89', ahead: 1 }) !== undefined
        || normVanishParams({ particle: 'x', color: '1 0.95 0.89 2', ahead: 1 }) !== undefined
        || normVanishParams({ particle: 'x', color: '1 0.95 0.89 1', ahead: 1.5 }) !== undefined
        || normVanishParams(null) !== undefined) {
        console.log(`FAIL 消失型单元：cmd=${VANISH(2, 6, 7)}（期望 ${vanLite(2, 6, 7)}；age 字段=寿命、step 0.1 保留；normVanishParams 校验非法值 → undefined）`); ok = false;
      } else {
        console.log('PASS 消失型单元：#Cube 命令 age 字段=寿命（step 0.1 保留）、normVanishParams 3 字段校验');
      }
      // J1 默认不勾选：refLanes 无 effects（缺省 trigger/connect/background 全选、vanish 不勾选）
      //   → sfxVanishNotes=0、行与 A 场景期望逐位一致（[P0R, BC_26] / [P0R]）
      const rJ1 = runE2E(tmpFile, {
        lane0: { dz: 0, dy: 0 }, refLayers: REF,
        groups: [{ layers: [0] }], groupStarts: [{ dz: 3, dy: 0 }],
        refLanes: [{ tracks: [0], type: 'bound', start: { dz: 6, dy: 1 } }],
      });
      const statJ1 = rJ1.result.stats;
      const tlbJ1 = rJ1.result.sfxTickList;
      if (statJ1.sfxVanishNotes !== 0 || tlbJ1.length !== 2
        || JSON.stringify(tlbJ1[0].lines) !== JSON.stringify([P0R, EX26, BC_26])
        || JSON.stringify(tlbJ1[1].lines) !== JSON.stringify([P0R, EX26])) {
        console.log(`FAIL 消失型默认不勾选：vanish=${statJ1.sfxVanishNotes} 行=${JSON.stringify(tlbJ1)}（期望 0 行、行与缺省全选一致 [P0R,BC_26]/[P0R]）`); ok = false;
      } else {
        console.log('PASS 消失型默认不勾选（opt-in）：不产行、产物与缺省全选逐位一致（旧存档向后兼容）');
      }
      // J2 bound 车道 N=10 钳位：t0（life=0 跳过）/ t2 → gT=0 life=2；
      //   effects ['trigger','vanish']（无 connect → 无连接线）；行序：消失行最前（生成块在放置循环前）
      const rJ2 = runE2E(tmpFile, {
        lane0: { dz: 0, dy: 0 }, refLayers: REF,
        groups: [{ layers: [0] }], groupStarts: [{ dz: 3, dy: 0 }],
        refLanes: [{ tracks: [0], type: 'bound', start: { dz: 6, dy: 1 },
          effects: ['trigger', 'vanish'],
          sfxParams: { vanish: { particle: 'minecraft:end_rod', color: '1 0.95 0.89 1', ahead: 10 } } }],
      });
      ok = verifyE2E('参考车道池·消失型 bound 钳位', rJ2) && ok;
      const statJ2 = rJ2.result.stats;
      const tlbJ2 = rJ2.result.sfxTickList;
      if (statJ2.sfxVanishNotes !== 1 || statJ2.commandBlocks !== 2 || tlbJ2.length !== 2
        || JSON.stringify(tlbJ2[0].lines) !== JSON.stringify([VANINS(2, 6, 2, 2), P0R, EX26])
        || JSON.stringify(tlbJ2[1].lines) !== JSON.stringify([RMV(2), P0R, EX26])) {
        console.log(`FAIL 消失型 bound 钳位：vanish=${statJ2.sfxVanishNotes} CB=${statJ2.commandBlocks} 行=${JSON.stringify(tlbJ2)}（期望 t0 跳过、t2 钳位 gT=0 life=2 → tick0 [VANISH(2)@保险组, P0R, BC_26] / tick2 [保险 remove, P0R, BC_26]，锚 (0,2,6)）`); ok = false;
      } else {
        console.log('PASS 消失型 bound 钳位：t=0 无提前量跳过、t=2 提前量不足钳位 tick 0（寿命=实际提前量 2）、演奏 tick 挂保险 remove');
      }
            // J3 MIDI式 independent：锚点 = 车道 start（可拖，{dz:4,dy:2}）+ 音高展开（2026-10-10：
      //   key50 → (50−33−12)×1 = +5 → dz=9；center 12 = 距该车道中位数 47.5 最近 F#4）；
      //   effects 仅 ['vanish']（trigger 不勾 → 无独立行）→ tick0 仅消失行、tick2 挂保险 remove
      const rJ3 = runE2E(tmpFile, {
        lane0: { dz: 0, dy: 0 },
        refLayers: new Map([[0, { type: 'independent', sound: true }]]),
        groups: [{ layers: [0] }], groupStarts: [{ dz: 3, dy: 0 }],
        refLanes: [{ tracks: [0], start: { dz: 4, dy: 2 },
          effects: ['vanish'],
          sfxParams: { vanish: { particle: 'minecraft:end_rod', color: '1 0.95 0.89 1', ahead: 10 } } }],
      });
      const statJ3 = rJ3.result.stats;
      const tlbJ3 = rJ3.result.sfxTickList;
      if (statJ3.sfxVanishNotes !== 1 || statJ3.sfxStandaloneNotes !== 0
        || statJ3.commandBlocks !== 2 || statJ3.sfxEmptyTicks !== 0 || tlbJ3.length !== 2
        || JSON.stringify(tlbJ3[0].lines) !== JSON.stringify([VANINS(2, 9, 2, 2)])
        || JSON.stringify(tlbJ3[1].lines) !== JSON.stringify([RMV(2)])) {
        console.log(`FAIL 消失型 MIDI 锚点：vanish=${statJ3.sfxVanishNotes} indep=${statJ3.sfxStandaloneNotes} CB=${statJ3.commandBlocks} empty=${statJ3.sfxEmptyTicks} 行=${JSON.stringify(tlbJ3)}（期望 tick0 [VANISH(2)@ (0,2,9) 音高展开]、tick2 [保险 remove]，CB=2 演奏 tick 不再回退）`); ok = false;
      } else {
        console.log('PASS 消失型 MIDI式：锚点 = 车道 start + 音高展开（key50 → dz=9，中心 F#4）、演奏 tick 挂保险 remove（空 tick 回退让位）');
      }
      // J4 N=0：每 tick 提前量为 0 → 全跳过（无 t−N 可生成）
      const rJ4 = runE2E(tmpFile, {
        lane0: { dz: 0, dy: 0 }, refLayers: REF,
        groups: [{ layers: [0] }], groupStarts: [{ dz: 3, dy: 0 }],
        refLanes: [{ tracks: [0], type: 'bound', start: { dz: 6, dy: 1 },
          effects: ['vanish'],
          sfxParams: { vanish: { particle: 'minecraft:end_rod', color: '1 0.95 0.89 1', ahead: 0 } } }],
      });
      const statJ4 = rJ4.result.stats;
      if (statJ4.sfxVanishNotes !== 0 || rJ4.result.sfxTickList.length !== 0
        || statJ4.commandBlocks !== 0 || statJ4.sfxEmptyTicks !== 2) {
        console.log(`FAIL 消失型 N=0：vanish=${statJ4.sfxVanishNotes} 行=${rJ4.result.sfxTickList.length} CB=${statJ4.commandBlocks} empty=${statJ4.sfxEmptyTicks}（期望全跳过：0 行 0 CB、t0/t2 空 tick 回退）`); ok = false;
      } else {
        console.log('PASS 消失型 N=0：提前量为 0 → 全跳过（寿命 = 实际提前量 = 0 无意义）');
      }
            // J5 仅 vanish（trigger 不勾）：音符 t20/t40 → 生成行落 t10/t30（sfxVanishTicks 支撑孤立 CB）；
      //   演奏 tick t20/t40 挂保险 remove 行（vanish 勾选 → 恒有行 → 不再空 tick 回退）
      const nbsJ5 = makeNbs({ tempoTps: 20, songLength: 48, layers: 1, noteSpecs: [
        { tick: 20, layer: 0, instrument: 0, key: 45 },
        { tick: 40, layer: 0, instrument: 0, key: 50 },
      ]});
      const tmpJ5 = 'synth_vanish.nbs';
      writeFileSync(path.join(__dirname, tmpJ5), nbsJ5);
      const rJ5 = runE2E(tmpJ5, {
        lane0: { dz: 0, dy: 0 }, refLayers: REF,
        groups: [{ layers: [0] }], groupStarts: [{ dz: 3, dy: 0 }],
        refLanes: [{ tracks: [0], type: 'bound', start: { dz: 6, dy: 1 },
          effects: ['vanish'],
          sfxParams: { vanish: { particle: 'minecraft:end_rod', color: '1 0.95 0.89 1', ahead: 10 } } }],
      });
      ok = verifyE2E('参考车道池·消失型孤立 CB', rJ5) && ok;
      const statJ5 = rJ5.result.stats;
      const tlbJ5 = rJ5.result.sfxTickList;
      if (statJ5.sfxVanishNotes !== 2 || statJ5.commandBlocks !== 4 || statJ5.sfxEmptyTicks !== 0
        || tlbJ5.length !== 4
        || tlbJ5[0].tick !== 10 || tlbJ5[1].tick !== 20 || tlbJ5[2].tick !== 30 || tlbJ5[3].tick !== 40
        || JSON.stringify(tlbJ5[0].lines) !== JSON.stringify([VANINS(2, 6, 10, 20)])
        || JSON.stringify(tlbJ5[1].lines) !== JSON.stringify([RMV(20)])
        || JSON.stringify(tlbJ5[2].lines) !== JSON.stringify([VANINS(2, 6, 10, 40)])
        || JSON.stringify(tlbJ5[3].lines) !== JSON.stringify([RMV(40)])) {
        console.log(`FAIL 消失型孤立 CB：vanish=${statJ5.sfxVanishNotes} CB=${statJ5.commandBlocks} empty=${statJ5.sfxEmptyTicks} 行=${JSON.stringify(tlbJ5)}（期望 行落 t10/t30 各 [VANISH(10)@保险组]、t20/t40 各 [保险 remove]，CB=4）`); ok = false;
      } else {
        console.log('PASS 消失型 sfxVanishTicks 支撑孤立 CB：生成 tick（无参考音符）自持 function/CB，演奏 tick 挂保险 remove（恒有行、不回退）');
      }
      // L) 背景型（2026-09-10 实现：按乐曲小节间隔周期性激活，与具体音符无关，铺底氛围）：
      //    小节长 = 拍号×18.125 tick 取整（4/4→73、3/4→54）；行 = 用户全文命令（trim 后逐字）；
      //    门控 = effects 含 'background'（缺省 = 勾选）+ 模板非空 → 旧存档/未填模板产物逐位不变；
      //    行落 tick 0/barLen/2·barLen…，sfxBackgroundTicks 支撑轨道 0 CB。
      {
        // BG_CMD 用合法 normal 形态（2026-10-10 并行会话实锤：模组命令树**无 bg 子命令**，
        //   `particleex bg …` 在游戏内报「未知子命令」；旧 BG_CMD 退化为非法样例仅用于警告断言；
        //   预览引擎全链路验证过（errors=0/spawned=100）——alpha 修正为 1（0 = 透明不可见）
        const BG_CMD = 'particleex normal minecraft:portal ~ ~0.5 ~ 0.5 0.1 0.1 1 0 0 0 1 1 1 100 10 null 1.0 null';
        const BG_BAD = 'particleex bg minecraft:portal ~ ~0.5 ~ 0.5 0.1 0.1 0 0 0 0 10 0.4 1.0 null';
        const REFIND = new Map([[0, { type: 'independent', sound: true }]]);
        // L1 单元：sfxBarLen 拍号映射 + 非法兜底；sfxNormBackground trim/空/类型
        if (sfxBarLen({ timeSignature: 4 }) !== 73 || sfxBarLen({ timeSignature: 3 }) !== 54
          || sfxBarLen({ timeSignature: 0 }) !== 73 || sfxBarLen({}) !== 73
          || sfxNormBackground('  ' + BG_CMD + '  ') !== BG_CMD
          || sfxNormBackground('') !== null || sfxNormBackground('   ') !== null
          || sfxNormBackground(null) !== null || sfxNormBackground(123) !== null) {
          console.log(`FAIL 背景型单元：barLen(4)=${sfxBarLen({ timeSignature: 4 })} barLen(3)=${sfxBarLen({ timeSignature: 3 })}（期望 73/54；非法拍号 → 73）normBg 空/非字符串 → null`); ok = false;
        } else {
          console.log('PASS 背景型单元：sfxBarLen 拍号×18.125 取整（4→73、3→54、非法→73）+ sfxNormBackground trim/空/类型校验');
        }
        // L2 默认不产：refLane 无 background 文本（J1 配置）→ sfxBackgroundNotes=0、行与 A 场景逐位一致
        const rL2 = runE2E(tmpFile, {
          lane0: { dz: 0, dy: 0 }, refLayers: REF,
          groups: [{ layers: [0] }], groupStarts: [{ dz: 3, dy: 0 }],
          refLanes: [{ tracks: [0], type: 'bound', start: { dz: 6, dy: 1 } }],
        });
        const statL2 = rL2.result.stats;
        const tlbL2 = rL2.result.sfxTickList;
        if (statL2.sfxBackgroundNotes !== 0 || tlbL2.length !== 2
          || JSON.stringify(tlbL2[0].lines) !== JSON.stringify([P0R, EX26, BC_26])
          || JSON.stringify(tlbL2[1].lines) !== JSON.stringify([P0R, EX26])) {
          console.log(`FAIL 背景型默认不产：bg=${statL2.sfxBackgroundNotes} 行=${JSON.stringify(tlbL2)}（期望 0 行、行与缺省一致 [P0R,BC_26]/[P0R]）`); ok = false;
        } else {
          console.log('PASS 背景型默认不产（模板留空）：不产行、产物与未实现时逐位一致（旧存档向后兼容）');
        }
        // L2b 非法子命令警告（2026-10-10）：模板 `particleex bg …` 不在模组合法子命令集 →
        //   行照常生成（全文透传语义不变）+ 生成明细一次性警告「不在模组合法子命令集」
        const rL2b = runE2E(tmpFile, {
          lane0: { dz: 0, dy: 0 }, refLayers: REF,
          groups: [{ layers: [0] }], groupStarts: [{ dz: 3, dy: 0 }],
          refLanes: [{ tracks: [0], type: 'bound', start: { dz: 6, dy: 1 },
            sfxParams: { background: BG_BAD } }],
        });
        const statL2b = rL2b.result.stats;
        if (statL2b.sfxBackgroundNotes !== 1
          || !statL2b.discardedDetails.some(d => d.includes('不在模组合法子命令集') && d.includes('bg'))) {
          console.log(`FAIL 背景型非法子命令警告：bg=${statL2b.sfxBackgroundNotes} 明细=${JSON.stringify(statL2b.discardedDetails)}`); ok = false;
        } else {
          console.log('PASS 背景型非法子命令警告：`particleex bg` 模板行照常透传 + 明细提示「不在模组合法子命令集」（游戏内会报未知子命令）');
        }
        // L3 e2e 4/4（barLen=73）：3 小节内音符 t0/t100/t200 → 背景行落 tick 0/73/146（219 ≥ nTicks=209 不产）；
        //   tick0 行序 = [背景行, 绑定行, 连接线]（背景块在绑定行段之前；bound 车道 connect 缺省开 → t0→t100 连接线 Δt=100）；CB = {0,73,100,146,200} 共 5
        const BC_100 = boundConn(2, 6, 100);   // (0,2,6) 沿 X 200 格
        const nbsL3 = makeNbs({ tempoTps: 20, songLength: 208, layers: 1, noteSpecs: [
          { tick: 0, layer: 0, instrument: 0, key: 45 },
          { tick: 100, layer: 0, instrument: 0, key: 50 },
          { tick: 200, layer: 0, instrument: 0, key: 45 },
        ]});
        writeFileSync(path.join(__dirname, 'synth_bg.nbs'), nbsL3);
        const rL3 = runE2E('synth_bg.nbs', {
          lane0: { dz: 0, dy: 0 }, refLayers: REF,
          groups: [{ layers: [0] }], groupStarts: [{ dz: 3, dy: 0 }],
          refLanes: [{ tracks: [0], type: 'bound', start: { dz: 6, dy: 1 },
            sfxParams: { background: BG_CMD } }],
        });
        ok = verifyE2E('参考车道池·背景型 4/4', rL3) && ok;
        const statL3 = rL3.result.stats;
        const tlbL3 = rL3.result.sfxTickList;
        if (statL3.sfxBackgroundNotes !== 3 || statL3.commandBlocks !== 5
          || statL3.sfxEmptyTicks !== 0 || tlbL3.length !== 5
          || tlbL3[0].tick !== 0 || tlbL3[1].tick !== 73 || tlbL3[2].tick !== 100
          || tlbL3[3].tick !== 146 || tlbL3[4].tick !== 200
          || JSON.stringify(tlbL3[0].lines) !== JSON.stringify([BG_CMD, P0R, EX26, BC_100])
          || JSON.stringify(tlbL3[1].lines) !== JSON.stringify([BG_CMD])
          || JSON.stringify(tlbL3[3].lines) !== JSON.stringify([BG_CMD])
          || JSON.stringify(tlbL3[2].lines) !== JSON.stringify([P0R, EX26, BC_100])
          || JSON.stringify(tlbL3[4].lines) !== JSON.stringify([P0R, EX26])) {
          console.log(`FAIL 背景型 4/4 e2e：bg=${statL3.sfxBackgroundNotes} CB=${statL3.commandBlocks} empty=${statL3.sfxEmptyTicks} 行=${JSON.stringify(tlbL3)}（期望 bg=3 落 t0/73/146、CB=5、tick0 [BG,P0R]、小节空 tick [BG] 自持 CB）`); ok = false;
        } else {
          console.log('PASS 背景型 4/4 e2e：行落 tick 0/73/146（小节长 73）、sfxBackgroundTicks 支撑孤立 CB、tick0 行序 [背景,绑定]');
        }
        // L4 显式取消勾选背景型（effects 无 background，trigger/connect 显式开启）+ 模板有值 → 不产（勾选门控）
        const rL4 = runE2E(tmpFile, {
          lane0: { dz: 0, dy: 0 }, refLayers: REF,
          groups: [{ layers: [0] }], groupStarts: [{ dz: 3, dy: 0 }],
          refLanes: [{ tracks: [0], type: 'bound', start: { dz: 6, dy: 1 },
            effects: ['trigger', 'connect'],
            sfxParams: { background: BG_CMD } }],
        });
        const statL4 = rL4.result.stats;
        if (statL4.sfxBackgroundNotes !== 0 || JSON.stringify(rL4.result.sfxTickList) !== JSON.stringify(tlbL2)) {
          console.log(`FAIL 背景型取消勾选：bg=${statL4.sfxBackgroundNotes} 行=${JSON.stringify(rL4.result.sfxTickList)}（期望 0 行、行与 L2 逐位一致）`); ok = false;
        } else {
          console.log('PASS 背景型显式取消勾选：模板有值也不产（门控 = 勾选 ∧ 模板非空）');
        }
        // L5 3/4 拍号（barLen=54）：音符 t0/t100、songLength=120 → 小节 tick 0/54/108（162 ≥ nTicks=121 不产）
        const nbsL5 = makeNbs({ tempoTps: 20, songLength: 120, layers: 1, timeSig: 3, noteSpecs: [
          { tick: 0, layer: 0, instrument: 0, key: 45 },
          { tick: 100, layer: 0, instrument: 0, key: 50 },
        ]});
        writeFileSync(path.join(__dirname, 'synth_bg_34.nbs'), nbsL5);
        const rL5 = runE2E('synth_bg_34.nbs', {
          lane0: { dz: 0, dy: 0 }, refLayers: REF,
          groups: [{ layers: [0] }], groupStarts: [{ dz: 3, dy: 0 }],
          refLanes: [{ tracks: [0], type: 'bound', start: { dz: 6, dy: 1 },
            sfxParams: { background: BG_CMD } }],
        });
        const statL5 = rL5.result.stats;
        const tlbL5 = rL5.result.sfxTickList;
        if (statL5.sfxBackgroundNotes !== 3 || statL5.commandBlocks !== 4
          || tlbL5.length !== 4
          || tlbL5[0].tick !== 0 || tlbL5[1].tick !== 54 || tlbL5[2].tick !== 100 || tlbL5[3].tick !== 108
          || JSON.stringify(tlbL5[0].lines) !== JSON.stringify([BG_CMD, P0R, EX26, BC_100])
          || JSON.stringify(tlbL5[1].lines) !== JSON.stringify([BG_CMD])
          || JSON.stringify(tlbL5[2].lines) !== JSON.stringify([P0R, EX26])
          || JSON.stringify(tlbL5[3].lines) !== JSON.stringify([BG_CMD])) {
          console.log(`FAIL 背景型 3/4 e2e：bg=${statL5.sfxBackgroundNotes} CB=${statL5.commandBlocks} 行=${JSON.stringify(tlbL5)}（期望 barLen=54 → 行落 0/54/108、CB=4）`); ok = false;
        } else {
          console.log('PASS 背景型 3/4 拍号：小节长 54（3×18.125 取整）→ 行落 0/54/108');
        }
        // N) 粒子组名（2026-09-10：particleex 命令组位开放为车道级可选参数，缺省保持 null）：
        //    触发型（group 附加在 5 字段模板上，仅 tail 末 token = null 时替换组位）/
        //    连接型（sfxConnectCmd 末位）/ 消失型（sfxVanishCmd 索引 13）
        {
          const CG = 'cg1', VG = 'vg1', TG = 'tg1';
          // N1 单元：三处组位写入 + 校验规则（多 token/非字符串组名 → 丢弃该字段）
          const connG = sfxConnectCmd([0, 0, 0], [2, 0, 0], 2, 5, 3, 10, 0, { ...SFX_CONNECT_DEFAULTS, group: CG });   // cpt=3（本用例只断言组位，几何不参与）
          const connG0 = sfxConnectCmd([0, 0, 0], [2, 0, 0], 2, 5, 3, 10, 0, SFX_CONNECT_DEFAULTS);
          const connAG = sfxArcCmd([0, 0, 0], [2, 0, 0], 2, 5, 3, 10, 0, { ...SFX_CONNECT_DEFAULTS, style: 'arc', group: CG });   // 组名-弧线（2026-09-28）
          const vanG = sfxVanishCmd(0, 2, 6, 9, { ...SFX_VANISH_DEFAULTS, ahead: 9, group: VG });
          const tgBase = { ...SFX_PARTICLE_FIELDS };
          const tgCmd = sfxParticleCmdWithGroup(0, 2, 6, { ...tgBase, group: TG }, TG);
          const tgPlain = sfxParticleCmdWithGroup(0, 2, 6, tgBase, undefined);
          const tailNoNull = { ...tgBase, tail: '1 0.95 0.89 1 0 0 0 -10 10 0.1 20 1.0 end' };
          const tgIgnored = sfxParticleCmdWithGroup(0, 2, 6, { ...tailNoNull, group: TG }, TG);
          // 校验规则：非字符串/空组名 → 忽略（不存该字段，返回 5 字段对象）；含空白（多 token）→ 整模板无效（undefined）
          if (connG.slice(-3) !== CG
            || connAG.slice(-3) !== CG
            || connG0.slice(-4) !== 'null'
            || vanG.slice(-3) !== VG || tgCmd.slice(-3) !== TG
            || tgPlain !== sfxParticleCmdFromParts(0, 2, 6, tgBase)
            || tgIgnored !== sfxParticleCmdFromParts(0, 2, 6, tailNoNull)
            || normSfxParams({ ...tgBase, group: 'a b' }) !== undefined
            || JSON.stringify(normSfxParams({ ...tgBase, group: 5 })) !== JSON.stringify(normSfxParams(tgBase))
            || normSfxParams({ ...tgBase, group: '' }) === undefined
            || normSfxParams({ ...tgBase, group: TG }).group !== TG
            || normConnectParams({ ...SFX_CONNECT_DEFAULTS, group: 'x y' }) !== undefined
            || normConnectParams({ ...SFX_CONNECT_DEFAULTS, group: CG }).group !== CG
            || normConnectParams({ ...SFX_CONNECT_DEFAULTS, style: 'arc', group: CG }).group !== CG
            || normVanishParams({ particle: 'minecraft:end_rod', color: '1 0.95 0.89 1', ahead: 1, group: VG }).group !== VG
            || normVanishParams({ particle: 'minecraft:end_rod', color: '1 0.95 0.89 1', ahead: 1, group: '' }) === undefined) {
            console.log(`FAIL 组名单元：conn=${connG} connArc=${connAG} van=${vanG} tg=${tgCmd}（期望 conn/弧线/van/tg 末位分别 ${CG}/${CG}/${VG}/${TG}、缺省 null；tail 末 token 非 null 时不替换；非字符串/空组名忽略、多 token → 整模板无效）`); ok = false;
          } else {
            console.log('PASS 组名单元：触发/连接/消失三命令组位写入（缺省 null，弧线同直线的组位语义）、tail 末 token 非 null 时忽略、校验规则（单 token）');
          }
          // N2 e2e 触发型：bound 车道 + 完整 5 字段模板（= 默认命令拆分）+ group → 绑定行组位 = tg1
          const rN2 = runE2E(tmpFile, {
            lane0: { dz: 0, dy: 0 }, refLayers: REF,
            groups: [{ layers: [0] }], groupStarts: [{ dz: 3, dy: 0 }],
            refLanes: [{ tracks: [0], type: 'bound', start: { dz: 6, dy: 1 },
              sfxParams: { ...SFX_PARTICLE_FIELDS, group: TG } }],
          });
          const tlbN2 = rN2.result.sfxTickList;
          const expN2 = sfxParticleCmdWithGroup(0, 2, 6, { ...SFX_PARTICLE_FIELDS, group: TG }, TG);
          if (!expN2.endsWith(' ' + TG) || tlbN2.length !== 2
            || JSON.stringify(tlbN2[0].lines) !== JSON.stringify([expN2, EX26, BC_26])
            || JSON.stringify(tlbN2[1].lines) !== JSON.stringify([expN2, EX26])) {
            console.log(`FAIL 组名 e2e 触发型：行=${JSON.stringify(tlbN2)}（期望绑定行组位 ${TG}、连接线不受触发模板组名影响仍默认命令）`); ok = false;
          } else {
            console.log('PASS 组名 e2e 触发型：绑定行按本车道模板 + 组名生成（组位末 token 替换），连接线不受影响');
          }
          // N3 e2e 消失型：vanish.group → 生成行组位 = vg1|nbs2sfx_vanish_<t>（用户组与保险组并存，2026-10-10）
          //   （bound t20/t40、N=10 → 行落 t10/t30，演奏 tick 挂保险 remove）
          const nbsN3 = makeNbs({ tempoTps: 20, songLength: 52, layers: 1, noteSpecs: [
            { tick: 20, layer: 0, instrument: 0, key: 45 },
            { tick: 40, layer: 0, instrument: 0, key: 50 },
          ]});
          const tmpN3 = 'synth_vanish_g.nbs';
          writeFileSync(path.join(__dirname, tmpN3), nbsN3);
          const rN3 = runE2E(tmpN3, {
            lane0: { dz: 0, dy: 0 }, refLayers: REF,
            groups: [{ layers: [0] }], groupStarts: [{ dz: 3, dy: 0 }],
            refLanes: [{ tracks: [0], type: 'bound', start: { dz: 6, dy: 1 },
              effects: ['vanish'],
              sfxParams: { vanish: { particle: 'minecraft:end_rod', color: '1 0.95 0.89 1', ahead: 10, group: VG } } }],
          });
          ok = verifyE2E('参考车道池·消失型组名', rN3) && ok;
          const statN3 = rN3.result.stats;
          const tlbN3 = rN3.result.sfxTickList;
          const expN3a = sfxVanishCmd(0, 2, 6, 10, { ...SFX_VANISH_DEFAULTS, ahead: 10, group: VG }, 20);
          const expN3b = sfxVanishCmd(0, 2, 6, 10, { ...SFX_VANISH_DEFAULTS, ahead: 10, group: VG }, 40);
          if (statN3.sfxVanishNotes !== 2 || tlbN3.length !== 4
            || JSON.stringify(tlbN3[0].lines) !== JSON.stringify([expN3a])
            || JSON.stringify(tlbN3[1].lines) !== JSON.stringify([RMV(20)])
            || JSON.stringify(tlbN3[2].lines) !== JSON.stringify([expN3b])
            || JSON.stringify(tlbN3[3].lines) !== JSON.stringify([RMV(40)])) {
            console.log(`FAIL 组名 e2e 消失型：vanish=${statN3.sfxVanishNotes} 行=${JSON.stringify(tlbN3)}（期望 t10/t30 各 [vanish 组位 ${VG}|保险组]、t20/t40 各 [保险 remove]）`); ok = false;
          } else {
            console.log(`PASS 组名 e2e 消失型：生成行组位 = ${VG}|nbs2sfx_vanish_<t>（用户组与保险组并存）、演奏 tick 挂保险 remove`);
          }
        }
      }
    }
  } catch (e) {
    console.log('FAIL 参考车道池异常:', e.stack || e.message);
    ok = false;
  }
}

// ===== 场景 L：自定义乐器资源包 playsound（2026-09-29 用户定）=====
// L1 零回归护栏（未配置 → 产物逐位一致）/ L2 代位+行字面 / L3 非法 ID / L4 持久化往返
{
  const api = context.window.__NBS2SCHEMATIC;
  const normSid = api.sfxNormSoundId, psCmd = api.sfxPlaysoundCmd, INSTR = api.INSTRUMENT_BLOCKS;
  const CI = [{ name: 'MySynth', soundFile: 'my_synth.ogg', pitch: 12, pressKey: false }];
  const notes = [
    { tick: 0, layer: 0, instrument: 16, key: 45 },   // 目标乐器：F#4 → pitch 1.00
    { tick: 2, layer: 0, instrument: 0, key: 42 },    // 普通乐器（harp）：不受影响
    { tick: 4, layer: 0, instrument: 16, key: 33 },   // 域内最低 → 0.5
    { tick: 6, layer: 0, instrument: 16, key: 57 },   // 域内最高 → 2
    { tick: 8, layer: 0, instrument: 16, key: 70 },   // 越界 → 不产 playsound
  ];
  const opt = (settings) => ({
    lane0: { dz: 0, dy: 0 },
    groups: [{ layers: [0] }], groupStarts: [{ dz: 3, dy: 0 }],
    refLanes: null, refLayers: new Map(),
    ...(settings ? { settings } : {}),
  });
  try {
    // --- 命令纯函数字面（2026-09-29 改命令方块直写：无 execute 前缀；pitch 经 sfxNum 去浮点噪声：整值无小数位） ---
    if (psCmd('music:test', 100, 45) !== 'playsound music:test master @a ~ ~ ~ 1.00 1') {
      console.log(`FAIL L 命令字面：${psCmd('music:test', 100, 45)}`); ok = false;
    } else console.log('PASS L 命令字面：playsound music:test … 1.00 1（velocity=100/key=45，无斜杠直写 Command）');
    if (psCmd('music:test', 127, 57) !== 'playsound music:test master @a ~ ~ ~ 1.27 2'
      || psCmd('music:test', 50, 33) !== 'playsound music:test master @a ~ ~ ~ 0.50 0.5') {
      console.log('FAIL L 音高/音量映射：key 33/45/57 → 0.5/1.0/2.0、velocity 50/127 → 0.50/1.27'); ok = false;
    } else console.log('PASS L 音高/音量映射：key 33/45/57 → 0.5/1.0/2.0、velocity 50/127 → 0.50/1.27');
    if (normSid('music:my-synth') !== 'music:my-synth' || normSid('  music:test  ') !== 'music:test'
      || normSid('bad id') !== null || normSid('nospace') !== null || normSid('a: b') !== null
      || normSid('a:b:c') !== null || normSid('') !== null || normSid(16) !== null) {
      console.log('FAIL L sfxNormSoundId 边界（空格/无冒号/多冒号/空/非字符串）'); ok = false;
    } else console.log('PASS L sfxNormSoundId 边界：合法 trim、非法（空格/无冒号/多冒号/空/非字符串）→ null');
    // --- 文件 ---
    const nbs = makeNbs({ layers: 1, songLength: 12, noteSpecs: notes, customInstruments: CI });
    const f = 'synth_psound.nbs';
    writeFileSync(path.join(__dirname, f), nbs);
    const song = api.parseNBS(new Uint8Array(nbs));
    if (song.defaultInstruments !== 16 || song.customInstruments.length !== 1 || song.customInstruments[0].name !== 'MySynth') {
      console.log(`FAIL L 解析自定义乐器：${JSON.stringify(song.customInstruments)}`); ok = false;
    } else console.log('PASS L 解析：defaultInstruments=16、自定义乐器 #16 MySynth');
    // --- L1 零回归护栏：soundIdMap 空 → 与未注入自定义乐器的同形状歌曲逐位一致 ---
    const nbsPlain = makeNbs({ layers: 1, songLength: 12, noteSpecs: notes });
    writeFileSync(path.join(__dirname, 'synth_psound_plain.nbs'), nbsPlain);
    const rCfg = runE2E(f, opt({ soundIdMap: new Map() }));
    const rPlain = runE2E('synth_psound_plain.nbs', opt());
    const plainStats = { ...rPlain.result.stats, discardedDetails: rPlain.result.stats.discardedDetails.map(s => s.replace(/#ID 16 /, '#ID 0 ')) };
    const cfgStats = { ...rCfg.result.stats, discardedDetails: rCfg.result.stats.discardedDetails.map(s => s.replace(/#ID 16 /, '#ID 0 ')) };
    const eqPacked = (p1, p2) => p1.bits === p2.bits
      && Buffer.compare(Buffer.from(p1.longs.buffer, p1.longs.byteOffset, p1.longs.byteLength),
                        Buffer.from(p2.longs.buffer, p2.longs.byteOffset, p2.longs.byteLength)) === 0;
    if (!eqPacked(rPlain.packed, rCfg.packed)
      || JSON.stringify(rPlain.palette) !== JSON.stringify(rCfg.palette)
      || JSON.stringify(plainStats) !== JSON.stringify(cfgStats)
      || JSON.stringify(rPlain.result.geometry) !== JSON.stringify(rCfg.result.geometry)
      || JSON.stringify(rPlain.result.tileEntities) !== JSON.stringify(rCfg.result.tileEntities)) {
      console.log('FAIL L1 零回归：空 soundIdMap 产物与无自定义乐器产物不一致'); ok = false;
    } else console.log('PASS L1 零回归护栏：空 soundIdMap → 产物（packed/palette/stats/geometry/TE）逐位一致');
    // --- L2 配置 music:test（#16）：playsound 命令方块直写（2026-09-29 用户定） ---
    const r = runE2E(f, opt({ soundIdMap: new Map([[16, 'music:test']]) }));
    ok = verifyE2E('L playsound 代位（CB 直写+TE、无 litematic 结构异常）', r) && ok;
    const { result } = r;
    const grid = result.grid, palette = r.palette, g = result.geometry;
    const cellAt = (x, y, z) => (x < 0 || x >= grid.sx || y < 0 || y >= grid.sy || z < 0 || z >= grid.sz)
      ? null : palette[grid.data[(y * grid.sz + z) * grid.sx + x]];
    const zcG = 3 + g.zOffset; // 组车道 dz=3 → 网格 z（CB 在轨道 0 → 用 g.zOffset）
    const psTe = (x, y, z, cmd) => (cellAt(x, y, z) === api.SFX_CB_STATE
      && result.tileEntities.some(e => e.x === x && e.y === y && e.z === z && e.Command === cmd));
    const exp0 = psCmd('music:test', 100, 45), exp4 = psCmd('music:test', 100, 33), exp6 = psCmd('music:test', 100, 57);
    // 函数管线不再承载 playsound 行：无参考声道 → sfxTickList 空、不产 <t>.mcfunction
    const tl = result.sfxTickList;
    if (tl.length !== 0) {
      console.log(`FAIL L2 函数管线：sfxTickList 应为空（playsound 已直写 Command），实际 ${JSON.stringify(tl)}`); ok = false;
    } else console.log('PASS L2 函数管线：playsound 不再进 <t>.mcfunction（无参考声道时 sfxTickList 空）');
    // CB 直写：t0/t4/t6 代位格正上方（yb+2，随代位所在链——本场景 = 组车道 zc=3 → 网格 zcG）各 1 个，
    //   Command = playsound 裸命令；t8 越界无 CB
    if (!psTe(1, 2, zcG, exp0) || !psTe(9, 2, zcG, exp4) || !psTe(13, 2, zcG, exp6)
      || result.tileEntities.length !== 3) {
      console.log(`FAIL L2 CB 直写：t0/t4/t6 @X=1/9/13 yb+2（组车道 z=${zcG}）应各有 CB（TE=${JSON.stringify(result.tileEntities)}）`); ok = false;
    } else if (psTe(17, 2, zcG, 'any')) {
      console.log('FAIL L2 越界：tick 8（key 越界）代位格正上方不应有 CB'); ok = false;
    } else if (cellAt(17, 1, zcG) !== 'minecraft:redstone_wire' || cellAt(17, 0, zcG) !== 'minecraft:snow_block') {
      console.log(`FAIL L2 越界代位格 @X=17：${cellAt(17, 1, zcG)} / ${cellAt(17, 0, zcG)}（期望红石粉+雪块）`); ok = false;
    } else console.log('PASS L2 CB 直写：t0/t4/t6 代位格正上方各 1 CB（Command = playsound 逐 tick 字面）、t8 越界无 CB（代位照放粉+雪块）');
    // 代位格：t0 主位 X=1 上方 = 红石粉（**无** note_block）；主位底座 = 雪块（统一，**无** function CB）
    if (cellAt(1, 1, g.zOffset) !== 'minecraft:redstone_wire' || cellAt(1, 0, g.zOffset) !== 'minecraft:snow_block'
      || cellAt(9, 0, g.zOffset) !== 'minecraft:snow_block' || cellAt(13, 0, g.zOffset) !== 'minecraft:snow_block') {
      console.log(`FAIL L2 代位格：X=1 上层 = ${cellAt(1, 1, g.zOffset)}（期望红石粉）/ 主位底座 = ${cellAt(1, 0, g.zOffset)}/${cellAt(9, 0, g.zOffset)}/${cellAt(13, 0, g.zOffset)}（期望雪块）`); ok = false;
    } else {
      const harpNote = 'minecraft:note_block[instrument=harp,note=9,powered=false]';
      const harpXs = [];
      for (let x = 4; x <= 7; x++) if (cellAt(x, 1, zcG) === harpNote) harpXs.push(x);
      if (harpXs.length === 1) console.log(`PASS L2 代位格：X=1 上层红石粉 + 主位底座雪块（无音符盒/无 function CB）；tick 2 harp 音符盒在 X=${harpXs[0]}（组车道 z=${zcG}，不受影响）`);
      else { console.log(`FAIL L2 普通乐器 tick 2：harp 盒定位 ${JSON.stringify(harpXs)}（期望恰 1 个）`); ok = false; }
    }
    // 计数：代位 3 + 越界 1 = discarded 4；CB 3 个全为 playsound 直写（无节奏参考 CB）
    const st2 = result.stats;
    if (st2.playsoundNotes !== 3 || st2.noteBlocks !== 1 || st2.notesPlaced !== 1 || st2.notesDiscarded !== 4 || st2.commandBlocks !== 3) {
      console.log(`FAIL L2 计数：playsound=${st2.playsoundNotes} noteBlocks=${st2.noteBlocks} placed=${st2.notesPlaced} discarded=${st2.notesDiscarded} cb=${st2.commandBlocks}（期望 3/1/1/4/3）`); ok = false;
    } else console.log('PASS L2 计数：playsoundNotes=3、noteBlocks=1（harp）、notesDiscarded=4（代位 3 + 越界 1）、CB=3（全为 playsound 直写）');
    // --- L3 非法 ID（含空格，UI 拒写）→ 行为同未配置 ---
    const rBad = runE2E(f, opt({ soundIdMap: new Map([[16, 'bad id']]) }));
    if (rBad.result.stats.playsoundNotes !== 0 || rBad.result.sfxTickList.length > 0 || rBad.result.tileEntities.length > 0
      || !eqPacked(rPlain.packed, rBad.packed)) {
      console.log(`FAIL L3 非法 ID：playsound=${rBad.result.stats.playsoundNotes} 行=${rBad.result.sfxTickList.length}（期望同未配置）`); ok = false;
    } else console.log('PASS L3 非法 ID（含空格）：norm null → 行为同未配置（产物逐位一致）');
    // --- L4 持久化往返（saveStateNow 载荷 + applySavedState 校验）---
    // saveStateNow 需 AppState.song + fileBytes（stateKey 哈希用）；直接换入本段歌曲、断言后恢复
    const keep4 = context.window.__NBS2SCHEMATIC.state;
    const prevSong = keep4.song, prevFileBytes = keep4.fileBytes;
    const prevSi = keep4.settings.soundIdMap.get(16);
    keep4.song = song;
    keep4.fileBytes = new Uint8Array(nbs);
    keep4.settings.soundIdMap.set(16, 'music:test');
    api.saveStateNow();
    const raw = context.localStorage.getItem(context.stateKey(song));
    const p4 = raw && JSON.parse(raw);
    if (!p4 || !Array.isArray(p4.settings.soundIdMap) || JSON.stringify(p4.settings.soundIdMap) !== JSON.stringify([[16, 'music:test']])) {
      console.log(`FAIL L4 载荷：${p4 && JSON.stringify(p4.settings)}`); ok = false;
    } else console.log('PASS L4 载荷：settings.soundIdMap = [[16,"music:test"]]');
    // 校验：完整载荷 + 混入非法值（含空格）→ 合法保留、非法剔除
    const testSaved4 = JSON.parse(JSON.stringify(p4));
    testSaved4.settings.soundIdMap = [[16, 'music:test'], [17, 'bad id'], [18, 'ns:ok-1']];
    context.applySavedState(song, testSaved4);
    const sm4 = keep4.settings.soundIdMap;
    if (sm4.get(16) !== 'music:test' || sm4.has(17) || sm4.get(18) !== 'ns:ok-1') {
      console.log(`FAIL L4 校验：${JSON.stringify([...sm4.entries()])}`); ok = false;
    } else {
      keep4.settings.soundIdMap.delete(17); keep4.settings.soundIdMap.delete(18);
      if (prevSi === undefined) keep4.settings.soundIdMap.delete(16); else keep4.settings.soundIdMap.set(16, prevSi);
      console.log('PASS L4 校验：合法保留、非法值（含空格）剔除（16/18 保留、17 剔除）');
    }
    keep4.song = prevSong;
    keep4.fileBytes = prevFileBytes;
  } catch (e) {
    console.log('FAIL 场景 L 异常:', e.stack || e.message); ok = false;
  }
}

// ===== 场景 M：粒子歌词 LRC/纯文本解析纯函数（2026-10-06 用户定）=====
// tempo = NBS 语义 ticks/秒（parseNBS：u16/100.0）；秒 → tick = round(sec × tempo)
{
  const api = context.window.__NBS2SCHEMATIC;
  const parse = api.lyricParse, normL = api.normLyricSettings;
  try {
    // --- M1 标准 LRC：换算 / 缺省 end=下一句 start / 末句 end=min(下一句 start, 曲长) ---
    const r1 = parse('[00:00.50]你好世界\n[00:01.20]第二段\n[00:02.00]最后\n', 10, 100);
    const t1 = r1.lines.map(l => [l.start, l.end, l.text]);
    if (JSON.stringify(t1) !== JSON.stringify([[5, 12, '你好世界'], [12, 20, '第二段'], [20, 100, '最后']])
      || r1.warnings.length !== 0) {
      console.log(`FAIL M1 标准 LRC：${JSON.stringify(t1)} w=${JSON.stringify(r1.warnings)}`); ok = false;
    } else console.log('PASS M1 标准 LRC：0.50/1.20/2.00s @10t/s → 5/12/20 tick、缺省 end、末句 end=曲长 100');
    // --- M2 一行多时间戳 + 元数据行跳过（10 t/s：0/2/4s → 0/20/40 tick，S=50）---
    const r2 = parse('[ar:Test]艺人\n[00:00.00][00:02.00]同一句\n[ti:歌名]\n[00:04.00]第三句\n', 10, 50);
    const t2 = r2.lines.map(l => [l.start, l.end, l.text]);
    if (JSON.stringify(t2) !== JSON.stringify([[0, 20, '同一句'], [20, 40, '同一句'], [40, 50, '第三句']])) {
      console.log(`FAIL M2 多时间戳/元数据：${JSON.stringify(t2)}`); ok = false;
    } else console.log('PASS M2 一行多时间戳（0/20 各一句同文本）+ ar:/ti: 元数据行跳过');
    // --- M3 纯文本均分（无时间戳 → 按非空行均分 [0, 曲长]）---
    const r3 = parse('第一行\n\n第二行\n第三行\n第四行\n', 10, 100);
    const t3 = r3.lines.map(l => [l.start, l.end]);
    if (JSON.stringify(t3) !== JSON.stringify([[0, 25], [25, 50], [50, 75], [75, 100]])
      || r3.lines.length !== 4) {
      console.log(`FAIL M3 纯文本均分：${JSON.stringify(t3)}`); ok = false;
    } else console.log('PASS M3 纯文本均分：4 非空行 × 25 tick（空行跳过）');
    // --- M4 警告：起始超曲长（含 start==S 边界）跳过（乱序按 tick 排序，重叠由 lyricCheck 承担）---
    const r4 = parse('[00:01.50]a\n[00:01.00]b\n', 10, 10);
    const t4 = r4.lines.map(l => [l.start, l.end, l.text]);
    if (JSON.stringify(t4) !== JSON.stringify([])) {
      console.log(`FAIL M4 截断：${JSON.stringify(t4)} w=${JSON.stringify(r4.warnings)}`); ok = false;
    } else {
      const hasSkipA = r4.warnings.some(w => w.includes('a') && w.includes('超出曲长，跳过'));
      const hasSkipB = r4.warnings.some(w => w.includes('b') && w.includes('超出曲长，跳过'));
      if (!hasSkipA || !hasSkipB) { console.log(`FAIL M4 警告集：${JSON.stringify(r4.warnings)}`); ok = false; }
      else console.log('PASS M4 警告：a(15)/b(10=S) 起始均 ≥ 曲长 10 → 跳过（不阻断、乱序按 tick 排序）');
    }
    const r4b = parse('[00:01.00]a\n[00:00.50]b\n[00:01.50]c\n', 10, 20);
    if (r4b.lines.length !== 3 || JSON.stringify(r4b.lines.map(l => [l.start, l.end])) !== JSON.stringify([[5, 10], [10, 15], [15, 20]])
      || r4b.warnings.length !== 0) {
      console.log(`FAIL M4b 乱序排列：${JSON.stringify(r4b.lines)} w=${JSON.stringify(r4b.warnings)}`); ok = false;
    } else console.log('PASS M4b 乱序：按 tick 排序 5/10/15、无警告（end=下一句 start 不算重叠）');
    // --- M4c lyricCheck：手编句列表的重叠 / 超曲长 / 时间非法 / 空文本 ---
    const ck = api.lyricCheck;
    const wCk = ck([{ start: 5, end: 20, text: 'x' }, { start: 10, end: 35, text: 'y' }, { start: 40, end: 50, text: 'z' }], 30);
    if (!wCk.some(w => w.includes('x') && w.includes('重叠'))
      || !wCk.some(w => w.includes('y') && w.includes('截断'))
      || !wCk.some(w => w.includes('z') && w.includes('起始超出曲长'))) {
      console.log(`FAIL M4c lyricCheck：${JSON.stringify(wCk)}`); ok = false;
    } else {
      const wBad = ck([{ start: -1, end: 2, text: '' }, { start: 9, end: 4, text: 'ok' }], 10);
      if (!wBad.some(w => w.includes('文本为空')) || !wBad.some(w => w.includes('时间非法')) || wBad.some(w => w.includes('ok'))) {
        console.log(`FAIL M4c lyricCheck 边界：${JSON.stringify(wBad)}`); ok = false;
      } else console.log('PASS M4c lyricCheck：重叠/截断/超曲长/空文本/时间非法 五类警告齐备');
    }
    // --- M5 边界：空文本 / tempo 无效 / 纯文本无曲长 ---
    if (parse('', 10, 100).lines.length !== 0 || parse(null, 10, 100).lines.length !== 0
      || parse('   \n\n  ', 10, 100).lines.length !== 0) {
      console.log('FAIL M5 空文本'); ok = false;
    } else if (parse('[00:00.50]x', 0, 100).lines.length !== 0
      || !parse('[00:00.50]x', 0, 100).warnings.some(w => w.includes('tempo'))) {
      console.log(`FAIL M5 tempo 无效：${JSON.stringify(parse('[00:00.50]x', 0, 100))}`); ok = false;
    } else if (parse('a\nb', 10, 0).lines.length !== 0
      || !parse('a\nb', 10, 0).warnings.some(w => w.includes('曲长'))) {
      console.log(`FAIL M5 纯文本无曲长：${JSON.stringify(parse('a\nb', 10, 0))}`); ok = false;
    } else console.log('PASS M5 边界：空文本空结果、tempo≤0 警告、纯文本曲长 0 警告');
    // --- M6 normLyricSettings 缺省兜底与非法回退 ---
    const d = api.LYRIC_DEFAULTS;
    if (JSON.stringify(normL(null)) !== JSON.stringify(d) || JSON.stringify(normL({})) !== JSON.stringify(d)) {
      console.log(`FAIL M6 缺省：${JSON.stringify(normL(null))}`); ok = false;
    } else if (JSON.stringify(normL({ particle: 'minecraft:glow', size: 48, maxChars: 12, rotate: 2, pitch: 1,
      pos: { x: 1.5, y: -2, z: 7 }, font: 'upload' }))
      !== JSON.stringify({ particle: 'minecraft:glow', size: 48, gap: 2, maxChars: 12, rotate: 2, pitch: 1,
        pos: { x: 1.5, y: -2, z: 7 }, font: 'upload' })) {
      console.log('FAIL M6 合法值保留'); ok = false;
    } else if (JSON.stringify(normL({ particle: ' ', size: 999, gap: -3, maxChars: 2, rotate: 7,
      pos: { x: 1, y: NaN, z: 3 }, font: 'x' }))
      !== JSON.stringify({ particle: d.particle, size: 64, gap: 0, maxChars: 4, rotate: 0, pitch: 0,
        pos: { ...d.pos }, font: d.font })) {
      console.log(`FAIL M6 非法回退：${JSON.stringify(normL({ particle: ' ', size: 999, gap: -3, maxChars: 2, rotate: 7,
        pos: { x: 1, y: NaN, z: 3 }, font: 'x' }))}`); ok = false;
    } else console.log('PASS M6 normLyricSettings：缺省兜底 / 合法保留（pitch 1）/ 非法回退（size 999→64、gap -3→0、maxChars 2→4、rotate 7→0、pos NaN→缺省、font 非法→lxgw）');
  } catch (e) {
    console.log('FAIL 场景 M 异常:', e.stack || e.message); ok = false;
  }
}

// ===== 场景 N：粒子歌词 e2e（2026-10-06 用户定：image 命令/age/CB/zip PNG/零回归护栏）=====
// validate 无 canvas（getContext 返回 null）→ 手构 rowMeta（与 renderLyricLine 输出同构）直接喂
//   buildLayout 第 9 参，走通 命令生成 → CB 支撑 → 函数管线 → zip PNG 条目 全链路。
//   lyricPngs 用假 PNG 字节（魔数 + 句序号），zip 断言只验 CRC/字节一致性，不验像素。
{
  const api = context.window.__NBS2SCHEMATIC;
  const { buildSfxDatapackZip, zipCrc32, SFX_CB_STATE } = api;
  const L = api.lyricLineGeoms, sfxL = api.sfxLyricImageCmd;
  const PNG_HDR = [0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A];
  const fakePng = (n) => new Uint8Array([...PNG_HDR, n & 0xFF, 0xA5, 0x00, 0x00, n & 0xFF]);
  try {
    // --- N0 纯函数：lyricLineGeoms 居中堆叠（pos=(0,3,0)、size=32 → lineH=1.2、首行最高）---
    const geo = L({ age: 16 }, [{ widthPx: 64, pixels: 100 }, { widthPx: 32, pixels: 50 }], 7,
      { pos: { x: 0, y: 3, z: 0 }, size: 32 });
    const gExp = [
      { fileName: 'lyric/s0007_l0.png', X: -1, Y: 3.6, Z: 0, age: 16, widthPx: 64, pixels: 100 },
      { fileName: 'lyric/s0007_l1.png', X: -0.5, Y: 2.4, Z: 0, age: 16, widthPx: 32, pixels: 50 },
    ];
    if (JSON.stringify(geo) !== JSON.stringify(gExp)) {
      console.log(`FAIL N0 行几何：${JSON.stringify(geo)}（期望 ${JSON.stringify(gExp)}）`); ok = false;
    } else console.log('PASS N0 lyricLineGeoms：X=−widthPx/64 水平居中、Y=3.6/2.4 居中堆叠（lineH=1.2、首行最高）');
    const cmdL = sfxL('minecraft:end_rod', -1, 3.6, 0, 'lyric/s0000_l0.png', 2, 16, 1);
    if (cmdL !== 'particleex image minecraft:end_rod -1 3.6 0 lyric/s0000_l0.png 0.03125 90 180 0 not 10 0 0 0 16 null 1 null') {
      console.log(`FAIL N0 命令字面：${cmdL}`); ok = false;
    } else console.log('PASS N0 sfxLyricImageCmd 18 token 字面（scaling 0.03125 / pitch 1→90° / rotate 2→180° / flip not / age 16 / dpb 10 / 静止 / group null）');
    // --- N1 e2e：合成歌 10 t/s 曲长 100；句 0(0,8,2行) 句 1(20,20 无效 en≤st 跳过) 句 2(50,120 截断) 句 3 无效（NaN 跳过）---
    const nbsN = makeNbs({ tempoTps: 10, songLength: 100, layers: 1, noteSpecs: [
      { tick: 0, layer: 0, instrument: 0, key: 45 },
      { tick: 6, layer: 0, instrument: 0, key: 50 },
      { tick: 12, layer: 0, instrument: 0, key: 52 },
    ]});
    const tmpFileN = 'synth_lyric.nbs';
    writeFileSync(path.join(__dirname, tmpFileN), nbsN);
    const rowMeta = [
      [{ widthPx: 64, pixels: 100 }, { widthPx: 32, pixels: 50 }],
      [{ widthPx: 16, pixels: 10 }],
      [{ widthPx: 48, pixels: 40 }],
    ];
    const lyricOpts = {
      sentences: [
        { start: 0, end: 8, text: '第一句' },
        { start: 20, end: 20, text: '退化句' },
        { start: 50, end: 120, text: '截断句' },
        { start: NaN, end: 30, text: '无效句' },
      ],
      settings: { pos: { x: 0, y: 3, z: 0 }, size: 32, pitch: 2 },
      rowMeta,
    };
    const rN = runE2E(tmpFileN, { lane0: { dz: 0, dy: 0 }, groups: [{ layers: [0] }], groupStarts: [{ dz: 3, dy: 0 }], lyricOpts });
    const stN = rN.result.stats, tlN = rN.result.sfxTickList;
    // 1) 统计：2 句（en≤st 句与 NaN 句均走无效分支跳过）· 3 行 · 190 粒子 · 3 PNG；无空 tick 回退
    if (stN.lyricSentences !== 2 || stN.lyricLines !== 3 || stN.lyricParticles !== 190 || stN.lyricPngs !== 3) {
      console.log(`FAIL N1 统计：sent=${stN.lyricSentences} lines=${stN.lyricLines} px=${stN.lyricParticles} png=${stN.lyricPngs}（期望 2/3/190/3）`); ok = false;
    } else if (stN.sfxEmptyTicks !== 0 || stN.commandBlocks !== 2) {
      console.log(`FAIL N1 统计：emptyTicks=${stN.sfxEmptyTicks} CB=${stN.commandBlocks}（期望 0/2）`); ok = false;
    } else if (!stN.discardedDetails.some(d => d.includes('歌词第 2 句无效')) || !stN.discardedDetails.some(d => d.includes('歌词第 4 句无效'))) {
      console.log(`FAIL N1 无效句明细警告缺失：${JSON.stringify(stN.discardedDetails)}`); ok = false;
    } else console.log('PASS N1 统计：2 句（退化/NaN 句跳过 + discardedDetails 明细）· 3 行 · 190 粒子 · 3 PNG、CB=2 无空 tick 回退');
    // 2) 命令字面：tick 0 双行居中堆叠（X −1/−0.5、Y 3.6/2.4、age 16）；tick 50 截断 age 100；退化句不产行；settings pitch=2 传透
    const e0 = tlN.find(e => e.tick === 0), e50 = tlN.find(e => e.tick === 50);
    const expL0 = sfxL('minecraft:end_rod', -1, 3.6, 0, 'lyric/s0000_l0.png', 0, 16, 2);
    const expL1 = sfxL('minecraft:end_rod', -0.5, 2.4, 0, 'lyric/s0000_l1.png', 0, 16, 2);
    const expL3 = sfxL('minecraft:end_rod', -0.75, 3, 0, 'lyric/s0002_l0.png', 0, 100, 2);
    if (!e0 || JSON.stringify(e0.lines) !== JSON.stringify([expL0, expL1])) {
      console.log(`FAIL N1 tick 0 行：${JSON.stringify(e0 && e0.lines)}（期望 ${JSON.stringify([expL0, expL1])}）`); ok = false;
    } else if (!e50 || JSON.stringify(e50.lines) !== JSON.stringify([expL3])) {
      console.log(`FAIL N1 tick 50 行（end 超曲长截断 100 → age 100）：${JSON.stringify(e50 && e50.lines)}`); ok = false;
    } else if (JSON.stringify(tlN.map(e => e.tick)) !== JSON.stringify([0, 50])) {
      console.log(`FAIL N1 sfxTickList tick 序列 ${JSON.stringify(tlN.map(e => e.tick))}（期望 [0,50]：6/12 音符盒在组车道、无参考/触发/歌词行 → 不产管线）`); ok = false;
    } else console.log('PASS N1 image 命令逐字：居中/堆叠/age（截断 100）、sfxTickList = [0,50] 仅歌词起始 tick 产行');
    // 3) CB 支撑：起始 tick 0/50 各 1 个命令方块（轨道 0 主位底座，facing=up），Command=function nbs2sfx:<tick>
    const cbsN = rN.result.tileEntities.filter(t => t.id === 'minecraft:command_block' && t.Command.startsWith('function nbs2sfx:'));
    if (cbsN.length !== 2) {
      console.log(`FAIL N1 CB 数量 ${cbsN.length} ≠ 2（起始 tick 0/50）：${JSON.stringify(cbsN)}`); ok = false;
    } else {
      let cbOk = true;
      for (const [tick, x] of [[0, 1], [50, 101]]) {
        const te = cbsN.find(t => t.x === x);
        if (!te || te.Command !== `function ${api.SFX_NAMESPACE}:${tick}` || te.state !== SFX_CB_STATE) {
          console.log(`FAIL N1 CB @X=${x}（tick ${tick}）：${JSON.stringify(te)}`); cbOk = false;
        }
      }
      if (cbOk) console.log('PASS N1 CB 支撑：起始 tick 0/50 → 轨道 0 主位底座命令方块（Command=function nbs2sfx:0/50）');
      else ok = false;
    }
    // 4) 结束 tick 无 remove 行：tick 8（句 0 结束）/ 20（退化句被跳过 → 本无行）/ 120（截断句结束，超曲长）均无函数管线行、无命令方块（age 到期自动消失，模组 setMaxAge）
    let endTickOk = true;
    for (const tEnd of [8, 20, 120]) {
      if (tlN.some(e => e.tick === tEnd)) {
        console.log(`FAIL N1 结束 tick ${tEnd} 出现函数管线行（age 自动消失，不应有 remove 行）`); endTickOk = false; ok = false;
      }
    }
    if (endTickOk) console.log('PASS N1 结束 tick（8/20/120）无 remove 行、无 CB（age 到期模组端自动消失；20 因句无效本就无行）');
    // 5) zip：1 mcmeta + 2 mcfunction（0/50）+ 3 PNG = 6 条目（退化句被跳过 → 无 s0001）；PNG 条目 CRC 逐字节一致、排序在 function 后
    const songN = rN.song;
    const pngMapN = new Map([
      ['lyric/s0000_l0.png', fakePng(1)], ['lyric/s0000_l1.png', fakePng(2)],
      ['lyric/s0002_l0.png', fakePng(4)],
    ]);
    const zipN = buildSfxDatapackZip(songN, new Map(), '1.21.11', rN.result.sfxTickList, pngMapN);
    const parseZipEntries = (b) => {
      const dv = new DataView(b.buffer, b.byteOffset, b.byteLength);
      let eocd = -1;
      for (let i = b.length - 22; i >= 0; i--) if (dv.getUint32(i, true) === 0x06054b50) { eocd = i; break; }
      const ents = [];
      let off = 0;
      for (let i = 0; i < dv.getUint16(eocd + 10, true); i++) {
        const sig = dv.getUint32(off, true);
        const crc = dv.getUint32(off + 14, true);
        const compSize = dv.getUint32(off + 18, true);
        const nameLen = dv.getUint16(off + 26, true);
        const name = new TextDecoder().decode(b.subarray(off + 30, off + 30 + nameLen));
        const ds = off + 30 + nameLen;
        const data = b.subarray(ds, ds + compSize);
        ents.push({ sig, name, data, dataCrc: zipCrc32(data), storedCrc: crc });
        off = ds + compSize;
      }
      return { ents, centralOff: dv.getUint32(eocd + 16, true), eocd, centralSize: dv.getUint32(eocd + 12, true) };
    };
    const zN = parseZipEntries(zipN.bytes);
    const namesN = zN.ents.map(e => e.name);
    const expNamesN = [
      'pack.mcmeta',
      'data/nbs2sfx/function/0.mcfunction', 'data/nbs2sfx/function/50.mcfunction',
      'data/nbs2sfx/lyric/s0000_l0.png', 'data/nbs2sfx/lyric/s0000_l1.png',
      'data/nbs2sfx/lyric/s0002_l0.png',
    ];
    if (zipN.fileCount !== 6 || JSON.stringify(namesN) !== JSON.stringify(expNamesN)) {
      console.log(`FAIL N1 zip 条目 ${zipN.fileCount}：${JSON.stringify(namesN)}（期望 ${JSON.stringify(expNamesN)}）`); ok = false;
    } else if (!zN.ents.every(e => e.sig === 0x04034b50 && e.dataCrc === e.storedCrc)) {
      console.log('FAIL N1 zip local 签名/CRC 校验'); ok = false;
    } else if (zN.centralOff + zN.centralSize !== zN.eocd) {
      console.log('FAIL N1 zip central 偏移/大小不衔接 EOCD'); ok = false;
    } else {
      const pngOk = zN.ents.filter(e => e.name.includes('.png')).every(e =>
        Buffer.compare(Buffer.from(e.data), Buffer.from(pngMapN.get(e.name.slice('data/nbs2sfx/'.length)))) === 0);
      const f0 = new TextDecoder().decode(zN.ents.find(e => e.name.endsWith('/0.mcfunction')).data);
      if (!pngOk || f0 !== `${expL0}\n${expL1}\n`) {
        console.log(`FAIL N1 zip 内容：PNG 字节一致性=${pngOk}、0.mcfunction=${JSON.stringify(f0)}`); ok = false;
      } else console.log('PASS N1 zip：6 条目（mcmeta + 2 function + 3 PNG 排序在后）、CRC/EOCD 衔接、PNG 字节逐字一致、0.mcfunction 含双行 image');
    }
    // 6) 零回归护栏 a：同一首歌不传第 9 参 → 产物与传空歌词对象（{sentences:[]}）逐位一致（litematic 字节 + 统计 + 管线）
    const rA = runE2E(tmpFileN, { lane0: { dz: 0, dy: 0 }, groups: [{ layers: [0] }], groupStarts: [{ dz: 3, dy: 0 }] });
    const rB = runE2E(tmpFileN, { lane0: { dz: 0, dy: 0 }, groups: [{ layers: [0] }], groupStarts: [{ dz: 3, dy: 0 }], lyricOpts: { sentences: [] } });
    const sameN = (a, b) => Buffer.compare(Buffer.from(a), Buffer.from(b)) === 0;
    if (!sameN(rA.nbtBytes, rB.nbtBytes)
      || !sameN(rA.result.sfxTickList.map(e => e.lines.join('\n')), rB.result.sfxTickList.map(e => e.lines.join('\n')))
      || JSON.stringify(rA.result.stats) !== JSON.stringify(rB.result.stats)) {
      console.log('FAIL N1 零回归：不传第 9 参 vs 传空 sentences 产物不一致（litematic/sfxTickList/stats）'); ok = false;
    } else if (rA.result.stats.commandBlocks !== 0 || rA.result.tileEntities.length !== 0
      || rA.result.sfxTickList.length !== 0) {
      console.log(`FAIL N1 零回归：无歌词产物 CB=${rA.result.stats.commandBlocks} TE=${rA.result.tileEntities.length} 管线=${rA.result.sfxTickList.length}（期望 0/0/0）`); ok = false;
    } else console.log('PASS N1 零回归护栏：无歌词（缺省/空 sentences）产物逐位一致、0 CB/0 TE/0 管线行');
    // 7) 纯歌词产 zip（新条件：无参考声道 + 有歌词 → zip 含 mcmeta + 歌词 function + PNG）
    const zNoRef = buildSfxDatapackZip(songN, new Map(), '1.21.11', rN.result.sfxTickList, pngMapN);
    if (!zNoRef.bytes.length || zNoRef.fileCount !== 6) {
      console.log(`FAIL N1 纯歌词 zip：bytes=${zNoRef.bytes.length} 条目=${zNoRef.fileCount}（期望 6）`); ok = false;
    } else console.log('PASS N1 纯歌词（无参考声道）经 buildSfxDatapackZip 产 zip（pack.mcmeta + 歌词 function + PNG）');
    // 8) 有参考声道 + 歌词：函数行与歌词行同 tick 共置（绑定行在前、歌词行在后），CB 不重复
    const refN = new Map([[0, { type: 'bound', sound: true }]]);
    const rNC = runE2E(tmpFileN, { lane0: { dz: 0, dy: 0 }, groups: [{ layers: [0] }], groupStarts: [{ dz: 3, dy: 0 }], refLayers: refN, lyricOpts });
    const eC0 = rNC.result.sfxTickList.find(e => e.tick === 0);
    const PB0 = api.sfxParticleCmd(0, 1, 3);   // 组 dz=3,dy=0 绑定行 = 音符盒(1,1,3) − 轨道0 CB(1,0,0)
    if (!eC0 || eC0.lines.length !== 3 || eC0.lines[0] !== PB0
      || !eC0.lines[1].startsWith('particleex image') || !eC0.lines[2].startsWith('particleex image')) {
      console.log(`FAIL N1 参考+歌词 tick 0 行（期望 绑定行 ${PB0.slice(0, 30)}… + 歌词双行）：${JSON.stringify(eC0 && eC0.lines)}`); ok = false;
    } else if (rNC.result.stats.commandBlocks !== 4) { // 0/6/12（参考）+ 50（歌词；tick 0 与参考共用、退化句被跳过）
      console.log(`FAIL N1 参考+歌词 CB 计数 ${rNC.result.stats.commandBlocks} ≠ 4（0/6/12 参考 + 50 歌词）`); ok = false;
    } else {
      console.log('PASS N1 参考+歌词：tick 0 绑定行在前 + 歌词双行在后、CB 计数 4（参考 0/6/12 + 歌词 50，tick 0 共用 CB）');
    }
    // 9) 系统级解包：PowerShell Expand-Archive 解出 6 文件，PNG 字节与写入一致（二进制条目兼容）
    const tmpZipN = path.join(__dirname, 'lyric_selftest.zip');
    const tmpDirN = path.join(__dirname, 'lyric_selftest_out');
    try {
      writeFileSync(tmpZipN, Buffer.from(zipN.bytes));
      rmSync(tmpDirN, { recursive: true, force: true });
      mkdirSync(tmpDirN, { recursive: true });
      extractZipSys(tmpZipN, tmpDirN);
      const walk = d => readdirSync(d, { withFileTypes: true }).flatMap(e =>
        e.isDirectory() ? walk(path.join(d, e.name)) : [path.join(d, e.name)]);
      const filesN = walk(tmpDirN).map(f => path.relative(tmpDirN, f).replace(/\\/g, '/')).sort();
      if (filesN.length !== 6 || JSON.stringify(filesN) !== JSON.stringify([...expNamesN].sort())) {
        console.log(`FAIL N1 系统解包文件清单（${filesN.length} 个）：${filesN.join(', ')}`); ok = false;
      } else {
        const pngFile = path.join(tmpDirN, 'data/nbs2sfx/lyric/s0000_l0.png');
        const samePng = Buffer.compare(readFileSync(pngFile), Buffer.from(fakePng(1))) === 0;
        const f50 = readFileSync(path.join(tmpDirN, 'data/nbs2sfx/function/50.mcfunction'), 'utf8');
        if (!samePng || f50 !== `${expL3}\n`) {
          console.log(`FAIL N1 系统解包内容：PNG 一致=${samePng}、50.mcfunction=${JSON.stringify(f50)}`); ok = false;
        } else console.log('PASS N1 系统 Expand-Archive 解包：6 文件齐全、PNG 二进制逐字一致、50.mcfunction 逐字');
      }
    } catch (e) {
      console.log(`FAIL N1 系统解包异常：${String(e.message).split('\n')[0]}`); ok = false;
    } finally {
      try { rmSync(tmpZipN, { force: true }); rmSync(tmpDirN, { recursive: true, force: true }); } catch {}
    }
  } catch (e) {
    console.log('FAIL 场景 N 异常:', e.stack || e.message); ok = false;
  }
}

// ---------- P：声像布局预置纯函数（lanePanStats / panPreset，2026-10-06 参考 NBS-to-minecraftsave 的 panning 自动布局） ----------
{
  // 合成 song（纯对象，lanePanStats 只读 layers[i].{panning, notes}）：
  // l0 = 2 音符 pan0 vel100（中心）、l1 = 1 音符 pan+100 vel80、l2 = 1 音符 pan−100 vel30、l3 = 重复 l2 层（按 slot 逐次计入）
  const mkSong = () => ({
    tempo: 20, songLength: 4,
    layers: [
      { panning: 0, notes: new Map([[0, { velocity: 100, panning: 0 }], [1, { velocity: 100, panning: 0 }]]) },
      { panning: 0, notes: new Map([[0, { velocity: 80, panning: 100 }]]) },
      { panning: 0, notes: new Map([[0, { velocity: 30, panning: -100 }]]) },
      { panning: 0, notes: new Map([[1, { velocity: 30, panning: -100 }]]) },
    ],
  });
  const stats = (a, b) => [{ panSum: a, velSum: 100, cnt: 2 }, { panSum: b, velSum: 80, cnt: 1 }, { panSum: b, velSum: 30, cnt: 1 }, { panSum: b, velSum: 30, cnt: 1 }];
  // panning 模式：均值降序（交叉乘）l1(100) > l0(0) > l2(−100,k2) > l3(−100,k3) → 依序占半径 24 圆上
  //   r0=(24,0)、r1=(10,22)、r2=(−24,0)、r3=(10,−22)（俯仰 ≥67° 的点贴 66° 边界）
  const st1 = lanePanStats(mkSong(), [{ tracks: [0] }, { tracks: [1] }, { tracks: [2] }, { tracks: [3] }]);
  if (st1[0].panSum !== 0 || st1[0].velSum !== 200 || st1[0].cnt !== 2
    || st1[1].panSum !== 100 || st1[2].panSum !== -100 || st1[3].panSum !== -100) {
    console.log('FAIL P1 lanePanStats 累加', JSON.stringify(st1)); ok = false;
  } else console.log('PASS P1 lanePanStats：pan/vel/cnt 按车道成员层累加（重复层按 slot 逐次计入）');
  const p1 = panPreset('panning', st1, 4, { dz: 0, dy: 0 });
  if (!(p1[0].dz === 10 && p1[0].dy === 22 && p1[1].dz === 24 && p1[1].dy === 0
    && p1[2].dz === -24 && p1[2].dy === 0 && p1[3].dz === 10 && p1[3].dy === -22)) {
    console.log('FAIL P2 panning 模式期望 l0→(10,22) l1→(24,0) l2→(−24,0) l3→(10,−22)，实际', JSON.stringify(p1)); ok = false;
  } else console.log('PASS P2 panning 模式：均值降序（交叉乘）占半径 24 圆（大 panning 靠 +Z 轴；y 轴侧俯仰 67° 内贴边）l0→(10,22)、l1→(24,0)、l2→(−24,0)、l3→(10,−22)');
  // volume 模式：用真实合成 song 的 stats（l0 中心/l1 +100 dist8/l2 l3 −100 dist3）：
  // 非中心序 l2(dist3,k2) < l3(dist3,k3) < l1(dist8)，中心 l0 殿后 → r0..r3 占圆周
  const p2 = panPreset('volume', st1, 4, { dz: 0, dy: 0 });
  if (!(p2[0].dz === 10 && p2[0].dy === -22 && p2[1].dz === -24 && p2[1].dy === 0
    && p2[2].dz === 24 && p2[2].dy === 0 && p2[3].dz === 10 && p2[3].dy === 22)) {
    console.log('FAIL P3 volume 模式期望 l0→(10,−22) l1→(−24,0) l2→(24,0) l3→(10,22)，实际', JSON.stringify(p2)); ok = false;
  } else console.log('PASS P3 volume 模式：方向+响度排序占半径 24 圆（l2→(24,0)、l3→(10,22)、l1→(−24,0)、l0→(10,−22)）');
  // 全零退化：全平手按 k 升 → r0..r3 依序占圆周
  const p3 = panPreset('panning', stats(0, 0), 4, { dz: 0, dy: 0 });
  const pRing = [[24, 0], [10, 22], [-24, 0], [10, -22]].map(([dz, dy]) => ({ dz, dy }));
  if (JSON.stringify(p3) !== JSON.stringify(pRing)) {
    console.log('FAIL P4 全零退化 ≠ 24 圆依序', JSON.stringify(p3), JSON.stringify(pRing)); ok = false;
  } else console.log('PASS P4 全零 panning 退化 = 半径 24 圆按 k 依序（r0..r3）');
  // 交叉乘平手：0.5/1 与 1/2 均值均为 0.5 → 按 k 升定序
  const p4 = panPreset('panning', [{ panSum: 0, velSum: 0, cnt: 1 }, { panSum: 1, velSum: 0, cnt: 2 }], 2, { dz: 0, dy: 0 });
  if (!(p4[0].dz === -24 && p4[0].dy === 0 && p4[1].dz === 24 && p4[1].dy === 0)) {
    console.log('FAIL P5 平手按 k 升序，实际', JSON.stringify(p4)); ok = false;
  } else console.log('PASS P5 交叉乘平手（均值相等）按 k 升定序（k1 先占 (24,0)、k0 占 (−24,0)）');
  // buildLayout 第 10 参 progress：产物与不传一致 + fraction 单调递增且末值 1
  const delays = computeDelays(20, 5);
  const sP = { customInstrumentMap: new Map() };
  const base = buildLayout(mkSong(), [{ layers: [0] }], [{ dz: 3, dy: 0 }], delays, sP, { dz: 0, dy: 0 }, null, null, null);
  const fracs = [];
  const withP = buildLayout(mkSong(), [{ layers: [0] }], [{ dz: 3, dy: 0 }], delays, sP, { dz: 0, dy: 0 }, null, null, null,
    f => fracs.push(f));
  const same = JSON.stringify(base.grid.data) === JSON.stringify(withP.grid.data)
    && base.grid.sx === withP.grid.sx && base.grid.sy === withP.grid.sy && base.grid.sz === withP.grid.sz;
  const mono = fracs.length > 0 && fracs.every((f, i) => i === 0 || f >= fracs[i - 1]) && Math.abs(fracs[fracs.length - 1] - 1) < 1e-12;
  if (!same || !mono) {
    console.log(`FAIL P6 buildLayout 第 10 参：产物一致=${same}、progress 单调且末值 1=${mono}（${fracs.length} 采样）`); ok = false;
  } else console.log('PASS P6 buildLayout 第 10 参 progress：产物逐位一致、fraction 单调递增末值 1');
  // ringPreset：半径 16 四车道 = 十字（0/90/180/270 度）
  const r1 = ringPreset(16, 4, { dz: 0, dy: 0 });
  if (!(r1[0].dz === 16 && r1[0].dy === 0
    && r1[1].dz === 0 && r1[1].dy === 16
    && r1[2].dz === -16 && r1[2].dy === 0
    && r1[3].dz === 0 && r1[3].dy === -16)) {
    console.log('FAIL P7 ringPreset(16,4) 期望十字形，实际', JSON.stringify(r1)); ok = false;
  } else console.log('PASS P7 ringPreset(16,4)：四车道正交十字（±16 Z / ±16 Y）');
  // 八车道八方形（对角线 11.31→11）
  const r2 = ringPreset(16, 8, { dz: 0, dy: 0 });
  if (!(r2[0].dz === 16 && r2[0].dy === 0
    && r2[1].dz === 11 && r2[1].dy === 11
    && r2[2].dz === 0 && r2[2].dy === 16
    && r2[3].dz === -11 && r2[3].dy === 11
    && r2[4].dz === -16 && r2[4].dy === 0
    && r2[5].dz === -11 && r2[5].dy === -11
    && r2[6].dz === 0 && r2[6].dy === -16
    && r2[7].dz === 11 && r2[7].dy === -11)) {
    console.log('FAIL P8 ringPreset(16,8) 八方形，实际', JSON.stringify(r2)); ok = false;
  } else console.log('PASS P8 ringPreset(16,8)：八车道八方（对角线 11,11）');
  // 外推：R=2 < 3，第一点圆心冲突被外推到 3，其余同理
  const r3 = ringPreset(2, 4, { dz: 0, dy: 0 });
  if (!(r3[0].dz === 3 && r3[0].dy === 0
    && r3[1].dz === 0 && r3[1].dy === 3
    && r3[2].dz === -3 && r3[2].dy === 0
    && r3[3].dz === 0 && r3[3].dy === -3)) {
    console.log('FAIL P9 ringPreset(2,4) 外推期望 (±3,0)/(0,±3)，实际', JSON.stringify(r3)); ok = false;
  } else console.log('PASS P9 ringPreset(2,4)：R<3 触发径向外推至 |d|≥3');
  // 非零 c0 偏移
  const r4 = ringPreset(16, 4, { dz: 5, dy: -3 });
  if (!(r4[0].dz === 21 && r4[0].dy === -3
    && r4[1].dz === 5 && r4[1].dy === 13
    && r4[2].dz === -11 && r4[2].dy === -3
    && r4[3].dz === 5 && r4[3].dy === -19)) {
    console.log('FAIL P10 ringPreset 偏移 c0=(5,−3)，实际', JSON.stringify(r4)); ok = false;
  } else console.log('PASS P10 ringPreset 非零 c0 偏移：圆心平移到 (5,−3)');
}

// ---------- L 矿车监听系统（2026-10-07 起；2026-12 升级按钮 + 多轨同步激活 + 16 格助跑 + 自动清理） ----------
// L1 buildListenerFunctions 纯函数（缺省 geom）：5 个 mcfunction、命令文本逐条、Java 语法要点
//   (scoreboard / execute positioned / forceload / Tags NBT / ride mount limit=1,sort=nearest / effect give / tp ~1 ~ ~ / setblock 多轨)
// L2 e2e：settings.listener.enabled → 启动 CB (0,1+yOff,zOff-1) + 跟随 CB (0,2+yOff,zOff-1) + 石质按钮 (0,1+yOff,zOff)
//   + geometry.xOffset=16 + geom 偏移与 targets 自洽 + 让位几何（行走行布局 y=0,z=0 恒空气）+ 主链起始于 x=16
// L3 零回归：未启用时 0 监听 CB、listener=null、xOffset=0、网格尺寸无扩展（sx 差 16、sz 差 2）
// L4 数据包 zip：listenerEnabled → 5 个 mcfunction 条目（1.21.11 function/ 与 1.19.4 functions/ 双目录名）+ 按布局 geom 的内容
// L5 轨道 0 非原点 (0,4)：零平移（zc=0）、CB 固定 (-16,1..2,-1) 网格 (0,1..2,0)、按钮 (0,1,1)、targets dy=3/dz=1 自洽
// L6 多轨同步触发 + 全负布局边界：3 条真实链均产 setblock 目标且对准各链 (xOff,yb+1,zc) 中继器；全负 (-5,-10) 仍包住按钮与 CB
{
  const api = context.window.__NBS2SCHEMATIC;
  const { buildListenerFunctions, LISTENER_TAG, LISTENER_ANCHOR_TAG, LISTENER_BUTTON_STATE, LISTENER_FOLLOW_CB_STATE, SFX_NAMESPACE, buildSfxDatapackZip, SFX_CB_STATE } = api;
  // L1 纯函数断言（缺省 geom：5 个 function，含 anchor 单实例互斥与 4-tick 脉冲）
  const fns = buildListenerFunctions();
  const aSel = `@e[type=minecraft:marker,tag=${LISTENER_ANCHOR_TAG},distance=..0.5]`;
  const expStart = [
    'scoreboard objectives add nbs2sfx_tick dummy',
    'scoreboard players set #t nbs2sfx_tick 0',
    'forceload add ~ ~ ~16 ~3',
    `kill @e[type=minecraft:minecart,tag=${LISTENER_TAG}]`,
    `kill @e[type=minecraft:marker,tag=${LISTENER_ANCHOR_TAG}]`,
    `execute positioned ~ ~1 ~ run function ${SFX_NAMESPACE}:listener_clear`,
    `summon minecraft:marker ~ ~1 ~ {Tags:["${LISTENER_ANCHOR_TAG}"]}`,
    `summon minecraft:minecart ~ ~-1.5 ~1 {NoGravity:1b,Invulnerable:1b,Silent:1b,Rotation:[-90.0f,0.0f],Tags:["${LISTENER_TAG}"]}`,
    `ride @p mount @e[type=minecraft:minecart,tag=${LISTENER_TAG},limit=1,sort=nearest]`,
    'effect give @p minecraft:slow_falling 999999 0 true',
    'data merge block ~ ~1 ~ {auto:0b}',
    'data merge block ~ ~1 ~ {auto:1b}',
  ];
  const expFollow = [
    `execute unless entity ${aSel} run data merge block ~ ~ ~ {auto:0b}`,
    `execute if entity ${aSel} if entity @e[type=minecraft:minecart,tag=${LISTENER_TAG}] run scoreboard players add #t nbs2sfx_tick 1`,
    `execute if entity ${aSel} if score #t nbs2sfx_tick matches 14 if entity @e[type=minecraft:minecart,tag=${LISTENER_TAG}] run function ${SFX_NAMESPACE}:listener_clear`,
    `execute if entity ${aSel} if score #t nbs2sfx_tick matches 15..18 if entity @e[type=minecraft:minecart,tag=${LISTENER_TAG}] run function ${SFX_NAMESPACE}:listener_trigger`,
    `execute if entity ${aSel} if score #t nbs2sfx_tick matches 19 if entity @e[type=minecraft:minecart,tag=${LISTENER_TAG}] run function ${SFX_NAMESPACE}:listener_clear`,
    `execute if entity ${aSel} if score #t nbs2sfx_tick matches 1..35 as @e[type=minecraft:minecart,tag=${LISTENER_TAG}] at @s run tp @s ~1 ~ ~`,
    `execute if entity ${aSel} if score #t nbs2sfx_tick matches 36.. run function ${SFX_NAMESPACE}:listener_stop`,
  ];
  const expTrigger = ['setblock ~15 ~-1 ~3 minecraft:redstone_block'];
  const expClear = ['setblock ~15 ~-1 ~3 minecraft:air'];
  const expStop = [
    `kill @e[type=minecraft:minecart,tag=${LISTENER_TAG}]`,
    `kill @e[type=minecraft:marker,tag=${LISTENER_ANCHOR_TAG}]`,
    `function ${SFX_NAMESPACE}:listener_clear`,
    'scoreboard players reset #t nbs2sfx_tick',
    'effect clear @p minecraft:slow_falling',
    'effect give @p minecraft:slow_falling 10 0 true',
    'forceload remove ~ ~ ~16 ~3',
  ];
  const fnNames = ['listener_start', 'listener_follow', 'listener_trigger', 'listener_clear', 'listener_stop']
    .map(k => `data/${SFX_NAMESPACE}/function/${k}.mcfunction`);
  const expAll = [expStart, expFollow, expTrigger, expClear, expStop];
  const l1ok = fns.length === 5 && fns.every((f, i) => f.name === fnNames[i] && JSON.stringify(f.lines) === JSON.stringify(expAll[i]));
  if (!l1ok) {
    console.log('FAIL L1 buildListenerFunctions：' + JSON.stringify(fns)); ok = false;
  } else console.log('PASS L1 buildListenerFunctions 纯函数：5 文件 20 命令逐条一致（按钮触发 / 助跑 15t 触发 / tp ~1 ~ ~ / 曲终停止清理）');

  // L2/L3 e2e：同一 NBS，listener 开/关
  const nbs = makeNbs({ tempoTps: 20, songLength: 10, noteSpecs: [
    { tick: 0, layer: 0, instrument: 0, key: 45 },
    { tick: 2, layer: 0, instrument: 0, key: 47 },
    { tick: 4, layer: 0, instrument: 1, key: 49 },
  ]});
  const tmpFile = 'synth_l.nbs';
  writeFileSync(path.join(__dirname, tmpFile), nbs);
  const sOff = { customInstrumentMap: new Map() };
  const sOn = { ...sOff, listener: { enabled: true } };
  const rOff = runE2E(tmpFile, { lane0: { dz: 0, dy: 0 }, settings: sOff });
  const rOn = runE2E(tmpFile, { lane0: { dz: 0, dy: 0 }, settings: sOn });
  try {
    // L2 启用：2 CB（(-16,1,-1)/(-16,2,-1) → 网格 (0,yOff+1,zOff-1)/(0,yOff+2,zOff-1)）+ 石质按钮 (0,yOff+1,zOff)
    const rail = rOn.result.chains.find(c => c.isDefaultRail);
    const gOff = rOn.result.geometry;
    const startExp = { x: 0, y: 1 + gOff.yOffset, z: gOff.zOffset - 1 };
    const followExp = { x: 0, y: 2 + gOff.yOffset, z: gOff.zOffset - 1 };
    const btnExp = { x: 0, y: 1 + gOff.yOffset, z: gOff.zOffset };
    const tEs = rOn.result.tileEntities.filter(te => te.id === 'minecraft:command_block');
    const teStart = tEs.find(te => te.Command === `function ${SFX_NAMESPACE}:listener_start`);
    const teFollow = tEs.find(te => te.Command === `function ${SFX_NAMESPACE}:listener_follow`);
    const geo = gOff.listener;
    if (!teStart || !teFollow) {
      console.log(`FAIL L2 未找到监听 CB：${JSON.stringify(tEs)}`); ok = false;
    } else {
      const posOk = gOff.xOffset === 16
        && teStart.x === startExp.x && teStart.y === startExp.y && teStart.z === startExp.z
        && teFollow.x === followExp.x && teFollow.y === followExp.y && teFollow.z === followExp.z;
      const autoOk = teStart.auto === false && teFollow.auto === false;
      const stateOk = teStart.state === SFX_CB_STATE && teFollow.state === LISTENER_FOLLOW_CB_STATE;
      const gr = rOn.result.grid;
      const cellAt = (p) => gr.data[(p.y * gr.sz + p.z) * gr.sx + p.x];
      const cbId = gr.stateIds.get(SFX_CB_STATE);
      const repCbId = gr.stateIds.get(LISTENER_FOLLOW_CB_STATE);
      const btnId = gr.stateIds.get(LISTENER_BUTTON_STATE);
      const cellOk = cbId === cellAt(teStart) && repCbId !== undefined && repCbId === cellAt(teFollow) && btnId !== undefined && btnId === cellAt(btnExp);
      const geoOk = geo && geo.start.x === teStart.x && geo.start.y === teStart.y && geo.start.z === teStart.z
        && geo.follow.x === teFollow.x && geo.follow.y === teFollow.y && geo.follow.z === teFollow.z
        && geo.button && geo.button.x === btnExp.x && geo.button.y === btnExp.y && geo.button.z === btnExp.z
        && geo.start.placed === true && geo.follow.placed === true && geo.button.placed === true;
      const realChainsL2 = rOn.result.chains.filter(c => !c.isRefLane);
      const geomOk = geo && geo.geom
        && geo.geom.summonDx === 0 && geo.geom.summonDy === -1.5 && geo.geom.summonDz === 1
        && geo.geom.endTick === gOff.xMax + 35
        && geo.geom.targets.length === realChainsL2.length
        && realChainsL2.every((c, idx) => {
          const tg = geo.geom.targets[idx];
          return tg.dx + teFollow.x === gOff.xOffset - 1
            && tg.dy + teFollow.y === c.yb + 1 + gOff.yOffset
            && tg.dz + teFollow.z === c.zc + gOff.zOffset;
        });
      const mainZ = rail.zc + gOff.zOffset;
      const minBoxZ = rail.zc - 1 + gOff.zOffset;
      const baseY = rail.yb + gOff.yOffset, sigY = rail.yb + 1 + gOff.yOffset, railY = rail.yb + 2 + gOff.yOffset;
      let walkOk = true;
      if (minBoxZ < gOff.zOffset + 1) {
        console.log(`FAIL L2 让位：主链最低盒位列 z=${minBoxZ} < ${gOff.zOffset + 1}（应 +Z 平移让位）`); ok = false; walkOk = false;
      }
      for (let x = 0; x < gr.sx; x++) {
        if (gr.data[gr.idx(x, gOff.yOffset, gOff.zOffset)] !== 0) { console.log(`FAIL L2 行走行：x=${x} z=${gOff.zOffset}（布局 z=0）非空气（矿车将碰撞）`); ok = false; walkOk = false; break; }
      }
      const mainOk = gr.data[gr.idx(gOff.xOffset, baseY, mainZ)] !== 0
        && gr.data[gr.idx(gOff.xOffset, sigY, mainZ)] !== 0
        && gr.data[gr.idx(gOff.xOffset + 1, railY, mainZ)] !== 0;
      if (!(posOk && autoOk && stateOk && cellOk && geoOk && geomOk && walkOk && mainOk)) {
        console.log(`FAIL L2 监听 CB/按钮：pos=${posOk} auto=${autoOk} state=${stateOk} cell=${cellOk} geo=${geoOk} geom=${geomOk} walk=${walkOk} main=${mainOk}；start=${JSON.stringify(teStart)} follow=${JSON.stringify(teFollow)} geo=${JSON.stringify(geo)}`); ok = false;
      } else console.log('PASS L2 listener 启用：2 CB（(-16,1/-16,2,-1)）+ 石质按钮（(-16,1,0)）/Command/auto/所在格/geometry 全对；geom 偏移自洽；行走行（y=0,z=0）恒空气、主链起始于 x=16');
    }
    // L3 零回归：未启用 → 0 命令方块、listener=null、xOffset=0、网格 sx 差 16（助跑区）、sy 不变、sz 差 2（+Z 让位）
    if (rOff.result.tileEntities.length !== 0) {
      console.log(`FAIL L3 零回归：未启用时 TE=${rOff.result.tileEntities.length} ≠ 0`); ok = false;
    } else if (rOff.result.geometry.xOffset !== 0
      || rOn.result.grid.sx !== rOff.result.grid.sx + 16
      || rOn.result.grid.sy !== rOff.result.grid.sy
      || rOn.result.grid.sz !== rOff.result.grid.sz + 2) {
      console.log(`FAIL L3 网格尺寸：on=(${rOn.result.grid.sx},${rOn.result.grid.sy},${rOn.result.grid.sz}) off=(${rOff.result.grid.sx},${rOff.result.grid.sy},${rOff.result.grid.sz}) xOff=${rOn.result.geometry.xOffset}`); ok = false;
    } else if (!(rOff.result.geometry.listener === null && rOn.result.geometry.listener !== null)) {
      console.log('FAIL L3 geometry.listener：off 应为 null，on 应非 null'); ok = false;
    } else if (rOn.result.stats.commandBlocks !== 2 || rOff.result.stats.commandBlocks !== 0) {
      console.log(`FAIL L3 stats.commandBlocks：on=${rOn.result.stats.commandBlocks} off=${rOff.result.stats.commandBlocks}（期望 2/0）`); ok = false;
    } else console.log('PASS L3 零回归护栏：未启用 0 CB/0 TE/listener=null/xOffset=0、无助跑无让位（sx 差 16 / sy 不变 / sz 差 2）');
    // L4 数据包：listenerEnabled → 5 个 mcfunction 条目（1 mcmeta + 5 listener = 6），目录名随版本、内容与 geom 逐字一致
    const zipOn = buildSfxDatapackZip(rOn.song, new Map(), '1.21.11', rOn.result.sfxTickList, null, true, rOn.result.geometry.listener.geom);
    if (zipOn.fileCount !== 6) {
      console.log(`FAIL L4 zip 条目 ${zipOn.fileCount} ≠ 6（1 mcmeta + 5 listener function）`); ok = false;
    } else {
      const txt = new TextDecoder().decode(zipOn.bytes);
      const geomFns = buildListenerFunctions('function', rOn.result.geometry.listener.geom);
      const hasAll = geomFns.every(f => txt.includes(f.name) && txt.includes(f.lines.join('\n') + '\n'));
      // 1.19.4 旧目录名 functions/
      const zipOld = buildSfxDatapackZip(rOn.song, new Map(), '1.19.4', rOn.result.sfxTickList, null, true, rOn.result.geometry.listener.geom);
      const txtOld = new TextDecoder().decode(zipOld.bytes);
      const oldDirOk = buildListenerFunctions('functions', rOn.result.geometry.listener.geom)
        .every(f => txtOld.includes(f.name))
        && !txtOld.includes(`data/${SFX_NAMESPACE}/function/listener_`);
      if (!(hasAll && zipOld.fileCount === 6 && oldDirOk)) {
        console.log(`FAIL L4 zip：hasAll=${hasAll} oldFiles=${zipOld.fileCount} oldDir=${oldDirOk}`); ok = false;
      } else console.log('PASS L4 数据包 zip：listener 启用 → 5 mcfunction（1.21.11 function/ 与 1.19.4 functions/ 双目录名），内容与按布局 geom 生成逐字一致');
      // L4b 未启用 → 无 listener 条目
      const zipOff = buildSfxDatapackZip(rOn.song, new Map(), '1.21.11', rOn.result.sfxTickList, null, false);
      const txtOff = new TextDecoder().decode(zipOff.bytes);
      if (zipOff.fileCount !== 1 || txtOff.includes('listener_')) {
        console.log(`FAIL L4b 未启用 zip：条目=${zipOff.fileCount} 含listener=${txtOff.includes('listener_')}`); ok = false;
      } else console.log('PASS L4b 未启用零回归：zip 仅 pack.mcmeta、无 listener 条目');
    }
    // L5 轨道 0 非原点（lane0=(dz=0, dy=4)）：抬高不占行走行 → 零平移（zc=0）、CB 在 (-16,1..2,-1) 网格 (0,1..2,0)、
    //   按钮网格 (0,1,1)、targets[0]=(15,3,1) 精确对准 (-1, yb+1=5, zc=0)→网格 (15,5,1)、行走行 (x,0,1) 恒空气
    const rOn2 = runE2E(tmpFile, { lane0: { dz: 0, dy: 4 }, settings: sOn });
    const rOff2 = runE2E(tmpFile, { lane0: { dz: 0, dy: 4 }, settings: sOff });
    const rail2 = rOn2.result.chains.find(c => c.isDefaultRail);
    const g2 = rOn2.result.geometry, gr2 = rOn2.result.grid;
    const teStart2 = rOn2.result.tileEntities.find(te => te.Command === `function ${SFX_NAMESPACE}:listener_start`);
    const teFollow2 = rOn2.result.tileEntities.find(te => te.Command === `function ${SFX_NAMESPACE}:listener_follow`);
    const btn2 = g2.listener && g2.listener.button;
    const geom2 = g2.listener && g2.listener.geom;
    const t20 = geom2 && geom2.targets && geom2.targets[0];
    const walk2Ok = rail2.zc === 0 && rail2.yb === 4
      && g2.xOffset === 16
      && teStart2 && teStart2.x === 0 && teStart2.y === 1 && teStart2.z === 0
      && teFollow2 && teFollow2.x === 0 && teFollow2.y === 2 && teFollow2.z === 0
      && btn2 && btn2.placed && btn2.x === 0 && btn2.y === 1 && btn2.z === 1
      && gr2.data[gr2.idx(0, 1, 1)] === gr2.stateIds.get(LISTENER_BUTTON_STATE)
      && geom2 && geom2.summonDx === 0 && geom2.summonDy === -1.5 && geom2.summonDz === 1
      && t20 && t20.dx === 15 && t20.dy === 3 && t20.dz === 1
      && t20.dx + teFollow2.x === 15 && t20.dy + teFollow2.y === rail2.yb + 1 + g2.yOffset && t20.dz + teFollow2.z === rail2.zc + g2.zOffset
      && rOff2.result.geometry.listener === null && rOff2.result.chains.find(c => c.isDefaultRail).zc === 0;
    let walkRow2Ok = true;
    for (let x = 0; x < gr2.sx; x++) {
      if (gr2.data[gr2.idx(x, g2.yOffset, g2.zOffset)] !== 0) { console.log(`FAIL L5 行走行：x=${x} z=${g2.zOffset}（布局 z=0）非空气`); ok = false; walkRow2Ok = false; break; }
    }
    if (!(walk2Ok && walkRow2Ok)) {
      console.log(`FAIL L5 轨道 0 非原点 (0,4)+监听：zc=${rail2 && rail2.zc} yb=${rail2 && rail2.yb} cb=${JSON.stringify(teStart2)} geom=${JSON.stringify(geom2)}`); ok = false;
    } else console.log('PASS L5 轨道 0 非原点 (0,4)：抬高不占行走行 → 零平移（zc=0）、CB 网格 (0,1..2,0)、按钮 (0,1,1)、target=(15,3,1)、行走行恒空气');

    // L6 多轨同步触发 + 全负布局边界：
    //   ① 3 条真实链（轨道 0 + 两普通车道含负起点）→ trigger/clear 各含 3 条 setblock，精确对准每条链 (xOff-1, yb+1+yOff, zc+zOff)
    const nbsM = makeNbs({ tempoTps: 20, songLength: 4, layers: 2, noteSpecs: [
      { tick: 0, layer: 0, instrument: 0, key: 45 },
      { tick: 0, layer: 1, instrument: 1, key: 50 },
    ]});
    const tmpM = 'synth_l6.nbs';
    writeFileSync(path.join(__dirname, tmpM), nbsM);
    try {
      const rM = runE2E(tmpM, { lane0: { dz: 0, dy: 0 }, groups: [{ layers: [0] }, { layers: [1] }], groupStarts: [{ dz: 4, dy: 2 }, { dz: -6, dy: -2 }], settings: sOn });
      const gM = rM.result.geometry, grM = rM.result.grid;
      const realM = rM.result.chains.filter(c => !c.isRefLane);
      const followM = gM.listener.follow;
      const fnsM = buildListenerFunctions('function', gM.listener.geom);
      const startLinesM = fnsM.find(f => f.name.endsWith('listener_start.mcfunction')).lines;
      const stopLinesM = fnsM.find(f => f.name.endsWith('listener_stop.mcfunction')).lines;
      const trigLines = fnsM.find(f => f.name.endsWith('listener_trigger.mcfunction')).lines;
      const clearLines = fnsM.find(f => f.name.endsWith('listener_clear.mcfunction')).lines;
      const minDzM = Math.min(0, ...gM.listener.geom.targets.map(t => t.dz));
      const maxDzM = Math.max(0, ...gM.listener.geom.targets.map(t => t.dz));
      const maxDxM = Math.max(0, ...gM.listener.geom.targets.map(t => t.dx));
      const relStr = (n) => (n === 0 ? '~' : `~${n}`);
      const expFlRangeM = `${relStr(0)} ${relStr(minDzM)} ${relStr(maxDxM + 1)} ${relStr(maxDzM)}`;
      const flRangeOk = startLinesM.includes(`forceload add ${expFlRangeM}`)
        && stopLinesM.includes(`forceload remove ${expFlRangeM}`)
        && startLinesM.indexOf(`forceload add ${expFlRangeM}`) < startLinesM.findIndex(l => l.includes('listener_clear'));
      const targetsMatchAllChains = realM.length === 3
        && flRangeOk
        && gM.listener.geom.targets.length === 3
        && trigLines.length === 3 && clearLines.length === 3
        && trigLines.every(l => l.endsWith(' minecraft:redstone_block'))
        && clearLines.every(l => l.endsWith(' minecraft:air'))
        && realM.every((c, idx) => {
          const tg = gM.listener.geom.targets[idx];
          const gx = tg.dx + followM.x, gy = tg.dy + followM.y, gz = tg.dz + followM.z;
          const headId = grM.data[grM.idx(gM.xOffset, c.yb + 1 + gM.yOffset, c.zc + gM.zOffset)];
          const headSt = [...grM.stateIds.entries()].find(([, v]) => v === headId)[0];
          return gx === gM.xOffset - 1 && gy === c.yb + 1 + gM.yOffset && gz === c.zc + gM.zOffset
            && headSt.startsWith('minecraft:repeater[facing=west');
        });
      // ② 全负边界：仅轨道 0 (-10, -5)（不命中行走行）→ sz 仍覆盖 zOff（按钮）、sy 仍覆盖 yOff+2（跟随 CB）
      const rNeg = runE2E(tmpFile, { lane0: { dz: -10, dy: -5 }, settings: sOn });
      const gN = rNeg.result.geometry, lN = gN.listener;
      const negOk = gN.yOffset === 5 && gN.zOffset === 11
        && lN && lN.start.placed && lN.follow.placed && lN.button.placed
        && lN.follow.y < rNeg.result.grid.sy && lN.button.z < rNeg.result.grid.sz;
      if (!(targetsMatchAllChains && negOk)) {
        console.log(`FAIL L6 多轨/全负：multi=${targetsMatchAllChains} neg=${negOk} targets=${JSON.stringify(gM.listener.geom.targets)} negL=${JSON.stringify(lN)}`); ok = false;
      } else console.log('PASS L6 多轨同步与全负边界：3 条链均生成独立 setblock 靶点并严格贴合各链头中继器输入端；全负 (-10,-5) 按钮与 CB 均在网格内');
    } finally {
      try { rmSync(path.join(__dirname, tmpM)); } catch {}
    }
  } finally {
    try { rmSync(path.join(__dirname, tmpFile)); } catch {}
  }
}

// ---------- V 音量还原（2026-10-09，每轨 opt-in · 单轨 Z 偏移 + 中位数主链重定位） ----------
// 监听启用需 lane0（listenerActive = listener.enabled && !!defaultStart）；V2-V5 均传 lane0={0,0}，
//   默认轨道 0 zc=2（让位后），音轨组 dz=6 → 让位后锚点 8（避开默认轨 zc 列的顶层导轨，盒上方恒空气）。
// V1 纯函数：volRestoreGain/volRestoreReqZ/volRestoreZLine（g0 定义、单调性、v=100 恰回锚点、v>100 回 z=1、span≤30 中位数、S>30 保 100 侧 clamp、v=0 过滤、空输入）
// V2 e2e：单轨 velocity 100/90/80/90（g0=gain(8,0)=1−√65/48，span 8.02≤30 → 中位数 reqZ(90)≈12.014 → zLine=12）
//   → 主位恒粉、分支粉连续、末端盒增益容差 ≤1/48、盒上方空气、geometry.volRestore、stats
// V3 截断：velSet {100,5,45}（span 37.99>30）→ 中点 26.995 夹取 [z0−15, z0+15]（保 100 侧）→ zLine=23；v=5 侧 dz=34 截断 |dz|=15 偏音明细
// V4 冲突：A 轨 volRestore（zLine=12）t1 分支（x=3 列）与 B 普通轨（zc=14）t0 三槽盒同列 → 丢弃+明细、不覆盖他轨方块
// V5 零回归：无 volRestore → geometry.volRestore=null、sz 无扩展
{
  const api = context.window.__NBS2SCHEMATIC;
  const { volRestoreGain, volRestoreReqZ, volRestoreZLine } = api;
  const eps = 1e-9;
  // V1 纯函数（锚点 zc=2、yb=0）
  const g1 = volRestoreGain(1, 0);
  const g100ok = Math.abs(g1 - (1 - Math.sqrt(2) / 48)) < eps;
  const gMon = volRestoreGain(2, 0) < volRestoreGain(1, 0) && volRestoreGain(50, 0) === 0;
  const g0ref = volRestoreGain(2, 0); // 1−√5/48 ≈ 0.95342
  const rZ48ok = Math.abs(volRestoreGain(volRestoreReqZ(48, 2, 0), 0) - g0ref * 0.48) < 1e-9; // 逆函数性质
  const rMon = volRestoreReqZ(90, 2, 0) < volRestoreReqZ(50, 2, 0) && volRestoreReqZ(50, 2, 0) < volRestoreReqZ(10, 2, 0);
  const rOvershoot = volRestoreReqZ(130, 2, 0) === 1 && volRestoreReqZ(200, 2, 0) === 1; // 目标增益超 g0 → 只能更近 → z=1
  const rAnchor = Math.abs(volRestoreReqZ(100, 2, 0) - 2.0) < 1e-9; // v=100 → z 恰为锚点
  const zf = volRestoreZLine([100, 90, 80], 2, 0); // span 9.32≤30 → 中位数 = reqZ(90)
  const zfOk = Math.abs(zf - volRestoreReqZ(90, 2, 0)) < 1e-9;
  const zc2 = volRestoreZLine([100, 5, 100], 2, 0); // span 43.65>30 → 中点 23.83 夹取 z0+15 = 17
  const zc2Ok = Math.abs(zc2 - 17) < 1e-9;
  const zf3 = volRestoreZLine([100, 200], 2, 0); // v>100 侧回 z=1；span≤30 → 上中位数 = reqZ(100) = 2
  const zf3ok = Math.abs(zf3 - 2.0) < 1e-9;
  const zEmpty = volRestoreZLine([], 3, 0) === 3 && volRestoreZLine([0, 0], 3, 0) === 3; // 空/v=0 → 锚点
  const zPos = volRestoreZLine([5], 2, 0) >= 1;
  if (!(g100ok && gMon && rZ48ok && rMon && rOvershoot && rAnchor && zfOk && zc2Ok && zf3ok && zEmpty && zPos)) {
    console.log(`FAIL V1 纯函数：g100ok=${g100ok} gMon=${gMon} rZ48ok=${rZ48ok} rMon=${rMon} rOvershoot=${rOvershoot} rAnchor=${rAnchor} zfOk=${zfOk} zc2Ok=${zc2Ok} zf3ok=${zf3ok} zEmpty=${zEmpty} zPos=${zPos}`);
    ok = false;
  } else console.log('PASS V1 纯函数：g0 定义、reqZ 单调/v=100 恰回锚点/v>100 回 z=1/逆函数、span≤30 中位数、S>30 保 100 侧 clamp、v=0 过滤、空输入=锚点');

  // ---------- V1b/V1c/V1d/V6（2026-11-07 新增：符号、中心、下限、分支预算） ----------
  {
    // V1b 负侧：D1 符号语义——v=100 恰回锚点、v<100 更远、v>100 更近（不镜像到另一侧）
    const nAnchor = -24;
    const n100 = volRestoreReqZ(100, nAnchor, 0);
    const n50 = volRestoreReqZ(50, nAnchor, 0);
    const n120 = volRestoreReqZ(120, nAnchor, 0);
    const n200 = volRestoreReqZ(200, nAnchor, 0);
    const v1bOk = Math.abs(n100 - (-24)) < eps          // v=100 → 原位
      && n50 < -24 && n50 > -48                          // v<100 → 更远（同侧）
      && n120 > -24 && n120 < 0                          // v>100 → 更近（同侧）
      && n200 === -1;                                    // 上溢 → 同侧最近格
    if (!v1bOk) {
      console.log(`FAIL V1b 负侧符号：reqZ(100)=${n100} reqZ(50)=${n50} reqZ(120)=${n120} reqZ(200)=${n200}`); ok = false;
    } else console.log('PASS V1b 负侧符号：v=100 → −24（原位）、v=50 → 更远同侧、v=120 → 更近同侧、v=200 → −1');

    // V1c 中心（zAnchor=0，D1 默认朝右）：v=100 恰落最近格 +1；v=50 更远（正侧）；v=120 上溢夹 +1
    const c100 = volRestoreReqZ(100, 0, 0);
    const c50 = volRestoreReqZ(50, 0, 0);
    const c120 = volRestoreReqZ(120, 0, 0);
    const v1cOk = c100 === 1 && c50 > 20 && c50 < 30 && c120 === 1
      && c50 > 0 && c100 > 0 && c120 > 0;                // 全正 = 默认右侧
    if (!v1cOk) {
      console.log(`FAIL V1c 中心：reqZ(100,0)=${c100} reqZ(50,0)=${c50} reqZ(120,0)=${c120}`); ok = false;
    } else console.log(`PASS V1c 中心：zAnchor=0 → v=100 落 +1（最近格）、v=50 落 +${c50.toFixed(2)}（更远）、v=120 上溢夹 +1、全为正（默认朝右）`);

    // V1d zLine 符号钳（N5）：正侧恒 ≥2、负侧恒 ≤−2（第 3/第 2 位盒不得落进行走行 z=0）
    const zlPos = volRestoreZLine([127, 127, 127], 2, 0);
    const zlNeg = volRestoreZLine([127, 127, 127], -24, 0);
    const v1dOk = zlPos >= 2 && zlNeg <= -2;
    if (!v1dOk) {
      console.log(`FAIL V1d zLine 符号钳：正侧=${zlPos}（应≥2） 负侧=${zlNeg}（应≤−2）`); ok = false;
    } else console.log(`PASS V1d zLine 符号钳（N5）：正侧全 127 → ${zlPos}（≥2）、负侧全 127 → ${zlNeg}（≤−2），第 3/第 2 位盒均不落进行走行 z=0`);

    // V1e 负数解析（补充 D1）：zAnchor 为小数时符号仍正确
    const halfNeg = volRestoreReqZ(60, -7.5, 0);
    const v1eOk = halfNeg < 0;
    if (!v1eOk) { console.log(`FAIL V1e 小数锚点：reqZ(60,−7.5)=${halfNeg}（应为负）`); ok = false; }
    else console.log('PASS V1e 小数锚点：reqZ(60,−7.5) 为负（符号随锚点）');
  }

  // V2/V3/V4/V5 e2e（合成 NBS；监听启用 + 音轨组 dz=6 → 锚点 8）
  const nbs = makeNbs({ tempoTps: 20, songLength: 4, noteSpecs: [
    { tick: 0, layer: 0, instrument: 0, key: 40, velocity: 100 },
    { tick: 1, layer: 0, instrument: 0, key: 41, velocity: 90 },
    { tick: 2, layer: 0, instrument: 0, key: 42, velocity: 80 },
    { tick: 3, layer: 0, instrument: 0, key: 43, velocity: 90 },
  ]});
  const tmpFile = 'synth_v.nbs';
  writeFileSync(path.join(__dirname, tmpFile), nbs);
  const sV = { customInstrumentMap: new Map(), listener: { enabled: true } };
  const l0V = { dz: 0, dy: 0 };
  const rV = runE2E(tmpFile, { lane0: l0V, groups: [{ layers: [0], volRestore: true }], groupStarts: [{ dz: 6, dy: 0 }], settings: sV });
  try {
    const gV = rV.result.geometry, grV = rV.result.grid;
    const chV = rV.result.chains.find(c => c.volRestore);
    const entry = gV.volRestore && gV.volRestore[0];
    const g0A = volRestoreGain(8, 0); // 锚点 8（全局让位 shift=2：车道 dz=6 → 8）→ g0 = 1−√65/48
    // zLine=12 → 正侧分支可达 [max(12−15,1)=1, 27] → zLo=1 → zExtra=0、zOffset=1；zHi=27 → sz=29；主位网格 13
    const xoV = gV.xOffset;
    const mainZ = entry && entry.zLine + gV.zOffset;
    const idWire = grV.stateIds.get('minecraft:redstone_wire');
    const stOf = (x, y, z) => { const id = grV.data[grV.idx(x, y, z)]; return id === 0 ? null : [...grV.stateIds.entries()].find(([, v]) => v === id)[0]; };
    const boxAt = (x, z) => (stOf(x, 1, z) || '').startsWith('minecraft:note_block');
    // 主链重定位：velSet {100,90,80} → 中位数 reqZ(90)≈12.014 → zLine=round 12
    const v2coreOk = gV.volRestore && gV.volRestore.length === 1
      && entry.anchorZc === 8 && entry.zLine === 12 && entry.noteCount === 3
      && Math.abs(entry.g0 - g0A) < eps && entry.clampedTo100 === false
      && chV.zc === 12 && gV.zOffset === 1 && grV.sz === 29; // N7：分支可达 [1,27] → 无额外负向平移
    if (!v2coreOk) {
      console.log(`FAIL V2 主链重定位：entry=${JSON.stringify(entry)} chV.zc=${chV && chV.zc} zOff=${gV.zOffset} sz=${grV.sz}`); ok = false;
    } else console.log('PASS V2 主链重定位：锚点 zc=8 → zLine=12（中位数 12.014 取整，span 8.0≤30）、g0=1−√65/48、zOffset=1、sz=29、geometry.volRestore 齐备');
    // t0 v=100 → dz=−4 末端 z=8（网格 9）：主位粉 + 分支粉 z=11..9 网格 12..10 + 末端盒
    const t0ok = grV.data[grV.idx(1 + xoV, 1, mainZ)] === idWire
      && [10, 11, 12].every(z => grV.data[grV.idx(1 + xoV, 1, z)] === idWire)
      && boxAt(1 + xoV, 9) && stOf(1 + xoV, 0, 9) === 'minecraft:snow_block'
      && grV.data[grV.idx(1 + xoV, 1, 8)] === 0;
    // t1/t3 v=90 → dz=0 盒在主位（网格 13）：note=key−33=8 / 10
    const t1ok = stOf(3 + xoV, 1, mainZ) === 'minecraft:note_block[instrument=harp,note=8,powered=false]' && stOf(3 + xoV, 0, mainZ) === 'minecraft:snow_block';
    const t3ok = stOf(7 + xoV, 1, mainZ) === 'minecraft:note_block[instrument=harp,note=10,powered=false]';
    // t2 v=80 → dz=+4 末端 z=16（网格 17）：主位粉 + 分支粉 z=13..15 网格 14..16 + 末端盒
    const t2ok = grV.data[grV.idx(5 + xoV, 1, mainZ)] === idWire
      && [14, 15, 16].every(z => grV.data[grV.idx(5 + xoV, 1, z)] === idWire)
      && boxAt(5 + xoV, 17) && stOf(5 + xoV, 0, 17) === 'minecraft:snow_block'
      && grV.data[grV.idx(5 + xoV, 1, 18)] === 0;
    if (!(t0ok && t1ok && t2ok && t3ok)) {
      console.log(`FAIL V2 放置：t0=${t0ok} t1=${t1ok} t2=${t2ok} t3=${t3ok} mainZ=${mainZ}`); ok = false;
    } else console.log('PASS V2 放置：v=100 → 分支粉 z=11..9 + 末端盒 z=8；v=90 → 盒在主位（dz=0）；v=80 → 分支粉 z=13..15 + 末端盒 z=16');
    // 末端盒增益容差（量化总误差 ≤1 格 → ≤1/48）
    const gainAt = z => volRestoreGain(z, 0);
    const tolOk = Math.abs(gainAt(8) - 1.0 * entry.g0) <= 1e-9 // z0=锚点 → 精确
      && Math.abs(gainAt(12) - 0.9 * entry.g0) <= 1 / 48 + 1e-9
      && Math.abs(gainAt(16) - 0.8 * entry.g0) <= 1 / 48 + 1e-9;
    if (!tolOk) {
      console.log(`FAIL V2 增益容差：g(8)=${gainAt(8)} vs g0=${entry.g0}；g(12)=${gainAt(12)} vs 0.9g0=${0.9 * entry.g0}；g(16)=${gainAt(16)} vs 0.8g0=${0.8 * entry.g0}`); ok = false;
    } else console.log('PASS V2 增益容差：g(8)=g0 精确（z0=锚点）、|g(12)−0.9g0|、|g(16)−0.8g0| ≤1/48（量化）');
    // 盒上方空气（pos.up 非空气 = 完全静音，1.21.11 实锤）
    let topAirOk = true;
    for (let z = 0; z < grV.sz; z++) {
      for (let x = 0; x < grV.sx; x++) {
        if (boxAt(x, z) && grV.data[grV.idx(x, 2, z)] !== 0) { topAirOk = false; console.log(`FAIL V2 盒上方非空气 x=${x} z=${z}`); }
      }
    }
    if (topAirOk) console.log('PASS V2 盒上方恒空气（badTop 护栏：非空气遮挡 = 完全静音）');
    // stats：4 盒、无丢弃（单音/tick）、明细含重定位提示
    const stV = rV.result.stats;
    const statOk = stV.noteBlocks === 4 && stV.volRestoreNotes === 4 && stV.notesDiscarded === 0
      && stV.discardedDetails.some(d => d.includes('音量还原') && d.includes('主链已重定位'));
    if (!statOk) {
      console.log(`FAIL V2 stats：noteBlocks=${stV.noteBlocks} volRestoreNotes=${stV.volRestoreNotes} notesDiscarded=${stV.notesDiscarded} details=${JSON.stringify(stV.discardedDetails)}`); ok = false;
    } else console.log('PASS V2 stats：4 盒全入 volRestoreNotes、0 丢弃、明细含重定位提示');

    // V3 截断：velSet {100,5,45}（span 37.99>30）→ 中点 26.995 夹取 [z0−15=−7, z0+15=23] → zLine=23
    //   v=100 → dz=−15 末端 z=8（100 侧恰抵边界，精确）；v=5 → dz=34 截断 |dz|=15 末端 z=38（偏音明细）；v=45 → dz=7 末端 z=30
    const nbs3 = makeNbs({ tempoTps: 20, songLength: 3, noteSpecs: [
      { tick: 0, layer: 0, instrument: 0, key: 45, velocity: 100 },
      { tick: 1, layer: 0, instrument: 0, key: 46, velocity: 5 },
      { tick: 2, layer: 0, instrument: 0, key: 47, velocity: 45 },
    ]});
    const tmpFile3 = 'synth_v3.nbs';
    writeFileSync(path.join(__dirname, tmpFile3), nbs3);
    const rV3 = runE2E(tmpFile3, { lane0: l0V, groups: [{ layers: [0], volRestore: true }], groupStarts: [{ dz: 6, dy: 0 }], settings: sV });
    try {
      const e3 = rV3.result.geometry.volRestore[0];
      const gr3 = rV3.result.grid;
      const zo3 = rV3.result.geometry.zOffset; // 下界 23−15=8 ≥0 → zOffset=1
      const boxZs3 = [];
      for (let z = 0; z < gr3.sz; z++) {
        for (let x = 0; x < gr3.sx; x++) {
          const id = gr3.data[gr3.idx(x, 1, z)];
          if (id !== 0) {
            const st = [...gr3.stateIds.entries()].find(([k, v]) => v === id)[0];
            if (st.startsWith('minecraft:note_block')) boxZs3.push({ x, z });
          }
        }
      }
      const z0v = Math.round(volRestoreReqZ(100, e3.anchorZc, 0)) + zo3; // 100 侧盒网格 z = 8+1 = 9
      const allIn15 = boxZs3.every(b => Math.abs(b.z - (e3.zLine + zo3)) <= 15);
      const v3trunc = rV3.result.stats.discardedDetails.some(d => d.includes('截断'));
      const v100exact = boxZs3.some(b => b.z === z0v);
      const v3ok = e3.clampedTo100 === false && e3.zLine === 23 && boxZs3.length === 3
        && allIn15 && v3trunc && v100exact && gr3.sz === 40; // zHi=max(24,38)=38 → sz=40
      if (!v3ok) {
        console.log(`FAIL V3 截断：zLine=${e3 && e3.zLine} boxes=${JSON.stringify(boxZs3)} clamped=${e3 && e3.clampedTo100} trunc=${v3trunc} z0v=${z0v} zo3=${zo3} sz=${gr3.sz}`); ok = false;
      } else console.log('PASS V3 截断：span 38>30 → zLine=23（中点夹取保 100 侧）、3 盒全在 zLine±15、v=100 侧恰抵边界精确（网格 z=9）、v=5 侧 |dz|=15 截断偏音明细');
    } finally {
      try { rmSync(path.join(__dirname, tmpFile3)); } catch {}
    }

    // V4 冲突：A 轨 volRestore（锚点 8，velSet {100,50} → zs {8,28.013} → 中位数 28.013 偏移 20>15 → 回退中点 18.007 → zLine=18）
    //   B 轨普通 zc=14（dz=12 让位，3 layer 同刻和弦 → 三槽盒 z=13/14/15），先于 A 处理（groups[0]）
    //   A t0 v=100 分支（z=17..8）与 B slot1 盒 (1,1,15) 交叠 → 丢弃+明细（z=8）、不覆盖 B 盒；
    //   A t1 v=50 分支（z=19..28，x=3）与 B 无交叠（B t1 主位粉 z=14）→ 正常放置（末端盒 z=28）
    const nbs4 = makeNbs({ tempoTps: 20, songLength: 2, layers: 4, noteSpecs: [
      { tick: 0, layer: 0, instrument: 0, key: 40, velocity: 100 },
      { tick: 1, layer: 0, instrument: 0, key: 41, velocity: 50 },
      { tick: 0, layer: 1, instrument: 0, key: 50 },
      { tick: 0, layer: 2, instrument: 1, key: 51 },
      { tick: 0, layer: 3, instrument: 2, key: 52 },
    ]});
    const tmpFile4 = 'synth_v4.nbs';
    writeFileSync(path.join(__dirname, tmpFile4), nbs4);
    const rV4 = runE2E(tmpFile4, {
      lane0: l0V,
      groups: [{ layers: [1, 2, 3] }, { layers: [0], volRestore: true }],
      groupStarts: [{ dz: 12, dy: 0 }, { dz: 6, dy: 0 }],
      settings: sV,
    });
    try {
      const gr4 = rV4.result.grid; // zOff=1 → A 主位网格 19、B 三槽盒网格 14/15/16
      const xo4 = rV4.result.geometry.xOffset;
      const st4 = rV4.result.stats;
      const e4 = rV4.result.geometry.volRestore[0];
      const stOf4 = (x, y, z) => { const id = gr4.data[gr4.idx(x, y, z)]; return id === 0 ? null : [...gr4.stateIds.entries()].find(([, v]) => v === id)[0]; };
      const a4drop = e4.zLine === 18 && e4.clampedTo100 === false
        && st4.discardedDetails.filter(d => d.includes('音量还原分支格') && d.includes('被占用，丢弃')).length === 1
        && st4.discardedDetails.some(d => d.includes('z=8') && d.includes('被占用'));
      // A t0 分支整体未放置：末端盒位 (1+xo4,1,8) 网格 9 为空、分支格 (1+xo4,1,16) 网格 17 为空（B 盒在网格 15）
      const aDropOk = stOf4(1 + xo4, 1, 9) === null && stOf4(1 + xo4, 1, 17) === null;
      // A t1 v=50 → 分支 z=19..27 网格 20..28 + 末端盒 (3+xo4,1,28) 网格 29（note=key41−33=8）
      const aT1ok = stOf4(3 + xo4, 1, 29) === 'minecraft:note_block[instrument=harp,note=8,powered=false]'
        && [20, 21, 22, 23, 24, 25, 26, 27, 28].every(z => gr4.data[gr4.idx(3 + xo4, 1, z)] === gr4.stateIds.get('minecraft:redstone_wire'));
      // B 三槽盒未被覆盖：网格 14/15/16 均 note_block（slot2 z=13→14、主位 z=14→15、slot1 z=15→16）
      const bSlots = [14, 15, 16].map(z => stOf4(1 + xo4, 1, z) || '');
      const bCok = bSlots.every(s => s.startsWith('minecraft:note_block'))
        && st4.noteBlocks === 4 && st4.volRestoreNotes === 1 && st4.notesDiscarded === 1; // A 1 盒 + B 3 盒
      const v4ok = a4drop && aDropOk && aT1ok && bCok;
      if (!v4ok) {
        console.log(`FAIL V4 冲突：a4drop=${a4drop} aDropOk=${aDropOk} aT1ok=${aT1ok} bCok=${bCok} noteBlocks=${st4.noteBlocks} volNotes=${st4.volRestoreNotes} disc=${st4.notesDiscarded} details=${JSON.stringify(st4.discardedDetails)}`); ok = false;
      } else console.log('PASS V4 冲突：A t0 分支（z=17..8）与 B 普通轨 slot1 盒 (1,1,15) 交叠 → 丢弃+明细（z=8）、分支整体不放置；A t1 正常、B 三槽盒未被覆盖（4 盒全在）');
    } finally {
      try { rmSync(path.join(__dirname, tmpFile4)); } catch {}
    }

    // V5 零回归：同一 NBS 不开 volRestore → geometry.volRestore=null、sz 无扩展
    const rV5 = runE2E(tmpFile, { lane0: l0V, groups: [{ layers: [0] }], groupStarts: [{ dz: 6, dy: 0 }], settings: sV });
    const v5ok = rV5.result.geometry.volRestore === null
      && rV5.result.grid.sz === 11 // 普通：zMax=8 → zHi=9、zOff=1 → sz=11
      && rV5.result.stats.volRestoreNotes === 0;
    if (!v5ok) {
      console.log(`FAIL V5 零回归：volRestore=${rV5.result.geometry.volRestore} sz=${rV5.result.grid.sz} notes=${rV5.result.stats.volRestoreNotes}`); ok = false;
    } else console.log('PASS V5 零回归：未启用 → geometry.volRestore=null、sz=11 无扩展、volRestoreNotes=0');

    // ---------- N5a（2026-11-07 新增）：高 velocity 不得把主链压进行走行 ----------
    //   触发条件：锚点很小（≤2）。车道 dz=0 → 全局让位 2 → 锚点 2；v=127 → target=g0×1.27 > 1 → 上溢回 z=1
    //   → zs=[1] → zLine 未钳时 =1 → 主链 zc=1 → 第 3 位盒 z=0 = 矿车行走行。
    //   期望：zLine 钳到 2，主链 zc=2，全部盒 z≥1。
    const nbsN5 = makeNbs({ tempoTps: 20, songLength: 2, noteSpecs: [
      { tick: 0, layer: 0, instrument: 0, key: 40, velocity: 127 },
      { tick: 1, layer: 0, instrument: 0, key: 41, velocity: 127 },
    ]});
    const tmpN5 = 'synth_n5.nbs';
    writeFileSync(path.join(__dirname, tmpN5), nbsN5);
    try {
      const rN5 = runE2E(tmpN5, { lane0: { dz: 5, dy: 0 }, groups: [{ layers: [0], volRestore: true }], groupStarts: [{ dz: 0, dy: 0 }], settings: sV });
      const eN5 = rN5.result.geometry.volRestore[0];
      const grN5 = rN5.result.grid;
      const zoN5 = rN5.result.geometry.zOffset;
      // 收集全部音符盒的布局 z（网格 z − zOffset）
      const boxZ = [];
      for (let z = 0; z < grN5.sz; z++) for (let x = 0; x < grN5.sx; x++) {
        const id = grN5.data[grN5.idx(x, 1, z)];
        if (id !== 0) {
          const st = [...grN5.stateIds.entries()].find(([, v]) => v === id)[0];
          if (st.startsWith('minecraft:note_block')) boxZ.push(z - zoN5);
        }
      }
      const n5ok = eN5.zLine >= 2 && boxZ.length === 2 && boxZ.every(z => z >= 1);
      if (!n5ok) {
        console.log(`FAIL N5a zc 下限：zLine=${eN5.zLine}（应≥2）盒 z=${JSON.stringify(boxZ)}（应全≥1）`); ok = false;
      } else console.log(`PASS N5a zc 下限（N5）：全 v=127 → zLine=${eN5.zLine}（钳到 ≥2）、${boxZ.length} 盒 z=${JSON.stringify(boxZ)} 全部 ≥1，无盒落进行走行 z=0`);

      // ---------- N2a（新增）：重定位撞邻链时放弃重定位、不覆盖 ----------
      //   A 轨（volRestore，dz=6→让位 8，v=70）→ zLine=20；B 轨（普通，dz=18→让位 20）→ 撞上。
      //   期望：A 放弃重定位（保持 8）+ 明细告警；B 的音符盒完好。
      const nbsN2 = makeNbs({ tempoTps: 20, songLength: 2, layers: 2, noteSpecs: [
        { tick: 0, layer: 0, instrument: 0, key: 40, velocity: 70 },
        { tick: 1, layer: 0, instrument: 0, key: 41, velocity: 70 },
        { tick: 0, layer: 1, instrument: 1, key: 50 },
      ]});
      const tmpN2 = 'synth_n2.nbs';
      writeFileSync(path.join(__dirname, tmpN2), nbsN2);
      try {
        const rN2 = runE2E(tmpN2, {
          lane0: l0V,
          groups: [{ layers: [1] }, { layers: [0], volRestore: true }],
          groupStarts: [{ dz: 18, dy: 0 }, { dz: 6, dy: 0 }],
          settings: sV,
        });
        const eN2 = rN2.result.geometry.volRestore[0];
        const n2warn = rN2.result.stats.discardedDetails.some(d => d.includes('音量还原重定位目标') && d.includes('冲突'));
        const n2ok = n2warn && Math.abs(eN2.zLine - eN2.anchorZc) < 1e-9;   // 未重定位
        if (!n2ok) {
          console.log(`FAIL N2a 碰撞护栏：warn=${n2warn} anchor=${eN2.anchorZc} zLine=${eN2.zLine} details=${JSON.stringify(rN2.result.stats.discardedDetails)}`); ok = false;
        } else console.log(`PASS N2a 碰撞护栏（N2）：A 重定位目标与 B（z=${eN2.anchorZc}）冲突 → 放弃重定位（zLine 保持 ${eN2.zLine}）+ 明细告警`);
      } finally {
        try { rmSync(path.join(__dirname, tmpN2)); } catch {}
      }
    } finally {
      try { rmSync(path.join(__dirname, tmpN5)); } catch {}
    }

    // ---------- D4（2026-11-07 新增）：让位只在必要时全局平移 ----------
    //   ① 默认布局（轨道 0 在 z=0）→ 撞行走行 → 全局平移 2，与旧行为一致
    //   ② 两条链都远离行走行 → shift=0，保持用户位置
    const d4a = runE2E(tmpFile, { lane0: { dz: 0, dy: 0 }, groups: [{ layers: [0] }], groupStarts: [{ dz: 3, dy: 0 }], settings: sV });
    const d4aShift = d4a.result.chains.filter(c => !c.isRefLane).map(c => c.zc);
    const d4aOk = d4aShift[0] === 2 && d4aShift[1] === 5;   // 轨道0 0→2、车道 3→5（全局平移，间距保持 3）
    if (!d4aOk) { console.log(`FAIL D4a 默认让位：zc=${JSON.stringify(d4aShift)}（期望 [2,5]）`); ok = false; }
    else console.log('PASS D4a 默认让位：轨道 0 在 z=0 → 全局平移 2 → 轨道0=2、车道=5（与旧行为一致，间距保持 3）');

    const d4b = runE2E(tmpFile, { lane0: { dz: 0, dy: 0 }, groups: [{ layers: [0] }], groupStarts: [{ dz: -24, dy: 0 }], settings: sV });
    const d4bShift = d4b.result.chains.filter(c => !c.isRefLane).map(c => c.zc);
    // 轨道 0 仍在 z=0 → 撞行走行 → 全局平移 26（−24 → 2）；间距保持
    const d4bOk = d4bShift[0] === 26 && d4bShift[1] === 2;
    if (!d4bOk) { console.log(`FAIL D4b 负起点+轨道0撞0：zc=${JSON.stringify(d4bShift)}（期望 [26,2]）`); ok = false; }
    else console.log('PASS D4b 负起点+轨道0撞0：全局平移 26 → 轨道0=26、车道 −24→2（链间距保持 24，用户位置相对关系不变）');

    const d4c = runE2E(tmpFile, { lane0: { dz: 5, dy: 0 }, groups: [{ layers: [0] }], groupStarts: [{ dz: 9, dy: 0 }], settings: sV });
    const d4cShift = d4c.result.chains.filter(c => !c.isRefLane).map(c => c.zc);
    const d4cOk = d4cShift[0] === 5 && d4cShift[1] === 9;   // 都不撞 0 → 零平移（旧行为会按 minZc=5 → shift=0 也成立）
    const d4cWarn = d4c.result.stats.discardedDetails.some(d => d.includes('矿车行走行让位'));
    if (!d4cOk || d4cWarn) { console.log(`FAIL D4c 远离行走行：zc=${JSON.stringify(d4cShift)}（期望 [5,9]）warn=${d4cWarn}`); ok = false; }
    else console.log('PASS D4c 远离行走行：两条链都不撞 z=0 → 零平移（zc=[5,9] 保持用户位置）、无让位明细');

    // D4d：用户诉求 3 —— 负起点车道 + 轨道 0 也被拖走 → 全部保持原位
    const d4d = runE2E(tmpFile, { lane0: { dz: 6, dy: 0 }, groups: [{ layers: [0] }], groupStarts: [{ dz: -24, dy: 0 }], settings: sV });
    const d4dShift = d4d.result.chains.filter(c => !c.isRefLane).map(c => c.zc);
    const d4dOk = d4dShift[0] === 6 && d4dShift[1] === -24;
    if (!d4dOk) { console.log(`FAIL D4d 负起点保持：zc=${JSON.stringify(d4dShift)}（期望 [6,−24]）`); ok = false; }
    else console.log('PASS D4d 负起点保持（用户诉求 3）：轨道 0 在 6、车道在 −24，两者都不撞行走行 → 全部保持原位，v=100 的盒就在 −24');

    // ---------- D4e（2026-11-08 新增）：三维让位判定 —— 用户实测布局回归 ----------
    //   用户 debug.debug.json：轨道 0 在 (dz=0, dy=24)（方块全在 y=24…28，离行走线 24 格）+
    //   22 条车道左右对称（最左 dz=−24）。旧判定只看 Z → 轨道 0 命中 → 全局 +26 → 车道 −24 变 +2（左右翻转）。
    //   新判定加 Y 条件（yb ∈ [−4,1]）→ 无链占用行走行 → 零平移，车道保持 −24、g0 恢复 0.4996。
    const d4e = runE2E(tmpFile, { lane0: { dz: 0, dy: 24 }, groups: [{ layers: [0], volRestore: true }], groupStarts: [{ dz: -24, dy: 0 }], settings: sV });
    const d4eShift = d4e.result.chains.filter(c => !c.isRefLane).map(c => c.zc);
    const d4eWarn = d4e.result.stats.discardedDetails.some(d => d.includes('矿车行走行让位'));
    const d4eEntry = d4e.result.geometry.volRestore && d4e.result.geometry.volRestore[0];
    const d4eOk = d4eShift[0] === 0 && !d4eWarn
      && d4eEntry && d4eEntry.anchorZc === -24 && d4eShift[1] === d4eEntry.zLine
      && d4eEntry.g0 > 0.49 && d4eEntry.g0 < 0.51;
    if (!d4eOk) {
      console.log(`FAIL D4e 抬高轨道 0 不触发让位：zc=${JSON.stringify(d4eShift)}（期望 [0, zLine]）warn=${d4eWarn} entry=${JSON.stringify(d4eEntry)}`); ok = false;
    } else console.log(`PASS D4e 三维让位（用户实测布局）：轨道 0 在 dy=24 不占行走行 → 零平移（zc=[0,${d4eShift[1]}]，第二项为重定位结果）、无让位明细、anchorZc=−24、g0=${d4eEntry.g0.toFixed(4)}（>0 有效）`);

    // ---------- G1（2026-11-08 新增）：g0=0（锚点超 48 格）必须报错，不静默生成坏产物 ----------
    //   车道 dz=48 → hypot(48,1) ≥ 48 → g0=0 → 目标增益恒 0 → 每盒都被 ±15 截断、音量还原静默失效。
    //   对照组：同一位置**不勾**音量还原 → 不报错、正常生成（普通车道不受此护栏影响）。
    let g1Threw = null;
    try {
      runE2E(tmpFile, { lane0: { dz: 5, dy: 0 }, groups: [{ layers: [0], volRestore: true }], groupStarts: [{ dz: 48, dy: 0 }], settings: sV });
    } catch (e) { g1Threw = e.message; }
    const g1ok = !!g1Threw && g1Threw.includes('增益为 0');
    let g1CtrlOk = false;
    try {
      const g1c = runE2E(tmpFile, { lane0: { dz: 5, dy: 0 }, groups: [{ layers: [0] }], groupStarts: [{ dz: 48, dy: 0 }], settings: sV });
      g1CtrlOk = g1c.result.chains.filter(c => !c.isRefLane).map(c => c.zc).join(',') === '5,48'
        && g1c.result.geometry.volRestore === null;
    } catch (e) { g1CtrlOk = false; }
    if (!g1ok || !g1CtrlOk) {
      console.log(`FAIL G1 g0 护栏：threw=${JSON.stringify(g1Threw)} ctrl=${g1CtrlOk}`); ok = false;
    } else console.log('PASS G1 g0 护栏：音量还原车道拖到 dz=48（增益 0）→ 生成报错「增益为 0」；同位置不勾还原 → 正常生成（普通车道不受限）');
  } finally {
    try { rmSync(path.join(__dirname, tmpFile)); } catch {}
  }
}

// ---------- Z（2026-11-08）：readZip 读写往返 + 工程文件格式 ----------
{
  const { buildZip, readZip, zipCrc32 } = context.window.__NBS2SCHEMATIC;
  const enc = new TextEncoder();
  const a = enc.encode('hello 工程');
  const b = new Uint8Array(70000);            // >64KB：覆盖「大条目 + 中央目录偏移」
  for (let i = 0; i < b.length; i++) b[i] = (i * 37) & 0xFF;
  const zip = buildZip([{ name: 'a.txt', data: a }, { name: 'dir/b.bin', data: b }]);
  const back = readZip(zip);
  const roundOk = back.size === 2
    && Buffer.from(back.get('a.txt')).equals(Buffer.from(a))
    && Buffer.from(back.get('dir/b.bin')).equals(Buffer.from(b))
    && back.get('dir/b.bin').length === 70000;
  if (!roundOk) { console.log(`FAIL Z1 zip 往返：size=${back.size} a=${!!back.get('a.txt')} bLen=${back.get('dir/b.bin') && back.get('dir/b.bin').length}`); ok = false; }
  else console.log('PASS Z1 zip 读写往返：buildZip → readZip 两条目（含 >64KB）名字与字节逐字一致');

  // Z2 损坏检测：翻一个数据字节 → CRC 失败；截断 → 找不到 EOCD
  const bad = zip.slice();
  bad[30 + 'a.txt'.length] ^= 0xFF;
  let z2a = null; try { readZip(bad); } catch (e) { z2a = e.message; }
  let z2b = null; try { readZip(zip.slice(0, zip.length - 10)); } catch (e) { z2b = e.message; }
  const z2ok = !!z2a && z2a.includes('CRC') && !!z2b && z2b.includes('目录结尾');
  if (!z2ok) { console.log(`FAIL Z2 zip 损坏检测：crc=${JSON.stringify(z2a)} trunc=${JSON.stringify(z2b)}`); ok = false; }
  else console.log('PASS Z2 zip 损坏检测：翻字节 → CRC 校验失败；截断 → 「找不到目录结尾记录」');

  // Z3 非 STORE（method≠0）拒绝：手改中央目录 method 字段
  const deflated = zip.slice();
  // 中央目录起点 = EOCD 记录的 centralOffset
  const eocdPos = zip.length - 22;
  const centralOff = zip[eocdPos + 16] | (zip[eocdPos + 17] << 8) | (zip[eocdPos + 18] << 16) | (zip[eocdPos + 19] << 24);
  deflated[centralOff + 10] = 8;   // method = deflate
  let z3msg = null; try { readZip(deflated); } catch (e) { z3msg = e.message; }
  const z3ok = !!z3msg && z3msg.includes('只支持 STORE');
  if (!z3ok) { console.log(`FAIL Z3 非 STORE 拒绝：${JSON.stringify(z3msg)}`); ok = false; }
  else console.log('PASS Z3 非 STORE 拒绝：method=8 条目 → 报错「只支持 STORE 格式」');

  // Z4 工程文件端到端：exportProject 逻辑（buildStatePayload + 格式包装）→ importProject 全链恢复
  //   直接调 UI 函数需要 DOM 桩（smoke 覆盖）；此处只验格式契约：format/formatVersion/meta.state 可往返
  const st = { v: 2, selectedLayers: [0], lanes: [{ tracks: [0], start: { dz: 3, dy: 0 }, volRestore: false }] };
  const proj = { format: 'nbs2schematic-project', formatVersion: 1, meta: { exportedAt: 1, song: { fileName: 'x.nbs', bytes: 8 }, font: null }, state: st };
  const pz = buildZip([{ name: 'song.nbs', data: new Uint8Array([1, 2, 3]) }, { name: 'project.json', data: enc.encode(JSON.stringify(proj)) }]);
  const pBack = readZip(pz);
  const pj = JSON.parse(new TextDecoder().decode(pBack.get('project.json')));
  const z4ok = pj.format === 'nbs2schematic-project' && pj.formatVersion === 1
    && pj.state.lanes[0].start.dz === 3 && pBack.get('song.nbs').length === 3;
  if (!z4ok) { console.log(`FAIL Z4 工程格式契约：${JSON.stringify(pj).slice(0, 200)}`); ok = false; }
  else console.log('PASS Z4 工程格式契约：format/formatVersion/meta/state 与 song.nbs 条目往返完整');
}

// ---------- W 分支底座（2026-11-07 用户反馈）与 X 徽章音高越界 ----------
{
  // W：音量还原的纯粉分支格下方必须有雪块底座（此前只写红石粉 → 游戏内是浮空线）
  const { volRestoreReqZ: rq } = context.window.__NBS2SCHEMATIC;
  const nbsW = makeNbs({ tempoTps: 20, songLength: 2, noteSpecs: [
    { tick: 0, layer: 0, instrument: 0, key: 40, velocity: 100 },
    { tick: 1, layer: 0, instrument: 0, key: 41, velocity: 60 },
  ]});
  const tmpW = 'synth_w.nbs';
  writeFileSync(path.join(__dirname, tmpW), nbsW);
  try {
    const sW = { customInstrumentMap: new Map(), listener: { enabled: true } };
    const rW = runE2E(tmpW, { lane0: { dz: 6, dy: 0 }, groups: [{ layers: [0], volRestore: true }], groupStarts: [{ dz: 8, dy: 0 }], settings: sW });
    const grW = rW.result.grid, zoW = rW.result.geometry.zOffset;
    const idWireW = grW.stateIds.get('minecraft:redstone_wire');
    const orphans = [];
    let branchWires = 0;
    for (let z = 0; z < grW.sz; z++) for (let x = 0; x < grW.sx; x++) {
      if (grW.data[grW.idx(x, 1, z)] !== idWireW) continue;
      branchWires++;
      if (grW.data[grW.idx(x, 0, z)] === 0) orphans.push({ x, z: z - zoW });
    }
    const wOk = branchWires > 0 && orphans.length === 0;
    if (!wOk) {
      console.log(`FAIL W 分支底座：红石粉 ${branchWires} 格，其中下方悬空 ${orphans.length} 格 ${JSON.stringify(orphans.slice(0, 6))}`); ok = false;
    } else console.log(`PASS W 分支底座：${branchWires} 格红石粉全部有雪块托底（此前分支中段悬空）`);
  } finally {
    try { rmSync(path.join(__dirname, tmpW)); } catch {}
  }

  // X：车道徽章须同时报「同 tick 超 3 位」与「音高越界」（此前只报前者，生成却报两者合计）
  const api = context.window.__NBS2SCHEMATIC;
  const songX = { layers: [
    { notes: new Map([[0, { key: 40, instrument: 0, velocity: 100 }], [1, { key: 20, instrument: 0, velocity: 100 }]]) }, // key=20 越界
    { notes: new Map([[0, { key: 41, instrument: 0, velocity: 100 }]]) },
    { notes: new Map([[0, { key: 42, instrument: 0, velocity: 100 }]]) },
    { notes: new Map([[0, { key: 43, instrument: 0, velocity: 100 }]]) },   // 同 tick 4 个 → 超 3 位
  ]};
  const stX = api.laneConflictStats(songX, [0, 1, 2, 3]);
  const bdX = api.laneConflictBadge(stX);
  const xOk = stX.outOfRange === 1 && stX.discarded === 1 && bdX.warn
    && bdX.text.includes('音高越界') && bdX.text.includes('超 3 位');
  if (!xOk) {
    console.log(`FAIL X 徽章：outOfRange=${stX.outOfRange}（应 1）discarded=${stX.discarded}（应 1）badge="${bdX.text}"`); ok = false;
  } else console.log(`PASS X 徽章：同时报出两类丢弃（"${bdX.text}"）——此前只报超 3 位，与生成端 notesDiscarded 不一致`);

  // X2：无任何问题时仍是「✓ 无冲突」
  const stX2 = api.laneConflictStats({ layers: [{ notes: new Map([[0, { key: 40, instrument: 0, velocity: 100 }]]) }] }, [0]);
  const bdX2 = api.laneConflictBadge(stX2);
  const x2Ok = !bdX2.warn && bdX2.text.includes('无冲突');
  if (!x2Ok) { console.log(`FAIL X2 无冲突徽章："${bdX2.text}"`); ok = false; }
  else console.log(`PASS X2 无冲突徽章："${bdX2.text}"`);
}

// ---------- Y：P0-P2 优化 + MiauNoteBlock 嵌入协议单测 ----------
{
  const api = context.window.__NBS2SCHEMATIC;
  const {
    packBlockStates, decodePacked, escHtml,
    buildMinecartRpMcmeta, buildMinecartRpZip, readZip,
    formatPreviewBlock, buildAudioPreviewEvents,
    buildMiauEmbedUrl, MIAU_PRIMARY_ORIGIN, MIAU_BACKUP_ORIGIN,
  } = api;

  // Y1：packBlockStates 32位累加版与 BigInt 参考实现逐位等价（覆盖 2/3/5/7/9/13 bit 跨 64-bit 边界）+ decodePacked 返回 Uint16Array
  function refPackBigInt(ids, paletteSize) {
    const bits = Math.max(2, Math.ceil(Math.log2(Math.max(2, paletteSize))));
    const totalBits = ids.length * bits;
    const longCount = Math.ceil(totalBits / 64);
    const longs = new BigInt64Array(longCount);
    const mask = (1n << BigInt(bits)) - 1n;
    for (let i = 0; i < ids.length; i++) {
      const bitPos = i * bits;
      const word = bitPos >> 6;
      const off = BigInt(bitPos & 63);
      const val = BigInt(ids[i]) & mask;
      longs[word] = BigInt.asIntN(64, BigInt.asUintN(64, longs[word]) | (val << off));
      const spill = Number(off) + bits - 64;
      if (spill > 0) {
        longs[word + 1] = BigInt.asIntN(64, BigInt.asUintN(64, longs[word + 1]) | (val >> (64n - off)));
      }
    }
    return { bits, longs };
  }
  let y1Ok = true;
  let y1Detail = '';
  for (const paletteSize of [2, 4, 8, 17, 65, 257, 4097]) {
    const n = 137;
    const ids = new Uint16Array(n);
    for (let i = 0; i < n; i++) ids[i] = (i * 37 + 13) % paletteSize;
    const got = packBlockStates(ids, paletteSize);
    const ref = refPackBigInt(ids, paletteSize);
    if (got.bits !== ref.bits || got.longs.length !== ref.longs.length) {
      y1Ok = false; y1Detail = `p=${paletteSize} shape mismatch`; break;
    }
    for (let w = 0; w < ref.longs.length; w++) {
      if (got.longs[w] !== ref.longs[w]) {
        y1Ok = false; y1Detail = `p=${paletteSize} word=${w} got=${got.longs[w]} ref=${ref.longs[w]}`; break;
      }
    }
    if (!y1Ok) break;
    const dec = decodePacked(got.longs, got.bits, n);
    if (!(dec instanceof Uint16Array) || dec.length !== n || !dec.every((v, i) => v === ids[i])) {
      y1Ok = false; y1Detail = `p=${paletteSize} decodePacked mismatch or not Uint16Array`; break;
    }
  }
  if (!y1Ok) { console.log(`FAIL Y1 packBlockStates/decodePacked：${y1Detail}`); ok = false; }
  else console.log('PASS Y1 packBlockStates 32位优化与 BigInt 参考逐位一致（2..13 bit），decodePacked 返回 Uint16Array 无损往返');

  // Y2：escHtml XSS 转义
  const escOut = escHtml(`<img src="x" onerror='a&b'>`);
  const y2Ok = escOut === '&lt;img src=&quot;x&quot; onerror=&#39;a&amp;b&#39;&gt;' && escHtml(null) === '' && escHtml(undefined) === '';
  if (!y2Ok) { console.log(`FAIL Y2 escHtml：${escOut}`); ok = false; }
  else console.log('PASS Y2 escHtml 完整转义 <&>"\' 且空值安全');

  // Y3：隐形矿车资源包 zip（1.21.11 min_format=75 / 1.21.8 pack_format=64 / 1.19.4 pack_format=13 + 64x32 合法 PNG）
  const rp12111 = JSON.parse(buildMinecartRpMcmeta('1.21.11'));
  const rp1218 = JSON.parse(buildMinecartRpMcmeta('1.21.8'));
  const rp1194 = JSON.parse(buildMinecartRpMcmeta('1.19.4'));
  const rpZip = buildMinecartRpZip('1.21.11');
  const rpMap = readZip(rpZip.bytes);
  const pngBytes = rpMap.get('assets/minecraft/textures/entity/minecart.png');
  const pngSigOk = pngBytes && pngBytes.length >= 24
    && pngBytes[0] === 0x89 && pngBytes[1] === 0x50 && pngBytes[2] === 0x4E && pngBytes[3] === 0x47;
  const pngW = pngSigOk ? ((pngBytes[16] << 24) | (pngBytes[17] << 16) | (pngBytes[18] << 8) | pngBytes[19]) >>> 0 : 0;
  const pngH = pngSigOk ? ((pngBytes[20] << 24) | (pngBytes[21] << 16) | (pngBytes[22] << 8) | pngBytes[23]) >>> 0 : 0;
  const y3Ok = rp12111.pack.min_format === 75 && rp12111.pack.max_format === 75
    && rp1218.pack.pack_format === 64 && rp1194.pack.pack_format === 13
    && rpMap.has('pack.mcmeta') && pngSigOk && pngW === 64 && pngH === 32;
  if (!y3Ok) { console.log(`FAIL Y3 隐形矿车资源包：12111=${JSON.stringify(rp12111)} png=${pngW}x${pngH}`); ok = false; }
  else console.log('PASS Y3 隐形矿车资源包：多版本 pack_format/min_format 正确 + zip 含 64×32 全透明 minecart.png');

  // Y4：formatPreviewBlock 悬停方块中文可读化
  const bNote = formatPreviewBlock('minecraft:note_block[instrument=harp,note=15,powered=false]', 5, 1, 2, null);
  const bCb = formatPreviewBlock('minecraft:command_block[facing=up]', 0, 1, 0, 'function nbs2sfx:listener_start');
  const bBtn = formatPreviewBlock('minecraft:stone_button[face=wall,facing=south]', 0, 1, 1, null);
  const y4Ok = bNote.includes('(5, 1, 2)') && bNote.includes('音符盒') && bNote.includes('A4')
    && bCb.includes('命令方块') && bCb.includes('listener_start')
    && bBtn.includes('石质按钮');
  if (!y4Ok) { console.log(`FAIL Y4 formatPreviewBlock：note="${bNote}" cb="${bCb}" btn="${bBtn}"`); ok = false; }
  else console.log(`PASS Y4 formatPreviewBlock：音符盒("${bNote}") / 命令方块 / 石质按钮均准确格式化`);

  // Y5：buildAudioPreviewEvents 频率/空间衰减/声像/volRestore
  const songAud = {
    tempo: 10,
    songLength: 10,
    layers: [
      { volume: 100, stereo: 100, notes: new Map([[0, { key: 48, instrument: 0, velocity: 100 }], [2, { key: 33, instrument: 1, velocity: 100 }]]) },
      { volume: 100, stereo: 100, notes: new Map([[1, { key: 48, instrument: 0, velocity: 50 }]]) },
    ],
  };
  const resPlain = buildAudioPreviewEvents(songAud, { useSpatial: false, lanes: [] });
  const resSpat = buildAudioPreviewEvents(songAud, {
    useSpatial: true,
    lanes: [{ tracks: [0], start: { dz: 24, dy: 0 }, volRestore: false }, { tracks: [1], start: { dz: -12, dy: 0 }, volRestore: true }],
  });
  const a4 = resPlain.events.find(e => Math.abs(e.tSec - 0) < 1e-6);
  const f3 = resPlain.events.find(e => Math.abs(e.tSec - 0.2) < 1e-6);
  const spRight = resSpat.events.find(e => Math.abs(e.tSec - 0) < 1e-6);
  const spLeft = resSpat.events.find(e => Math.abs(e.tSec - 0.1) < 1e-6);
  const y5Ok = resPlain.events.length === 3 && Math.abs(resPlain.durationSec - 1) < 1e-6
    && Math.abs(a4.freq - 440) < 0.01 && Math.abs(f3.freq - 184.997) < 0.1
    && spRight && spRight.pan > 0 && spRight.gain < a4.gain
    && spLeft && spLeft.pan < 0 && spLeft.gain > 0 && spLeft.gain < spRight.gain;
  if (!y5Ok) { console.log(`FAIL Y5 buildAudioPreviewEvents：plain=${JSON.stringify(resPlain)} spat=${JSON.stringify(resSpat)}`); ok = false; }
  else console.log(`PASS Y5 buildAudioPreviewEvents：A4=440Hz、F#3=185Hz、空间距离衰减与左右声像（pan=${spRight.pan.toFixed(2)}/${spLeft.pan.toFixed(2)}）准确`);

  // Y6：buildMiauEmbedUrl 嵌入 URL 构造与来源白名单
  const u1 = buildMiauEmbedUrl(MIAU_PRIMARY_ORIGIN, 'preview');
  const u2 = buildMiauEmbedUrl(MIAU_BACKUP_ORIGIN, 'edit', { parentOrigin: 'http://127.0.0.1:8080' });
  const u3 = buildMiauEmbedUrl('https://evil.example', 'edit', { parentOrigin: 'file://' });
  const y6Ok = u1 === 'https://webnbs.com/?embed=1&mode=preview&fallback=readonly'
    && u2 === 'https://nbs.kemya.net/?embed=1&mode=edit&fallback=download&parentOrigin=http%3A%2F%2F127.0.0.1%3A8080'
    && u3 === 'https://webnbs.com/?embed=1&mode=edit&fallback=download';
  if (!y6Ok) { console.log(`FAIL Y6 buildMiauEmbedUrl：u1=${u1} u2=${u2} u3=${u3}`); ok = false; }
  else console.log('PASS Y6 buildMiauEmbedUrl：主/备站切换、未知源回退主站、仅 HTTP(S) 透传 parentOrigin');

  // Y7：A3 BossBar + A6 循环播放 listener mcfunction
  const { buildListenerFunctions, buildMaterialList, buildMaterialCsv, Mat4, buildVoxelMesh, raycastVoxel, VoxelGrid, buildPalette } = api;
  const fnsBossLoop = buildListenerFunctions('function', { bossbar: true, loop: true, title: 'Canon in D', endTick: 120 });
  const fStartB = fnsBossLoop.find(f => f.name.endsWith('listener_start.mcfunction'));
  const fFollowB = fnsBossLoop.find(f => f.name.endsWith('listener_follow.mcfunction'));
  const fStopB = fnsBossLoop.find(f => f.name.endsWith('listener_stop.mcfunction'));
  const fLoopB = fnsBossLoop.find(f => f.name.endsWith('listener_loop.mcfunction'));
  const y7Ok = fnsBossLoop.length === 6 && !!fLoopB
    && fStartB.lines.some(l => l.includes('bossbar add nbs2sfx:progress') && l.includes('Canon in D'))
    && fFollowB.lines.some(l => l.includes('store result bossbar nbs2sfx:progress value'))
    && fFollowB.lines.some(l => l.includes('matches 120.. run function nbs2sfx:listener_loop'))
    && fStopB.lines.includes('bossbar remove nbs2sfx:progress')
    && fLoopB.lines.includes('scoreboard players set #t nbs2sfx_tick 0')
    && fLoopB.lines.some(l => l.includes('tp @e[type=minecraft:minecart,tag=nbs2sfx_listener] ~ ~-2.5 ~1'))
    && fLoopB.lines.includes('bossbar set nbs2sfx:progress value 0');
  if (!y7Ok) { console.log('FAIL Y7 BossBar/循环播放：' + JSON.stringify(fnsBossLoop)); ok = false; }
  else console.log('PASS Y7 矿车监听 BossBar + 循环播放：6 个 mcfunction、进度更新/清理与回传起跑点准确');

  // Y8：B7 材料清单（BOM）与 CSV 导出
  const gBom = new VoxelGrid(4, 2, 2);
  gBom.set(0, 0, 0, 'minecraft:snow_block');
  gBom.set(1, 0, 0, 'minecraft:snow_block');
  gBom.set(0, 1, 0, 'minecraft:note_block[instrument=harp,note=0,powered=false]');
  gBom.set(1, 1, 0, 'minecraft:note_block[instrument=bass,note=5,powered=false]');
  gBom.set(2, 1, 0, 'minecraft:note_block[instrument=harp,note=12,powered=false]');
  const bom = buildMaterialList(gBom, buildPalette(gBom));
  const csv = buildMaterialCsv(bom);
  const y8Ok = bom.total === 5 && bom.items.length === 2
    && bom.items[0].id === 'minecraft:note_block' && bom.items[0].count === 3 && bom.items[0].stacks === 0 && bom.items[0].rem === 3
    && bom.items[1].id === 'minecraft:snow_block' && bom.items[1].count === 2
    && csv.startsWith('\uFEFF方块名称,方块ID,数量,整组(64),零头') && csv.includes('minecraft:note_block,3,0,3');
  if (!y8Ok) { console.log('FAIL Y8 BOM/CSV：' + JSON.stringify(bom)); ok = false; }
  else console.log('PASS Y8 材料清单（BOM）与 CSV 导出：按方块 ID 合并去状态属性、降序统计与 UTF-8 BOM 准确');

  // Y9：Mat4 矩阵求逆与投影/反投影往返
  const proj = Mat4.perspective(Math.PI / 3, 16 / 9, 0.5, 500);
  const view = Mat4.lookAt([25, 18, 30], [5, 2, 4], [0, 1, 0]);
  const vp = Mat4.multiply(proj, view);
  const invVP = Mat4.invert(vp);
  const prod = Mat4.multiply(invVP, vp);
  let maxIdErr = 0;
  for (let r = 0; r < 4; r++) for (let c = 0; c < 4; c++) {
    const exp = r === c ? 1 : 0;
    const err = Math.abs(prod[c * 4 + r] - exp);
    if (err > maxIdErr) maxIdErr = err;
  }
  const ndc = Mat4.project(vp, 7.5, 3.25, 6.5);
  const back = Mat4.unproject(invVP, ndc[0], ndc[1], ndc[2]);
  const unprojErr = Math.hypot(back[0] - 7.5, back[1] - 3.25, back[2] - 6.5);
  const y9Ok = !!invVP && maxIdErr < 1e-4 && unprojErr < 1e-3;
  if (!y9Ok) { console.log(`FAIL Y9 Mat4：maxIdErr=${maxIdErr} unprojErr=${unprojErr}`); ok = false; }
  else console.log(`PASS Y9 Mat4：invert(vp)×vp≈I（误差 ${maxIdErr.toExponential(1)}）、unproject(project(p))≈p（误差 ${unprojErr.toExponential(1)}）`);

  // Y10：buildVoxelMesh 暴露面剔除（单块=6 / 双邻=10 / 3×3×3=54 / 全空=0）+ 非完整方块缩盒
  const mkSolidMesh = (coords) => {
    const g = new VoxelGrid(5, 5, 5);
    for (const [x, y, z] of coords) g.set(x, y, z, 'minecraft:snow_block');
    return buildVoxelMesh(g, { x: 5, y: 5, z: 5 }, buildPalette(g));
  };
  const m1 = mkSolidMesh([[1, 1, 1]]);
  const m2 = mkSolidMesh([[1, 1, 1], [2, 1, 1]]);
  const c3 = [];
  for (let x = 1; x <= 3; x++) for (let y = 1; y <= 3; y++) for (let z = 1; z <= 3; z++) c3.push([x, y, z]);
  const m3 = mkSolidMesh(c3);
  const m0 = mkSolidMesh([]);
  const gNonFull = new VoxelGrid(4, 2, 2);
  gNonFull.set(0, 0, 0, 'minecraft:redstone_wire');
  gNonFull.set(2, 0, 0, 'minecraft:repeater[facing=west,delay=2]');
  const mNF = buildVoxelMesh(gNonFull, { x: 4, y: 2, z: 2 }, buildPalette(gNonFull));
  let wireMaxY = 0, repMaxY = 0;
  for (const ch of mNF.chunks) {
    for (let i = 0; i < ch.positions.length; i += 3) {
      const px = ch.positions[i], py = ch.positions[i + 1];
      if (px <= 1.0001 && py > wireMaxY) wireMaxY = py;
      if (px >= 1.9999 && px <= 3.0001 && py > repMaxY) repMaxY = py;
    }
  }
  const y10Ok = m1.faceCount === 6 && m2.faceCount === 10 && m3.faceCount === 54
    && m0.faceCount === 0 && m0.chunkCount === 0
    && wireMaxY > 0 && wireMaxY <= 1 / 16 + 1e-5
    && repMaxY > 2 / 16 && repMaxY <= 4 / 16 + 1e-5;
  if (!y10Ok) { console.log(`FAIL Y10 buildVoxelMesh：f1=${m1.faceCount} f2=${m2.faceCount} f3=${m3.faceCount} f0=${m0.faceCount} wireY=${wireMaxY} repY=${repMaxY}`); ok = false; }
  else console.log('PASS Y10 buildVoxelMesh：单块=6面 / 双邻=10面 / 3×3×3=54面 / 全空=0面，红石线(1/16)与中继器(4/16)缩盒正确');

  // Y11：raycastVoxel DDA（轴向 / 斜向 / 未命中 / 格内出发 / 过滤穿透）
  const gRay = new VoxelGrid(6, 6, 6);
  gRay.set(2, 2, 2, 'minecraft:snow_block');
  gRay.set(4, 2, 2, 'minecraft:gold_block');
  const rSize = { x: 6, y: 6, z: 6 };
  const hAxis = raycastVoxel(gRay, rSize, [-2, 2.5, 2.5], [1, 0, 0]);
  const hDiag = raycastVoxel(gRay, rSize, [0.5, 0.5, 0.5], [1, 1, 1]);
  const hMiss = raycastVoxel(gRay, rSize, [-2, 5.5, 5.5], [1, 0, 0]);
  const hInside = raycastVoxel(gRay, rSize, [2.5, 2.5, 2.5], [1, 0, 0]);
  const hFilt = raycastVoxel(gRay, rSize, [-2, 2.5, 2.5], [1, 0, 0], 64, (x) => x > 2);
  const y11Ok = hAxis && hAxis.x === 2 && hAxis.y === 2 && hAxis.z === 2 && hAxis.face[0] === -1
    && hDiag && hDiag.x === 2 && hDiag.y === 2 && hDiag.z === 2
    && hMiss === null
    && hInside && hInside.x === 2 && hInside.y === 2 && hInside.z === 2
    && hFilt && hFilt.x === 4 && hFilt.y === 2 && hFilt.z === 2;
  if (!y11Ok) { console.log(`FAIL Y11 raycastVoxel：axis=${JSON.stringify(hAxis)} diag=${JSON.stringify(hDiag)} miss=${hMiss} inside=${JSON.stringify(hInside)} filt=${JSON.stringify(hFilt)}`); ok = false; }
  else console.log('PASS Y11 raycastVoxel DDA：轴向命中(+法线)/斜向命中/未命中null/格内出发/过滤穿透全通过');

  // Y12：真实 demo_song.nbs E2E 网格构建（面数>0 + 全部顶点位于 [0,size] 边界内）
  const demoE2E = runE2E('demo_song.nbs');
  const demoSize = { x: demoE2E.result.grid.sx, y: demoE2E.result.grid.sy, z: demoE2E.result.grid.sz };
  const demoMesh = buildVoxelMesh(demoE2E.result.grid, demoSize, demoE2E.palette);
  let vertsInBounds = demoMesh.faceCount > 0 && demoMesh.chunkCount > 0;
  for (const ch of demoMesh.chunks) {
    const p = ch.positions;
    for (let i = 0; i < p.length; i += 3) {
      if (p[i] < -1e-4 || p[i] > demoSize.x + 1e-4 || p[i + 1] < -1e-4 || p[i + 1] > demoSize.y + 1e-4 || p[i + 2] < -1e-4 || p[i + 2] > demoSize.z + 1e-4) {
        vertsInBounds = false; break;
      }
    }
    if (!vertsInBounds) break;
  }
  if (!vertsInBounds) { console.log(`FAIL Y12 demo_song 3D 网格：faces=${demoMesh.faceCount} chunks=${demoMesh.chunkCount}`); ok = false; }
  else console.log(`PASS Y12 demo_song.nbs 3D 网格：${demoMesh.blockCount} 方块 → ${demoMesh.faceCount} 暴露面（${demoMesh.chunkCount} 区段），全部顶点在包围盒内`);
}

// ---------- W（V1/V3/V4/V6/V9/V10/U1/U2：隐形载具、ReplayMod 轨迹、动态光源、段落与萤火虫背景、场景事件、3D 听感、音色包兼容、一键整包） ----------
{
  const api = context.window.__NBS2SCHEMATIC;
  const {
    buildListenerFunctions, buildUtilityFunctions, LISTENER_TAG, SFX_NAMESPACE,
    buildReplayModTimeline, patchZipEntries, buildZip, readZip,
    SFX_BG_PRESETS, analyzeSongSections, normNoteLightSettings,
    normSceneEvent, sceneEventToCommand,
    matchSoundFilename, parseSoundsJsonNoteMap,
    buildAudioPreviewEvents, computeSpatialAudioFromCamera,
    buildShowBundleZip, buildSfxDatapackZip,
  } = api;

  // W1：V1 可乘骑隐形实体（item_display / armor_stand）+ U2 setup/doctor 函数
  const fDisp = buildListenerFunctions('function', { vehicle: 'item_display', endTick: 60, targets: [{ dx: 15, dy: -1, dz: 3 }] });
  const sDisp = fDisp[0].lines.join('\n');
  const flDisp = fDisp[1].lines.join('\n');
  const fArm = buildListenerFunctions('function', { vehicle: 'armor_stand', endTick: 60, targets: [{ dx: 15, dy: -1, dz: 3 }] });
  const sArm = fArm[0].lines.join('\n');
  const fUtil = buildUtilityFunctions('function', { tempo: 12.5, title: 'Test Song', vehicle: 'item_display' });
  const w1Ok = sDisp.includes('summon minecraft:item_display') && sDisp.includes('teleport_duration:1')
    && sDisp.includes(`ride @p mount @e[type=minecraft:item_display,tag=${LISTENER_TAG},limit=1,sort=nearest]`)
    && flDisp.includes(`as @e[type=minecraft:item_display,tag=${LISTENER_TAG}] at @s run tp @s ~1 ~ ~`)
    && sArm.includes('summon minecraft:armor_stand') && sArm.includes('Invisible:1b') && sArm.includes('NoBasePlate:1b')
    && fUtil.length === 2 && fUtil[0].name.endsWith('setup.mcfunction') && fUtil[0].lines[0] === 'tick rate 25'
    && fUtil[1].name.endsWith('doctor.mcfunction') && fUtil[1].lines.some(l => l.includes('nbs2sfx:setup'));
  if (!w1Ok) { console.log('FAIL W1 隐形载具与 setup/doctor 校验失败'); ok = false; }
  else console.log('PASS W1 V1 隐形载具（item_display teleport_duration:1 / armor_stand Invisible:1b）与 U2 setup/doctor 校验通过');

  // W2：V1 ReplayMod timelines.json（4 种运镜预设 + 合法 ReplayStudio 结构）与 patchZipEntries 无损注入
  const demoW = runE2E('demo_song.nbs');
  const presets = ['follow', 'cinematic', 'side_pan', 'overhead'];
  let w2Ok = true;
  for (const preset of presets) {
    const tl = buildReplayModTimeline(demoW.song, demoW.result, { originX: 100, originY: 70, originZ: -50, startSec: 2, preset, interpolator: 'catmull-rom' });
    const tracks = tl.timelines[''];
    if (!Array.isArray(tracks) || tracks.length !== 2) { w2Ok = false; break; }
    const [tTrack, cTrack] = tracks;
    if (tTrack.keyframes[0].properties.timestamp !== 2000 || cTrack.keyframes.length < 2) { w2Ok = false; break; }
    if (cTrack.segments.length !== cTrack.keyframes.length - 1) { w2Ok = false; break; }
    for (let i = 1; i < cTrack.keyframes.length; i++) {
      if (!(cTrack.keyframes[i].time > cTrack.keyframes[i - 1].time)) { w2Ok = false; break; }
    }
    const p0 = cTrack.keyframes[0].properties['camera:position'];
    const r0 = cTrack.keyframes[0].properties['camera:rotation'];
    if (!Array.isArray(p0) || p0.length !== 3 || !Array.isArray(r0) || r0.length !== 3) { w2Ok = false; break; }
  }
  const fakeMcpr = buildZip([
    { name: 'metaData.json', data: new TextEncoder().encode('{"singleplayer":true}') },
    { name: 'recording.tmcpr', data: new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8]) },
  ]);
  const tlCin = buildReplayModTimeline(demoW.song, demoW.result, { preset: 'cinematic' });
  const patchedMcpr = patchZipEntries(fakeMcpr, { 'timelines.json': tlCin.json });
  const patchedMap = readZip(patchedMcpr);
  const patchOk = patchedMap.has('metaData.json') && patchedMap.has('recording.tmcpr') && patchedMap.has('timelines.json')
    && patchedMap.get('recording.tmcpr').length === 8
    && JSON.parse(new TextDecoder().decode(patchedMap.get('timelines.json')))[''].length === 2;
  if (!(w2Ok && patchOk)) { console.log(`FAIL W2 ReplayMod：presets=${w2Ok} patch=${patchOk}`); ok = false; }
  else console.log(`PASS W2 V1 ReplayMod 轨迹（4 预设 + segments/严格递增时间戳）与 .mcpr 无损注入（${tlCin.keyframeCount} 关键帧）`);

  // W3：V3 播放动态隐形光源方块（minecraft:light[level=15] keep + 延后清除 + 永不占音符盒正上方 y+1）
  const nbsL = makeNbs({ tempoTps: 10, songLength: 10, layers: 1, noteSpecs: [
    { tick: 0, layer: 0, instrument: 0, key: 45 },
    { tick: 2, layer: 0, instrument: 0, key: 47 },
  ]});
  const tmpL = 'synth_notelight.nbs';
  writeFileSync(path.join(__dirname, tmpL), nbsL);
  try {
    const rLight = runE2E(tmpL, {
      lane0: { dz: 0, dy: 0 },
      groups: [{ layers: [0] }],
      groupStarts: [{ dz: 3, dy: 0 }],
      settings: { customInstrumentMap: new Map(), noteLight: { enabled: true, level: 15, duration: 4, placement: 'side' } },
    });
    const l0 = rLight.result.sfxTickList.find(e => e.tick === 0);
    const l4 = rLight.result.sfxTickList.find(e => e.tick === 4);
    const l2 = rLight.result.sfxTickList.find(e => e.tick === 2);
    const l6 = rLight.result.sfxTickList.find(e => e.tick === 6);
    const w3Ok = rLight.result.stats.noteLightBlocks === 2
      && l0 && l0.lines.some(s => s.includes('minecraft:light[level=15] keep'))
      && l4 && l4.lines.some(s => s.includes('execute if block ~-8') && s.includes('minecraft:light run setblock') && s.includes('minecraft:air'))
      && l2 && l2.lines.some(s => s.includes('minecraft:light[level=15] keep'))
      && l6 && l6.lines.some(s => s.includes('execute if block ~-8') && s.includes('minecraft:air'));
    // above2 模式验证：dy 应为 (ySig+2) - rail.yb = 3（绝不等于 2 = 音符盒正上方！）
    const rLightAb = runE2E(tmpL, {
      lane0: { dz: 0, dy: 0 },
      groups: [{ layers: [0] }],
      groupStarts: [{ dz: 3, dy: 0 }],
      settings: { customInstrumentMap: new Map(), noteLight: { enabled: true, level: 12, duration: 3, placement: 'above2' } },
    });
    const ab0 = rLightAb.result.sfxTickList.find(e => e.tick === 0);
    const abOk = ab0 && ab0.lines.some(s => s.includes('~ ~3 ~3 minecraft:light[level=12] keep'));
    if (!(w3Ok && abOk)) { console.log(`FAIL W3 动态光源：side=${w3Ok} above2=${abOk}`); ok = false; }
    else console.log('PASS W3 V3 动态隐形光源方块（minecraft:light keep + 延时安全清除 + 避开音符盒正上方 y+1）');
  } finally { try { unlinkSync(path.join(__dirname, tmpL)); } catch (e) {} }

  // W4：V4 段落能量分析 + 路线萤火虫等背景粒子预设（全部为 AnotherColorBlock 合法子命令、零非法子命令告警）
  const secInfo = analyzeSongSections(demoW.song);
  const secOk = secInfo.bars.length > 0 && secInfo.sections.length > 0
    && secInfo.bars.every(b => b.energy >= 0 && b.energy <= 1)
    && SFX_BG_PRESETS.length >= 6 && SFX_BG_PRESETS[0].id === 'firefly_gold';
  const nbsBg = makeNbs({ tempoTps: 10, songLength: 80, layers: 1, noteSpecs: [{ tick: 0, layer: 0, instrument: 0, key: 45 }] });
  const tmpBg = 'synth_firefly.nbs';
  writeFileSync(path.join(__dirname, tmpBg), nbsBg);
  try {
    const rFf = runE2E(tmpBg, {
      lane0: { dz: 0, dy: 0 },
      groups: [{ layers: [0] }],
      groupStarts: [{ dz: 3, dy: 0 }],
      refLayers: new Map(),
      refLanes: [{ tracks: [], type: 'independent', start: { dz: 0, dy: 0 }, effects: ['background'], sfxParams: { background: SFX_BG_PRESETS[0].build(2, 0) } }],
    });
    const noIllegalWarn = !rFf.result.stats.discardedDetails.some(d => d.includes('不在模组合法子命令集'));
    const ffOk = rFf.result.stats.sfxBackgroundNotes >= 2 && noIllegalWarn
      && rFf.result.sfxTickList[0].lines[0].startsWith('particleex normal minecraft:end_rod ~16 ~2 ~0');
    if (!(secOk && ffOk)) { console.log(`FAIL W4 段落与萤火虫背景：sec=${secOk} ff=${ffOk}`); ok = false; }
    else console.log(`PASS W4 V4 段落分析（${secInfo.sections.length} 段 / ${secInfo.bars.length} 小节）与路线萤火虫背景预设（${SFX_BG_PRESETS.length} 套合法模板）`);
  } finally { try { unlinkSync(path.join(__dirname, tmpBg)); } catch (e) {} }

  // W5：V6 场景变化编排（时间 / 天气 / 氛围效果 / 自定义命令；不含烟花）
  const c1 = sceneEventToCommand({ tick: 0, kind: 'time', value: 'sunset' });
  const c2 = sceneEventToCommand({ tick: 10, kind: 'time', value: 'midnight' });
  const c3 = sceneEventToCommand({ tick: 20, kind: 'weather', value: 'rain' });
  const c4 = sceneEventToCommand({ tick: 30, kind: 'effect', value: 'darkness:3' });
  const c5 = sceneEventToCommand({ tick: 40, kind: 'effect', value: 'clear' });
  const c6 = sceneEventToCommand({ tick: 50, kind: 'command', value: '/title @a actionbar "Hi"' });
  const w5CmdOk = c1 === 'time set 12500' && c2 === 'time set midnight' && c3 === 'weather rain'
    && c4 === 'effect give @a minecraft:darkness 3 0 true' && c5 === 'effect clear @a' && c6 === 'title @a actionbar "Hi"';
  const nbsSc = makeNbs({ tempoTps: 10, songLength: 10, layers: 1, noteSpecs: [{ tick: 0, layer: 0, instrument: 0, key: 45 }] });
  const tmpSc = 'synth_scene.nbs';
  writeFileSync(path.join(__dirname, tmpSc), nbsSc);
  try {
    const rSc = runE2E(tmpSc, {
      lane0: { dz: 0, dy: 0 }, groups: [{ layers: [0] }], groupStarts: [{ dz: 3, dy: 0 }],
      settings: { customInstrumentMap: new Map(), sceneEvents: [{ tick: 0, kind: 'time', value: 'midnight' }, { tick: 5, kind: 'weather', value: 'rain' }] },
    });
    const sc0 = rSc.result.sfxTickList.find(e => e.tick === 0);
    const sc5 = rSc.result.sfxTickList.find(e => e.tick === 5);
    const w5E2eOk = rSc.result.stats.sceneEvents === 2 && sc0 && sc0.lines.includes('time set midnight') && sc5 && sc5.lines.includes('weather rain');
    if (!(w5CmdOk && w5E2eOk)) { console.log(`FAIL W5 场景事件：cmd=${w5CmdOk} e2e=${w5E2eOk}`); ok = false; }
    else console.log('PASS W5 V6 场景变化编排（时间 / 天气 / 氛围效果 / 自定义命令）端到端挂入轨道 0 CB');
  } finally { try { unlinkSync(path.join(__dirname, tmpSc)); } catch (e) {} }

  // W6：V9 听感随 3D 视角 48 格线性衰减与声像计算
  const evS = { wx: 10, wy: 2, wz: 10, baseVel: 1, volRestore: false };
  const spNear = computeSpatialAudioFromCamera(evS, [10, 2, 0], [0, 0, 1]);   // 距 10 ≤ 16，在右侧 → gain=1, pan=+1
  const spMid = computeSpatialAudioFromCamera(evS, [10, 2, -22], [0, 0, 1]);  // 距 32 → gain=0.5, pan=+1
  const spFar = computeSpatialAudioFromCamera(evS, [10, 2, -40], [0, 0, 1]);  // 距 50 ≥ 48 → gain=0
  const spLeft = computeSpatialAudioFromCamera({ wx: 10, wy: 2, wz: -10, baseVel: 1, volRestore: false }, [10, 2, 0], [0, 0, 1]);
  const evList = buildAudioPreviewEvents(demoW.song, { lanes: [{ tracks: [0], start: { dz: 3, dy: 0 } }], geometry: demoW.result.geometry });
  const w6Ok = Math.abs(spNear.gain - 1) < 1e-6 && Math.abs(spNear.pan - 1) < 1e-6
    && Math.abs(spMid.gain - 0.5) < 1e-6 && spFar.gain === 0 && Math.abs(spLeft.pan + 1) < 1e-6
    && evList.events.length > 0 && Number.isFinite(evList.events[0].wx) && Number.isFinite(evList.events[0].key);
  if (!w6Ok) { console.log(`FAIL W6 3D 空间听感：near=${JSON.stringify(spNear)} mid=${JSON.stringify(spMid)} far=${JSON.stringify(spFar)}`); ok = false; }
  else console.log('PASS W6 V9 听感随 3D 视角：48 格线性衰减（≤16=1 / 32=0.5 / ≥48=0）与左右声像计算精确');

  // W7：V10 音符盒音色包文件名兼容性（原版 Minecraft vs Note Block Studio 全部命名差异 + sounds.json + 自定义乐器）
  const aliasCases = [
    ['assets/minecraft/sounds/note/harp.ogg', 0],
    ['assets/minecraft/sounds/note/harp2.ogg', 0],
    ['Data/Sounds/piano.ogg', 0],
    ['assets/minecraft/sounds/note/bassattack.ogg', 1],
    ['Data/Sounds/dbass.ogg', 1],
    ['assets/minecraft/sounds/note/bd.ogg', 2],
    ['Data/Sounds/bdrum.ogg', 2],
    ['assets/minecraft/sounds/note/snare.ogg', 3],
    ['Data/Sounds/sdrum.ogg', 3],
    ['assets/minecraft/sounds/note/hat.ogg', 4],
    ['Data/Sounds/click.ogg', 4],
    ['assets/minecraft/sounds/note/icechime.ogg', 8],
    ['sounds/note/chime.ogg', 8],
    ['assets/minecraft/sounds/note/xylobone.ogg', 9],
    ['sounds/note/xylophone.ogg', 9],
    ['sounds/note/pling.ogg', 15],
    ['Data/Sounds/epiano.ogg', 15],
  ];
  const aliasOk = aliasCases.every(([p, id]) => { const m = matchSoundFilename(p); return m && m.kind === 'builtin' && m.id === id; });
  const customMatch = matchSoundFilename('Data/Sounds/my_synth.ogg', [{ name: 'MySynth', soundFile: 'my_synth.ogg' }]);
  const sjMap = parseSoundsJsonNoteMap(JSON.stringify({ 'block.note_block.harp': { sounds: ['custom/grand_piano'] } }));
  const sjMatch = matchSoundFilename('assets/minecraft/sounds/custom/grand_piano.ogg', [], sjMap);
  if (!(aliasOk && customMatch && customMatch.kind === 'custom' && customMatch.id === 16 && sjMatch && sjMatch.id === 0)) {
    console.log(`FAIL W7 音色包命名兼容：alias=${aliasOk} custom=${JSON.stringify(customMatch)} sj=${JSON.stringify(sjMatch)}`); ok = false;
  } else console.log(`PASS W7 V10 音色包兼容映射（${aliasCases.length} 种原版/OpenNBS 命名差异 + sounds.json + 自定义乐器全命中）`);

  // W8：U1 一键演出整包 zip + U2 extraOpts.includeUtility
  const dpWithUtil = buildSfxDatapackZip(demoW.song, new Map(), '1.21.11', demoW.result.sfxTickList, null, true, null, { includeUtility: true, tempo: 10, title: 'Demo', vehicle: 'item_display' });
  const dpMap = readZip(dpWithUtil.bytes);
  const bundle = buildShowBundleZip({
    baseName: 'demo', title: 'Demo', targetVersion: '1.21.11', tempo: 10,
    litematicBytes: new Uint8Array([1, 2, 3]), sfxZipBytes: dpWithUtil.bytes, replayJson: tlCin.json,
  });
  const bMap = readZip(bundle.bytes);
  const w8Ok = dpMap.has(`data/${SFX_NAMESPACE}/function/setup.mcfunction`)
    && dpMap.has(`data/${SFX_NAMESPACE}/function/doctor.mcfunction`)
    && bMap.has('demo.litematic') && bMap.has('demo_datapack.zip') && bMap.has('demo_timelines.json') && bMap.has('安装说明_README.txt');
  if (!w8Ok) { console.log('FAIL W8 一键演出整包与 setup/doctor 打包校验失败'); ok = false; }
  else console.log('PASS W8 U1 一键演出整包（.litematic + 数据包 + timelines.json + 中文说明）与 U2 setup/doctor 打包通过');

  // W9：中英双语 i18n 字典完整性（zh 与 en 键集合完全对齐、无空值、切换往返准确）
  const { I18N, getLang, t, applyLang } = api;
  const zhKeys = Object.keys(I18N.zh).sort();
  const enKeys = Object.keys(I18N.en).sort();
  const parityOk = zhKeys.length >= 100 && zhKeys.length === enKeys.length
    && zhKeys.every((k, i) => k === enKeys[i] && I18N.zh[k].trim() !== '' && I18N.en[k].trim() !== '');
  applyLang('en', false);
  const enSwitchOk = getLang() === 'en' && t('btn.generate') === 'Generate Schematic';
  applyLang('zh', false);
  const zhSwitchOk = getLang() === 'zh' && t('btn.generate') === '生成 schematic';
  if (!(parityOk && enSwitchOk && zhSwitchOk)) {
    console.log(`FAIL W9 双语 i18n：parity=${parityOk} (${zhKeys.length}/${enKeys.length}) en=${enSwitchOk} zh=${zhSwitchOk}`); ok = false;
  } else console.log(`PASS W9 中英双语 i18n 完整对齐（${zhKeys.length} 词条，zh ↔ en 切换往返通过）`);

  // W10：3D 简化原版红石粉/中继器网格 + 6 平面视锥剔除 + 低配模式减面校验
  const { extractFrustumPlanes, aabbInFrustum, buildVoxelMesh: bvmW, VoxelGrid: VgW, buildPalette: bpW, Mat4: M4W } = api;
  const gRed = new VgW(5, 3, 5);
  gRed.set(1, 0, 2, 'minecraft:snow_block');
  gRed.set(2, 0, 2, 'minecraft:snow_block');
  gRed.set(3, 0, 2, 'minecraft:snow_block');
  gRed.set(1, 1, 2, 'minecraft:redstone_wire');
  gRed.set(2, 1, 2, 'minecraft:redstone_wire');
  gRed.set(3, 1, 2, 'minecraft:repeater[facing=west,delay=3]');
  const palRed = bpW(gRed);
  const mFullRed = bvmW(gRed, { x: 5, y: 3, z: 5 }, palRed, { ao: true, simplified: false });
  const mEcoRed = bvmW(gRed, { x: 5, y: 3, z: 5 }, palRed, { ao: false, simplified: true });
  // 红石线 1 张顶面（4 顶点），且中继器 Eco 模式面数应严格少于完整模式（省去火把侧面 8 面）
  const gWireOnly = new VgW(3, 2, 3);
  gWireOnly.set(1, 0, 1, 'minecraft:redstone_wire');
  gWireOnly.set(2, 0, 1, 'minecraft:redstone_wire'); // +X 相连 → 格 (1,0,1) 应编入东向掩码 (E=2 → mat=10)
  const mWire = bvmW(gWireOnly, { x: 3, y: 2, z: 3 }, bpW(gWireOnly));
  const wireMat0 = mWire.chunks[0].colors[3] >> 3;
  const wireMat1 = mWire.chunks[0].colors[4 * 4 + 3] >> 3;
  // 视锥剔除：相机位于 (0,5,10) 望向 (0,0,0) → 原点附近可见，x=500 远外被剔除
  const vpFr = M4W.multiply(M4W.perspective(Math.PI / 3, 1.5, 0.5, 100), M4W.lookAt([0, 5, 10], [0, 0, 0], [0, 1, 0]));
  const planesFr = extractFrustumPlanes(vpFr);
  const frIn = aabbInFrustum(planesFr, { x0: -1, y0: -1, z0: -1, x1: 1, y1: 1, z1: 1 });
  const frOut = aabbInFrustum(planesFr, { x0: 480, y0: 0, z0: 0, x1: 512, y1: 5, z1: 5 });
  const w10Ok = mWire.faceCount === 2 && wireMat0 === 10 && wireMat1 === 9
    && mEcoRed.faceCount < mFullRed.faceCount
    && mFullRed.chunks[0].y0 === 0 && mFullRed.chunks[0].y1 === 2
    && frIn === true && frOut === false;
  if (!w10Ok) {
    console.log(`FAIL W10 3D红石简化与视锥剔除：wireFaces=${mWire.faceCount} mats=${wireMat0}/${wireMat1} full=${mFullRed.faceCount} eco=${mEcoRed.faceCount} frIn=${frIn} frOut=${frOut}`); ok = false;
  } else console.log(`PASS W10 3D 原版简化红石/中继器与视锥剔除（红石线 1 面/格+4向连接 ${wireMat0}/${wireMat1}，低配模式减面 ${mFullRed.faceCount}→${mEcoRed.faceCount}，6平面视锥剔除通过）`);

  // W11：end_rod 首轮审美品种（触发/连线/背景/消失型新原型）+ 整套风格模板校验与导入（含 examples/*.nbsstyle.json）
  const {
    SFX_BUILTIN_PRESETS: sbpW, SFX_CONNECT_PRESETS: scpW, SFX_BG_PRESETS: sbgW, SFX_VANISH_PROTOS: svpW,
    sfxVanishCmd: svcW, normVanishParams: nvpW, replaceSfxCmdColor: rccW,
    BUILTIN_STYLE_TEMPLATES: bstW, validateStyleTemplate: vstW,
  } = api;
  const vRing = svcW(0, 2, 0, 30, { particle: 'minecraft:end_rod', color: '1 0.82 0.45 1', ahead: 30, proto: 'ring' }, 50);
  const vMet = svcW(0, 2, 0, 20, { particle: 'minecraft:end_rod', color: '0.62 0.78 1 1', ahead: 20, proto: 'meteor' }, 60);
  const vCube = svcW(0, 2, 0, 20, { particle: 'minecraft:end_rod', color: '1 0.95 0.89 1', ahead: 20, proto: 'cube' });
  const nvpRing = nvpW({ particle: 'minecraft:end_rod', color: '1 0.82 0.45 1', ahead: 30, proto: 'ring' });
  const nvpCube = nvpW({ particle: 'minecraft:end_rod', color: '1 0.95 0.89 1', ahead: 500, proto: 'cube' });
  const recolored = rccW('particleex parameter minecraft:end_rod', '1 0.95 0.89 1 0 0 0', '0.62 0.78 1 1');
  const rgbaKeep = rccW('particleex rgbaparameter minecraft:end_rod', '0 0 0 0 1', '0.62 0.78 1 1');
  const exPath = path.join(__dirname, '..', 'examples', 'endrod_starlight_show.nbsstyle.json');
  const exTpl = vstW(JSON.parse(readFileSync(exPath, 'utf8')));
  const badTpl = vstW({ format: 'wrong', formatVersion: 1, name: 'x' });
  const w11Ok = sbpW.length >= 12 && scpW.length >= 6 && sbgW.length >= 14 && svpW.length === 5
    && sbgW.some(b => b.id === 'beat_gate') && sbgW.some(b => b.id === 'starfield') && sbgW.some(b => b.id === 'aurora_curtain')
    && sbgW.some(b => b.id === 'dna_helix') && sbgW.some(b => b.id === 'sakura_drift') && sbgW.some(b => b.id === 'cyber_grid') && sbgW.some(b => b.id === 'meteor_shower')
    && vRing.startsWith('particleex polarparameter minecraft:end_rod') && vRing.includes('0-0.05*cos(s1)') && vRing.endsWith('nbs2sfx_vanish_50')
    && vMet.startsWith('particleex normal minecraft:end_rod ~0 ~8 ~0') && vMet.includes("'vy=0-0.3'") && vMet.endsWith('nbs2sfx_vanish_60')
    && vCube.startsWith('particleex conditional minecraft:end_rod')
    && nvpRing && nvpRing.proto === 'ring' && nvpCube && nvpCube.proto === undefined
    && recolored.startsWith('0.62 0.78 1 1 0 0 0') && rgbaKeep === '0 0 0 0 1'
    && bstW.length >= 6 && bstW.every(b => !!vstW(b))
    && exTpl && exTpl.rolePresets && exTpl.backgroundLayers.length === 3 && exTpl.stage && exTpl.stage.preset === 'starlight_bridge' && badTpl === null;
  if (!w11Ok) {
    console.log(`FAIL W11 end_rod审美预设与风格模板：trig=${sbpW.length} conn=${scpW.length} bg=${sbgW.length} ring=${vRing} met=${vMet} ex=${!!exTpl}`); ok = false;
  } else console.log(`PASS W11 end_rod 审美预设库（触发 ${sbpW.length}/连线 ${scpW.length}/背景 ${sbgW.length}/消失原型 ${svpW.length}）与整套风格模板（内置 ${bstW.length} 套 + examples/*.nbsstyle.json 校验通过）`);

  // W12：AnotherColorBlock 源码级规范校验（零失效 age 变量）+ 16 套宏大场景建筑红石/音符盒零冲突实测 + 可复制单跨模块验证
  const { STAGE_PRESETS: stgList, normStageSettings: nssW, buildStageBayModule: bsbmW } = api;
  const noBrokenAgeInPresets = sbpW.every(p => !/\bage\b/.test(p.params.tail))
    && sbgW.every(b => !/\bage\b/.test(b.build(2, 0)));
  const vYz = svcW(0, 2, 0, 20, { particle: 'minecraft:end_rod', color: '1 0.72 0.86 1', ahead: 20, proto: 'yz_ring' }, 70);
  const vSpi = svcW(0, 2, 0, 25, { particle: 'minecraft:end_rod', color: '0.25 0.95 1 1', ahead: 25, proto: 'spiral_in' }, 80);
  const exFiles = ['endrod_starlight_show.nbsstyle.json', 'endrod_sakura_blossom.nbsstyle.json', 'endrod_cyber_neon.nbsstyle.json'];
  const allExValid = exFiles.every(fn => !!vstW(JSON.parse(readFileSync(path.join(__dirname, '..', 'examples', fn), 'utf8'))));
  const baseNoStage = runE2E('demo_song.nbs', { settings: { listener: { enabled: true, vehicle: 'item_display', bossbar: false, loop: false } } });
  let stageSafetyOk = stgList.length === 17 && noBrokenAgeInPresets && allExValid
    && vYz.includes('x,y,z=0,1.4*sin(t),1.4*cos(t)') && vSpi.includes('0-dx*0.04-z*0.09');
  const stageCounts = [];
  for (const sp of stgList) {
    if (sp.id === 'none') continue;
    const e2eS = runE2E('demo_song.nbs', {
      settings: {
        listener: { enabled: true, vehicle: 'item_display', bossbar: false, loop: false },
        stage: nssW({ preset: sp.id, scale: 'grand', spacing: 24, floor: true, arches: true, lights: true, gates: true }),
      },
    });
    const rS = e2eS.result;
    const gS = rS.grid;
    const palS = e2eS.palette;
    // 1) 音符数/中继器数与无背景建筑版本严格一致（零电路覆盖）
    const circuitIntact = rS.stats.notesPlaced === baseNoStage.result.stats.notesPlaced
      && rS.stats.repeaters === baseNoStage.result.stats.repeaters
      && rS.stats.stageBlocks > 0;
    // 2) 全网格逐格检查：任意 note_block 正上方 y+1 必为空气（零静音）+ 禁用 1.21.10 改名块 minecraft:chain / 1.19.4 不存在块 cherry_*/bamboo_*/pale_oak_*/tuff_bricks/copper_bulb
    let mutedNote = 0, badVerBlock = 0;
    for (let s of palS) {
      if (s.startsWith('minecraft:chain') || s.startsWith('minecraft:cherry_') || s.startsWith('minecraft:bamboo_')
        || s.startsWith('minecraft:pale_oak_') || s.startsWith('minecraft:tuff_bricks') || s.startsWith('minecraft:copper_bulb')
        || s.startsWith('minecraft:water') || s.startsWith('minecraft:lava')) badVerBlock++;
    }
    for (let y = 0; y < gS.sy - 1; y++) {
      for (let z = 0; z < gS.sz; z++) {
        for (let x = 0; x < gS.sx; x++) {
          const id = gS.data[(y * gS.sz + z) * gS.sx + x];
          if (id && palS[id].startsWith('minecraft:note_block')) {
            const aboveId = gS.data[((y + 1) * gS.sz + z) * gS.sx + x];
            if (aboveId !== 0) mutedNote++;
          }
        }
      }
    }
    // 3) 校验可复制单跨建筑模块导出与 Litematica 二进制自检
    const bayMod = bsbmW(sp.id, { scale: 'grand', spacing: 24, floor: true, arches: true, lights: true }, { bays: 1, gates: false });
    const bayVer = api.verifyLitematic(bayMod.nbtBytes, {
      grid: bayMod.grid, palette: bayMod.palette, size: bayMod.size, totalBlocks: bayMod.stageBlocks,
      dataVersion: bayMod.dataVersion, packed: bayMod.packed, tileEntities: [], entities: [],
    });
    const bayOk = bayMod.size.x === 24 && bayMod.stageBlocks > 0 && bayVer && bayVer.ok;
    stageCounts.push(`${sp.id}:${rS.stats.stageBlocks}(bay:${bayMod.stageBlocks})`);
    if (!(circuitIntact && mutedNote === 0 && badVerBlock === 0 && bayOk)) {
      stageSafetyOk = false;
      console.log(`FAIL W12 阶段 ${sp.id}: intact=${circuitIntact} blocks=${rS.stats.stageBlocks} muted=${mutedNote} badVer=${badVerBlock} bayOk=${bayOk}`);
    }
  }
  if (!stageSafetyOk) {
    console.log(`FAIL W12 16 套宏大场景背景建筑与源码规范校验：len=${stgList.length} noAge=${noBrokenAgeInPresets} ex=${allExValid}`); ok = false;
  } else console.log(`PASS W12 16 套宏大场景建筑全红石/音符盒零冲突 + 可复制单跨模块 .litematic 二进制校验通过（${stageCounts.slice(0, 6).join(' / ')} … 共 16 套）`);

  // W13：直出 Minecraft Anvil 成品世界存档二进制往返校验（level.dat gzip+NBT / .mca 4KB 扇区+zlib+区块 NBT / 自动启用数据包）
  const { buildMinecraftWorldZip, buildSfxDatapackZip: bsdpW, readZip: rzW, NbtReader: NrW } = api;
  const e2eWorld = runE2E('demo_song.nbs', {
    settings: {
      listener: { enabled: true, vehicle: 'item_display', bossbar: true, loop: false },
      stage: nssW({ preset: 'starlight_bridge', spacing: 24, floor: true, arches: true, lights: true }),
    },
  });
  const dpWorld = bsdpW(e2eWorld.song, new Map(), '1.21.11', e2eWorld.result.sfxTickList, null, true,
    e2eWorld.result.geometry.listener ? e2eWorld.result.geometry.listener.geom : null,
    { includeUtility: true, autoLoadWorld: true, tempo: e2eWorld.song.tempo, title: 'Demo World', vehicle: 'item_display' });
  const worldRes = await buildMinecraftWorldZip({
    result: e2eWorld.result,
    palette: e2eWorld.palette,
    targetVersion: '1.21.11',
    worldName: 'demo_world',
    title: 'Demo World',
    tempo: e2eWorld.song.tempo,
    datapackBytes: dpWorld.bytes,
  });
  const wFiles = rzW(worldRes.bytes);
  const lvlRaw = zlib.gunzipSync(Buffer.from(wFiles.get('demo_world/level.dat')));
  const lvlTag = new NrW(new Uint8Array(lvlRaw)).readTag();
  const lvlData = lvlTag && lvlTag.value && lvlTag.value.Data;
  const dpInWorld = rzW(wFiles.get('demo_world/datapacks/nbs2sfx.zip'));
  const mcaKeys = [...wFiles.keys()].filter(k => k.endsWith('.mca'));
  let chunkOk = false, teFound = 0, chunksParsed = 0;
  for (const mk of mcaKeys) {
    const mcaBuf = wFiles.get(mk);
    if (!mcaBuf || mcaBuf.length < 8192) continue;
    const dvMca = new DataView(mcaBuf.buffer, mcaBuf.byteOffset, mcaBuf.byteLength);
    for (let ci = 0; ci < 1024; ci++) {
      const loc = dvMca.getUint32(ci * 4, false);
      if (loc === 0) continue;
      const off = (loc >>> 8) * 4096;
      const cLen = dvMca.getUint32(off, false);
      const cType = mcaBuf[off + 4];
      if (cType === 2 && cLen > 1) {
        const chunkNbt = zlib.inflateSync(Buffer.from(mcaBuf.subarray(off + 5, off + 4 + cLen)));
        const cRoot = new NrW(new Uint8Array(chunkNbt)).readTag().value;
        chunksParsed++;
        if (cRoot.DataVersion === 4671 && cRoot.Status === 'minecraft:full' && Array.isArray(cRoot.sections) && cRoot.sections.length > 0) {
          chunkOk = true;
        }
        if (Array.isArray(cRoot.block_entities)) teFound += cRoot.block_entities.length;
      }
    }
  }
  const w13Ok = lvlData && lvlData.DataVersion === 4671 && lvlData.GameType === 1
    && Array.isArray(lvlData.DataPacks && lvlData.DataPacks.Enabled) && lvlData.DataPacks.Enabled.includes('file/nbs2sfx.zip')
    && dpInWorld.has('data/minecraft/tags/function/load.json')
    && dpInWorld.has('data/nbs2sfx/function/welcome.mcfunction')
    && chunkOk && chunksParsed === worldRes.chunkCount
    && teFound === e2eWorld.result.tileEntities.length && teFound > 0;
  if (!w13Ok) {
    console.log(`FAIL W13 成品地图导出校验：lvl=${!!lvlData} chunkOk=${chunkOk} teFound=${teFound} chunks=${worldRes.chunkCount}`); ok = false;
  } else console.log(`PASS W13 直出 Minecraft Anvil 成品世界存档二进制往返通过（${worldRes.chunkCount} 区块 / ${worldRes.regionCount} .mca / ${teFound} 命令方块 / 自动启用数据包）`);

  // W14：基础红石线路基底方块选择屏障方块 minecraft:barrier 校验（中继器/红石粉/轨道0导轨/竖琴底座/沙子托底全切换，非竖琴乐器底座保真）
  const e2eBarrier = runE2E('demo_song.nbs', {
    settings: { baseBlock: 'minecraft:barrier', listener: { enabled: false, bossbar: false, loop: false } },
  });
  const palBar = e2eBarrier.palette;
  const gBar = e2eBarrier.result.grid;
  let barCount = 0, snowInBar = 0, repOnBar = 0, repTotal = 0;
  for (let y = 0; y < gBar.sy; y++) {
    for (let z = 0; z < gBar.sz; z++) {
      for (let x = 0; x < gBar.sx; x++) {
        const st = palBar[gBar.data[(y * gBar.sz + z) * gBar.sx + x]];
        if (st === 'minecraft:barrier') barCount++;
        if (st === 'minecraft:snow_block') snowInBar++;
        if (st.startsWith('minecraft:repeater')) {
          repTotal++;
          if (y > 0 && palBar[gBar.data[((y - 1) * gBar.sz + z) * gBar.sx + x]] === 'minecraft:barrier') repOnBar++;
        }
      }
    }
  }
  const barVer = api.verifyLitematic(e2eBarrier.nbtBytes, {
    grid: gBar, palette: palBar, size: e2eBarrier.size, totalBlocks: e2eBarrier.totalBlocks,
    dataVersion: e2eBarrier.target.dataVersion, packed: e2eBarrier.packed,
    tileEntities: e2eBarrier.result.tileEntities, entities: e2eBarrier.result.entities,
  });
  const w14Ok = barCount > 0 && snowInBar === 0 && repTotal > 0 && repOnBar === repTotal
    && api.baseBlockFor(0, null, 'minecraft:barrier') === 'minecraft:barrier'
    && api.baseBlockFor(1, null, 'minecraft:barrier') === 'minecraft:oak_planks'
    && barVer && barVer.ok;
  if (!w14Ok) {
    console.log(`FAIL W14 屏障基底校验：bar=${barCount} snow=${snowInBar} repOnBar=${repOnBar}/${repTotal} ver=${barVer && barVer.ok}`); ok = false;
  } else console.log(`PASS W14 屏障方块红石基底全链路校验通过（barrier=${barCount} / snow=0 / 中继器全托底=${repOnBar}/${repTotal}）`);

  // W15：中英歌词字体库扩展校验（17 款中英文 + 上传字体归一、样式族、语言分类）
  const { LYRIC_FONT_CATALOG: lfcW, normLyricSettings: nlsW, lyricFontFamily: lffW, lyricFontMeta: lfmW } = api;
  const zhFonts = lfcW.filter(f => f.lang === 'zh');
  const enFonts = lfcW.filter(f => f.lang === 'en');
  const w15Ok = lfcW.length === 17 && zhFonts.length >= 9 && enFonts.length >= 7
    && lfcW.every(f => nlsW({ font: f.id }).font === f.id && typeof lffW(f.id) === 'string' && lffW(f.id).length > 4)
    && nlsW({ font: 'nonexistent_font' }).font === 'lxgw'
    && lfmW('en_cinzel').lang === 'en' && lfmW('noto_serif_sc').lang === 'zh';
  if (!w15Ok) {
    console.log(`FAIL W15 中英歌词字体扩展校验：total=${lfcW.length} zh=${zhFonts.length} en=${enFonts.length}`); ok = false;
  } else console.log(`PASS W15 中英歌词字体库扩展校验通过（共 ${lfcW.length} 款：中文 ${zhFonts.length} / 英文 ${enFonts.length} / 本地上传 1）`);

  // W16：单文件内置流行抒情音色包 + sounds.json 兼容 block.note.* 音高解析 + 忽略 archive/ 备份
  const bpPack = Array.isArray(api.BUILTIN_SOUNDPACKS) && api.BUILTIN_SOUNDPACKS[0];
  const bpMeta = bpPack ? api.parseSoundsJsonNoteMeta(bpPack.soundsJson) : new Map();
  const bpMap = bpPack ? api.parseSoundsJsonNoteMap(bpPack.soundsJson) : new Map();
  const matchedInsts = new Set();
  for (const f of (bpPack && bpPack.files) || []) {
    const m = api.matchSoundFilename(f.path, null, bpMap);
    if (m && m.kind === 'builtin') matchedInsts.add(m.id);
  }
  const archIgnored = api.matchSoundFilename('assets/minecraft/sounds/archive/bassattack.ogg', null, bpMap) === null
    && api.matchSoundFilename('assets/minecraft/sounds/archive/guitar.ogg', null, bpMap) === null;
  const bdMeta = bpMeta.get('note/bd');
  const w16Ok = !!bpPack && bpPack.id === 'builtin_pop_pack' && matchedInsts.size === 16
    && archIgnored && !!bdMeta && bdMeta.id === 2 && bdMeta.pitch === 2
    && api.audioPreview.savedPacks.has('builtin_pop_pack');
  if (!w16Ok) {
    console.log(`FAIL W16 内置流行音色包校验：insts=${matchedInsts.size} archIgnored=${archIgnored} bdMeta=${JSON.stringify(bdMeta)}`); ok = false;
  } else console.log(`PASS W16 单文件内置流行抒情音色包 16/16 原版音色全匹配 + block.note.basedrum pitch=2 解析 + archive/ 过滤通过`);

  // W17：「攻城车」式声音还原布局预设 + 屏障基底 + 宏大场景建筑联合零冲突校验
  const siegePos = api.siegePreset(6, 4);
  const siegeStarts = siegePos.map(p => ({ dz: p.dz, dy: p.dy }));
  const siegeDistinct = new Set(siegePos.map(p => `${p.dz},${p.dy}`)).size === 6;
  const siegeSym = siegePos.every(p => Math.abs(p.dz) === 16) && siegePos[0].dz === 16 && siegePos[1].dz === -16;
  const e2eSiege = runE2E('demo_song.nbs', {
    autoGroup: false,
    groups: [{ layers: [0], volRestore: true }, { layers: [1], volRestore: true }],
    groupStarts: siegeStarts.slice(0, 2),
    settings: {
      baseBlock: 'minecraft:barrier',
      listener: { enabled: true, vehicle: 'item_display', bossbar: true, loop: false },
      stage: nssW({ preset: 'starlight_bridge', scale: 'grand', spacing: 24, floor: true, arches: true, lights: true, gates: true }),
    },
  });
  const vrSiege = e2eSiege.result.geometry.volRestore;
  const w17Ok = siegeDistinct && siegeSym && Array.isArray(vrSiege) && vrSiege.length === 2
    && e2eSiege.result.stats.volRestoreNotes > 0 && e2eSiege.result.stats.stageBlocks > 0
    && e2eSiege.palette.includes('minecraft:barrier') && !e2eSiege.palette.includes('minecraft:snow_block');
  if (!w17Ok) {
    console.log(`FAIL W17 攻城车声音还原联合校验：distinct=${siegeDistinct} sym=${siegeSym} vr=${vrSiege && vrSiege.length} vrNotes=${e2eSiege.result.stats.volRestoreNotes}`); ok = false;
  } else console.log(`PASS W17 攻城车式声音还原（±16 垂直分层）+ 屏障基底 + 宏大场景建筑联合零冲突通过（volNotes=${e2eSiege.result.stats.volRestoreNotes} / stage=${e2eSiege.result.stats.stageBlocks}）`);

  // W18：沙盒 iframe 禁止读取 localStorage / indexedDB 时的安全降级校验（绝不抛 SecurityError）
  const origLsDesc = Object.getOwnPropertyDescriptor(context, 'localStorage');
  const origIdbDesc = Object.getOwnPropertyDescriptor(context, 'indexedDB');
  let w18Ok = false;
  try {
    Object.defineProperty(context, 'localStorage', {
      configurable: true,
      get() { throw new Error("Failed to read the 'localStorage' property from 'Window': The document is sandboxed and lacks the 'allow-same-origin' flag."); },
    });
    Object.defineProperty(context, 'indexedDB', {
      configurable: true,
      get() { throw new Error("Failed to read the 'indexedDB' property from 'Window': The document is sandboxed."); },
    });
    const lsSafe = api.getSafeLocalStorage();
    const idbSafe = api.getSafeIndexedDB();
    api.saveStateNow();
    const loadedSafe = api.loadSavedState(e2eSiege.song);
    const dbSafe = await api.audioPreview._openPackDb();
    w18Ok = lsSafe === null && idbSafe === null && loadedSafe === null && dbSafe === null;
  } finally {
    if (origLsDesc) Object.defineProperty(context, 'localStorage', origLsDesc);
    else delete context.localStorage;
    if (origIdbDesc) Object.defineProperty(context, 'indexedDB', origIdbDesc);
    else delete context.indexedDB;
  }
  if (!w18Ok) {
    console.log('FAIL W18 沙盒禁读 localStorage/indexedDB 降级校验失败'); ok = false;
  } else console.log('PASS W18 沙盒 iframe 禁读 localStorage / indexedDB 零报错平滑降级通过');

  // W19：ReplayMod 多视角同时生成（6 套视角含左侧横移与低空宏大仰拍 + 合并多轨 timelines.json 与分视角列表）
  const multiRep = api.buildReplayModTimelines(e2eSiege.song, e2eSiege.result, {
    preset: 'cinematic',
    presets: api.REPLAY_PRESETS,
    originX: 10, originY: 64, originZ: 20,
  });
  const w19Ok = api.REPLAY_PRESETS.length === 6
    && multiRep.perPreset.length === 6
    && multiRep.presets.includes('side_pan_left') && multiRep.presets.includes('low_hero')
    && Object.keys(multiRep.mergedTimelines).length === 7 // "" + 6 named presets
    && multiRep.perPreset.every(it => it.keyframeCount >= 4 && it.timelines[''].length === 2);
  if (!w19Ok) {
    console.log(`FAIL W19 ReplayMod 多视角批量生成校验：len=${multiRep.perPreset.length} keys=${Object.keys(multiRep.mergedTimelines).length}`); ok = false;
  } else console.log(`PASS W19 ReplayMod 6 视角同时生成通过（合并 7 轨道 + 6 份独立 JSON · 共 ${multiRep.totalKeyframes} 关键帧）`);

  // W20：零依赖标准 MIDI (.mid SMF1) 直接解析器校验（含 SetTempo + ProgramChange + Ch.10 打击乐 + 和弦拆轨 + 端到端生成）
  const mkMidiTrk = (body) => {
    const L = body.length;
    return [0x4D,0x54,0x72,0x6B, (L>>>24)&255,(L>>>16)&255,(L>>>8)&255,L&255, ...body];
  };
  const midiBytes = new Uint8Array([
    0x4D,0x54,0x68,0x64, 0,0,0,6, 0,1, 0,2, 0x01,0xE0, // MThd SMF1, 2 tracks, 480 PPQ
    ...mkMidiTrk([
      0x00, 0xFF,0x51,0x03, 0x07,0xA1,0x20,             // 120 BPM
      0x00, 0xFF,0x03,0x04, 0x4C,0x65,0x61,0x64,        // TrackName "Lead"
      0x00, 0xC0, 73,                                   // Program 73 (Flute)
      0x00, 0x90, 60, 100,                              // C4 at t=0
      0x00, 0x90, 64, 90,                               // E4 at t=0 (chord -> auto-split)
      0x83,0x60, 0x90, 67, 110,                         // G4 at t=480
      0x00, 0xFF,0x2F,0x00,
    ]),
    ...mkMidiTrk([
      0x00, 0x99, 36, 120,                              // Ch.10 basedrum at t=0
      0x83,0x60, 0x99, 38, 110,                         // Ch.10 snare at t=480
      0x00, 0xFF,0x2F,0x00,
    ]),
  ]);
  const midiSong = api.parseMIDI(midiBytes, 'test_melody.mid');
  const midiInsts = new Set();
  let midiNotes = 0;
  for (const l of midiSong.layers) for (const n of l.notes.values()) { midiNotes++; midiInsts.add(n.instrument); }
  const w20Ok = midiSong.songName === 'test_melody' && midiSong.layers.length === 3 && midiNotes === 5
    && midiInsts.has(6) && midiInsts.has(2) && midiInsts.has(3);
  if (!w20Ok) {
    console.log(`FAIL W20 MIDI 直接解析校验：layers=${midiSong.layers.length} notes=${midiNotes} insts=${[...midiInsts]}`); ok = false;
  } else console.log(`PASS W20 零依赖 MIDI (.mid) 解析通过（自动拆和弦 ${midiSong.layers.length} 轨 · ${midiNotes} 音 · GM 映射笛/大鼓/小军鼓）`);

  // W21：场景建筑换色板覆盖 + 3D 第 6 分类 VOXEL_CAT_STAGE + 细柱/屏障 3D 形状校验
  const ovMod = api.buildStageBayModule('starlight_bridge', {
    scale: 'grand', spacing: 24, floor: true, arches: true, lights: true,
    overrides: { primary: 'minecraft:smooth_quartz', glass: 'minecraft:pink_stained_glass', light: 'minecraft:shroomlight' },
  }, { bays: 1, gates: false });
  const catStage = api.blockCategory3D('minecraft:deepslate_tiles', false);
  const catSup = api.blockCategory3D('minecraft:snow_block', false);
  const shRod = api.blockShapeInfo3D('minecraft:end_rod', false);
  const shBar = api.blockShapeInfo3D('minecraft:barrier', false);
  const w21Ok = ovMod.palette.includes('minecraft:smooth_quartz')
    && ovMod.palette.includes('minecraft:pink_stained_glass')
    && ovMod.palette.includes('minecraft:shroomlight')
    && catStage === api.VOXEL_CAT_STAGE && catSup === 4
    && shRod.full === false && shBar.full === false;
  if (!w21Ok) {
    console.log(`FAIL W21 场景换色与 3D 分类校验：stageCat=${catStage} supCat=${catSup} rod=${shRod.full} bar=${shBar.full}`); ok = false;
  } else console.log('PASS W21 16 主题换色覆盖（主材/玻璃/灯具）+ 3D 独立场景建筑分类 + end_rod/barrier 精细形状校验通过');

  // W22：NBS v6 铜喇叭（ID 16–19）涂蜡铜块映射 + 成品地图 originY 钳位 & tellraw 快捷按钮校验
  const trOk = api.baseBlockFor(16, null, 'minecraft:snow_block', 20) === 'minecraft:waxed_copper_block'
    && api.baseBlockFor(17, null, 'minecraft:snow_block', 20) === 'minecraft:waxed_exposed_copper'
    && api.baseBlockFor(18, null, 'minecraft:snow_block', 20) === 'minecraft:waxed_weathered_copper'
    && api.baseBlockFor(19, null, 'minecraft:snow_block', 20) === 'minecraft:waxed_oxidized_copper'
    && api.baseBlockFor(16, null, 'minecraft:snow_block', 16) === 'minecraft:snow_block';
  const clampedWorld = await buildMinecraftWorldZip({
    result: e2eWorld.result, palette: e2eWorld.palette, targetVersion: '1.21.11',
    worldName: 'clamp_test', title: 'Clamp Test', tempo: 10, originY: 310, datapackBytes: dpWorld.bytes,
  });
  const welcomeTxt = new TextDecoder().decode(dpInWorld.get('data/nbs2sfx/function/welcome.mcfunction'));
  const w22Ok = trOk && clampedWorld.origin.y + e2eWorld.result.grid.sy <= 315
    && welcomeTxt.includes('click_event') && welcomeTxt.includes('doctor');
  if (!w22Ok) {
    console.log(`FAIL W22 v6 铜喇叭与成品地图增强校验：tr=${trOk} originY=${clampedWorld.origin.y} sy=${e2eWorld.result.grid.sy}`); ok = false;
  } else console.log(`PASS W22 NBS v6 铜喇叭涂蜡铜块底座 + 成品地图高度安全钳位（y=${clampedWorld.origin.y}）+ tellraw 快捷按钮通过`);

  // W23：encodeNBS 二进制往返（MIDI → NBS v5 → parseNBS 逐音还原）+ tellraw MC 1.21.4/1.21.5+ 严格版本分流 + 纯红石世界省略 listener_stop + 双语 i18n 零缺失
  const encBytes = api.encodeNBS(midiSong);
  const reParsed = api.parseNBS(encBytes);
  let reNotes = 0;
  for (const l of reParsed.layers) reNotes += l.notes.size;
  const dp1214 = bsdpW(e2eWorld.song, new Map(), '1.21.4', [], null, false, null, { includeUtility: true, autoLoadWorld: true, tempo: 10, title: 'Legacy' });
  const w1214Txt = new TextDecoder().decode(rzW(dp1214.bytes).get('data/nbs2sfx/function/welcome.mcfunction'));
  const w12111Txt = welcomeTxt;
  const tellSplitOk = w1214Txt.includes('"clickEvent"') && !w1214Txt.includes('"click_event"') && !w1214Txt.includes('listener_stop')
    && w12111Txt.includes('"click_event"') && !w12111Txt.includes('"clickEvent"') && w12111Txt.includes('listener_stop');
  const domI18nKeys = [...html.slice(0, html.indexOf('<script>')).matchAll(/data-i18n(?:-(?:tip|title|ph|html|label))?="([^"]+)"/g)].map(m => m[1]);
  const missZh = domI18nKeys.filter(k => api.I18N.zh[k] === undefined);
  const missEn = domI18nKeys.filter(k => api.I18N.en[k] === undefined);
  const w23Ok = reParsed.version === 5 && reParsed.layers.length === midiSong.layers.length && reNotes === midiNotes
    && tellSplitOk && missZh.length === 0 && missEn.length === 0;
  if (!w23Ok) {
    console.log(`FAIL W23 深度审视回归校验：reNotes=${reNotes}/${midiNotes} tellSplit=${tellSplitOk} missZh=${missZh} missEn=${missEn}`); ok = false;
  } else console.log(`PASS W23 encodeNBS(MIDI→NBSv5 往返 ${reNotes} 音) + tellraw 1.21.4/1.21.5+ 严格分流 + 全页 ${new Set(domI18nKeys).size} 项中英 i18n 零缺失通过`);
}

console.log(`汇总：共 ${passedCnt + failedCnt} 项 — ${passedCnt} PASS / ${failedCnt} FAIL`);
process.exit(ok ? 0 : 1);
