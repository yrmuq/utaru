import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { appendFileSync, existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

export const repo = process.env.GITHUB_REPOSITORY;
const apiRoot = `repos/${repo}`;
export const shaPattern = /^[a-f0-9]{40}$/;
const reportNames = ['trivy-repo', 'trivy-image-amd64', 'trivy-image-arm64'];

export function gh(args, input) {
  return execFileSync('gh', args, { input: input === undefined ? undefined : JSON.stringify(input),
    encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, stdio: ['pipe', 'pipe', 'pipe'] }).trim();
}

export function api(path, data, method = 'POST') {
  const args = ['api', path.startsWith('/') ? path : `${apiRoot}/${path}`];
  if (data !== undefined) args.push('--method', method, '--input', '-');
  const output = gh(args, data);
  return output ? JSON.parse(output) : null;
}

export const tip = (branch) => api(`git/ref/heads/${branch}`).object.sha;

export function readAt(path, revision) {
  const file = api(`contents/${path}?ref=${encodeURIComponent(revision)}`);
  if (file.encoding !== 'base64') throw new Error(`Unexpected encoding for ${path}`);
  return Buffer.from(file.content, 'base64').toString('utf8');
}

export function reports(folder, revision, eligible = false, { requireArm64 = true } = {}) {
  if (!shaPattern.test(revision)) throw new Error('Invalid scan revision');
  const active = reportNames.filter((name) =>
    name !== 'trivy-image-arm64' || requireArm64 || existsSync(join(folder, name, 'revision.txt')));
  return active.flatMap((name) => {
    const directory = join(folder, name);
    if (readFileSync(join(directory, 'revision.txt'), 'utf8').trim() !== revision) {
      throw new Error(`Scan revision mismatch for ${name}`);
    }
    const filename = eligible ? 'trivy-eligible.json' : name === 'trivy-repo' ? 'trivy-original.json' : 'trivy-image.json';
    const report = JSON.parse(readFileSync(join(directory, filename), 'utf8'));
    if (report.SchemaVersion !== 2 || !report.ArtifactName ||
        (name !== 'trivy-repo' && report.Metadata?.ImageConfig?.config?.Labels?.['org.opencontainers.image.revision'] !== revision)) {
      throw new Error(`Unexpected scan report for ${name}`);
    }
    return (report.Results ?? []).flatMap((result) => (result.Vulnerabilities ?? []).map((finding) => ({
      id: finding.VulnerabilityID, pkg: finding.PkgName, installed: finding.InstalledVersion,
      fixed: finding.FixedVersion ?? '', purl: finding.PkgIdentifier?.PURL ?? '', severity: finding.Severity,
      target: name, type: result.Type, path: finding.PkgPath || result.Target,
    })));
  });
}

export const advisoryKey = ({ id, pkg, target, type }) => [id, pkg, target, type].join('/');
export const sameAdvisory = (left, right) => advisoryKey(left) === advisoryKey(right);

export function propose(revision, kind, files, findings, sourcePull) {
  const summary = (value) => appendFileSync(process.env.GITHUB_STEP_SUMMARY, value + '\n');
  const paths = Object.keys(files);
  if (!paths.length || paths.every((path) => files[path] === readAt(path, revision))) return;
  if (process.env.APPLY === 'false') {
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
      return pull.number;
    }
  }
  const spec = { kind, sourcePull, findings: [...new Map(findings.map((item) => [advisoryKey(item), { id: item.id, pkg: item.pkg, type: item.type, target: item.target }])).values()] };
  const hash = createHash('sha256').update(JSON.stringify({ revision, kind, files })).digest('hex').slice(0, 12);
  const branch = `automation/utaru-${kind}-${hash}`;
  const title = { waivers: 'Remove stale Trivy exceptions', npm: 'Fix npm dependencies reported by Trivy',
    'npm-runtime': 'Fix vulnerabilities in the bundled npm runtime', ubuntu: 'Fix Ubuntu packages reported by Trivy' }[kind];
  const base = api(`git/commits/${revision}`);
  const tree = api('git/trees', { base_tree: base.tree.sha, tree: paths.map((path) => ({
    path, mode: '100644', type: 'blob', content: files[path],
  })) });
  const commit = api('git/commits', { message: title, tree: tree.sha, parents: [revision] });
  const matchingRef = api('git/matching-refs/heads/' + branch).find((item) => item.ref === `refs/heads/${branch}`);
  if (matchingRef) {
    const old = api(`git/commits/${matchingRef.object.sha}`);
    if (old.tree.sha !== tree.sha || old.parents[0]?.sha !== revision) throw new Error('Unrelated automation branch');
  } else api('git/refs', { ref: `refs/heads/${branch}`, sha: commit.sha });
  const list = [...new Set(findings.map(({ id }) => id))].map((id) => `- ${id}`).join('\n');
  const pull = api('pulls', { title, base: 'deps', head: branch,
    body: `Reported against \`${revision}\`. Required checks verify the update before merging.\n\n${list}\n\n<!-- utaru-deps ${JSON.stringify(spec)} -->` });
  summary(`- Opened PR #${pull.number} for ${kind}.`);
  return pull.number;
}
