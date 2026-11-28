import { crudRouter } from '../lib/crud.js'
import { str, id, oneOf } from '../lib/validate.js'
import { photoIds, assertPhotosExist, cleanupPhotos } from '../lib/photos.js'

export const ROOM_TYPES = ['classroom', 'office', 'restroom', 'lab']

export default crudRouter('room', {
  orderBy: { name: 'asc' },
  parse: (b, { partial }) => ({
    floorId: id(b, 'floorId', { required: !partial }),
    name: str(b, 'name', { required: !partial, max: 120 }),
    type: oneOf(b, 'type', ROOM_TYPES),
    notes: str(b, 'notes', { max: 1000 }),
    description: str(b, 'description', { max: 2000 }),
    photoIds: photoIds(b),
  }),
  beforeSave: async (data) => {
    await assertPhotosExist(data.photoIds)
    return data
  },
  afterSave: cleanupPhotos,
  afterDelete: cleanupPhotos,
})
