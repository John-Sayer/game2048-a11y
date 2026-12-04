/* =========================================================================
 * 2048 · 无障碍版
 * 微信小游戏原生框架 · 单文件 · Canvas 渲染 · 竖屏 · 触摸操作
 *
 * 无障碍设计要点（与实现在代码中的位置对应）：
 *   1. 方向判定按「主轴投影 + 24px 阈值」  → onUp()
 *   2. 动画期间锁输入但缓存最后一次滑动      → doMove() / settle()
 *   3. 命中区 54px、按钮间 10px 死区        → buildButtons() / hitButton()
 *   4. 数字为主编码 + 字号/明度双档 + 高对比 → drawTile() / TILE_COLORS
 *   5. 全通道音效（含无效操作） + 播报层     → blip() / announce()
 *
 * 说明：
 *   · 微信小游戏无系统 TTS，真正的语音播报需接第三方。本文件把播报收口在
 *     announce(text)，并留了 ttsSpeak 钩子，接入时只需给它赋值，见该函数注释。
 *   · 本文件同时兼容浏览器（直接打开 index.html 即可预览），平台差异全在
 *     initCanvas() / bindInput() / store 三处隔离。
 * ========================================================================= */

/* ------------------------------ 平台判定 ------------------------------ */
var isWX = typeof wx !== 'undefined' && typeof wx.createCanvas === 'function';

var canvas = null;
var ctx = null;

var SW = 375;        // 逻辑宽（CSS px）
var SH = 667;        // 逻辑高
var DPR = 2;
var TOP_SAFE = 20;
var BOTTOM_SAFE = 0;

/* ------------------------------ 常量 ------------------------------ */
var N = 4;                 // 4x4
var MOVE_MS = 95;          // 位移动画时长
var SPAWN_MS = 150;        // 出现 / 合并弹跳时长
var SWIPE_MIN = 24;        // 主轴最小有效位移（与「手感设计第 1 条」对应）
var BTN_H = 54;            // 按钮视觉高度 = 命中高度
var BTN_GAP = 10;          // 按钮间死区

var TILE_COLORS = {
  2:    ['#eee4da', '#776e65'],
  4:    ['#ede0c8', '#776e65'],
  8:    ['#f2b179', '#ffffff'],
  16:   ['#f59563', '#ffffff'],
  32:   ['#f67c5f', '#ffffff'],
  64:   ['#f65e3b', '#ffffff'],
  128:  ['#edcf72', '#ffffff'],
  256:  ['#edcc61', '#ffffff'],
  512:  ['#edc850', '#ffffff'],
  1024: ['#edc53f', '#ffffff'],
  2048: ['#edc22e', '#ffffff']
};
var TILE_COLORS_BIG = ['#3c3a32', '#ffffff'];

var THEME_LIGHT = {
  bg: '#faf8ef',
  board: '#bbada0',
  cell: 'rgba(238,228,218,0.35)',
  title: '#776e65',
  sub: '#9c8b7d',
  card: '#bbada0',
  cardTxt: '#ffffff',
  cardLbl: '#e6ddd4',
  status: 'rgba(187,173,160,0.16)',
  statusTxt: '#7c6a5c',
  panel: '#fffdf7',
  overlay: 'rgba(250,248,239,0.92)'
};

var THEME_HC = {
  bg: '#ffffff',
  board: '#ffffff',
  cell: '#f2f2f2',
  title: '#000000',
  sub: '#333333',
  card: '#ffffff',
  cardTxt: '#000000',
  cardLbl: '#333333',
  status: '#ffffff',
  statusTxt: '#000000',
  panel: '#ffffff',
  overlay: 'rgba(255,255,255,0.96)'
};

/* ------------------------------ 状态 ------------------------------ */
var grid = [];             // grid[r][c] = tile | null（只含存活块）
var tiles = [];            // 渲染用（含正在被吞并、尚未移除的块）
var nextId = 1;

var score = 0;
var best = 0;
var prevState = null;      // 撤销快照 { values, score }
var state = 'start';       // start | playing | over
var won = false;
var confirmRestart = false;
var pendingDir = null;     // 动画期间缓存的最后一次滑动

var anim = { active: false, t: 0, dur: MOVE_MS };

var soundOn = true;
var highContrast = false;

var announceText = '';
var announceUntil = 0;

var touch = null;

var layout = {
  pad: 16,
  topSafe: 28,
  headerY: 28,
  headerH: 88,
  boardX: 16,
  boardY: 200,
  boardSize: 343,
  statusY: 560,
  statusH: 42,
  btnY: 600,
  cellPad: 10,
  cellGap: 8,
  cell: 74,
  hitButtons: [],
  panelX: 24,
  panelY: 0,
  panelW: 327,
  panelH: 330
};

/* ------------------------------ 工具 ------------------------------ */
function easeOut(p) {
  var q = 1 - p;
  return 1 - q * q * q;
}

function roundRect(x, y, w, h, r) {
  r = Math.min(r, w / 2, h / 2);
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
}

function fitFont(text, maxW, maxSize, minSize, weight) {
  var w = weight || 'bold';
  var s = maxSize;
  for (; s > minSize; s--) {
    ctx.font = w + ' ' + s + 'px sans-serif';
    if (ctx.measureText(text).width <= maxW) break;
  }
  ctx.font = w + ' ' + Math.max(s, minSize) + 'px sans-serif';
}

function theme() {
  return highContrast ? THEME_HC : THEME_LIGHT;
}

/* ------------------------------ 存档 ------------------------------ */
var store = {
  get: function (k, d) {
    try {
      if (isWX) {
        var v = wx.getStorageSync(k);
        return (v === '' || v === null || v === undefined) ? d : v;
      }
      var s = window.localStorage.getItem(k);
      return s === null ? d : JSON.parse(s);
    } catch (e) {
      return d;
    }
  },
  set: function (k, v) {
    try {
      if (isWX) wx.setStorageSync(k, v);
      else window.localStorage.setItem(k, JSON.stringify(v));
    } catch (e) { /* 存储失败不影响游戏 */ }
  }
};

/* ------------------------------ 音频 ------------------------------ */
var ac = null;

function getAudio() {
  if (ac) return ac;
  try {
    if (isWX && typeof wx.createWebAudioContext === 'function') {
      ac = wx.createWebAudioContext();
    } else if (typeof AudioContext !== 'undefined') {
      ac = new AudioContext();
    } else if (typeof webkitAudioContext !== 'undefined') {
      ac = new webkitAudioContext();
    }
  } catch (e) {
    ac = null;
  }
  return ac;
}

function resumeAudio() {
  var a = getAudio();
  if (!a) return;
  try {
    if (a.state === 'suspended' && typeof a.resume === 'function') a.resume();
  } catch (e) { /* 忽略 */ }
}

/**
 * 合成一个短音。全部走振荡器，不依赖任何音频资源文件。
 * 任何异常都静默吞掉——声音挂了也不能影响操作。
 */
function blip(freq, dur, type, vol) {
  if (!soundOn) return;
  var a = getAudio();
  if (!a) return;
  try {
    var osc = a.createOscillator();
    var gain = a.createGain();
    osc.type = type || 'sine';
    try { osc.frequency.value = freq; } catch (e) { osc.frequency.setValueAtTime(freq, a.currentTime); }
    var t0 = a.currentTime;
    var peak = (vol === undefined) ? 0.14 : vol;
    gain.gain.setValueAtTime(0.0001, t0);
    gain.gain.linearRampToValueAtTime(peak, t0 + 0.012);
    gain.gain.exponentialRampToValueAtTime(0.0001, t0 + Math.max(dur, 0.03));
    osc.connect(gain);
    gain.connect(a.destination);
    osc.start(t0);
    osc.stop(t0 + Math.max(dur, 0.03) + 0.02);
  } catch (e) { /* 忽略 */ }
}

function dirFreq(dir) {
  if (dir === 'left') return 440;
  if (dir === 'right') return 587;
  if (dir === 'up') return 523;
  return 494; // down
}

/* ------------------------------ 播报层 ------------------------------ */
/**
 * 接入真实语音（TTS / 预录音频）时，给 ttsSpeak 赋值即可，其余代码不用动：
 *     ttsSpeak = function (text) { /* 调第三方 TTS *\/ };
 * 微信小游戏没有系统 TTS，所以默认只做「大字状态条 + 音效」，
 * 信息不会丢，只是没有声道。
 */
var ttsSpeak = null;

function announce(text, ms) {
  announceText = text;
  announceUntil = Date.now() + (ms || 1800);
  if (typeof ttsSpeak === 'function') {
    try { ttsSpeak(text); } catch (e) { /* 忽略 */ }
  }
}

function statusText() {
  if (announceText && Date.now() < announceUntil) return announceText;
  if (state === 'playing') {
    return prevState ? '滑动合并相同数字 · 走错了可以撤销，不扣分' : '滑动合并相同数字';
  }
  return '';
}

/* ------------------------------ 画布初始化 ------------------------------ */
function systemInfo() {
  if (isWX) {
    try {
      if (typeof wx.getWindowInfo === 'function') return wx.getWindowInfo();
    } catch (e) { /* 回退 */ }
    return wx.getSystemInfoSync();
  }
  return null;
}

function applySize() {
  canvas.width = Math.round(SW * DPR);
  canvas.height = Math.round(SH * DPR);
  if (!isWX && canvas.style) {
    canvas.style.width = SW + 'px';
    canvas.style.height = SH + 'px';
  }
  try {
    ctx.setTransform(DPR, 0, 0, DPR, 0, 0);
  } catch (e) {
    try { ctx.scale(DPR, DPR); } catch (e2) { /* 忽略 */ }
  }
}

function initCanvas() {
  if (isWX) {
    canvas = wx.createCanvas();
    var info = systemInfo() || {};
    SW = info.screenWidth || 375;
    SH = info.screenHeight || 667;
    DPR = Math.min(info.pixelRatio || 2, 3);
    var sa = info.safeArea;
    if (sa && typeof sa.top === 'number') {
      TOP_SAFE = sa.top;
      BOTTOM_SAFE = Math.max(0, SH - sa.bottom);
    } else {
      TOP_SAFE = 24;
      BOTTOM_SAFE = 0;
    }
  } else {
    canvas = document.getElementById('game');
    SW = window.innerWidth;
    SH = window.innerHeight;
    DPR = Math.min(window.devicePixelRatio || 1, 3);
    TOP_SAFE = 8;
    BOTTOM_SAFE = 0;
  }

  ctx = canvas.getContext('2d');
  applySize();
  computeLayout();

  if (!isWX) {
    window.addEventListener('resize', function () {
      SW = window.innerWidth;
      SH = window.innerHeight;
      DPR = Math.min(window.devicePixelRatio || 1, 3);
      applySize();
      computeLayout();
    });
  }
}

/* ------------------------------ 布局 ------------------------------ */
function computeLayout() {
  var pad = 16;
  var topSafe = TOP_SAFE + 8;
  var headerH = 88;
  var bottomPad = BOTTOM_SAFE + 14;
  var statusH = 42;

  var btnY = SH - bottomPad - BTN_H;
  var regionTop = topSafe + headerH;
  var regionBottom = btnY - 14;

  var maxBoardW = SW - pad * 2;
  var maxBoardH = regionBottom - regionTop - statusH - 14;
  var boardSize = Math.max(160, Math.min(maxBoardW, maxBoardH));

  var blockH = boardSize + 14 + statusH;
  var boardY = regionTop + Math.max(0, (regionBottom - regionTop - blockH) * 0.42);

  var cellPad = boardSize * 0.028;
  var cellGap = boardSize * 0.024;
  var cell = (boardSize - cellPad * 2 - cellGap * 3) / N;

  layout.pad = pad;
  layout.topSafe = topSafe;
  layout.headerY = topSafe;
  layout.headerH = headerH;
  layout.boardX = (SW - boardSize) / 2;
  layout.boardY = boardY;
  layout.boardSize = boardSize;
  layout.statusY = boardY + boardSize + 14;
  layout.statusH = statusH;
  layout.btnY = btnY;
  layout.cellPad = cellPad;
  layout.cellGap = cellGap;
  layout.cell = cell;
}

/* ------------------------------ 游戏逻辑 ------------------------------ */
function makeTile(r, c, value) {
  return {
    id: nextId++,
    value: value,
    prevValue: value,
    r: r,
    c: c,
    fromR: r,
    fromC: c,
    age: 9999,       // 远大于 SPAWN_MS，表示「不需要出现动画」
    pop: false,
    dying: false
  };
}

function emptyGrid() {
  var g = [];
  for (var r = 0; r < N; r++) {
    var row = [];
    for (var c = 0; c < N; c++) row.push(null);
    g.push(row);
  }
  return g;
}

function gridValues() {
  var out = [];
  for (var r = 0; r < N; r++) {
    var row = [];
    for (var c = 0; c < N; c++) row.push(grid[r][c] ? grid[r][c].value : 0);
    out.push(row);
  }
  return out;
}

function applyValues(values, sc) {
  grid = emptyGrid();
  tiles = [];
  for (var r = 0; r < N; r++) {
    for (var c = 0; c < N; c++) {
      var v = values[r][c];
      if (v) {
        var t = makeTile(r, c, v);
        grid[r][c] = t;
        tiles.push(t);
      }
    }
  }
  score = sc;
  if (score > best) {
    best = score;
    store.set('a2048_best', best);
  }
}

function spawn() {
  var empty = [];
  for (var r = 0; r < N; r++) {
    for (var c = 0; c < N; c++) {
      if (!grid[r][c]) empty.push([r, c]);
    }
  }
  if (!empty.length) return null;
  var pick = empty[Math.floor(Math.random() * empty.length)];
  var t = makeTile(pick[0], pick[1], Math.random() < 0.9 ? 2 : 4);
  t.age = 0;
  grid[pick[0]][pick[1]] = t;
  tiles.push(t);
  return t;
}

function canMove() {
  for (var r = 0; r < N; r++) {
    for (var c = 0; c < N; c++) {
      var t = grid[r][c];
      if (!t) return true;
      if (c + 1 < N && grid[r][c + 1] && grid[r][c + 1].value === t.value) return true;
      if (r + 1 < N && grid[r + 1][c] && grid[r + 1][c].value === t.value) return true;
    }
  }
  return false;
}

/**
 * 返回该方向上第 k 条线的坐标，顺序为「从目标端到远端」。
 * 左移取 [k,0]→[k,3]；右移取 [k,3]→[k,0]；上移取下→上；下移取上→下。
 * 这样四种方向可以共用同一套「向索引 0 压缩」的逻辑。
 */
function lineCoords(dir, k) {
  var out = [];
  for (var i = 0; i < N; i++) {
    if (dir === 'left') out.push([k, i]);
    else if (dir === 'right') out.push([k, N - 1 - i]);
    else if (dir === 'up') out.push([i, k]);
    else out.push([N - 1 - i, k]);
  }
  return out;
}

function doMove(dir) {
  if (state !== 'playing' || confirmRestart) return;
  // 动画进行中：不丢输入，只缓存最后一次（手感设计第 2 条）
  if (anim.active) {
    pendingDir = dir;
    return;
  }

  var before = gridValues();
  var scoreBefore = score;
  var moved = false;
  var gained = 0;
  var maxMerged = 0;

  for (var k = 0; k < N; k++) {
    var coords = lineCoords(dir, k);
    var line = [];
    var i, c0, r0;

    for (i = 0; i < N; i++) {
      r0 = coords[i][0];
      c0 = coords[i][1];
      if (grid[r0][c0]) {
        line.push(grid[r0][c0]);
        grid[r0][c0] = null;
      }
    }

    var w = 0;
    i = 0;
    while (i < line.length) {
      var t = line[i];
      var tr = coords[w][0];
      var tc = coords[w][1];

      if (i + 1 < line.length && line[i + 1].value === t.value) {
        // 合并：t 滑到目标并翻倍，t2 滑到同一格后消失
        var t2 = line[i + 1];

        if (t.r !== tr || t.c !== tc) moved = true;
        t.fromR = t.r; t.fromC = t.c;
        t.r = tr; t.c = tc;
        t.prevValue = t.value;
        t.value *= 2;
        t.pop = true;
        t.dying = false;
        t.age = -MOVE_MS;         // 让弹跳在位移动画结束后才开始
        if (t.value > maxMerged) maxMerged = t.value;

        t2.fromR = t2.r; t2.fromC = t2.c;
        t2.r = tr; t2.c = tc;
        t2.prevValue = t2.value;
        t2.pop = false;
        t2.dying = true;          // 到达后由 settle() 移除
        t2.age = 9999;

        grid[tr][tc] = t;
        gained += t.value;
        moved = true;
        w++;
        i += 2;
      } else {
        if (t.r !== tr || t.c !== tc) moved = true;
        t.fromR = t.r; t.fromC = t.c;
        t.r = tr; t.c = tc;
        t.prevValue = t.value;
        t.pop = false;
        t.dying = false;
        grid[tr][tc] = t;
        w++;
        i++;
      }
    }
  }

  if (!moved) {
    // 无副作用：每条线都回到原位、值未变。
    // 但要注意「满盘且无相邻相同」的情况——此时任何方向都会走到这里，
    // settle() 永远不会被触发，所以结束判定必须在这个出口也覆盖一次。
    if (!canMove()) {
      gameOver();
      return;
    }
    // 给一个明确的「这步没反应」信号，避免静默
    blip(116, 0.09, 'square', 0.07);
    announce('这个方向动不了，换个方向试试', 1500);
    return;
  }

  prevState = { values: before, score: scoreBefore };
  score += gained;
  if (score > best) {
    best = score;
    store.set('a2048_best', best);
  }

  blip(dirFreq(dir), 0.055, 'sine', 0.10);
  if (gained > 0) {
    var f = Math.min(1400, 280 + Math.log(maxMerged) / Math.LN2 * 92);
    setTimeout(function () { blip(f, 0.15, 'triangle', 0.13); }, 70);
  }

  anim.active = true;
  anim.t = 0;
  anim.dur = MOVE_MS;

  if (maxMerged >= 2048 && !won) {
    won = true;
    announce('达成 2048！可以继续挑战更大的数字', 3200);
  } else if (gained > 0) {
    announce('合并 +' + gained + '，得分 ' + score, 1500);
  }
}

function settle() {
  // 移除被吞并的块
  for (var i = tiles.length - 1; i >= 0; i--) {
    if (tiles[i].dying) tiles.splice(i, 1);
  }

  spawn();

  if (pendingDir) {
    var d = pendingDir;
    pendingDir = null;
    doMove(d);
    if (!anim.active && !canMove()) gameOver();
    return;
  }

  if (!canMove()) gameOver();
}

function gameOver() {
  state = 'over';
  pendingDir = null;
  blip(330, 0.16, 'sine', 0.15);
  setTimeout(function () { blip(262, 0.2, 'sine', 0.15); }, 130);
  setTimeout(function () { blip(196, 0.34, 'sine', 0.15); }, 280);
  announce('没有可走的步了，本局得分 ' + score, 5000);
}

function newGame() {
  confirmRestart = false;
  state = 'playing';
  prevState = null;
  pendingDir = null;
  anim.active = false;
  anim.t = 0;
  won = false;
  score = 0;
  grid = emptyGrid();
  tiles = [];
  spawn();
  spawn();
  blip(523, 0.07, 'sine', 0.11);
  setTimeout(function () { blip(784, 0.11, 'sine', 0.11); }, 90);
  announce('新的一局，滑动合并相同数字', 2000);
}

function undo() {
  if (anim.active) {
    blip(140, 0.07, 'square', 0.07);
    announce('动画还没停，稍等一下', 1000);
    return;
  }
  if (!prevState) {
    blip(140, 0.07, 'square', 0.07);
    announce('已经是第一步，没有可撤销的', 1800);
    return;
  }
  var snap = prevState;
  prevState = null;
  applyValues(snap.values, snap.score);
  state = 'playing';
  blip(660, 0.09, 'sine', 0.13);
  announce('已撤销，不扣分', 1600);
}

function toggleSound() {
  soundOn = !soundOn;
  store.set('a2048_sound', soundOn);
  if (soundOn) {
    resumeAudio();
    blip(700, 0.08, 'sine', 0.13);
    announce('声音已打开', 1200);
  } else {
    announce('声音已关闭，画面上的数字和状态条仍然完整', 2000);
  }
}

function toggleContrast() {
  highContrast = !highContrast;
  store.set('a2048_hc', highContrast);
  blip(highContrast ? 640 : 480, 0.08, 'sine', 0.12);
  announce(highContrast ? '高对比模式已打开：黑底白字，全描边' : '高对比模式已关闭', 1800);
}

/* ------------------------------ 绘制 ------------------------------ */
function drawScoreCard(x, y, w, h, label, value) {
  var T = theme();
  ctx.fillStyle = T.card;
  roundRect(x, y, w, h, 9);
  ctx.fill();
  if (highContrast) {
    ctx.strokeStyle = '#000000';
    ctx.lineWidth = 2;
    ctx.stroke();
  }

  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillStyle = T.cardLbl;
  ctx.font = 'bold 11px sans-serif';
  ctx.fillText(label, x + w / 2, y + 15);

  var vs = String(value);
  var fs = vs.length >= 5 ? 15 : (vs.length === 4 ? 18 : 22);
  ctx.fillStyle = T.cardTxt;
  ctx.font = 'bold ' + fs + 'px sans-serif';
  ctx.fillText(vs, x + w / 2, y + h - 18);
}

function drawHeader() {
  var T = theme();
  var y = layout.headerY;
  var pad = layout.pad;

  ctx.textAlign = 'left';
  ctx.textBaseline = 'middle';
  ctx.fillStyle = T.title;
  ctx.font = 'bold 36px sans-serif';
  ctx.fillText('2048', pad, y + 32);

  ctx.fillStyle = T.sub;
  ctx.font = 'bold 11px sans-serif';
  ctx.fillText('无障碍版 · 可撤销', pad, y + 58);

  var cw = 82, ch = 52, gp = 8;
  var x2 = SW - pad - cw;
  var x1 = x2 - cw - gp;
  drawScoreCard(x1, y + 12, cw, ch, '得分', score);
  drawScoreCard(x2, y + 12, cw, ch, '最高', best);
}

function drawTile(t, p) {
  var L = layout;
  var fr = t.fromR;
  var fc = t.fromC;
  var rr = fr + (t.r - fr) * p;
  var cc = fc + (t.c - fc) * p;

  var bx = L.boardX + L.cellPad + cc * (L.cell + L.cellGap);
  var by = L.boardY + L.cellPad + rr * (L.cell + L.cellGap);

  var sc = 1;
  if (t.age < SPAWN_MS) {
    var pr = Math.max(0, t.age) / SPAWN_MS;
    if (pr < 1) {
      sc = t.pop ? 1 + 0.16 * Math.sin(pr * Math.PI) : 0.3 + 0.7 * easeOut(pr);
    }
  }

  // 位移进行中显示旧值，落位后显示合并后的新值
  var v = (anim.active && p < 1) ? t.prevValue : t.value;

  var s = L.cell * sc;
  var x = bx + (L.cell - s) / 2;
  var y = by + (L.cell - s) / 2;

  var bg, fg;
  if (highContrast) {
    if (v <= 4) { bg = '#ffffff'; fg = '#000000'; }
    else if (v <= 16) { bg = '#d0d0d0'; fg = '#000000'; }
    else if (v <= 64) { bg = '#7a7a7a'; fg = '#ffffff'; }
    else if (v <= 256) { bg = '#3a3a3a'; fg = '#ffffff'; }
    else { bg = '#000000'; fg = '#ffffff'; }
  } else {
    var pair = TILE_COLORS[v] || TILE_COLORS_BIG;
    bg = pair[0];
    fg = pair[1];
  }

  ctx.fillStyle = bg;
  roundRect(x, y, s, s, Math.min(10, s * 0.13));
  ctx.fill();
  if (highContrast) {
    ctx.strokeStyle = '#000000';
    ctx.lineWidth = 1.5;
    ctx.stroke();
  }

  var digits = String(v).length;
  var fs = s * (digits <= 2 ? 0.46 : digits === 3 ? 0.365 : digits === 4 ? 0.285 : 0.225);
  ctx.fillStyle = fg;
  ctx.font = 'bold ' + fs.toFixed(1) + 'px sans-serif';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(String(v), x + s / 2, y + s / 2 + fs * 0.04);
}

function drawBoard() {
  var T = theme();
  var L = layout;

  ctx.fillStyle = T.board;
  roundRect(L.boardX, L.boardY, L.boardSize, L.boardSize, 14);
  ctx.fill();
  if (highContrast) {
    ctx.strokeStyle = '#000000';
    ctx.lineWidth = 2.5;
    ctx.stroke();
  }

  // 空格
  for (var r = 0; r < N; r++) {
    for (var c = 0; c < N; c++) {
      var x = L.boardX + L.cellPad + c * (L.cell + L.cellGap);
      var y = L.boardY + L.cellPad + r * (L.cell + L.cellGap);
      ctx.fillStyle = T.cell;
      roundRect(x, y, L.cell, L.cell, Math.min(10, L.cell * 0.13));
      ctx.fill();
    }
  }

  var p = anim.active ? easeOut(Math.min(1, anim.t / anim.dur)) : 1;

  // 被吞并的块先画，存活块覆盖在上
  var order = tiles.slice().sort(function (a, b) {
    return (a.dying ? 0 : 1) - (b.dying ? 0 : 1);
  });
  for (var i = 0; i < order.length; i++) {
    drawTile(order[i], p);
  }
}

function drawStatus() {
  var T = theme();
  var y = layout.statusY;
  var h = layout.statusH;
  var pad = 16;

  ctx.fillStyle = T.status;
  roundRect(pad, y, SW - pad * 2, h, 11);
  ctx.fill();
  if (highContrast) {
    ctx.strokeStyle = '#000000';
    ctx.lineWidth = 1.5;
    ctx.stroke();
  }

  var text = statusText();
  if (!text) return;

  ctx.fillStyle = T.statusTxt;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  fitFont(text, SW - pad * 2 - 24, 13.5, 9, 'bold');
  ctx.fillText(text, SW / 2, y + h / 2 + 0.5);
}

function drawPanel(x, y, w, h) {
  var T = theme();
  try {
    ctx.shadowColor = 'rgba(0,0,0,0.12)';
    ctx.shadowBlur = 20;
  } catch (e) { /* 忽略 */ }
  ctx.fillStyle = T.panel;
  roundRect(x, y, w, h, 18);
  ctx.fill();
  try {
    ctx.shadowColor = 'rgba(0,0,0,0)';
    ctx.shadowBlur = 0;
  } catch (e) { /* 忽略 */ }
  if (highContrast) {
    ctx.strokeStyle = '#000000';
    ctx.lineWidth = 2.5;
    ctx.stroke();
  }
}

function drawStart() {
  var T = theme();
  var cx = SW / 2;
  var top = TOP_SAFE + 8;

  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';

  var ts = Math.min(SW * 0.24, 88);
  ctx.fillStyle = T.title;
  ctx.font = 'bold ' + ts.toFixed(0) + 'px sans-serif';
  var titleY = top + ts * 0.62;
  ctx.fillText('2048', cx, titleY);

  var subY = titleY + ts * 0.74;
  ctx.fillStyle = T.sub;
  ctx.font = 'bold 15px sans-serif';
  ctx.fillText('数字合并 · 无障碍版', cx, subY);

  var lines = [
    '滑动屏幕，把相同数字合并',
    '没有倒计时，想多久都行',
    '数字本身就是信息，不靠颜色区分',
    '每次滑动都有声音告诉你结果',
    '走错了可以撤销，不扣分'
  ];

  var listTop = subY + 52;
  var btnTopGuess = SH - BOTTOM_SAFE - 30 - BTN_H * 2 - 10;
  var lineH = 30;
  var listH = lines.length * lineH;
  var slack = Math.max(0, btnTopGuess - listTop - listH - 24);
  var y = listTop + slack * 0.34;

  for (var i = 0; i < lines.length; i++) {
    var ln = lines[i];
    ctx.font = 'bold 13.5px sans-serif';
    var tw = ctx.measureText(ln).width;

    ctx.beginPath();
    ctx.arc(cx - tw / 2 - 13, y, 3.2, 0, Math.PI * 2);
    ctx.fillStyle = highContrast ? '#000000' : '#c9b8a6';
    ctx.fill();

    ctx.fillStyle = T.title;
    ctx.font = 'bold 13.5px sans-serif';
    ctx.fillText(ln, cx, y);
    y += lineH;
  }
}

function drawOverPanel() {
  var T = theme();
  ctx.fillStyle = T.overlay;
  ctx.fillRect(0, 0, SW, SH);

  var w = SW - 56;
  var h = 330;
  var x = 28;
  var y = (SH - h) / 2;
  if (y < TOP_SAFE + 20) y = TOP_SAFE + 20;

  drawPanel(x, y, w, h);
  layout.panelX = x;
  layout.panelY = y;
  layout.panelW = w;
  layout.panelH = h;

  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';

  ctx.fillStyle = T.title;
  ctx.font = 'bold 21px sans-serif';
  ctx.fillText('没有可走的步了', SW / 2, y + 42);

  ctx.fillStyle = T.title;
  ctx.font = 'bold 44px sans-serif';
  ctx.fillText(String(score), SW / 2, y + 104);

  ctx.fillStyle = T.sub;
  ctx.font = 'bold 13px sans-serif';
  ctx.fillText('本局得分', SW / 2, y + 138);
  ctx.fillText('最高分 ' + best, SW / 2, y + 160);
}

function drawConfirmPanel() {
  var T = theme();
  ctx.fillStyle = T.overlay;
  ctx.fillRect(0, 0, SW, SH);

  var w = SW - 56;
  var h = 210;
  var x = 28;
  var y = (SH - h) / 2 - 20;

  drawPanel(x, y, w, h);

  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillStyle = T.title;
  ctx.font = 'bold 20px sans-serif';
  ctx.fillText('重开这一局？', SW / 2, y + 58);

  ctx.fillStyle = T.sub;
  ctx.font = 'bold 13px sans-serif';
  ctx.fillText('当前进度会清空，最高分保留', SW / 2, y + 92);
}

function buildButtons() {
  var out = [];
  var side = 16;
  var gap = BTN_GAP;

  if (confirmRestart) {
    var cw = (SW - side * 2 - gap) / 2;
    var ch = 54;
    var cy = SH / 2 + 34;
    out.push({
      id: 'cancel', label: '继续玩', x: side, y: cy, w: cw, h: ch, kind: 'normal', on: true,
      act: function () { confirmRestart = false; blip(700, 0.05, 'sine', 0.1); }
    });
    out.push({
      id: 'sure', label: '确定重开', x: side + cw + gap, y: cy, w: cw, h: ch, kind: 'danger', on: true,
      act: function () { confirmRestart = false; newGame(); }
    });
    return out;
  }

  if (state === 'over') {
    var bw = SW - 56 - 48;
    var bh = 56;
    var bx = (SW - bw) / 2;
    var by1 = layout.panelY + layout.panelH - 142;
    var by2 = by1 + bh + 10;
    out.push({
      id: 'again', label: '再来一局', x: bx, y: by1, w: bw, h: bh, kind: 'primary', on: true,
      act: newGame
    });
    if (prevState) {
      out.push({
        id: 'undo-over', label: '撤销一步，接着玩', x: bx, y: by2, w: bw, h: bh, kind: 'normal', on: true,
        act: undo
      });
    } else {
      out.push({
        id: 'hc-over', label: highContrast ? '关闭高对比' : '打开高对比', x: bx, y: by2, w: bw, h: bh, kind: 'normal', on: true,
        act: toggleContrast
      });
    }
    return out;
  }

  if (state === 'start') {
    var sw = SW - 48 - 16;
    var sh = 58;
    var sx = (SW - sw) / 2;
    var sy2 = SH - BOTTOM_SAFE - 30 - sh;
    var sy1 = sy2 - sh - gap;
    out.push({
      id: 'hc-start', label: highContrast ? '关闭高对比模式' : '打开高对比模式', x: sx, y: sy1, w: sw, h: sh, kind: 'normal', on: true,
      act: toggleContrast
    });
    out.push({
      id: 'play', label: '开始游戏', x: sx, y: sy2, w: sw, h: sh, kind: 'primary', on: true,
      act: newGame
    });
    return out;
  }

  // playing
  var bw2 = (SW - side * 2 - gap * 3) / 4;
  var bh2 = BTN_H;
  var by = layout.btnY;
  var defs = [
    { id: 'undo', label: '撤销', on: !!prevState, act: undo },
    { id: 'restart', label: '重开', on: true, act: function () { confirmRestart = true; blip(600, 0.06, 'sine', 0.1); } },
    { id: 'sound', label: soundOn ? '声音 开' : '声音 关', on: soundOn, act: toggleSound },
    { id: 'contrast', label: highContrast ? '对比 开' : '对比 关', on: highContrast, act: toggleContrast }
  ];
  for (var i = 0; i < 4; i++) {
    var d = defs[i];
    out.push({
      id: d.id, label: d.label, x: side + i * (bw2 + gap), y: by, w: bw2, h: bh2,
      kind: 'toggle', on: d.on, act: d.act
    });
  }
  return out;
}

function drawButton(b) {
  var bg, fg, border = null;

  if (b.kind === 'primary') {
    bg = highContrast ? '#000000' : '#f2b179';
    fg = highContrast ? '#ffffff' : '#5d3a14';
  } else if (b.kind === 'danger') {
    bg = highContrast ? '#000000' : '#dd6b52';
    fg = '#ffffff';
  } else if (b.on) {
    bg = highContrast ? '#000000' : '#8f7a66';
    fg = '#ffffff';
  } else {
    bg = highContrast ? '#ffffff' : '#e6ded4';
    fg = highContrast ? '#000000' : '#9c8b7d';
    if (highContrast) border = '#000000';
  }

  ctx.fillStyle = bg;
  roundRect(b.x, b.y, b.w, b.h, 13);
  ctx.fill();
  if (border) {
    ctx.strokeStyle = border;
    ctx.lineWidth = 2;
    ctx.stroke();
  }

  ctx.fillStyle = fg;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  fitFont(b.label, b.w - 14, 15, 9, 'bold');
  ctx.fillText(b.label, b.x + b.w / 2, b.y + b.h / 2 + 0.5);
}

function drawButtons() {
  var list = buildButtons();
  layout.hitButtons = list;
  for (var i = 0; i < list.length; i++) drawButton(list[i]);
}

/* ------------------------------ 渲染主函数 ------------------------------ */
function render() {
  var T = theme();
  ctx.fillStyle = T.bg;
  ctx.fillRect(0, 0, SW, SH);

  if (state === 'start') {
    drawStart();
  } else {
    drawHeader();
    drawBoard();
    drawStatus();
  }

  if (state === 'over') drawOverPanel();
  if (confirmRestart) drawConfirmPanel();

  drawButtons();
}

/* ------------------------------ 输入 ------------------------------ */
function hitButton(x, y) {
  var list = layout.hitButtons;
  if (!list || !list.length) return null;
  for (var i = list.length - 1; i >= 0; i--) {
    var b = list[i];
    // 命中区：横向不加宽（按钮之间已有 10px 死区），纵向上下各扩 8px
    if (x >= b.x && x <= b.x + b.w && y >= b.y - 8 && y <= b.y + b.h + 8) return b;
  }
  return null;
}

function onDown(x, y) {
  resumeAudio();
  var b = hitButton(x, y);
  touch = { x0: x, y0: y, btn: b };
}

function onMove() {
  // 滑动判定不再依赖移动过程，全部在抬手时按最终位移计算，
  // 这样手指抖动、回转都不会造成误判。
}

function onUp(x, y) {
  if (!touch) return;
  var t = touch;
  touch = null;

  if (t.btn) {
    var b = hitButton(x, y);
    if (b && b.id === t.btn.id) t.btn.act();
    return;
  }

  if (state !== 'playing' || confirmRestart) return;

  var dx = x - t.x0;
  var dy = y - t.y0;
  var adx = Math.abs(dx);
  var ady = Math.abs(dy);
  var mv = adx > ady ? adx : ady;

  // 主轴位移不足：不触发移动，但给一个很轻的提示音，避免「死寂」
  if (mv < SWIPE_MIN) {
    if (mv > 10) blip(120, 0.05, 'sine', 0.05);
    return;
  }

  var dir;
  if (adx > ady) dir = dx > 0 ? 'right' : 'left';
  else dir = dy > 0 ? 'down' : 'up';

  doMove(dir);
}

function bindInput() {
  if (isWX) {
    wx.onTouchStart(function (e) {
      var t = e.touches && e.touches[0];
      if (t) onDown(t.clientX, t.clientY);
    });
    wx.onTouchMove(function (e) {
      var t = e.touches && e.touches[0];
      if (t) onMove(t.clientX, t.clientY);
    });
    wx.onTouchEnd(function (e) {
      var t = e.changedTouches && e.changedTouches[0];
      if (t) onUp(t.clientX, t.clientY);
    });
    wx.onTouchCancel(function () { touch = null; });
    return;
  }

  canvas.addEventListener('mousedown', function (e) {
    onDown(e.clientX, e.clientY);
  });
  window.addEventListener('mousemove', function (e) {
    onMove(e.clientX, e.clientY);
  });
  window.addEventListener('mouseup', function (e) {
    onUp(e.clientX, e.clientY);
  });

  canvas.addEventListener('touchstart', function (e) {
    var t = e.changedTouches[0];
    if (t) onDown(t.clientX, t.clientY);
    e.preventDefault();
  }, { passive: false });
  canvas.addEventListener('touchmove', function (e) {
    var t = e.changedTouches[0];
    if (t) onMove(t.clientX, t.clientY);
    e.preventDefault();
  }, { passive: false });
  canvas.addEventListener('touchend', function (e) {
    var t = e.changedTouches[0];
    if (t) onUp(t.clientX, t.clientY);
    e.preventDefault();
  }, { passive: false });
}

/* ------------------------------ 主循环 ------------------------------ */
function update(dt) {
  if (anim.active) {
    anim.t += dt;
    if (anim.t >= anim.dur) {
      anim.t = anim.dur;
      anim.active = false;
      settle();
    }
  }

  for (var i = 0; i < tiles.length; i++) {
    var t = tiles[i];
    if (t.age < SPAWN_MS + 100) t.age += dt;
  }
}

var lastTime = 0;

function loop(ts) {
  var now = (typeof ts === 'number') ? ts : Date.now();
  var dt = lastTime ? now - lastTime : 16;
  if (dt < 0) dt = 16;
  if (dt > 64) dt = 64;
  lastTime = now;

  update(dt);
  render();

  if (typeof requestAnimationFrame === 'function') requestAnimationFrame(loop);
  else setTimeout(function () { loop(Date.now()); }, 16);
}

/* ------------------------------ 启动 ------------------------------ */
function boot() {
  initCanvas();

  var savedBest = store.get('a2048_best', 0);
  best = typeof savedBest === 'number' ? savedBest : 0;

  var savedSound = store.get('a2048_sound', true);
  soundOn = savedSound === true || savedSound === 'true' || savedSound === 1;

  var savedHC = store.get('a2048_hc', false);
  highContrast = savedHC === true || savedHC === 'true' || savedHC === 1;

  grid = emptyGrid();
  bindInput();
  computeLayout();

  // 开场不播放音效（多数平台要求首次交互后才能出声），进入游戏时再响
  if (typeof requestAnimationFrame === 'function') requestAnimationFrame(loop);
  else setTimeout(function () { loop(Date.now()); }, 16);
}

boot();
