import { createHash } from 'node:crypto';
import { deflateRawSync, inflateRawSync } from 'node:zlib';
import { readFile, readdir, mkdir, writeFile, rm } from 'node:fs/promises';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const { version: VERSION } = JSON.parse(await readFile(join(ROOT, 'package.json'), 'utf8'));
const NODE_VERSION = '24.22.3';
const DIST = join(ROOT, 'dist');
const BUILD = join(ROOT, '.build');
const privatePatterns = [
  /\b(?:10\.\d{1,3}\.\d{1,3}\.\d{1,3}|172\.(?:1[6-9]|2\d|3[01])\.\d{1,3}\.\d{1,3}|192\.168\.\d{1,3}\.\d{1,3})\b/,
  /chrome-extension:\/\/[a-p]{32}/i,
  /\\Users\\[^\\]+\\AppData\\Local\\(?:BraveSoftware|Google\\Chrome|Microsoft\\Edge)/i,
];

function fail(message) { throw new Error(message); }

async function walk(folder) {
  const output = [];
  for (const entry of await readdir(folder, { withFileTypes: true })) {
    const absolute = join(folder, entry.name);
    if (entry.isDirectory()) output.push(...await walk(absolute));
    else if (entry.isFile()) output.push(absolute);
  }
  return output;
}

async function verifySource() {
  const required = [
    'README.md', 'LICENSE', 'THIRD_PARTY_NOTICES.md', 'DESIGN.md', 'UX-CONTRACT.md',
    'setup.ps1', 'Start-StremioMigaku.ps1', 'Stop-Host.ps1', 'Browser-Cdp.ps1', 'extension/manifest.json', 'extension/options.html',
    'extension/options.js', 'extension/cdp-host.mjs', 'extension/bridge.js',
    'host/package.json',
    'extension/vendor/subsrt-ts/dist/subsrt.js', 'extension/vendor/ass-compiler/ass-compiler.js',
    'licenses/subsrt-ts-LICENSE', 'licenses/ass-compiler-LICENSE',
  ];
  for (const path of required) {
    try { await readFile(join(ROOT, path)); } catch { fail(`Missing required source: ${path}`); }
  }
  const manifest = JSON.parse(await readFile(join(ROOT, 'extension/manifest.json'), 'utf8'));
  if (manifest.manifest_version !== 3 || manifest.version !== VERSION) fail('Extension manifest version does not match release version.');
  if (!manifest.host_permissions.includes('http://127.0.0.1:3210/*')) fail('Loopback host permission is missing.');
  if (manifest.host_permissions.some((value) => /192\.168|\.ts\.net|:7000/i.test(value))) fail('Private or out-of-scope host permission found.');
  const sourceFiles = await walk(ROOT);
  for (const absolute of sourceFiles) {
    if (absolute.includes(`${sep}dist${sep}`) || absolute.includes(`${sep}.build${sep}`)
        || absolute.includes(`${sep}.git${sep}`) || absolute.includes(`${sep}node_modules${sep}`)
        || absolute.endsWith('.zip')) continue;
    const text = await readFile(absolute, 'utf8').catch(() => '');
    for (const pattern of privatePatterns) if (pattern.test(text)) fail(`Private profile or endpoint pattern found in ${relative(ROOT, absolute)}.`);
  }
  return manifest;
}

function crc32(buffer) {
  let crc = 0xffffffff;
  for (const byte of buffer) {
    crc ^= byte;
    for (let bit = 0; bit < 8; bit++) crc = (crc >>> 1) ^ (0xedb88320 & -(crc & 1));
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function makeZip(files) {
  const locals = [];
  const centrals = [];
  let offset = 0;
  for (const [name, source] of files) {
    const nameBytes = Buffer.from(name.replaceAll('\\', '/'), 'utf8');
    const input = Buffer.isBuffer(source) ? source : Buffer.from(source);
    const compressed = deflateRawSync(input, { level: 9 });
    const checksum = crc32(input);
    const local = Buffer.alloc(30 + nameBytes.length);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0x0800, 6);
    local.writeUInt16LE(8, 8);
    local.writeUInt16LE(0, 10);
    local.writeUInt16LE(33, 12);
    local.writeUInt32LE(checksum, 14);
    local.writeUInt32LE(compressed.length, 18);
    local.writeUInt32LE(input.length, 22);
    local.writeUInt16LE(nameBytes.length, 26);
    nameBytes.copy(local, 30);
    locals.push(local, compressed);

    const central = Buffer.alloc(46 + nameBytes.length);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(0x0314, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(0x0800, 8);
    central.writeUInt16LE(8, 10);
    central.writeUInt16LE(0, 12);
    central.writeUInt16LE(33, 14);
    central.writeUInt32LE(checksum, 16);
    central.writeUInt32LE(compressed.length, 20);
    central.writeUInt32LE(input.length, 24);
    central.writeUInt16LE(nameBytes.length, 28);
    central.writeUInt32LE(0, 38);
    central.writeUInt32LE(offset, 42);
    nameBytes.copy(central, 46);
    centrals.push(central);
    offset += local.length + compressed.length;
  }
  const centralBytes = Buffer.concat(centrals);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(0, 4);
  end.writeUInt16LE(0, 6);
  end.writeUInt16LE(centrals.length, 8);
  end.writeUInt16LE(centrals.length, 10);
  end.writeUInt32LE(centralBytes.length, 12);
  end.writeUInt32LE(offset, 16);
  end.writeUInt16LE(0, 20);
  return Buffer.concat([...locals, centralBytes, end]);
}

function extractZipMember(archive, suffix) {
  const eocd = archive.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]));
  if (eocd < 0) fail('Node.js runtime archive has no ZIP directory.');
  const entries = archive.readUInt16LE(eocd + 10);
  let cursor = archive.readUInt32LE(eocd + 16);
  for (let index = 0; index < entries; index++) {
    if (archive.readUInt32LE(cursor) !== 0x02014b50) fail('Invalid Node.js runtime ZIP directory.');
    const method = archive.readUInt16LE(cursor + 10);
    const compressedSize = archive.readUInt32LE(cursor + 20);
    const uncompressedSize = archive.readUInt32LE(cursor + 24);
    const nameLength = archive.readUInt16LE(cursor + 28);
    const extraLength = archive.readUInt16LE(cursor + 30);
    const commentLength = archive.readUInt16LE(cursor + 32);
    const localOffset = archive.readUInt32LE(cursor + 42);
    const name = archive.toString('utf8', cursor + 46, cursor + 46 + nameLength);
    if (name.endsWith(suffix)) {
      if (archive.readUInt32LE(localOffset) !== 0x04034b50) fail('Invalid Node.js runtime file entry.');
      const localNameLength = archive.readUInt16LE(localOffset + 26);
      const localExtraLength = archive.readUInt16LE(localOffset + 28);
      const dataOffset = localOffset + 30 + localNameLength + localExtraLength;
      const compressed = archive.subarray(dataOffset, dataOffset + compressedSize);
      const content = method === 0 ? Buffer.from(compressed) : method === 8 ? inflateRawSync(compressed) : null;
      if (!content || content.length !== uncompressedSize) fail(`Could not extract Node.js runtime file ${suffix}.`);
      return content;
    }
    cursor += 46 + nameLength + extraLength + commentLength;
  }
  fail(`Node.js runtime archive is missing ${suffix}.`);
}

async function nodeRuntime(zipPath) {
  let archive;
  if (zipPath) archive = await readFile(resolve(zipPath));
  else {
    const zipName = `node-v${NODE_VERSION}-win-x64.zip`;
    const sumsUrl = `https://nodejs.org/dist/v${NODE_VERSION}/SHASUMS256.txt`;
    const archiveUrl = `https://nodejs.org/dist/v${NODE_VERSION}/${zipName}`;
    const [sumsResponse, archiveResponse] = await Promise.all([fetch(sumsUrl), fetch(archiveUrl)]);
    if (!sumsResponse.ok || !archiveResponse.ok) fail(`Could not download the official Node.js ${NODE_VERSION} Windows runtime.`);
    const sums = await sumsResponse.text();
    const expected = sums.split(/\r?\n/).find((line) => line.trim().endsWith(`  ${zipName}`))?.split(/\s+/)[0];
    if (!/^[a-f0-9]{64}$/i.test(expected || '')) fail('Official Node.js SHA256 entry is missing.');
    archive = Buffer.from(await archiveResponse.arrayBuffer());
    if (createHash('sha256').update(archive).digest('hex') !== expected.toLowerCase()) fail('Node.js runtime SHA256 check failed.');
  }
  return {
    executable: extractZipMember(archive, `node-v${NODE_VERSION}-win-x64/node.exe`),
    license: extractZipMember(archive, `node-v${NODE_VERSION}-win-x64/LICENSE`),
  };
}

async function packageFiles(runtime) {
  const result = [];
  const addTree = async (folder, prefix) => {
    for (const absolute of await walk(join(ROOT, folder))) {
      result.push([`${prefix}/${relative(join(ROOT, folder), absolute).split(sep).join('/')}`, await readFile(absolute)]);
    }
  };
  const addFile = async (path, packagePath = path) => result.push([packagePath, await readFile(join(ROOT, path))]);
  for (const path of ['README.md', 'LICENSE', 'THIRD_PARTY_NOTICES.md', 'setup.ps1', 'Start-StremioMigaku.ps1', 'Stop-Host.ps1', 'Browser-Cdp.ps1']) await addFile(path);
  await addTree('extension', 'extension');
  await addTree('licenses', 'licenses');
  await addFile('extension/cdp-host.mjs', 'host/cdp-host.mjs');
  await addFile('extension/bridge.js', 'host/bridge.js');
  await addFile('host/package.json');
  await addTree('extension/vendor', 'host/vendor');
  result.push(['runtime/node.exe', runtime.executable]);
  result.push(['licenses/Node.js-LICENSE.txt', runtime.license]);
  return result;
}

const manifest = await verifySource();
if (process.argv.includes('--verify-only')) {
  process.stdout.write(`Source package verified (${manifest.version}); no private endpoint/profile markers found.\n`);
} else {
  const zipArg = process.argv.find((arg) => arg.startsWith('--node-zip='))?.slice('--node-zip='.length);
  const runtime = await nodeRuntime(zipArg);
  await rm(BUILD, { recursive: true, force: true });
  await mkdir(BUILD, { recursive: true });
  const files = await packageFiles(runtime);
  const archive = makeZip(files);
  await mkdir(DIST, { recursive: true });
  const output = join(DIST, `Stremio-Migaku-Local-Player-Bridge-v${VERSION}-win-x64.zip`);
  await writeFile(output, archive);
  process.stdout.write(`Built ${relative(ROOT, output)} (${archive.length} bytes, ${files.length} entries).\n`);
}
