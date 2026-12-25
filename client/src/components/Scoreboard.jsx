export default function Scoreboard({
  match,
  wsStatus,
  dropCountdown,
  recoveryInfo,
  onSimulateDrop,
  onDismissRecovery,
  isAdmin,
  onAdminSimulate,
  simulating,
}) {
  if (!match) {
    return (
      <section className="card scoreboard" aria-label="Match scoreboard">
        <p className="muted">Loading match scoreboard...</p>
      </section>
    );
  }

  const statusLabels = {
    connecting: 'Connecting',
    live: 'Live',
    reconnecting: 'Reconnecting',
    dropped: `Offline (${dropCountdown}s)`,
    error: 'Connection issue',
  };

  const runsNeeded =
    match.innings === 2 && match.target !== null
      ? Math.max(0, match.target - match.runs)
      : null;

  return (
    <section className="card scoreboard" aria-label="Match scoreboard">
      <div className="scoreboard-top">
        <div className="meta-badges">
          <span className="pill pill-muted">Loop #{match.loop}</span>
          <span className="pill pill-muted">
            Innings {match.innings} · {match.oversPerInnings} ov
          </span>
        </div>
        <span className={`ws-badge ws-${wsStatus}`} aria-live="polite">
          <span className="dot" aria-hidden="true" />
          {statusLabels[wsStatus] || wsStatus}
        </span>
      </div>

      <p className="match-teams">
        {match.teamA} <span className="muted">vs</span> {match.teamB}
      </p>

      <div className="score-row" aria-live="polite">
        <div>
          <div className="batting-team">{match.battingTeam}</div>
          <div className="big-score">
            {match.runs}/{match.wickets}
            <span className="overs-text"> ({match.overs} ov)</span>
          </div>
        </div>
        <div className="crr-box">
          <span className="muted small">Run Rate</span>
          <strong>{match.runRate.toFixed(2)}</strong>
        </div>
      </div>

      {runsNeeded !== null && !match.matchComplete && (
        <p className="target-line">
          Target <strong>{match.target}</strong> · Need <strong>{runsNeeded}</strong> run
          {runsNeeded === 1 ? '' : 's'}
        </p>
      )}

      {match.result && (
        <p className="target-line highlight" role="status">
          {match.result} · Next match starts on next ball
        </p>
      )}

      <div className="crease-grid">
        <div className="crease-item">
          <span className="label">Batting</span>
          <span className="value">
            <strong>{match.striker}*</strong> · {match.nonStriker}
          </span>
        </div>
        <div className="crease-item">
          <span className="label">Bowling</span>
          <span className="value">{match.bowler}</span>
        </div>
      </div>

      <div className="scoreboard-actions">
        <button
          type="button"
          className={wsStatus === 'dropped' ? 'btn-primary' : 'btn-secondary'}
          onClick={onSimulateDrop}
        >
          {wsStatus === 'dropped'
            ? `Reconnect now (${dropCountdown}s)`
            : 'Simulate Network Drop'}
        </button>

        {isAdmin && (
          <button
            type="button"
            className="btn-secondary"
            onClick={onAdminSimulate}
            disabled={simulating}
          >
            {simulating ? 'Bowling...' : 'Bowl Next Ball'}
          </button>
        )}
      </div>

      {recoveryInfo && (
        <div className="recovery-banner" role="status" aria-live="polite">
          <span>
            Reconnected — recovered <strong>{recoveryInfo.count}</strong> missed ball
            {recoveryInfo.count === 1 ? '' : 's'}.
          </span>
          <button
            type="button"
            className="btn-link"
            onClick={onDismissRecovery}
            aria-label="Dismiss recovery message"
          >
            Dismiss
          </button>
        </div>
      )}
    </section>
  );
}
