import { useEffect, useRef, useState } from 'react';
import { apiRequest } from '../api.js';

export default function Chat({
  matchId,
  token,
  messages,
  loading,
  error: loadError,
  onOpenAuth,
}) {
  const [text, setText] = useState('');
  const [sending, setSending] = useState(false);
  const [sendError, setSendError] = useState('');
  const bottomRef = useRef(null);

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: 'smooth', block: 'end' });
  }, [messages.length]);

  async function handleSubmit(e) {
    e.preventDefault();
    const trimmed = text.trim();
    if (!trimmed) return;

    setSending(true);
    setSendError('');
    try {
      await apiRequest(`/api/matches/${matchId}/chat`, {
        method: 'POST',
        token,
        body: { text: trimmed },
      });
      setText('');
    } catch (err) {
      setSendError(err.message);
    } finally {
      setSending(false);
    }
  }

  return (
    <section className="card chat-card" aria-label="Live fan chat">
      <div className="section-head">
        <h2>Fan Chat</h2>
        <span className="muted small">5 msgs / 10s</span>
      </div>

      <div className="chat-messages" role="log" aria-live="polite" aria-relevant="additions">
        {loading ? (
          <p className="muted">Loading chat...</p>
        ) : loadError ? (
          <p className="inline-error" role="alert">
            {loadError}
          </p>
        ) : messages.length === 0 ? (
          <p className="muted empty-state">No messages yet. Start the banter!</p>
        ) : (
          messages.map((m) => (
            <div key={m.id} className="chat-msg">
              <div className="chat-msg-head">
                <strong>{m.userName}</strong>
                <span className="muted tiny">
                  {new Date(m.createdAt).toLocaleTimeString([], {
                    hour: '2-digit',
                    minute: '2-digit',
                  })}
                </span>
              </div>
              <p>{m.text}</p>
            </div>
          ))
        )}
        <div ref={bottomRef} />
      </div>

      {!token ? (
        <button type="button" className="btn-primary" onClick={onOpenAuth}>
          Sign in to chat
        </button>
      ) : (
        <form onSubmit={handleSubmit} className="chat-form">
          <label htmlFor="chat-input" className="sr-only">
            Chat message
          </label>
          <input
            id="chat-input"
            type="text"
            value={text}
            onChange={(e) => setText(e.target.value)}
            placeholder="Say something about the match..."
            maxLength={300}
            disabled={sending}
          />
          <button type="submit" className="btn-primary" disabled={sending || !text.trim()}>
            Send
          </button>
        </form>
      )}

      {sendError && (
        <p className="inline-error" role="alert">
          {sendError}
        </p>
      )}
    </section>
  );
}
