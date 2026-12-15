import { createChangeFeed } from '../change-feed.ts'
import { tagOf } from '../tag.ts'
import type { Routes } from './http.ts'

/**
 * Everything a page shows is in the database, so watching its count of written rows covers every kind of change, and
 * nothing that writes has to remember to say so.
 */
export const changeRoutes: Routes = (app, db) => {
  let queue: { writes: number; tag: string } | null = null
  app.get(
    '/api/changes',
    createChangeFeed(() => {
      const writes = db.writes()
      if (queue?.writes !== writes) queue = { writes, tag: tagOf(JSON.stringify(db.queue.snapshot())) }
      return { snapshot: db.snapshotJson().etag, queue: queue.tag }
    }),
  )
}
