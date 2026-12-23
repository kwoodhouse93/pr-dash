// The window's Back and Forward: one trail through its tabs and the pages each has shown, in the order they were looked at.
// Each tab's page has a history of its own, and a stop is one entry in it.

/** `index` is where the page sits in its tab's history, and `url` tells whether that entry is still the same page. */
export type Stop = { tab: number; index: number; url: string }

/** A tab's history: the address of every entry, and which is showing. */
export type Pages = { urls: string[]; index: number }

/** How long after the dashboard is brought forward a page turn there still belongs to the press that brought it. */
const ARRIVING_MS = 1000

export class Trail {
  private stops: Stop[] = []
  private at = -1
  private readonly pages = new Map<number, Pages>()
  /** Until when a page turn in the tab just brought forward takes the place of the page it was on. */
  private arriving = 0

  constructor(private readonly now: () => number = Date.now) {}

  /** A tab came to the front. `forPage` is set when that is on the way to another of its pages. */
  showed(tab: number, url: string, forPage = false) {
    const pages = this.pages.get(tab) ?? { urls: [url], index: 0 }
    this.pages.set(tab, pages)
    this.arriving = forPage ? this.now() + ARRIVING_MS : 0
    this.visit({ tab, index: pages.index, url: pages.urls[pages.index] ?? url })
  }

  /**
   * A tab's page moved, or changed its address. `shown` is whether the tab is in front, and `chosen` whether the user did
   * something there first: a page that moves on by itself is written over, or Back would only be sent on again.
   */
  moved(tab: number, next: Pages, { shown, chosen }: { shown: boolean; chosen: boolean }) {
    const before = this.pages.get(tab)
    this.pages.set(tab, next)
    if (before) this.follow(tab, before, next)
    const here = this.stops[this.at]
    const stop = { tab, index: next.index, url: next.urls[next.index] ?? '' }
    if (shown) {
      const arriving = this.now() < this.arriving
      if (here?.tab === tab && here.index !== stop.index && (arriving || !chosen)) this.stops[this.at] = stop
      else this.visit(stop)
      if (here?.index !== stop.index) this.arriving = 0
    }
    this.keep((item) => item.tab !== tab || next.urls[item.index] === item.url)
  }

  /** A tab was put away. Its history goes with its page, so all that is left to go back to is the page it was on. */
  slept(tab: number, url: string) {
    this.pages.set(tab, { urls: [url], index: 0 })
    this.stops = this.stops.map((stop) => (stop.tab === tab ? { tab, index: 0, url } : stop))
    this.keep(() => true)
  }

  closed(tab: number) {
    this.pages.delete(tab)
    this.keep((stop) => stop.tab !== tab)
  }

  /** Starts again from the page showing. */
  restart() {
    this.stops = this.stops.slice(this.at, this.at + 1)
    this.at = this.stops.length - 1
  }

  can(by: -1 | 1): boolean {
    return this.stops[this.at + by] !== undefined
  }

  /** Moves along the trail, and says where to. The tab and page that then come up are already the stop it is on. */
  go(by: -1 | 1): Stop | null {
    const stop = this.stops[this.at + by]
    if (!stop) return null
    this.at += by
    this.arriving = 0
    return stop
  }

  private visit(stop: Stop) {
    const here = this.stops[this.at]
    if (here?.tab === stop.tab && here.index === stop.index) {
      this.stops[this.at] = stop
      return
    }
    this.stops.splice(this.at + 1, this.stops.length, stop)
    this.at += 1
  }

  /** Keeps a tab's stops on their entries when an address changes in place, or a full history drops one to make room. */
  private follow(tab: number, before: Pages, next: Pages) {
    const last = next.urls.length - 1
    if (before.index !== next.index || before.urls.length !== next.urls.length) return
    const gone = before.urls.findIndex((url, index) => url !== next.urls[index])
    const rest = before.urls.filter((_url, index) => index !== gone)
    const dropped = gone >= 0 && gone < last && next.index === last && rest.every((url, index) => url === next.urls[index])
    if (dropped) {
      this.keep((stop) => stop.tab !== tab || stop.index !== gone)
      this.stops = this.stops.map((stop) => (stop.tab === tab && stop.index > gone ? { ...stop, index: stop.index - 1 } : stop))
      return
    }
    const url = next.urls[next.index] ?? ''
    this.stops = this.stops.map((stop) => (stop.tab === tab && stop.index === next.index ? { ...stop, url } : stop))
  }

  /** Drops the stops that fail, and any that then repeat the one before. The one it is on becomes the nearest left behind it. */
  private keep(passes: (stop: Stop) => boolean) {
    const kept: Stop[] = []
    let at = -1
    for (const [index, stop] of this.stops.entries()) {
      const last = kept.at(-1)
      if (passes(stop) && !(last?.tab === stop.tab && last.index === stop.index)) kept.push(stop)
      if (index === this.at) at = kept.length - 1
    }
    this.stops = kept
    this.at = at
  }
}
