import { useEffect, useRef, useState } from 'react';
import { detectText, translateText, renderTranslatedPage, type Region } from './engine';

type Page = { file: File; url: string; regions: Region[] };
const targets = [
  ['বাংলা', 'bn'], ['हिन्दी', 'hi'], ['English', 'en'], ['日本語', 'ja'],
  ['한국어', 'ko'], ['Español', 'es'], ['Français', 'fr'], ['العربية', 'ar']
];
const ocrLanguages = [
  ['Auto detect', 'auto'], ['English', 'eng'], ['Japanese (horizontal)', 'jpn'], ['Japanese (vertical manga)', 'jpn_vert'],
  ['Korean', 'kor'], ['Chinese simplified', 'chi_sim'], ['Turkish', 'tur'],
  ['Spanish', 'spa'], ['French', 'fra'], ['German', 'deu']
];

export default function App() {
  const [pages, setPages] = useState<Page[]>([]);
  const [index, setIndex] = useState(0);
  const [target, setTarget] = useState('bn');
  const [ocr, setOcr] = useState('auto');
  const [status, setStatus] = useState('Upload manga pages to start.');
  const [busy, setBusy] = useState(false);
  const [pct, setPct] = useState(0);
  const [show, setShow] = useState(true);
  const [cleanup, setCleanup] = useState(true);
  const [cleanupError, setCleanupError] = useState('');
  const [imageReady, setImageReady] = useState(0);
  const img = useRef<HTMLImageElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const page = pages[index];

  function add(files: FileList | null) {
    if (!files) return;
    const list = Array.from(files).filter(f => f.type.startsWith('image/'))
      .map(file => ({ file, url: URL.createObjectURL(file), regions: [] as Region[] }));
    setPages(p => [...p, ...list]);
    setStatus(list.length + ' page(s) added.');
  }

  function patch(id: string, value: Partial<Region>) {
    setPages(p => p.map((x, i) => i === index
      ? { ...x, regions: x.regions.map(r => r.id === id ? { ...r, ...value } : r) } : x));
  }

  async function scan() {
    if (!page) return;
    setBusy(true); setPct(0); setCleanupError('');
    try {
      setStatus('Loading OCR engine…');
      const regions = await detectText(page.file, ocr, setStatus);
      setPages(p => p.map((x, i) => i === index ? { ...x, regions } : x));
      setStatus(regions.length
        ? 'Detected ' + regions.length + ' text regions. Review OCR before translating.'
        : 'No text detected. Try another OCR language or a clearer image.');
    } catch (error) {
      setStatus(error instanceof Error ? error.message : String(error));
    } finally { setBusy(false); }
  }

  async function translate() {
    if (!page || !page.regions.length) return;
    setBusy(true); setPct(0);
    try {
      const snapshot = page.regions;
      for (let i = 0; i < snapshot.length; i++) {
        if (!snapshot[i].text.trim()) continue;
        setStatus('Translating text ' + (i + 1) + ' / ' + snapshot.length + '…');
        const value = await translateText(snapshot[i].text, target);
        setPages(p => p.map((x, pi) => pi === index
          ? { ...x, regions: x.regions.map(r => r.id === snapshot[i].id ? { ...r, translated: value } : r) } : x));
        setPct(Math.round(((i + 1) / snapshot.length) * 100));
      }
      setStatus('Translation finished. Check the text and image preview.');
    } catch (error) {
      setStatus((error instanceof Error ? error.message : String(error)) +
        ' You can retry; completed text is kept.');
    } finally { setBusy(false); }
  }

  async function translatePage() {
    if (!page) return;
    setBusy(true); setPct(0); setCleanupError('');
    try {
      setStatus('Detecting text and source language…');
      const found = await detectText(page.file, ocr, setStatus);
      if (!found.length) {
        setPages(p => p.map((x, i) => i === index ? { ...x, regions: [] } : x));
        setStatus('No text regions found. Try a clearer/cropped manga page or choose the source language manually.');
        return;
      }
      setPages(p => p.map((x, i) => i === index ? { ...x, regions: found } : x));
      const completed: Region[] = [];
      for (let i = 0; i < found.length; i++) {
        setStatus('Translating ' + (i + 1) + ' / ' + found.length + '…');
        const translated = await translateText(found[i].text, target);
        completed.push({ ...found[i], translated });
        setPages(p => p.map((x, pi) => pi === index ? { ...x, regions: found.map(r => completed.find(done => done.id === r.id) || r) } : x));
        setPct(Math.round((i + 1) / found.length * 100));
      }
      setStatus('Page translated. Check the image and edit any incorrect text on the right.');
    } catch (error) {
      setStatus((error instanceof Error ? error.message : String(error)) + ' You can retry; completed translations are kept.');
    } finally { setBusy(false); }
  }
  useEffect(() => {
    let cancelled = false;
    async function draw() {
      if (!page || !img.current || !canvas.current) return;
      if (!show) {
        const ctx = canvas.current.getContext('2d');
        canvas.current.width = img.current.naturalWidth;
        canvas.current.height = img.current.naturalHeight;
        ctx?.drawImage(img.current, 0, 0);
        return;
      }
      try {
        const rendered = await renderTranslatedPage(img.current, page.regions, cleanup);
        if (!cancelled && canvas.current) {
          canvas.current.width = rendered.width;
          canvas.current.height = rendered.height;
          canvas.current.getContext('2d')?.drawImage(rendered, 0, 0);
          setCleanupError('');
        }
      } catch (error) {
        if (!cancelled) {
          setCleanupError(error instanceof Error ? error.message : String(error));
          const ctx = canvas.current?.getContext('2d');
          if (ctx && img.current) {
            canvas.current!.width = img.current.naturalWidth;
            canvas.current!.height = img.current.naturalHeight;
            ctx.drawImage(img.current, 0, 0);
          }
        }
      }
    }
    if (img.current?.complete && img.current.naturalWidth) void draw();
    return () => { cancelled = true; };
  }, [page?.url, page?.regions, show, cleanup, imageReady]);

  async function exportPng() {
    if (!page || !img.current) return;
    setBusy(true);
    try {
      const rendered = await renderTranslatedPage(img.current, page.regions, cleanup);
      const a = document.createElement('a');
      a.href = rendered.toDataURL('image/png');
      a.download = 'anitranslate-' + (index + 1) + '.png';
      a.click();
      setStatus('Translated page exported as PNG.');
    } catch (error) {
      setStatus(error instanceof Error ? error.message : String(error));
    } finally { setBusy(false); }
  }

  return <div className="app">
    <header><div><h1>✦ AniTranslate</h1><small>Free manga image translator · No Gemini API</small></div>
      <label className="upload">＋ Add manga pages<input type="file" accept="image/*" multiple onChange={e => add(e.target.files)} /></label>
    </header>
    <main className="wrap">
      <section className="bar">
        <label>From language <select value={ocr} onChange={e => setOcr(e.target.value)}>{ocrLanguages.map(([name, value]) => <option key={value} value={value}>{name}</option>)}</select></label>
        <label>Translate to <select value={target} onChange={e => setTarget(e.target.value)}>{targets.map(([name, value]) => <option key={value} value={value}>{name}</option>)}</select></label>
        <button disabled={!page || busy} onClick={scan}>⌕ Detect text</button>
        <button className="primary" disabled={!page || busy} onClick={translatePage}>✧ Translate page</button>
        <button disabled={!page || !page.regions.some(r => r.translated) || busy} onClick={exportPng}>↓ Export image</button>
        <button onClick={() => setShow(v => !v)}>{show ? 'Original image' : 'Show translation'}</button>
        <label className="check"><input type="checkbox" checked={cleanup} onChange={e => setCleanup(e.target.checked)} /> Remove original text (inpainting)</label>
      </section>
      <div className="thumbs">{pages.map((p, i) => <button key={p.url} onClick={() => setIndex(i)}>
        <img className={i === index ? 'active' : ''} src={p.url} alt={'Page ' + (i + 1)} /><small>{i + 1}</small>
      </button>)}</div>
      <section className="layout">
        <div className="panel">
          <div className="stage">
            {page ? <>
              <img ref={img} src={page.url} alt="" className="source-image" onLoad={() => {
                if (canvas.current && img.current) {
                  canvas.current.width = img.current.naturalWidth;
                  canvas.current.height = img.current.naturalHeight;
                  canvas.current.getContext('2d')?.drawImage(img.current, 0, 0);
                  setImageReady(v => v + 1);
                }
              }} />
              <canvas ref={canvas} aria-label="Translated manga page preview" />
            </> : <div><h2>Upload manga pages</h2><p className="muted">Auto-detect source text, choose a target language, translate over the image.</p>
              <label className="upload">Choose images<input type="file" accept="image/*" multiple onChange={e => add(e.target.files)} /></label>
            </div>}
          </div>
          <div className="bar"><button disabled={index === 0} onClick={() => setIndex(index - 1)}>← Previous</button>
            <span>{pages.length ? index + 1 + ' / ' + pages.length : 'No pages'}</span>
            <button disabled={index >= pages.length - 1} onClick={() => setIndex(index + 1)}>Next →</button>
          </div>
          {cleanupError && <p className="warning">{cleanupError} The original page is preserved; try again or turn off cleanup.</p>}
        </div>
        <aside className="panel regions"><h3>OCR & translation editor</h3>
          {page?.regions.map(r => <article key={r.id}><small>OCR confidence {Math.round(r.confidence)}%</small>
            <textarea aria-label="Original text" value={r.text} onChange={e => patch(r.id, { text: e.target.value })} />
            <textarea aria-label="Translated text" placeholder="Translated text" value={r.translated} onChange={e => patch(r.id, { translated: e.target.value })} />
          </article>)}
          {page && !page.regions.length && <p className="muted">Tap Detect text or Translate page to scan this page.</p>}
        </aside>
      </section>
      <section className="panel status">{busy ? '⏳ ' : ''}{status}
        <div className="progress"><i style={{ width: pct + '%' }} /></div>
        <small>Auto source mode checks common manga scripts: English, Japanese, Korean and simplified Chinese. Public translation can be rate-limited. A full-screen reader screenshot may include UI text; crop to the manga page for best results.</small>
      </section>
    </main>
  </div>;
}
