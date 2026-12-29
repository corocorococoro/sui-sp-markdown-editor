import { build } from 'esbuild';
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';

const html = readFileSync('dist/index.html', 'utf8');
const previous = html.match(/\/app\.js\?v=(\d+)-([a-f0-9]+)/);
const template = html.replace(/(\/(?:app\.js|style\.css))(\?v=[\da-f-]+)?"/g, '$1?v=__BUILD__"');
const {
  outputFiles: [bundle],
} = await build({
  entryPoints: ['app.js'],
  bundle: true,
  minify: true,
  write: false,
});
// Exclude generated version strings so identical builds retain their number.
const hash = createHash('sha256').update(bundle.contents).update(template);
for (const file of ['dist/style.css', 'dist/manifest.webmanifest']) hash.update(readFileSync(file));
const digest = hash.digest('hex').slice(0, 12);
const number = previous ? Number(previous[1]) + (previous[2] === digest ? 0 : 1) : 16;
const version = 'v' + number;
if (!bundle.text.includes('__SUI_VERSION__') || template.split('__BUILD__').length !== 3) {
  throw new Error('Missing version label or asset URLs');
}
writeFileSync('dist/app.js', bundle.text.replaceAll('__SUI_VERSION__', version));
writeFileSync('dist/index.html', template.replaceAll('__BUILD__', number + '-' + digest));
console.log('すい ' + version);
