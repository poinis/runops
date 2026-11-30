# RunOps

**Race-day operations for running events: route, stations, crew, check-in, control room and supplies, all in one place.**
Organisers plan the course and every staffed point on a map. Crew check in at their post with GPS and a photo, and the control room watches the whole course live. The calculator works out how many cups, how much water and ice, and how many tables each water station needs, from where the route actually goes.

<p>
  <img src="docs/event.jpg" width="49%" alt="Event editor: routes per distance, staffed points, landmarks">
  <img src="docs/control.jpg" width="49%" alt="Control room: live status of every point, incident queue, race-day timeline">
</p>

Built in 2026 and used in production for several races, from small fun runs to events with a few hundred crew. It's plain Node: **zero npm dependencies**, just `http`, `crypto`, `zlib` and `node:sqlite`, plus vanilla JS pages with MapLibre. It was later rebuilt as the *Ops Room* inside [RunKup](https://github.com/poinis/runkup), and this repo is the standalone original.

> Screenshots use a fictional demo event (`scripts/make-demo-khaoyai.js`). The routes run along real park roads; the names and numbers are generated.

---

## What it covers

| | Page | For |
|---|---|---|
| **Plan** | `/e/<id>` | draw each distance (click, drag, snap to roads, or GPX/KML), place staffed points, auto-place water stations every *n* km, landmarks, 3D |
| | `/e/<id>/team` | crew roster, Excel/CSV import with Thai or English headers, assign people to points |
| | `/e/<id>/plan` | **supply calculator**: counts how many runners pass each station on the actual route, then cups, water, electrolyte, ice, tables, tents, bins and volunteers, plus event-level needs (ambulances, toilets, photographers). Formulas are editable per event |
| | `/e/<id>/supply`, `packlist`, `print` | delivery list per station, pack lists, print-ready A3 maps for each team |
| | `/e/<id>/present` | briefing mode: cover page, then a 3D fly-through of every point (←/→/Space) |
| **Race day** | `/c/<id>` | crew phone check-in: enter the point code, tap your name, take a photo with GPS. One-tap incident report (6 types + photo + location) |
| | `/e/<id>/control` | control room: status of every point, out-of-radius check-ins to confirm, check in on someone's behalf, free a phone, incident queue with sound alert, timeline |
| | `/ems/…` | medical dispatch: incidents on the map, nearest medic team, track and close |
| **People** | `/v` | volunteer portal: sign up, choose up to 3 preferred posts, cancellation deadline, history and stats |
| | `/j/<id>` | walk-up crew sign-up: scan the QR at the desk, log in with LINE, pick a post (or let GPS sort the nearest ones), payout details |
| **Org** | `/admin` | multi-company accounts with an event quota per company; independent volunteer teams join an event with an invite code |

<p>
  <img src="docs/plan.jpg" width="49%" alt="Supply calculator per water station">
  <img src="docs/present.jpg" width="49%" alt="Briefing / presentation mode">
</p>

## Decisions that came from the field

The users are water-station kids, medics and team leads, standing outside between 3 and 5 a.m. with wet hands and a phone. That shaped most of the rules, and [`DESIGN.md`](DESIGN.md) writes them down for each page family.

- **The first phone to check in a name owns it.** Any other device gets a 409 until the control room frees it. This stops one person checking in a whole team from the car park.
- **Outside the radius isn't rejected.** Default radius is 150 m. A check-in beyond it is recorded as `outside` for the control room to confirm, because GPS under trees and between buildings lies, and a hard fail just makes people retry until they give up.
- **A photo is required at check-in.** It's resized to 1280 px on the phone before upload, because mobile data at the start line is terrible.
- **Draft events are test mode.** Check-in works at any time. Live events only accept check-ins during the race-day window, in Thai time.
- **Counting runners per station** ([`calc.js`](calc.js)): a pass is counted when the route enters the station's radius and leaves again. That way a station on an out-and-back segment correctly sees the runners twice, and a 15K loop that touches the same road once counts once.
- **The road schematic** ([`turns.js`](turns.js)) names each segment from OpenStreetMap ways near the route. `scripts/osm-roadnames.js` fetches them per event, so the printed sheet says "turn left onto Rama IV", not "turn at km 3.2".
- **Volunteer privacy.** The national ID is stored as a salted SHA-256 plus the last 4 digits, and passwords use scrypt. A late cancellation is recorded as `cancelled_late`, never deleted, so reliability shows up in the volunteer's history.
- **Modules per event.** Some races only want water stations and some want the whole system. Pages and roles check the event's enabled modules, not a global flag.

## Code map

| File | |
|---|---|
| [`server.js`](server.js) | routing, auth, events / points / team / check-in / control / incidents API, static files |
| [`db.js`](db.js) | SQLite schema and migrations (events, distances, points, users, assignments, check-ins, devices, incidents, volunteers, crew…) |
| [`calc.js`](calc.js) | supply formulas (`DEFAULTS`) and per-station pass counting |
| [`turns.js`](turns.js), [`medgeo.js`](medgeo.js) | route geometry: km position on a line, haversine, GPX/KML/GeoJSON parsing, road names |
| [`volunteer.js`](volunteer.js), [`pool.js`](pool.js) | volunteer accounts, preferences, deadlines, cross-event pool |
| [`crew.js`](crew.js) | LINE Login crew registration per event, unit/university fields, payouts |
| [`medic.js`](medic.js) | medical dispatch module |
| [`accounts.js`](accounts.js) | companies, owners and staff accounts, event quota |
| [`runkup.js`](runkup.js) | signed API + SSO bridge used when RunKup first integrated this system |
| [`xlsx.js`](xlsx.js) | tiny `.xlsx` reader for roster import |
| `public/` | vanilla JS pages; `routefx.js` draws direction arrows, flowing lines and km markers on the map |
| `scripts/` | demo seeder, OSM route / road-name tools, "forgot to check in/out" fixers used after real events |

## Run it

```bash
node set-password.js                       # writes ADMIN_PASS_HASH to .env
echo "SESSION_SECRET=$(node -e "console.log(require('crypto').randomBytes(32).toString('hex'))")" >> .env
node scripts/make-demo-khaoyai.js --people # optional demo event (routes via the public Valhalla API)
node server.js                             # http://localhost:3110
```

Optional `.env` keys: `BASE_URL`, `CHECKIN_ANYTIME=1` (testing), `NID_SALT`, `RESEND_API_KEY` + `MAIL_FROM` for volunteer email, `TELEGRAM_BOT_TOKEN` / `TELEGRAM_CHAT_ID` for incident alerts, and `LINE_*` for crew login. Multi-company accounts are created with `scripts/seed-accounts.js` (passwords come in on stdin).

The UI is in Thai, because the crews are.

---

<sub>Map data © OpenStreetMap contributors (ODbL), tiles by OpenFreeMap. Source published for portfolio review; all rights reserved.</sub>
