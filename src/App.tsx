import { useEffect, useRef, useState } from 'react';
import { detectText, translateText, renderTranslatedPage, type Region } from './engine';

type Page = { file: File; url: string; regions: Region[] };
const targets = [
  ['বাংলা', 'bn'], ['हिन्दी', 'hi'], ['English', 'en'], ['日本語', 'ja'],
  ['한국어', 'ko'], ['Español', 'es'], ['Français', 'fr'], ['العربية', 'ar']
];
const sources = [
  ['Auto detect', 'auto'], ['Japanese', 'jpn_vert'], ['English', 'eng'],
  ['Korean', 'kor'], ['Chinese', 'chi_sim'], ['Hindi', 'hin'], ['Bengali', 'ben']
];

export default function App() {
  const [mode, setMode] = useState<'home' | 'text' | 'manga'>('home');
  const [pages, setPages] = useState<Page[]>([]);
  const [index, setIndex] = useState(0);
  const [target, setTarget] = useState('bn');
  const [source, setSource] = useState('auto');
  const [status, setStatus] = useState('Choose a manga page to begin.');
  const [busy, setBusy] = useState(false);
  const [pct, setPct] = useState(0);
  const [cleanup, setCleanup] = useState(true);
  const [showOriginal, setShowOriginal] = useState(false);
  const [textInput, setTextInput] = useState('');
  const [textOutput, setTextOutput] = useState('');
  const [textBusy, setTextBusy] = useState(false);
  const [textError, setTextError] = useState('');
  const [imageReady, setImageReady] = useState(0);
  const img = useRef<HTMLImageElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const gallery = useRef<HTMLInputElement>(null);
  const camera = useRef<HTMLInputElement>(null);
  const page = pages[index];

  function add(files: FileList | null) {
    if (!files) return;
    const list = Array.from(files).filter(f => f.type.startsWith('image/'))
      .map(file => ({ file, url: URL.createObjectURL(file), regions: [] as Region[] }));
    if (!list.length) return;
    setPages(p => {
      const next = [...p, ...list];
      setIndex(p.length);
      return next;
    });
    setShowOriginal(false);
    setMode('manga');
    setStatus(list.length + ' manga page(s) added. Select Translate page.');
  }

  function patch(id: string, value: Partial<Region>) {
    setPages(p => p.map((x, i) => i === index
      ? { ...x, regions: x.regions.map(r => r.id === id ? { ...r, ...value } : r) } : x));
  }

  async function translateManga() {
    if (!page || busy) return;
    setBusy(true); setPct(0); setShowOriginal(false);
    try {
      setStatus('Loading manga OCR and detecting text…');
      const found = await detectText(page.file, source, setStatus);
      if (!found.length) {
        setPages(p => p.map((x, i) => i === index ? { ...x, regions: [] } : x));
        setStatus('No readable text found. Try a clearer page or choose its source language.');
        return;
      }
      setPages(p => p.map((x, i) => i === index ? { ...x, regions: found } : x));
      const completed: Region[] = [];
      for (let i = 0; i < found.length; i++) {
        setStatus('Translating manga text ' + (i + 1) + ' / ' + found.length + '…');
        const translated = await translateText(found[i].text, target, source, setStatus);
        completed.push({ ...found[i], translated });
        setPages(p => p.map((x, pi) => pi === index
          ? { ...x, regions: found.map(r => completed.find(done => done.id === r.id) || r) } : x));
        setPct(Math.round((i + 1) / found.length * 100));
      }
      setStatus('Translation finished. Review the page and edit any text if needed.');
    } catch (error) {
      setStatus((error instanceof Error ? error.message : String(error)) + ' You can retry.');
    } finally { setBusy(false); }
  }

  async function translatePlainText() {
    if (!textInput.trim() || textBusy) return;
    setTextBusy(true); setTextError(''); setTextOutput('');
    try {
      setTextOutput(await translateText(textInput, target, 'auto', message => setTextError(message)));
    } catch (error) {
      setTextError(error instanceof Error ? error.message : String(error));
    } finally { setTextBusy(false); }
  }

  useEffect(() => {
    let cancelled = false;
    async function draw() {
      if (!page || !img.current || !canvas.current) return;
      try {
        const rendered = showOriginal
          ? (() => { const c = document.createElement('canvas'); c.width = img.current!.naturalWidth; c.height = img.current!.naturalHeight; c.getContext('2d')?.drawImage(img.current!, 0, 0); return Promise.resolve(c); })()
          : renderTranslatedPage(img.current, page.regions, cleanup);
        const result = await rendered;
        if (!cancelled && canvas.current) {
          canvas.current.width = result.width;
          canvas.current.height = result.height;
          canvas.current.getContext('2d')?.drawImage(result, 0, 0);
        }
      } catch (error) {
        if (!cancelled) setStatus(error instanceof Error ? error.message : String(error));
      }
    }
    if (img.current?.complete && img.current.naturalWidth) void draw();
    return () => { cancelled = true; };
  }, [page?.url, page?.regions, showOriginal, cleanup, imageReady]);

  async function exportPng() {
    if (!page || !img.current) return;
    setBusy(true);
    try {
      const rendered = await renderTranslatedPage(img.current, page.regions, cleanup);
      const a = document.createElement('a');
      a.href = rendered.toDataURL('image/png');
      a.download = 'anitranslate-page-' + (index + 1) + '.png';
      a.click();
      setStatus('Translated page saved as PNG.');
    } catch (error) { setStatus(error instanceof Error ? error.message : String(error)); }
    finally { setBusy(false); }
  }

  return <div className="app">
    <header className="topbar">
      <button className="brand" onClick={() => setMode('home')} aria-label="AniTranslate home"><span className="brandmark">✦</span><span>AniTranslate</span></button>
      {mode !== 'home' && <button className="back-button" onClick={() => setMode('home')}>← Home</button>}
    </header>

    {mode === 'home' && <main className="home wrap">
      <div className="hero"><span className="eyebrow">TRANSLATE WITHOUT BARRIERS</span><h1>What do you want<br/><em>to translate?</em></h1><p>Translate text or manga pages into your language.</p></div>
      <div className="mode-grid">
        <button className="mode-card text-card" onClick={() => { setMode('text'); setTextError(''); }}>
          <span className="mode-icon">文</span><span className="mode-title">Text Translator</span><span className="mode-desc">Paste or type text and translate it instantly.</span><span className="mode-action">Open translator <b>→</b></span>
        </button>
        <button className="mode-card manga-card" onClick={() => { setMode('manga'); window.setTimeout(() => gallery.current?.click(), 0); }}>
          <span className="mode-icon">▤</span><span className="mode-title">Manga Translator</span><span className="mode-desc">Choose manga pages from Gallery or take a photo.</span><span className="mode-action">Choose manga <b>→</b></span>
        </button>
      </div>
      <p className="home-note">Local AI model · No API key · No daily translation quota</p>
    </main>}

    {mode === 'text' && <main className="wrap workspace">
      <div className="page-heading"><span className="eyebrow">TEXT TRANSLATOR</span><h1>Translate text</h1><p>On-device AI translation. The first use downloads the model; later translations use the cached model.</p></div>
      <section className="language-bar">
        <span className="language-pill">Auto detect</span><span className="swap">→</span>
        <label>Translate to<select value={target} onChange={e => setTarget(e.target.value)}>{targets.map(([n,v]) => <option key={v} value={v}>{n}</option>)}</select></label>
      </section>
      <section className="text-translate-grid">
        <div className="text-box"><div className="box-label">SOURCE TEXT</div><textarea value={textInput} onChange={e => setTextInput(e.target.value)} placeholder="Enter text to translate…" /><div className="box-footer"><span>{textInput.length} characters</span><button className="subtle" onClick={() => {setTextInput('');setTextOutput('');setTextError('');}}>Clear</button></div></div>
        <div className="text-box output-box"><div className="box-label">TRANSLATION · {targets.find(x => x[1] === target)?.[0]}</div><div className="translated-text">{textBusy ? 'Translating…' : textOutput || 'Your translation will appear here.'}</div><div className="box-footer"><span>{textOutput.length} characters</span><button className="subtle" disabled={!textOutput} onClick={() => navigator.clipboard?.writeText(textOutput)}>Copy</button></div></div>
      </section>
      {textError && <p className="error">{textError}</p>}
      <button className="primary translate-cta" disabled={!textInput.trim() || textBusy} onClick={translatePlainText}>{textBusy ? 'Translating…' : '✧ Translate text'}</button>
    </main>}

    {mode === 'manga' && <main className="wrap manga-workspace">
      <div className="manga-toolbar">
        <label>From<select value={source} onChange={e => setSource(e.target.value)}>{sources.map(([n,v]) => <option key={v} value={v}>{n}</option>)}</select></label>
        <label>To<select value={target} onChange={e => setTarget(e.target.value)}>{targets.map(([n,v]) => <option key={v} value={v}>{n}</option>)}</select></label>
        <button className="primary" disabled={!page || busy} onClick={translateManga}>{busy ? 'Translating…' : '✧ Translate page'}</button>
        <button disabled={!page || busy} onClick={() => gallery.current?.click()}>＋ Gallery</button>
        <button disabled={!page || busy} onClick={() => camera.current?.click()}>◎ Camera</button>
      </div>
      <input ref={gallery} className="hidden-input" type="file" accept="image/*" multiple onChange={e => add(e.target.files)} />
      <input ref={camera} className="hidden-input" type="file" accept="image/*" capture="environment" onChange={e => add(e.target.files)} />
      {!page ? <section className="empty-manga"><div className="empty-icon">▤</div><h2>Select manga pages</h2><p>Choose images from your gallery or use your camera.</p><div className="empty-actions"><button className="primary" onClick={() => gallery.current?.click()}>Choose from Gallery</button><button onClick={() => camera.current?.click()}>Open Camera</button></div></section> :
      <>
        <div className="page-strip">{pages.map((p,i)=><button key={p.url} className={i===index?'selected':''} onClick={()=>setIndex(i)}><img src={p.url} alt={'Manga page '+(i+1)}/><span>{i+1}</span></button>)}</div>
        <section className="reader-panel">
          <div className="reader-top"><span>PAGE {index+1} / {pages.length}</span><div><button onClick={()=>setShowOriginal(v=>!v)}>{showOriginal?'Show translated':'Original'}</button><button disabled={!page.regions.some(r=>r.translated)} onClick={exportPng}>↓ Save</button></div></div>
          <div className="manga-stage">
            <img ref={img} src={page.url} alt="" className="source-image" onLoad={()=>setImageReady(v=>v+1)}/>
            <canvas ref={canvas} aria-label="Translated manga page"/>
          </div>
          <div className="reader-bottom"><button disabled={index===0} onClick={()=>setIndex(index-1)}>← Previous</button><span>{busy?'Processing page…':status}</span><button disabled={index>=pages.length-1} onClick={()=>setIndex(index+1)}>Next →</button></div>
          {busy && <div className="progress"><i style={{width:pct+'%'}}/></div>}
        </section>
        <section className="editor-panel"><div className="editor-heading"><div><h3>Text editor</h3><p>Review OCR and correct translations if needed.</p></div><label className="cleanup-toggle"><input type="checkbox" checked={cleanup} onChange={e=>setCleanup(e.target.checked)}/> Remove original text</label></div>
          {page.regions.length ? page.regions.map(r=><article className="region" key={r.id}><small>OCR confidence {Math.round(r.confidence)}%</small><textarea aria-label="Original text" value={r.text} onChange={e=>patch(r.id,{text:e.target.value})}/><textarea aria-label="Translated text" placeholder="Translation" value={r.translated} onChange={e=>patch(r.id,{translated:e.target.value})}/></article>) : <p className="muted">Select Translate page to detect and translate manga text.</p>}
        </section>
      </>}
    </main>}
    <footer className="footer">AniTranslate <span>·</span> Text & Manga Translation</footer>
  </div>;
}
