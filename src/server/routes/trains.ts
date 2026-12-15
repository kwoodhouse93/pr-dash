import { parseTrainSource } from '../../shared/trains.ts'
import { messageOf, Refused } from '../errors.ts'
import { loadGithubToken } from '../github-client.ts'
import { createTrains } from '../trains.ts'
import { read, tagged, type Routes } from './http.ts'

/** Release trains, read from GitHub. Nothing here starts, holds or approves a train. */
export const trainRoutes: Routes = (app, db) => {
  const trains = createTrains({ db, token: loadGithubToken })

  app.get('/api/trains', async (c) => tagged(c, JSON.stringify(await trains.read())))

  app.post('/api/trains/source', async (c) => {
    const { source } = await read<{ source: string | null }>(c)
    if (source != null && typeof source !== 'string') throw new Refused('Send the config as owner/repo/path/to/file.json, or null to clear it.')
    const blank = source == null || source.trim() === ''
    try {
      return c.json(await trains.setSource(blank ? null : parseTrainSource(source)))
    } catch (error) {
      if (error instanceof Refused) throw error
      throw new Refused(messageOf(error))
    }
  })
}
