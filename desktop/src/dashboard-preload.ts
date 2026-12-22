import { contextBridge, ipcRenderer } from 'electron'

// What the dashboard may ask of the window. A page opened from the dashboard can inherit this script, so the window
// takes these only from the dashboard's own page.
contextBridge.exposeInMainWorld('prDashShell', {
  frame: (rail: number, bar: number) => ipcRenderer.send('dashboard', 'frame', rail, bar),
  front: () => ipcRenderer.send('dashboard', 'front'),
})
