/* Clean Cutout: subject cut-outs with smooth, image-aware edges.
   1. An AI model (ISNet) finds the subject at 1024 x 1024.
   2. The rough mask is refined at full resolution with a colour guided filter, so the outline
      follows the real edges in the photo instead of a blocky upscaled mask.
   3. Brushes (stabilised strokes) and a pen tool (smooth curves) fix anything the AI missed.
   Everything runs in the browser; photos never leave the device. */
'use strict';

const CONFIG = Object.assign({
  ortScript: 'https://cdn.jsdelivr.net/npm/onnxruntime-web@1.30.0/dist/ort.webgpu.min.js',
  ortBase: 'https://cdn.jsdelivr.net/npm/onnxruntime-web@1.30.0/dist/',
  modelBases: ['models/', 'https://staticimgly.com/@imgly/background-removal-data/1.4.5/dist/'],
  chunkExt: '',
  sample: 'sample.jpg',
  sampleMask: 'sample-mask.png',
}, window.CUTOUT_CONFIG || {});

// BiRefNet lite (MIT licence, onnx-community/BiRefNet_lite-ONNX, fp16) is the main model. Its graph was
// rewritten so no GPU shader needs more than 8 buffers (tools/fetch_cutout_models.py); it needs WebGPU.
// ISNet (from @imgly/background-removal-data 1.4.5, AGPL-3.0) is the fallback for devices without WebGPU.
// Both are stored as 4 MB chunks named by their SHA-256.
const MODELS = {
  birefnet: { label: 'BiRefNet', size: 114936838, ep: 'webgpu', input: 'input_image', output: 'output_image', norm: 'imagenet', logits: true, mirror: true, chunks: ['0e611fb3c332e461f35c3be16c788813c6ea7e83eb9e34ded9513892d802e4ef', '3d0eacdc136226340e27c6bb6892c3cf45940712938d37524c203bf436641461', '44a7b96a28cb65093d90a3f3110df2872f536a661c3b293744493f88d59d28d7', 'ee2493a0f4b5ef1345ee5363764ceb3b0a0b86460179c3f4582d783786aaca4e', 'b4bbaec6b5fd413ffcc9280e6ccbd64317cc6864793af3fb194b51045a9d9e22', '5cdf5bbc26395358d609705f12810a3a344b7b0ac381c60ae487f458ca54bfee', 'e2a0a41b5c035bace01f2d11ed97dd5e42a30990c13835738f8a6d6af631b3cb', '9e7bdc952916acd3989fdc4faaabdd8f0242a8765ae4787de336dd962f8b4af0', '6bab273bf5d6b10458d3a6b7aab0561c0b8cc71c23376ce06c43db91dccc2b06', 'ed7b93ae70e41efe73f64a8c7c567f4aa837f8112c597342eb97c4293cd2c27e', '978a71491475788bb6163dea61b176c87a577911d27672d98bcf932311610ab3', 'b354d347341ba5b3f1f91ab5b33ab9ab300931be79ac852ee6c8057093dc8e4d', 'fc9f072c4f1565117214784c4dd39e5630a31e1defe1b5f4f7f39bc0117d01e9', 'ad9f5c9cf8f65a9f4e918245da7f40d980c7e1b95323dff5eb93e2af1ba65c2e', 'dc542b92206680043a72ad35dc67419d982b01e1e1b977236421e7012a7a9d27', 'a66859b4937793731b3cc56e46c24781fe0a098e45adc716c0a20dbb4d9c5b11', '03cadbc6d98a508ea906c9ec4f3e6d06bc0e569f1e1305c2cc889b6f5fe295dd', 'd18e2f0d38b4623cae96a0b35fb0b62723d1b17a76eee5218ae4f0aeac277269', '956799d76452abc849590ada3e7ce6f9c9b00db9bcec2812adb25ebf9143c8d9', 'fc2f3860b809d654900dcfecc7ca670ffb577396627e56d7a8954989d4f97807', '05c9c248293c150e7e590a79fce5eef81dbbcbe49378bd284189babe692df47e', 'b585a34bf984478f84b0f3f997fab574fb87c3a3e4f9d3a81bbd5b24e7f64438', '566678f335729693ccd5f04a21afbfcd2cb990298a550003450720634d6f898b', '76f9c4b6ad643da886ff752a0573be7ef417ae4720b47d992c6227cad2194cc3', '2fcb2a6c2d4f92c8687bf11dede3593af8f2e8c57d54453b9ca7a2ebf9db3a02', 'd441f404332c14f1b8b5b2aab2e583e19d35fd4fe7d5e9f8347ef23b5bd3ebe0', 'd80d122f5e892eea7876530562f290bcb8f94c875cef88b6cc4a585c7be4ce3b', 'ca6625692edccb4c81563ec79142869b6f61d67cddb0b3f22f02ce85a199a71d'] },
  isnet: { label: 'ISNet', size: 88188479, ep: 'wasm', input: 'input', output: 'output', norm: 'half', logits: false, mirror: false, chunks: ['fe1b9f06af9d2147016884f4eb683d4dc540244a7453c3b742ae527725df2eec', '724543b36c7b5eddfbd7f55cb5a7c1676b2089c277611850c257efa42212d8a2', 'f9290547b2e34555536647c1e2ca456348170eef1aee05d8fd522f5a051f260c', '897d4d8a3f9f8c07f439300a5d81c8be4b0fcecf19ca6d77929b1750fedd8306', 'cbcda0a0c830ba51928e7935d9d3cfe1c4dc258bf117f2c76d047113ab8f9f8c', '4c44c8b64af9f044623ceace7cc55e0bc348394f7ff63629d46118c0a03c9c54', '8b2e3d773d7084c5cfac1c04d69d3586e4b8914a840d2b582dfde4940d698957', '024e3d8beaf517d25496b73e36b0e0498110652753273e0dd8b591ad7c1c9e2f', '1b8eaad4cd019b76e7eba964a38711a0bdeafbd10b6208c1107403a64dbd902a', '0c8c5c24237304482ccc70a50008b73c8ef53e4656068da32b635607cca0c8c9', 'a5b8c519c832bc46b2ae5a9887fac1e3d5cc76a04846d8c3544875c7f2b40960', '7b1dd767c5c1c0156b8d13bb34d4c1d11e014723b10cddc25c93e89a28e7cd96', '3f5638267419916c9d4d906ff25f721d3d2e034851ea01566f0d2d6f943550b8', '9927e74b3a0638d4cf5701e78e66d77476a4ba68c75831f1c8ea9117ec7f8809', '3315eb3c14ca3ff5c03c80fac58f486a14264dd0bb9c168c096f2bd2531ba438', '230f667e0332dc09ef08aacbf1992c40ce112192f95dfc14231a3ef515f9a2c7', 'e01a157b677e0e17815cd738dcda7e6daa268898d006b52b5d3604c439e6c96e', '529f1df7d027b0315090ba15d42ef32998cac2efd6783c62f6b11cedf4c548f3', '6cfd013f552a05e9fc81156e6d6de593668e0247a3970feae22e285c16d13e62', '3f31511c3c16a29cf81b32379f51ead2bd082677b48b1dcc11a66beeb37cc729', '01f6efcc8a01c727d99073ceede8e64c654fa3c4612b006e69e22dc663236943', '145d8355f50b7847de5d04815124790867fe1752a0013bdf6ce28882b5e0a2fc'] },
};

if (CONFIG.models) for (const k in CONFIG.models) Object.assign(MODELS[k], CONFIG.models[k]);

const MAX_PIXELS = 16_000_000;   // iOS Safari refuses canvases much larger than this
const MAX_SIDE = 6000;

const $ = (s) => document.querySelector(s);
const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);

/* ---------------- state ---------------- */
let W = 0, H = 0, N = 0;
let rgba = null;          // Uint8ClampedArray, original pixels
let ai = null;            // Uint8Array, AI mask 0..255
let snapE = null;         // Int16Array -255..255, brush edits that snap to edges
let exactE = null;        // Int16Array -255..255, edits that keep their exact shape (pen, snap off)
let detail = null;        // Uint8Array, areas marked for fine detail (hair, fur)
let alpha = null;         // Uint8Array, final alpha
let hasDetail = false;
let aiRaw = null;          // the model's raw 1024 x 1024 answer, kept so the confidence slider can re-use it
let imgCanvas, outCanvas, ovCanvas;
let fileName = 'cutout';
let isSample = false;

const P = { detail: 0.6, smooth: 0, hard: 0.85, shift: 0, defringe: 0.3, conf: 0.5 };
const brush = { size: 40, hardness: 0.6, steady: 12, snap: true };
let tool = 'keep';
let mode = 'result';
let bg = 'checker';
let bgColour = '#ffffff';
let modelKey = 'auto';

const view = { s: 1, x: 0, y: 0 };
const stage = $('#stage');
const ctx = stage.getContext('2d');
let dpr = 1;

/* ---------------- helpers ---------------- */
function status(text, kind) {
  const el = $('#status');
  el.textContent = text || '';
  el.dataset.kind = kind || '';
}
function progress(frac) {
  const bar = $('#progress');
  if (frac == null) { bar.hidden = true; return; }
  bar.hidden = false;
  bar.firstElementChild.style.width = (frac * 100).toFixed(1) + '%';
}
const nextFrame = () => new Promise((r) => requestAnimationFrame(() => setTimeout(r, 0)));
function makeCanvas(w, h) { const c = document.createElement('canvas'); c.width = w; c.height = h; return c; }

// Mean filter with radius r on a w x h float grid (edges normalised by the real window size).
function box(src, w, h, r, out) {
  out = out || new Float32Array(w * h);
  if (r < 1) { out.set(src); return out; }
  const tmp = new Float32Array(w * h);
  for (let y = 0; y < h; y++) {
    const o = y * w; let s = 0;
    const lim = Math.min(r, w - 1);
    for (let x = 0; x <= lim; x++) s += src[o + x];
    for (let x = 0; x < w; x++) {
      const lo = x - r, hi = x + r;
      tmp[o + x] = s / (Math.min(hi, w - 1) - Math.max(lo, 0) + 1);
      if (hi + 1 < w) s += src[o + hi + 1];
      if (lo >= 0) s -= src[o + lo];
    }
  }
  for (let x = 0; x < w; x++) {
    let s = 0;
    const lim = Math.min(r, h - 1);
    for (let y = 0; y <= lim; y++) s += tmp[y * w + x];
    for (let y = 0; y < h; y++) {
      const lo = y - r, hi = y + r;
      out[y * w + x] = s / (Math.min(hi, h - 1) - Math.max(lo, 0) + 1);
      if (hi + 1 < h) s += tmp[(hi + 1) * w + x];
      if (lo >= 0) s -= tmp[lo * w + x];
    }
  }
  return out;
}
function mul(a, b) { const o = new Float32Array(a.length); for (let i = 0; i < a.length; i++) o[i] = a[i] * b[i]; return o; }

// Colour guided filter (He et al.) on a small grid: returns per-pixel linear coefficients.
function guidedCoeffs(R, G, B, p, w, h, r, eps) {
  const mR = box(R, w, h, r), mG = box(G, w, h, r), mB = box(B, w, h, r), mP = box(p, w, h, r);
  const vRR = box(mul(R, R), w, h, r), vRG = box(mul(R, G), w, h, r), vRB = box(mul(R, B), w, h, r);
  const vGG = box(mul(G, G), w, h, r), vGB = box(mul(G, B), w, h, r), vBB = box(mul(B, B), w, h, r);
  const pR = box(mul(R, p), w, h, r), pG = box(mul(G, p), w, h, r), pB = box(mul(B, p), w, h, r);
  const n = w * h;
  const aR = new Float32Array(n), aG = new Float32Array(n), aB = new Float32Array(n), b = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const mr = mR[i], mg = mG[i], mb = mB[i], mp = mP[i];
    const rr = vRR[i] - mr * mr + eps, rg = vRG[i] - mr * mg, rb = vRB[i] - mr * mb;
    const gg = vGG[i] - mg * mg + eps, gb = vGB[i] - mg * mb, bb = vBB[i] - mb * mb + eps;
    const cr = pR[i] - mr * mp, cg = pG[i] - mg * mp, cb = pB[i] - mb * mp;
    // inverse of the symmetric 3x3 covariance matrix
    const i00 = gg * bb - gb * gb, i01 = gb * rb - rg * bb, i02 = rg * gb - gg * rb;
    const i11 = rr * bb - rb * rb, i12 = rb * rg - rr * gb, i22 = rr * gg - rg * rg;
    const det = rr * i00 + rg * i01 + rb * i02;
    const inv = det !== 0 ? 1 / det : 0;
    const ar = (i00 * cr + i01 * cg + i02 * cb) * inv;
    const ag = (i01 * cr + i11 * cg + i12 * cb) * inv;
    const ab = (i02 * cr + i12 * cg + i22 * cb) * inv;
    aR[i] = ar; aG[i] = ag; aB[i] = ab; b[i] = mp - ar * mr - ag * mg - ab * mb;
  }
  return [box(aR, w, h, r), box(aG, w, h, r), box(aB, w, h, r), box(b, w, h, r)];
}

/* ---------------- edge refinement ---------------- */
function unit() { return Math.max(W, H) / 1000; }
function bandPx() { return Math.max(2, Math.round(4 * unit() * P.detail)); }

let refineAllTimer = 0;
function scheduleRefineAll() {
  clearTimeout(refineAllTimer);
  refineAllTimer = setTimeout(() => { refine(0, 0, W, H); draw(); }, 90);
}

// Recompute alpha and colours inside [x0,x1) x [y0,y1).
function refine(x0, y0, x1, y1) {
  if (!N) return;
  x0 = clamp(Math.floor(x0), 0, W); y0 = clamp(Math.floor(y0), 0, H);
  x1 = clamp(Math.ceil(x1), 0, W); y1 = clamp(Math.ceil(y1), 0, H);
  if (x1 <= x0 || y1 <= y0) return;
  const band = bandPx();
  const s = Math.max(1, Math.round(band / 3));
  const rs = Math.max(1, Math.round(band / s));
  const rd = Math.max(rs + 1, Math.round(rs * 2.5));
  const smoothR = P.smooth > 0 ? Math.max(1, Math.round(P.smooth * unit() * 1.6 / s)) : 0;
  const marginS = rd * 3 + smoothR * 3 + 3;
  // expanded rect aligned to the s-grid so tiles join without seams
  const gx0 = Math.max(0, Math.floor(x0 / s) - marginS), gy0 = Math.max(0, Math.floor(y0 / s) - marginS);
  const gx1 = Math.min(Math.ceil(W / s), Math.ceil(x1 / s) + marginS), gy1 = Math.min(Math.ceil(H / s), Math.ceil(y1 / s) + marginS);
  const sw = gx1 - gx0, sh = gy1 - gy0, sn = sw * sh;
  const R = new Float32Array(sn), G = new Float32Array(sn), B = new Float32Array(sn), p = new Float32Array(sn);
  // downsample image and input mask
  for (let gy = 0; gy < sh; gy++) {
    const py0 = (gy0 + gy) * s, py1 = Math.min(H, py0 + s);
    for (let gx = 0; gx < sw; gx++) {
      const px0 = (gx0 + gx) * s, px1 = Math.min(W, px0 + s);
      let r = 0, g = 0, b = 0, m = 0, c = 0;
      for (let y = py0; y < py1; y++) {
        let i = y * W + px0;
        for (let x = px0; x < px1; x++, i++) {
          const j = i << 2;
          r += rgba[j]; g += rgba[j + 1]; b += rgba[j + 2];
          const v = ai[i] + snapE[i];
          m += v < 0 ? 0 : v > 255 ? 255 : v;
          c++;
        }
      }
      const k = gy * sw + gx, ic = 1 / (c * 255);
      R[k] = r * ic; G[k] = g * ic; B[k] = b * ic; p[k] = m * ic;
    }
  }
  // smooth the outline: blur, then re-threshold (rounds off jagged steps)
  if (smoothR) {
    let q = box(p, sw, sh, smoothR); q = box(q, sw, sh, smoothR);
    for (let i = 0; i < sn; i++) p[i] = clamp((q[i] - 0.5) * 3 + 0.5, 0, 1);
  }
  // where is the edge? (pixels whose neighbourhood holds both subject and background)
  const bin = new Float32Array(sn);
  for (let i = 0; i < sn; i++) bin[i] = p[i] >= 0.5 ? 1 : 0;
  const frac = box(bin, sw, sh, rs + 1);
  const unknown = new Float32Array(sn);
  for (let i = 0; i < sn; i++) {
    const f = frac[i];
    unknown[i] = (f > 0.002 && f < 0.998) || (p[i] > 0.03 && p[i] < 0.97) ? 1 : 0;
  }
  const uSoft = box(unknown, sw, sh, 1);
  const [aR, aG, aB, bb] = guidedCoeffs(R, G, B, p, sw, sh, rs, 6e-4);
  let dCoef = null, uDetail = null;
  if (hasDetail) {
    dCoef = guidedCoeffs(R, G, B, p, sw, sh, rd, 1.2e-4);
    const fracD = box(bin, sw, sh, rd + 1);
    uDetail = new Float32Array(sn);
    for (let i = 0; i < sn; i++) uDetail[i] = fracD[i] > 0.002 && fracD[i] < 0.998 ? 1 : 0;
    uDetail = box(uDetail, sw, sh, 1);
  }
  // clean colour estimates for subject and background near the edge (for removing colour fringes)
  const rc = rd + 2;
  const wf = new Float32Array(sn), wb = new Float32Array(sn);
  for (let i = 0; i < sn; i++) { wf[i] = frac[i] >= 0.999 ? 1 : 0; wb[i] = frac[i] <= 0.001 ? 1 : 0; }
  const swf = box(wf, sw, sh, rc), swb = box(wb, sw, sh, rc);
  const fR = box(mul(R, wf), sw, sh, rc), fG = box(mul(G, wf), sw, sh, rc), fB = box(mul(B, wf), sw, sh, rc);
  const bR = box(mul(R, wb), sw, sh, rc), bG = box(mul(G, wb), sw, sh, rc), bB = box(mul(B, wb), sw, sh, rc);

  const gain = 1 / (1 - P.hard * 0.85);
  const shift = P.shift * 0.3;
  const defr = P.defringe;
  const w = x1 - x0, h = y1 - y0;
  const out = new ImageData(w, h);
  const ov = new ImageData(w, h);
  const od = out.data, vd = ov.data;
  const smax = sw - 1, hmax = sh - 1;
  const ovR = 255, ovG = 40, ovB = 90;
  for (let y = y0; y < y1; y++) {
    let fy = (y + 0.5) / s - 0.5 - gy0; if (fy < 0) fy = 0; if (fy > hmax) fy = hmax;
    const iy = Math.min(fy | 0, hmax - (hmax > 0 ? 1 : 0)), ty = fy - iy;
    const r0 = iy * sw, r1 = Math.min(iy + 1, hmax) * sw;
    let o = ((y - y0) * w) << 2;
    let i = y * W + x0;
    for (let x = x0; x < x1; x++, i++, o += 4) {
      let fx = (x + 0.5) / s - 0.5 - gx0; if (fx < 0) fx = 0; if (fx > smax) fx = smax;
      const ix = Math.min(fx | 0, smax - (smax > 0 ? 1 : 0)), tx = fx - ix;
      const k00 = r0 + ix, k01 = r0 + Math.min(ix + 1, smax), k10 = r1 + ix, k11 = r1 + Math.min(ix + 1, smax);
      const w00 = (1 - tx) * (1 - ty), w01 = tx * (1 - ty), w10 = (1 - tx) * ty, w11 = tx * ty;
      const lerp = (A) => A[k00] * w00 + A[k01] * w01 + A[k10] * w10 + A[k11] * w11;
      const j = i << 2;
      const Ir = rgba[j] / 255, Ig = rgba[j + 1] / 255, Ib = rgba[j + 2] / 255;
      const pb = lerp(p);
      let a = pb >= 0.5 ? 1 : 0;
      const u = lerp(uSoft);
      if (u > 0) {
        let q = lerp(aR) * Ir + lerp(aG) * Ig + lerp(aB) * Ib + lerp(bb);
        q = clamp((q - 0.5 - shift) * gain + 0.5, 0, 1);
        a = a + (q - a) * Math.min(1, u * 1.5);
      }
      if (dCoef && detail[i]) {
        const d = detail[i] / 255;
        let q = lerp(dCoef[0]) * Ir + lerp(dCoef[1]) * Ig + lerp(dCoef[2]) * Ib + lerp(dCoef[3]);
        q = clamp((q - 0.5 - shift) * (gain * 0.8) + 0.5, 0, 1);
        const ud = Math.min(1, lerp(uDetail) * 1.5);
        const ad = a + (q - a) * ud;
        a = a + (ad - a) * d;
      }
      const e = exactE[i];
      if (e !== 0) { const c = (e < 0 ? -e : e) / 255; a = a + ((e > 0 ? 1 : 0) - a) * c; }
      const a8 = Math.round(a * 255);
      alpha[i] = a8;
      let cr = rgba[j], cg = rgba[j + 1], cb = rgba[j + 2];
      if (defr > 0 && a8 > 0 && a8 < 250) {
        const nf = lerp(swf);
        if (nf > 0.001) {
          const Fr = lerp(fR) / nf, Fg = lerp(fG) / nf, Fb = lerp(fB) / nf;
          let Sr = Fr, Sg = Fg, Sb = Fb;
          const nb = lerp(swb);
          if (nb > 0.001 && a > 0.1) {
            const Br = lerp(bR) / nb, Bg = lerp(bG) / nb, Bb = lerp(bB) / nb;
            const t = clamp((a - 0.1) / 0.35, 0, 1);
            Sr += (clamp((Ir - (1 - a) * Br) / a, 0, 1) - Fr) * t;
            Sg += (clamp((Ig - (1 - a) * Bg) / a, 0, 1) - Fg) * t;
            Sb += (clamp((Ib - (1 - a) * Bb) / a, 0, 1) - Fb) * t;
          }
          const k = defr * Math.min(1, (1 - a) * 2.5);
          cr = Math.round(cr + (Sr * 255 - cr) * k);
          cg = Math.round(cg + (Sg * 255 - cg) * k);
          cb = Math.round(cb + (Sb * 255 - cb) * k);
        }
      }
      od[o] = cr; od[o + 1] = cg; od[o + 2] = cb; od[o + 3] = a8;
      vd[o] = ovR; vd[o + 1] = ovG; vd[o + 2] = ovB; vd[o + 3] = Math.round((255 - a8) * 0.62);
    }
  }
  outCanvas.getContext('2d').putImageData(out, x0, y0);
  ovCanvas.getContext('2d').putImageData(ov, x0, y0);
}

/* ---------------- loading photos ---------------- */
async function loadImageEl(src) {
  const img = new Image();
  img.decoding = 'async';
  img.src = src;
  await img.decode();
  return img;
}

function setupImage(img, name) {
  let w = img.naturalWidth, h = img.naturalHeight;
  let k = Math.min(1, MAX_SIDE / Math.max(w, h), Math.sqrt(MAX_PIXELS / (w * h)));
  const scaled = k < 1;
  w = Math.round(w * k); h = Math.round(h * k);
  W = w; H = h; N = w * h;
  imgCanvas = makeCanvas(w, h);
  const ic = imgCanvas.getContext('2d', { willReadFrequently: true });
  ic.imageSmoothingQuality = 'high';
  ic.drawImage(img, 0, 0, w, h);
  rgba = ic.getImageData(0, 0, w, h).data;
  ai = new Uint8Array(N);
  snapE = new Int16Array(N); exactE = new Int16Array(N);
  detail = new Uint8Array(N); alpha = new Uint8Array(N);
  hasDetail = false;
  aiRaw = null; $('#pConf').disabled = true;
  outCanvas = makeCanvas(w, h); ovCanvas = makeCanvas(w, h);
  undoStack.length = 0; redoStack.length = 0; updateUndo();
  pen.pts = []; pen.closed = false; updatePenUi();
  fileName = (name || 'photo').replace(/\.[^.]+$/, '') || 'photo';
  $('#imgInfo').textContent = `${w} × ${h}` + (scaled ? ' (scaled to fit)' : '');
  fitView();
}

async function openFile(file) {
  if (!file || !/^image\//.test(file.type || 'image/')) { status('That file is not a photo. Choose a JPEG, PNG, HEIC or WebP image.', 'error'); return; }
  status('Opening photo…');
  const url = URL.createObjectURL(file);
  try {
    const img = await loadImageEl(url);
    isSample = false;
    $('#sampleNote').hidden = true;
    setupImage(img, file.name);
    refine(0, 0, W, H);
    draw();
    status('Photo opened. Finding the subject…');
    await findSubject();
  } catch (e) {
    console.error(e);
    status('This photo could not be opened. If it is HEIC, open it from the Photos picker so it is converted, or export it as JPEG.', 'error');
  } finally { URL.revokeObjectURL(url); }
}

async function loadSample() {
  try {
    const [img, mask] = await Promise.all([loadImageEl(CONFIG.sample), loadImageEl(CONFIG.sampleMask)]);
    setupImage(img, 'sample');
    const c = makeCanvas(W, H).getContext('2d', { willReadFrequently: true });
    c.drawImage(mask, 0, 0, W, H);
    const d = c.getImageData(0, 0, W, H).data;
    for (let i = 0; i < N; i++) ai[i] = d[i << 2];
    isSample = true;
    $('#sampleNote').hidden = false;
    refine(0, 0, W, H);
    draw();
    status('Sample photo loaded with its AI mask. Open your own photo to start.');
  } catch (e) { console.error(e); status('Open a photo to start.'); }
}

/* ---------------- AI subject detection ---------------- */
let ortPromise = null;
function loadOrt() {
  if (window.ort) return Promise.resolve(window.ort);
  if (!ortPromise) {
    ortPromise = new Promise((res, rej) => {
      const s = document.createElement('script');
      s.src = CONFIG.ortScript; s.async = true;
      s.onload = () => (window.ort ? res(window.ort) : rej(new Error('runtime missing')));
      s.onerror = () => { ortPromise = null; rej(new Error('Could not load the AI runtime')); };
      document.head.appendChild(s);
    });
  }
  return ortPromise;
}

function idb() {
  return new Promise((res, rej) => {
    const r = indexedDB.open('clean-cutout', 1);
    r.onupgradeneeded = () => r.result.createObjectStore('models');
    r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error);
  });
}
async function cacheGet(key) {
  try { const db = await idb(); return await new Promise((res) => { const t = db.transaction('models').objectStore('models').get(key); t.onsuccess = () => res(t.result || null); t.onerror = () => res(null); }); } catch { return null; }
}
async function cachePut(key, val) {
  try { const db = await idb(); await new Promise((res) => { const t = db.transaction('models', 'readwrite'); t.objectStore('models').put(val, key); t.oncomplete = res; t.onerror = res; t.onabort = res; }); } catch { /* storage unavailable */ }
}

async function fetchModel(key) {
  const m = MODELS[key];
  const cached = await cacheGet(key);
  if (cached && cached.byteLength === m.size) return new Uint8Array(cached);
  let lastErr;
  for (const base of CONFIG.modelBases) {
    try {
      const buf = new Uint8Array(m.size);
      const starts = []; let pos = 0;
      for (let i = 0; i < m.chunks.length; i++) { starts.push(pos); pos += Math.min(4 << 20, m.size - pos); }
      let done = 0;
      await Promise.all(m.chunks.map(async (h, i) => {
        const r = await fetch(base + h + CONFIG.chunkExt);
        if (!r.ok) throw new Error('HTTP ' + r.status);
        const b = new Uint8Array(await r.arrayBuffer());
        buf.set(b, starts[i]);
        done += b.byteLength;
        progress(done / m.size * 0.9);
        status(`Downloading the AI model (once only): ${(done / 1e6).toFixed(0)} of ${(m.size / 1e6).toFixed(0)} MB`);
      }));
      if (done !== m.size) throw new Error('size mismatch');
      pendingCache = [key, buf.buffer];
      return buf;
    } catch (e) { lastErr = e; }
  }
  throw lastErr || new Error('model unavailable');
}

const sessions = {};
let pendingCache = null;   // saved to the device after the first cutout, when memory is free again
let gpuInfo = null;
async function webgpuSupport() {
  if (gpuInfo) return gpuInfo;
  gpuInfo = { ok: false, f16: false };
  try {
    const a = navigator.gpu && await navigator.gpu.requestAdapter();
    if (a) gpuInfo = { ok: true, f16: a.features.has('shader-f16') };
  } catch { /* no WebGPU */ }
  return gpuInfo;
}
// If BiRefNet crashed the page last time (e.g. the phone ran out of memory), stay on ISNet.
const CRASH_KEY = 'clean-cutout-birefnet-running';
const store = { get(k) { try { return localStorage.getItem(k); } catch { return null; } }, set(k, v) { try { v == null ? localStorage.removeItem(k) : localStorage.setItem(k, v); } catch { /* storage blocked */ } } };
const birefnetCrashed = store.get(CRASH_KEY) === '1';
async function pickModel() {
  if (modelKey !== 'auto') return modelKey;
  if (birefnetCrashed) return 'isnet';
  const g = await webgpuSupport();
  return g.ok && g.f16 ? 'birefnet' : 'isnet';
}
async function getSession(key) {
  if (sessions[key]) return sessions[key];
  const ort = await loadOrt();
  ort.env.wasm.wasmPaths = new URL(CONFIG.ortBase, location.href).href;
  ort.env.wasm.numThreads = self.crossOriginIsolated ? Math.min(4, navigator.hardwareConcurrency || 2) : 1;
  if (CONFIG.ortWasmParts && !ort.env.wasm.wasmBinary) {
    // the runtime is published in parts where the host limits file size; join them here
    const parts = await Promise.all(CONFIG.ortWasmParts.map(async (u) => { const r = await fetch(u); if (!r.ok) throw new Error('runtime HTTP ' + r.status); return new Uint8Array(await r.arrayBuffer()); }));
    const all = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
    let o = 0; for (const p of parts) { all.set(p, o); o += p.length; }
    ort.env.wasm.wasmBinary = all.buffer;
  }
  const bytes = await fetchModel(key);
  status('Starting the AI model…');
  progress(0.93);
  await nextFrame();
  sessions[key] = await ort.InferenceSession.create(bytes, { executionProviders: [MODELS[key].ep], graphOptimizationLevel: 'all' });
  return sessions[key];
}

// Runs the model on the photo squeezed to 1024 x 1024; returns a 0..1 mask at that size.
async function runModel(key, session) {
  const m = MODELS[key], S = AI_S, n = S * S;
  const c = makeCanvas(S, S).getContext('2d', { willReadFrequently: true });
  c.imageSmoothingQuality = 'high';
  c.drawImage(imgCanvas, 0, 0, S, S);
  const d = c.getImageData(0, 0, S, S).data;
  const mean = m.norm === 'imagenet' ? [0.485, 0.456, 0.406] : [0.5, 0.5, 0.5];
  const std = m.norm === 'imagenet' ? [0.229, 0.224, 0.225] : [1, 1, 1];
  const once = async (flip) => {
    const inp = new Float32Array(3 * n);
    for (let y = 0; y < S; y++) for (let x = 0; x < S; x++) {
      const src = (y * S + (flip ? S - 1 - x : x)) * 4, i = y * S + x;
      for (let ch = 0; ch < 3; ch++) inp[i + ch * n] = (d[src + ch] / 255 - mean[ch]) / std[ch];
    }
    const res = await session.run({ [m.input]: new window.ort.Tensor('float32', inp, [1, 3, S, S]) }, [m.output]);
    const t = res[m.output];
    const raw = t.data;
    const out = new Float32Array(n);
    for (let y = 0; y < S; y++) for (let x = 0; x < S; x++) {
      const v = raw[y * S + (flip ? S - 1 - x : x)];
      out[y * S + x] = m.logits ? 1 / (1 + Math.exp(-v)) : v;
    }
    if (t.dispose) t.dispose();
    return out;
  };
  const a = await once(false);
  if (!m.mirror) return a;
  // second pass on the mirrored photo: each pass misses different thin parts (spoilers, skirts)
  status('Finding the subject (second pass)…');
  await nextFrame();
  const b = await once(true);
  for (let i = 0; i < n; i++) if (b[i] > a[i]) a[i] = b[i];   // keep what either pass is sure of
  return a;
}

let busy = false;
let lastModel = 'isnet';
const AI_S = 1024;
// Turn the model's 1024 x 1024 answer into the full-size mask, using the confidence setting.
function applyAi() {
  if (!aiRaw) return;
  const S = AI_S;
  const y = cleanMask(aiRaw, S, 1 - P.conf);
  for (let py = 0; py < H; py++) {
    let fy = (py + 0.5) * S / H - 0.5; fy = clamp(fy, 0, S - 1);
    const iy = Math.min(fy | 0, S - 2), ty = fy - iy;
    for (let px = 0; px < W; px++) {
      let fx = (px + 0.5) * S / W - 0.5; fx = clamp(fx, 0, S - 1);
      const ix = Math.min(fx | 0, S - 2), tx = fx - ix;
      const k = iy * S + ix;
      const v = (y[k] * (1 - tx) + y[k + 1] * tx) * (1 - ty) + (y[k + S] * (1 - tx) + y[k + S + 1] * tx) * ty;
      ai[py * W + px] = clamp(Math.round(v * 255), 0, 255);
    }
  }
}
async function findSubject() {
  if (!N || busy) return;
  busy = true; setBusy(true);
  const t0 = performance.now();
  try {
    progress(0);
    status('Loading the AI model…');
    let key = await pickModel();
    const attempt = async (k) => {
      // If the phone runs out of memory, Safari reloads the page and nothing below gets to run.
      // The marker survives the reload, so the next attempt uses the lighter model.
      if (k === 'birefnet') store.set(CRASH_KEY, '1');
      try {
        const session = await getSession(k);
        lastModel = k;
        status('Finding the subject…');
        progress(0.95);
        await nextFrame();
        return await runModel(k, session);
      } finally { if (k === 'birefnet') store.set(CRASH_KEY, null); }
    };
    try { aiRaw = await attempt(key); }
    catch (e) {
      if (key !== 'birefnet' || modelKey !== 'auto') throw e;
      // this device's graphics chip could not run BiRefNet: fall back to ISNet on the processor
      console.warn('BiRefNet failed, using ISNet', e);
      key = 'isnet';
      aiRaw = await attempt(key);
    }
    $('#pConf').disabled = false;
    pushUndo({ kind: 'ai', data: ai.slice() });
    applyAi();
    progress(0.99);
    status('Refining edges…');
    await nextFrame();
    refine(0, 0, W, H);
    draw();
    if (pendingCache) { const [k, b] = pendingCache; pendingCache = null; setTimeout(() => cachePut(k, b), 1500); }
    const secs = ((performance.now() - t0) / 1000).toFixed(1);
    const note = birefnetCrashed && lastModel === 'isnet' && modelKey === 'auto' ? ' (BiRefNet stopped the page last time on this device, so the lighter model was used. Choose BiRefNet under AI model to try it again.)' : '';
    status(`Subject found in ${secs} s with ${MODELS[lastModel].label}.${note} Zoom in to check the edges; use the brushes or pen for anything missed.`, 'ok');
  } catch (e) {
    console.error(e);
    status('The AI model could not run here (' + (e && e.message ? e.message : 'unknown error') + '). You can still cut out by hand: paint with Keep and Remove, and the edges will snap to the photo.', 'error');
  } finally { busy = false; setBusy(false); progress(null); }
}
// The model's grey "maybe" areas show up as ghostly haze in a cutout. Make each pixel a clear yes or no
// (the full-resolution edge refinement adds the soft edge back where the photo really has one),
// drop small floating specks and fill pinholes.
function cleanMask(src, S, thr) {
  const n = S * S;
  const lab = new Int32Array(n);
  const stack = new Int32Array(n);
  const sizes = [0];
  const label = (arr, want, t) => {
    lab.fill(0); sizes.length = 1;
    for (let i = 0; i < n; i++) {
      if (lab[i] || (arr[i] >= t) !== want) continue;
      const id = sizes.length; let sp = 0, cnt = 0;
      stack[sp++] = i; lab[i] = id;
      while (sp) {
        const k = stack[--sp]; cnt++;
        const x = k % S;
        const nb = [x > 0 ? k - 1 : -1, x < S - 1 ? k + 1 : -1, k - S, k + S];
        for (const j of nb) if (j >= 0 && j < n && !lab[j] && (arr[j] >= t) === want) { lab[j] = id; stack[sp++] = j; }
      }
      sizes.push(cnt);
    }
    let mx = 0; for (const v of sizes) if (v > mx) mx = v; return mx;
  };
  const out = new Float32Array(n);
  const biggest = label(src, true, thr);
  const minKeep = Math.max(120, biggest * 0.002);
  for (let i = 0; i < n; i++) out[i] = lab[i] && sizes[lab[i]] >= minKeep ? 1 : 0;
  // fill holes smaller than 0.05% of the image (gaps that are really part of the subject)
  label(out, false, 0.5);
  for (let i = 0; i < n; i++) if (lab[i] && sizes[lab[i]] < n * 0.0005) out[i] = 1;
  // light anti-aliasing so the upscaled outline has no stair-steps
  const sm = box(box(out, S, S, 1), S, S, 1);
  return sm;
}

function setBusy(b) { document.body.classList.toggle('busy', b); $('#aiBtn').disabled = b; }

/* ---------------- undo ---------------- */
const undoStack = [], redoStack = [];
function pushUndo(entry) { undoStack.push(entry); if (undoStack.length > 40) undoStack.shift(); redoStack.length = 0; updateUndo(); }
function snapshotRect(x0, y0, x1, y1) {
  const w = x1 - x0, h = y1 - y0;
  const s = new Int16Array(w * h), e = new Int16Array(w * h), d = new Uint8Array(w * h);
  for (let y = 0; y < h; y++) {
    const o = (y0 + y) * W + x0;
    s.set(snapE.subarray(o, o + w), y * w); e.set(exactE.subarray(o, o + w), y * w); d.set(detail.subarray(o, o + w), y * w);
  }
  return { kind: 'rect', x0, y0, x1, y1, s, e, d, hasDetail };
}
function swap(entry) {
  if (entry.kind === 'ai') {
    const cur = ai.slice(); ai.set(entry.data); entry.data = cur;
    refine(0, 0, W, H);
  } else {
    const { x0, y0, x1, y1 } = entry;
    const cur = snapshotRect(x0, y0, x1, y1);
    const w = x1 - x0, h = y1 - y0;
    for (let y = 0; y < h; y++) {
      const o = (y0 + y) * W + x0;
      snapE.set(entry.s.subarray(y * w, y * w + w), o); exactE.set(entry.e.subarray(y * w, y * w + w), o); detail.set(entry.d.subarray(y * w, y * w + w), o);
    }
    hasDetail = hasDetail || entry.hasDetail;
    Object.assign(entry, cur);
    const m = editMargin();
    refine(x0 - m, y0 - m, x1 + m, y1 + m);
  }
  draw();
}
function undo() { const e = undoStack.pop(); if (!e) return; swap(e); redoStack.push(e); updateUndo(); }
function redo() { const e = redoStack.pop(); if (!e) return; swap(e); undoStack.push(e); updateUndo(); }
function updateUndo() { $('#undoBtn').disabled = !undoStack.length; $('#redoBtn').disabled = !redoStack.length; }
function editMargin() { return bandPx() * 3 + 4; }

/* ---------------- applying brush strokes and pen shapes ---------------- */
// Rasterises a drawing callback into a coverage mask for the rect, then applies it.
function applyCoverage(x0, y0, x1, y1, paint, op, blurR) {
  x0 = clamp(Math.floor(x0), 0, W); y0 = clamp(Math.floor(y0), 0, H);
  x1 = clamp(Math.ceil(x1), 0, W); y1 = clamp(Math.ceil(y1), 0, H);
  const w = x1 - x0, h = y1 - y0;
  if (w <= 0 || h <= 0) return;
  const c = makeCanvas(w, h);
  const g = c.getContext('2d', { willReadFrequently: true });
  g.translate(-x0, -y0);
  g.fillStyle = g.strokeStyle = '#fff';
  paint(g);
  const d = g.getImageData(0, 0, w, h).data;
  let cov = new Float32Array(w * h);
  for (let i = 0; i < w * h; i++) cov[i] = d[i * 4 + 3] / 255;
  if (blurR >= 1) { for (let k = 0; k < 3; k++) cov = box(cov, w, h, Math.max(1, Math.round(blurR / 1.7))); }
  pushUndo(snapshotRect(x0, y0, x1, y1));
  const layer = op.layer === 'detail' ? detail : op.layer === 'exact' ? exactE : snapE;
  const target = op.keep ? 255 : -255;
  for (let y = 0; y < h; y++) {
    let i = (y0 + y) * W + x0, k = y * w;
    for (let x = 0; x < w; x++, i++, k++) {
      const cv = cov[k];
      if (cv <= 0.002) continue;
      if (op.layer === 'detail') { const v = Math.round(cv * 255); if (v > layer[i]) layer[i] = v; continue; }
      layer[i] = Math.round(layer[i] + (target - layer[i]) * cv);
      // a snapped edit replaces older exact edits underneath it, and vice versa
      if (op.layer === 'snap') exactE[i] = Math.round(exactE[i] * (1 - cv));
      else snapE[i] = Math.round(snapE[i] + ((op.keep ? 255 - ai[i] : -ai[i]) - snapE[i]) * cv);
    }
  }
  if (op.layer === 'detail') hasDetail = true;
  const m = editMargin();
  refine(x0 - m, y0 - m, x1 + m, y1 + m);
  draw();
}

function strokePath(g, pts) {
  g.beginPath();
  g.moveTo(pts[0].x, pts[0].y);
  if (pts.length === 1) { g.lineTo(pts[0].x + 0.01, pts[0].y); return; }
  for (let i = 1; i < pts.length - 1; i++) {
    const mx = (pts[i].x + pts[i + 1].x) / 2, my = (pts[i].y + pts[i + 1].y) / 2;
    g.quadraticCurveTo(pts[i].x, pts[i].y, mx, my);
  }
  const l = pts[pts.length - 1];
  g.lineTo(l.x, l.y);
}

function commitStroke(st) {
  if (!st.pts.length) return;
  const R = st.r;
  const core = R * (0.45 + 0.55 * brush.hardness);
  const blurR = (R - core) * 1.1;
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (const p of st.pts) { minX = Math.min(minX, p.x); minY = Math.min(minY, p.y); maxX = Math.max(maxX, p.x); maxY = Math.max(maxY, p.y); }
  const pad = R + blurR * 2 + 2;
  const layer = st.tool === 'detail' ? 'detail' : brush.snap ? 'snap' : 'exact';
  applyCoverage(minX - pad, minY - pad, maxX + pad, maxY + pad, (g) => {
    g.lineCap = 'round'; g.lineJoin = 'round'; g.lineWidth = core * 2;
    strokePath(g, st.pts); g.stroke();
  }, { layer, keep: st.tool !== 'remove' }, blurR);
}

/* ---------------- pen tool ---------------- */
const pen = { pts: [], closed: false, drag: -1 };
function penSegments(pts, closed) {
  const n = pts.length, segs = [];
  const P_ = (i) => pts[closed ? (i + n) % n : clamp(i, 0, n - 1)];
  const last = closed ? n : n - 1;
  for (let i = 0; i < last; i++) {
    const p0 = P_(i - 1), p1 = P_(i), p2 = P_(i + 1), p3 = P_(i + 2);
    const t = 1 / 6;
    const c1 = p1.corner ? { x: p1.x, y: p1.y } : { x: p1.x + (p2.x - p0.x) * t, y: p1.y + (p2.y - p0.y) * t };
    const c2 = p2.corner ? { x: p2.x, y: p2.y } : { x: p2.x - (p3.x - p1.x) * t, y: p2.y - (p3.y - p1.y) * t };
    segs.push([p1, c1, c2, p2]);
  }
  return segs;
}
function tracePen(g, pts, closed, tf) {
  tf = tf || ((p) => p);
  const segs = penSegments(pts, closed);
  g.beginPath();
  const a = tf(pts[0]); g.moveTo(a.x, a.y);
  for (const [, c1, c2, p2] of segs) { const A = tf(c1), B = tf(c2), C = tf(p2); g.bezierCurveTo(A.x, A.y, B.x, B.y, C.x, C.y); }
  if (closed) g.closePath();
}
function applyPen(keep) {
  if (pen.pts.length < 3) { status('Place at least three points around the area first.'); return; }
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (const s of penSegments(pen.pts, true)) for (const p of s) { minX = Math.min(minX, p.x); minY = Math.min(minY, p.y); maxX = Math.max(maxX, p.x); maxY = Math.max(maxY, p.y); }
  const pts = pen.pts.slice();
  applyCoverage(minX - 2, minY - 2, maxX + 2, maxY + 2, (g) => { tracePen(g, pts, true); g.fill(); }, { layer: $('#penSnap').checked ? 'snap' : 'exact', keep }, 0);
  pen.pts = []; pen.closed = false; updatePenUi(); draw();
  status(keep ? 'Shape added to the cutout.' : 'Shape removed from the cutout.', 'ok');
}
function updatePenUi() {
  const n = pen.pts.length;
  $('#penAdd').disabled = $('#penCut').disabled = n < 3;
  $('#penClear').disabled = n === 0;
  $('#penHint').textContent = n === 0 ? 'Tap around the edge to place points. The line curves smoothly through them.'
    : n < 3 ? 'Keep placing points around the edge.'
      : pen.closed ? 'Shape closed. Drag points to adjust, then add or remove it.'
        : 'Tap the first point to close, or add/remove now. Double-tap a point for a sharp corner.';
}

/* ---------------- view and drawing ---------------- */
function resizeStage() {
  const r = stage.getBoundingClientRect();
  dpr = Math.min(3, window.devicePixelRatio || 1);
  stage.width = Math.max(1, Math.round(r.width * dpr));
  stage.height = Math.max(1, Math.round(r.height * dpr));
  draw();
}
function fitView() {
  const r = stage.getBoundingClientRect();
  if (!W || !r.width) return;
  const pad = 24;
  view.s = Math.min((r.width - pad * 2) / W, (r.height - pad * 2) / H);
  view.x = (r.width - W * view.s) / 2; view.y = (r.height - H * view.s) / 2;
  updateZoomLabel(); draw();
}
function zoomAt(sx, sy, f) {
  const ns = clamp(view.s * f, 0.02, 40);
  view.x = sx - (sx - view.x) * ns / view.s; view.y = sy - (sy - view.y) * ns / view.s; view.s = ns;
  updateZoomLabel(); draw();
}
function updateZoomLabel() { $('#zoomLabel').textContent = Math.round(view.s * 100) + '%'; }
const toImg = (sx, sy) => ({ x: (sx - view.x) / view.s, y: (sy - view.y) / view.s });
const toScr = (p) => ({ x: p.x * view.s + view.x, y: p.y * view.s + view.y });

let checker = null;
function checkerPattern() {
  if (checker) return checker;
  const c = makeCanvas(16, 16), g = c.getContext('2d');
  const cs = getComputedStyle(document.documentElement);
  g.fillStyle = cs.getPropertyValue('--check-a').trim() || '#fff'; g.fillRect(0, 0, 16, 16);
  g.fillStyle = cs.getPropertyValue('--check-b').trim() || '#ddd'; g.fillRect(0, 0, 8, 8); g.fillRect(8, 8, 8, 8);
  checker = ctx.createPattern(c, 'repeat');
  return checker;
}

let raf = 0;
function draw() { if (!raf) raf = requestAnimationFrame(render); }
function render() {
  raf = 0;
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.clearRect(0, 0, stage.width, stage.height);
  if (!N) return;
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  const sx = view.x, sy = view.y, sw = W * view.s, sh = H * view.s;
  if (mode === 'result') {
    if (bg === 'checker') { ctx.fillStyle = checkerPattern(); ctx.fillRect(sx, sy, sw, sh); }
    else { ctx.fillStyle = bg === 'colour' ? bgColour : bg; ctx.fillRect(sx, sy, sw, sh); }
  }
  ctx.save();
  ctx.translate(view.x, view.y); ctx.scale(view.s, view.s);
  ctx.imageSmoothingEnabled = view.s < 3;
  ctx.imageSmoothingQuality = 'high';
  if (mode === 'result') ctx.drawImage(outCanvas, 0, 0);
  else { ctx.drawImage(imgCanvas, 0, 0); if (mode === 'overlay') ctx.drawImage(ovCanvas, 0, 0); }
  ctx.restore();
  // live stroke
  if (stroke && stroke.pts.length) {
    ctx.save();
    ctx.translate(view.x, view.y); ctx.scale(view.s, view.s);
    ctx.lineCap = 'round'; ctx.lineJoin = 'round'; ctx.lineWidth = stroke.r * 2;
    ctx.strokeStyle = stroke.tool === 'remove' ? 'rgba(255,40,90,.45)' : stroke.tool === 'detail' ? 'rgba(70,140,255,.45)' : 'rgba(30,200,140,.45)';
    strokePath(ctx, stroke.pts); ctx.stroke();
    ctx.restore();
  }
  // pen path
  if (tool === 'pen' && pen.pts.length) {
    ctx.save();
    ctx.lineWidth = 2; ctx.strokeStyle = '#fff';
    tracePen(ctx, pen.pts, pen.closed, toScr);
    if (pen.closed) { ctx.fillStyle = 'rgba(30,200,140,.18)'; ctx.fill(); }
    ctx.stroke();
    ctx.lineWidth = 1; ctx.setLineDash([4, 4]); ctx.strokeStyle = '#111'; ctx.stroke(); ctx.setLineDash([]);
    pen.pts.forEach((p, i) => {
      const s = toScr(p);
      ctx.beginPath();
      if (p.corner) ctx.rect(s.x - 5, s.y - 5, 10, 10); else ctx.arc(s.x, s.y, 5.5, 0, Math.PI * 2);
      ctx.fillStyle = i === 0 ? '#1ec88c' : '#fff'; ctx.fill();
      ctx.lineWidth = 1.5; ctx.strokeStyle = '#111'; ctx.stroke();
    });
    ctx.restore();
  }
  // brush cursor
  if (cursor && (tool === 'keep' || tool === 'remove' || tool === 'detail') && !pinch) {
    ctx.beginPath(); ctx.arc(cursor.x, cursor.y, brush.size / 2, 0, Math.PI * 2);
    ctx.lineWidth = 1.5; ctx.strokeStyle = 'rgba(0,0,0,.7)'; ctx.stroke();
    ctx.beginPath(); ctx.arc(cursor.x, cursor.y, brush.size / 2 - 1.5, 0, Math.PI * 2);
    ctx.strokeStyle = 'rgba(255,255,255,.9)'; ctx.stroke();
    if (stroke && stroke.stab) {
      ctx.beginPath(); ctx.arc(stroke.stab.x, stroke.stab.y, 3, 0, Math.PI * 2); ctx.fillStyle = '#fff'; ctx.fill();
      ctx.beginPath(); ctx.moveTo(stroke.stab.x, stroke.stab.y); ctx.lineTo(cursor.x, cursor.y); ctx.strokeStyle = 'rgba(255,255,255,.6)'; ctx.stroke();
    }
  }
}

/* ---------------- pointer input ---------------- */
const pointers = new Map();
let stroke = null, pinch = null, pan = null, cursor = null, spaceDown = false;
let lastTap = { t: 0, i: -1 };

function localPos(e) { const r = stage.getBoundingClientRect(); return { x: e.clientX - r.left, y: e.clientY - r.top }; }

stage.addEventListener('pointerdown', (e) => {
  if (!N) return;
  stage.setPointerCapture(e.pointerId);
  const pos = localPos(e);
  pointers.set(e.pointerId, pos);
  if (pointers.size === 2) {
    // second finger: switch to pinch, dropping a stroke that has barely started
    if (stroke) { if (stroke.pts.length > 12) commitStroke(stroke); stroke = null; }
    pen.drag = -1;
    const [a, b] = [...pointers.values()];
    pinch = { d: Math.hypot(a.x - b.x, a.y - b.y), cx: (a.x + b.x) / 2, cy: (a.y + b.y) / 2, view: { ...view } };
    return;
  }
  if (pointers.size > 2) return;
  if (tool === 'hand' || spaceDown || e.button === 1 || e.button === 2) { pan = { x: pos.x, y: pos.y, vx: view.x, vy: view.y }; stage.classList.add('panning'); return; }
  if (tool === 'pen') { penDown(pos); return; }
  stroke = { tool, r: brush.size / 2 / view.s, pts: [toImg(pos.x, pos.y)], stab: { ...pos } };
  cursor = pos;
  draw();
});

stage.addEventListener('pointermove', (e) => {
  const pos = localPos(e);
  if (e.pointerType === 'mouse' || e.pointerType === 'pen') cursor = pos;
  if (!pointers.has(e.pointerId)) { if (cursor) draw(); return; }
  pointers.set(e.pointerId, pos);
  if (pinch && pointers.size >= 2) {
    const [a, b] = [...pointers.values()];
    const d = Math.hypot(a.x - b.x, a.y - b.y), cx = (a.x + b.x) / 2, cy = (a.y + b.y) / 2;
    const ns = clamp(pinch.view.s * d / pinch.d, 0.02, 40);
    view.s = ns;
    view.x = cx - (pinch.cx - pinch.view.x) * ns / pinch.view.s;
    view.y = cy - (pinch.cy - pinch.view.y) * ns / pinch.view.s;
    updateZoomLabel(); draw(); return;
  }
  if (pan) { view.x = pan.vx + pos.x - pan.x; view.y = pan.vy + pos.y - pan.y; draw(); return; }
  if (tool === 'pen' && pen.drag >= 0) { const p = toImg(pos.x, pos.y); pen.pts[pen.drag].x = p.x; pen.pts[pen.drag].y = p.y; draw(); return; }
  if (stroke) {
    cursor = pos;
    const evs = e.getCoalescedEvents ? e.getCoalescedEvents() : [e];
    for (const ev of (evs.length ? evs : [e])) addStrokePoint(localPos(ev));
    draw();
  }
});

function addStrokePoint(pos) {
  // "lazy string" stabiliser: the brush only moves once the pointer pulls the string tight
  const L = brush.steady;
  const st = stroke.stab;
  const dx = pos.x - st.x, dy = pos.y - st.y, d = Math.hypot(dx, dy);
  if (d <= L) return;
  st.x += dx * (d - L) / d; st.y += dy * (d - L) / d;
  const p = toImg(st.x, st.y), last = stroke.pts[stroke.pts.length - 1];
  if (Math.hypot(p.x - last.x, p.y - last.y) * view.s >= 1.5) stroke.pts.push(p);
}

function endPointer(e) {
  if (!pointers.has(e.pointerId)) return;
  pointers.delete(e.pointerId);
  if (pinch) { if (pointers.size < 2) pinch = null; return; }
  if (pan) { pan = null; stage.classList.remove('panning'); return; }
  if (tool === 'pen') { pen.drag = -1; draw(); return; }
  if (stroke) {
    const st = stroke; stroke = null;
    if (e.type !== 'pointercancel') {
      const end = toImg(localPos(e).x, localPos(e).y), last = st.pts[st.pts.length - 1];
      if (Math.hypot(end.x - last.x, end.y - last.y) * view.s > 1.5) st.pts.push(end);
      commitStroke(st);
    }
    draw();
  }
}
stage.addEventListener('pointerup', endPointer);
stage.addEventListener('pointercancel', endPointer);
stage.addEventListener('pointerleave', (e) => { if (e.pointerType === 'mouse') { cursor = null; draw(); } });
stage.addEventListener('contextmenu', (e) => e.preventDefault());
stage.addEventListener('wheel', (e) => {
  e.preventDefault();
  const pos = localPos(e);
  const lines = e.deltaMode === 1 ? 40 : e.deltaMode === 2 ? 800 : 1;
  const dy = e.deltaY * lines, dx = e.deltaX * lines;
  const mouseWheel = e.deltaMode !== 0 || (dx === 0 && Math.abs(dy) >= 50 && Number.isInteger(dy));
  if (e.ctrlKey || e.metaKey) zoomAt(pos.x, pos.y, Math.exp(-dy * 0.01));      // trackpad pinch
  else if (mouseWheel) zoomAt(pos.x, pos.y, Math.exp(-dy * 0.0025));            // mouse wheel
  else { view.x -= dx; view.y -= dy; draw(); }                                  // two-finger scroll pans
}, { passive: false });

function penDown(pos) {
  const now = performance.now();
  let hit = -1;
  pen.pts.forEach((p, i) => { const s = toScr(p); if (Math.hypot(s.x - pos.x, s.y - pos.y) < 16 && hit < 0) hit = i; });
  if (hit >= 0) {
    if (lastTap.i === hit && now - lastTap.t < 350) {
      pen.pts[hit].corner = !pen.pts[hit].corner; lastTap = { t: 0, i: -1 }; draw(); return;
    }
    lastTap = { t: now, i: hit };
    if (hit === 0 && !pen.closed && pen.pts.length >= 3) { pen.closed = true; updatePenUi(); draw(); return; }
    pen.drag = hit; return;
  }
  if (pen.closed) return;
  const p = toImg(pos.x, pos.y);
  pen.pts.push({ x: p.x, y: p.y, corner: false });
  pen.drag = pen.pts.length - 1;
  lastTap = { t: now, i: pen.drag };
  updatePenUi(); draw();
}

/* ---------------- export ---------------- */
function alphaBounds() {
  let minX = W, minY = H, maxX = -1, maxY = -1;
  for (let y = 0; y < H; y++) {
    const o = y * W;
    for (let x = 0; x < W; x++) if (alpha[o + x] > 2) { if (x < minX) minX = x; if (x > maxX) maxX = x; if (y < minY) minY = y; if (y > maxY) maxY = y; }
  }
  return maxX < 0 ? null : { x: minX, y: minY, w: maxX - minX + 1, h: maxY - minY + 1 };
}
function exportCanvas() {
  let r = { x: 0, y: 0, w: W, h: H };
  if ($('#cropOpt').checked) {
    const b = alphaBounds();
    if (b) { const pad = Math.round(Math.max(b.w, b.h) * 0.03); r = { x: Math.max(0, b.x - pad), y: Math.max(0, b.y - pad), w: 0, h: 0 }; r.w = Math.min(W, b.x + b.w + pad) - r.x; r.h = Math.min(H, b.y + b.h + pad) - r.y; }
  }
  const c = makeCanvas(r.w, r.h), g = c.getContext('2d');
  if (bg !== 'checker') { g.fillStyle = bg === 'colour' ? bgColour : bg; g.fillRect(0, 0, r.w, r.h); }
  g.drawImage(outCanvas, r.x, r.y, r.w, r.h, 0, 0, r.w, r.h);
  return c;
}
const toBlob = (c) => new Promise((res) => c.toBlob(res, 'image/png'));

async function savePng() {
  if (!N) return;
  status('Preparing PNG…');
  await nextFrame();
  const blob = await toBlob(exportCanvas());
  const name = fileName + '-cutout.png';
  try {
    const dl = window.claude && window.claude.use ? await window.claude.use('downloads') : null;
    if (dl) {
      await dl.save({ filename: name, data: blob });
      status('Saved ' + name, 'ok'); return;
    }
  } catch (e) { if (e && e.code && e.code !== 'unavailable') { status('Save was cancelled.'); return; } }
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob); a.download = name;
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 4000);
  status('Saved ' + name, 'ok');
}
async function sharePng() {
  if (!N) return;
  const blob = await toBlob(exportCanvas());
  const file = new File([blob], fileName + '-cutout.png', { type: 'image/png' });
  try { await navigator.share({ files: [file] }); }
  catch (e) { if (e.name !== 'AbortError') status('Sharing is not available here. Use Save PNG instead.', 'error'); }
}

/* ---------------- UI wiring ---------------- */
function setTool(t) {
  tool = t;
  document.querySelectorAll('[data-tool]').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.tool === t)));
  $('#brushOpts').hidden = !(t === 'keep' || t === 'remove' || t === 'detail');
  $('#penOpts').hidden = t !== 'pen';
  $('#snapRow').hidden = t === 'detail';
  stage.dataset.tool = t;
  if (t === 'detail' && mode === 'original') setMode('overlay');
  draw();
}
function setMode(m) {
  mode = m;
  document.querySelectorAll('[data-mode]').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.mode === m)));
  draw();
}
function setBg(v) {
  bg = v;
  document.querySelectorAll('[data-bg]').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.bg === v)));
  if (mode !== 'result') setMode('result');
  draw();
}

document.querySelectorAll('[data-tool]').forEach((b) => b.addEventListener('click', () => setTool(b.dataset.tool)));
document.querySelectorAll('[data-mode]').forEach((b) => b.addEventListener('click', () => setMode(b.dataset.mode)));
document.querySelectorAll('[data-bg]').forEach((b) => b.addEventListener('click', () => setBg(b.dataset.bg)));
$('#bgPick').addEventListener('input', (e) => { bgColour = e.target.value; $('#bgSwatch').style.background = bgColour; setBg('colour'); });

function bindRange(id, obj, key, fmt, onChange) {
  const el = $('#' + id), out = $('#' + id + 'Val');
  const show = () => { out.textContent = fmt(obj[key]); };
  el.value = obj[key]; show();
  el.addEventListener('input', () => { obj[key] = parseFloat(el.value); show(); onChange && onChange(); });
}
const pct = (v) => Math.round(v * 100) + '%';
bindRange('size', brush, 'size', (v) => v + ' px', draw);
bindRange('hardness', brush, 'hardness', pct);
bindRange('steady', brush, 'steady', (v) => (v === 0 ? 'Off' : v + ''));
bindRange('pDetail', P, 'detail', (v) => v.toFixed(1) + '×', scheduleRefineAll);
bindRange('pSmooth', P, 'smooth', (v) => (v === 0 ? 'Off' : v.toFixed(1)), scheduleRefineAll);
bindRange('pHard', P, 'hard', pct, scheduleRefineAll);
bindRange('pShift', P, 'shift', (v) => (v > 0 ? '+' : '') + Math.round(v * 100), scheduleRefineAll);
bindRange('pDefringe', P, 'defringe', pct, scheduleRefineAll);
let confTimer = 0;
bindRange('pConf', P, 'conf', pct, () => {
  clearTimeout(confTimer);
  confTimer = setTimeout(() => { if (aiRaw) { applyAi(); refine(0, 0, W, H); draw(); } }, 120);
});
$('#snap').addEventListener('change', (e) => { brush.snap = e.target.checked; });
$('#resetEdges').addEventListener('click', () => {
  Object.assign(P, { detail: 0.6, smooth: 0, hard: 0.85, shift: 0, defringe: 0.3 });
  ['pDetail', 'pSmooth', 'pHard', 'pShift', 'pDefringe'].forEach((id) => { const el = $('#' + id); const k = { pDetail: 'detail', pSmooth: 'smooth', pHard: 'hard', pShift: 'shift', pDefringe: 'defringe' }[id]; el.value = P[k]; el.dispatchEvent(new Event('input')); });
});

$('#modelSel').value = modelKey;
$('#modelSel').addEventListener('change', (e) => { modelKey = e.target.value; });
$('#aiBtn').addEventListener('click', () => { if (isSample) status('This is the sample photo. Open your own photo to run the AI on it.'); else findSubject(); });
$('#openBtn').addEventListener('click', () => $('#fileIn').click());
$('#fileIn').addEventListener('change', (e) => { const f = e.target.files[0]; e.target.value = ''; if (f) openFile(f); });
$('#undoBtn').addEventListener('click', undo);
$('#redoBtn').addEventListener('click', redo);
$('#saveBtn').addEventListener('click', savePng);
if (navigator.canShare && navigator.canShare({ files: [new File([new Blob()], 'x.png', { type: 'image/png' })] })) {
  $('#shareBtn').hidden = false;
  $('#shareBtn').addEventListener('click', sharePng);
}
$('#fitBtn').addEventListener('click', fitView);
$('#zoomIn').addEventListener('click', () => { const r = stage.getBoundingClientRect(); zoomAt(r.width / 2, r.height / 2, 1.5); });
$('#zoomOut').addEventListener('click', () => { const r = stage.getBoundingClientRect(); zoomAt(r.width / 2, r.height / 2, 1 / 1.5); });
$('#penAdd').addEventListener('click', () => applyPen(true));
$('#penCut').addEventListener('click', () => applyPen(false));
$('#penClear').addEventListener('click', () => { pen.pts = []; pen.closed = false; updatePenUi(); draw(); });
$('#clearEdits').addEventListener('click', () => {
  if (!N) return;
  pushUndo(snapshotRect(0, 0, W, H));
  snapE.fill(0); exactE.fill(0); detail.fill(0); hasDetail = false;
  refine(0, 0, W, H); draw(); status('All brush and pen edits cleared. Undo brings them back.');
});

// drag and drop, paste
const dropZone = document.body;
dropZone.addEventListener('dragover', (e) => { e.preventDefault(); document.body.classList.add('dragging'); });
dropZone.addEventListener('dragleave', (e) => { if (e.target === document.body || !e.relatedTarget) document.body.classList.remove('dragging'); });
dropZone.addEventListener('drop', (e) => { e.preventDefault(); document.body.classList.remove('dragging'); const f = e.dataTransfer.files[0]; if (f) openFile(f); });
window.addEventListener('paste', (e) => { const it = [...(e.clipboardData?.items || [])].find((i) => i.type.startsWith('image/')); if (it) openFile(it.getAsFile()); });

window.addEventListener('keydown', (e) => {
  if (e.target.closest && e.target.closest('input, select, textarea')) return;
  const k = e.key.toLowerCase();
  if ((e.metaKey || e.ctrlKey) && k === 'z') { e.preventDefault(); e.shiftKey ? redo() : undo(); return; }
  if ((e.metaKey || e.ctrlKey) && k === 'y') { e.preventDefault(); redo(); return; }
  if (e.metaKey || e.ctrlKey || e.altKey) return;
  if (k === ' ') { spaceDown = true; stage.classList.add('space'); e.preventDefault(); }
  else if (k === 'b') setTool('keep');
  else if (k === 'e') setTool('remove');
  else if (k === 'd') setTool('detail');
  else if (k === 'p') setTool('pen');
  else if (k === 'h') setTool('hand');
  else if (k === 'o') setMode(mode === 'overlay' ? 'result' : 'overlay');
  else if (k === '0') fitView();
  else if (k === '[' || k === ']') { brush.size = clamp(Math.round(brush.size * (k === ']' ? 1.2 : 1 / 1.2)), 2, 300); $('#size').value = brush.size; $('#sizeVal').textContent = brush.size + ' px'; draw(); }
  else if (k === 'enter' && tool === 'pen') applyPen(true);
  else if (k === 'escape' && tool === 'pen') { pen.pts = []; pen.closed = false; updatePenUi(); draw(); }
});
window.addEventListener('keyup', (e) => { if (e.key === ' ') { spaceDown = false; stage.classList.remove('space'); } });

new ResizeObserver(() => { const had = stage.width; resizeStage(); if (had <= 1) fitView(); }).observe(stage);
matchMedia('(prefers-color-scheme: dark)').addEventListener?.('change', () => { checker = null; draw(); });
new MutationObserver(() => { checker = null; draw(); }).observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });

setTool('keep');
setMode('result');
setBg('checker');
updatePenUi();
resizeStage();
loadSample();

// exposed for testing
window.__cutout = { refine: () => refine(0, 0, W, H), state: () => ({ W, H, alpha, ai }), findSubject, openFile, applyCoverage, P };
