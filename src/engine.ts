import { createWorker, type Worker } from 'tesseract.js';

export type Region = {
  id: string;
  text: string;
  translated: string;
  x: number; y: number; w: number; h: number;
  confidence: number;
};

let worker: Worker | null = null;
let workerLang = '';

export async function detectText(
  file: File,
  lang: string,
  progress: (s: string) => void
): Promise<Region[]> {
  if (worker && workerLang !== lang) {
    await worker.terminate();
    worker = null;
  }
  if (!worker) {
    worker = await createWorker(lang, 1, {
      logger: m => {
        if (m.status) progress(m.status + (m.progress ? ' ' + Math.round(m.progress * 100) + '%' : ''));
      }
    });
    workerLang = lang;
  }
  // Sparse text mode is more suitable for manga panels than a single page paragraph.
  await worker.setParameters({ tessedit_pageseg_mode: '11' as any });
  const result = await worker.recognize(file);
  const lines = result.data.lines || [];
  const regions = lines
    .filter(line => line.text.trim() && line.confidence >= 18)
    .map((line, i) => ({
      id: String(i),
      text: line.text.trim(),
      translated: '',
      x: line.bbox.x0,
      y: line.bbox.y0,
      w: Math.max(1, line.bbox.x1 - line.bbox.x0),
      h: Math.max(1, line.bbox.y1 - line.bbox.y0),
      confidence: line.confidence
    }));
  // Remove near-identical overlapping OCR detections.
  return regions.filter((r, i) => !regions.slice(0, i).some(p => {
    const ix = Math.max(0, Math.min(r.x + r.w, p.x + p.w) - Math.max(r.x, p.x));
    const iy = Math.max(0, Math.min(r.y + r.h, p.y + p.h) - Math.max(r.y, p.y));
    return ix * iy > Math.min(r.w * r.h, p.w * p.h) * 0.72;
  }));
}

const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

async function googleTranslate(text: string, target: string): Promise<string> {
  const url = new URL('https://translate.googleapis.com/translate_a/single');
  url.search = new URLSearchParams({
    client: 'gtx', sl: 'auto', tl: target, dt: 't', q: text
  }).toString();
  const response = await fetch(url.toString());
  if (!response.ok) throw new Error('Google translation endpoint: ' + response.status);
  const data = await response.json();
  const translated = Array.isArray(data?.[0])
    ? data[0].map((part: any[]) => part?.[0] || '').join('')
    : '';
  if (!translated.trim()) throw new Error('Empty translation');
  return translated;
}

async function myMemory(text: string, target: string): Promise<string> {
  const params = new URLSearchParams({ q: text, langpair: 'autodetect|' + target });
  const response = await fetch('https://api.mymemory.translated.net/get?' + params);
  if (!response.ok) throw new Error('Fallback translation unavailable');
  const data = await response.json();
  if (data.responseStatus === 200 && data.responseData?.translatedText) {
    return data.responseData.translatedText;
  }
  throw new Error('Fallback translation unavailable');
}

export async function translateText(text: string, target: string): Promise<string> {
  const q = text.trim();
  if (!q) return '';
  try {
    return await googleTranslate(q, target);
  } catch {
    await sleep(350);
    return myMemory(q, target);
  }
}

declare global { interface Window { cv?: any; } }

let cvPromise: Promise<any> | null = null;
async function loadOpenCV(): Promise<any> {
  if (window.cv?.Mat) return window.cv;
  if (!cvPromise) {
    cvPromise = new Promise((resolve, reject) => {
      const existing = document.querySelector<HTMLScriptElement>('script[data-anitranslate-cv]');
      const script = existing || document.createElement('script');
      const timeout = window.setTimeout(() => reject(new Error('Image cleanup engine timed out. Try again or export without cleanup.')), 45000);
      const ready = () => {
        const cv = window.cv;
        if (cv?.Mat) { clearTimeout(timeout); resolve(cv); }
        else if (cv) cv.onRuntimeInitialized = () => { clearTimeout(timeout); resolve(cv); };
      };
      script.addEventListener('load', ready, { once: true });
      script.addEventListener('error', () => { clearTimeout(timeout); reject(new Error('Could not load image cleanup engine.')); }, { once: true });
      if (!existing) {
        script.src = 'https://docs.opencv.org/4.x/opencv.js';
        script.async = true;
        script.dataset.anitranslateCv = 'true';
        document.head.appendChild(script);
      } else ready();
    }).catch(error => { cvPromise = null; throw error; });
  }
  return cvPromise;
}

function fitText(ctx: CanvasRenderingContext2D, text: string, boxW: number, boxH: number) {
  const family = '"Noto Sans Bengali", "Noto Sans Devanagari", sans-serif';
  let size = Math.max(8, Math.min(boxH * 0.82, boxW * 0.62));
  const maxW = Math.max(8, boxW * 0.94);
  const maxH = Math.max(8, boxH * 0.94);
  const words = text.split(/\s+/);
  let lines: string[] = [];
  while (size >= 7) {
    ctx.font = '700 ' + size + 'px ' + family;
    lines = [];
    let line = '';
    for (const word of words) {
      const next = line ? line + ' ' + word : word;
      if (ctx.measureText(next).width > maxW && line) { lines.push(line); line = word; }
      else line = next;
    }
    if (line) lines.push(line);
    if (lines.length * size * 1.12 <= maxH && lines.every(l => ctx.measureText(l).width <= maxW)) break;
    size -= 1;
  }
  return { size: Math.max(7, size), lines };
}

export async function renderTranslatedPage(
  image: HTMLImageElement,
  regions: Region[],
  cleanup: boolean
): Promise<HTMLCanvasElement> {
  const canvas = document.createElement('canvas');
  const width = image.naturalWidth, height = image.naturalHeight;
  canvas.width = width; canvas.height = height;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('Canvas is unavailable');
  ctx.drawImage(image, 0, 0, width, height);
  const translated = regions.filter(r => r.translated.trim());
  if (!translated.length) return canvas;

  if (cleanup) {
    const cv = await loadOpenCV();
    const src = cv.imread(canvas);
    const mask = new cv.Mat.zeros(height, width, cv.CV_8UC1);
    const dst = new cv.Mat();
    translated.forEach(r => {
      const pad = Math.max(2, Math.round(Math.min(r.w, r.h) * 0.07));
      const x = Math.max(0, Math.floor(r.x - pad));
      const y = Math.max(0, Math.floor(r.y - pad));
      const w = Math.min(width - x, Math.ceil(r.w + pad * 2));
      const h = Math.min(height - y, Math.ceil(r.h + pad * 2));
      cv.rectangle(mask, new cv.Point(x, y), new cv.Point(x + w, y + h), new cv.Scalar(255), -1);
    });
    try {
      cv.inpaint(src, mask, dst, 3, cv.INPAINT_TELEA);
      cv.imshow(canvas, dst);
    } finally {
      src.delete(); mask.delete(); dst.delete();
    }
  }

  const draw = canvas.getContext('2d')!;
  translated.forEach(r => {
    const pad = Math.max(1, Math.round(Math.min(r.w, r.h) * 0.035));
    const boxW = Math.max(1, r.w - pad * 2);
    const boxH = Math.max(1, r.h - pad * 2);
    const { size, lines } = fitText(draw, r.translated, boxW, boxH);
    draw.save();
    draw.font = '700 ' + size + 'px "Noto Sans Bengali", "Noto Sans Devanagari", sans-serif';
    draw.textAlign = 'center';
    draw.textBaseline = 'middle';
    draw.fillStyle = '#111';
    draw.shadowColor = 'rgba(255,255,255,.35)';
    draw.shadowBlur = 1;
    const lineH = size * 1.08;
    const startY = r.y + r.h / 2 - ((lines.length - 1) * lineH) / 2;
    lines.forEach((line, i) => draw.fillText(line, r.x + r.w / 2, startY + i * lineH, boxW));
    draw.restore();
  });
  return canvas;
}
