import { spawn, execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
const run = promisify(execFile);
const root = fileURLToPath(new URL('../', import.meta.url));
const launcher = fileURLToPath(new URL('../scripts/start.mjs', import.meta.url));
function start() {
  const child = spawn(process.execPath, [launcher], { cwd: root, stdio: 'ignore', windowsHide: true });
  child.unref();
  return child;
}
async function windows() {
  const command = `$items = @(Get-CimInstance Win32_Process -Filter "Name = 'electron.exe'" | Where-Object { $_.ExecutablePath -eq '${root.replaceAll("'", "''")}node_modules\\electron\\dist\\electron.exe' -and $_.CommandLine -notlike '*--type=*' } | ForEach-Object { Get-Process -Id $_.ProcessId -ErrorAction SilentlyContinue } | Select-Object Id,MainWindowHandle,MainWindowTitle,Responding); ConvertTo-Json -InputObject $items -Compress`;
  const { stdout } = await run('powershell.exe', ['-NoProfile', '-Command', command], { windowsHide: true });
  return JSON.parse(stdout.trim() || '[]');
}
let first;
const child = start();
try {
  const deadline = Date.now() + 20000;
  while (Date.now() < deadline) {
    first = (await windows()).find(w => w.MainWindowHandle !== 0 && w.MainWindowTitle.includes('3D Poser') && w.Responding);
    if (first) break;
    await new Promise(resolve => setTimeout(resolve, 300));
  }
  assert.ok(first, 'Actual start.mjs must produce a visible, responding native window');
  const second = start();
  const exited = await new Promise(resolve => {
    const timer = setTimeout(() => resolve(false), 15000);
    second.once('exit', code => { clearTimeout(timer); resolve(code === 0); });
  });
  assert.ok(exited, 'Repeated launch must exit successfully');
  const visible = (await windows()).filter(w => w.MainWindowHandle !== 0);
  assert.equal(visible.length, 1);
  assert.equal(visible[0].Id, first.Id);
  await fs.mkdir(new URL('../test-results/', import.meta.url), { recursive: true });
  await fs.writeFile(new URL('../test-results/startup-report.json', import.meta.url), JSON.stringify({ passed: true, window: first, checks: ['Actual start.mjs opens a visible native window', 'Repeated launch keeps one existing window'] }, null, 2));
  console.log('PASS actual launcher creates a visible, responding Windows window');
  console.log('PASS repeated launch reuses the existing window');
} finally {
  if (!process.argv.includes('--keep-open') && first) {
    await run('powershell.exe', ['-NoProfile', '-Command', `Stop-Process -Id ${first.Id}`], { windowsHide: true });
  }
}
