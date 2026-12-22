const $ = (id) => document.getElementById(id)
const send = (command, arg) => window.shell.send(command, arg)

let state = null
let resizing = false
let pendingWidth = null
let copiedTimer = null

window.decorClock.startDecorClock()

$('back').onclick = () => send('back')
$('forward').onclick = () => send('forward')
$('reload').onclick = () => send('reload')
$('external').onclick = () => send('open-external')
$('copy-link').onclick = () => {
  send('copy-link')
  // A tick for a moment, as nothing else on screen says the link was copied.
  const button = $('copy-link')
  button.classList.add('copied')
  clearTimeout(copiedTimer)
  copiedTimer = setTimeout(() => button.classList.remove('copied'), 1200)
}
$('update').onclick = () => send('apply-update')
$('show-sidebar').onclick = () => send('toggle-sidebar')
$('hide-sidebar').onclick = () => send('toggle-sidebar')
$('grouping').onclick = () => send('grouping-menu')

// The page sits over everything left of the sidebar, so the strip's view is
// raised for the length of a drag to keep hearing the pointer.
$('resize').onmousedown = (event) => {
  if (event.button !== 0) return
  event.preventDefault()
  resizing = true
  document.body.classList.add('resizing')
  send('overlay', true)
}
$('resize').ondblclick = () => send('sidebar-width', 264)
window.onmousemove = (event) => {
  if (!resizing) return
  const first = pendingWidth === null
  pendingWidth = Math.round(window.innerWidth - event.clientX)
  if (!first) return
  requestAnimationFrame(() => {
    send('sidebar-width', pendingWidth)
    pendingWidth = null
  })
}
window.onmouseup = () => {
  if (!resizing) return
  resizing = false
  document.body.classList.remove('resizing')
  send('overlay', false)
}

function el(tag, className, text) {
  const node = document.createElement(tag)
  if (className) node.className = className
  if (text !== undefined) node.textContent = text
  return node
}

function classes(...names) {
  return names.filter(Boolean).join(' ')
}

function favicon(src) {
  if (!src) return el('span', 'dot')
  const icon = el('img', 'fav')
  icon.src = src
  icon.alt = ''
  icon.onerror = () => icon.replaceWith(el('span', 'dot'))
  return icon
}

// The length of one turn, as set for .spin in chrome.css.
const SPIN_MS = 1100

// Every update from the shell draws the page again, and a new element starts its
// animation from the beginning. Each spinner is started part-way through its turn,
// at the place the clock puts it, so a redrawn one carries on where the last was.
function spinner(title) {
  const spin = el('span', 'spin')
  spin.style.animationDelay = `-${Date.now() % SPIN_MS}ms`
  if (title) spin.title = title
  return spin
}

function closeButton(label, onClose) {
  const close = el('button', 'close')
  close.setAttribute('aria-label', label)
  close.title = label
  close.innerHTML = '<svg viewBox="0 0 10 10"><path d="m2 2 6 6M8 2 2 8" /></svg>'
  close.onmousedown = (event) => event.stopPropagation()
  close.onclick = onClose
  return close
}

function selectable(node, id) {
  node.setAttribute('role', 'tab')
  node.setAttribute('aria-selected', String(id === state.activeId))
  node.onmousedown = (event) => {
    if (event.button === 0) send('select', id)
  }
  node.onauxclick = (event) => {
    if (event.button === 1) send('close', id)
  }
  node.oncontextmenu = () => send('tab-menu', id)
}

function stripTab(tab) {
  const node = el('div', classes('tab', tab.id === state.activeId && 'active', tab.pinned && 'pinned', tab.loading && 'loading'))
  node.title = tab.title
  selectable(node, tab.id)
  if (!tab.pinned)
    node.append(tab.working ? spinner('This agent is at work') : tab.gone ? goneMark(tab.gone) : tab.ci ? el('span', `ci ${tab.ci}`) : favicon(tab.favicon))
  node.append(el('span', 'title', tab.title))
  if (!tab.pinned) node.append(closeButton('Close tab', () => send('close', tab.id)))
  return node
}

function goneMark(gone) {
  const mark = el('span', `ci ${gone}`)
  mark.title = gone === 'merged' ? 'Merged' : 'Closed'
  return mark
}

function railBox(rail, dot) {
  const box = el('span', 'rails')
  box.style.setProperty('--lanes', rail.lanes)
  const segment = (kind, lane, line, span) => {
    const seg = el('span', `seg ${kind} ${line}`)
    seg.style.setProperty('--lane', lane)
    if (span) seg.style.setProperty('--span', span)
    box.append(seg)
  }
  for (const pass of rail.through) segment('through', pass.lane, pass.line)
  if (rail.lane === null) return box
  if (rail.up) segment('up', rail.lane, rail.up)
  if (rail.down) segment('down', rail.lane, rail.down)
  for (const join of rail.joins) segment('join', rail.lane, join.line, join.lane - rail.lane)
  dot.style.setProperty('--lane', rail.lane)
  box.append(dot)
  return box
}

function tabRow({ depth, row, rail }) {
  const nested = rail && rail.lane === null
  const node = el('div', classes('row', `d${depth}`, nested && 'nested', row.id === state.activeId && 'active', row.loading && 'loading'))
  node.title = [row.number === null ? row.title : `#${row.number} ${row.title}`, row.note].filter(Boolean).join('\n')
  selectable(node, row.id)
  const dot = row.working ? spinner('This agent is at work') : row.gone ? goneMark(row.gone) : row.ci ? el('span', `ci ${row.ci}`) : favicon(row.favicon)
  if (!rail) node.append(dot)
  else if (nested) node.append(railBox(rail), dot)
  else node.append(railBox(rail, dot))
  node.append(el('span', 'title', row.title))
  if (row.agent) {
    node.append(spinner('An agent is working on this pull request'))
  }
  if (row.needs > 0) {
    const needs = el('span', 'needs', String(row.needs))
    needs.title = 'Waiting on you'
    node.append(needs)
  }
  if (row.number !== null) node.append(el('span', 'num', `#${row.number}`))
  node.append(closeButton('Close tab', () => send('close', row.id)))
  return node
}

function treeNode(item) {
  if (item.kind === 'tab') return tabRow(item)
  if (item.kind === 'issue') {
    const issue = el('div', 'sub', item.title)
    issue.title = item.title
    return issue
  }
  if (item.kind === 'label') {
    const label = el('div', 'sec')
    label.append(el('span', '', item.title))
    return label
  }
  const node = el('div', 'row group')
  node.setAttribute('aria-expanded', String(item.open))
  node.onclick = () => send('toggle-group', item.id)
  node.append(el('span', classes('caret', item.open && 'open')), el('span', 'title', item.title), el('span', 'num', String(item.count)))
  node.title = item.title
  return node
}

function crumb() {
  return state.crumb.flatMap((part, index) => (index === 0 ? [el('span', '', part)] : [el('i', '', '›'), el('span', '', part)]))
}

function render() {
  if (!state) return
  document.body.classList.toggle('fullscreen', state.fullscreen)
  document.body.classList.toggle('sidebar-open', state.sidebar)
  $('back').disabled = !state.canGoBack
  $('forward').disabled = !state.canGoForward
  $('external').disabled = !state.external
  $('copy-link').disabled = !state.external
  $('update').hidden = !state.updateReady

  document.documentElement.style.setProperty('--sidebar', `${state.width}px`)
  $('sidebar').hidden = !state.sidebar
  $('tabs').hidden = state.sidebar
  $('crumb').hidden = !state.sidebar
  if (state.sidebar) {
    $('crumb').replaceChildren(...crumb())
    $('grouping').textContent = state.grouping
    const nodes = state.nodes.map(treeNode)
    $('nodes').replaceChildren(...(nodes.length ? nodes : [el('div', 'empty', 'No tabs open. A link on the dashboard opens here.')]))
    placeScene()
  } else {
    $('tabs').replaceChildren(...state.tabs.map(stripTab))
  }
}

/** How much of the Christmas scene the tabs may cover before it hides. */
const SCENE_COVER = 0.6
let sceneMarkup = ''

/**
 * The Christmas scene sits at the foot of the sidebar with the tabs drawn over it. Their background fades
 * out below the last of them, so the top of the scene softens away, and the scene hides once they would cover most of
 * it. The markup is drawn by the main process from the dashboard's choices.
 */
function placeScene() {
  const scene = $('scene')
  const body = document.querySelector('.side-body')
  if (state.scene !== sceneMarkup) {
    sceneMarkup = state.scene ?? ''
    scene.innerHTML = sceneMarkup
    clocks.setClocks(scene)
  }
  scene.hidden = !sceneMarkup
  if (scene.hidden) {
    body.classList.remove('over-scene')
    return
  }
  const content = [...body.children].reduce((height, child) => height + child.offsetHeight, 0)
  const height = scene.offsetHeight
  const covered = content - (body.clientHeight - height)
  scene.hidden = covered > height * SCENE_COVER
  body.classList.toggle('over-scene', !scene.hidden)
  body.style.setProperty('--solid', `${content}px`)
}
window.addEventListener('resize', () => state?.sidebar && placeScene())
setInterval(() => sceneMarkup && clocks.setClocks($('scene')), 15_000)

window.shell.onState((next) => {
  state = next
  document.documentElement.dataset.theme = state.theme
  document.documentElement.dataset.animations = state.animations
  render()
})
