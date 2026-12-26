import { useState } from 'react';
import { apiRequest } from '../api.js';

const SUGGESTIONS = [
  'Who is the top scorer?',
  'How many wickets have fallen?',
  'Who will win?',
  "What is the captain's age?",
];

export default function AskMatch({ matchId, token, onOpenAuth }) {
  const [question, setQuestion] = useState('');
  const [history, setHistory] = useState([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');

  async function ask(rawQuestion) {
    const q = String(rawQuestion || '').trim();
    if (!q || !token) return;

    setLoading(true);
    setError('');
    try {
      const data = await apiRequest(`/api/matches/${matchId}/ask`, {
        method: 'POST',
        token,
        body: { question: q },
      });
      setHistory((prev) => [{ id: Date.now(), question: q, answer: data.answer }, ...prev]);
      setQuestion('');
    } catch (err) {
      setError(err.message);
    } finally {
      setLoading(false);
    }
  }

  if (!token) {
    return (
      <section className="card" aria-label="Ask the match">
        <h2>Ask the Match</h2>
        <p className="muted">
          Ask grounded questions about live stats, top scorers, wickets, run rate, and more.
          Stats are computed in code — never guessed.
        </p>
        <button type="button" className="btn-primary" onClick={onOpenAuth}>
          Sign in to ask
        </button>
      </section>
    );
  }

  return (
    <section className="card stack" aria-label="Ask the match">
      <div>
        <h2>Ask the Match</h2>
        <p className="muted small">
          Answers use stored match data only. Predictions and unknown info are refused.
        </p>
      </div>

      <div className="chip-row" aria-label="Suggested questions">
        {SUGGESTIONS.map((s) => (
          <button
            key={s}
            type="button"
            className="chip-btn"
            disabled={loading}
            onClick={() => ask(s)}
          >
            {s}
          </button>
        ))}
      </div>

      <form
        className="chat-form"
        onSubmit={(e) => {
          e.preventDefault();
          ask(question);
        }}
      >
        <label htmlFor="ask-input" className="sr-only">
          Question about the match
        </label>
        <input
          id="ask-input"
          type="text"
          value={question}
          onChange={(e) => setQuestion(e.target.value)}
          placeholder="Ask about scores, wickets, batters..."
          maxLength={300}
          disabled={loading}
        />
        <button type="submit" className="btn-primary" disabled={loading || !question.trim()}>
          {loading ? 'Asking...' : 'Ask'}
        </button>
      </form>

      {error && (
        <p className="inline-error" role="alert">
          {error}
        </p>
      )}

      {history.length === 0 ? (
        <p className="muted empty-state">Try one of the quick questions above.</p>
      ) : (
        <ul className="qa-list">
          {history.map((item) => (
            <li key={item.id} className="qa-item">
              <div className="qa-q">{item.question}</div>
              <div className="qa-a">{item.answer}</div>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
