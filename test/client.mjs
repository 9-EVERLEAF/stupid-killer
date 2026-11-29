// 笨蛋杀手 · 客户端（jsdom）联调测试：6 个真实页面连同一个服务端，点完一整局
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const require = createRequire(import.meta.url);
const PROJECT_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const { JSDOM } = require('jsdom');

const PORT = 3125;
const BASE = `http://127.0.0.1:${PORT}`;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

let passed = 0;
function ok(cond, label) {
  if (!cond) throw new Error('断言失败: ' + label);
  passed += 1;
  console.log('  ✓ ' + label);
}

async function waitFor(fn, label, ms = 8000) {
  const t0 = Date.now();
  while (Date.now() - t0 < ms) {
    try {
      const result = await fn();
      if (result) return;
    } catch (e) {}
    await sleep(25);
  }
  throw new Error('等待超时: ' + label);
}

function click(win, selector) {
  const el = win.document.querySelector(selector);
  if (!el) throw new Error('找不到元素 ' + selector);
  el.click();
}

function type(win, selector, value) {
  const el = win.document.querySelector(selector);
  if (!el) throw new Error('找不到输入框 ' + selector);
  el.value = value;
  el.dispatchEvent(new win.Event('input', { bubbles: true }));
}

const views = [];

async function openPlayer(name, roomParam) {
  const url = roomParam ? `${BASE}/?room=${roomParam}` : `${BASE}/`;
  const dom = await JSDOM.fromURL(url, {
    runScripts: 'dangerously',
    resources: 'usable',
    pretendToBeVisual: true
  });
  const win = dom.window;
  views.push(dom);
  await waitFor(() => win.__sk && win.document.getElementById('nameInput'), '首页渲染 ' + name);
  type(win, '#nameInput', name);
  return win;
}

function state(win) {
  return win.__sk && win.__sk.state;
}

function byRole(wins, role) {
  return wins.find((w) => state(w) && state(w).me.role === role);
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
    }, '服务端启动', 12000);

    console.log('\n[客户端] 6 人完整流程');

    const host = await openPlayer('阿明');
    ok(host.document.body.textContent.includes('怎么玩'), '首页有规则入口');
    click(host, '[data-act="rules"]');
    await waitFor(() => host.document.querySelector('.sheet.rules'), '打开规则弹层');
    ok(host.document.querySelector('.sheet.rules h3').textContent.includes('玩法'), '规则内容已渲染');
    click(host, '[data-act="closeSheet"]');
    await waitFor(() => !host.document.querySelector('.mask'), '关闭规则弹层');
    click(host, '[data-act="rules"]');
    await waitFor(() => host.document.querySelector('.sheet.rules'), '再次打开规则');
    click(host, '.mask');
    await waitFor(() => !host.document.querySelector('.mask'), '点击遮罩关闭规则');

    click(host, '[data-act="enter"]');
    await waitFor(() => state(host) && state(host).phase === 'lobby', '房主进入大厅');
    const code = state(host).code;
    ok(/^\d{4}$/.test(code), '生成 4 位房间号 ' + code);
    ok(host.document.querySelector('.title') === null || host.document.querySelector('.rolecard') === null, '大厅没有身份卡');

    const wins = [host];
    for (const name of ['小红', '阿强', '小美', '大熊', '阿杰']) {
      const w = await openPlayer(name, code);
      click(w, '[data-act="enter"]');
      await waitFor(
        () => state(w) && state(w).phase === 'lobby',
        name + ' 加入大厅'
      );
      wins.push(w);
    }

    await waitFor(() => state(host).players.length === 6, '大厅凑齐 6 人');
    ok(host.document.body.textContent.includes('开始游戏'), '房主看到开始按钮');

    click(host, '[data-act="start"]');
    await waitFor(() => wins.every((w) => state(w) && state(w).phase === 'reveal'), '全部进入发牌');

    ok(host.document.querySelector('.hidden-card'), '身份卡默认盖着');
    click(host, '[data-act="revealRole"]');
    await waitFor(() => host.document.querySelector('.rolecard'), '身份卡翻开');
    const myRole = state(host).me.role;
    ok(host.document.body.textContent.includes(myRole === 'civ' ? '平民' : myRole === 'boss' ? 'BOSS' : '笨蛋杀手'), '身份卡显示角色');

    for (const w of wins) {
      if (w.document.querySelector('[data-act="revealRole"]')) click(w, '[data-act="revealRole"]');
      await waitFor(() => w.document.querySelector('[data-act="ready"]'), '看到确认按钮');
      click(w, '[data-act="ready"]');
    }
    await waitFor(() => wins.every((w) => state(w).phase === 'hunting'), '进入猎杀阶段');

    const boss = byRole(wins, 'boss');
    const killer = byRole(wins, 'killer');
    ok(!!boss && !!killer, '客户端识别出 BOSS 与杀手');
    ok(state(boss).me.action.text === state(killer).me.action.text, '两人动作一致');
    ok(boss.document.body.textContent.includes('当前击杀目标'), 'BOSS 页面显示目标');
    const target = state(boss).me.target;
    ok(killer.document.body.textContent.includes('我要杀人'), '杀手看到击杀按钮');
    const civWin = wins.find((w) => state(w).me.role === 'civ');
    ok(civWin.document.body.textContent.includes('等待杀手动手'), '平民看到等待提示');

    click(killer, '[data-act="openKill"]');
    await waitFor(() => killer.document.querySelector('[data-act="pickKill"]'), '打开击杀面板');
    click(killer, `[data-act="pickKill"][data-id="${target}"]`);
    click(killer, '[data-act="confirmKill"]');

    await waitFor(() => wins.every((w) => state(w).phase === 'voting'), '击杀后进入投票');
    ok(wins.every((w) => w.document.querySelector('.announce.hit')), '击杀成功出现全屏播报');
    click(killer, '.announce.hit');
    await waitFor(() => !killer.document.querySelector('.announce'), '点击关闭击杀播报');
    ok(true, '击杀播报可点击关闭');
    ok(wins.every((w) => w.document.querySelector('[data-act="toggleMute"]')), '每个页面都有静音按钮');
    ok(wins.every((w) => w.document.body.textContent.includes('投票放逐 BOSS') || w.document.body.textContent.includes('没有投票权')), '投票界面渲染');

    const voters = wins.filter((w) => state(w).me.canVote);
    ok(voters.length === 4, '4 名投票人');

    const castVote = (v) => {
      if (v === boss) {
        const aliveCiv = wins.find((w) => state(w).me.alive && state(w).me.role === 'civ' && w !== boss);
        click(v, `[data-act="pickVote"][data-id="${state(aliveCiv).me.id}"]`);
      } else {
        click(v, `[data-act="pickVote"][data-id="${state(boss).me.id}"]`);
      }
      click(v, '[data-act="confirmVote"]');
    };

    castVote(voters[0]);
    await waitFor(() => {
      const observer = wins.find((w) => state(w).me.canVote && !state(w).me.hasVoted);
      const el = observer && observer.document.getElementById('voteCount');
      return el && el.textContent.includes('1 / 4');
    }, '投票进度增量更新');
    ok(true, '投票进度不整页刷新也能更新');

    voters.slice(1).forEach(castVote);

    await waitFor(() => wins.every((w) => state(w).phase === 'result'), '出结果');
    ok(wins.every((w) => w.document.body.textContent.includes('平民胜利')), '页面显示平民胜利');
    ok(wins.every((w) => w.document.body.textContent.includes('身份揭晓')), '结算页揭晓身份');
    ok(wins.every((w) => w.document.querySelectorAll('.tally-row').length > 0), '结算页显示票型');
    ok(wins.every((w) => w.document.querySelector('.announce')), '投票结果全屏播报');
    ok(state(host).game.result.votedId === state(boss).me.id, 'BOSS 被投出');

    const civWinner = wins.find((w) => state(w).me.role === 'civ');
    const profile = JSON.parse(civWinner.localStorage.getItem('sk-profile') || '{}');
    ok(profile.total === 2, '平民胜利积分写入本机累计');
    ok(!!profile.id, '生成了持久玩家 ID');
    ok(wins.every((w) => w.document.body.textContent.includes('我的累计积分')), '结算页显示累计积分');
    ok(wins.every((w) => w.document.body.textContent.includes('本房积分')), '房间积分与累计积分区分显示');
    await sleep(400);
    ok(host.document.querySelector('.party'), '结算有撒花特效');

    click(host, '[data-act="nextRound"]');
    await waitFor(() => wins.every((w) => state(w).phase === 'reveal' && state(w).game.round === 2), '第二局发牌');
    ok(wins.every((w) => w.document.querySelector('.hidden-card')), '第二局身份卡重新盖上');

    console.log(`\n客户端测试通过：${passed} 项断言`);
  } finally {
    server.kill();
    views.forEach((dom) => {
      try {
        dom.window.close();
      } catch (e) {}
    });
    await sleep(300);
  }
}

main().catch((err) => {
  console.error('\n客户端测试失败：', err.message);
  console.error(err.stack);
  process.exitCode = 1;
});












