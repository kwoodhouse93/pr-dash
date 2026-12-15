/** What the server tells a page that is open: the tag of each thing it can read. One that differs from the last has changed. */
export type ChangeTags = { snapshot: string; queue: string }
