import puppeteer from 'puppeteer-core';
const chromePath = process.env.CHROME || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const b = await puppeteer.launch({ executablePath: chromePath, headless: false, args: ['--window-size=800,600'] });
const p = await b.newPage();
await p.goto('about:blank');
const r = await p.evaluate(async () => {
  const out = {};
  const c = document.createElement('canvas'); const gl = c.getContext('webgl2');
  const ext = gl && gl.getExtension('WEBGL_debug_renderer_info');
  out.webgl = ext ? gl.getParameter(ext.UNMASKED_RENDERER_WEBGL) : String(!!gl);
  if (navigator.gpu) { const a = await navigator.gpu.requestAdapter(); out.webgpu = a ? JSON.stringify({vendor:a.info?.vendor, arch:a.info?.architecture, desc:a.info?.description}) : 'no adapter'; } else out.webgpu='none';
  return out;
});
console.log(JSON.stringify(r)); await b.close();
