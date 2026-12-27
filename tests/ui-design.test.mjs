import test from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import vm from 'node:vm'
import { chromium } from 'playwright-core'

test('ui-design.js does not enter a MutationObserver loop when classList mutations always notify (Firefox Gecko behavior)', () => {
  const source = readFileSync(new URL('../terminal/ui/ui-design.js', import.meta.url), 'utf8')

  const observers = []
  let observerCallbacks = 0

  class FakeElement {
    constructor(tag) {
      this.tagName = tag.toUpperCase()
      this.children = []
      this.parentNode = null
      this.attributes = new Map()
      this.style = {}
      this.dataset = {}
      this._classes = new Set()
      this.offsetLeft = 0
      this.offsetWidth = 80
      this.hidden = false
      const self = this
      this.classList = {
        contains: c => self._classes.has(c),
        add(...cs) {
          for (const c of cs) self._classes.add(c)
          // Simulate Firefox Gecko: classList.add ALWAYS queues a class attribute mutation record.
          notifyObservers({ type: 'attributes', attributeName: 'class', target: self })
        },
        remove(...cs) {
          for (const c of cs) self._classes.delete(c)
          notifyObservers({ type: 'attributes', attributeName: 'class', target: self })
        },
        toggle(c, force) {
          const on = force === undefined ? !self._classes.has(c) : Boolean(force)
          if (on) this.add(c)
          else this.remove(c)
          return on
        },
      }
    }
    set className(val) {
      this._classes = new Set(String(val || '').split(/\s+/).filter(Boolean))
      notifyObservers({ type: 'attributes', attributeName: 'class', target: this })
    }
    get className() { return [...this._classes].join(' ') }
    get isConnected() { return true }
    setAttribute(k, v) {
      this.attributes.set(k, String(v))
      notifyObservers({ type: 'attributes', attributeName: k, target: this })
    }
    getAttribute(k) { return this.attributes.get(k) ?? null }
    hasAttribute(k) { return this.attributes.has(k) }
    append(...nodes) {
      for (const n of nodes) {
        n.parentNode = this
        this.children.push(n)
      }
      notifyObservers({ type: 'childList', target: this, addedNodes: nodes })
    }
    prepend(n) {
      n.parentNode = this
      this.children.unshift(n)
      notifyObservers({ type: 'childList', target: this, addedNodes: [n] })
    }
    matches(sel) {
      return sel.split(',').some(part => {
        const p = part.trim()
        return p.startsWith('.') && this._classes.has(p.slice(1))
      })
    }
    closest(sel) {
      let cur = this
      while (cur) {
        if (cur.matches(sel)) return cur
        cur = cur.parentNode
      }
      return null
    }
    querySelector(sel) {
      if (sel === ':scope > .ui-tab-pill') return this.children.find(c => c._classes.has('ui-tab-pill')) || null
      return null
    }
    querySelectorAll(sel) {
      if (sel === ':scope > button') return this.children.filter(c => c.tagName === 'BUTTON')
      if (sel === 'select' || sel === '.sound-volume-control input[type="range"]') return []
      if (sel.includes('.settings-tabs')) return [dock]
      return []
    }
    addEventListener() {}
  }

  class FakeButton extends FakeElement { constructor() { super('button') } }
  class FakeSelect extends FakeElement { constructor() { super('select') } }
  class FakeInput extends FakeElement { constructor() { super('input') } }

  const pendingRecords = []
  function notifyObservers(rec) {
    for (const obs of observers) {
      if (!obs.target) continue
      let cur = rec.target
      let inside = false
      while (cur) {
        if (cur === obs.target) { inside = true; break }
        cur = cur.parentNode
      }
      if (!inside) continue
      if (rec.type === 'attributes' && !obs.opts.attributes) continue
      if (rec.type === 'childList' && !obs.opts.childList) continue
      if (rec.type === 'attributes' && obs.opts.attributeFilter && !obs.opts.attributeFilter.includes(rec.attributeName)) continue
      pendingRecords.push({ obs, rec })
    }
  }

  const rafQueue = []
  function drainMicroAndRaf(limit = 50) {
    let steps = 0
    while ((pendingRecords.length || rafQueue.length) && steps < limit) {
      steps++
      while (pendingRecords.length) {
        const batch = new Map()
        while (pendingRecords.length) {
          const { obs, rec } = pendingRecords.shift()
          if (!batch.has(obs)) batch.set(obs, [])
          batch.get(obs).push(rec)
        }
        for (const [obs, recs] of batch) {
          observerCallbacks++
          assert.ok(observerCallbacks < 25, `MutationObserver fired too many times (${observerCallbacks})`)
          obs.cb(recs)
        }
      }
      if (rafQueue.length) {
        const fn = rafQueue.shift()
        fn()
      }
    }
    assert.equal(pendingRecords.length, 0, 'MutationObserver queue should settle cleanly')
  }

  const body = new FakeElement('body')
  const dock = new FakeElement('div')
  dock.className = 'settings-tabs'
  const tab1 = new FakeButton()
  tab1.setAttribute('aria-selected', 'true')
  tab1.offsetLeft = 4
  const tab2 = new FakeButton()
  tab2.setAttribute('aria-selected', 'false')
  tab2.offsetLeft = 90
  dock.append(tab1, tab2)
  body.append(dock)

  const doc = {
    readyState: 'complete',
    body,
    addEventListener() {},
    createElement: tag => tag === 'button' ? new FakeButton() : new FakeElement(tag),
    querySelectorAll: sel => body.querySelectorAll(sel),
  }

  const sandbox = {
    document: doc,
    window: { innerWidth: 1200, innerHeight: 800, addEventListener() {} },
    Element: FakeElement,
    HTMLElement: FakeElement,
    HTMLButtonElement: FakeButton,
    HTMLSelectElement: FakeSelect,
    HTMLInputElement: FakeInput,
    Document: Object,
    MutationObserver: class {
      constructor(cb) { this.cb = cb; this.target = null; this.opts = {} }
      observe(target, opts) { this.target = target; this.opts = opts || {}; observers.push(this) }
    },
    ResizeObserver: class {
      constructor(cb) { this.cb = cb }
      observe() {}
    },
    requestAnimationFrame: fn => { rafQueue.push(fn); return rafQueue.length },
    setTimeout: fn => { fn(); return 1 },
    clearTimeout() {},
  }

  vm.runInNewContext(source, sandbox)
  drainMicroAndRaf()

  // Switch active tab and ensure it settles cleanly without looping.
  tab1.setAttribute('aria-selected', 'false')
  tab2.setAttribute('aria-selected', 'true')
  drainMicroAndRaf()

  const pill = dock.querySelector(':scope > .ui-tab-pill')
  assert.ok(pill, 'gliding pill should be mounted in tab dock')
  assert.equal(pill.style.transform, 'translateX(90px) scaleY(1)')
  assert.ok(observerCallbacks <= 4, `expected <= 4 observer callbacks, got ${observerCallbacks}`)
})

test('destructive buttons stay red with white labels when the theme uses pink for accents and errors', async t => {
  const executablePath = [chromium.executablePath(), '/usr/local/bin/chromium', '/usr/bin/chromium', '/usr/bin/google-chrome'].find(existsSync)
  if (!executablePath) return t.skip('Chromium unavailable')
  const browser = await chromium.launch({ executablePath, args: ['--no-sandbox'] })
  t.after(() => browser.close())
  const page = await browser.newPage()
  const read = path => readFileSync(new URL('../terminal/' + path, import.meta.url), 'utf8')
  await page.route('**/*', route => route.abort())
  await page.setContent(read('index.html').replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, ''))
  for (const file of ['style.css', 'proxy.css', 'plugins.css', 'ui-design.css']) {
    await page.addStyleTag({ content: read(file) })
  }
  await page.addStyleTag({ content: ':root { --danger: pink; --link: pink; --danger-fg: black } * { transition: none !important }' })
  for (const theme of ['dark', 'light', 'silver']) {
    const failures = await page.evaluate(theme => {
      document.documentElement.dataset.theme = theme
      const isRed = id => {
        const style = getComputedStyle(document.getElementById(id))
        return style.backgroundColor === 'rgb(204, 25, 25)' && style.color === 'rgb(255, 255, 255)'
      }
      const destructive = ['security-logout-btn', 'security-logout-all-btn', 'logout-account', 'github-disconnect',
        'delete-project', 'delete-account', 'delete-list', 'reset-permissions', 'reset-dev-settings', 'security-totp-disable-btn']
      const regular = ['dialog-cancel', 'security-totp-enable-btn', 'schedule-cancel-edit']
      return [...destructive.filter(id => !isRed(id)), ...regular.filter(isRed)]
    }, theme)
    assert.deepEqual(failures, [], theme)
  }
})
