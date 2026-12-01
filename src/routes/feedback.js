import { Router } from 'express'
import { prisma } from '../db.js'
import { requireAdmin } from '../middleware/requireAdmin.js'
import { HttpError, str, num, assertId } from '../lib/validate.js'

// Visitor feedback / reviews.
//   POST /api/feedback          public: { name?, rating 1-5, comment, website (honeypot, must be empty) }
//   GET  /api/feedback/public   public: approved reviews for the home screen
//   GET  /api/feedback          admin: everything, newest first
//   PUT  /api/feedback/:id      admin: { approved }
//   DELETE /api/feedback/:id    admin
//   POST /api/feedback/seen     admin: mark all as seen
const router = Router()

// Simple in-memory rate limit (one Render instance): 5 messages per 10 minutes per IP.
// The IP is only kept in memory for the window, never stored.
const WINDOW_MS = 10 * 60 * 1000
const MAX_PER_WINDOW = 5
const hits = new Map() // ip -> [timestamps]
function tooMany(ip) {
  const now = Date.now()
  const list = (hits.get(ip) || []).filter((t) => now - t < WINDOW_MS)
  if (list.length >= MAX_PER_WINDOW) {
    hits.set(ip, list)
    return true
  }
  list.push(now)
  hits.set(ip, list)
  if (hits.size > 5000) for (const [k, v] of hits) if (!v.some((t) => now - t < WINDOW_MS)) hits.delete(k)
  return false
}

const PUBLIC_FIELDS = { id: true, name: true, rating: true, comment: true, createdAt: true }

router.post('/', async (req, res) => {
  const b = req.body ?? {}
  // Bots fill every field; people never see this one. Pretend it worked.
  if (typeof b.website === 'string' && b.website.trim()) return res.status(201).json({ ok: true })

  const rating = num(b, 'rating', { required: true, int: true, min: 1, max: 5 })
  const comment = str(b, 'comment', { required: true, max: 1000 })
  if (comment.length < 3) throw new HttpError(400, 'Please write a few words about your experience.')
  const name = str(b, 'name', { max: 60 })

  if (tooMany(req.ip || 'unknown')) throw new HttpError(429, 'Too many messages. Please try again in a few minutes.')

  await prisma.feedback.create({ data: { name: name || null, rating, comment, approved: false, seen: false } })
  res.status(201).json({ ok: true })
})

router.get('/public', async (req, res) => {
  const list = await prisma.feedback.findMany({ where: { approved: true }, orderBy: { createdAt: 'desc' }, take: 12, select: PUBLIC_FIELDS })
  res.set('Cache-Control', 'no-cache')
  res.json(list)
})

// ---- Admin ----
router.get('/', requireAdmin, async (req, res) => {
  res.json(await prisma.feedback.findMany({ orderBy: { createdAt: 'desc' } }))
})

router.post('/seen', requireAdmin, async (req, res) => {
  const { count } = await prisma.feedback.updateMany({ where: { OR: [{ seen: false }, { seen: null }, { seen: { isSet: false } }] }, data: { seen: true } })
  res.json({ count })
})

router.put('/:id', requireAdmin, async (req, res) => {
  if (typeof req.body?.approved !== 'boolean') throw new HttpError(400, 'approved must be true or false')
  const item = await prisma.feedback.update({ where: { id: assertId(req.params.id) }, data: { approved: req.body.approved, seen: true } })
  res.json(item)
})

router.delete('/:id', requireAdmin, async (req, res) => {
  await prisma.feedback.delete({ where: { id: assertId(req.params.id) } })
  res.status(204).end()
})

export default router
