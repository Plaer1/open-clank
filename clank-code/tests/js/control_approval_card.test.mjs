// chatRenderer.js and settings.js need a full browser to import, so the pure/DOM functions are
// sliced out of the source text and evaluated with minimal stubs.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { approvalChoices, approvalReview, exactOperationDetails, hasAdditionalOperationDetails } from '../../static/js/operationExplanation.js'

const slice = (file, name) => {
  const src = readFileSync(new URL(`../../static/js/${file}`, import.meta.url), 'utf8')
  const candidates = ['export function', 'export async function', 'function', 'async function']
  const start = candidates.map(prefix => src.indexOf(`
${prefix} ${name}(`) + 1).find(index => index > 0) ?? -1
  assert.ok(start >= 0, name)
  const end = src.indexOf('\n}\n', start)
  return src.slice(start, end + 2).replace(/^export /, '')
}
const helperSrc = slice('chatRenderer.js', 'controlPermissionView')
const cardSrc = slice('chatRenderer.js', 'renderPermissionCard')
const controlView = new Function(`${helperSrc}; return controlPermissionView`)()
const desktopControlDisabled = new Function(`${slice('settings.js', 'desktopControlDisabled')}; return desktopControlDisabled`)()

const T = 'lifetools_abc_control_desktop'
const text256 = Array.from({ length: 8 }, (_, i) => `line ${i}\t${'x'.repeat(30)}`).join('\n').slice(0, 256).padEnd(256, 'y')
assert.equal(text256.length, 256)

// helper
const v = controlView({ permission_type: T, detail: { summary: text256, args: {} } })
assert.equal(v.title, 'Desktop control')
assert.equal(v.summary, text256)
assert.deepEqual(v.options.map(o => o.id), ['once', 'reject'])
assert.equal(controlView({ permission_type: T, detail: { summary: '<img src=x onerror=alert(1)>' } }).summary, '<img src=x onerror=alert(1)>')
for (const detail of [undefined, {}, { summary: 5 }, { summary: '' }]) {
  const m = controlView({ permission_type: T, detail })
  assert.equal(m.summary, 'Details unavailable')
  assert.deepEqual(m.options.map(o => o.id), ['reject'])
}
assert.equal(controlView({ permission_type: 'bash', detail: { summary: 'x' } }), null)
assert.equal(controlView({ permission_type: 'lifetools_control_desktop' }), null)

// card rendering with a minimal DOM
class El {
  constructor(t) {
    this.tag = t; this.children = []; this.dataset = {}; this.style = {}; this.attrs = {}; this.L = {}; this.className = ''; this._t = ''
    this.classList = { add: name => { this.className += ` ${name}` } }
  }
  set textContent(x) { this._t = String(x); this.children = [] }
  get textContent() { return this._t + this.children.map(c => c.textContent).join('') }
  appendChild(c) { c.parent = this; this.children.push(c); return c }
  append(...c) {
    c.forEach(child => {
      if (typeof child === 'string') {
        const text = new El('#text')
        text.textContent = child
        child = text
      }
      this.appendChild(child)
    })
  }
  get isConnected() { return !!this.parent && this.parent.children.includes(this) }
  setAttribute(k, x) { this.attrs[k] = x }
  addEventListener(e, f) { this.L[e] = f }
  remove() { this.parent.children = this.parent.children.filter(c => c !== this) }
  scrollIntoView() {}
  focus() { focused = this }
  contains(node) { return this.all(e => e === node).length > 0 }
  all(p, o = []) { if (p(this)) o.push(this); this.children.forEach(c => c.all(p, o)); return o }
  querySelectorAll(sel) {
    return this.all(e => sel.includes('data-request-id') ?
      e.dataset.requestId && e.className.includes('permission-card') : ['button', 'input'].includes(e.tag))
  }
  querySelector(sel) { const id = /\[data-option-id="(.+)"\]/.exec(sel)?.[1]; return this.all(e => e.dataset.optionId === id)[0] || null }
}
let focused = null
const chat = new El('div')
const workshop = new El('div')
const doc = {
  get activeElement() { return focused },
  getElementById: () => chat, createElement: t => new El(t), dispatchEvent() {},
  querySelectorAll: selector => [...chat.querySelectorAll(selector), ...workshop.querySelectorAll(selector)],
}
const renderer = (fetch, watchControlStop) => new Function('document', 'exactOperationDetails',
  'hasAdditionalOperationDetails', 'verifiedOperationExplanation', 'window', 'console', 'FormData',
  'approvalChoices', 'approvalReview', 'fetch', 'watchControlStop', 'CustomEvent',
  `const permissionSubmissions = new Set(); ${helperSrc}; ${cardSrc}; return renderPermissionCard`)(doc, exactOperationDetails,
  hasAdditionalOperationDetails, async () => null, {}, console, class { append() {} },
  approvalChoices, approvalReview, fetch, watchControlStop, class {})
const render = renderer()
const buttons = c => c.all(e => e.tag === 'button')

const card = render({ request_id: 'r1', options: ['once', 'reject'], permission_type: T, detail: { summary: text256, args: {} } }, 's1')
assert.ok(card.textContent.includes('Desktop control') && !card.textContent.includes(T))
assert.ok(card.textContent.includes(text256))
assert.ok(card.textContent.includes('This acts on your real desktop. Effects are not verified automatically.'))
assert.deepEqual(buttons(card).map(b => b.textContent), ['Allow once', 'Reject'])
assert.equal(focused.textContent, 'Reject')
assert.ok(!buttons(card).some(b => b.L.keydown))
const evil = render({ request_id: 'r2', permission_type: T, detail: { summary: '<img src=x onerror=alert(1)>' } }, 's1')
assert.ok(evil.textContent.includes('<img src=x onerror=alert(1)>'))
assert.equal(evil.all(e => e.tag === 'img').length, 0)
const none = render({ request_id: 'r3', options: ['once', 'reject'], permission_type: T, detail: {} }, 's1')
assert.deepEqual(buttons(none).map(b => b.textContent), ['Reject'])
assert.ok(none.textContent.includes('Details unavailable'))

// Old cards lacking server limits never gain remembered choices on restore.
const other = render({ request_id: 'r4', permission_type: 'edit', detail: { filepath: '/a/b' } }, 's1')
assert.deepEqual(buttons(other).map(b => b.textContent), ['Reload'])
assert.deepEqual(buttons(evil).map(b => b.textContent), ['Reload'])
assert.deepEqual(approvalChoices({ choices: {}, options: ['once'] }, {}), [])
const changed = render({ request_id: 'r4', permission_type: 'edit', options: ['once', 'reject'] }, 's1')
assert.deepEqual(buttons(changed).map(b => b.dataset.optionId), ['once', 'reject'])
buttons(changed)[0].focus()
const narrowed = render({ request_id: 'r4', permission_type: 'edit', options: ['reject'], revision: 2 }, 's1', { restored: true })
assert.equal(focused, buttons(narrowed)[0])
assert.equal(render({ request_id: 'r4', permission_type: 'edit', options: ['once'], revision: 1 }, 's1'), narrowed)
assert.equal(changed.isConnected, false)
assert.deepEqual(buttons(narrowed).map(b => b.dataset.optionId), ['reject'])
assert.deepEqual(approvalChoices({ choices: [], options: ['once'] }, {}), [])
assert.deepEqual(approvalChoices({ options: ['chat', 'workspace', 'always'] }, {}), [])
assert.ok(other.textContent.includes('Review a file edit'))
assert.ok(!other.textContent.includes('Effect details unavailable'))

const skill = { request_id: 'native_perm_skill', permission_type: 'skill', choices: ['once', { id: 'always', scope: 'alice · skill · compose.verify' }, 'reject'],
  remember_skill: 'compose.verify', approval_account: 'alice', detail: { tool: 'skill', patterns: ['compose.verify'] } }
const persistent = render(skill, 's1')
assert.deepEqual(buttons(persistent).map(b => b.textContent),
  ['Yes once', 'Yes foreveralice · skill · compose.verify · Across this account until revoked', 'Reject'])
assert.deepEqual(buttons(render({...skill, request_id: 'native_perm_shop'}, 's1', { onceOrReject: true })).map(b => b.textContent), ['Yes once', 'Reject'])

const mixed = {
  request_id: 'shell_perm_mixed', session_id: 's1', permission_type: 'shell',
  detail: {
    command: 'printf example | rm report.txt', workdir: '/work', binding: 'a'.repeat(64),
    review_reason: 'Your Strict profile requires approval.',
    effects: [{ stage: 2, action: 'remove', target: 'report.txt', certainty: 'matched' }],
  },
  options: ['once', 'reject'],
}
const reviewCard = render(mixed, 's1', { restored: true })
assert.equal(render(mixed, 's1'), reviewCard, 'restored plus live delivery produces one card')
assert.equal(render(mixed, 'other'), null, 'card cannot be attached to a different chat')
assert.deepEqual(buttons(reviewCard).map(b => b.dataset.optionId), ['once', 'reject'])
assert.ok(reviewCard.textContent.includes('Command segment 2 · Delete files or directories: report.txt'))
assert.ok(reviewCard.textContent.includes(mixed.detail.review_reason))
const disclosure = reviewCard.all(e => e.tag === 'details')
assert.equal(disclosure.length, 1)
assert.ok(disclosure[0].textContent.includes(mixed.detail.command))
assert.ok(disclosure[0].textContent.includes(mixed.detail.binding))

const scoped = render({
  ...mixed, request_id: 'shell_perm_scoped', choices: ['once', { id: 'chat', scope: 'Exact operation · aaaaaaaaaaaa' }, { id: 'always', scope: 'Exact operation · aaaaaaaaaaaa' }, 'reject'],
}, 's1')
assert.deepEqual(buttons(scoped).map(b => b.dataset.optionId), ['once', 'chat', 'always', 'reject'])
assert.ok(buttons(scoped)[1].textContent.includes('Exact operation · aaaaaaaaaaaa'))
const sudo = render({ ...mixed, request_id: 'sudo_perm_1', sudo_password: true }, 's1')
assert.equal(sudo, null)
const elevated = render({
  ...mixed, request_id: 'shell_perm_elevated',
  detail: { ...mixed.detail, destructive_actions: ['privilege'] },
  choices: ['once', { id: 'chat', scope: 'Exact operation · aaaaaaaaaaaa' }, { id: 'always', scope: 'Exact operation · aaaaaaaaaaaa' }, 'reject'],
}, 's1')
assert.deepEqual(buttons(elevated).map(b => b.dataset.optionId), ['once', 'reject'])
assert.ok(elevated.textContent.includes('trusted local terminal'))


// settings rule
// control, capture and accessibility are independent: nothing disables the control toggle
assert.equal(desktopControlDisabled(false), false)
assert.equal(desktopControlDisabled(true), false)
// reading approval card
assert.equal(controlView({ permission_type: 'lifetools_abc_inspect_desktop', detail: { summary: 'Read the open window of Demo' } }).title, 'Read an application window')

// Stop button: bounded watch that survives the human's reading time
const stopSrc = ['controlStopVisible', 'controlStopChat', 'controlStopStatus', 'watchControlStop', 'checkControlStopOnLoad'].map(n => slice('chatRenderer.js', n)).join('\n')
let tick = null
let stopChat = new El('div')
let calls = []
let statusBody = { session_active: false, accessibility_active: false, busy: false }
const stopFetch = async (url, init) => { calls.push([url, init?.method || 'GET']); return url.includes('/status?') ? { ok: true, json: async () => statusBody } : { ok: true, json: async () => ({ taken_over: true, takeoverScope: 'host' }) } }
const settle = () => new Promise(r => setTimeout(r, 5))
const makeStop = () => {
  stopChat = new El('div'); tick = null; calls = []
  return new Function('document', 'window', 'setInterval', 'clearInterval', `let controlStopCard = null, controlStopTimer = null, controlStopQuiet = 0, controlStopLimit = 3; ${stopSrc}; return { controlStopVisible, watchControlStop, checkControlStopOnLoad }`)(
    { dispatchEvent(event) { assert.equal(event.type, "openclank:desktop-control-stopped") }, getElementById: () => stopChat, createElement: t => new El(t) }, { sessionModule: { getCurrentSessionId: () => 's1' } }, f => { tick = f; return 1 }, () => { tick = null })
}
let api = makeStop()
assert.equal(api.controlStopVisible(null), false)
assert.equal(api.controlStopVisible({ session_active: false }), false)
assert.equal(api.controlStopVisible({ accessibility_active: true }), true)

// card rendered (watch starts), 10 s pass with no session: the watch has ended, no button
api.watchControlStop(stopFetch); await settle()
for (let i = 0; i < 5 && tick; i++) { await tick(); await settle() }
assert.equal(tick, null, 'the watch ends after the quiet window')
assert.equal(buttons(stopChat).length, 0)
// Allow clicked: the watch restarts with a long window, survives a quiet gap, then the session becomes active
api.watchControlStop(stopFetch, 15); await settle()
for (let i = 0; i < 8; i++) { await tick(); await settle() }
assert.notEqual(tick, null, 'still waiting for the helper to become active')
assert.equal(buttons(stopChat).length, 0)
statusBody = { session_active: true }
await tick(); await settle()
assert.deepEqual(buttons(stopChat).map(b => b.textContent), ['Stop desktop control on this host'])
assert.ok(stopChat.textContent.includes('Stop ends desktop control on this host.'))
statusBody = { session_active: true, activity: [{ takeoverShortcut: '<Ctrl+Escape>', cursorOverlayAtBegin: true }] }
await tick(); await settle()
assert.ok(stopChat.textContent.includes('Takeover key <Ctrl+Escape>'))
assert.ok(stopChat.textContent.includes('available at start'))
assert.equal(stopChat.all(e => e.tag === 'img').length, 0)
// Stop clicked: POST, button gone, then polling ends after the quiet window
statusBody = { session_active: false }
buttons(stopChat)[0].L.click(); await settle()
assert.ok(calls.some(c => c[0] === '/api/desktop-control/stop' && c[1] === 'POST'))
assert.equal(buttons(stopChat).length, 0, 'the button goes away after Stop')
for (let i = 0; i < 4 && tick; i++) { await tick(); await settle() }
assert.equal(tick, null, 'polling ends once the session has been inactive for the quiet window')

// page load with an active session shows the button; with nothing running nothing starts
api = makeStop(); statusBody = { session_active: true }
await api.checkControlStopOnLoad(stopFetch); await settle()
assert.deepEqual(buttons(stopChat).map(b => b.textContent), ['Stop desktop control on this host'])
api = makeStop(); statusBody = { session_active: false }
await api.checkControlStopOnLoad(stopFetch); await settle()
assert.equal(tick, null); assert.equal(buttons(stopChat).length, 0)

// the Allow answer on a control card restarts the watch with the long window; Reject does not
const spy = []
const renderSpy = renderer(async () => ({ ok: true, status: 200, json: async () => ({}) }), (f, n) => spy.push(n))
const ac = renderSpy({ request_id: 'r9', options: ['once', 'reject'], permission_type: T, detail: { summary: 'Click left at (1, 2)' } }, 's9')
assert.deepEqual(spy, [undefined], 'card render starts the watch')
const allow = buttons(ac).find(b => b.textContent.includes('Allow once')); allow.L.click(); await settle()
assert.deepEqual(spy, [undefined, 15])
let resolveCalls = 0
const renderStale = renderer(async () => {
  resolveCalls++
  return { ok: false, status: 409 }
})
const stale = renderStale({ ...mixed, request_id: 'shell_perm_stale' }, 's1')
const once = buttons(stale)[0]
once.L.click(); once.L.click(); await settle()
assert.equal(resolveCalls, 1, 'a pending answer suppresses duplicate clicks')
assert.ok(stale.textContent.includes('This approval is unavailable'))
assert.deepEqual(buttons(stale), [])
let release
let submissions = 0
const shared = renderer(() => new Promise(resolve => { submissions++; release = resolve }))
const offer = { ...mixed, request_id: 'shared', choices: ['once', {id:'workspace',scope:'This workspace'}, 'reject'] }
const main = shared(offer, 's1')
const shop = shared(offer, 's1', { container: workshop, restored: true })
const saving = buttons(shop)[1].L.click()
await buttons(main)[0].L.click()
assert.equal(submissions, 1)
release({ ok: true, json: async () => ({ remembered_scope: 'This workspace' }) })
await saving
assert.equal(shop.dataset.permissionReceipt, 'true')
assert.deepEqual(buttons(main), [])
assert.equal(shared({ ...offer, choices: ['reject'] }, 's1', { container: workshop }), shop)
const stopped = shared({ ...offer, request_id: 'stopped' }, 's1')
const late = buttons(stopped)[0].L.click()
stopped.dismissPermission('The turn was stopped.')
release({ ok: true, json: async () => ({ remembered_scope: 'workspace' }) })
await late
assert.ok(stopped.textContent.includes('The turn was stopped.'))
assert.equal(stopped.dataset.permissionReceipt, undefined)
const old = shared({ ...offer, request_id: 'changing', revision: 1 }, 's1')
shared({ ...offer, request_id: 'changing', revision: 2 }, 's1', { container: workshop })
await buttons(old)[0].L.click()
assert.equal(submissions, 2, 'stale view never submitted')
const refreshed = shared({ ...offer, request_id: 'changing', revision: 2 }, 's1')
assert.equal(buttons(refreshed).length, 3)
const replacedSubmission = buttons(refreshed)[0].L.click()
const replacement = shared({ ...offer, request_id: 'changing', revision: 3, choices: ['reject'] }, 's1')
release({ ok: false, status: 409 })
await replacedSubmission
assert.deepEqual(buttons(replacement).map(b => b.dataset.optionId), ['reject'])
console.log('control_approval_card ok')
