function getBallBadge(ball) {
  if (ball.isWicket) return { text: 'W', cls: 'badge-wicket' };
  if (ball.extraType === 'wide') return { text: 'WD', cls: 'badge-extra' };
  if (ball.extraType === 'noball') return { text: 'NB', cls: 'badge-extra' };
  if (ball.extraType === 'bye') return { text: `${ball.extras}B`, cls: 'badge-extra' };
  if (ball.extraType === 'legbye') return { text: `${ball.extras}LB`, cls: 'badge-extra' };
  if (ball.runsOffBat === 6) return { text: '6', cls: 'badge-six' };
  if (ball.runsOffBat === 4) return { text: '4', cls: 'badge-four' };
  return { text: String(ball.runsOffBat), cls: 'badge-run' };
}

export default function BallFeed({ balls, loading, error }) {
  if (loading) {
    return (
      <section className="card" aria-label="Ball by ball feed">
        <p className="muted">Loading current innings balls...</p>
      </section>
    );
  }

  if (error) {
    return (
      <section className="card" aria-label="Ball by ball feed">
        <p className="inline-error" role="alert">
          {error}
        </p>
      </section>
    );
  }

  const ordered = [...balls].sort((a, b) => b.seq - a.seq);

  return (
    <section className="card" aria-label="Ball by ball feed">
      <div className="section-head">
        <h2>Ball-by-Ball</h2>
        <span className="muted small">{ordered.length} balls loaded</span>
      </div>

      {ordered.length === 0 ? (
        <p className="muted empty-state">Waiting for the next delivery...</p>
      ) : (
        <ul className="ball-list">
          {ordered.map((ball) => {
            const badge = getBallBadge(ball);
            return (
              <li key={ball.seq} className="ball-item">
                <div className="ball-meta">
                  <span className="over-num">
                    {ball.over - 1}.{ball.ballInOver}
                  </span>
                  <span className={`ball-badge ${badge.cls}`}>{badge.text}</span>
                </div>
                <div className="ball-body">
                  <div className="ball-matchup">
                    <span>
                      <strong>{ball.bowler}</strong> to <strong>{ball.batter}</strong>
                    </span>
                    <span className="muted small">
                      #{ball.seq} · {ball.score.runs}/{ball.score.wickets}
                    </span>
                  </div>
                  <p className="ball-commentary">{ball.commentary}</p>
                </div>
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}
