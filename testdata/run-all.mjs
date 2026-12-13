// run-all.mjs — 一键顺序执行全部自动化校验脚本（语法 / 解析 / 算法与产物 / UI 冒烟）
// 用法：node testdata/run-all.mjs
import { spawnSync } from 'child_process';
import path from 'path';
import { fileURLToPath } from 'url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const suites = [
  { name: 'brace-scan', file: 'brace-scan.mjs' },
  { name: 'verify-m1', file: 'verify-m1.mjs' },
  { name: 'validate', file: 'validate.mjs' },
  { name: 'smoke-ui', file: 'smoke-ui.mjs' },
];

let allOk = true;
const results = [];
const t0All = Date.now();

for (const s of suites) {
  const t0 = Date.now();
  const r = spawnSync(process.execPath, [path.join(__dirname, s.file)], {
    cwd: path.join(__dirname, '..'),
    encoding: 'utf8',
    maxBuffer: 16 * 1024 * 1024,
  });
  const ms = Date.now() - t0;
  const out = (r.stdout || '') + (r.stderr || '');
  const summaryLine = out.split(/\r?\n/).filter(l => /汇总：|PASS brace-scan|FAIL/.test(l)).pop() || '';
  const ok = r.status === 0;
  if (!ok) allOk = false;
  results.push({ name: s.name, ok, ms, summary: summaryLine.trim() });
  console.log(`[${ok ? 'PASS' : 'FAIL'}] ${s.name.padEnd(11)} (${String(ms).padStart(4)} ms)  ${summaryLine.trim()}`);
  if (!ok) {
    console.log('--- 失败详情 ---');
    const failLines = out.split(/\r?\n/).filter(l => /FAIL|Error|ReferenceError|TypeError|SyntaxError/.test(l));
    console.log((failLines.length ? failLines.slice(0, 20) : out.split(/\r?\n/).slice(-25)).join('\n'));
  }
}

console.log(`\n总计：${results.filter(r => r.ok).length}/${results.length} 套件通过（共 ${Date.now() - t0All} ms）`);
process.exit(allOk ? 0 : 1);
