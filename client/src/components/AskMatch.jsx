import { useEffect, useRef, useState } from 'react';
import { apiRequest } from '../api.js';

const SUGGESTIONS = [
  'Who is the top scorer?',
  'How many wickets have fallen?',
  'Who will win?',
  "What is the captain's age?",
];

function getSpeechRecognitionCtor() {
  if (typeof window === 'undefined') return null;
  return window.SpeechRecognition || window.webkitSpeechRecognition || null;
}

function getSpeechErrorMessage(errorCode) {
  switch (errorCode) {
    case 'not-allowed':
    case 'service-not-allowed':
      return 'Microphone permission was denied. Allow mic access in your browser settings to use voice.';
    case 'no-speech':
      return 'No speech detected. Tap the mic and try speaking clearly.';
    case 'audio-capture':
      return 'No microphone was found on this device.';
    case 'network':
      return 'Speech recognition network error. Try again or type your question.';
    case 'aborted':
      return '';
    default:
      return 'Voice input failed. Please try again or type your question.';
  }
}

export default function AskMatch({ matchId, token, onOpenAuth }) {
  const [question, setQuestion] = useState('');
  const [history, setHistory] = useState([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [listening, setListening] = useState(false);
  const [voiceError, setVoiceError] = useState('');

  const speechSupported = Boolean(getSpeechRecognitionCtor());
  const recognitionRef = useRef(null);

  useEffect(() => {
    return () => {
      try {
        recognitionRef.current?.abort();
      } catch {
        // ignore
      }
      recognitionRef.current = null;
    };
  }, []);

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

  function handleMicClick() {
    setVoiceError('');
    setError('');

    if (listening) {
      recognitionRef.current?.stop();
      setListening(false);
      return;
    }

    const SpeechRecognition = getSpeechRecognitionCtor();
    if (!SpeechRecognition) return;

    try {
      const recognition = new SpeechRecognition();
      recognition.lang = 'en-IN';
      recognition.interimResults = false;
      recognition.maxAlternatives = 1;
      recognitionRef.current = recognition;

      recognition.onstart = () => {
        setListening(true);
      };

      recognition.onresult = (event) => {
        const transcript = event.results?.[0]?.[0]?.transcript?.trim() || '';
        if (transcript) {
          setQuestion(transcript);
          ask(transcript);
        } else {
          setVoiceError('Could not hear a question. Please try again.');
        }
      };

      recognition.onerror = (event) => {
        const msg = getSpeechErrorMessage(event.error);
        if (msg) setVoiceError(msg);
        setListening(false);
      };

      recognition.onend = () => {
        setListening(false);
        recognitionRef.current = null;
      };

      recognition.start();
    } catch {
      setListening(false);
      setVoiceError('Could not start voice input. Please try again or type your question.');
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
            disabled={loading || listening}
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
        {speechSupported && (
          <button
            type="button"
            className={`mic-btn ${listening ? 'listening' : ''}`}
            onClick={handleMicClick}
            disabled={loading}
            aria-label={listening ? 'Stop voice input' : 'Ask with voice'}
            aria-pressed={listening}
            title={listening ? 'Stop listening' : 'Ask with voice'}
          >
            <svg
              width="18"
              height="18"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="2"
              strokeLinecap="round"
              strokeLinejoin="round"
              aria-hidden="true"
            >
              <path d="M12 2a3 3 0 0 0-3 3v7a3 3 0 0 0 6 0V5a3 3 0 0 0-3-3Z" />
              <path d="M19 10v2a7 7 0 0 1-14 0v-2" />
              <line x1="12" x2="12" y1="19" y2="22" />
            </svg>
          </button>
        )}
        <button type="submit" className="btn-primary" disabled={loading || !question.trim()}>
          {loading ? 'Asking...' : 'Ask'}
        </button>
      </form>

      {listening && (
        <p className="listening-status" role="status" aria-live="polite">
          Listening... speak your question now (tap the mic again to stop).
        </p>
      )}

      {(voiceError || error) && (
        <p className="inline-error" role="alert">
          {voiceError || error}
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
