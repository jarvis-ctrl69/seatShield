import { useState, useEffect } from 'react';
import './App.css';

interface Seat {
  seatNumber: string;
  status: 'available' | 'locked' | 'booked';
  bookedBy?: string | null;
  lockedBy?: string | null;
}

interface EventSummary {
  _id: string;
  title: string;
  venue: string;
  date: string;
  price: number;
  availableSeats: number;
  totalSeats: number;
}

interface EventDetail extends EventSummary {
  seats: Seat[];
}

interface Telemetry {
  source: string;
  latencyMs: number;
  replicaId: string;
  cacheHitRatioPercent: number;
  rateLimitBlocks: number;
}

const API_BASE = import.meta.env.VITE_API_BASE ?? 'http://localhost:5000';

// Unique browser-tab user ID to test multi-tab distributed locking
const TAB_USER_ID = 'user_' + Math.random().toString(36).substring(2, 8);

function App() {
  const [events, setEvents] = useState<EventSummary[]>([]);
  const [selectedEvent, setSelectedEvent] = useState<EventDetail | null>(null);
  const [telemetry, setTelemetry] = useState<Telemetry>({
    source: 'INIT',
    latencyMs: 0,
    replicaId: 'connecting...',
    cacheHitRatioPercent: 0,
    rateLimitBlocks: 0
  });

  // Checkout / Lock State
  const [lockedSeat, setLockedSeat] = useState<string | null>(null);
  const [lockTimer, setLockTimer] = useState<number>(0);
  const [buyerName, setBuyerName] = useState<string>('');
  const [statusMsg, setStatusMsg] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);

  useEffect(() => {
    fetchEvents();
  }, []);

  // Countdown timer for active 30s Redis seat lock
  useEffect(() => {
    if (lockTimer <= 0) {
      if (lockedSeat) {
        setLockedSeat(null);
        setStatusMsg({ type: 'err', text: '⏰ 30s Redis lock expired! Seat released automatically.' });
        if (selectedEvent) fetchEventDetail(selectedEvent._id);
      }
      return;
    }
    const id = setTimeout(() => setLockTimer((t) => t - 1), 1000);
    return () => clearTimeout(id);
  }, [lockTimer, lockedSeat]);

  const fetchMetrics = async () => {
    try {
      const res = await fetch(`${API_BASE}/metrics`);
      const data = await res.json();
      setTelemetry((prev) => ({
        ...prev,
        cacheHitRatioPercent: data.cacheHitRatioPercent ?? 0,
        rateLimitBlocks: data.rateLimitBlocks ?? 0
      }));
    } catch { }
  };

  const fetchEvents = async () => {
    try {
      const res = await fetch(`${API_BASE}/api/events`);
      const data = await res.json();
      if (res.status === 429) {
        setStatusMsg({ type: 'err', text: `🛡️ ${data.error}` });
        fetchMetrics();
        return;
      }
      setEvents(data.events || []);
      setTelemetry((prev) => ({
        ...prev,
        source: data.source,
        latencyMs: data.latencyMs,
        replicaId: data.replicaId
      }));
      fetchMetrics();
    } catch {
      setStatusMsg({ type: 'err', text: 'Cannot reach SeatShield API' });
    }
  };

  const fetchEventDetail = async (id: string) => {
    try {
      const res = await fetch(`${API_BASE}/api/events/${id}`);
      const data = await res.json();
      if (res.status === 429) {
        setStatusMsg({ type: 'err', text: `🛡️ ${data.error}` });
        fetchMetrics();
        return;
      }
      setSelectedEvent(data.event);
      setTelemetry((prev) => ({
        ...prev,
        source: data.source,
        latencyMs: data.latencyMs,
        replicaId: data.replicaId
      }));
      fetchMetrics();
    } catch {
      setStatusMsg({ type: 'err', text: 'Error loading seat map' });
    }
  };

  const handleSeatClick = async (seat: Seat) => {
    if (!selectedEvent || seat.status === 'booked') return;
    setStatusMsg(null);

    try {
      const res = await fetch(`${API_BASE}/api/events/${selectedEvent._id}/lock`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ seatNumber: seat.seatNumber, userId: TAB_USER_ID })
      });
      const data = await res.json();

      if (!res.ok) {
        setStatusMsg({ type: 'err', text: `🔒 ${data.error}` });
        fetchEventDetail(selectedEvent._id);
        return;
      }

      setLockedSeat(seat.seatNumber);
      setLockTimer(data.ttlSeconds || 30);
      setStatusMsg({ type: 'ok', text: `🟨 Seat ${seat.seatNumber} locked via Redis for 30s!` });
      fetchEventDetail(selectedEvent._id);
    } catch {
      setStatusMsg({ type: 'err', text: 'Lock request failed' });
    }
  };

  const handleConfirmBooking = async () => {
    if (!selectedEvent || !lockedSeat) return;
    if (!buyerName.trim()) {
      setStatusMsg({ type: 'err', text: 'Please enter your name to confirm booking' });
      return;
    }

    try {
      const res = await fetch(`${API_BASE}/api/events/${selectedEvent._id}/book`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          seatNumber: lockedSeat,
          userId: TAB_USER_ID,
          userName: buyerName.trim()
        })
      });
      const data = await res.json();

      if (!res.ok) {
        setStatusMsg({ type: 'err', text: data.error });
        return;
      }

      setStatusMsg({ type: 'ok', text: `🎉 ${data.message}` });
      setLockedSeat(null);
      setLockTimer(0);
      setBuyerName('');
      fetchEventDetail(selectedEvent._id);
    } catch {
      setStatusMsg({ type: 'err', text: 'Booking failed' });
    }
  };

  const handleFlushCache = async () => {
    const res = await fetch(`${API_BASE}/api/admin/cache-flush`, { method: 'POST' });
    const data = await res.json();
    setStatusMsg({
      type: 'ok',
      text: `🧹 Cache Flushed (${data.keysCleared} keys cleared). Next load will hit MongoDB!`
    });
    if (selectedEvent) fetchEventDetail(selectedEvent._id);
    else fetchEvents();
  };

  const handleSimulateBotFlood = async () => {
    setStatusMsg({ type: 'ok', text: '🤖 Sending 32 rapid requests to test Redis Rate Limiter...' });
    let blocked = false;
    for (let i = 0; i < 32; i++) {
      const res = await fetch(`${API_BASE}/api/events`);
      if (res.status === 429) {
        const data = await res.json();
        setStatusMsg({ type: 'err', text: `🛡️ 429 Blocked! ${data.error} (Wait ${data.retryAfterSeconds}s)` });
        blocked = true;
        break;
      }
    }
    if (!blocked) fetchEvents();
    fetchMetrics();
  };

  return (
    <div className="container">
      {/* Header */}
      <header className="header">
        <div>
          <h1>🎟️ SeatShield</h1>
          <p className="sub">High-Concurrency MERN Booking Engine • Redis Locks & Rate Limiting</p>
        </div>
        <div className="header-actions">
          <button className="btn-secondary" onClick={handleFlushCache}>
            🧹 Flush Redis Cache
          </button>
          <button className="btn-danger" onClick={handleSimulateBotFlood}>
            🤖 Test Bot Rate-Limit
          </button>
        </div>
      </header>

      {/* Live DevOps Telemetry HUD */}
      <div className="telemetry-hud">
        <div className="hud-item">
          <span className="hud-label">DATA SOURCE</span>
          <span className={`hud-val ${telemetry.source === 'REDIS_CACHE' ? 'hit' : 'miss'}`}>
            {telemetry.source === 'REDIS_CACHE' ? '⚡ REDIS CACHE HIT' : `🐢 ${telemetry.source}`}
          </span>
        </div>
        <div className="hud-item">
          <span className="hud-label">API LATENCY</span>
          <span className="hud-val">{telemetry.latencyMs} ms</span>
        </div>
        <div className="hud-item">
          <span className="hud-label">SERVED BY REPLICA</span>
          <span className="hud-val replica">{telemetry.replicaId}</span>
        </div>
        <div className="hud-item">
          <span className="hud-label">CACHE HIT RATIO</span>
          <span className="hud-val">{telemetry.cacheHitRatioPercent}%</span>
        </div>
        <div className="hud-item">
          <span className="hud-label">TAB SESSION ID</span>
          <span className="hud-val">{TAB_USER_ID}</span>
        </div>
      </div>

      {statusMsg && (
        <div className={`alert ${statusMsg.type === 'ok' ? 'alert-ok' : 'alert-err'}`}>
          {statusMsg.text}
        </div>
      )}

      {/* Screen 1: Event Lobby */}
      {!selectedEvent && (
        <div>
          <div className="section-top">
            <h2>Upcoming High-Demand Events</h2>
            <button className="btn-secondary" onClick={fetchEvents}>
              🔄 Refresh (Test Cache)
            </button>
          </div>
          <div className="events-grid">
            {events.map((ev) => (
              <div key={ev._id} className="event-card">
                <h3>{ev.title}</h3>
                <p className="meta">📍 {ev.venue}</p>
                <p className="meta">📅 {ev.date}</p>
                <div className="event-footer">
                  <span className="price">₹{ev.price}</span>
                  <span className="seats-left">
                    {ev.availableSeats} / {ev.totalSeats} seats left
                  </span>
                </div>
                <button
                  className="btn-primary"
                  onClick={() => fetchEventDetail(ev._id)}
                >
                  Select Seats →
                </button>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* Screen 2: Interactive Seat Map */}
      {selectedEvent && (
        <div className="seat-view">
          <div className="section-top">
            <button
              className="btn-secondary"
              onClick={() => {
                setSelectedEvent(null);
                setLockedSeat(null);
                setLockTimer(0);
                fetchEvents();
              }}
            >
              ← Back to Events
            </button>
            <button
              className="btn-secondary"
              onClick={() => fetchEventDetail(selectedEvent._id)}
            >
              🔄 Sync Seat Map
            </button>
          </div>

          <div className="seat-layout">
            <div className="seat-map-card">
              <h2>{selectedEvent.title}</h2>
              <p className="meta">📍 {selectedEvent.venue} • ₹{selectedEvent.price} / seat</p>

              <div className="stage">STAGE / SCREEN THIS WAY</div>

              <div className="seat-grid">
                {selectedEvent.seats.map((seat) => {
                  const isMine = seat.status === 'locked' && seat.lockedBy === TAB_USER_ID;
                  return (
                    <button
                      key={seat.seatNumber}
                      disabled={seat.status === 'booked'}
                      onClick={() => handleSeatClick(seat)}
                      className={`seat ${seat.status} ${isMine ? 'mine' : ''}`}
                      title={
                        seat.status === 'booked'
                          ? `Booked by ${seat.bookedBy}`
                          : seat.status === 'locked'
                            ? 'Locked during checkout'
                            : 'Available'
                      }
                    >
                      {seat.seatNumber}
                    </button>
                  );
                })}
              </div>

              <div className="legend">
                <span><i className="box available"></i> Available</span>
                <span><i className="box locked"></i> Locked (30s Redis)</span>
                <span><i className="box booked"></i> Booked (MongoDB)</span>
              </div>
            </div>

            {/* Checkout Box */}
            <div className="checkout-card">
              <h3>Checkout</h3>
              {!lockedSeat ? (
                <p className="meta">
                  Click any <strong>green</strong> seat to acquire a 30-second distributed Redis lock.
                </p>
              ) : (
                <div>
                  <div className="lock-banner">
                    🔒 Holding Seat <strong>{lockedSeat}</strong> — Expires in{' '}
                    <strong>{lockTimer}s</strong>
                  </div>
                  <label className="input-label">Attendee Name:</label>
                  <input
                    type="text"
                    placeholder="Enter your full name..."
                    value={buyerName}
                    onChange={(e) => setBuyerName(e.target.value)}
                  />
                  <button className="btn-confirm" onClick={handleConfirmBooking}>
                    Confirm Booking (₹{selectedEvent.price})
                  </button>
                </div>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

export default App;