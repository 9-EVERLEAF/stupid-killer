(function () {
  'use strict';

  var ROLES = {
    merlin: {
      name: '梅林', icon: '🧙', faction: 'good', color: '#d9a441',
      desc: '你知道大部分坏人是谁，但看不见莫德雷德。用暗示引导好人，别被刺客发现。'
    },
    percival: {
      name: '派西维尔', icon: '👁️', faction: 'good', color: '#6f9bd1',
      desc: '你看见梅林和莫甘娜，但分不清谁是谁。保护真正的梅林。'
    },
    loyal: {
      name: '忠臣', icon: '🛡️', faction: 'good', color: '#7fa88b',
      desc: '你没有视野。用推理、发言和投票帮助好人完成任务。'
    },
    assassin: {
      name: '刺客', icon: '🗡️', faction: 'evil', color: '#d95c55',
      desc: '你和队友互相认识。好人完成 3 次任务后，你可以刺杀梅林，反败为胜。'
    },
    morgana: {
      name: '莫甘娜', icon: '🕯️', faction: 'evil', color: '#a06fc0',
      desc: '你在派西维尔眼里和梅林一模一样。伪装成好人，把怀疑引向别人。'
    },
    mordred: {
      name: '莫德雷德', icon: '🖤', faction: 'evil', color: '#8a5b5b',
      desc: '梅林看不见你。你和队友互相认识，可以大胆混进队伍。'
    },
    minion: {
      name: '爪牙', icon: '👹', faction: 'evil', color: '#b07a4a',
      desc: '你和队友互相认识。混进队伍，在任务里投出失败。'
    }
  };

  function nameOf(ctx, id) {
    var p = ctx.playerById(id);
    return p ? p.name : id + ' 号';
  }

  function questTrack(av, esc) {
    var html = '';
    for (var i = 0; i < 5; i++) {
      var cls = 'quest';
      if (av.questResults[i] === 'success') cls += ' success';
      else if (av.questResults[i] === 'fail') cls += ' fail';
      else if (i === av.questIndex && av.questResults.length === i) cls += ' current';
      var label = av.questResults[i] === 'success' ? '✓' : av.questResults[i] === 'fail' ? '✕' : String(i + 1);
      html += '<div class="' + cls + '"><b>' + label + '</b><span>第 ' + (i + 1) + ' 轮</span></div>';
    }
    return '<div class="quests">' + html + '</div>';
  }

  function roleCard(me, ctx) {
    var r = ROLES[me.role];
    var visionNames = me.vision.map(function (id) { return nameOf(ctx, id); });
    var vision = '';
    if (me.role === 'merlin') {
      vision = visionNames.length
        ? '你看到的坏人：<b>' + visionNames.join('、') + '</b><br>你看不到莫德雷德。'
        : '你没有看到任何坏人。';
    } else if (me.role === 'percival') {
      vision = visionNames.length
        ? '你看到：<b>' + visionNames.join('、') + '</b><br>其中一个是梅林，一个是莫甘娜。'
        : '你没有看到任何人。';
    } else if (me.faction === 'evil') {
      vision = visionNames.length
        ? '你的队友：<b>' + visionNames.join('、') + '</b>'
        : '你是唯一的坏人。';
    } else {
      vision = '你没有视野，只能靠推理。';
    }

    return '' +
      '<div class="rolecard avalon" style="--rc:' + r.color + ';--rc-soft:' + r.color + '22;--rc-line:' + r.color + '66">' +
        '<div class="rc-top">' +
          '<span class="rc-tag">' + (r.faction === 'good' ? '好人阵营' : '坏人阵营') + '</span>' +
          '<span class="rc-id">' + me.id + ' 号 · ' + ctx.esc(me.name) + '</span>' +
        '</div>' +
        '<div class="rc-name">' + r.icon + ' ' + r.name + '</div>' +
        '<p class="rc-desc">' + r.desc + '</p>' +
        '<div class="visionbox">' + vision + '</div>' +
      '</div>';
  }

  function logRows(log, esc) {
    if (!log || !log.length) return '<div class="empty">还没有动静…</div>';
    return log.slice(-6).map(function (entry) {
      return '<div class="row ' + esc(entry.kind) + '"><span class="dot"></span><span>' + esc(entry.text) + '</span></div>';
    }).join('');
  }

  function view(ctx) {
    var S = ctx.S;
    var ui = ctx.ui;
    var esc = ctx.esc;
    switch (S.phase) {
      case 'avReveal': return viewReveal(ctx);
      case 'avTeam': return viewTeam(ctx);
      case 'avVote': return viewVote(ctx);
      case 'avQuest': return viewQuest(ctx);
      case 'avAssassinate': return viewAssassinate(ctx);
      case 'avResult': return viewResult(ctx);
      default: return viewReveal(ctx);
    }
  }

  function viewReveal(ctx) {
    var S = ctx.S, ui = ctx.ui, esc = ctx.esc;
    var me = S.me;
    var readyCount = S.players.filter(function (p) { return p.ready; }).length;

    if (me.ready) {
      return '' +
        '<div class="screen">' +
          ctx.topbar('第 ' + S.game.round + ' 局') +
          '<div class="spacer"></div>' +
          '<div class="panel center">' +
            '<div style="font-size:38px">🤫</div>' +
            '<h2 style="font-size:19px">身份已确认</h2>' +
            '<p style="font-size:12.5px;color:var(--muted);line-height:1.8">等待其他玩家确认身份<br>' + readyCount + ' / ' + S.players.length + ' 人已准备</p>' +
          '</div>' +
          '<div class="spacer"></div>' +
        '</div>';
    }

    if (!ui.avRevealed) {
      return '' +
        '<div class="screen">' +
          ctx.topbar('第 ' + S.game.round + ' 局') +
          '<div class="spacer"></div>' +
          '<div class="hidden-card" data-act="avShowRole">' +
            '<div class="q">？</div>' +
            '<h3>点击查看你的身份</h3>' +
            '<p>确认旁边没人，再点开</p>' +
          '</div>' +
          '<div class="spacer"></div>' +
          '<div class="center"><button class="link" data-act="rules">先看规则</button></div>' +
        '</div>';
    }

    return '' +
      '<div class="screen">' +
        ctx.topbar('第 ' + S.game.round + ' 局') +
        roleCard(me, ctx) +
        '<div class="spacer"></div>' +
        '<button class="btn primary xl" data-act="avReady">我记住了</button>' +
        '<div class="center"><button class="link" data-act="avHideRole">收起身份</button></div>' +
      '</div>';
  }

  function viewTeam(ctx) {
    var S = ctx.S, ui = ctx.ui, esc = ctx.esc;
    var av = S.av;
    var me = S.me;
    var size = av.teamSize;
    var picks = ui.avTeamPick || [];
    var leaderName = nameOf(ctx, av.leaderId);

    var rows = S.players.map(function (p) {
      var selected = picks.indexOf(p.id) >= 0;
      var cls = 'pcard' + (selected ? ' sel' : '') + (me.canNominate ? ' selectable' : '');
      return '' +
        '<button class="' + cls + '" ' + (me.canNominate ? 'data-act="avPick" data-id="' + p.id + '"' : '') + '>' +
          '<span class="num">' + p.id + '</span>' +
          '<span class="pname">' + esc(p.name) + (p.id === me.id ? '（你）' : '') + '</span>' +
          (p.id === av.leaderId ? '<span class="tag">队长</span>' : '') +
        '</button>';
    }).join('');

    var action = '';
    if (me.canNominate) {
      action = '' +
        '<div class="select-note">已选 <b>' + picks.length + ' / ' + size + '</b> 人' + (picks.length === size ? '，可以发车' : '') + '</div>' +
        '<button class="btn primary xl" data-act="avSubmitTeam" ' + (picks.length === size ? '' : 'disabled') + '>提交队伍</button>';
    } else {
      action = '<div class="wait">等待队长 ' + esc(leaderName) + ' 选人</div>';
    }

    return '' +
      '<div class="screen">' +
        ctx.topbar('组队阶段') +
        questTrack(av, esc) +
        '<div class="hud">' +
          '<div class="box"><b>' + (av.questIndex + 1) + ' / 5</b><span>当前任务</span></div>' +
          '<div class="box"><b>' + size + '</b><span>需要上车</span></div>' +
          '<div class="box' + (av.rejects >= 3 ? ' warn' : '') + '"><b>' + av.rejects + ' / ' + av.maxRejects + '</b><span>流车次数</span></div>' +
        '</div>' +
        '<div class="panel">' +
          '<div class="panel-head"><span>队长：' + esc(leaderName) + '</span><span class="count">' + (me.canNominate ? '你来选人' : '等待中') + '</span></div>' +
          '<div class="players">' + rows + '</div>' +
        '</div>' +
        action +
        '<div class="log">' + logRows(av.log, esc) + '</div>' +
      '</div>';
  }

  function viewVote(ctx) {
    var S = ctx.S, ui = ctx.ui, esc = ctx.esc;
    var av = S.av;
    var me = S.me;
    var sent = ui.avVoted;

    var team = av.team.map(function (id) {
      return '<span class="rchip" style="color:#e9e6df"><b>' + nameOf(ctx, id) + '</b></span>';
    }).join('');

    var body = '';
    if (me.canVote && !sent) {
      body = '' +
        '<div class="panel center">' +
          '<div class="panel-head" style="justify-content:center">队伍已提交，请投票</div>' +
          '<div class="rchips" style="justify-content:center">' + team + '</div>' +
          '<div class="vote-actions">' +
            '<button class="btn primary" data-act="avVote" data-approve="1">同意发车</button>' +
            '<button class="btn ghost" data-act="avVote" data-approve="0">反对</button>' +
          '</div>' +
          '<p class="hint">同意票超过半数才能发车</p>' +
        '</div>';
    } else {
      body = '' +
        '<div class="panel center">' +
          '<div style="font-size:34px">🗳️</div>' +
          '<p style="font-size:14px">' + (me.hasVoted || sent ? '你已投票，等待其他人' : '等待其他玩家投票') + '</p>' +
          '<p style="font-size:12px;color:var(--muted)">' + av.voteCount + ' / ' + av.voterCount + '</p>' +
          '<div class="rchips" style="justify-content:center;margin-top:8px">' + team + '</div>' +
        '</div>';
    }

    return '' +
      '<div class="screen">' +
        ctx.topbar('组队投票') +
        questTrack(av, esc) +
        '<div class="stage-head">' +
          '<h2>第 ' + (av.questIndex + 1) + ' 轮任务</h2>' +
          '<p>队长 ' + esc(nameOf(ctx, av.leaderId)) + ' 提名了 ' + av.team.length + ' 人</p>' +
        '</div>' +
        body +
        '<div class="log">' + logRows(av.log, esc) + '</div>' +
      '</div>';
  }

  function viewQuest(ctx) {
    var S = ctx.S, ui = ctx.ui, esc = ctx.esc;
    var av = S.av;
    var me = S.me;
    var sent = ui.avQuestSent;

    var team = av.team.map(function (id) {
      return '<span class="rchip" style="color:#e9e6df"><b>' + nameOf(ctx, id) + '</b></span>';
    }).join('');

    var body = '';
    if (me.canQuest && !sent) {
      if (me.faction === 'good') {
        body = '' +
          '<button class="btn primary xl" data-act="avQuest" data-card="success">完成任务（好人只能成功）</button>' +
          '<p class="hint">你的任务牌会保密</p>';
      } else {
        body = '' +
          '<div class="vote-actions">' +
            '<button class="btn heal" data-act="avQuest" data-card="success">投成功</button>' +
            '<button class="btn danger" data-act="avQuest" data-card="fail">投失败</button>' +
          '</div>' +
          '<p class="hint">只有结果会公开，不会暴露是谁出的失败牌</p>';
      }
    } else {
      body = '' +
        '<div class="panel center">' +
          '<div style="font-size:34px">⚔️</div>' +
          '<p style="font-size:14px">' + (me.hasQuestVoted || sent ? '任务牌已提交' : '等待上车玩家执行任务') + '</p>' +
          '<p style="font-size:12px;color:var(--muted)">车上：' + esc(av.teamNames.join('、')) + '</p>' +
        '</div>';
    }

    return '' +
      '<div class="screen">' +
        ctx.topbar('任务执行') +
        questTrack(av, esc) +
        '<div class="stage-head">' +
          '<h2>第 ' + (av.questIndex + 1) + ' 轮任务</h2>' +
          '<p>车上的人秘密出牌，只有任务成败会公开</p>' +
        '</div>' +
        body +
        '<div class="log">' + logRows(av.log, esc) + '</div>' +
      '</div>';
  }

  function viewAssassinate(ctx) {
    var S = ctx.S, ui = ctx.ui, esc = ctx.esc;
    var av = S.av;
    var me = S.me;

    if (!me.canAssassinate) {
      return '' +
        '<div class="screen">' +
          ctx.topbar('刺杀阶段') +
          questTrack(av, esc) +
          '<div class="spacer"></div>' +
          '<div class="panel center">' +
            '<div style="font-size:44px">🗡️</div>' +
            '<h2 style="font-size:20px">刺客正在选择目标</h2>' +
            '<p style="font-size:12.5px;color:var(--muted);line-height:1.8">好人已经完成 3 次任务<br>但刺客还有最后一次机会</p>' +
          '</div>' +
          '<div class="spacer"></div>' +
        '</div>';
    }

    var picked = ui.avTarget;
    var rows = S.players.map(function (p) {
      var cls = 'pcard selectable' + (picked === p.id ? ' sel' : '');
      return '' +
        '<button class="' + cls + '" data-act="avTarget" data-id="' + p.id + '">' +
          '<span class="num">' + p.id + '</span>' +
          '<span class="pname">' + esc(p.name) + (p.id === me.id ? '（你）' : '') + '</span>' +
        '</button>';
    }).join('');

    return '' +
      '<div class="screen">' +
        ctx.topbar('刺杀阶段') +
        questTrack(av, esc) +
        '<div class="stage-head">' +
          '<h2>🗡️ 选择刺杀目标</h2>' +
          '<p>刺中梅林，坏人直接获胜；刺错，好人获胜</p>' +
        '</div>' +
        '<div class="players">' + rows + '</div>' +
        '<div class="spacer"></div>' +
        '<button class="btn danger xl" data-act="avAssassinate" ' + (picked ? '' : 'disabled') + '>' +
          (picked ? '刺杀 ' + esc(nameOf(ctx, picked)) : '选择目标') +
        '</button>' +
      '</div>';
  }

  function viewResult(ctx) {
    var S = ctx.S, esc = ctx.esc;
    var res = S.av.result;
    var goodWin = res.winner === 'good';
    var reason = '';

    if (res.reason === 'assassin') {
      reason = '刺客刺中了梅林';
    } else if (res.reason === 'miss') {
      reason = '刺客没有刺中梅林';
    } else if (res.reason === 'quests') {
      reason = '坏人完成了 3 次破坏';
    } else if (res.reason === 'rejects') {
      reason = '同一任务连续 5 次流车';
    }

    var roster = S.players.map(function (p) {
      var r = ROLES[p.role] || { name: '?', icon: '❔', faction: 'good' };
      var delta = p.delta ? '+' + p.delta : '';
      return '' +
        '<div class="rrow">' +
          '<span class="num">' + p.id + ' 号</span>' +
          '<span class="icon">' + r.icon + '</span>' +
          '<span class="rname">' + esc(p.name) + '</span>' +
          '<span class="role">' + r.name + '</span>' +
          '<span class="delta' + (delta ? '' : ' zero') + '">' + (delta || '—') + '</span>' +
        '</div>';
    }).join('');

    return '' +
      '<div class="screen result">' +
        ctx.topbar('第 ' + S.game.round + ' 局结算') +
        '<div class="banner ' + (goodWin ? 'civ' : 'boss') + '">' +
          '<div class="b-icon">' + (goodWin ? '🌅' : '🕯️') + '</div>' +
          '<h2>' + (goodWin ? '好人胜利' : '坏人胜利') + '</h2>' +
          '<p>' + reason + '<br>' + (goodWin ? '好人阵营 +3 分' : '坏人阵营 +3 分') + '</p>' +
        '</div>' +
        '<div class="notice-box">我的累计积分：<b>' + ((ctx.ui.profile && ctx.ui.profile.total) || 0) + '</b> 分 · 保存在这台手机</div>' +
        '<div class="panel">' +
          '<div class="panel-head"><span>身份揭晓</span><span class="count">第 ' + S.game.round + ' 局</span></div>' +
          '<div class="roster">' + roster + '</div>' +
        '</div>' +
        '<div class="spacer"></div>' +
        (S.me.isHost
          ? '<button class="btn primary xl" data-act="nextRound">再来一局</button>'
          : '<div class="wait">等待房主开始下一局</div>') +
        '<div class="center"><button class="link" data-act="leave">离开房间</button></div>' +
      '</div>';
  }

  function action(ctx, act, el) {
    var ui = ctx.ui;
    var S = ctx.S;

    if (act === 'avShowRole') {
      ui.avRevealed = true;
      ctx.render();
      return;
    }
    if (act === 'avHideRole') {
      ui.avRevealed = false;
      ctx.render();
      return;
    }
    if (act === 'avReady') {
      ctx.net({ type: 'avReady' });
      return;
    }
    if (act === 'avPick') {
      var id = Number(el.dataset.id);
      var picks = ui.avTeamPick || [];
      var size = S.av.teamSize;
      var idx = picks.indexOf(id);
      if (idx >= 0) picks.splice(idx, 1);
      else if (picks.length < size) picks.push(id);
      ui.avTeamPick = picks;
      ctx.render();
      return;
    }
    if (act === 'avSubmitTeam') {
      var team = (ui.avTeamPick || []).slice();
      if (team.length !== S.av.teamSize) return;
      ui.avTeamPick = [];
      ctx.net({ type: 'avTeam', team: team });
      return;
    }
    if (act === 'avVote') {
      if (ui.avVoted) return;
      ui.avVoted = true;
      ctx.net({ type: 'avVote', approve: el.dataset.approve === '1' });
      ctx.render();
      return;
    }
    if (act === 'avQuest') {
      if (ui.avQuestSent) return;
      ui.avQuestSent = true;
      ctx.net({ type: 'avQuest', card: el.dataset.card });
      ctx.render();
      return;
    }
    if (act === 'avTarget') {
      ui.avTarget = Number(el.dataset.id);
      ctx.render();
      return;
    }
    if (act === 'avAssassinate') {
      if (!ui.avTarget) return;
      var target = ui.avTarget;
      ui.avTarget = null;
      ctx.net({ type: 'avAssassinate', targetId: target });
      ctx.render();
    }
  }

  window.AVALON = { view: view, action: action, ROLES: ROLES };
})();

