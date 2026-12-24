# Journey Connect

A carpooling app for Telangana with its own distributed backend. Riders can join a driver anywhere along the route, follow the car live, and chat, even while servers fail.

**Stack:** TypeScript, Node.js, React Native (Expo), PostgreSQL or SQLite, HTTP, WebSocket, TCP, UDP, Docker

**Live demo:** https://journey-connect.onrender.com (choose **Demo rider**; the first visit can take about a minute while the free server wakes up)

## Demo video

[Watch the 3-minute demo](docs/demo/journey-connect-demo.mp4), with subtitles explaining each module. At 1:19 a server is shut down in the middle of a ride.

## Run it

You need [Node.js](https://nodejs.org) 22.18 or newer. The server has no other dependencies.

```bash
cd server
npm start
```

Open http://localhost:8080 and choose **Demo rider**. Book Hyderabad → Warangal: a simulated driver replies, sets off, and moves across the map. Then open the **Network Lab** and kill a server.

| Command (in `server/`) | What it does |
|---|---|
| `npm test` | 16 unit and system tests on real sockets |
| `npm run loadtest -- 20 50` | 20 s, 50 clients, one server killed halfway. Start the server with `RATE_LIMIT=off` first |
| `DATABASE_URL=postgres://user:pass@host:5432/db npm start` | Uses PostgreSQL instead of SQLite |
| `docker compose up --build` | Every process in its own container (see the first line of the file) |

**On a phone:** keep the server running, then in the project root run `npm install` and `npx expo start`. The app finds the server on your computer if both are on the same Wi-Fi.
**After changing a screen:** `npx expo export -p web --output-dir server/public`

## Deploy

[![Deploy to Render](https://render.com/images/deploy-to-render-button.svg)](https://render.com/deploy?repo=https://github.com/Sanjana1485544/journey-connect-app)

`render.yaml` runs the whole system in one free Render service. The free plan sleeps after 15 minutes without visitors, takes about a minute to wake, and starts with fresh demo data each time.

## Architecture

```mermaid
flowchart LR
  App[App: phone or browser] -->|HTTP + WebSocket| GW[Gateway]
  GW --> A1[api-1] & A2[api-2] & A3[api-3]
  A1 & A2 & A3 --> DB[(PostgreSQL / SQLite)]
  A1 & A2 & A3 <-->|custom TCP protocol| BUS[Message bus]
  CAR[Driver GPS] -->|signed UDP| NET[Bad-network relay] --> TEL[Telemetry] --> BUS
```

| Part | File | What it does |
|---|---|---|
| Gateway | `server/src/gateway.ts`, `balancer.ts` | Reverse proxy, two balancing strategies, health checks, circuit breaker, safe retries, rate limits, WebSocket tunnels, optional TLS, `/metrics` |
| API | `server/src/rides.ts`, `auth.ts` | Rides, bookings, matching, JWT with rotating refresh tokens |
| Live rides | `server/src/hub.ts`, `lib/ws.ts` | WebSocket server, ordered event log, replay after a disconnect, backpressure |
| Message bus | `server/src/bus.ts` | Length-prefixed pub/sub over TCP |
| Telemetry | `server/src/telemetry.ts` | 52-byte signed UDP packets, replay window, loss and jitter |
| Network Lab | `app/(app)/lab.tsx`, `server/src/netem.ts`, `sim.ts` | Fault injection and simulated drivers |

## Measured results

On a 2-core Linux machine, with the client, gateway, three servers and database all sharing it. 50 clients for 20 s reading a user profile, with one of three servers killed halfway:

| Database | Requests | Per second | p50 | p95 | p99 | Failed |
|---|---|---|---|---|---|---|
| SQLite | 100,812 | 5,041 | 9.0 ms | 17.9 ms | 30.8 ms | 0 |
| PostgreSQL 16 | 53,557 | 2,678 | 16.9 ms | 33.5 ms | 51.1 ms | 0 |

These are reads. For writes, the test suite has 40 riders send 80 simultaneous bookings for 4 seats: exactly 4 seats are sold and the 4 duplicate requests get the original booking back.

## Known limits

- Routes are straight lines between stops, not roads, so distances are shorter than real driving.
- Payment is only recorded. No money moves.
- There is one gateway and one bus. Production would run two or more of each.
- The rate limiter's counters live in the gateway's memory, so several gateways would need a shared store such as Redis.
- WebSocket, PostgreSQL and bus protocols are implemented by hand to learn them. In production, use `ws`, `pg`, and Redis or NATS. The PostgreSQL client does not support TLS.
- Lab mode (`LAB=1`, the default for `npm start`) creates demo accounts and lets any signed-in user kill servers. The Render demo leaves it on so visitors can try the lab; set `LAB=0` for anything with real users.

The earlier Supabase SQL is kept in `supabase/` and the root `.sql` files for reference. The app no longer uses it.
