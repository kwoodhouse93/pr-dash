import { parseTrainSource } from '../../shared/trains.ts'
import { messageOf, Refused } from '../errors.ts'
import { loadGithubToken } from '../github-client.ts'
import { keepTrains } from '../kept-trains.ts'
import { createTrains } from '../trains.ts'
import { read, tagged, type Routes } from './http.ts'

/** Release trains, read from GitHub, and the few things you can ask of them: approve, cut, hold, run failed checks again. */
export const trainRoutes: Routes = (app, db, { trainsFile }) => {
  const trains = createTrains({ db, token: loadGithubToken, keep: trainsFile ? keepTrains(trainsFile) : undefined })

  app.get('/api/trains', async (c) => tagged(c, JSON.stringify(await trains.read())))

  /** The last read from before, or null, for a page to show while the one above asks GitHub. */
  app.get('/api/trains/kept', (c) => c.json(trains.kept()))

  /** GitHub's refusal, or a check here failing, goes back as the reason, not a server error. */
  async function act(run: () => Promise<unknown>) {
    try {
      return await run()
    } catch (error) {
      if (error instanceof Refused) throw error
      throw new Refused(messageOf(error))
    }
  }

  app.post('/api/trains/approve', async (c) => {
    const { repo, runId, decision, comment } = await read<{ repo: unknown; runId: unknown; decision: unknown; comment: unknown }>(c)
    if (typeof repo !== 'string' || typeof runId !== 'number' || (decision !== 'approved' && decision !== 'rejected')) {
      throw new Refused('Send the repository, the run and approved or rejected.')
    }
    return c.json(await act(() => trains.approve(repo, runId, decision, typeof comment === 'string' ? comment : '')))
  })

  app.post('/api/trains/hold', async (c) => {
    const { repo, action, reason } = await read<{ repo: unknown; action: unknown; reason: unknown }>(c)
    if (typeof repo !== 'string' || (action !== 'set' && action !== 'release')) throw new Refused('Send the repository and set or release.')
    return c.json(await act(() => trains.hold(repo, action, typeof reason === 'string' ? reason : '')))
  })

  app.post('/api/trains/cut', async (c) => {
    const { repo } = await read<{ repo: unknown }>(c)
    if (typeof repo !== 'string') throw new Refused('Send the repository.')
    return c.json(await act(() => trains.cut(repo)))
  })

  app.post('/api/trains/rerun', async (c) => {
    const { repo, runId } = await read<{ repo: unknown; runId: unknown }>(c)
    if (typeof repo !== 'string' || typeof runId !== 'number') throw new Refused('Send the repository and the run.')
    return c.json(await act(() => trains.rerun(repo, runId)))
  })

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
