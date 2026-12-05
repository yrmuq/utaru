import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { appendFileSync, mkdtempSync, readFileSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createRequire } from 'node:module';
import { advisoryKey, api, gh, readAt, repo, reports, tip } from './deps.mjs';

const revision = process.env.REVISION;
const summary = (value) => appendFileSync(process.env.GITHUB_STEP_SUMMARY, value + '\n');
const metadata = ({ id, pkg, type, target }) => ({ id, pkg, type, target });
const safeId = /^[A-Z0-9][A-Z0-9-]{2,70}$/i;
const npmName = /^(?:@[a-z0-9][a-z0-9._-]*\/)?[a-z0-9][a-z0-9._-]*$/;
const semver = createRequire(import.meta.url)(join(execFileSync('npm', ['root', '-g'], { encoding: 'utf8' }).trim(),
  'npm/node_modules/semver'));
const report = reports(process.env.REPORTS, revision);
const eligible = reports(process.env.REPORTS, revision, true);
const tokenless = { ...process.env };
delete tokenless.GH_TOKEN;
delete tokenless.GITHUB_TOKEN;
delete tokenless.GH_ENTERPRISE_TOKEN;

function npm(args, directory) {
  return execFileSync('npm', [...args, '--ignore-scripts', '--no-audit', '--no-fund',
    '--registry=https://registry.npmjs.org/'], { cwd: directory, env: tokenless, encoding: 'utf8',
    stdio: ['pipe', 'pipe', 'pipe'] });
}

function updateWaivers() {
  const contents = readAt('.trivyignore.yaml', revision);
  const ruby = `
    document = YAML.safe_load(STDIN.read, permitted_classes: [Date])
    findings = JSON.parse(ENV.fetch("FINDINGS"))
    document.fetch("vulnerabilities", []).reject! do |entry|
      Date.iso8601(entry.fetch("expired_at").to_s) < Date.today ||
        findings.none? do |item|
          item["id"] == entry["id"] &&
            (!entry["paths"] || entry["paths"].any? { |path| File.fnmatch?(path, item["path"].delete_prefix("/")) ||
              File.fnmatch?(path, item["path"]) }) &&
            (!entry["purls"] || entry["purls"].include?(item["purl"]))
        end
    end
    puts YAML.dump(document)
  `;
  const updated = execFileSync('ruby', ['-ryaml', '-rdate', '-rjson', '-e', ruby], {
    input: contents, encoding: 'utf8', env: { ...tokenless, FINDINGS: JSON.stringify(report.filter((item) =>
      contents.includes(item.id) && /^(?:CVE|GHSA|UBUNTU|DLA|DSA)-/i.test(item.id))) },
  });
  const count = (text) => (text.match(/^\s*- id:/gm) ?? []).length;
  if (count(contents) !== count(updated)) return { '.trivyignore.yaml': updated };
  return {};
}

function updateNpm(findings) {
  const manifest = JSON.parse(readAt('package.json', revision));
  const lock = readAt('package-lock.json', revision);
  const packages = JSON.parse(lock).packages;
  const direct = [];
  const overrides = [];
  const verified = [];
  for (const [pkg, observations] of Object.entries(Object.groupBy(findings, (entry) => entry.pkg))) {
    const locations = Object.entries(packages).filter(([location, value]) =>
      location.endsWith(`/node_modules/${pkg}`) || location === `node_modules/${pkg}`);
    if (!locations.length || !npmName.test(pkg)) continue;
    const versions = observations.flatMap(({ fixed }) => fixed.split(',').map((version) => version.trim())).filter(semver.valid);
    const fixed = versions.sort(semver.rcompare)[0];
    if (!fixed || locations.every(([, value]) => semver.gte(value.version, fixed))) continue;
    if (JSON.parse(npm(['view', `${pkg}@${fixed}`, 'version', '--json'])) !== fixed) continue;
    const isDirect = Object.hasOwn(manifest.dependencies ?? {}, pkg);
    if (isDirect) direct.push(`${pkg}@${fixed}`);
    else overrides.push([`overrides.${pkg}`, fixed]);
    verified.push(...observations);
  }
  if (!verified.length) return { files: {}, verified };
  const directory = mkdtempSync(join(tmpdir(), 'utaru-lock-'));
  try {
    writeFileSync(join(directory, 'package.json'), JSON.stringify(manifest, null, 2) + '\n');
    writeFileSync(join(directory, 'package-lock.json'), lock);
    for (const [key, version] of overrides) npm(['pkg', 'set', `${key}=${version}`], directory);
    npm(['install', '--package-lock-only', ...direct], directory);
    return { files: Object.fromEntries(['package.json', 'package-lock.json'].map((path) =>
      [path, readFileSync(join(directory, path), 'utf8')])), verified };
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}

async function ubuntuHasFix(item) {
  const arch = item.target.split('-').at(-1);
  if (!['amd64', 'arm64'].includes(arch) || !/^[a-z0-9][a-z0-9.+-]+$/.test(item.pkg) ||
      !/^[0-9][A-Za-z0-9.+:~\-]+$/.test(item.fixed)) return false;
  const url = new URL('https://api.launchpad.net/1.0/ubuntu/+archive/primary');
  url.search = new URLSearchParams({ 'ws.op': 'getPublishedBinaries', binary_name: item.pkg, version: item.fixed,
    exact_match: 'true', status: 'Published', distro_arch_series: `https://api.launchpad.net/1.0/ubuntu/noble/${arch}` });
  const response = await fetch(url, { signal: AbortSignal.timeout(20000) });
  if (!response.ok) throw new Error(`Launchpad returned ${response.status}`);
  return (await response.json()).entries.some((entry) => entry.binary_package_version === item.fixed &&
    ['Updates', 'Security', 'Release'].includes(entry.pocket));
}

async function updateUbuntu(findings) {
  const verified = [];
  for (const item of findings) {
    try {
      if (await ubuntuHasFix(item)) verified.push(item);
    } catch (error) {
      summary(`- Ubuntu repository check failed for ${item.id} (${item.pkg}).`);
    }
  }
  if (!verified.length) return { files: {}, verified };
  const hash = createHash('sha256').update(JSON.stringify(verified.map(({ pkg, fixed }) => [pkg, fixed]))).digest('hex').slice(0, 20);
  const dockerfile = readAt('Dockerfile', revision);
  const recipe = /^RUN apt-get update && (?:echo [a-f0-9]+ > \/dev\/null && apt-get upgrade -y --no-install-recommends && )?apt-get install -y --no-install-recommends \\$/m;
  if (!recipe.test(dockerfile)) throw new Error('Ubuntu installation rule has changed');
  const updated = dockerfile.replace(recipe,
    `RUN apt-get update && echo ${hash} > /dev/null && apt-get upgrade -y --no-install-recommends && apt-get install -y --no-install-recommends \\`);
  return { files: { Dockerfile: updated }, verified };
}

function propose(kind, files, findings) {
  const paths = Object.keys(files);
  if (!paths.length || paths.every((path) => files[path] === readAt(path, revision))) return;
  if (process.env.APPLY !== 'true') {
    summary(`- Verified proposed ${kind} update (${paths.join(', ')}).`);
    return;
  }
  if (tip('deps') !== revision) throw new Error('deps advanced after the scan. Retry with a fresh scan.');
  const open = api('pulls?state=open&base=deps&per_page=100');
  const covered = new Set(findings.map(advisoryKey));
  for (const pull of open) {
    if (pull.user.login !== process.env.GITHUB_REPOSITORY_OWNER || !pull.head.ref.startsWith('automation/utaru-')) continue;
    const marker = /<!-- utaru-deps (.+) -->/.exec(pull.body ?? '');
    if (!marker) continue;
    const recorded = JSON.parse(marker[1]);
    if (recorded.kind === kind && (kind === 'waivers' || recorded.findings.some((item) => covered.has(advisoryKey(item))))) {
      summary(`- Reusing PR #${pull.number} for ${kind}.`);
      return;
    }
  }
  const spec = { kind, findings: [...new Map(findings.map((item) => [advisoryKey(item), metadata(item)])).values()] };
  const hash = createHash('sha256').update(JSON.stringify({ revision, kind, files })).digest('hex').slice(0, 12);
  const branch = `automation/utaru-${kind}-${hash}`;
  const title = { waivers: 'Remove stale Trivy exceptions', npm: 'Fix npm dependencies reported by Trivy',
    ubuntu: 'Fix Ubuntu packages reported by Trivy' }[kind];
  const base = api(`git/commits/${revision}`);
  const tree = api('git/trees', { base_tree: base.tree.sha, tree: paths.map((path) => ({
    path, mode: '100644', type: 'blob', content: files[path],
  })) });
  const commit = api('git/commits', { message: title, tree: tree.sha, parents: [revision] });
  api('git/refs', { ref: `refs/heads/${branch}`, sha: commit.sha });
  const list = [...new Set(findings.map(({ id }) => id))].map((id) => `- ${id}`).join('\n');
  const pull = api('pulls', { title, base: 'deps', head: branch,
    body: `Reported against \`${revision}\`. Required checks verify the update before merging.\n\n${list}\n\n<!-- utaru-deps ${JSON.stringify(spec)} -->` });
  summary(`- Opened PR #${pull.number} for ${kind}.`);
}

summary('### Dependency triage');
if (!process.env.GH_TOKEN || api(`/repos/${repo}`).permissions?.push !== true) {
  throw new Error('UTARU_RELEASE_TOKEN needs write access to this repository');
}
if (tip('deps') !== revision) throw new Error('deps advanced after the scan. Retry with a fresh scan.');
const actionable = eligible.filter((item) => item.fixed && safeId.test(item.id));
const npmChanges = updateNpm(actionable.filter((item) => item.type === 'npm' &&
  (item.target === 'trivy-repo' || /^\/?opt\/utaru\/node_modules\//.test(item.path))));
const ubuntuChanges = await updateUbuntu(actionable.filter((item) => item.type === 'ubuntu'));
const verified = new Set([...npmChanges.verified, ...ubuntuChanges.verified].map(advisoryKey));
const manual = actionable.filter((item) => !verified.has(advisoryKey(item)));
propose('waivers', updateWaivers(), []);
propose('npm', npmChanges.files, npmChanges.verified);
propose('ubuntu', ubuntuChanges.files, ubuntuChanges.verified);
for (const item of manual) summary(`- Needs review: ${item.id} / ${item.pkg.replace(/[^\w./@+-]/g, '?')} / ${item.target}.`);
