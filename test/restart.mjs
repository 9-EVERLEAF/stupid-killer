// 服务重启（Render 免费实例休眠/重启）后客户端应回到首页，而不是卡在旧房间里
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const require = createRequire(import.meta.url);
const PROJECT_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const { JSDOM } = require('jsdom');

const PORT = 3127;
const BASE = `http://127.0.0.1:${PORT}`;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

let passed = 0;
function ok(cond, label) {
  if (!cond) throw new Error('断言失败: ' + label);
  passed += 1;
  console.log('  ✓ ' + label);
}

async function waitFor(fn, label, ms = 15000) {
  const t0 = Date.now();
  while (Date.now() - t0 < ms) {
    try {
      if (await fn()) return;
    } catch (e) {}
    await sleep(50);
  }
  throw new Error('等待超时: ' + label);
}

function startServer() {
  return spawn(process.execPath, ['server.js'], {
    cwd: PROJECT_DIR,
    env: { ...process.env, PORT: String(PORT) },
    stdio: 'ignore'
  });
}

async function waitHealth() {
  await waitFor(async () => {
    try {
      const r = await fetch(`${BASE}/health`);
      return r.ok;
    } catch (e) {
      return false;
    }
  }, '服务端健康');
}

async function main() {
  let server = startServer();
  const doms = [];

  try {
    await waitHealth();

    const host = await JSDOM.fromURL(BASE, {
      runScripts: 'dangerously',
      resources: 'usable',
      pretendToBeVisual: true
    });
    doms.push(host);
    const win = host.window;
    await waitFor(() => win.__sk && win.document.getElementById('nameInput'), '首页');
    const name = win.document.getElementById('nameInput');
    name.value = '重启测试';
    name.dispatchEvent(new win.Event('input', { bubbles: true }));
    win.document.querySelector('[data-act="enter"]').click();
    await waitFor(() => win.__sk.state && win.__sk.state.phase === 'lobby', '进入大厅');
    ok(!!win.__sk.state.code, '已建立房间');

    // 模拟 Render 免费实例重启：进程退出，房间数据丢失
    server.kill();
    await sleep(700);
    server = startServer();
    await waitHealth();

    await waitFor(() => win.__sk.state === null, '自动回到首页');
    ok(win.__sk.state === null, '旧房间状态已清空');
    ok(!!win.document.getElementById('nameInput'), '看到首页输入框');
    ok(win.document.body.textContent.includes('笨蛋杀手'), '页面仍正常渲染');

    console.log(`\n重启恢复测试通过：${passed} 项断言`);
  } finally {
    try {
      server.kill();
    } catch (e) {}
    doms.forEach((dom) => {
      try {
        dom.window.close();
      } catch (e) {}
    });
    await sleep(300);
  }
}

main().catch((err) => {
  console.error('\n重启测试失败：', err.message);
  console.error(err.stack);
  process.exitCode = 1;
});

