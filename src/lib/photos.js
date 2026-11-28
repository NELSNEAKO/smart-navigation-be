import { prisma } from '../db.js'
import { HttpError } from './validate.js'

export const MAX_PHOTOS = 10
const OBJECT_ID = /^[a-f0-9]{24}$/i

/** Validate a photoIds list from a request body (undefined = leave unchanged). */
export function photoIds(body) {
  const v = body?.photoIds
  if (v === undefined) return undefined
  if (v === null) return []
  if (!Array.isArray(v) || v.some((x) => typeof x !== 'string' || !OBJECT_ID.test(x))) throw new HttpError(400, 'photoIds must be a list of photo ids')
  const unique = [...new Set(v)]
  if (unique.length > MAX_PHOTOS) throw new HttpError(400, `At most ${MAX_PHOTOS} photos`)
  return unique
}

/** Throw 400 if any id is not an uploaded photo. */
export async function assertPhotosExist(ids) {
  if (!ids?.length) return
  const found = await prisma.photo.count({ where: { id: { in: ids } } })
  if (found !== ids.length) throw new HttpError(400, 'A photo was not found. Upload it again.')
}

let cleaning = false
/**
 * Delete photos no building, floor or room uses any more (removed, or their building/room was deleted).
 * Photos younger than a day are kept: they may be uploaded but not saved yet.
 * Runs in the background after building/floor/room changes; errors are only logged.
 */
export function cleanupPhotos() {
  if (cleaning) return
  cleaning = true
  ;(async () => {
    const [photos, buildings, floors, rooms] = await Promise.all([
      prisma.photo.findMany({ where: { createdAt: { lt: new Date(Date.now() - 24 * 3600 * 1000) } }, select: { id: true } }),
      prisma.building.findMany({ select: { photoIds: true } }),
      prisma.floor.findMany({ select: { photoIds: true } }),
      prisma.room.findMany({ select: { photoIds: true } }),
    ])
    const used = new Set([...buildings, ...floors, ...rooms].flatMap((x) => x.photoIds || []))
    const unused = photos.map((p) => p.id).filter((id) => !used.has(id))
    if (unused.length) await prisma.photo.deleteMany({ where: { id: { in: unused } } })
  })()
    .catch((e) => console.error('photo cleanup failed', e))
    .finally(() => {
      cleaning = false
    })
}
