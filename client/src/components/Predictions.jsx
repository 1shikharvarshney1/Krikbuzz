import { useCallback, useEffect, useState } from 'react';
import { apiRequest } from '../api.js';

const BUCKETS = [
  { value: '0-5', label: '0–5 runs', hint: 'Quiet over' },
  { value: '6-10', label: '6–10 runs', hint: 'Steady over' },
  { value: '11+', label: '11+ runs', hint: 'Big over' },
];

export default function Predictions({
  matchId,
  token,
  refreshKey,
  onOpenAuth,
  onPredictionSaved,
}) {
  const [nextTarget, setNextTarget] = useState(null);
  const [myPredictions, setMyPredictions] = useState([]);
  const [loading, setLoading] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState('');
  const [success, setSuccess] = useState('');

  const loadPredictions = useCallback(async () => {
    if (!token) return;
    setLoading(true);
    setError('');
    try {
      const data = await apiRequest(`/api/matches/${matchId}/predictions`, { token });
      setNextTarget(data.nextTarget);
      setMyPredictions(data.predictions || []);
    } catch (err) {
      setError(err.message);
    } finally {
      setLoading(false);
    }
  }, [matchId, token]);

  useEffect(() => {
    loadPredictions();
  }, [loadPredictions, refreshKey]);

  const activePick = nextTarget
    ? myPredictions.find(
        (p) =>
          p.loop === nextTarget.loop &&
          p.innings === nextTarget.innings &&
          p.over === nextTarget.over
      )
    : null;

  async function submitPick(bucket) {
    if (!nextTarget) return;
    setSubmitting(true);
    setError('');
    setSuccess('');
    try {
      await apiRequest(`/api/matches/${matchId}/predictions`, {
        method: 'POST',
        token,
        body: {
          innings: nextTarget.innings,
          over: nextTarget.over,
          bucket,
        },
      });
      setSuccess(
        `Locked "${bucket}" for Innings ${nextTarget.innings}, Over ${nextTarget.over}.`
      );
      await loadPredictions();
      onPredictionSaved?.();
    } catch (err) {
      setError(err.message);
      await loadPredictions();
    } finally {
      setSubmitting(false);
    }
  }

  if (!token) {
    return (
      <section className="card" aria-label="Over predictions">
        <h2>Predict the Next Over</h2>
        <p className="muted">
          Pick the runs bucket before the over starts: <strong>10 pts</strong> exact,{' '}
          <strong>3 pts</strong> adjacent.
        </p>
        <button type="button" className="btn-primary" onClick={onOpenAuth}>
          Sign in to predict
        </button>
      </section>
    );
  }

  return (
    <section className="card stack" aria-label="Over predictions">
      <div className="section-head">
        <h2>Predict the Next Over</h2>
        {nextTarget && (
          <span className="pill pill-accent">
            Inn {nextTarget.innings} · Over {nextTarget.over}
          </span>
        )}
      </div>

      <p className="muted small">
        Locks as soon as the over starts. 10 pts for the exact bucket, 3 pts for the adjacent one.
      </p>

      {loading && !nextTarget ? (
        <p className="muted">Loading next over...</p>
      ) : activePick ? (
        <div className="locked-box" role="status">
          Locked in: <strong>{activePick.bucket} runs</strong> for Innings {activePick.innings},
          Over {activePick.over} (Loop #{activePick.loop}).
        </div>
      ) : (
        <div className="bucket-grid">
          {BUCKETS.map((b) => (
            <button
              key={b.value}
              type="button"
              className="bucket-btn"
              disabled={submitting || !nextTarget}
              onClick={() => submitPick(b.value)}
            >
              <strong>{b.label}</strong>
              <span className="muted tiny">{b.hint}</span>
            </button>
          ))}
        </div>
      )}

      {error && (
        <p className="inline-error" role="alert">
          {error}
        </p>
      )}
      {success && (
        <p className="inline-success" role="status">
          {success}
        </p>
      )}

      <h3 className="subhead">Your Recent Picks</h3>
      {myPredictions.length === 0 ? (
        <p className="muted small">No predictions yet. Pick the upcoming over above!</p>
      ) : (
        <ul className="pick-list">
          {myPredictions.map((p) => (
            <li key={p.id} className="pick-item">
              <span>
                Inn {p.innings}, Ov {p.over} · <strong>{p.bucket}</strong>
                {p.status === 'scored' && (
                  <span className="muted small"> (actual: {p.actualRuns})</span>
                )}
              </span>
              <span
                className={`pill ${
                  p.status === 'pending'
                    ? 'pill-muted'
                    : p.points === 10
                      ? 'pill-win'
                      : p.points === 3
                        ? 'pill-near'
                        : 'pill-muted'
                }`}
              >
                {p.status === 'pending' ? 'Pending' : `+${p.points} pts`}
              </span>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
