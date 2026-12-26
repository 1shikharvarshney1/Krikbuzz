// Pure cricket rules & helpers (no DB dependencies, easy to unit test).

export const DEMO_TEAM_A = {
  name: 'Mumbai Meteors',
  players: [
    'Aarav Patel',
    'Kabir Nair',
    'Vikram Joshi',
    'Rohan Kulkarni',
    'Devansh Rao',
    'Siddharth Verma',
    'Pranav Iyer',
    'Nikhil Mehta',
    'Arjun Reddy',
    'Kunal Shah',
    'Harshit Bansal',
  ],
};

export const DEMO_TEAM_B = {
  name: 'Chennai Comets',
  players: [
    'Karthik Subramanian',
    'Vivaan Krishnan',
    'Surya Narayanan',
    'Aditya Menon',
    'Manoj Pillai',
    'Tarun Venkat',
    'Deepak Sundaram',
    'Raghav Balan',
    'Sanjay Murugan',
    'Ashok Natarajan',
    'Vinod Raman',
  ],
};

// Use last 5 players (indices 6..10) as bowlers in rotation.
export const BOWLER_START_INDEX = 6;

export function formatOvers(legalBalls) {
  const completedOvers = Math.floor(legalBalls / 6);
  const balls = legalBalls % 6;
  return `${completedOvers}.${balls}`;
}

export function calcRunRate(runs, legalBalls) {
  if (legalBalls <= 0) return 0;
  return Number(((runs * 6) / legalBalls).toFixed(2));
}

// 1-indexed over number for the NEXT ball to be bowled (1..20).
export function getCurrentOver(legalBalls) {
  return Math.floor(legalBalls / 6) + 1;
}

export function getBattingAndBowling(match) {
  const teamABatting = match.battingTeam === match.teamA;
  return {
    battingPlayers: teamABatting ? match.playersA : match.playersB,
    bowlingPlayers: teamABatting ? match.playersB : match.playersA,
  };
}

export function createInitialMatchData(id = 'demo', oversPerInnings = 20) {
  return {
    _id: id,
    title: `${DEMO_TEAM_A.name} vs ${DEMO_TEAM_B.name}`,
    teamA: DEMO_TEAM_A.name,
    teamB: DEMO_TEAM_B.name,
    playersA: [...DEMO_TEAM_A.players],
    playersB: [...DEMO_TEAM_B.players],
    oversPerInnings,
    status: 'live',
    loop: 1,
    lastSeq: 0,
    innings: 1,
    battingTeam: DEMO_TEAM_A.name,
    bowlingTeam: DEMO_TEAM_B.name,
    target: null,
    striker: DEMO_TEAM_A.players[0],
    nonStriker: DEMO_TEAM_A.players[1],
    bowler: DEMO_TEAM_B.players[BOWLER_START_INDEX],
    nextBatterIndex: 2,
    bowlerIndex: 0,
    runs: 0,
    wickets: 0,
    legalBalls: 0,
    inningsComplete: false,
    matchComplete: false,
    result: '',
    updatedAt: new Date(),
  };
}

const WICKET_TYPES = ['bowled', 'caught', 'lbw', 'run out'];

export function generateBallOutcome(randomFn = Math.random) {
  const r = randomFn();

  if (r < 0.28) return { runsOffBat: 0, extraType: 'none', extras: 0, isWicket: false };
  if (r < 0.57) return { runsOffBat: 1, extraType: 'none', extras: 0, isWicket: false };
  if (r < 0.69) return { runsOffBat: 2, extraType: 'none', extras: 0, isWicket: false };
  if (r < 0.72) return { runsOffBat: 3, extraType: 'none', extras: 0, isWicket: false };
  if (r < 0.84) return { runsOffBat: 4, extraType: 'none', extras: 0, isWicket: false };
  if (r < 0.90) return { runsOffBat: 6, extraType: 'none', extras: 0, isWicket: false };
  if (r < 0.93) return { runsOffBat: 0, extraType: 'wide', extras: 1, isWicket: false };
  if (r < 0.95) {
    const offBat = randomFn() < 0.4 ? 1 : randomFn() < 0.6 ? 4 : 0;
    return { runsOffBat: offBat, extraType: 'noball', extras: 1, isWicket: false };
  }
  if (r < 0.97) {
    const extraType = randomFn() < 0.5 ? 'bye' : 'legbye';
    return { runsOffBat: 0, extraType, extras: 1, isWicket: false };
  }

  const wicketType = WICKET_TYPES[Math.floor(randomFn() * WICKET_TYPES.length)];
  return {
    runsOffBat: 0,
    extraType: 'none',
    extras: 0,
    isWicket: true,
    wicketType,
  };
}

// Moves immediately to innings 2 or the next loop (so there is never a >3s pause).
export function prepareNextPhaseIfNeeded(match) {
  if (match.matchComplete) {
    return {
      loop: match.loop + 1,
      innings: 1,
      battingTeam: match.teamA,
      bowlingTeam: match.teamB,
      target: null,
      striker: match.playersA[0],
      nonStriker: match.playersA[1],
      bowler: match.playersB[BOWLER_START_INDEX],
      nextBatterIndex: 2,
      bowlerIndex: 0,
      runs: 0,
      wickets: 0,
      legalBalls: 0,
      inningsComplete: false,
      matchComplete: false,
      status: 'live',
      result: '',
    };
  }

  if (match.inningsComplete && match.innings === 1) {
    return {
      loop: match.loop,
      innings: 2,
      battingTeam: match.teamB,
      bowlingTeam: match.teamA,
      target: match.runs + 1,
      striker: match.playersB[0],
      nonStriker: match.playersB[1],
      bowler: match.playersA[BOWLER_START_INDEX],
      nextBatterIndex: 2,
      bowlerIndex: 0,
      runs: 0,
      wickets: 0,
      legalBalls: 0,
      inningsComplete: false,
      matchComplete: false,
      status: 'live',
      result: '',
    };
  }

  return null;
}

export function applyBallToState(match, outcome) {
  const { battingPlayers, bowlingPlayers } = getBattingAndBowling(match);

  const isLegal = outcome.extraType !== 'wide' && outcome.extraType !== 'noball';
  const over = Math.floor(match.legalBalls / 6) + 1; // 1-indexed
  const ballInOver = (match.legalBalls % 6) + 1; // 1..6

  const batter = match.striker;
  const nonStriker = match.nonStriker;
  const bowler = match.bowler;
  const runsOffBat = outcome.runsOffBat || 0;
  const extras = outcome.extras || 0;
  const extraType = outcome.extraType || 'none';
  const totalRuns = runsOffBat + extras;
  const isWicket = Boolean(outcome.isWicket) && isLegal;
  const wicketType = isWicket ? outcome.wicketType || 'bowled' : null;
  const dismissedPlayer = isWicket ? batter : null;

  let runs = match.runs + totalRuns;
  let wickets = match.wickets + (isWicket ? 1 : 0);
  let legalBalls = match.legalBalls + (isLegal ? 1 : 0);
  let striker = match.striker;
  let nextNonStriker = match.nonStriker;
  let nextBatterIndex = match.nextBatterIndex;
  let bowlerIndex = match.bowlerIndex;
  let nextBowler = match.bowler;

  // 1) Wicket: bring in next batter at striker's end (if team not all out).
  if (isWicket && nextBatterIndex < battingPlayers.length) {
    striker = battingPlayers[nextBatterIndex];
    nextBatterIndex += 1;
  }

  // 2) Rotate strike on odd running runs (off the bat, or byes/legbyes).
  const runningRuns =
    extraType === 'bye' || extraType === 'legbye' ? extras : runsOffBat;
  if (!isWicket && runningRuns % 2 === 1) {
    [striker, nextNonStriker] = [nextNonStriker, striker];
  }

  // 3) End of over: swap strike and rotate bowler.
  const overEnded = isLegal && legalBalls % 6 === 0;
  if (overEnded) {
    [striker, nextNonStriker] = [nextNonStriker, striker];
    const bowlerPoolSize = Math.max(1, bowlingPlayers.length - BOWLER_START_INDEX);
    bowlerIndex = (bowlerIndex + 1) % bowlerPoolSize;
    nextBowler = bowlingPlayers[BOWLER_START_INDEX + bowlerIndex];
  }

  // 4) Check innings / match completion.
  const maxLegalBalls = match.oversPerInnings * 6;
  const targetReached =
    match.innings === 2 && match.target !== null && runs >= match.target;
  const inningsComplete = wickets >= 10 || legalBalls >= maxLegalBalls || targetReached;
  const matchComplete = inningsComplete && match.innings === 2;

  let result = '';
  if (matchComplete) {
    if (targetReached) {
      result = `${match.battingTeam} won by ${10 - wickets} wicket(s)`;
    } else if (match.target !== null && runs === match.target - 1) {
      result = 'Match tied';
    } else {
      const margin = match.target !== null ? match.target - 1 - runs : 0;
      result = `${match.bowlingTeam} won by ${margin} run(s)`;
    }
  }

  const score = {
    runs,
    wickets,
    overs: formatOvers(legalBalls),
    runRate: calcRunRate(runs, legalBalls),
  };

  return {
    ballData: {
      matchId: match._id,
      loop: match.loop,
      innings: match.innings,
      over,
      ballInOver,
      batter,
      nonStriker,
      bowler,
      runsOffBat,
      extraType,
      extras,
      totalRuns,
      isLegal,
      isWicket,
      wicketType,
      dismissedPlayer,
      commentary: buildTemplateCommentary({
        batter,
        bowler,
        runsOffBat,
        extraType,
        isWicket,
        wicketType,
      }),
      score,
      inningsComplete,
      matchComplete,
    },
    nextState: {
      striker,
      nonStriker: nextNonStriker,
      bowler: nextBowler,
      nextBatterIndex,
      bowlerIndex,
      runs,
      wickets,
      legalBalls,
      inningsComplete,
      matchComplete,
      result,
      status: 'live',
      updatedAt: new Date(),
    },
    overEnded,
    inningsComplete,
    matchComplete,
  };
}

export function buildTemplateCommentary(ball) {
  if (ball.isWicket) {
    return `OUT! ${ball.batter} is ${ball.wicketType} off ${ball.bowler}.`;
  }
  if (ball.extraType === 'wide') {
    return `Wide ball from ${ball.bowler} to ${ball.batter}. One extra added.`;
  }
  if (ball.extraType === 'noball') {
    const batNote = ball.runsOffBat > 0 ? ` ${ball.batter} also scores ${ball.runsOffBat} off the bat.` : '';
    return `No-ball by ${ball.bowler} to ${ball.batter}. Extra run added.${batNote}`;
  }
  if (ball.extraType === 'bye') {
    return `Bye taken by ${ball.batter} off ${ball.bowler}.`;
  }
  if (ball.extraType === 'legbye') {
    return `Leg bye scored by ${ball.batter} off ${ball.bowler}.`;
  }
  if (ball.runsOffBat === 6) {
    return `SIX! ${ball.batter} scores a six off ${ball.bowler}.`;
  }
  if (ball.runsOffBat === 4) {
    return `FOUR! ${ball.batter} hits a boundary off ${ball.bowler}.`;
  }
  if (ball.runsOffBat === 0) {
    return `Dot ball. ${ball.bowler} keeps ${ball.batter} scoreless.`;
  }
  return `${ball.batter} scores ${ball.runsOffBat} run${ball.runsOffBat === 1 ? '' : 's'} off ${ball.bowler}.`;
}

// Builds a full batting + bowling scorecard from an array of balls in one loop.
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

    // Batter stats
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

    // Bowler stats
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
    // Byes and leg-byes are not charged to the bowler.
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
    .sort((a, b) => a.innings - b.innings)
    .map((inn) => ({
      innings: inn.innings,
      runs: inn.runs,
      wickets: inn.wickets,
      legalBalls: inn.legalBalls,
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
