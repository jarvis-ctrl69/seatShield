# 🎟️ SeatShield: High-Concurrency MERN Booking Engine

![MongoDB](https://img.shields.io/badge/Database-MongoDB%207-47A248?logo=mongodb&logoColor=white)
![Express](https://img.shields.io/badge/Backend-Express%20x2%20Replicas-000000?logo=express&logoColor=white)
![React](https://img.shields.io/badge/Frontend-React%2019%20+%20TypeScript-61DAFB?logo=react&logoColor=black)
![Redis](https://img.shields.io/badge/Cache%20%26%20Locks-Redis%207-DC382D?logo=redis&logoColor=white)
![Nginx](https://img.shields.io/badge/Load%20Balancer-Nginx%20Alpine-009639?logo=nginx&logoColor=white)
![Jenkins](https://img.shields.io/badge/CI%2FCD-Jenkins%20Pipeline-D24939?logo=jenkins&logoColor=white)

> A production-style, load-balanced **MERN** event ticket booking engine engineered to prevent double-booking, absorb read spikes via **Redis**, block bot floods, and automate cache-safe rollouts via **Jenkins**.

---

## 🏗️ System Architecture

```mermaid
flowchart LR
    User["React Frontend<br/>(Seat Map + Admin HUD)"] -->|"Port 8080"| Nginx["Nginx Load Balancer<br/>(Round-Robin)"]
    Nginx --> API1["Express API Replica 1"]
    Nginx --> API2["Express API Replica 2"]
    API1 & API2 -->|"Cache + Locks + Rate Limit"| Redis["Redis 7 Alpine"]
    API1 & API2 -->|"Persistent Bookings"| Mongo["MongoDB 7"]
    Jenkins["Jenkins Pipeline"] -.->|"Build → Health Gate → Cache-Bust → Smoke Test"| Nginx
```

---

## ✨ Key Engineering Highlights

* **3-in-1 Redis Architecture:**
  * **Cache-Aside (60s TTL):** Cuts MongoDB read load with automatic cache invalidation on bookings.
  * **Distributed Seat Locking (`SET NX EX 30`):** Prevents race conditions and double-booking across 2 separate Express replicas.
  * **Anti-Bot Rate Limiter (`INCR` + `EXPIRE`):** Blocks abusive bursts with `429 Too Many Requests`.
* **Horizontal Scaling with Nginx:** Load-balances `/api/*` across `api-replica-1` and `api-replica-2` on an isolated internal Docker network.
* **JWT-Protected Admin Telemetry:** Credentials stored securely in `.env` (excluded from Git); unlocks live Cache Hit Ratio, Replica ID, Cache Flush, and Sales Breakdown.
* **Jenkins Declarative Pipeline (`Jenkinsfile`):** Automates build verification, Docker Compose rollout, `/health` readiness gate, authenticated Redis cache-busting, and `< 50ms` latency smoke tests.

---

## 🚀 Quick Start (Docker Compose)

1. Copy the environment template:
   ```bash
   cp server/.env.example server/.env
   ```
2. Launch all 5 containers:
   ```bash
   docker compose up --build
   ```
3. Open **`http://localhost:8080`** in your browser.