import { useCallback, useEffect, useRef, useState } from 'react';
import { apiRequest } from '../api.js';

function buildWsUrl(matchId, since) {
  const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
  return `${protocol}//${window.location.host}/ws?matchId=${encodeURIComponent(matchId)}&since=${since}`;
}

export function useMatchSocket({
  matchId,
  initialSeq,
  ready,
  onBall,
  onCommentary,
  onChat,
  onPredictionScored,
}) {
  const [status, setStatus] = useState('connecting'); // connecting | live | reconnecting | dropped | error
  const [dropCountdown, setDropCountdown] = useState(0);
  const [recoveryInfo, setRecoveryInfo] = useState(null); // { count, fromSeq, toSeq }

  const wsRef = useRef(null);
  const lastSeqRef = useRef(0);
  const seenSeqsRef = useRef(new Set());
  const manualDropRef = useRef(false);
  const reconnectTimerRef = useRef(null);
  const countdownTimerRef = useRef(null);
  const attemptRef = useRef(0);
  const pendingRecoveryRef = useRef(null); // { fromSeq, expectedCount, receivedSet }

  // Keep latest callbacks in refs so WS doesn't reconnect on every render.
  const callbacksRef = useRef({ onBall, onCommentary, onChat, onPredictionScored });
  useEffect(() => {
    callbacksRef.current = { onBall, onCommentary, onChat, onPredictionScored };
  });

  const clearTimers = useCallback(() => {
    if (reconnectTimerRef.current) {
      clearTimeout(reconnectTimerRef.current);
      reconnectTimerRef.current = null;
    }
    if (countdownTimerRef.current) {
      clearInterval(countdownTimerRef.current);
      countdownTimerRef.current = null;
    }
  }, []);

  const connect = useCallback(() => {
    if (wsRef.current) {
      wsRef.current.onclose = null;
      wsRef.current.close();
      wsRef.current = null;
    }

    const since = lastSeqRef.current;
    const url = buildWsUrl(matchId, since);
    const ws = new WebSocket(url);
    wsRef.current = ws;

    ws.onopen = () => {
      attemptRef.current = 0;
      setStatus('live');
    };

    ws.onmessage = (event) => {
      let msg;
      try {
        msg = JSON.parse(event.data);
      } catch {
        return;
      }

      if (msg.type === 'ball') {
        if (seenSeqsRef.current.has(msg.seq)) return;
        seenSeqsRef.current.add(msg.seq);
        if (msg.seq > lastSeqRef.current) {
          lastSeqRef.current = msg.seq;
        }

        // Track recovered missed balls after simulated drop.
        const pending = pendingRecoveryRef.current;
        if (pending && msg.seq > pending.fromSeq && msg.seq <= pending.targetSeq) {
          pending.received.add(msg.seq);
          setRecoveryInfo({
            count: pending.received.size,
            fromSeq: pending.fromSeq,
            toSeq: pending.targetSeq,
          });
          if (pending.received.size >= pending.expectedCount) {
            pendingRecoveryRef.current = null;
          }
        }

        callbacksRef.current.onBall?.(msg);
      } else if (msg.type === 'commentary') {
        callbacksRef.current.onCommentary?.(msg);
      } else if (msg.type === 'chat') {
        callbacksRef.current.onChat?.(msg);
      } else if (msg.type === 'prediction_scored') {
        callbacksRef.current.onPredictionScored?.(msg);
      }
    };

    ws.onerror = () => {
      setStatus('error');
    };

    ws.onclose = () => {
      wsRef.current = null;
      if (manualDropRef.current) return;

      setStatus('reconnecting');
      const delay = Math.min(1000 * 2 ** attemptRef.current, 5000);
      attemptRef.current += 1;
      reconnectTimerRef.current = setTimeout(() => {
        connect();
      }, delay);
    };
  }, [matchId]);

  useEffect(() => {
    if (!ready) return undefined;

    lastSeqRef.current = initialSeq;
    seenSeqsRef.current = new Set();
    manualDropRef.current = false;
    setStatus('connecting');
    connect();

    return () => {
      manualDropRef.current = true;
      clearTimers();
      if (wsRef.current) {
        wsRef.current.onclose = null;
        wsRef.current.close();
        wsRef.current = null;
      }
    };
  }, [ready, initialSeq, connect, clearTimers]);

  const reconnectAfterDrop = useCallback(async (fromSeq) => {
    clearTimers();
    setDropCountdown(0);
    setStatus('reconnecting');

    try {
      const data = await apiRequest('/api/matches');
      const match = data.matches.find((m) => m.id === matchId);
      const targetSeq = match ? match.lastSeq : fromSeq;
      const expectedCount = Math.max(0, targetSeq - fromSeq);

      if (expectedCount === 0) {
        pendingRecoveryRef.current = null;
        setRecoveryInfo({ count: 0, fromSeq, toSeq: targetSeq });
      } else {
        pendingRecoveryRef.current = {
          fromSeq,
          targetSeq,
          expectedCount,
          received: new Set(),
        };
      }
    } catch {
      pendingRecoveryRef.current = null;
      setRecoveryInfo({ count: 0, fromSeq, toSeq: fromSeq });
    }

    manualDropRef.current = false;
    connect();
  }, [matchId, clearTimers, connect]);

  const simulateNetworkDrop = useCallback(() => {
    if (status === 'dropped') {
      reconnectAfterDrop(lastSeqRef.current);
      return;
    }

    clearTimers();
    const fromSeq = lastSeqRef.current;
    manualDropRef.current = true;
    setRecoveryInfo(null);
    setStatus('dropped');
    setDropCountdown(7);

    if (wsRef.current) {
      wsRef.current.onclose = null;
      wsRef.current.close();
      wsRef.current = null;
    }

    let remaining = 7;
    countdownTimerRef.current = setInterval(() => {
      remaining -= 1;
      setDropCountdown(remaining);
      if (remaining <= 0) {
        reconnectAfterDrop(fromSeq);
      }
    }, 1000);
  }, [status, clearTimers, reconnectAfterDrop]);

  const dismissRecovery = useCallback(() => setRecoveryInfo(null), []);

  return {
    status,
    dropCountdown,
    recoveryInfo,
    simulateNetworkDrop,
    dismissRecovery,
  };
}
