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

interface AdminStats {
  replicaId: string;
  cacheHits: number;
  cacheMisses: number;
  cacheHitRatioPercent: number;
  rateLimitBlocks: number;
  locksAcquired: number;
  bookingsConfirmed: number;
  eventStats: { _id: string; title: string; venue: string; bookedSeats: number; totalSeats: number }[];
}

const API_BASE = import.meta.env.VITE_API_BASE ?? 'http://localhost:5000';
const TAB_USER_ID = 'user_' + Math.random().toString(36).substring(2, 8);

function App() {
  const [view, setView] = useState<'user' | 'admin'>('user');

  // User Booking State
  const [events, setEvents] = useState<EventSummary[]>([]);
  const [selectedEvent, setSelectedEvent] = useState<EventDetail | null>(null);
  const [lockedSeat, setLockedSeat] = useState<string | null>(null);
  const [lockTimer, setLockTimer] = useState<number>(0);
  const [buyerName, setBuyerName] = useState<string>('');
  const [statusMsg, setStatusMsg] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);

  // Live Rate-Limit Countdown Timer
  const [rateLimitTimer, setRateLimitTimer] = useState<number>(0);

  // Admin Auth & Stats State
  const [adminToken, setAdminToken] = useState<string | null>(null);
  const [adminUser, setAdminUser] = useState('');
  const [adminPass, setAdminPass] = useState('');
  const [authError, setAuthError] = useState('');
  const [adminStats, setAdminStats] = useState<AdminStats | null>(null);
  const [autoRefresh, setAutoRefresh] = useState<boolean>(true);
  const [lastSource, setLastSource] = useState<{ source: string; latencyMs: number; replicaId: string }>({
    source: 'INIT',
    latencyMs: 0,
    replicaId: '-'
  });

  // Create Event Form State
  const [newTitle, setNewTitle] = useState('');
  const [newVenue, setNewVenue] = useState('');
  const [newDate, setNewDate] = useState('2027-02-10 19:00');
  const [newPrice, setNewPrice] = useState('2500');
  const [newSeats, setNewSeats] = useState('32');

  useEffect(() => {
    fetchEvents();
  }, []);

  // 30s Seat Lock Countdown
  useEffect(() => {
    if (lockTimer <= 0) {
      if (lockedSeat) {
        setLockedSeat(null);
        setStatusMsg({ type: 'err', text: '⏰ 30s hold expired! Seat released automatically.' });
        if (selectedEvent) fetchEventDetail(selectedEvent._id);
      }
      return;
    }
    const id = setTimeout(() => setLockTimer((t) => t - 1), 1000);
    return () => clearTimeout(id);
  }, [lockTimer, lockedSeat]);

  // Live Rate-Limit Cooldown Timer
  useEffect(() => {
    if (rateLimitTimer <= 0) return;
    const id = setTimeout(() => {
      if (rateLimitTimer === 1) {
        setStatusMsg({ type: 'ok', text: '✅ Rate-limit window reset! Requests allowed again.' });
      }
      setRateLimitTimer((t) => t - 1);
    }, 1000);
    return () => clearTimeout(id);
  }, [rateLimitTimer]);

  // Live Auto-Refresh for Admin Dashboard (every 3s)
  useEffect(() => {
    if (view !== 'admin' || !adminToken || !autoRefresh) return;
    const interval = setInterval(() => {
      fetchAdminStats(adminToken);
    }, 3000);
    return () => clearInterval(interval);
  }, [view, adminToken, autoRefresh]);

  const fetchEvents = async () => {
    try {
      const res = await fetch(`${API_BASE}/api/events`);
      const data = await res.json();
      if (res.status === 429) {
        setRateLimitTimer(data.retryAfterSeconds || 30);
        return;
      }
      setEvents(data.events || []);
      setLastSource({ source: data.source, latencyMs: data.latencyMs, replicaId: data.replicaId });
    } catch {
      setStatusMsg({ type: 'err', text: 'Cannot reach SeatShield API' });
    }
  };

  const fetchEventDetail = async (id: string) => {
    try {
      const res = await fetch(`${API_BASE}/api/events/${id}`);
      const data = await res.json();
      if (res.status === 429) {
        setRateLimitTimer(data.retryAfterSeconds || 30);
        return;
      }
      setSelectedEvent(data.event);
      setLastSource({ source: data.source, latencyMs: data.latencyMs, replicaId: data.replicaId });
    } catch {
      setStatusMsg({ type: 'err', text: 'Error loading seat map' });
    }
  };

  const fetchAdminStats = async (token: string) => {
    try {
      const res = await fetch(`${API_BASE}/api/admin/stats`, {
        headers: { Authorization: `Bearer ${token}` }
      });
      if (res.status === 429) {
        const data = await res.json();
        setRateLimitTimer(data.retryAfterSeconds || 30);
        return;
      }
      if (res.ok) setAdminStats(await res.json());
    } catch { }
  };

  const handleAdminLogin = async (e: React.FormEvent) => {
    e.preventDefault();
    setAuthError('');
    try {
      const res = await fetch(`${API_BASE}/api/admin/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ username: adminUser, password: adminPass })
      });
      const data = await res.json();
      if (!res.ok) {
        setAuthError(data.error || 'Login failed');
        return;
      }
      setAdminToken(data.token);
      setAdminPass('');
      fetchAdminStats(data.token);
    } catch {
      setAuthError('Server unreachable');
    }
  };

  const handleCreateEvent = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!adminToken) return;
    try {
      const res = await fetch(`${API_BASE}/api/admin/events`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${adminToken}`
        },
        body: JSON.stringify({
          title: newTitle,
          venue: newVenue,
          date: newDate,
          price: Number(newPrice),
          totalSeats: Number(newSeats)
        })
      });
      const data = await res.json();
      if (!res.ok) {
        setStatusMsg({ type: 'err', text: data.error });
        return;
      }
      setStatusMsg({ type: 'ok', text: `🎉 ${data.message}` });
      setNewTitle('');
      setNewVenue('');
      fetchAdminStats(adminToken);
      fetchEvents();
    } catch {
      setStatusMsg({ type: 'err', text: 'Failed to create event' });
    }
  };

  const handleResetSeats = async (eventId: string) => {
    if (!adminToken) return;
    const res = await fetch(`${API_BASE}/api/admin/events/${eventId}/reset`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${adminToken}` }
    });
    const data = await res.json();
    if (res.ok) {
      setStatusMsg({ type: 'ok', text: `🔄 ${data.message}` });
      fetchAdminStats(adminToken);
      fetchEvents();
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
      setStatusMsg({ type: 'ok', text: `🟨 Seat ${seat.seatNumber} held for 30s — complete checkout!` });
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
        body: JSON.stringify({ seatNumber: lockedSeat, userId: TAB_USER_ID, userName: buyerName.trim() })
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
    if (!adminToken) return;
    const res = await fetch(`${API_BASE}/api/admin/cache-flush`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${adminToken}` }
    });
    const data = await res.json();
    setStatusMsg({ type: 'ok', text: `🧹 Cache Flushed (${data.keysCleared} keys cleared).` });
    fetchAdminStats(adminToken);
  };

  const handleSimulateBotFlood = async () => {
    setStatusMsg({ type: 'ok', text: '🤖 Sending 32 rapid requests to test Redis Rate Limiter...' });
    for (let i = 0; i < 32; i++) {
      const res = await fetch(`${API_BASE}/api/events`);
      if (res.status === 429) {
        const data = await res.json();
        setRateLimitTimer(data.retryAfterSeconds || 30);
        setStatusMsg(null);
        break;
      }
    }
    if (adminToken) fetchAdminStats(adminToken);
  };

  return (
    <div className="container">
      <header className="header">
        <div>
          <h1>🎟️ SeatShield</h1>
          <p className="sub">Live Event & Concert Ticket Booking</p>
        </div>
        <div className="header-actions">
          <button
            className={view === 'user' ? 'btn-primary-nav' : 'btn-secondary'}
            onClick={() => { setView('user'); setStatusMsg(null); fetchEvents(); }}
          >
            🎟️ Book Tickets
          </button>
          <button
            className={view === 'admin' ? 'btn-primary-nav' : 'btn-secondary'}
            onClick={() => {
              setView('admin');
              setStatusMsg(null);
              if (adminToken) fetchAdminStats(adminToken);
            }}
          >
            {adminToken ? '📊 Admin Stats 🟢' : '🔒 Admin Login'}
          </button>
        </div>
      </header>

      {/* Live Ticking Rate-Limit Cooldown Banner */}
      {rateLimitTimer > 0 && (
        <div className="alert alert-err">
          🛡️ <strong>429 Bot Protection Active!</strong> Redis Rate Limiter is blocking requests — resets in{' '}
          <strong>{rateLimitTimer}s</strong>
        </div>
      )}

      {statusMsg && (
        <div className={`alert ${statusMsg.type === 'ok' ? 'alert-ok' : 'alert-err'}`}>
          {statusMsg.text}
        </div>
      )}

      {/* ================= NORMAL USER HOME SCREEN ================= */}
      {view === 'user' && (
        <>
          {!selectedEvent ? (
            <div>
              <div className="section-top">
                <h2>Upcoming Events</h2>
                <button className="btn-secondary" onClick={fetchEvents}>🔄 Refresh</button>
              </div>
              <div className="events-grid">
                {events.map((ev) => (
                  <div key={ev._id} className="event-card">
                    <h3>{ev.title}</h3>
                    <p className="meta">📍 {ev.venue}</p>
                    <p className="meta">📅 {ev.date}</p>
                    <div className="event-footer">
                      <span className="price">₹{ev.price}</span>
                      <span className="seats-left">{ev.availableSeats} / {ev.totalSeats} seats left</span>
                    </div>
                    <button className="btn-primary" onClick={() => fetchEventDetail(ev._id)}>
                      Select Seats →
                    </button>
                  </div>
                ))}
              </div>
            </div>
          ) : (
            <div className="seat-view">
              <div className="section-top">
                <button
                  className="btn-secondary"
                  onClick={() => { setSelectedEvent(null); setLockedSeat(null); setLockTimer(0); fetchEvents(); }}
                >
                  ← Back to Events
                </button>
                <button className="btn-secondary" onClick={() => fetchEventDetail(selectedEvent._id)}>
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
                        >
                          {seat.seatNumber}
                        </button>
                      );
                    })}
                  </div>
                  <div className="legend">
                    <span><i className="box available"></i> Available</span>
                    <span><i className="box locked"></i> Held (30s)</span>
                    <span><i className="box booked"></i> Booked</span>
                  </div>
                </div>

                <div className="checkout-card">
                  <h3>Checkout</h3>
                  {!lockedSeat ? (
                    <p className="meta">Select any <strong>green</strong> seat to hold it for 30 seconds.</p>
                  ) : (
                    <div>
                      <div className="lock-banner">
                        🔒 Holding Seat <strong>{lockedSeat}</strong> — Expires in <strong>{lockTimer}s</strong>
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
        </>
      )}

      {/* ================= ADMIN STATS PORTAL ================= */}
      {view === 'admin' && (
        <>
          {!adminToken ? (
            <div className="event-card login-box">
              <h2>🔒 Admin Authentication</h2>
              <p className="meta">Sign in with your <code>.env</code> admin credentials to manage events & view Redis telemetry.</p>
              {authError && <div className="alert alert-err">⚠️ {authError}</div>}
              <form onSubmit={handleAdminLogin}>
                <label className="input-label">Username:</label>
                <input type="text" value={adminUser} onChange={(e) => setAdminUser(e.target.value)} required />
                <label className="input-label">Password:</label>
                <input type="password" value={adminPass} onChange={(e) => setAdminPass(e.target.value)} required />
                <button type="submit" className="btn-primary">Unlock Admin Dashboard</button>
              </form>
            </div>
          ) : (
            <div>
              <div className="section-top">
                <h2>📊 Live System Telemetry & Management</h2>
                <div className="header-actions">
                  <button
                    className={autoRefresh ? 'btn-primary-nav' : 'btn-secondary'}
                    onClick={() => setAutoRefresh(!autoRefresh)}
                  >
                    {autoRefresh ? '🟢 Live Poll (3s)' : '⏸️ Poll Paused'}
                  </button>
                  <button className="btn-secondary" onClick={handleFlushCache}>🧹 Flush Redis Cache</button>
                  <button className="btn-danger" onClick={handleSimulateBotFlood}>🤖 Test Bot Rate-Limit</button>
                  <button className="btn-danger" onClick={() => { setAdminToken(null); setAdminStats(null); }}>🚪 Log Out</button>
                </div>
              </div>

              <div className="telemetry-hud">
                <div className="hud-item">
                  <span className="hud-label">LAST READ SOURCE</span>
                  <span className={`hud-val ${lastSource.source === 'REDIS_CACHE' ? 'hit' : 'miss'}`}>
                    {lastSource.source} ({lastSource.latencyMs}ms)
                  </span>
                </div>
                <div className="hud-item">
                  <span className="hud-label">REPLICA ID</span>
                  <span className="hud-val replica">{adminStats?.replicaId || lastSource.replicaId}</span>
                </div>
                <div className="hud-item">
                  <span className="hud-label">CACHE HIT RATIO</span>
                  <span className="hud-val hit">{adminStats?.cacheHitRatioPercent ?? 0}% ({adminStats?.cacheHits ?? 0}H / {adminStats?.cacheMisses ?? 0}M)</span>
                </div>
                <div className="hud-item">
                  <span className="hud-label">LOCKS / BOOKINGS</span>
                  <span className="hud-val">{adminStats?.locksAcquired ?? 0} / {adminStats?.bookingsConfirmed ?? 0}</span>
                </div>
                <div className="hud-item">
                  <span className="hud-label">BOTS BLOCKED (429)</span>
                  <span className="hud-val miss">{adminStats?.rateLimitBlocks ?? 0}</span>
                </div>
              </div>

              <div className="admin-grid">
                {/* Create New Event Form */}
                <div className="event-card">
                  <h3>➕ Create New Event</h3>
                  <form onSubmit={handleCreateEvent} className="create-form">
                    <label className="input-label">Event Title:</label>
                    <input type="text" placeholder="e.g. DevOps Hackathon 2027" value={newTitle} onChange={(e) => setNewTitle(e.target.value)} required />

                    <label className="input-label">Venue:</label>
                    <input type="text" placeholder="e.g. Bengaluru Tech Park" value={newVenue} onChange={(e) => setNewVenue(e.target.value)} required />

                    <div className="form-row">
                      <div>
                        <label className="input-label">Date & Time:</label>
                        <input type="text" value={newDate} onChange={(e) => setNewDate(e.target.value)} required />
                      </div>
                      <div>
                        <label className="input-label">Price (₹):</label>
                        <input type="number" min="0" value={newPrice} onChange={(e) => setNewPrice(e.target.value)} required />
                      </div>
                      <div>
                        <label className="input-label">Seats (8–80):</label>
                        <input type="number" min="8" max="80" value={newSeats} onChange={(e) => setNewSeats(e.target.value)} required />
                      </div>
                    </div>

                    <button type="submit" className="btn-confirm">Publish Event & Bust Cache</button>
                  </form>
                </div>

                {/* Sales Breakdown Table */}
                <div className="event-card">
                  <h3>🎫 Event Ticket Sales Breakdown</h3>
                  <table className="stats-table">
                    <thead>
                      <tr>
                        <th>Event</th>
                        <th>Venue</th>
                        <th>Sold</th>
                        <th>Action</th>
                      </tr>
                    </thead>
                    <tbody>
                      {adminStats?.eventStats.map((e) => (
                        <tr key={e._id}>
                          <td><strong>{e.title}</strong></td>
                          <td>{e.venue}</td>
                          <td>{e.bookedSeats} / {e.totalSeats}</td>
                          <td>
                            <button className="btn-secondary" onClick={() => handleResetSeats(e._id)}>
                              🔄 Reset
                            </button>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            </div>
          )}
        </>
      )}
    </div>
  );
}

export default App;