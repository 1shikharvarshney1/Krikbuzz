import { buildScorecard, calcRunRate, formatOvers } from './cricket.js';

/**
 * Computes deterministic, exact match facts from stored Match + Ball data.
 * AI only phrases these facts — never computes or invents numbers.
 */
export function buildMatchFacts(match, balls) {
  const currentLoopBalls = balls.filter((b) => b.loop === match.loop);
  const scorecard = buildScorecard(currentLoopBalls);

  const allBatters = [];
  const allBowlers = [];
  let totalWicketsInMatch = 0;

  for (const inn of scorecard) {
    totalWicketsInMatch += inn.wickets;
    for (const b of inn.batting) {
      allBatters.push({ ...b, innings: inn.innings });
    }
    for (const w of inn.bowling) {
      allBowlers.push({ ...w, innings: inn.innings });
    }
  }

  // Merge same batter/bowler shouldn't happen across teams, but pick max cleanly.
  const sortedBatters = [...allBatters].sort((a, b) => b.runs - a.runs || a.balls - b.balls);
  const topRuns = sortedBatters[0]?.runs ?? 0;
  const topScorers = sortedBatters.filter((b) => b.runs === topRuns && topRuns > 0);

  const sortedBowlers = [...allBowlers].sort(
    (a, b) => b.wickets - a.wickets || a.runsConceded - b.runsConceded
  );
  const topWickets = sortedBowlers[0]?.wickets ?? 0;
  const topWicketTakers = sortedBowlers.filter((w) => w.wickets === topWickets && topWickets > 0);

  const currentInningsCard = scorecard.find((s) => s.innings === match.innings) || null;
  const currentOver = Math.floor(match.legalBalls / 6) + 1;
  const currentInningsBalls = currentLoopBalls.filter((b) => b.innings === match.innings);
  const lastCompletedOverNum = match.legalBalls >= 6 ? Math.floor(match.legalBalls / 6) : null;
  const lastOverRuns =
    lastCompletedOverNum !== null
      ? currentInningsBalls
          .filter((b) => b.over === lastCompletedOverNum)
          .reduce((sum, b) => sum + b.totalRuns, 0)
      : null;

  const totalFours = allBatters.reduce((sum, b) => sum + b.fours, 0);
  const totalSixes = allBatters.reduce((sum, b) => sum + b.sixes, 0);

  return {
    match: {
      id: match._id,
      title: match.title,
      teamA: match.teamA,
      teamB: match.teamB,
      loop: match.loop,
      innings: match.innings,
      oversPerInnings: match.oversPerInnings,
      battingTeam: match.battingTeam,
      bowlingTeam: match.bowlingTeam,
      runs: match.runs,
      wickets: match.wickets,
      overs: formatOvers(match.legalBalls),
      runRate: calcRunRate(match.runs, match.legalBalls),
      target: match.target,
      striker: match.striker,
      nonStriker: match.nonStriker,
      bowler: match.bowler,
      currentOver,
      result: match.result || '',
    },
    totals: {
      ballsRecordedInLoop: currentLoopBalls.length,
      currentInningsWickets: currentInningsCard?.wickets ?? 0,
      totalWicketsInMatch,
      totalFours,
      totalSixes,
      lastCompletedOver: lastCompletedOverNum,
      lastOverRuns,
    },
    topScorers: topScorers.map((b) => ({
      name: b.name,
      runs: b.runs,
      balls: b.balls,
      fours: b.fours,
      sixes: b.sixes,
      strikeRate: b.strikeRate,
      innings: b.innings,
    })),
    topWicketTakers: topWicketTakers.map((w) => ({
      name: w.name,
      wickets: w.wickets,
      runsConceded: w.runsConceded,
      overs: w.overs,
      economy: w.economy,
      innings: w.innings,
    })),
    scorecard,
  };
}

const REFUSAL_PREDICTION =
  "I can't predict future outcomes like who will win. I can only share facts from the stored match data.";
const REFUSAL_MISSING_DATA =
  "I don't have that information in the stored match data. I can only answer about live scores, wickets, batters, bowlers, overs, extras, and boundaries for this match.";

// Checks for questions that ask for predictions or fields we never store.
export function checkUnanswerableQuestion(question) {
  const q = String(question || '').toLowerCase();

  const predictionPatterns = [
    /\bwho will win\b/,
    /\bwho's going to win\b/,
    /\bwho is going to win\b/,
    /\bpredict\b/,
    /\bprediction\b/,
    /\bchance of winning\b/,
    /\bwin probability\b/,
    /\bwill .* win\b/,
    /\bwill they chase\b/,
    /\bfinal score\b/,
    /\bnext ball\b/,
    /\bnext over\b/,
    /\bwho is likely\b/,
  ];
  if (predictionPatterns.some((re) => re.test(q))) {
    return { refused: true, reason: REFUSAL_PREDICTION };
  }

  const missingDataPatterns = [
    /\bage\b/,
    /\bbirthday\b/,
    /\bborn\b/,
    /\bheight\b/,
    /\bweight\b/,
    /\bsalary\b/,
    /\bnet worth\b/,
    /\bwife\b/,
    /\bmarried\b/,
    /\bcaptain\b/,
    /\bcoach\b/,
    /\bstadium\b/,
    /\bvenue\b/,
    /\bweather\b/,
    /\brain\b/,
    /\bpitch\b/,
    /\bumpire\b/,
    /\btoss\b/,
    /\bcrowd\b/,
    /\battendance\b/,
    /\binjur/,
    /\bcareer\b/,
    /\bipl\b/,
    /\bworld cup\b/,
    /\bjersey\b/,
    /\brecord\b/,
    /\bhistory\b/,
    /\bprevious match\b/,
  ];
  if (missingDataPatterns.some((re) => re.test(q))) {
    return { refused: true, reason: REFUSAL_MISSING_DATA };
  }

  return { refused: false, reason: '' };
}

/**
 * Deterministic fallback answer computed strictly from facts.
 * Also used to answer when Groq is down, timed out, or invents a number.
 */
export function buildDeterministicAnswer(question, facts) {
  const q = String(question || '').toLowerCase();
  const { match, totals, topScorers, topWicketTakers, scorecard } = facts;

  if (totals.ballsRecordedInLoop === 0) {
    return `No balls have been bowled yet in loop #${match.loop}. ${match.battingTeam} are ${match.runs}/${match.wickets} (${match.overs} overs).`;
  }

  if (/(top scorer|highest scorer|most runs|leading run|who scored the most|best batter)/.test(q)) {
    if (topScorers.length === 0) {
      return `No runs have been scored off the bat yet in loop #${match.loop}.`;
    }
    if (topScorers.length === 1) {
      const s = topScorers[0];
      return `${s.name} is the top scorer with ${s.runs} runs off ${s.balls} balls (SR ${s.strikeRate}).`;
    }
    const names = topScorers.map((s) => `${s.name} (${s.runs} off ${s.balls})`).join(', ');
    return `Top scorers are tied: ${names}.`;
  }

  if (/(wicket|wickets|out\b|fallen)/.test(q) && !/(top bowler|most wickets|leading wicket|best bowler)/.test(q)) {
    if (match.innings === 2) {
      return `${totals.totalWicketsInMatch} wickets have fallen in the match (${totals.currentInningsWickets} in innings 2 so far).`;
    }
    return `${totals.currentInningsWickets} wicket${totals.currentInningsWickets === 1 ? ' has' : 's have'} fallen so far in innings ${match.innings}.`;
  }

  if (/(top bowler|most wickets|leading wicket|best bowler|highest wicket)/.test(q)) {
    if (topWicketTakers.length === 0) {
      return `No bowler has taken a wicket yet in loop #${match.loop}.`;
    }
    if (topWicketTakers.length === 1) {
      const w = topWicketTakers[0];
      return `${w.name} leads the bowling with ${w.wickets} wicket${w.wickets === 1 ? '' : 's'} for ${w.runsConceded} runs in ${w.overs} overs.`;
    }
    const names = topWicketTakers
      .map((w) => `${w.name} (${w.wickets}/${w.runsConceded})`)
      .join(', ');
    return `Leading wicket-takers are tied: ${names}.`;
  }

  if (/(run rate|crr|economy)/.test(q)) {
    return `${match.battingTeam}'s current run rate is ${match.runRate} (${match.runs}/${match.wickets} in ${match.overs} overs).`;
  }

  if (/(target|need to win|chasing)/.test(q)) {
    if (match.target === null) {
      return `There is no target yet because innings 1 is still in progress (${match.battingTeam} ${match.runs}/${match.wickets} in ${match.overs} overs).`;
    }
    const needed = Math.max(0, match.target - match.runs);
    return `The target is ${match.target}. ${match.battingTeam} need ${needed} more run${needed === 1 ? '' : 's'} (${match.runs}/${match.wickets} in ${match.overs} overs).`;
  }

  if (/(four|six|boundar)/.test(q)) {
    return `So far there have been ${totals.totalFours} fours and ${totals.totalSixes} sixes in this match.`;
  }

  if (/(extra|wide|no.?ball|bye)/.test(q)) {
    const inn = scorecard.find((s) => s.innings === match.innings);
    if (!inn) return `No extras recorded yet.`;
    return `Extras in innings ${match.innings}: ${inn.extras.total} (wides ${inn.extras.wides}, no-balls ${inn.extras.noBalls}, byes ${inn.extras.byes}, leg-byes ${inn.extras.legByes}).`;
  }

  if (/(last over|previous over)/.test(q)) {
    if (totals.lastCompletedOver === null) {
      return `Over 1 is still in progress, so no completed over yet.`;
    }
    return `Over ${totals.lastCompletedOver} produced ${totals.lastOverRuns} runs.`;
  }

  if (/(batting|striker|crease|at the crease)/.test(q)) {
    return `${match.striker} (striker) and ${match.nonStriker} are currently batting for ${match.battingTeam}.`;
  }

  if (/(bowling|bowler)/.test(q)) {
    return `${match.bowler} is currently bowling for ${match.bowlingTeam}.`;
  }

  if (/(score|summary|status|over|match)/.test(q)) {
    const targetNote = match.target !== null ? ` Target is ${match.target}.` : '';
    return `${match.battingTeam} are ${match.runs}/${match.wickets} in ${match.overs} overs (RR ${match.runRate}).${targetNote}`;
  }

  return REFUSAL_MISSING_DATA;
}
