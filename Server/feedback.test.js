'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const { readFileSync } = require('node:fs');

function match() {
  const events = [];
  const ctx = vm.createContext({ GameNetwork: { sendFeedback: (id, event) => events.push([id, event]) } });
  vm.runInContext(readFileSync(require.resolve('../PC/inGameBack.js'), 'utf8'), ctx);
  const game = ctx.InGameBack;
  // Keep the players in reach so the test exercises the real collision and scoring branches.
  game.setHeadHitboxSize({ x: 20, y: 20, yUp: 20, z: 20 });
  game.setDefenseMinSegmentLength(0);
  game.setDefenseAngleThreshold(90);
  game.setState.phase = 'PLAYING';
  const { PLAYER_1: one, PLAYER_2: two } = game.playerData;
  return { game, events, one, two, tick: () => game.resolveCombat(one, two) };
}

test('hit and set or match result reach the right players once across repeated ticks', () => {
  for (const attacker of ['PLAYER_1', 'PLAYER_2']) {
    for (const finalSet of [false, true]) {
      const { game, events, tick } = match();
      game.playerData[attacker].state = 'ATTACK';
      game.setState.balance = attacker === 'PLAYER_1' ? 3 : -3;
      game.setState.scores[attacker] = finalSet ? 2 : 0;
      tick(); tick();
      const result = finalSet ? 'MATCH' : 'SET';
      const expected = id => [id === attacker ? 'HIT_GIVEN' : 'HIT_TAKEN', result + (id === attacker ? '_WIN' : '_LOSS')];
      for (const id of ['PLAYER_1', 'PLAYER_2']) {
        assert.deepEqual(events.filter(([target]) => target === id).map(([, event]) => event), expected(id));
      }
    }
  }
});

test('idle, holding guard, a parry and either player blocking produce only resolved feedback', () => {
  for (const [s1, s2, e1, e2] of [
    ['ATTACK', 'DEFENSE', 'ATTACK_BLOCKED', 'BLOCK_SUCCESS'],
    ['STUN_DEFENSE', 'ATTACK', 'BLOCK_SUCCESS', 'ATTACK_BLOCKED'],
    ['ATTACK', 'ATTACK', 'PARRY', 'PARRY'],
  ]) {
    const { events, one, two, tick } = match();
    one.state = 'IDLE'; two.state = 'DEFENSE'; tick();
    assert.deepEqual(events, []);
    one.state = s1; two.state = s2; tick(); tick();
    assert.deepEqual(events, [['PLAYER_1', e1], ['PLAYER_2', e2]]);
  }
});

test('the final result stays consistent when the win target changes during the result display', () => {
  const { game, events, one, tick } = match();
  game.setWinsRequired(1);
  one.state = 'ATTACK';
  game.setState.balance = 3;
  tick();
  assert.equal(game.setState.matchWinner, 'PLAYER_1');
  game.setWinsRequired(2);
  game.updateState(new Map(), 10);
  assert.equal(game.setState.phase, 'MATCH_END');
  assert.deepEqual(events.at(-2), ['PLAYER_1', 'MATCH_WIN']);
  assert.deepEqual(events.at(-1), ['PLAYER_2', 'MATCH_LOSS']);
  game.restartMatch();
  assert.equal(game.setState.winsRequired, 2);
  assert.equal(game.setState.matchWinner, null);
});

test('fever timing can be edited and persists into a new set', () => {
  const { game } = match();
  assert.equal(game.setDoubleDamageTime('5'), 5);
  assert.equal(game.setDoubleDamageTime(''), 5);
  assert.equal(game.setDoubleDamageTime('601'), 5);
  game.updateState(new Map(), 4);
  assert.equal(game.setState.damageMultiplier, 1);
  game.updateState(new Map(), 1);
  assert.equal(game.setState.damageMultiplier, 2);
  game.resetSetState({ nextSet: true });
  assert.equal(game.setState.doubleDamageTime, 5);
  assert.equal(game.setState.damageMultiplier, 1);
});
