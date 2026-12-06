// Install a pinned binary into .tools after checking its archive sha256 and its reported version.
// Usage: node scripts/setup-tool.mjs pmtiles|actionlint [--check] [--force]
import { createHash } from 'node:crypto';
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join, resolve } from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import pmtiles from '../apps/batch/pmtiles.json' with { type: 'json' };
import actionlint from './actionlint.json' with { type: 'json' };

const TOOLS = {
  pmtiles: { ...pmtiles, override: 'PMTILES_BIN', versionArgs: ['version'], versionOf: output => output.split(/[\s,]+/)[1],
    release: `https://github.com/protomaps/go-pmtiles/releases/download/v${pmtiles.version}` },
  actionlint: { ...actionlint, versionArgs: ['-version'], versionOf: output => output.split('\n')[0],
    release: `https://github.com/rhysd/actionlint/releases/download/v${actionlint.version}` }
};

const root = resolve(fileURLToPath(new URL('..', import.meta.url)));
const toolsDir = join(root, '.tools');
const name = process.argv[2];
const tool = Object.hasOwn(TOOLS, name ?? '') ? TOOLS[name] : undefined;
const binaryPath = join(toolsDir, name ?? '');

function fail(message) {
  throw new Error(message);
}

function hostTarget() {
  const platform = process.platform;
  const arch = process.arch;
  if ((platform !== 'darwin' && platform !== 'linux') || (arch !== 'arm64' && arch !== 'x64')) {
    fail(`unsupported platform ${platform}-${arch}; pinned targets: ${Object.keys(tool.targets).join(', ')}`);
  }
  return `${platform}-${arch}`;
}

function sha256(bytes) {
  return createHash('sha256').update(bytes).digest('hex');
}

function reported(path) {
  return execFileSync(path, tool.versionArgs, { encoding: 'utf8', timeout: 10_000, stdio: ['ignore', 'pipe', 'pipe'] }).trim();
}

function installedVersion(path = binaryPath) {
  try {
    return tool.versionOf(reported(path));
  } catch {
    return null;
  }
}

function verifyBinary(path) {
  chmodSync(path, 0o755);
  const output = reported(path);
  if (tool.versionOf(output) !== tool.version) fail(`installed binary reported "${output}", expected version ${tool.version}`);
  return output;
}

async function download(url) {
  const response = await fetch(url, { redirect: 'follow', signal: AbortSignal.timeout(120_000) });
  if (!response.ok) fail(`download failed ${response.status} ${url}`);
  const bytes = new Uint8Array(await response.arrayBuffer());
  if (bytes.length === 0) fail('downloaded archive is empty');
  return bytes;
}

function extract(archive, destination) {
  if (archive.endsWith('.zip')) {
    execFileSync('unzip', ['-q', '-o', archive, '-d', destination], { stdio: 'inherit', timeout: 120_000 });
  } else {
    execFileSync('tar', ['-xzf', archive, '-C', destination], { stdio: 'inherit', timeout: 120_000 });
  }
  const candidate = join(destination, name);
  if (!existsSync(candidate)) fail(`archive does not contain a ${name} binary at its root`);
  return candidate;
}

async function main() {
  if (!tool) fail(`Usage: node scripts/setup-tool.mjs ${Object.keys(TOOLS).join('|')} [--check] [--force]`);
  if (process.argv.includes('--check')) {
    const override = tool.override && process.env[tool.override];
    if (installedVersion(override || binaryPath) === tool.version) return;
    if (override) fail(`${tool.override} must point to a working ${name} ${tool.version} executable.`);
    fail(`${name} ${tool.version} is required. Run pnpm tools:${name} or copy .tools/${name} from a prepared worktree.`);
  }
  const spec = tool.targets[hostTarget()];
  const asset = spec.asset.replace('{version}', tool.version);
  if (!process.argv.includes('--force') && installedVersion() === tool.version) {
    console.log(`${name} ${tool.version} already installed at ${binaryPath}`);
    return;
  }

  mkdirSync(toolsDir, { recursive: true });
  const workDir = mkdtempSync(join(tmpdir(), `${name}-setup-`));
  const archivePath = join(workDir, basename(asset));
  const extractDir = join(workDir, 'extract');
  mkdirSync(extractDir);

  try {
    console.log(`downloading ${asset}`);
    const bytes = await download(`${tool.release}/${asset}`);
    const actual = sha256(bytes);
    if (actual !== spec.sha256) fail(`checksum mismatch for ${asset}: got ${actual}, expected ${spec.sha256}`);
    console.log(`checksum verified sha256:${actual}`);
    writeFileSync(archivePath, bytes);

    const candidate = extract(archivePath, extractDir);
    if (!statSync(candidate).isFile()) fail(`extracted ${name} entry is not a regular file`);
    const version = verifyBinary(candidate);
    console.log(`verified binary version ${version}`);

    copyFileSync(candidate, binaryPath);
    chmodSync(binaryPath, 0o755);
    verifyBinary(binaryPath);
    console.log(`installed pinned ${name} ${tool.version} at ${binaryPath}`);
  } finally {
    rmSync(workDir, { recursive: true, force: true });
  }
}

main().catch(error => {
  console.error(`setup-tool: ${error instanceof Error ? error.message : String(error)}`);
  process.exitCode = 1;
});
