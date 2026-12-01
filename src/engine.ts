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

const sleep=(ms:number)=>new Promise(resolve=>setTimeout(resolve,ms));
async function googleTranslate(text:string,target:string):Promise<string>{
  const url=new URL('https://translate.googleapis.com/translate_a/single');
  url.search=new URLSearchParams({client:'gtx',sl:'auto',tl:target,dt:'t',q:text}).toString();
  const response=await fetch(url.toString());
  if(!response.ok) throw new Error('Translation service returned '+response.status);
  const data=await response.json();
  const translated=Array.isArray(data?.[0])?data[0].map((part:any[])=>part?.[0]||'').join(''):'';
  if(!translated.trim()) throw new Error('No translated text returned');
  return translated;
}
async function myMemory(text:string,target:string):Promise<string>{
  const params=new URLSearchParams({q:text,langpair:'autodetect|'+target});
  const response=await fetch('https://api.mymemory.translated.net/get?'+params);
  if(!response.ok) throw new Error('Fallback translation unavailable');
  const data=await response.json();
  if(data.responseStatus===200&&data.responseData?.translatedText) return data.responseData.translatedText;
  throw new Error('Fallback translation unavailable');
}
export async function translateText(text:string,target:string):Promise<string>{
  const q=text.trim(); if(!q) return '';
  let lastError:unknown;
  // Public translation endpoints do not require a user API key. Retry transient
  // throttling/network failures, then fall back to MyMemory.
  for(let attempt=0;attempt<3;attempt++){
    try{
      if(attempt>0) await sleep(450*attempt);
      return await googleTranslate(q,target);
    }catch(error){lastError=error;}
  }
  try{return await myMemory(q,target);}
  catch(error){
    const reason=error instanceof Error?error.message:String(lastError||error);
    throw new Error('Free translation services are temporarily unavailable. Please try again shortly. '+reason);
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
