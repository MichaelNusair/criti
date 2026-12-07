#!/usr/bin/env node
/**
 * Assemble the Chrome extension into dist/extension: its own files, plus the
 * shared browser client and stylesheet from web/, so the panel and the page can
 * never run different interview logic. Load the result with "Load unpacked".
 */
import { cp, mkdir, rm, copyFile } from 'node:fs/promises';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const out = join(root, 'dist', 'extension');

await rm(out, { recursive: true, force: true });
await mkdir(out, { recursive: true });
await cp(join(root, 'extension'), out, { recursive: true });
await copyFile(join(root, 'web', 'client.js'), join(out, 'client.js'));
await copyFile(join(root, 'web', 'style.css'), join(out, 'style.css'));
console.log(`Built ${out}\nIn Chrome: chrome://extensions → Developer mode → Load unpacked → pick that folder.`);
