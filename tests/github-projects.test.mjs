import assert from 'node:assert/strict'
import test from 'node:test'
import { GitHubProjects } from '../scripts/github-projects.mjs'

function makeResponse(body, { status = 200, headers = {} } = {}) {
  const map = new Headers(headers)
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: map,
    async json() { return body },
  }
}

test('GitHubProjects lists owner/shared/archived repos, caches with ETag, and never leaks tokens', async () => {
  let token = 'gho_secret_token_999'
  const calls = []
  const fakeFetch = async (url, init) => {
    calls.push({ url, auth: init.headers.Authorization, etag: init.headers['If-None-Match'] })
    if (url === 'https://api.github.com/user') {
      return makeResponse({ login: 'yrmuq' }, { headers: { etag: '"u1"', 'x-ratelimit-remaining': '4990' } })
    }
    if (url.includes('/user/repos')) {
      if (init.headers['If-None-Match'] === '"r1"') {
        return makeResponse(null, { status: 304, headers: { 'x-ratelimit-remaining': '4990' } })
      }
      const isShared = url.includes('collaborator')
      const rows = [
        { full_name: 'yrmuq/utaru', name: 'utaru', owner: { login: 'yrmuq' }, private: false, archived: false, html_url: 'https://github.com/yrmuq/utaru', updated_at: '2026-12-15T10:00:00Z' },
        { full_name: 'yrmuq/legacy', name: 'legacy', owner: { login: 'yrmuq' }, private: true, archived: true, html_url: 'https://github.com/yrmuq/legacy', updated_at: '2026-11-01T10:00:00Z' },
        ...(isShared ? [{ full_name: 'org/shared-app', name: 'shared-app', owner: { login: 'org' }, private: true, archived: false, html_url: 'https://github.com/org/shared-app', updated_at: '2026-12-14T10:00:00Z' }] : []),
      ]
      return makeResponse(rows, { headers: { etag: '"r1"', 'x-ratelimit-remaining': '4989' } })
    }
    throw new Error('Unexpected URL: ' + url)
  }

  const projects = new GitHubProjects({ token: async () => token }, fakeFetch)

  const defaultList = await projects.api({ action: 'repos' })
  assert.equal(defaultList.login, 'yrmuq')
  assert.deepEqual(defaultList.repos.map(r => r.fullName), ['yrmuq/utaru'])
  assert.doesNotMatch(JSON.stringify(defaultList), /gho_secret_token_999/)

  // Refresh uses ETag -> 304 preserves cached data without re-downloading.
  const refreshed = await projects.api({ action: 'repos', refresh: true })
  assert.deepEqual(refreshed.repos.map(r => r.fullName), ['yrmuq/utaru'])
  assert.ok(calls.some(c => c.etag === '"r1"'))

  // Enabling archived + shared includes both archived own repos and collaborator repos.
  const expanded = await projects.api({ action: 'repos', archived: true, shared: true })
  assert.deepEqual(expanded.repos.map(r => r.fullName), ['yrmuq/utaru', 'yrmuq/legacy', 'org/shared-app'])

  // Disconnecting GitHub throws UTR-607.
  token = ''
  await assert.rejects(() => projects.api({ action: 'repos' }), { code: 'UTR-607' })
})

test('GitHubProjects overview filters PRs out of issues, caps actions to 5, and fetches detail views', async () => {
  const fakeFetch = async url => {
    if (url.includes('/issues?')) {
      return makeResponse([
        { id: 1, number: 12, title: 'Real bug', state: 'open', html_url: 'https://github.com/yrmuq/utaru/issues/12', user: { login: 'alice' }, labels: [{ name: 'bug', color: 'f00' }], updated_at: '2026-12-15T12:00:00Z' },
        { id: 2, number: 13, title: 'PR masquerading as issue', state: 'open', pull_request: {}, html_url: 'https://github.com/yrmuq/utaru/pull/13', user: { login: 'bob' } },
      ])
    }
    if (url.includes('/pulls?')) {
      return makeResponse([
        { id: 20, number: 13, title: 'Fix proxy', state: 'open', draft: true, html_url: 'https://github.com/yrmuq/utaru/pull/13', user: { login: 'bob' }, head: { ref: 'fix' }, base: { ref: 'dev' } },
        { id: 21, number: 10, title: 'Merged PR', state: 'closed', merged_at: '2026-12-14T00:00:00Z', html_url: 'https://github.com/yrmuq/utaru/pull/10', user: { login: 'yrmuq' } },
      ], { headers: { link: '<https://api.github.com/next>; rel="next"' } })
    }
    if (url.includes('/actions/runs?')) {
      return makeResponse({
        workflow_runs: Array.from({ length: 7 }, (_, i) => ({
          id: 100 + i, run_number: 50 - i, name: 'CI', display_title: `Run ${i}`,
          status: i === 0 ? 'in_progress' : 'completed',
          conclusion: i === 0 ? null : i === 1 ? 'failure' : 'success',
          head_branch: 'dev', html_url: `https://github.com/yrmuq/utaru/actions/runs/${100 + i}`,
        })),
      })
    }
    if (url.endsWith('/issues/12')) {
      return makeResponse({ id: 1, number: 12, title: 'Real bug', state: 'open', body: 'Details here', html_url: 'https://github.com/yrmuq/utaru/issues/12', user: { login: 'alice' } })
    }
    if (url.endsWith('/issues/12/comments?per_page=30')) {
      return makeResponse([{ id: 501, user: { login: 'yrmuq' }, body: 'Fixed!', created_at: '2026-12-15T13:00:00Z' }])
    }
    if (url.endsWith('/actions/runs/100')) {
      return makeResponse({ id: 100, run_number: 50, name: 'CI', display_title: 'Run 0', status: 'completed', conclusion: 'failure', head_branch: 'dev', head_sha: 'abcdef123456', html_url: 'https://github.com/yrmuq/utaru/actions/runs/100' })
    }
    if (url.endsWith('/actions/runs/100/jobs?per_page=50')) {
      return makeResponse({
        jobs: [{
          id: 900, name: 'build', status: 'completed', conclusion: 'failure',
          steps: [{ name: 'test', status: 'completed', conclusion: 'failure', number: 1 }],
        }],
      })
    }
    throw new Error('Unexpected URL: ' + url)
  }

  const projects = new GitHubProjects({ token: async () => 'tok' }, fakeFetch)
  const overview = await projects.api({ action: 'overview', repo: 'yrmuq/utaru', state: 'open' })
  assert.equal(overview.issues.length, 1)
  assert.equal(overview.issues[0].number, 12)
  assert.equal(overview.pulls.map(p => p.status).join(','), 'draft,merged')
  assert.equal(overview.actions.length, 5)
  assert.equal(overview.actions[0].status, 'in_progress')
  assert.equal(overview.actions[1].status, 'failure')
  assert.equal(overview.actions[2].status, 'success')

  const pagedPulls = await projects.api({ action: 'items', repo: 'yrmuq/utaru', kind: 'pulls', page: 1 })
  assert.equal(pagedPulls.hasMore, true)

  const issueDetail = await projects.api({ action: 'detail', repo: 'yrmuq/utaru', kind: 'issue', id: 12 })
  assert.equal(issueDetail.item.body, 'Details here')
  assert.equal(issueDetail.item.comments.length, 1)

  const actionDetail = await projects.api({ action: 'detail', repo: 'yrmuq/utaru', kind: 'action', id: 100 })
  assert.equal(actionDetail.item.sha, 'abcdef1')
  assert.equal(actionDetail.item.jobs[0].steps[0].status, 'failure')

  await assert.rejects(() => projects.api({ action: 'overview', repo: '../bad' }), { code: 'UTR-609' })
})

test('GitHubProjects backs off cleanly with UTR-608 when GitHub rate limit is exhausted', async () => {
  let hits = 0
  const fakeFetch = async () => {
    hits += 1
    return makeResponse({ message: 'rate limit' }, {
      status: 403,
      headers: { 'x-ratelimit-remaining': '0', 'retry-after': '120' },
    })
  }
  const projects = new GitHubProjects({ token: async () => 'tok' }, fakeFetch)
  await assert.rejects(() => projects.api({ action: 'repos' }), { code: 'UTR-608' })
  // Second call fails fast without hitting GitHub again during backoff.
  await assert.rejects(() => projects.api({ action: 'repos' }), { code: 'UTR-608' })
  assert.equal(hits, 1)
})

test('GitHub continues beyond five repo pages and skips PR-only issue pages without hiding Actions outages', async () => {
  const page = (rows, more) => makeResponse(rows, { headers: more ? {link: '<next>; rel="next"'} : {} })
  let broken = false
  const api = new GitHubProjects({ token: async () => 'test' }, async url => {
    const u = new URL(url)
    const n = Number(u.searchParams.get('page') || 1)
    if (u.pathname === '/user') return makeResponse({ login: 'example' })
    if (u.pathname === '/user/repos') return page(Array.from({ length: 100 }, (_,i) => ({ full_name: 'owner/repo-' + n + '-' + i })), n < 6)
    if (u.pathname.endsWith('/actions/runs')) return broken ? makeResponse(null, {status:500}) : makeResponse({workflow_runs:[]})
    if (u.pathname.endsWith('/pulls')) return page([])
    if (u.pathname.endsWith('/issues')) return n === 1 ? page([{ number: 1, pull_request: {} }], true) : page([{ number: 2, title:'Found' }])
    throw new Error(url)
  })
  assert.equal((await api.repos()).repos.length, 600)
  assert.equal((await api.overview('owner/name')).issues[0].number, 2)
  broken = true
  const partial = await api.overview('owner/name', {refresh:true})
  assert.equal(partial.actionsError, 'UTR-609')
  assert.equal(partial.issues[0].number, 2)
  assert.equal((await api.overview('owner/name')).actionsError, 'UTR-609')
  await assert.rejects(api.items('owner/name', 'actions'), {code:'UTR-609'})
})

test('a late failed refresh cannot restore the preceding GitHub account’s cached list', async () => {
  let token = 'first'
  const gate = Promise.withResolvers()
  const started = Promise.withResolvers()
  let pause = false
  const api = new GitHubProjects({ token: async () => token }, async url => {
    if (url.endsWith('/user')) return makeResponse({ login: token })
    if (pause) {
      started.resolve()
      return gate.promise
    }
    return makeResponse([{ full_name: token + '/repo' }])
  })
  await api.repos()
  pause = true
  const stale = api.repos({refresh: true})
  await started.promise
  pause = false
  token = 'second'
  assert.equal((await api.repos()).repos[0].fullName, 'second/repo')
  gate.resolve(makeResponse(null, {status: 500}))
  await assert.rejects(stale, { code: 'UTR-607' })
  assert.equal((await api.repos()).repos[0].fullName, 'second/repo')
})
