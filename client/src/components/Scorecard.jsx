import { useMemo } from 'react';
import { buildScorecard } from '../utils/scorecard.js';

export default function Scorecard({ balls, match }) {
  const inningsCards = useMemo(() => buildScorecard(balls), [balls]);

  if (inningsCards.length === 0) {
    return (
      <section className="card" aria-label="Match scorecard">
        <h2>Scorecard</h2>
        <p className="muted empty-state">No balls recorded for this innings yet.</p>
      </section>
    );
  }

  return (
    <div className="stack">
      {inningsCards.map((inn) => {
        const teamName =
          match && inn.innings === match.innings
            ? match.battingTeam
            : inn.innings === 1
              ? match?.teamA || 'Innings 1'
              : match?.teamB || 'Innings 2';

        return (
          <section key={inn.innings} className="card" aria-label={`Innings ${inn.innings} scorecard`}>
            <div className="section-head">
              <h2>
                Innings {inn.innings}: {teamName}
              </h2>
              <span className="score-chip">
                {inn.runs}/{inn.wickets} ({inn.overs})
              </span>
            </div>

            <div className="table-scroll">
              <table className="data-table">
                <thead>
                  <tr>
                    <th scope="col">Batter</th>
                    <th scope="col" className="num">R</th>
                    <th scope="col" className="num">B</th>
                    <th scope="col" className="num">4s</th>
                    <th scope="col" className="num">6s</th>
                    <th scope="col" className="num">SR</th>
                  </tr>
                </thead>
                <tbody>
                  {inn.batting.map((b) => (
                    <tr key={b.name}>
                      <td>
                        <div className="player-name">{b.name}</div>
                        <div className="muted tiny">{b.dismissal}</div>
                      </td>
                      <td className="num"><strong>{b.runs}</strong></td>
                      <td className="num">{b.balls}</td>
                      <td className="num">{b.fours}</td>
                      <td className="num">{b.sixes}</td>
                      <td className="num">{b.strikeRate.toFixed(1)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>

            <p className="extras-row">
              <strong>Extras:</strong> {inn.extras.total} (wd {inn.extras.wides}, nb{' '}
              {inn.extras.noBalls}, b {inn.extras.byes}, lb {inn.extras.legByes}) ·{' '}
              <strong>RR:</strong> {inn.runRate.toFixed(2)}
            </p>

            <h3 className="subhead">Bowling</h3>
            <div className="table-scroll">
              <table className="data-table">
                <thead>
                  <tr>
                    <th scope="col">Bowler</th>
                    <th scope="col" className="num">O</th>
                    <th scope="col" className="num">R</th>
                    <th scope="col" className="num">W</th>
                    <th scope="col" className="num">Econ</th>
                  </tr>
                </thead>
                <tbody>
                  {inn.bowling.map((w) => (
                    <tr key={w.name}>
                      <td>{w.name}</td>
                      <td className="num">{w.overs}</td>
                      <td className="num">{w.runsConceded}</td>
                      <td className="num"><strong>{w.wickets}</strong></td>
                      <td className="num">{w.economy.toFixed(2)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </section>
        );
      })}
    </div>
  );
}
