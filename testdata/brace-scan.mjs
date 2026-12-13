// brace-scan.mjs — 校验 index.html 内联脚本语法与括号平衡（使用 V8 解析器避免正则字面量误报）
import { readFileSync } from 'fs';
import vm from 'vm';
import path from 'path';
import { fileURLToPath } from 'url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const html = readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8');
const m = html.match(/<script>([\s\S]*)<\/script>/);
if (!m) {
  console.error('FAIL: 未在 index.html 中找到内联 <script>');
  process.exit(1);
}
const code = m[1];
const scriptStartLine = html.slice(0, m.index).split('\n').length;

try {
  new vm.Script(code, { filename: 'index.html:<script>', lineOffset: scriptStartLine - 1 });
  console.log(`PASS brace-scan: index.html 内联脚本语法与括号平衡校验通过（${code.split('\n').length} 行）`);
} catch (err) {
  console.error('FAIL brace-scan:', err.stack || err.message);
  process.exit(1);
}
