import express, { Router } from 'express'
import { prisma } from '../db.js'
import { requireAdmin } from '../middleware/requireAdmin.js'
import { HttpError, assertId } from '../lib/validate.js'

// Photos for buildings and rooms, stored in MongoDB.
// Upload: POST /api/photos with the image bytes as the body (Content-Type image/jpeg|png|webp).
// The frontend shrinks photos first, so 2 MB is plenty.
const router = Router()
const TYPES = ['image/jpeg', 'image/png', 'image/webp']

// Check the file really is the type it claims (first bytes).
function looksLike(mime, buf) {
  if (mime === 'image/jpeg') return buf[0] === 0xff && buf[1] === 0xd8
  if (mime === 'image/png') return buf.subarray(0, 4).toString('hex') === '89504e47'
  if (mime === 'image/webp') return buf.subarray(0, 4).toString() === 'RIFF' && buf.subarray(8, 12).toString() === 'WEBP'
  return false
}

router.get('/:id', async (req, res) => {
  const photo = await prisma.photo.findUnique({ where: { id: assertId(req.params.id) } })
  if (!photo) return res.status(404).json({ error: 'Not found' })
  // A photo never changes (a new upload gets a new id), so browsers and the service worker can keep it.
  res.set('Cache-Control', 'public, max-age=31536000, immutable')
  res.type(photo.mime).send(Buffer.from(photo.data))
})

router.post('/', requireAdmin, express.raw({ type: TYPES, limit: '2mb' }), async (req, res) => {
  const mime = (req.headers['content-type'] || '').split(';')[0].trim()
  const buf = req.body
  if (!TYPES.includes(mime) || !Buffer.isBuffer(buf) || !buf.length) throw new HttpError(400, 'Send a JPEG, PNG or WebP image')
  if (!looksLike(mime, buf)) throw new HttpError(400, 'That file is not a valid image')
  const photo = await prisma.photo.create({ data: { mime, data: buf, size: buf.length }, select: { id: true, size: true } })
  res.status(201).json(photo)
})

export default router
