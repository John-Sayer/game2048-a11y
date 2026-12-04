/**
 * 无头逻辑测试：在 Node 里 mock 掉 canvas / document / window，
 * 直接驱动 game.js 的移动、合并、撤销、结束判定。
 * 只测规则，不测渲染。
 */
const fs = require('fs');
const vm = require('vm');

const src = fs.readFileSync(__dirname + '/game.js', 'utf8');

// ---- canvas 2d context 桩 ----
const ctxStub = new Proxy({}, {
  get(t, k) {
    if (k in t) return t[k];
    if (k === 'measureText') return () => ({ width: 10 });
    if (k === 'canvas') return canvasStub;
    return () => {};
  },
  set(t, k, v) { t[k] = v; return true; }
});

const canvasStub = {
  width: 375,
  height: 667,
  style: {},
  getContext: () => ctxStub,
  addEventListener: () => {}
};

const storage = {};
const sandbox = {
  console,
  setTimeout: (fn) => 0,      // 不执行音效回调，避免干扰
  clearTimeout: () => {},
  requestAnimationFrame: () => 0,  // 不跑主循环
  document: { getElementById: () => canvasStub },
  window: {
    innerWidth: 390,
    innerHeight: 844,
    devicePixelRatio: 3,
    addEventListener: () => {},
    localStorage: {
      getItem: (k) => (k in storage ? storage[k] : null),
      setItem: (k, v) => { storage[k] = v; }
    }
  }
};
sandbox.Math = Math;
sandbox.Date = Date;
sandbox.JSON = JSON;

vm.createContext(sandbox);
vm.runInContext(src, sandbox, { filename: 'game.js' });

// ---- 测试脚手架 ----
vm.runInContext(`
var _realSpawn = spawn;
spawn = function () { return null; };   // 关掉随机生成，便于断言

function setGrid(rows) {
  grid = emptyGrid();
  tiles = [];
  score = 0;
  prevState = null;
  pendingDir = null;
  anim.active = false;
  anim.t = 0;
  state = 'playing';
  for (var r = 0; r < 4; r++) {
    for (var c = 0; c < 4; c++) {
      var v = rows[r] ? rows[r][c] : 0;
      if (v) {
        var t = makeTile(r, c, v);
        grid[r][c] = t;
        tiles.push(t);
      }
    }
  }
}

function snapshotGrid() {
  var out = [];
  for (var r = 0; r < 4; r++) {
    var row = [];
    for (var c = 0; c < 4; c++) row.push(grid[r][c] ? grid[r][c].value : 0);
    out.push(row);
  }
  return out;
}

function step(dir) {
  doMove(dir);
  update(200);   // 一次性把位移动画推完，触发 settle()
}
`, sandbox);

let fail = 0;
function check(name, actual, expected) {
  const a = JSON.stringify(actual);
  const e = JSON.stringify(expected);
  if (a === e) {
    console.log('  PASS  ' + name);
  } else {
    fail++;
    console.log('  FAIL  ' + name + '\n        期望 ' + e + '\n        实际 ' + a);
  }
}

const run = (code) => vm.runInContext(code, sandbox);

console.log('\n[1] 基础合并规则（左移）');
run(`setGrid([[2,2,0,0],[0,0,0,0],[0,0,0,0],[0,0,0,0]]); step('left');`);
check('[2,2,0,0] → [4,0,0,0]', run('snapshotGrid()[0]'), [4, 0, 0, 0]);
check('得分 +4', run('score'), 4);

run(`setGrid([[2,2,2,2],[0,0,0,0],[0,0,0,0],[0,0,0,0]]); step('left');`);
check('[2,2,2,2] → [4,4,0,0]（每步只合一次）', run('snapshotGrid()[0]'), [4, 4, 0, 0]);
check('得分 +8', run('score'), 8);

run(`setGrid([[4,4,8,8],[0,0,0,0],[0,0,0,0],[0,0,0,0]]); step('left');`);
check('[4,4,8,8] → [8,16,0,0]', run('snapshotGrid()[0]'), [8, 16, 0, 0]);
check('得分 +24', run('score'), 24);

console.log('\n[2] 不允许连锁合并');
run(`setGrid([[2,2,4,0],[0,0,0,0],[0,0,0,0],[0,0,0,0]]); step('left');`);
check('[2,2,4,0] → [4,4,0,0]（不能 2+2=4 再和 4 合）', run('snapshotGrid()[0]'), [4, 4, 0, 0]);

run(`setGrid([[2,0,2,4],[0,0,0,0],[0,0,0,0],[0,0,0,0]]); step('left');`);
check('[2,0,2,4] → [4,4,0,0]', run('snapshotGrid()[0]'), [4, 4, 0, 0]);

console.log('\n[3] 四个方向');
run(`setGrid([[0,0,0,0],[0,0,0,0],[2,0,0,0],[2,0,0,0]]); step('up');`);
check('上移 [2;2] → 顶部合并成 4', run('snapshotGrid()[2][0]'), 0);
check('上移后第 0 行为 4', run('snapshotGrid()[0][0]'), 4);

run(`setGrid([[2,0,0,0],[2,0,0,0],[0,0,0,0],[0,0,0,0]]); step('down');`);
check('下移 [2;2] → 底部合并成 4', run('snapshotGrid()[3][0]'), 4);

run(`setGrid([[4,0,0,0],[0,0,0,0],[0,0,0,0],[0,0,0,0]]); step('right');`);
check('右移单块 → 最右列', run('snapshotGrid()[0]'), [0, 0, 0, 4]);

console.log('\n[4] 无效移动');
run(`setGrid([[2,4,2,4],[4,2,4,2],[2,4,2,4],[4,2,4,2]]); step('left');`);
check('满盘交错、左移无变化', run('snapshotGrid()'), [
  [2, 4, 2, 4], [4, 2, 4, 2], [2, 4, 2, 4], [4, 2, 4, 2]
]);
check('无效移动不加分', run('score'), 0);
check('无效移动不写撤销快照', run('prevState'), null);

console.log('\n[5] 结束判定');
run(`setGrid([[2,4,2,4],[4,2,4,2],[2,4,2,4],[4,2,4,2]]); step('left');`);
check('无空位且无相邻相同 → state=over', run('state'), 'over');

run(`setGrid([[2,4,2,4],[4,2,4,2],[2,4,2,4],[4,2,4,0]]); step('left');`);
check('有空位时不算结束', run('state'), 'playing');

run(`setGrid([[2,4,2,4],[4,2,4,2],[2,4,2,4],[4,2,4,4]]); step('left');`);
check('满盘但有相邻相同可合', run('state'), 'playing');

console.log('\n[6] 撤销');
run(`
  setGrid([[2,2,0,0],[0,0,0,0],[0,0,0,0],[0,0,0,0]]);
  step('left');
`);
check('撤销前得分 4', run('score'), 4);
run('undo();');
check('撤销后棋盘复原', run('snapshotGrid()[0]'), [2, 2, 0, 0]);
check('撤销后得分归 0（不扣分）', run('score'), 0);
check('撤销后状态仍为 playing', run('state'), 'playing');

run('undo();');
check('再撤销一次不报错、不改分', run('score'), 0);

console.log('\n[7] 结束后撤销回退');
run(`
  // 真实路径：移动后还剩一个空格，新块填进去刚好形成死局
  setGrid([[2,4,2,4],[4,2,4,2],[2,4,2,4],[4,2,4,0]]);
  var _t = makeTile(3, 3, 2);
  grid[3][3] = _t;
  tiles.push(_t);
  prevState = { values: [[2,4,2,4],[4,2,4,2],[2,4,2,4],[4,2,4,0]], score: 88 };
  settle();
`);
check('最后一格被填满后成死局', run('state'), 'over');
run('undo();');
check('撤销后回到 playing', run('state'), 'playing');
check('撤销恢复旧棋盘', run('snapshotGrid()[3]'), [4, 2, 4, 0]);
check('撤销恢复旧分数', run('score'), 88);

console.log('\n[8] 新局初始化');
sandbox.spawn = sandbox._realSpawn;   // 恢复随机生成
run('newGame();');
check('新局有 2 个块', run('tiles.filter(function(t){return !t.dying;}).length'), 2);
check('新局分数为 0', run('score'), 0);
check('新局状态 playing', run('state'), 'playing');
check('新局值只能是 2 或 4', run('tiles.every(function(t){return t.value===2||t.value===4;})'), true);

console.log('\n[9] 连击缓存（动画期间滑动不丢）');
run(`
  setGrid([[2,2,0,0],[0,0,0,0],[0,0,0,0],[0,0,0,0]]);
  anim.active = true; anim.t = 0; anim.dur = 95;
  doMove('left');
`);
check('动画中滑动被缓存而非丢弃', run('pendingDir'), 'left');
run('update(200);');
check('动画结束后缓存被消费', run('pendingDir'), null);

console.log('\n[10] 数值安全');
run(`setGrid([[1024,1024,0,0],[0,0,0,0],[0,0,0,0],[0,0,0,0]]); step('left');`);
check('1024+1024=2048', run('snapshotGrid()[0][0]'), 2048);
check('触发 2048 达成标记', run('won'), true);

console.log('\n' + (fail === 0 ? '全部通过' : fail + ' 项失败'));
process.exit(fail === 0 ? 0 : 1);
