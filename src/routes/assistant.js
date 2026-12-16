import { Router } from 'express'
import { prisma } from '../db.js'
import { HttpError } from '../lib/validate.js'
import { groqChat, groqReady, GroqError } from '../lib/groq.js'
import { CAMPUS_TIME_ZONE, startOfCampusDay } from '../lib/time.js'

// "Ask the campus guide": a visitor asks in plain words ("Asa ang CR?") and the AI answers
// from this campus's own data. When the answer is a place it also picks it, and the app's
// normal routing (Dijkstra in the browser) does the walking route. The AI never draws routes.
//
//   GET  /api/assistant   public: { enabled } (false until GROQ_API_KEY is set)
//   POST /api/assistant   public: { messages: [{ role: 'user' | 'assistant', content }] }
//                         -> { reply, place: { buildingId, roomId? } | null }
//
// Chats are not stored. Only the question goes to SearchLog (like a search) for the reports.
const router = Router()

const TIME_ZONE = CAMPUS_TIME_ZONE
const MAX_MESSAGES = 10 // only the latest turns are sent to the AI
const MAX_CHARS = 500

// ---- Rate limit (in memory, one Render instance): 20 questions per 10 minutes per IP ----
const WINDOW_MS = 10 * 60 * 1000
const MAX_PER_WINDOW = 20
const hits = new Map() // ip -> [timestamps]; never stored
function tooMany(ip) {
  const now = Date.now()
  const list = (hits.get(ip) || []).filter((t) => now - t < WINDOW_MS)
  const blocked = list.length >= MAX_PER_WINDOW
  if (!blocked) list.push(now)
  hits.set(ip, list)
  if (hits.size > 5000) for (const [k, v] of hits) if (!v.some((t) => now - t < WINDOW_MS)) hits.delete(k)
  return blocked
}

// ---- Campus facts for the AI, rebuilt at most once a minute ----
// Places get short refs (B1, R12) instead of database ids: fewer tokens, and the AI
// can't half-copy a long id. `refs` maps them back.
let cache = { at: 0, text: '', refs: new Map() }
const short = (s, n) => (s && s.length > n ? `${s.slice(0, n - 1)}…` : s || '')

async function campusFacts() {
  if (Date.now() - cache.at < 60_000) return cache
  const now = new Date()
  const startOfToday = startOfCampusDay(now) // Philippine midnight, not the server's (UTC)
  const [campus, buildings, events] = await Promise.all([
    prisma.campus.findFirst(),
    prisma.building.findMany({
      orderBy: { name: 'asc' },
      include: { floors: { orderBy: { order: 'asc' }, include: { rooms: { orderBy: { name: 'asc' } } } } },
    }),
    prisma.event.findMany({
      where: { OR: [{ endsAt: { gte: now } }, { endsAt: null, startsAt: { gte: startOfToday } }] },
      orderBy: { startsAt: 'asc' },
      take: 10,
    }),
  ])

  const refs = new Map()
  const lines = []
  let r = 0
  // Hidden buildings are not listed for visitors (filtered here: older documents have no field).
  buildings.filter((b) => b.hidden !== true).forEach((b, i) => {
    const ref = `B${i + 1}`
    refs.set(ref, { buildingId: b.id })
    lines.push(`${ref}: ${b.name}${b.category ? ` [${b.category}]` : ''}${b.description ? ` - ${short(b.description, 160)}` : ''}`)
    for (const f of b.floors) {
      if (!f.rooms.length) continue
      const rooms = f.rooms.map((room) => {
        const rref = `R${++r}`
        refs.set(rref, { buildingId: b.id, roomId: room.id })
        const extra = [room.type, room.notes && `how to find: ${short(room.notes, 100)}`, room.description && short(room.description, 80)].filter(Boolean).join('; ')
        return `${rref} ${room.name} (${extra})`
      })
      lines.push(`  ${f.label}: ${rooms.join(', ')}`)
    }
  })

  const when = (d) => d.toLocaleString('en-PH', { timeZone: TIME_ZONE, weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })
  const eventLines = events.map((e) => `- ${e.title}: ${when(e.startsAt)}${e.endsAt ? ` to ${when(e.endsAt)}` : ''}. ${short(e.body, 160)}`)

  const text = [
    `Campus: ${campus?.name || 'Talisay City College (TCC)'}`,
    '',
    'PLACES (only these exist; refs in front):',
    lines.length ? lines.join('\n') : '(no places added yet)',
    '',
    'EVENTS (current and upcoming):',
    eventLines.length ? eventLines.join('\n') : '(none)',
  ].join('\n')

  cache = { at: Date.now(), text, refs }
  return cache
}

function systemPrompt(facts) {
  const now = new Date().toLocaleString('en-PH', { timeZone: TIME_ZONE, dateStyle: 'full', timeStyle: 'short' })
  return `You are the friendly campus guide of the TCC Campus Navigator app. Visitors (students, parents, guests) ask you where things are on campus.

Rules:
- Use ONLY the campus facts below. Never invent buildings, rooms, offices, floors, people or events. If something is not listed, say you don't have it yet and suggest asking the guard or the information desk.
- When the visitor wants to go to (or asks where) a listed place, call show_place with its ref, and put your short answer in "reply". The app then shows a Start navigation button, so don't describe the walking route yourself.
- Call show_place ONLY for a place that is listed and matches what they asked. If it is not listed, or the question is about events or anything else, answer in plain text and do NOT call show_place (never show a building as a stand-in).
- If several places fit (for example many restrooms), pick the most likely one and mention there are others, or ask which building they mean.
- Use "how to find" notes for directions inside a building. You can't see the visitor's position and there is no indoor positioning, so never claim to know which floor or room they are in.
- Keep answers short: 1-3 sentences, plain words, no markdown, no refs like B1 or R3 in the text.
- Answer in the visitor's language (English, Cebuano/Bisaya, Tagalog or Taglish).
- Only help with this campus and the app. Politely decline anything else (homework, other topics) in one sentence.
- "CR" or "comfort room" means restroom.

Now: ${now} (Philippine time).

${facts}`
}

const showPlaceTool = {
  type: 'function',
  function: {
    name: 'show_place',
    description: 'Show one campus place to the visitor with a Start navigation button.',
    parameters: {
      type: 'object',
      properties: {
        place: { type: 'string', description: 'The ref of a listed building or room, e.g. "B2" or "R14".' },
        reply: { type: 'string', description: 'Your short answer to the visitor (1-3 sentences).' },
      },
      required: ['place', 'reply'],
    },
  },
}

function readMessages(body) {
  const list = body?.messages
  if (!Array.isArray(list) || !list.length) throw new HttpError(400, 'messages is required')
  const messages = list.slice(-MAX_MESSAGES).map((m) => {
    if (!m || !['user', 'assistant'].includes(m.role) || typeof m.content !== 'string') {
      throw new HttpError(400, 'Each message needs a role (user or assistant) and text')
    }
    return { role: m.role, content: m.content.trim().slice(0, MAX_CHARS) }
  })
  const last = messages.at(-1)
  if (last.role !== 'user' || !last.content) throw new HttpError(400, 'The last message must be your question')
  return messages
}

router.get('/', (req, res) => {
  res.set('Cache-Control', 'no-cache')
  res.json({ enabled: groqReady() })
})

router.post('/', async (req, res) => {
  const messages = readMessages(req.body)
  if (!groqReady()) throw new HttpError(503, 'The campus guide is not set up yet. Please use the search instead.')
  if (tooMany(req.ip || 'unknown')) throw new HttpError(429, 'You have asked a lot of questions. Please wait a few minutes, or use the search.')

  const facts = await campusFacts()
  const ask = () => groqChat({ messages: [{ role: 'system', content: systemPrompt(facts.text) }, ...messages], tools: [showPlaceTool] })

  let answer
  try {
    try {
      answer = await ask()
    } catch (err) {
      // Open models sometimes write a broken tool call. Asking once more usually fixes it.
      if (err instanceof GroqError && err.status === 400 && err.body.includes('tool_use_failed')) answer = await ask()
      else throw err
    }
  } catch (err) {
    if (!(err instanceof GroqError)) throw err
    console.error('[assistant]', err.message, err.body || '')
    if (err.status === 429) throw new HttpError(503, 'The campus guide is busy right now. Please try again in a minute, or use the search.')
    throw new HttpError(503, 'The campus guide is not available right now. Please use the search instead.')
  }

  let reply = (answer.content || '').replace(/<think>[\s\S]*?<\/think>/g, '').trim()
  let place = null
  const call = (answer.tool_calls || []).find((c) => c.function?.name === 'show_place')
  if (call) {
    let args = {}
    try {
      args = JSON.parse(call.function.arguments || '{}')
    } catch {
      /* ignore a broken tool call; the text reply still works */
    }
    place = facts.refs.get(String(args.place || '').trim().toUpperCase()) || null
    if (!reply && typeof args.reply === 'string') reply = args.reply.trim()
  }
  if (!reply) reply = place ? 'Here it is. Tap Start navigation to walk there.' : "Sorry, I didn't get that. Could you ask another way?"

  // Anonymous, like a search: the question and the building it led to (for Reports and Popular).
  const question = messages.at(-1).content
  prisma.searchLog
    .create({ data: { query: `Ask: ${question}`.slice(0, 120), buildingId: place?.buildingId ?? null } })
    .catch((err) => console.error('[assistant] log failed', err.message))

  res.json({ reply: reply.slice(0, 800), place })
})

export default router
