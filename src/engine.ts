import { createWorker, type Worker } from 'tesseract.js';

export type Region = { id:string; text:string; translated:string; x:number; y:number; w:number; h:number; confidence:number };
let worker: Worker | null = null;
let workerLang = '';

const OCR_LANGS: Record<string,string> = {
  auto: 'eng+jpn_vert+kor+chi_sim',
  eng: 'eng',
  jpn: 'jpn',
  jpn_vert: 'jpn_vert',
  kor: 'kor',
  chi_sim: 'chi_sim',
  hin: 'hin',
  ben: 'ben',
  tur: 'tur',
  spa: 'spa',
  fra: 'fra',
  deu: 'deu'
};

export async function detectText(file:File, lang:string, progress:(s:string)=>void):Promise<Region[]> {
  const model = OCR_LANGS[lang] || OCR_LANGS.auto;
  if (worker && workerLang !== model) { await worker.terminate(); worker=null; }
  if (!worker) {
    worker = await createWorker(model, 1, { logger:m => {
      if (m.status) progress('OCR: '+m.status+(m.progress ? ' '+Math.round(m.progress*100)+'%' : ''));
    }});
    workerLang=model;
  }
  await worker.setParameters({ tessedit_pageseg_mode: '11' as any });
  const result = await worker.recognize(file);
  const lines = result.data.lines || [];
  const imageWidth = (result.data as any).width || 1000;
  const imageHeight = (result.data as any).height || 1400;
  const minArea = Math.max(55, imageWidth * imageHeight * 0.00005);
  const regions = lines.filter(line => {
    const w=line.bbox.x1-line.bbox.x0, h=line.bbox.y1-line.bbox.y0;
    const text = line.text.trim();
    const letters = (text.match(/[\p{L}]/gu) || []).length;
    const usefulChars = (text.match(/[\p{L}\p{N}]/gu) || []).length;
    const alphaRatio = usefulChars ? letters / usefulChars : 0;
    // Drop tiny UI fragments, page numbers, punctuation and low-confidence OCR noise.
    return text.length >= 3 && letters >= 2 && alphaRatio >= 0.45 &&
      !/^\d+[.,:;!?-]*$/.test(text) && line.confidence >= 58 &&
      w >= 20 && h >= 11 && w*h >= minArea;
  }).map((line,i)=>({
    id:String(i), text:line.text.trim(), translated:'',
    x:line.bbox.x0, y:line.bbox.y0,
    w:Math.max(1,line.bbox.x1-line.bbox.x0),
    h:Math.max(1,line.bbox.y1-line.bbox.y0),
    confidence:line.confidence
  }));
  // De-duplicate heavily overlapping detections while retaining small manga lettering.
  return regions.filter((r,i)=>!regions.slice(0,i).some(p=>{
    const ix=Math.max(0,Math.min(r.x+r.w,p.x+p.w)-Math.max(r.x,p.x));
    const iy=Math.max(0,Math.min(r.y+r.h,p.y+p.h)-Math.max(r.y,p.y));
    return ix*iy > Math.min(r.w*r.h,p.w*p.h)*0.68;
  }));
}

const MODEL_ID = 'Xenova/nllb-200-distilled-600M';
type ModelProgress = (message:string)=>void;
let translatorPromise: Promise<any> | null = null;
const NLLB_CODES: Record<string,string> = {
  eng:'eng_Latn', en:'eng_Latn',
  jpn:'jpn_Jpan', jpn_vert:'jpn_Jpan', ja:'jpn_Jpan',
  kor:'kor_Hang', ko:'kor_Hang',
  chi_sim:'zho_Hans', zh:'zho_Hans',
  hin:'hin_Deva', hi:'hin_Deva',
  ben:'ben_Beng', bn:'ben_Beng',
  spa:'spa_Latn', es:'spa_Latn',
  fra:'fra_Latn', fr:'fra_Latn',
  arb:'arb_Arab', ar:'arb_Arab'
};
function detectSourceCode(text:string):string {
  if(/[\\u3040-\\u30ff\\u31f0-\\u31ff]/.test(text)) return 'jpn_Jpan';
  if(/[\\uac00-\\ud7af]/.test(text)) return 'kor_Hang';
  if(/[\\u4e00-\\u9fff]/.test(text)) return 'zho_Hans';
  if(/[\\u0900-\\u097f]/.test(text)) return 'hin_Deva';
  if(/[\\u0980-\\u09ff]/.test(text)) return 'ben_Beng';
  if(/[\\u0600-\\u06ff]/.test(text)) return 'arb_Arab';
  return 'eng_Latn';
}
async function getLocalTranslator(progress?:ModelProgress):Promise<any>{
  if(!translatorPromise){
    translatorPromise=(async()=>{
      progress?.('Downloading local translation model (first use only)…');
      const { pipeline, env } = await import('@huggingface/transformers');
      env.allowLocalModels=false;
      env.useBrowserCache=true;
      const device = typeof navigator!=='undefined' && 'gpu' in navigator ? 'webgpu' : 'wasm';
      return await pipeline('translation', MODEL_ID, {
        dtype:'q8',
        device,
        progress_callback:(event:any)=>{
          if(event?.status==='progress') progress?.('Downloading translation model… '+Math.round(event.progress||0)+'%');
          else if(event?.status) progress?.('Preparing local AI: '+event.status);
        }
      } as any);
    })().catch(error=>{translatorPromise=null;throw error;});
  }
  return translatorPromise;
}
export async function translateText(
  text:string,
  target:string,
  source='auto',
  progress?:ModelProgress
):Promise<string>{
  const q=text.trim(); if(!q) return '';
  const src=NLLB_CODES[source] || (source==='auto'?detectSourceCode(q):'eng_Latn');
  const tgt=NLLB_CODES[target] || 'ben_Beng';
  if(src===tgt) return q;
  try{
    progress?.('Loading local translation engine…');
    const translator=await getLocalTranslator(progress);
    progress?.('Translating on this device…');
    const output=await translator(q,{src_lang:src,tgt_lang:tgt});
    const result=Array.isArray(output)?output[0]?.translation_text:'';
    if(typeof result!=='string'||!result.trim()) throw new Error('The local model returned an empty translation.');
    return result.trim();
  }catch(error){
    const detail=error instanceof Error?error.message:String(error);
    throw new Error('Local AI could not translate this text. Check your internet connection for the first model download, then retry. '+detail);
  }
}

declare global { interface Window { cv?:any; } }
let cvPromise:Promise<any>|null=null;
async function loadOpenCV():Promise<any>{
  if(window.cv?.Mat)return window.cv;
  if(!cvPromise) cvPromise=new Promise((resolve,reject)=>{
    const existing=document.querySelector<HTMLScriptElement>('script[data-anitranslate-cv]');
    const script=existing||document.createElement('script');
    const timeout=window.setTimeout(()=>reject(new Error('Image cleanup engine timed out.')),45000);
    const ready=()=>{const cv=window.cv;if(cv?.Mat){clearTimeout(timeout);resolve(cv);}else if(cv)cv.onRuntimeInitialized=()=>{clearTimeout(timeout);resolve(cv);};};
    script.addEventListener('load',ready,{once:true});
    script.addEventListener('error',()=>{clearTimeout(timeout);reject(new Error('Could not load image cleanup engine.'));},{once:true});
    if(!existing){script.src='https://docs.opencv.org/4.x/opencv.js';script.async=true;script.dataset.anitranslateCv='true';document.head.appendChild(script);}else ready();
  }).catch(error=>{cvPromise=null;throw error;});
  return cvPromise;
}
function fitText(ctx:CanvasRenderingContext2D,text:string,boxW:number,boxH:number){
  const family='"Noto Sans Bengali","Noto Sans Devanagari",sans-serif';
  let size=Math.max(8,Math.min(boxH*.82,boxW*.62)); const maxW=Math.max(8,boxW*.94),maxH=Math.max(8,boxH*.94);
  const words=/\s/.test(text)?text.split(/\s+/):Array.from(text); let lines:string[]=[];
  while(size>=7){ctx.font='700 '+size+'px '+family;lines=[];let line='';
    for(const word of words){const next=line?line+' '+word:word;if(ctx.measureText(next).width>maxW&&line){lines.push(line);line=word;}else line=next;}
    if(line)lines.push(line);
    if(lines.length*size*1.12<=maxH&&lines.every(l=>ctx.measureText(l).width<=maxW))break;
    size-=1;
  }
  return {size:Math.max(7,size),lines};
}
export async function renderTranslatedPage(image:HTMLImageElement,regions:Region[],cleanup:boolean):Promise<HTMLCanvasElement>{
  const canvas=document.createElement('canvas');canvas.width=image.naturalWidth;canvas.height=image.naturalHeight;
  const ctx=canvas.getContext('2d');if(!ctx)throw new Error('Canvas is unavailable');ctx.drawImage(image,0,0);
  const translated=regions.filter(r=>r.translated.trim());if(!translated.length)return canvas;
  if(cleanup){
    const cv=await loadOpenCV();const src=cv.imread(canvas);const mask=new cv.Mat.zeros(canvas.height,canvas.width,cv.CV_8UC1);const dst=new cv.Mat();
    translated.forEach(r=>{const pad=Math.max(2,Math.round(Math.min(r.w,r.h)*.10));const x=Math.max(0,Math.floor(r.x-pad)),y=Math.max(0,Math.floor(r.y-pad));const w=Math.min(canvas.width-x,Math.ceil(r.w+pad*2)),h=Math.min(canvas.height-y,Math.ceil(r.h+pad*2));cv.rectangle(mask,new cv.Point(x,y),new cv.Point(x+w,y+h),new cv.Scalar(255),-1);});
    try{cv.inpaint(src,mask,dst,4,cv.INPAINT_TELEA);cv.imshow(canvas,dst);}finally{src.delete();mask.delete();dst.delete();}
  }
  const draw=canvas.getContext('2d')!;
  translated.forEach(r=>{
    const pad=Math.max(1,Math.round(Math.min(r.w,r.h)*.04)),boxW=Math.max(1,r.w-pad*2),boxH=Math.max(1,r.h-pad*2);
    const {size,lines}=fitText(draw,r.translated,boxW,boxH);
    draw.save();draw.font='700 '+size+'px "Noto Sans Bengali","Noto Sans Devanagari",sans-serif';
    draw.textAlign='center';draw.textBaseline='middle';draw.fillStyle='#171717';
    draw.strokeStyle='rgba(255,255,255,.65)';draw.lineWidth=Math.max(1,size*.045);
    const lineH=size*1.08,startY=r.y+r.h/2-((lines.length-1)*lineH)/2;
    lines.forEach((line,i)=>{draw.strokeText(line,r.x+r.w/2,startY+i*lineH,boxW);draw.fillText(line,r.x+r.w/2,startY+i*lineH,boxW);});
    draw.restore();
  });
  return canvas;
}
