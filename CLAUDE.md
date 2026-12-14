# Smart Campus Navigator: Backend (smart-navigation-be)

Capstone project: a mobile-first PWA for navigating the TCC campus (about 2 ha, 7 buildings plus the Home Management buildings across the road). This repo is the **API only**. The Vue frontend lives in the sibling repo `smart-navigation-fe`.

Budget is zero: free tiers only, no paid map API. The only AI feature is the optional campus guide on Groq's free tier (see API); the app must keep working without it. Routing (Dijkstra) runs in the browser, not here.

## Stack
- Node 20+, **Express 5** (async errors are forwarded to the error handler automatically)
- MongoDB Atlas M0 (free) via **Prisma ORM 6.19.x**. Do NOT upgrade to Prisma 7, which does not support MongoDB yet.
- Hosted on **Render** (free Web Service). JavaScript ES modules, no TypeScript unless asked.

## Hosting notes
- The frontend (Vercel) forwards `/api/*` to this service with a rewrite, so browsers see one origin and no CORS is needed. `CORS_ORIGIN` exists only for calling Render directly.
- Live at https://smart-navigation-be.onrender.com (frontend: https://smart-navigation-fe-tau.vercel.app).
- Render's free tier sleeps after ~15 min idle; the first request after that takes ~30-60 s. The frontend's service worker caches `/api/map` so returning visitors still get the map instantly.
- `GET /api/health` is the fast health check (no database). `GET /api/health?db=1` also pings MongoDB and returns 503 with `dbHint` explaining the failure (bad URL, quotes, wrong password, network access) without exposing the connection string.
- Render build command: `npm install && npm run build` (runs `prisma generate`). `prisma` is a regular dependency so it is installed even when dev dependencies are skipped.
- Render env values must not include quotes (unlike `.env`).
- Atlas Network Access must allow `0.0.0.0/0` (Render IPs are dynamic).

## Layout
```
src/
  index.js              loads .env, app.listen(PORT || 3001)
  app.js                Express app: routes, optional CORS, error handler
  db.js                 PrismaClient singleton
  routes/               auth, map, buildings, floors, rooms, nodes, edges, events, logs, reports
  middleware/requireAdmin.js
  lib/validate.js       body validators + HttpError
  lib/crud.js           crudRouter(model, { parse, beforeSave, afterSave }) for admin CRUD
  lib/geo.js            haversine (same file as the frontend's src/lib/geo.js; keep them in sync)
prisma/schema.prisma
scripts/seed-admin.js
render.yaml             optional Render Blueprint
```

## Commands
- `npm run dev`: API on http://localhost:3001 with auto-reload
- `npm start`: production start (Render)
- `npx prisma db push`: sync the schema to MongoDB (Prisma Migrate is NOT supported on MongoDB)
- `npx prisma generate`: runs on `postinstall`, so Render builds work
- `node scripts/seed-admin.js <email> <password>`: create or reset the admin

## Environment variables (.env locally, Render dashboard in production)
- `DATABASE_URL`: Atlas connection string including the database name (`.../campusnav?retryWrites=true&w=majority`)
- `JWT_SECRET`: a long random string
- `CORS_ORIGIN` (optional): comma-separated allowed origins
- `GROQ_API_KEY` (optional): turns on the campus guide (free key from console.groq.com). `GROQ_MODEL` (optional) overrides `openai/gpt-oss-120b`.

## Data models (Prisma, MongoDB)
Admin(email unique, passwordHash) · Building(name, description, photoUrl (old pasted link), photoIds, hidden? (not listed for visitors), lat, lng) · Floor(buildingId, label, order, photoIds) · Room(floorId, name, type: classroom|office|restroom|lab, notes (how to find it), description, photoIds) · Photo(mime, data Bytes, size) · Feedback(name?, rating 1-5, comment, approved?, seen?, createdAt; no IP stored) · Node(lat, lng, code?, label?, buildingId? for entrances) · Edge(fromId, toId, distanceM) · Event(title, body, startsAt, endsAt?) · SearchLog(query?, fromCode?, buildingId?, createdAt)
- Every id: `String @id @default(auto()) @map("_id") @db.ObjectId`.
- `Node.code` must be unique when set. This is checked in `routes/nodes.js`, not with `@unique`, because a MongoDB unique index rejects several nodes with no code.
- Deleting a building cascades to floors and rooms; its entrance nodes keep existing with `buildingId` cleared. Deleting a node deletes its edges.

## Auth (admin only, keep it simple)
- No signup route. The admin is created with the seed script (bcrypt hash).
- `POST /api/auth/login` returns `{ token, email }`; the JWT expires after 8h. Clients send `Authorization: Bearer <token>`.
- `requireAdmin` guards every write route and the admin reads.
- Visitors are anonymous. Never add user accounts.

## API
Public: `GET /api/health`, `GET /api/map` (buildings + floors + rooms + nodes + edges), `GET /api/events` (current and upcoming), `POST /api/logs`, `POST /api/auth/login`
Admin: CRUD (`GET /`, `GET /:id`, `POST /`, `PUT /:id`, `DELETE /:id`) on `/api/buildings`, `/floors`, `/rooms`, `/nodes`, `/edges`, `/events`; `GET /api/events?all=1`; `GET /api/reports?days=30`
- `POST /api/paths` (admin) saves a whole walkway in one request: `{ points: [{ id } | { lat, lng, label? }] }` in walking order; existing ids are reused (that is how paths join the network), consecutive points are connected unless already connected. `POST /api/paths/delete` `{ nodeIds, edgeIds }` is the matching undo.
- `GET /api/map` is sent with `Cache-Control: no-cache` so admin edits show immediately.
- `Building.category` is an optional string validated against `BUILDING_CATEGORIES` in `routes/buildings.js` (academic, administration, library, food, health, sports, services, home-management); keep it in sync with the frontend's `src/lib/categories.js`.
- `GET /api/popular` (public): top 6 most searched existing buildings in the last 30 days, `[{ buildingId, count }]`.
- Drawn campus map: `Building.shape` (optional JSON `{ kind: 'rect' | 'poly', points: [{ lat, lng }] }`, 3–200 points, `null` clears it; validated in `lib/shapes.js`). `MapFeature` `{ kind: road | crossing | area, name?, points, widthM? }` with admin CRUD at `/api/features` (display only; routing still uses Node/Edge). Both are in `GET /api/map` (`features`).
- Prisma `startsWith`/`contains` on MongoDB become regexes, so values with `[` etc. don't match literally; filter in JS for names like "[TEST] …".
- Campus area: single `Campus` document `{ name?, lat, lng, radiusM }` (radius 30–5000 m). `GET /api/campus` (public), `PUT /api/campus` (admin, upsert). Also returned as `campus` in `GET /api/map` (null until set).
- Prisma's `groupBy` `orderBy: { _count }` is not applied reliably on MongoDB: rank grouped rows in JS (see `popular.js`, `reports.js`).
- **Photos** are stored in MongoDB (`Photo`, no file host). `POST /api/photos` (admin) takes the raw image bytes (`Content-Type: image/jpeg|png|webp`, max 2 MB, first bytes checked) and returns `{ id, size }`; `GET /api/photos/:id` (public) serves it with a one-year immutable cache. `Building.photoIds` / `Floor.photoIds` / `Room.photoIds` (max 10, first = cover) are validated to exist on save. `lib/photos.js` `cleanupPhotos()` runs in the background after building/floor/room writes and deletes photos nothing uses that are older than a day (younger ones may be uploaded but not saved yet). The frontend shrinks photos to 1280 px JPEG before upload.
- **Feedback** (`routes/feedback.js`): `POST /api/feedback` public `{ name?, rating 1-5, comment 3-1000, website }` (`website` is a honeypot: filled = silently ignored), in-memory rate limit 5 per 10 min per IP (429; the IP is never stored); `GET /api/feedback/public` approved only (newest 12, no internal fields); admin `GET /api/feedback`, `PUT /:id { approved }` (also marks seen), `DELETE /:id`, `POST /seen` (mark all seen).
- **Campus guide (AI)** (`routes/assistant.js`, `lib/groq.js`): `GET /api/assistant` → `{ enabled }` (false without `GROQ_API_KEY`); `POST /api/assistant` public `{ messages: [{ role: user|assistant, content ≤500 }] }` (last 10 kept) → `{ reply, place: { buildingId, roomId? } | null }`. The system prompt is built from the database (visible buildings, floors, rooms with notes, upcoming events, Manila time), cached 60 s, with short refs (B1, R12) mapped back to ids; one tool `show_place({ place, reply })`. The AI only picks a place; routing stays in the browser. Rate limit 20 per 10 min per IP (in memory). Groq errors become 503 with a plain message. Chats are not stored; the question goes to `SearchLog` as `Ask: …` with the chosen building.
- `Edge.distanceM` is always computed here with haversine (never from the client), and recomputed when a node moves.
- Edges are undirected; linking A-B when B-A exists returns 409.

## Conventions
- Validate request bodies with `lib/validate.js`. Errors are `{ error: "message" }` with the right status (400 validation, 401 auth, 404, 409 conflict).
- `PUT` is a partial update: omitted fields stay unchanged.
- Don't commit `.env`.
