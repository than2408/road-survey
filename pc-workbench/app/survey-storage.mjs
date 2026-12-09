// Storage-only compression: exported JSON and ZIP formats remain ordinary UTF-8 JSON.
// Preserve synchronous write/verification so the form never claims an uncommitted save.
export function createSurveyStorage(storage) {
  const prefix='road-lzw16-v1:';
  function encode(value) {
    const input=new TextEncoder().encode(value), codes=[]; let dict=new Map(), next=257, word='';
    for(const byte of input) {
      const char=String.fromCharCode(byte), combined=word+char;
      if(word==='' || dict.has(combined)) {word=combined;continue;}
      codes.push(word.length===1?word.charCodeAt(0):dict.get(word));
      if(next<65536)dict.set(combined,next++);else {codes.push(256);dict=new Map();next=257;}
      word=char;
    }
    if(word)codes.push(word.length===1?word.charCodeAt(0):dict.get(word));
    let binary='';
    for(let i=0;i<codes.length;i+=8192)binary+=String.fromCharCode(...codes.slice(i,i+8192).flatMap(n=>[n>>>8,n&255]));
    return prefix+btoa(binary);
  }
  function decode(value) {
    if(!value?.startsWith(prefix))return value;
    const binary=atob(value.slice(prefix.length));if(binary.length%2)throw Error('ข้อมูลสำรวจที่บีบอัดเสีย');
    let dict=[],next=257,previous='',chunks=[],length=0;
    for(let i=0;i<binary.length;i+=2) {
      const code=(binary.charCodeAt(i)<<8)|binary.charCodeAt(i+1);
      if(code===256){dict=[];next=257;previous='';continue;}
      const word=code<256?String.fromCharCode(code):dict[code] ?? (code===next && previous?previous+previous[0]:null);
      if(word===null || word===undefined)throw Error('ข้อมูลสำรวจที่บีบอัดเสีย');
      length+=word.length;if(length>64*1024*1024)throw Error('ข้อมูลสำรวจใหญ่เกินขนาดที่เปิดได้');
      chunks.push(word);
      if(previous && next<65536)dict[next++]=previous+word[0];
      previous=word;
    }
    const bytes=new Uint8Array(length);let pos=0;
    for(const chunk of chunks)for(let i=0;i<chunk.length;i++)bytes[pos++]=chunk.charCodeAt(i);
    return new TextDecoder('utf-8',{fatal:true}).decode(bytes);
  }
  return {
    get length(){return storage.length;},key:i=>storage.key(i),
    getItem:key=>decode(storage.getItem(key)),
    setItem(key,value) {
      value=String(value);
      if(/^(road_mobile_surveys_v1_|road_mobile_discoveries_v1_)/.test(key) && value.length>128*1024) {
        if(new TextEncoder().encode(value).length>64*1024*1024)throw Error('ข้อมูลสำรวจใหญ่เกิน 64 MiB กรุณาแยกชุดงาน');
        const compressed=encode(value);storage.setItem(key,compressed.length<value.length?compressed:value);
      } else storage.setItem(key,value);
    },
    removeItem:key=>storage.removeItem(key),clear:()=>storage.clear()
  };
}
