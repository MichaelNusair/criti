#!/usr/bin/env node
/**
 * Assemble the Chrome extension into dist/extension: its own files, plus the
 * shared browser client and stylesheet from web/, so the panel and the page can
 * never run different interview logic. Load the result with "Load unpacked".
 *
 * Also writes dist/criti-extension-<version>.zip, the file to upload to the
 * Chrome Web Store (manifest.json at the root of the zip, as the store wants).
 */
import { cp, mkdir, rm, copyFile, readFile, readdir, writeFile } from 'node:fs/promises';
import { join, dirname, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { deflateRawSync, crc32 } from 'node:zlib';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const out = join(root, 'dist', 'extension');

const manifest = JSON.parse(await readFile(join(root, 'extension', 'manifest.json'), 'utf8'));
const pkg = JSON.parse(await readFile(join(root, 'package.json'), 'utf8'));
if (manifest.version !== pkg.version) {
  console.error(`extension/manifest.json is at ${manifest.version} but package.json is at ${pkg.version}. Bump both together.`);
  process.exit(1);
}

await rm(out, { recursive: true, force: true });
await mkdir(out, { recursive: true });
// The SVG is the source of the PNG icons; the store package does not need it.
await cp(join(root, 'extension'), out, { recursive: true, filter: (src) => !src.endsWith('.svg') });
await copyFile(join(root, 'web', 'client.js'), join(out, 'client.js'));
await copyFile(join(root, 'web', 'style.css'), join(out, 'style.css'));

async function walk(dir) {
  const files = [];
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) files.push(...await walk(full));
    else files.push(full);
  }
  return files.sort();
}

/** 1980-01-01 00:00 as a DOS time (low half) and date (high half). */
const DOS_EPOCH = ((1 << 5) | 1) << 16;

/** A plain deflate zip: enough for the store, no dependency. */
function zip(entries) {
  const locals = [];
  const centrals = [];
  let offset = 0;
  for (const { name, data } of entries) {
    const nameBuf = Buffer.from(name, 'utf8');
    const packed = deflateRawSync(data, { level: 9 });
    const crc = crc32(data);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);            // version needed
    local.writeUInt16LE(0x0800, 6);        // UTF-8 names
    local.writeUInt16LE(8, 8);             // deflate
    local.writeUInt32LE(DOS_EPOCH, 10);    // fixed time and date, so builds are reproducible
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(packed.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(nameBuf.length, 26);
    local.writeUInt16LE(0, 28);
    locals.push(local, nameBuf, packed);

    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(0x0800, 8);
    central.writeUInt16LE(8, 10);
    central.writeUInt32LE(DOS_EPOCH, 12);
    central.writeUInt32LE(crc, 16);
    central.writeUInt32LE(packed.length, 20);
    central.writeUInt32LE(data.length, 24);
    central.writeUInt16LE(nameBuf.length, 28);
    central.writeUInt32LE(offset, 42);
    centrals.push(central, nameBuf);
    offset += local.length + nameBuf.length + packed.length;
  }
  const dir = Buffer.concat(centrals);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(entries.length, 8);
  end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(dir.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, dir, end]);
}

const entries = [];
for (const file of await walk(out)) {
  entries.push({ name: relative(out, file).split(sep).join('/'), data: await readFile(file) });
}
const zipPath = join(root, 'dist', `criti-extension-${manifest.version}.zip`);
await writeFile(zipPath, zip(entries));

console.log(`Built ${out}
In Chrome: chrome://extensions → Developer mode → Load unpacked → pick that folder.
For the Chrome Web Store, upload ${zipPath}`);
