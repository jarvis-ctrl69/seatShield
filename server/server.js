const express = require('express');
const cors = require('cors');
const mongoose = require('mongoose');
const Redis = require('ioredis');
const os = require('os');
const jwt = require('jsonwebtoken');
require('dotenv').config();

const Event = require('./models/Event');

const app = express();
const PORT = process.env.PORT || 5000;
const MONGO_URI = process.env.MONGO_URI || 'mongodb://localhost:27017/seatshield';
const REDIS_URL = process.env.REDIS_URL || 'redis://localhost:6379';
const REPLICA_ID = process.env.REPLICA_ID || os.hostname();
const APP_VERSION = 'v1.0.0';

const JWT_SECRET = process.env.JWT_SECRET || 'fallback_dev_secret';
const ADMIN_USER = process.env.ADMIN_USER;
const ADMIN_PASS = process.env.ADMIN_PASS;

app.use(cors());
app.use(express.json());

// Connect to Redis
const redis = new Redis(REDIS_URL);
redis.on('connect', () => console.log(`[${REPLICA_ID}] Connected to Redis`));
redis.on('error', (err) => console.error('Redis Error:', err.message));

// In-memory telemetry counters for /metrics
const metrics = {
    cacheHits: 0,
    cacheMisses: 0,
    rateLimitBlocks: 0,
    locksAcquired: 0,
    bookingsConfirmed: 0
};

// ==========================================
// 1. HELPER: Generate 32 Seats (A1..D8) & Seed DB
// ==========================================
function generateSeats(totalSeats = 32) {
    const count = Math.max(8, Math.min(80, parseInt(totalSeats) || 32));
    const seats = [];
    for (let i = 0; i < count; i++) {
        const rowLetter = String.fromCharCode(65 + Math.floor(i / 8)); // A, B, C...
        const seatNum = (i % 8) + 1;
        seats.push({ seatNumber: `${rowLetter}${seatNum}`, status: 'available' });
    }
    return seats;
}

async function seedEventsIfEmpty() {
    // Distributed Redis lock prevents api-1 & api-2 from double-seeding on startup
    const lock = await redis.set('lock:seed-db', REPLICA_ID, 'EX', 15, 'NX');
    if (!lock) return;

    const count = await Event.countDocuments();
    if (count === 0) {
        await Event.insertMany([
            {
                title: 'Coldplay: Music of the Spheres',
                venue: 'DY Patil Stadium, Mumbai',
                date: '2026-12-28 19:00',
                price: 4500,
                seats: generateSeats()
            },
            {
                title: 'IPL 2027 Grand Finale — VIP Stand',
                venue: 'Narendra Modi Stadium, Ahmedabad',
                date: '2027-01-15 19:30',
                price: 6000,
                seats: generateSeats()
            },
            {
                title: 'Cloud & DevOps Summit Keynote',
                venue: 'BIEC Convention Center, Bengaluru',
                date: '2027-01-08 10:00',
                price: 1500,
                seats: generateSeats()
            }
        ]);
        console.log(`[${REPLICA_ID}] Seeded 3 initial events into MongoDB`);
    }
}

// ==========================================
// 2. REDIS RATE LIMITER MIDDLEWARE (Anti-Bot)
// ==========================================
const RATE_LIMIT_MAX = 30;      // max requests
const RATE_LIMIT_WINDOW = 30;   // per 30 seconds

async function rateLimiter(req, res, next) {
    try {
        const clientIp = req.headers['x-real-ip'] || req.ip || 'local';
        const key = `ratelimit:${clientIp}`;
        const current = await redis.incr(key);

        if (current === 1) {
            await redis.expire(key, RATE_LIMIT_WINDOW);
        }

        const remaining = Math.max(0, RATE_LIMIT_MAX - current);
        res.setHeader('X-RateLimit-Limit', RATE_LIMIT_MAX);
        res.setHeader('X-RateLimit-Remaining', remaining);

        if (current > RATE_LIMIT_MAX) {
            metrics.rateLimitBlocks++;
            return res.status(429).json({
                error: 'Too many requests! Bot protection triggered (Redis Rate Limiter).',
                retryAfterSeconds: await redis.ttl(key),
                replicaId: REPLICA_ID
            });
        }
        next();
    } catch (err) {
        next();
    }
}

app.use('/api', rateLimiter);

// ==========================================
// 3. DEVOPS OBSERVABILITY ENDPOINTS
// ==========================================
app.get('/health', async (req, res) => {
    const mongoOk = mongoose.connection.readyState === 1;
    let redisOk = false;
    try {
        redisOk = (await redis.ping()) === 'PONG';
    } catch { }

    const healthy = mongoOk && redisOk;
    res.status(healthy ? 200 : 503).json({
        status: healthy ? 'HEALTHY' : 'DEGRADED',
        version: APP_VERSION,
        replicaId: REPLICA_ID,
        services: {
            mongodb: mongoOk ? 'UP' : 'DOWN',
            redis: redisOk ? 'UP' : 'DOWN'
        }
    });
});

app.get('/metrics', (req, res) => {
    const totalReads = metrics.cacheHits + metrics.cacheMisses;
    const hitRatio = totalReads > 0 ? Math.round((metrics.cacheHits / totalReads) * 100) : 0;
    res.json({
        replicaId: REPLICA_ID,
        ...metrics,
        cacheHitRatioPercent: hitRatio
    });
});

// ==========================================
// 3.5 ADMIN AUTH & PROTECTED STATS
// ==========================================
function requireAdmin(req, res, next) {
    const authHeader = req.headers['authorization'];
    const token = authHeader && authHeader.split(' ')[1];
    if (!token) return res.status(401).json({ error: 'Admin login required' });

    jwt.verify(token, JWT_SECRET, (err, decoded) => {
        if (err || decoded.role !== 'admin') {
            return res.status(403).json({ error: 'Invalid or expired admin token' });
        }
        req.admin = decoded;
        next();
    });
}

app.post('/api/admin/login', (req, res) => {
    const { username, password } = req.body;
    if (!ADMIN_USER || !ADMIN_PASS) {
        return res.status(500).json({ error: 'Admin credentials not configured in .env' });
    }
    if (username !== ADMIN_USER || password !== ADMIN_PASS) {
        return res.status(401).json({ error: 'Invalid admin credentials' });
    }

    const token = jwt.sign({ username, role: 'admin' }, JWT_SECRET, { expiresIn: '2h' });
    res.json({ message: 'Admin authenticated', token, username });
});

app.get('/api/admin/stats', requireAdmin, async (req, res) => {
    try {
        const totalReads = metrics.cacheHits + metrics.cacheMisses;
        const hitRatio = totalReads > 0 ? Math.round((metrics.cacheHits / totalReads) * 100) : 0;
        const events = await Event.find({}, 'title venue seats.status').lean();
        const eventStats = events.map((e) => {
            const booked = e.seats.filter((s) => s.status === 'booked').length;
            return {
                _id: e._id,
                title: e.title,
                venue: e.venue,
                bookedSeats: booked,
                totalSeats: e.seats.length
            };
        });

        res.json({
            replicaId: REPLICA_ID,
            ...metrics,
            cacheHitRatioPercent: hitRatio,
            eventStats
        });
        // Create a new Event (Admin Only) + invalidate Redis list cache
        app.post('/api/admin/events', requireAdmin, async (req, res) => {
            try {
                const { title, venue, date, price, totalSeats } = req.body;
                if (!title || !venue || !date || !price) {
                    return res.status(400).json({ error: 'title, venue, date, and price are required' });
                }

                const newEvent = await Event.create({
                    title,
                    venue,
                    date,
                    price: Number(price),
                    seats: generateSeats(totalSeats)
                });

                await redis.del('events:all');
                res.status(201).json({
                    message: `Event "${title}" created with ${newEvent.seats.length} seats!`,
                    event: newEvent,
                    replicaId: REPLICA_ID
                });
            } catch (err) {
                res.status(500).json({ error: err.message });
            }
        });

        // Reset all seats in an event back to available (Admin Only)
        app.post('/api/admin/events/:id/reset', requireAdmin, async (req, res) => {
            try {
                const event = await Event.findById(req.params.id);
                if (!event) return res.status(404).json({ error: 'Event not found' });

                event.seats = event.seats.map((s) => ({ seatNumber: s.seatNumber, status: 'available', bookedBy: null, bookedAt: null }));
                await event.save();

                const lockKeys = await redis.keys(`lock:${event._id}:*`);
                if (lockKeys.length > 0) await redis.del(...lockKeys);
                await redis.del(`event:${event._id}`, 'events:all');

                res.json({ message: `All seats reset for "${event.title}"`, replicaId: REPLICA_ID });
            } catch (err) {
                res.status(500).json({ error: err.message });
            }
        });
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

// ==========================================
// 4. EVENT & SEAT ROUTES (Cache-Aside + Locks)
// ==========================================

app.get('/api/events', async (req, res) => {
    const start = Date.now();
    const cacheKey = 'events:all';

    try {
        const cached = await redis.get(cacheKey);
        if (cached) {
            metrics.cacheHits++;
            return res.json({
                source: 'REDIS_CACHE',
                latencyMs: Date.now() - start,
                replicaId: REPLICA_ID,
                events: JSON.parse(cached)
            });
        }

        metrics.cacheMisses++;
        const events = await Event.find({}, 'title venue date price seats.status').lean();
        const summary = events.map((e) => ({
            _id: e._id,
            title: e.title,
            venue: e.venue,
            date: e.date,
            price: e.price,
            availableSeats: e.seats.filter((s) => s.status === 'available').length,
            totalSeats: e.seats.length
        }));

        await redis.set(cacheKey, JSON.stringify(summary), 'EX', 60);

        res.json({
            source: 'MONGODB',
            latencyMs: Date.now() - start,
            replicaId: REPLICA_ID,
            events: summary
        });
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

app.get('/api/events/:id', async (req, res) => {
    const start = Date.now();
    const eventId = req.params.id;
    const cacheKey = `event:${eventId}`;

    try {
        let eventData;
        let source = 'REDIS_CACHE';

        const cached = await redis.get(cacheKey);
        if (cached) {
            metrics.cacheHits++;
            eventData = JSON.parse(cached);
        } else {
            metrics.cacheMisses++;
            source = 'MONGODB';
            eventData = await Event.findById(eventId).lean();
            if (!eventData) return res.status(404).json({ error: 'Event not found' });
            await redis.set(cacheKey, JSON.stringify(eventData), 'EX', 60);
        }

        const lockKeys = eventData.seats.map((s) => `lock:${eventId}:${s.seatNumber}`);
        const lockValues = lockKeys.length > 0 ? await redis.mget(lockKeys) : [];

        const seatsWithLocks = eventData.seats.map((s, idx) => {
            if (s.status === 'booked') return s;
            if (lockValues[idx]) {
                return { ...s, status: 'locked', lockedBy: lockValues[idx] };
            }
            return s;
        });

        res.json({
            source,
            latencyMs: Date.now() - start,
            replicaId: REPLICA_ID,
            event: { ...eventData, seats: seatsWithLocks }
        });
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

app.post('/api/events/:id/lock', async (req, res) => {
    const eventId = req.params.id;
    const { seatNumber, userId } = req.body;
    if (!seatNumber || !userId) {
        return res.status(400).json({ error: 'seatNumber and userId are required' });
    }

    try {
        const event = await Event.findById(eventId).lean();
        if (!event) return res.status(404).json({ error: 'Event not found' });

        const seat = event.seats.find((s) => s.seatNumber === seatNumber);
        if (!seat) return res.status(404).json({ error: 'Seat not found' });
        if (seat.status === 'booked') {
            return res.status(409).json({ error: `Seat ${seatNumber} is already booked!` });
        }

        const lockKey = `lock:${eventId}:${seatNumber}`;
        const acquired = await redis.set(lockKey, userId, 'EX', 30, 'NX');

        if (!acquired) {
            const currentHolder = await redis.get(lockKey);
            if (currentHolder === userId) {
                const ttl = await redis.ttl(lockKey);
                return res.json({ message: 'Lock already held by you', ttlSeconds: ttl, replicaId: REPLICA_ID });
            }
            return res.status(409).json({
                error: `Seat ${seatNumber} is currently locked by another user!`,
                replicaId: REPLICA_ID
            });
        }

        metrics.locksAcquired++;
        res.json({
            message: `Seat ${seatNumber} locked for 30 seconds`,
            ttlSeconds: 30,
            replicaId: REPLICA_ID
        });
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

app.post('/api/events/:id/book', async (req, res) => {
    const eventId = req.params.id;
    const { seatNumber, userId, userName } = req.body;
    if (!seatNumber || !userId || !userName) {
        return res.status(400).json({ error: 'seatNumber, userId, and userName are required' });
    }

    try {
        const lockKey = `lock:${eventId}:${seatNumber}`;
        const lockHolder = await redis.get(lockKey);

        if (lockHolder && lockHolder !== userId) {
            return res.status(409).json({ error: `Seat ${seatNumber} is locked by another user!` });
        }

        const updated = await Event.findOneAndUpdate(
            { _id: eventId, 'seats.seatNumber': seatNumber, 'seats.status': 'available' },
            {
                $set: {
                    'seats.$.status': 'booked',
                    'seats.$.bookedBy': userName,
                    'seats.$.bookedAt': new Date()
                }
            },
            { new: true }
        );

        if (!updated) {
            return res.status(409).json({ error: `Seat ${seatNumber} was already booked!` });
        }

        await redis.del(lockKey, `event:${eventId}`, 'events:all');
        metrics.bookingsConfirmed++;

        res.json({
            message: `Booking confirmed for Seat ${seatNumber}!`,
            replicaId: REPLICA_ID
        });
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

// POST Admin Cache-Flush (Protected by JWT + Used by Jenkins pipeline!)
app.post('/api/admin/cache-flush', requireAdmin, async (req, res) => {
    try {
        const keys = await redis.keys('event*');
        if (keys.length > 0) await redis.del(...keys);
        res.json({ message: 'Event caches flushed cleanly', keysCleared: keys.length, replicaId: REPLICA_ID });
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

// Connect MongoDB & Start Server
mongoose
    .connect(MONGO_URI)
    .then(async () => {
        console.log(`[${REPLICA_ID}] Connected to MongoDB`);
        await seedEventsIfEmpty();
        app.listen(PORT, () => {
            console.log(`[${REPLICA_ID}] SeatShield API running on http://localhost:${PORT}`);
        });
    })
    .catch((err) => {
        console.error('MongoDB Connection Error:', err.message);
        process.exit(1);
    });