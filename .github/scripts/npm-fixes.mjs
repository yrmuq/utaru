import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { createRequire } from 'node:module';
import { readAt } from './deps.mjs';

const npmName = /^(?:@[a-z0-9][a-z0-9._-]*\/)?[a-z0-9][a-z0-9._-]*$/;
const require = createRequire(import.meta.url);
const globalModules = execFileSync('npm', ['root', '-g'], { encoding: 'utf8' }).trim();
export const semver = require(require.resolve('semver', { paths: [
  join(globalModules, 'npm'),
  join(dirname(process.execPath), '../lib/node_modules/npm'),
] }));
export const tokenless = { ...process.env };
delete tokenless.GH_TOKEN;
delete tokenless.GITHUB_TOKEN;
delete tokenless.GH_ENTERPRISE_TOKEN;

function packageVersion(spec) {
  const result = JSON.parse(npm(['view', spec, 'version', '--json']));
  return Array.isArray(result) ? result.at(-1) : result;
}

function npm(args, directory) {
  return execFileSync('npm', [...args, '--ignore-scripts', '--no-audit', '--no-fund',
    '--registry=https://registry.npmjs.org/'], { cwd: directory, env: tokenless, encoding: 'utf8',
    stdio: ['pipe', 'pipe', 'pipe'] });
}

export function updateNpm(revision, findings) {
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
    const versions = observations.flatMap(({ fixed }) => fixed.split(',').map((version) => version.trim())).filter((version) => semver.valid(version));
    const fixed = versions.sort(semver.rcompare)[0];
    if (!fixed || locations.every(([, value]) => semver.gte(value.version, fixed))) continue;
    if (packageVersion(`${pkg}@${fixed}`) !== fixed) continue;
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

export function fixedIn(version, versions) {
  const minimums = versions.split(',').map((part) => part.trim()).filter((version) => semver.valid(version));
  return Boolean(semver.valid(version) && minimums.length && (minimums.some((minimum) =>
    semver.major(version) === semver.major(minimum) && semver.gte(version, minimum)) ||
    semver.major(version) > Math.max(...minimums.map(semver.major))));
}

export function updateBundledNpm(revision, findings) {
  const verified = [];
  if (!findings.length) return { files: {}, verified };
  const dockerfile = readAt('Dockerfile', revision);
  const recipe = /^RUN set -eu; \\\n    npm install --prefix \/opt\/npm --no-save --ignore-scripts --no-audit --no-fund npm@([0-9.]+); \\(?:\n    [^\n]*)+/m;
  const manualTar = recipe.exec(dockerfile);
  const simple = /^RUN npm install --prefix \/opt\/npm --no-save --ignore-scripts --no-audit --no-fund npm@([0-9.]+)$/m.exec(dockerfile);
  const current = manualTar ?? simple;
  if (!current) throw new Error('npm installation rule has changed');
  const latest = packageVersion('npm@latest');
  if (!semver.valid(latest) || !semver.gt(latest, current[1])) return { files: {}, verified };
  const directory = mkdtempSync(join(tmpdir(), 'utaru-npm-'));
  try {
    const [{ filename }] = JSON.parse(npm(['pack', `npm@${latest}`, '--json'], directory));
    if (filename !== `npm-${latest}.tgz`) throw new Error('Unexpected npm archive filename');
    const archive = join(directory, filename);
    const tar = (args) => execFileSync('tar', args, { env: tokenless, encoding: 'utf8' });
    const files = tar(['-tf', archive]).split('\n');
    const paths = new Map();
    for (const { pkg } of findings) {
      if (paths.has(pkg) || !npmName.test(pkg)) continue;
      const versions = files.filter((path) => path.startsWith('package/node_modules/') &&
        path.endsWith(`/node_modules/${pkg}/package.json`)).map((path) =>
        JSON.parse(tar(['-xOf', archive, '--', path])).version);
      paths.set(pkg, pkg === 'npm' ? [latest] : versions);
    }
    for (const item of findings) {
      const versions = paths.get(item.pkg);
      if (versions?.every((version) => fixedIn(version, item.fixed))) verified.push(item);
    }
    if (!verified.length) return { files: {}, verified };
    const installedTar = /--no-fund tar@([0-9.]+)/.exec(current[0]);
    const bundledTar = files.includes('package/node_modules/tar/package.json')
      ? JSON.parse(tar(['-xOf', archive, '--', 'package/node_modules/tar/package.json'])).version : null;
    if (installedTar && (!semver.valid(bundledTar) || semver.lt(bundledTar, installedTar[1]))) {
      return { files: {}, verified: [] };
    }
    const updated = dockerfile.replace(current[0],
      `RUN npm install --prefix /opt/npm --no-save --ignore-scripts --no-audit --no-fund npm@${latest}`);
    return { files: { Dockerfile: updated }, verified };
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}
