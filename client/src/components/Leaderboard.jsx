import { useCallback, useEffect, useState } from 'react';
import { apiRequest } from '../api.js';

export default function Leaderboard({ matchId, refreshKey, currentUserId }) {
  const [rows, setRows] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

  const load = useCallback(async () => {
    setError('');
    try {
      const data = await apiRequest(`/api/matches/${matchId}/leaderboard`);
      setRows(data.leaderboard || []);
    } catch (err) {
      setError(err.message);
    } finally {
      setLoading(false);
    }
  }, [matchId]);

  useEffect(() => {
    load();
  }, [load, refreshKey]);

  return (
    <section className="card" aria-label="Leaderboard">
      <div className="section-head">
        <h2>Leaderboard</h2>
        <button type="button" className="btn-link" onClick={load}>
          Refresh
        </button>
      </div>

      {loading ? (
        <p className="muted">Loading leaderboard...</p>
      ) : error ? (
        <p className="inline-error" role="alert">
          {error}
        </p>
      ) : rows.length === 0 ? (
        <p className="muted empty-state">
          No predictions scored yet. Make the first pick in the Predict tab!
        </p>
      ) : (
        <div className="table-scroll">
          <table className="data-table">
            <thead>
              <tr>
                <th scope="col">#</th>
                <th scope="col">Fan</th>
                <th scope="col" className="num">Pts</th>
                <th scope="col" className="num">Exact</th>
                <th scope="col" className="num">Near</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((row) => (
                <tr
                  key={row.userId}
                  className={row.userId === currentUserId ? 'highlight-row' : ''}
                >
                  <td>{row.rank}</td>
                  <td>
                    {row.userName}
                    {row.userId === currentUserId && (
                      <span className="muted tiny"> (you)</span>
                    )}
                  </td>
                  <td className="num"><strong>{row.points}</strong></td>
                  <td className="num">{row.exactHits}</td>
                  <td className="num">{row.nearHits}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}
