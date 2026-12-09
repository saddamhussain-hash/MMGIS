// NexSat tools for MMGIS. Each tool is a thin MMGIS tool module: MMGIS owns the toolbar button, the tool panel and the
// per-mission on/off switch (Configure > Tools). The working code (GeoTIFF reader, STAC client, report viewer, the link
// to the NexSat server) is supplied by the NexSat Desktop shell, because it needs local files and the encrypted key
// store, which a web page must not have. In a plain browser the tool says so instead of failing.
const WAIT_MS = 20000

function waitForShell() {
    return new Promise((resolve) => {
        const t0 = Date.now()
        const tick = () => {
            const NX = window.NX
            if (NX && NX.ready === true && NX.mount) return resolve(NX)
            if (Date.now() - t0 > WAIT_MS) return resolve(null)
            setTimeout(tick, 150)
        }
        tick()
    })
}

export function makeTool(title, tabs, width) {
    return {
        height: 0,
        width: width || 440,
        made: false,
        make() {
            const panel = document.getElementById('toolPanel')
            if (!panel) return
            panel.innerHTML = ''
            const host = document.createElement('div')
            host.className = 'nexsatToolHost'
            host.style.cssText =
                'height:100%;display:flex;flex-direction:column;overflow:hidden;'
            const note = document.createElement('div')
            note.style.cssText =
                'padding:16px;font-size:13px;line-height:1.5;color:var(--color-f,#ccc);'
            note.textContent = window.nexsatDesktop
                ? 'Starting ' + title + '...'
                : title +
                  ' runs inside the NexSat Desktop app, which supplies local file access and the NexSat sign-in. Open this mission in NexSat Desktop to use it.'
            host.appendChild(note)
            panel.appendChild(host)
            this.made = true
            if (!window.nexsatDesktop) return
            waitForShell().then((NX) => {
                if (!this.made) return
                if (!NX) {
                    note.textContent =
                        title +
                        ' could not start. See Help > Open log folder.'
                    return
                }
                host.removeChild(note)
                NX.mount(host, tabs)
            })
        },
        destroy() {
            this.made = false
            if (window.NX && window.NX.unmount) window.NX.unmount()
        },
    }
}
