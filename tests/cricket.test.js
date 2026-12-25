import assert from 'node:assert/strict';
import test from 'node:test';
import {
  applyBallToState,
  buildScorecard,
  calcRunRate,
  createInitialMatchData,
  formatOvers,
  getCurrentOver,
  prepareNextPhaseIfNeeded,
} from '../server/services/cricket.js';

test('formatOvers, calcRunRate, and 1-indexed getCurrentOver', () => {
  assert.equal(formatOvers(0), '0.0');
  assert.equal(formatOvers(5), '0.5');
  assert.equal(formatOvers(6), '1.0');
  assert.equal(formatOvers(120), '20.0');

  assert.equal(calcRunRate(0, 0), 0);
  assert.equal(calcRunRate(12, 6), 12);
  assert.equal(calcRunRate(10, 4), 15);

  assert.equal(getCurrentOver(0), 1);
  assert.equal(getCurrentOver(5), 1);
  assert.equal(getCurrentOver(6), 2);
  assert.equal(getCurrentOver(119), 20);
});

test('strike rotation on odd runs, even runs, extras, and end of over', () => {
  let match = createInitialMatchData('demo', 20);
  const opener1 = match.striker;
  const opener2 = match.nonStriker;
  const firstBowler = match.bowler;

  // 1 run off the bat -> swap strike
  let res = applyBallToState(match, { runsOffBat: 1, extraType: 'none', extras: 0, isWicket: false });
  assert.equal(res.ballData.over, 1);
  assert.equal(res.ballData.ballInOver, 1);
  assert.equal(res.nextState.striker, opener2);
  assert.equal(res.nextState.nonStriker, opener1);
  match = { ...match, ...res.nextState };

  // Wide ball -> illegal, no legal ball added, no strike swap
  res = applyBallToState(match, { runsOffBat: 0, extraType: 'wide', extras: 1, isWicket: false });
  assert.equal(res.ballData.isLegal, false);
  assert.equal(res.nextState.legalBalls, 1);
  assert.equal(res.nextState.runs, 2);
  assert.equal(res.nextState.striker, opener2);
  match = { ...match, ...res.nextState };

  // 4 runs -> no swap
  res = applyBallToState(match, { runsOffBat: 4, extraType: 'none', extras: 0, isWicket: false });
  assert.equal(res.nextState.striker, opener2);
  match = { ...match, ...res.nextState };

  // 1 bye -> legal, swaps strike
  res = applyBallToState(match, { runsOffBat: 0, extraType: 'bye', extras: 1, isWicket: false });
  assert.equal(res.nextState.striker, opener1);
  match = { ...match, ...res.nextState };

  // Dot balls 4, 5
  for (let i = 0; i < 2; i += 1) {
    res = applyBallToState(match, { runsOffBat: 0, extraType: 'none', extras: 0, isWicket: false });
    match = { ...match, ...res.nextState };
  }
  assert.equal(match.legalBalls, 5);

  // 6th legal ball: 1 run -> swaps for odd run, then swaps BACK for end of over
  res = applyBallToState(match, { runsOffBat: 1, extraType: 'none', extras: 0, isWicket: false });
  assert.equal(res.overEnded, true);
  assert.equal(res.ballData.over, 1);
  assert.equal(res.ballData.ballInOver, 6);
  assert.equal(res.nextState.legalBalls, 6);
  assert.equal(res.nextState.striker, opener1);
  assert.notEqual(res.nextState.bowler, firstBowler);
  assert.equal(res.nextState.score, undefined);
  assert.equal(res.ballData.score.overs, '1.0');
  assert.equal(res.ballData.score.runs, 8);
});

test('wicket brings in next batter and updates scorecard accurately', () => {
  let match = createInitialMatchData('demo', 20);
  const balls = [];

  // Ball 1: FOUR
  let res = applyBallToState(match, { runsOffBat: 4, extraType: 'none', extras: 0, isWicket: false });
  balls.push({ ...res.ballData, seq: 1 });
  match = { ...match, ...res.nextState };

  // Ball 2: wide (not charged to batter balls faced, charged to bowler)
  res = applyBallToState(match, { runsOffBat: 0, extraType: 'wide', extras: 1, isWicket: false });
  balls.push({ ...res.ballData, seq: 2 });
  match = { ...match, ...res.nextState };

  // Ball 3: bye (not charged to bowler)
  res = applyBallToState(match, { runsOffBat: 0, extraType: 'bye', extras: 1, isWicket: false });
  balls.push({ ...res.ballData, seq: 3 });
  match = { ...match, ...res.nextState };

  // Ball 4: wicket (now non-striker opener2 is on strike due to odd bye)
  const dismissedExpected = match.striker;
  res = applyBallToState(match, {
    runsOffBat: 0,
    extraType: 'none',
    extras: 0,
    isWicket: true,
    wicketType: 'bowled',
  });
  balls.push({ ...res.ballData, seq: 4 });
  assert.equal(res.ballData.dismissedPlayer, dismissedExpected);
  assert.equal(res.nextState.striker, match.playersA[2]);

  const card = buildScorecard(balls);
  assert.equal(card.length, 1);
  assert.equal(card[0].runs, 6);
  assert.equal(card[0].wickets, 1);
  assert.equal(card[0].overs, '0.3');
  assert.equal(card[0].extras.total, 2);
  assert.equal(card[0].extras.wides, 1);
  assert.equal(card[0].extras.byes, 1);

  const opener1Stat = card[0].batting.find((b) => b.name === match.playersA[0]);
  assert.equal(opener1Stat.runs, 4);
  assert.equal(opener1Stat.balls, 2); // FOUR + bye (wide excluded)
  assert.equal(opener1Stat.fours, 1);

  const bowlerStat = card[0].bowling[0];
  assert.equal(bowlerStat.runsConceded, 5); // FOUR + wide (bye excluded)
  assert.equal(bowlerStat.wickets, 1);
  assert.equal(bowlerStat.overs, '0.3');
});

test('innings transition and loop restart preserve lastSeq', () => {
  let match = {
    ...createInitialMatchData('demo', 1),
    lastSeq: 50,
    legalBalls: 5,
    runs: 10,
  };

  // End of innings 1
  const endInn1 = applyBallToState(match, {
    runsOffBat: 2,
    extraType: 'none',
    extras: 0,
    isWicket: false,
  });
  assert.equal(endInn1.inningsComplete, true);
  assert.equal(endInn1.matchComplete, false);
  match = { ...match, ...endInn1.nextState };

  const toInn2 = prepareNextPhaseIfNeeded(match);
  assert.equal(toInn2.innings, 2);
  assert.equal(toInn2.target, 13);
  assert.equal(toInn2.battingTeam, match.teamB);
  match = { ...match, ...toInn2 };

  // Chase target immediately on 1st ball of innings 2? No, make target 13 with 2 balls
  match.runs = 10;
  match.legalBalls = 4;
  const endMatch = applyBallToState(match, {
    runsOffBat: 4,
    extraType: 'none',
    extras: 0,
    isWicket: false,
  });
  assert.equal(endMatch.matchComplete, true);
  assert.match(endMatch.nextState.result, /Chennai Comets won/);
  match = { ...match, ...endMatch.nextState };

  const toNextLoop = prepareNextPhaseIfNeeded(match);
  assert.equal(toNextLoop.loop, 2);
  assert.equal(toNextLoop.innings, 1);
  assert.equal(toNextLoop.target, null);
  assert.equal(match.lastSeq, 50); // prepareNextPhaseIfNeeded never touches lastSeq
});
