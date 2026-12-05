import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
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

export function reports(folder, revision, eligible = false) {
  if (!shaPattern.test(revision)) throw new Error('Invalid scan revision');
  return reportNames.flatMap((name) => {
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
