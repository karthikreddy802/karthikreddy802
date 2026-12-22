// Local preview: shows README.md in light and dark at the width GitHub uses. Run: npm run preview
// "node profile/preview.mjs --out file.html" saves the same page as one file instead.
import { createServer } from 'node:http';
import { readFile, writeFile } from 'node:fs/promises';

const root = new URL('../', import.meta.url);

async function page(inline) {
  const readme = await readFile(new URL('README.md', root), 'utf8');
  const side = async (theme) => {
    let html = readme.replace(/<!--.*?-->/gs, '').replace(/<source[^>]*>/g, '').replace(/-light\.svg/g, `-${theme}.svg`);
    if (inline)
      for (const [, path] of [...html.matchAll(/src="\.\/(profile\/cards\/[^"]+)"/g)])
        html = html.replace(`./${path}`, `data:image/svg+xml;base64,${(await readFile(new URL(path, root))).toString('base64')}`);
    return `<section class="${theme}"><h2>${theme === 'light' ? 'Light' : 'Dark'} mode</h2><article>${html.replaceAll('<a href', '<a target="_blank" rel="noopener" href')}</article></section>`;
  };
  return `<!DOCTYPE html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>Profile README preview</title>
<style>
body{margin:0;font:16px/1.5 -apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif;background:#fff}
main{display:flex;flex-wrap:wrap}
section{flex:1 1 640px;min-width:0;padding:24px 16px 48px;box-sizing:border-box}
.light{background:#fff;color:#1f2328}.dark{background:#0d1117;color:#f0f6fc}
h2{max-width:846px;margin:0 auto 16px;font-size:16px;font-weight:600}
article{max-width:846px;margin:0 auto}
p{margin:0 0 16px}img{max-width:100%;vertical-align:middle;box-sizing:content-box}
</style></head><body><main>${await side('light')}${await side('dark')}</main></body></html>`;
}

const flag = process.argv.indexOf('--out');
if (flag > 0) {
  await writeFile(process.argv[flag + 1], await page(true));
} else {
  const port = Number(process.env.PORT) || 4173;
  createServer(async (req, res) => {
    const path = new URL(req.url, 'http://x').pathname;
    try {
      if (path === '/') return res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }).end(await page(false));
      if (!/^\/profile\/cards\/[\w-]+\.svg$/.test(path)) throw new Error('not found');
      const svg = await readFile(new URL('.' + path, root));
      res.writeHead(200, { 'content-type': 'image/svg+xml', 'cache-control': 'no-store' }).end(svg);
    } catch {
      res.writeHead(404).end('Not found');
    }
  }).listen(port, '127.0.0.1', () => console.log(`Preview: http://localhost:${port}`));
}
