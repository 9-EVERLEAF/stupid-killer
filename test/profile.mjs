// 本机累计积分：首页展示、退出房间后仍保留
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const require = createRequire(import.meta.url);
const PROJECT_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const { JSDOM } = require('jsdom');

const PORT = 3131;
const BASE = `http://127.0.0.1:${PORT}`;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

let passed = 0;
function ok(cond, label) {
  if (!cond) throw new Error('断言失败: ' + label);
  passed += 1;
  console.log('  ✓ ' + label);
}

async function waitFor(fn, label, ms = 12000) {
  const t0 = Date.now();
  while (Date.now() - t0 < ms) {
    try {
      const result = await fn();
      if (result) return;
    } catch (e) {}
    await sleep(40);
  }
  throw new Error('等待超时: ' + label);
}

async function main() {
  const server = spawn(process.execPath, ['server.js'], {
    cwd: PROJECT_DIR,
    env: { ...process.env, PORT: String(PORT) },
    stdio: 'ignore'
  });

  try {
    await waitFor(async () => {
      try {
        const r = await fetch(`${BASE}/health`);
        return r.ok;
      } catch (e) {
        return false;
      }
    }, '服务端启动');

    const dom = await JSDOM.fromURL(BASE, {
      runScripts: 'dangerously',
      resources: 'usable',
      pretendToBeVisual: true,
      beforeParse(window) {
        window.localStorage.setItem(
          'sk-profile',
          JSON.stringify({ v: 1, id: 'test-player', total: 9, games: { killer: 9 }, applied: {} })
        );
      }
    });
    const win = dom.window;

    await waitFor(() => win.__sk && win.document.getElementById('nameInput'), '首页');
    const num = win.document.querySelector('.profile-num');
    ok(!!num, '首页有累计积分卡片');
    ok(num.textContent.trim() === '9', '首页显示本机累计 9 分');
    ok(win.document.body.textContent.includes('我的累计积分'), '首页有累计积分标题');
    ok(win.document.querySelector('.pet-cat') && win.document.querySelector('.pet-dog'), '首页有小猫小狗');
    ok(win.document.querySelector('.paw-field'), '首页有漂浮装饰');

    const input = win.document.getElementById('nameInput');
    input.value = '积分测试';
    input.dispatchEvent(new win.Event('input', { bubbles: true }));
    win.document.querySelector('[data-act="enter"]').click();
    await waitFor(() => win.__sk.state && win.__sk.state.phase === 'lobby', '进入房间');
    ok(win.document.body.textContent.includes('本房积分') === false, '大厅未开局不显示房间积分');

    win.confirm = () => true;
    win.document.querySelector('[data-act="leave"]').click();
    await waitFor(() => win.__sk.state === null, '退出房间');
    await waitFor(() => win.document.querySelector('.profile-num'), '回到首页');
    ok(win.document.querySelector('.profile-num').textContent.trim() === '9', '退出房间后累计积分仍在');

    console.log(`\n本机积分测试通过：${passed} 项断言`);
  } finally {
    server.kill();
    await sleep(300);
  }
}

main()
  .then(() => process.exit(0))
  .catch((err) => {
    console.error('\n本机积分测试失败：', err.message);
    console.error(err.stack);
    process.exit(1);
  });




