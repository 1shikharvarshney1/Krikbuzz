import { useCallback, useEffect, useState } from 'react';
import { apiRequest, clearAuth, getStoredAuth, saveAuth } from './api.js';
import AskMatch from './components/AskMatch.jsx';
import AuthModal from './components/AuthModal.jsx';
import BallFeed from './components/BallFeed.jsx';
import Chat from './components/Chat.jsx';
import Leaderboard from './components/Leaderboard.jsx';
import Predictions from './components/Predictions.jsx';
import Scorecard from './components/Scorecard.jsx';
import Scoreboard from './components/Scoreboard.jsx';
import { useMatchSocket } from './hooks/useMatchSocket.js';

const MATCH_ID = 'demo';

const TABS = [
  { id: 'feed', label: 'Feed' },
  { id: 'scorecard', label: 'Scorecard' },
  { id: 'predict', label: 'Predict' },
  { id: 'leaderboard', label: 'Leaders' },
  { id: 'chat', label: 'Chat' },
  { id: 'ask', label: 'Ask' },
];

export default function App() {
  const [auth, setAuth] = useState(() => getStoredAuth());
  const [authModalOpen, setAuthModalOpen] = useState(false);

  const [activeTab, setActiveTab] = useState('feed');
  const [match, setMatch] = useState(null);
  const [balls, setBalls] = useState([]);
  const [initialSeq, setInitialSeq] = useState(0);
  const [socketReady, setSocketReady] = useState(false);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState('');

  const [chatMessages, setChatMessages] = useState([]);
  const [chatLoading, setChatLoading] = useState(true);
  const [chatError, setChatError] = useState('');

  const [refreshKey, setRefreshKey] = useState(0);
  const [simulating, setSimulating] = useState(false);
  const [toast, setToast] = useState('');

  // Initial load: fetch current innings' balls only, then start WS at the latest seq (not 0).
  const bootstrap = useCallback(async () => {
    setLoading(true);
    setLoadError('');
    try {
      const matchData = await apiRequest('/api/matches');
      const demo = matchData.matches.find((m) => m.id === MATCH_ID);
      if (!demo) {
        throw new Error('Demo match not found');
      }
      setMatch(demo);

      // Load ONLY the current innings' balls for a new visitor.
      const ballsData = await apiRequest(
        `/api/matches/${MATCH_ID}/balls?since=0&loop=${demo.loop}&innings=${demo.innings}`
      );
      const loadedBalls = ballsData.balls || [];
      setBalls(loadedBalls);

      const latestSeq = loadedBalls.reduce(
        (max, b) => Math.max(max, b.seq),
        demo.lastSeq || 0
      );
      setInitialSeq(latestSeq);
      setSocketReady(true);
    } catch (err) {
      setLoadError(err.message);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    bootstrap();
  }, [bootstrap]);

  useEffect(() => {
    apiRequest(`/api/matches/${MATCH_ID}/chat`)
      .then((data) => setChatMessages(data.messages || []))
      .catch((err) => setChatError(err.message))
      .finally(() => setChatLoading(false));
  }, []);

  const showToast = useCallback((msg) => {
    setToast(msg);
    setTimeout(() => setToast((curr) => (curr === msg ? '' : curr)), 4000);
  }, []);

  const handleBall = useCallback((ball) => {
    setBalls((prev) => {
      if (prev.some((b) => b.seq === ball.seq)) return prev;

      // Reset displayed innings list cleanly when a new loop starts.
      const isNewLoop = prev.length > 0 && ball.loop > prev[prev.length - 1].loop;
      return isNewLoop ? [ball] : [...prev, ball];
    });

    setMatch((prev) => {
      if (!prev) return prev;
      // Keep scoreboard live from ball payload; refresh full summary on over/innings change.
      if (
        ball.inningsComplete ||
        ball.matchComplete ||
        ball.loop !== prev.loop ||
        ball.innings !== prev.innings ||
        ball.ballInOver === 6
      ) {
        apiRequest('/api/matches')
          .then((d) => {
            const updated = d.matches.find((m) => m.id === MATCH_ID);
            if (updated) setMatch(updated);
          })
          .catch(() => {});
      }

      return {
        ...prev,
        loop: ball.loop,
        innings: ball.innings,
        runs: ball.score.runs,
        wickets: ball.score.wickets,
        overs: ball.score.overs,
        runRate: ball.score.runRate,
        lastSeq: Math.max(prev.lastSeq || 0, ball.seq),
        striker: ball.batter,
        nonStriker: ball.nonStriker,
        bowler: ball.bowler,
      };
    });

    // Bump refresh key on start of a new over or innings so Predictions locks/advances immediately.
    if (ball.ballInOver === 1 || ball.inningsComplete || ball.matchComplete) {
      setRefreshKey((k) => k + 1);
    }
  }, []);

  const handleCommentary = useCallback((msg) => {
    setBalls((prev) =>
      prev.map((b) => (b.seq === msg.seq ? { ...b, commentary: msg.commentary } : b))
    );
  }, []);

  const handleChat = useCallback((msg) => {
    setChatMessages((prev) => {
      if (prev.some((m) => m.id === msg.id)) return prev;
      return [...prev, msg];
    });
  }, []);

  const handlePredictionScored = useCallback(
    (summary) => {
      setRefreshKey((k) => k + 1);
      showToast(
        `Over ${summary.over} scored: ${summary.actualRuns} runs (${summary.actualBucket})`
      );
    },
    [showToast]
  );

  const { status: wsStatus, dropCountdown, recoveryInfo, simulateNetworkDrop, dismissRecovery } =
    useMatchSocket({
      matchId: MATCH_ID,
      initialSeq,
      ready: socketReady,
      onBall: handleBall,
      onCommentary: handleCommentary,
      onChat: handleChat,
      onPredictionScored: handlePredictionScored,
    });

  async function handleAdminSimulate() {
    if (!auth.token) return;
    setSimulating(true);
    try {
      await apiRequest(`/api/matches/${MATCH_ID}/simulate`, {
        method: 'POST',
        token: auth.token,
      });
    } catch (err) {
      showToast(err.message);
    } finally {
      setSimulating(false);
    }
  }

  function handleAuthSuccess(token, user) {
    saveAuth(token, user);
    setAuth({ token, user });
    setRefreshKey((k) => k + 1);
  }

  function handleLogout() {
    clearAuth();
    setAuth({ token: '', user: null });
  }

  return (
    <div className="app-shell">
      <header className="topbar">
        <div className="brand">
          <span className="brand-mark" aria-hidden="true">KB</span>
          <div>
            <h1>Krikbuzz Live</h1>
            <p className="muted tiny">Real-time cricket match centre</p>
          </div>
        </div>

        <div className="auth-bar">
          {auth.user ? (
            <>
              <span className="user-pill">
                {auth.user.name}
                {auth.user.role === 'admin' && <span className="role-tag">admin</span>}
              </span>
              <button type="button" className="btn-link" onClick={handleLogout}>
                Sign out
              </button>
            </>
          ) : (
            <button type="button" className="btn-secondary" onClick={() => setAuthModalOpen(true)}>
              Sign in
            </button>
          )}
        </div>
      </header>

      <main className="main-content">
        {loadError && !match ? (
          <section className="card">
            <p className="inline-error" role="alert">
              {loadError}
            </p>
            <button type="button" className="btn-primary" onClick={bootstrap}>
              Retry
            </button>
          </section>
        ) : (
          <Scoreboard
            match={match}
            wsStatus={wsStatus}
            dropCountdown={dropCountdown}
            recoveryInfo={recoveryInfo}
            onSimulateDrop={simulateNetworkDrop}
            onDismissRecovery={dismissRecovery}
            isAdmin={auth.user?.role === 'admin'}
            onAdminSimulate={handleAdminSimulate}
            simulating={simulating}
          />
        )}

        {toast && (
          <div className="toast" role="status" aria-live="polite">
            {toast}
          </div>
        )}

        <nav className="tabs" role="tablist" aria-label="Match sections">
          {TABS.map((tab) => (
            <button
              key={tab.id}
              type="button"
              role="tab"
              id={`tab-${tab.id}`}
              aria-controls={`panel-${tab.id}`}
              aria-selected={activeTab === tab.id}
              className={`tab-btn ${activeTab === tab.id ? 'active' : ''}`}
              onClick={() => setActiveTab(tab.id)}
            >
              {tab.label}
            </button>
          ))}
        </nav>

        <div
          id={`panel-${activeTab}`}
          role="tabpanel"
          aria-labelledby={`tab-${activeTab}`}
          className="tab-panel"
        >
          {activeTab === 'feed' && (
            <BallFeed balls={balls} loading={loading} error={loadError} />
          )}
          {activeTab === 'scorecard' && <Scorecard balls={balls} match={match} />}
          {activeTab === 'predict' && (
            <Predictions
              matchId={MATCH_ID}
              token={auth.token}
              refreshKey={refreshKey}
              onOpenAuth={() => setAuthModalOpen(true)}
              onPredictionSaved={() => setRefreshKey((k) => k + 1)}
            />
          )}
          {activeTab === 'leaderboard' && (
            <Leaderboard
              matchId={MATCH_ID}
              refreshKey={refreshKey}
              currentUserId={auth.user?.id}
            />
          )}
          {activeTab === 'chat' && (
            <Chat
              matchId={MATCH_ID}
              token={auth.token}
              messages={chatMessages}
              loading={chatLoading}
              error={chatError}
              onOpenAuth={() => setAuthModalOpen(true)}
            />
          )}
          {activeTab === 'ask' && (
            <AskMatch
              matchId={MATCH_ID}
              token={auth.token}
              onOpenAuth={() => setAuthModalOpen(true)}
            />
          )}
        </div>
      </main>

      {authModalOpen && (
        <AuthModal
          onClose={() => setAuthModalOpen(false)}
          onAuthSuccess={handleAuthSuccess}
        />
      )}
    </div>
  );
}
