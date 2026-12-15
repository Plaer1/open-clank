// From this directory: bun install --frozen-lockfile --ignore-scripts && bun build.mjs
import { copyFile, mkdir, readdir, readFile, unlink, writeFile } from 'node:fs/promises';
import path from 'node:path';

process.chdir(import.meta.dir);
const app = path.resolve('../..');
const modules = path.resolve('node_modules');
const assets = path.join(app, 'static/lib');
const mammoth = path.join(modules, 'mammoth');
const sources = new Set([mammoth]);
await copyFile(path.join(mammoth, 'mammoth.browser.min.js'), path.join(assets, 'mammoth.browser.min.js'));

async function buildBrowser(entrypoints, format, splitting = false) {
  const build = await Bun.build({
    entrypoints, format, splitting, target: 'browser', minify: true, metafile: true,
  });
  if (!build.success) throw new AggregateError(build.logs, entrypoints.join(', '));
  for (const filename of Object.keys(build.metafile.inputs)) {
    const packagePath = filename.match(/^(.*node_modules\/(?:@[^/]+\/)?[^/]+)\//);
    if (packagePath) sources.add(path.resolve(packagePath[1]));
  }
  return build.outputs;
}

for (const [entry, output, format] of [
  ['shiki-entry.mjs', 'lib/shiki.bundle.js', 'iife'],
  ['qr-entry.mjs', 'lib/qrcode.min.js', 'iife'],
  ['d3-entry.mjs', 'js/vendor/d3-force.js', 'esm'],
]) {
  const [bundle] = await buildBrowser([entry], format);
  await Bun.write(path.join(app, 'static', output), bundle);
}

// Build the document entry points together to share their DOMPurify import.
// Keep Mermaid's per-diagram imports lazy and the graph worker independent.
const documentBundles = path.join(assets, 'document-bundles');
const documentBuild = await buildBrowser(['word.mjs', 'pdf.mjs', 'diagrams.mjs'], 'esm', true);
// DOCX's published ESM already embeds these dependencies. Its 9.16.2
// release lock uses the same versions as this recipe's frozen resolution.
for (const dependency of ['fflate', 'nanoid']) sources.add(path.join(modules, dependency));
await mkdir(documentBundles, { recursive: true });
const generated = new Set();
for (const bundle of documentBuild) {
  const name = path.basename(bundle.path);
  await Bun.write(path.join(documentBundles, name), bundle);
  generated.add(name);
}
for (const name of await readdir(documentBundles)) {
  if (/^chunk-[a-z0-9]+\.js$/.test(name) && !generated.has(name)) {
    await unlink(path.join(documentBundles, name));
  }
}

// Preserve the notices supplied with the copied distributions and bundle inputs.
const texts = new Map();
for (const folder of [...sources].sort()) {
  const pkg = JSON.parse(await readFile(path.join(folder, 'package.json'), 'utf8'));
  const names = (await readdir(folder, { withFileTypes: true }))
    .filter(entry => entry.isFile() && /^(licen[sc]es?|copying|notice|third.party.notices)([. _-]|$)/i.test(entry.name))
    .map(entry => entry.name).sort();
  if (!names.length) throw new Error('Review missing license text for ' + pkg.name);
  for (const filename of names) {
    const text = (await readFile(path.join(folder, filename), 'utf8')).trim();
    const labels = texts.get(text) || [];
    labels.push(pkg.name + '@' + pkg.version + ' / ' + filename);
    texts.set(text, labels);
  }
}
const notices = [...texts].map(([text, labels]) => labels.join('\n') + '\n\n' + text);
await writeFile(path.join(app, 'licenses/BROWSER-BUNDLE-NOTICES.txt'), notices.join('\n\n----\n\n') + '\n');
