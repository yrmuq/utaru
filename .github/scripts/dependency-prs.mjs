import { appendFileSync, readFileSync } from 'node:fs';
import { api, gh, propose, readAt, repo, reports, sameAdvisory, shaPattern, tip } from './deps.mjs';
import { semver, updateNpm } from './npm-fixes.mjs';

const event = JSON.parse(readFileSync(process.env.GITHUB_EVENT_PATH, 'utf8'));
const dependabot = (pull) => pull.user.login === 'dependabot[bot]' && pull.head.ref.startsWith('dependabot/');
const updater = (pull) => pull.user.login === process.env.GITHUB_REPOSITORY_OWNER &&
  /^automation\/utaru-(?:npm|npm-runtime|ubuntu|waivers)-[a-f0-9]{12}$/.test(pull.head.ref);
const fromRepo = (pull) => pull.head.repo?.full_name === repo;
const open = (pull) => pull.state === 'open' && !pull.draft && fromRepo(pull);
const pullAt = (number) => api(`pulls/${number}`);
const mergeable = (pull) => open(pull) && pull.base.ref === 'deps' && (dependabot(pull) || updater(pull));
const allowedPaths = new Set(['package.json', 'package-lock.json']);
const skip = (message) => console.log(message);

function lock(revision) {
  return JSON.parse(readAt('package-lock.json', revision)).packages;
}

function vulnerable(packages, name, range, semver) {
  return Object.entries(packages).some(([path, value]) => (path === `node_modules/${name}` ||
    path.endsWith(`/node_modules/${name}`)) && semver.satisfies(value.version, range, { includePrerelease: true }));
}

function route(number = event.number) {
  const pull = pullAt(number);
  if (!open(pull) || pull.base.ref !== 'main' || !dependabot(pull)) return;
  const files = gh(['api', '--paginate', '--slurp', `repos/${repo}/pulls/${pull.number}/files?per_page=100`]);
  const paths = JSON.parse(files).flat().map((file) => file.filename);
  if (!paths.includes('package-lock.json') || paths.some((path) => !allowedPaths.has(path))) {
    skip(`PR #${pull.number} needs review of its security update paths.`);
    return;
  }
  const [main, proposed] = [lock(pull.base.sha), lock(pull.head.sha)];
  const allAlerts = JSON.parse(gh(['api', '--paginate', '--slurp', `repos/${repo}/dependabot/alerts?state=open&per_page=100`])).flat();
  const affected = allAlerts.flatMap((alert) => {
    const { package: pkg, manifest_path: path } = alert.dependency;
    const range = alert.security_vulnerability.vulnerable_version_range.replaceAll(',', ' ');
    if (pkg.ecosystem !== 'npm' || path !== 'package-lock.json' || !semver.validRange(range)) return [];
    return vulnerable(main, pkg.name, range, semver) && !vulnerable(proposed, pkg.name, range, semver)
      ? [{ pkg: pkg.name, range, fixed: alert.security_vulnerability.first_patched_version?.identifier,
        id: alert.security_advisory.cve_id || alert.security_advisory.ghsa_id, type: 'npm', target: 'trivy-repo' }] : [];
  });
  const statedAdvisories = [...new Set((pull.body ?? '').match(/GHSA-[a-z0-9-]+/ig) ?? [])];
  if (!affected.length || statedAdvisories.some((id) => !allAlerts.some((alert) => alert.security_advisory.ghsa_id === id))) {
    skip(`PR #${pull.number} needs an advisory review before retargeting.`);
    return;
  }
  const depsRevision = tip('deps');
  const deps = lock(depsRevision);
  const latest = pullAt(pull.number);
  if (latest.head.sha !== pull.head.sha || latest.base.ref !== 'main' ||
      latest.base.sha !== pull.base.sha || tip('deps') !== depsRevision) throw new Error('Dependency PR changed during review');
  if (affected.every(({ pkg, range }) => !vulnerable(deps, pkg, range, semver))) {
    gh(['pr', 'close', String(pull.number), '--repo', repo, '--delete-branch', '--comment',
      'All verified fixes in this PR are already present in deps.']);
  } else {
    const diff = api(`compare/${depsRevision}...${pull.head.sha}`);
    if (diff.files?.length !== paths.length || diff.files.some((file) => !paths.includes(file.filename))) {
      const missing = affected.filter(({ pkg, range }) => vulnerable(deps, pkg, range, semver));
      if (missing.some(({ fixed }) => !fixed)) return;
      const replacement = updateNpm(depsRevision, missing);
      if (replacement.verified.length !== missing.length) return;
      propose(depsRevision, 'npm', replacement.files, replacement.verified, pull.number);
      return;
    }
    api(`pulls/${pull.number}`, { base: 'deps' }, 'PATCH');
  }
}

function candidates() {
  const run = event.workflow_run;
  if (run?.name !== 'Development image' || run.event !== 'pull_request' || run.conclusion !== 'success') return [];
  const pulls = api('pulls?state=open&base=deps&per_page=100');
  const heads = new Set([run.head_sha, ...(run.pull_requests ?? []).map((pull) => pull.head.sha)]);
  return pulls.filter((pull) => mergeable(pull) && heads.has(pull.head.sha));
}

function candidate() {
  const pulls = candidates();
  if (pulls.length === 1) appendFileSync(process.env.GITHUB_OUTPUT, `pull=${pulls[0].number}\n`);
}

function merge() {
  const candidate = candidates().find(({ number }) => String(number) === process.env.PULL);
  if (!candidate) return;
  const pull = pullAt(candidate.number);
  if (!mergeable(pull) || !shaPattern.test(pull.merge_commit_sha ?? '')) return;
  const base = tip('deps');
  const parents = api(`git/commits/${pull.merge_commit_sha}`).parents.map(({ sha }) => sha);
  if (parents.length !== 2 || parents[0] !== base || parents[1] !== pull.head.sha) {
    skip(`PR #${pull.number} needs checks against the current deps tip.`);
    return;
  }
  const findings = reports(process.env.REPORTS, pull.merge_commit_sha, false, { requireArm64: false });
  const update = /<!-- utaru-deps (.+) -->/.exec(pull.body ?? '');
  let sourcePull;
  if (updater(pull)) {
    if (!update) throw new Error('Missing triage evidence');
    const spec = JSON.parse(update[1]);
    sourcePull = spec.sourcePull;
    if (spec.findings.some((affected) => findings.some((finding) => sameAdvisory(affected, finding)))) {
      skip(`PR #${pull.number} still contains a reported vulnerability.`);
      return;
    }
  }
  if (pull.mergeable !== true || !['clean', 'blocked'].includes(pull.mergeable_state) || tip('deps') !== base) {
    skip(`PR #${pull.number} is waiting for merge requirements.`);
    return;
  }
  gh(['pr', 'merge', String(pull.number), '--repo', repo, '--merge', '--auto', '--match-head-commit', pull.head.sha, '--delete-branch']);
  if (Number.isSafeInteger(sourcePull) && pullAt(pull.number).merged) route(sourcePull);
}

const command = { route, candidate, merge }[process.argv[2]];
if (!command) throw new Error('Invalid dependency PR command');
command();
