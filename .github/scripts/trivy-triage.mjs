import { createHash } from 'node:crypto';
import { execFileSync, spawnSync } from 'node:child_process';
import { appendFileSync } from 'node:fs';
import { advisoryKey, api, propose, readAt, repo, reports, tip } from './deps.mjs';
import { tokenless, updateBundledNpm, updateNpm } from './npm-fixes.mjs';

const revision = process.env.REVISION;
const summary = (value) => appendFileSync(process.env.GITHUB_STEP_SUMMARY, value + '\n');
const safeId = /^[A-Z0-9][A-Z0-9-]{2,70}$/i;
const report = reports(process.env.REPORTS, revision);
const eligible = reports(process.env.REPORTS, revision, true);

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

async function ubuntuHasFix(item) {
  const arch = item.target.split('-').at(-1);
  if (!['amd64', 'arm64'].includes(arch) || !/^[a-z0-9][a-z0-9.+-]+$/.test(item.pkg) ||
      !/^[0-9][A-Za-z0-9.+:~\-]+$/.test(item.fixed)) return false;
  const url = new URL('https://api.launchpad.net/1.0/ubuntu/+archive/primary');
  url.search = new URLSearchParams({ 'ws.op': 'getPublishedBinaries', binary_name: item.pkg,
    exact_match: 'true', status: 'Published', distro_arch_series: `https://api.launchpad.net/1.0/ubuntu/noble/${arch}` });
  const response = await fetch(url, { signal: AbortSignal.timeout(20000) });
  if (!response.ok) throw new Error(`Launchpad returned ${response.status}`);
  return (await response.json()).entries.some((entry) => ['Updates', 'Security', 'Release'].includes(entry.pocket) &&
    spawnSync('dpkg', ['--compare-versions', entry.binary_package_version, 'ge', item.fixed], { stdio: 'ignore' }).status === 0);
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

summary('### Dependency triage');
if (!process.env.GH_TOKEN || api(`/repos/${repo}`).permissions?.push !== true) {
  throw new Error('UTARU_RELEASE_TOKEN needs write access to this repository');
}
if (tip('deps') !== revision) throw new Error('deps advanced after the scan. Retry with a fresh scan.');
const actionable = eligible.filter((item) => item.fixed && safeId.test(item.id));
const npmChanges = updateNpm(revision, actionable.filter((item) => ['npm', 'node-pkg'].includes(item.type) &&
  (item.target === 'trivy-repo' || /^\/?opt\/utaru\/node_modules\//.test(item.path))));
const bundledChanges = updateBundledNpm(revision, actionable.filter((item) =>
  item.type === 'node-pkg' && /^\/?usr\/local\/lib\/node_modules\/npm\//.test(item.path)));
const ubuntuChanges = await updateUbuntu(actionable.filter((item) => item.type === 'ubuntu'));
const verified = new Set([...npmChanges.verified, ...bundledChanges.verified, ...ubuntuChanges.verified].map(advisoryKey));
const manual = actionable.filter((item) => !verified.has(advisoryKey(item)));
propose(revision, 'waivers', updateWaivers(), []);
propose(revision, 'npm', npmChanges.files, npmChanges.verified);
propose(revision, 'npm-runtime', bundledChanges.files, bundledChanges.verified);
propose(revision, 'ubuntu', ubuntuChanges.files, ubuntuChanges.verified);
for (const item of manual) summary(`- Needs review: ${item.id} (${item.severity}) / ${item.pkg.replace(/[^\w./@+-]/g, '?')} / ${item.target}.`);
