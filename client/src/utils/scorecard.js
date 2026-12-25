// Client-side scorecard builder (mirrors server/services/cricket.js).

export function formatOvers(legalBalls) {
  return `${Math.floor(legalBalls / 6)}.${legalBalls % 6}`;
}

export function calcRunRate(runs, legalBalls) {
  if (legalBalls <= 0) return 0;
  return Number(((runs * 6) / legalBalls).toFixed(2));
}

export function buildScorecard(balls) {
  const inningsMap = new Map();

  for (const ball of balls) {
    if (!inningsMap.has(ball.innings)) {
      inningsMap.set(ball.innings, {
        innings: ball.innings,
        runs: 0,
        wickets: 0,
        legalBalls: 0,
        extras: { total: 0, wides: 0, noBalls: 0, byes: 0, legByes: 0 },
        batters: new Map(),
        bowlers: new Map(),
      });
    }

    const inn = inningsMap.get(ball.innings);
    inn.runs += ball.totalRuns;
    if (ball.isLegal) inn.legalBalls += 1;
    if (ball.isWicket) inn.wickets += 1;

    if (ball.extras > 0) {
      inn.extras.total += ball.extras;
      if (ball.extraType === 'wide') inn.extras.wides += ball.extras;
      if (ball.extraType === 'noball') inn.extras.noBalls += ball.extras;
      if (ball.extraType === 'bye') inn.extras.byes += ball.extras;
      if (ball.extraType === 'legbye') inn.extras.legByes += ball.extras;
    }

    if (!inn.batters.has(ball.batter)) {
      inn.batters.set(ball.batter, {
        name: ball.batter,
        runs: 0,
        balls: 0,
        fours: 0,
        sixes: 0,
        out: false,
        dismissal: 'not out',
      });
    }
    const bStat = inn.batters.get(ball.batter);
    bStat.runs += ball.runsOffBat;
    if (ball.extraType !== 'wide') bStat.balls += 1;
    if (ball.runsOffBat === 4) bStat.fours += 1;
    if (ball.runsOffBat === 6) bStat.sixes += 1;
    if (ball.isWicket && ball.dismissedPlayer === ball.batter) {
      bStat.out = true;
      bStat.dismissal = `${ball.wicketType} b ${ball.bowler}`;
    }

    if (!inn.bowlers.has(ball.bowler)) {
      inn.bowlers.set(ball.bowler, {
        name: ball.bowler,
        legalBalls: 0,
        runsConceded: 0,
        wickets: 0,
        wides: 0,
        noBalls: 0,
      });
    }
    const wStat = inn.bowlers.get(ball.bowler);
    if (ball.isLegal) wStat.legalBalls += 1;
    if (ball.extraType !== 'bye' && ball.extraType !== 'legbye') {
      wStat.runsConceded += ball.totalRuns;
    }
    if (ball.extraType === 'wide') wStat.wides += 1;
    if (ball.extraType === 'noball') wStat.noBalls += 1;
    if (ball.isWicket && ball.wicketType !== 'run out') {
      wStat.wickets += 1;
    }
  }

  return Array.from(inningsMap.values())
    .sort((a, b) => b.innings - a.innings)
    .map((inn) => ({
      innings: inn.innings,
      runs: inn.runs,
      wickets: inn.wickets,
      overs: formatOvers(inn.legalBalls),
      runRate: calcRunRate(inn.runs, inn.legalBalls),
      extras: inn.extras,
      batting: Array.from(inn.batters.values()).map((b) => ({
        ...b,
        strikeRate: b.balls > 0 ? Number(((b.runs * 100) / b.balls).toFixed(1)) : 0,
      })),
      bowling: Array.from(inn.bowlers.values()).map((w) => ({
        name: w.name,
        overs: formatOvers(w.legalBalls),
        runsConceded: w.runsConceded,
        wickets: w.wickets,
        wides: w.wides,
        noBalls: w.noBalls,
        economy: w.legalBalls > 0 ? Number(((w.runsConceded * 6) / w.legalBalls).toFixed(2)) : 0,
      })),
    }));
}
