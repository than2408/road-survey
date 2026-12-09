// Embedded inside the mobile application's closure, so it also works offline.
export function mobilePhotoRuntime() {
  var tools = fieldBundleTools;
  var urls = [];
  var busy = false;
  var plan = null;
  var archiveLink = null;
  var archiveDriveBtn = null;
  var historyToken=0;
  var restorePromise=null;
  async function capacity(required=0){
    if(!navigator.storage || !navigator.storage.estimate)return null;
    try{var e=await navigator.storage.estimate();if(!Number.isFinite(e.quota)||!Number.isFinite(e.usage))return null;var free=Math.max(0,e.quota-e.usage);
      if(required && free<required+5*1048576)throw Error('พื้นที่เก็บเว็บเหลือประมาณ '+(free/1048576).toFixed(1)+' MB ไม่พอเก็บภาพนี้พร้อมพื้นที่เผื่อ กรุณาส่งออกและตรวจรับก่อนล้างข้อมูล');return free;
    }catch(e){if(e.message && e.message.indexOf('พื้นที่เก็บเว็บ')===0)throw e;return null;}
  }
  async function updateStorage(){
    var el=$('photo-storage-status');if(!el)return;
    try{var all=await catalog();var bytes=all.reduce(function(n,p){return n+(p.bytes||0);},0),free=await capacity();
      el.textContent='ภาพสะสม '+all.length+' ภาพ · ต้นฉบับประมาณ '+(bytes/1048576).toFixed(1)+' MB · '+(free===null?'เบราว์เซอร์ไม่แจ้งพื้นที่คงเหลือ':'พื้นที่เก็บเว็บเหลือประมาณ '+(free/1048576).toFixed(1)+' MB')+' · ดาวน์โหลด ZIP ต้องเผื่อพื้นที่ในเครื่องอีกไม่เกินประมาณ 72 MB ต่อชุด (เป็นคนละส่วนกับโควตาเว็บ)';
      el.className=free!==null && free<128*1048576?'warn-box':'muted';
    }catch(e){el.textContent='ตรวจพื้นที่เก็บภาพไม่ได้: '+e.message;}
  }
  async function savePlan(value){
    var db=await openPhotoDb();if(!db)throw Error('บันทึกแผนส่งออกไม่ได้');
    await new Promise(function(resolve,reject){var tx=db.transaction('exports','readwrite');var store=tx.objectStore('exports');store.put(Object.assign({},value,{id:value.sessionId}));store.put(Object.assign({},value,{id:'current'}));tx.oncomplete=resolve;tx.onerror=tx.onabort=function(){reject(tx.error || Error('บันทึกประวัติส่งออกไม่สำเร็จ'));};});
  }
  async function selectPlan(id){
    if(busy || localBackupBusy)throw Error('กรุณารอให้งานปัจจุบันเสร็จ');busy=true;
    try{var selected=await dbRequest('exports','readonly',function(s){return s.get(id);});if(!selected)throw Error('ไม่พบแผนส่งออก');if(archiveLink){URL.revokeObjectURL(archiveLink.href);archiveLink.remove();archiveLink=null;}await savePlan(selected);plan=selected;showPlan(true);}finally{busy=false;}
  }
  async function showHistory(){
    var box=$('photo-export-history');if(!box)return;var token=++historyToken;
    var db=await openPhotoDb();if(!db)return;
    var history=await new Promise(function(resolve,reject){var items=[];var tx=db.transaction('exports','readonly'),req=tx.objectStore('exports').openCursor();req.onsuccess=function(){var c=req.result;if(!c)return;var p=c.value;if(p.id!=='current' && String(p.id||'').indexOf('overlay:')!==0 && String(p.id||'').indexOf('pack:')!==0)items.push({id:p.id,date:p.createdAt,count:p.parts.length});c.continue();};tx.oncomplete=function(){resolve(items);};tx.onerror=tx.onabort=reject;});
    if(token!==historyToken)return;box.innerHTML='';
    history.sort(function(a,b){return String(b.date).localeCompare(String(a.date));});
    for(var item of history){var b=document.createElement('button');b.type='button';b.className='btn btn-sec btn-sm export-part-btn';var dtLbl=item.date;try{dtLbl=new Date(item.date).toLocaleString('th-TH');}catch(e){}b.textContent='ทำต่อรอบ '+dtLbl+' · '+item.count+' ชุด';b.onclick=(function(id){return function(){selectPlan(id).catch(function(e){alert(e.message);});};})(item.id);box.appendChild(b);}
  }
  function dbRequest(store, mode, work) {
    return openPhotoDb().then(function (db) {
      if (!db) throw Error('เปิดที่เก็บข้อมูลมือถือไม่ได้');
      return new Promise(function (resolve, reject) {
        var tx = db.transaction(store, mode), req = work(tx.objectStore(store)), result;
        if (req) req.onsuccess = function () { result = req.result; };
        tx.oncomplete = function () { resolve(result); };
        tx.onerror = tx.onabort = function () { reject(tx.error || Error('บันทึกข้อมูลไม่สำเร็จ พื้นที่อาจเต็ม')); };
      });
    });
  }
  async function original(id) {
    var entry = await dbRequest('originals', 'readonly', function (s) { return s.get(id); });
    if (entry && entry.blob) return entry.blob;
    var old = await dbRequest('photos', 'readonly', function (s) { return s.get(id); });
    if (!old || !old.dataUrl) throw Error('ไม่พบภาพต้นฉบับ: ' + id);
    return tools.fromDataUrl(old.dataUrl);
  }
  async function thumbnail(blob) {
    var url = URL.createObjectURL(blob);
    try {
      var image = await new Promise(function (resolve,reject) { var im = new Image(); im.onload = function () { resolve(im); }; im.onerror = function () { reject(Error('เปิดภาพไม่ได้')); }; im.src = url; });
      var ratio = Math.min(1, 480 / Math.max(image.naturalWidth,image.naturalHeight));
      var canvas = document.createElement('canvas'); canvas.width = Math.max(1,Math.round(image.naturalWidth*ratio)); canvas.height = Math.max(1,Math.round(image.naturalHeight*ratio));
      var ctx = canvas.getContext('2d');
      if (!ctx) throw Error('สร้างภาพย่อไม่สำเร็จ (หน่วยความจำเบราว์เซอร์ไม่พอ)');
      ctx.drawImage(image,0,0,canvas.width,canvas.height);
      var result = await new Promise(function (resolve) { canvas.toBlob(resolve,'image/jpeg',0.7); });
      canvas.width = canvas.height = 1;
      if (!result) throw Error('สร้างภาพย่อไม่สำเร็จ');
      return result;
    } finally { URL.revokeObjectURL(url); }
  }
  async function saveFiles(fileList) {
    // Snapshot live FileList synchronously BEFORE any await, because onchange clears input.value immediately.
    var files=Array.from(fileList || []);
    if (!files.length) return;
    if(restorePromise)await restorePromise;
    if(busy || localBackupBusy){alert('กรุณารอให้บันทึกภาพหรือเตรียมชุดส่งออกเสร็จก่อน');return;}
    if (!currentUnit) return;
    busy = true;
    if (currentUnit._isDiscovery && typeof ensureCurrentDiscoverySaved === 'function') ensureCurrentDiscoverySaved();
    var unit = Object.assign({},currentUnit), localPack = pack;
    var position=gpsPos ? Object.assign({},gpsPos) : null, pin=customPin ? Object.assign({},customPin) : null;
    var succeeded = 0;
    try {
      var db = await openPhotoDb(); if (!db) throw Error('เปิดที่เก็บภาพไม่ได้');
      var existing = await new Promise(function (resolve) { getUnitPhotos(unit.id,resolve); });
      var seq = existing.reduce(function (n,p) { return Math.max(n,p.seq || 0); },0);
      for (var file of files) {
        $('photo-status').textContent = 'กำลังเก็บต้นฉบับ ' + (succeeded+1) + '/' + files.length;
        var mime = await tools.imageType(file);
        await capacity(file.size+1048576);
        // Keep exactly the bytes provided by the camera/file picker.
        var blob = file.slice(0,file.size,mime);
        var originalHash=await tools.sha(blob);
        var preview = await thumbnail(blob);
        seq++;
        var name = unit.photoBase ? tools.component(unit.photoBase) : tools.component([unit.code || unit.id,unit.name || ''].filter(Boolean).join('_'));
        var suffix = mime === 'image/png' ? '.png' : mime === 'image/webp' ? '.webp' : '.jpg';
        var id = unit.id + '_' + Date.now() + '_' + Math.random().toString(36).slice(2) + '_' + seq;
        var fresh = position && Date.now()-Date.parse(position.at)<300000;
        var rec = { id:id, unitId:unit.id, geometryVersion:unit.gv, geometryHash:unit.gh || '', packId:(localPack && localPack.packId) || '',
          code:unit.code || '', name:unit.name || '', photoBase:unit.photoBase || '', branch:unit.br || (localPack && localPack.branch) || '', seq:seq,
          deviceId:typeof getDeviceId==='function'?getDeviceId():'',
          reviewer:(function(){try{return localStorage.getItem(REVIEWER_KEY)||'';}catch(e){return '';}})(),
          filename:name+'_'+String(seq).padStart(3,'0')+suffix, bytes:blob.size, mime:mime, originalSha256:originalHash, thumbnailBlob:preview,
          takenAt:new Date().toISOString(), gpsLat:fresh ? position.lat : null, gpsLng:fresh ? position.lng : null,
          gpsAccuracyM:fresh ? position.acc : null, locationSource:pin ? 'manual_pin' : fresh ? 'device_gps' : 'none', pinLat:pin ? pin.lat : null, pinLng:pin ? pin.lng : null };
        await new Promise(function (resolve,reject) {
          var tx = db.transaction(['photos','originals'],'readwrite');
          tx.objectStore('photos').add(rec); tx.objectStore('originals').add({ id:id,blob:blob });
          tx.oncomplete = resolve; tx.onerror = tx.onabort = function () { reject(tx.error || Error('พื้นที่เก็บภาพไม่พอ')); };
        });
        succeeded++;
      }
      if (navigator.storage && navigator.storage.persist) navigator.storage.persist().catch(function () {});
    } catch (e) { alert('บันทึกสำเร็จ '+succeeded+' ภาพ · หยุด: '+e.message+' · ภาพที่เหลือยังไม่ได้บันทึก'); }
    finally { busy = false; if(succeeded>0 && typeof scheduleGdriveJsonSync==='function')scheduleGdriveJsonSync(); refreshPhotoCounts();updateStorage(); if(currentUnit && currentUnit.id===unit.id){ if(currentUnit._isDiscovery && typeof refreshDiscoveryPhotoGrid==='function') refreshDiscoveryPhotoGrid(); else renderUnitPhotos(unit.id); } }
  }
  async function saveCapturedBlob(blob, opts) {
    if (!blob || !blob.size) throw Error('ไม่พบข้อมูลภาพที่แคป');
    if (restorePromise) await restorePromise;
    if (busy || localBackupBusy) throw Error('กรุณารอให้บันทึกภาพหรือเตรียมชุดส่งออกเสร็จก่อน');
    if (!currentUnit) throw Error('ยังไม่ได้เลือกหน่วยหรือแปลง');
    busy = true;
    if (currentUnit._isDiscovery && typeof ensureCurrentDiscoverySaved === 'function') ensureCurrentDiscoverySaved();
    var unit = Object.assign({}, currentUnit), localPack = pack;
    var position = gpsPos ? Object.assign({}, gpsPos) : null, pin = customPin ? Object.assign({}, customPin) : null;
    try {
      var db = await openPhotoDb(); if (!db) throw Error('เปิดที่เก็บภาพไม่ได้');
      var existing = await new Promise(function (resolve) { getUnitPhotos(unit.id, resolve); });
      var existingAerial = existing.filter(function (p) { return p.captureKind === 'aerial' || /_ภาพถ่ายทางอากาศ|_แคป/i.test(String(p.filename || '')); }).length;
      var mime = await tools.imageType(blob);
      await capacity(blob.size + 1048576);
      var cleanBlob = blob.slice(0, blob.size, mime);
      var originalHash = await tools.sha(cleanBlob);
      var preview = await thumbnail(cleanBlob);
      var baseName = unit.photoBase ? tools.component(unit.photoBase) : tools.component([unit.code || unit.id, unit.name || ''].filter(Boolean).join('_'));
      var suffixTag = (opts && opts.suffixTag) ? ('_' + tools.component(opts.suffixTag)) : '_ภาพถ่ายทางอากาศ';
      var suffix = mime === 'image/png' ? '.png' : mime === 'image/webp' ? '.webp' : '.jpg';
      var filename = baseName + suffixTag + (existingAerial > 0 ? ('_' + (existingAerial + 1)) : '') + suffix;
      var id = unit.id + '_' + Date.now() + '_' + Math.random().toString(36).slice(2) + '_aerial_' + (existingAerial + 1);
      var fresh = position && Date.now() - Date.parse(position.at) < 300000;
      var rec = {
        id: id, unitId: unit.id, geometryVersion: unit.gv, geometryHash: unit.gh || '', packId: (localPack && localPack.packId) || '',
        code: unit.code || '', name: unit.name || '', photoBase: unit.photoBase || '', branch: unit.br || (localPack && localPack.branch) || '',
        deviceId: typeof getDeviceId === 'function' ? getDeviceId() : '',
        reviewer: (function(){try{return localStorage.getItem(REVIEWER_KEY)||'';}catch(e){return '';}})(),
        seq: 0, captureKind: (opts && opts.captureKind) || 'aerial',
        filename: filename, bytes: cleanBlob.size, mime: mime, originalSha256: originalHash, thumbnailBlob: preview,
        takenAt: new Date().toISOString(), gpsLat: fresh ? position.lat : null, gpsLng: fresh ? position.lng : null,
        gpsAccuracyM: fresh ? position.acc : null, locationSource: pin ? 'manual_pin' : fresh ? 'device_gps' : 'none',
        pinLat: pin ? pin.lat : null, pinLng: pin ? pin.lng : null
      };
      await new Promise(function (resolve, reject) {
        var tx = db.transaction(['photos', 'originals'], 'readwrite');
        tx.objectStore('photos').add(rec); tx.objectStore('originals').add({ id: id, blob: cleanBlob });
        tx.oncomplete = resolve; tx.onerror = tx.onabort = function () { reject(tx.error || Error('พื้นที่เก็บภาพไม่พอ')); };
      });
      if (navigator.storage && navigator.storage.persist) navigator.storage.persist().catch(function () {});
      if(typeof scheduleGdriveJsonSync==='function')scheduleGdriveJsonSync();
      return rec;
    } finally {
      busy = false; refreshPhotoCounts(); updateStorage();
      if (currentUnit && currentUnit.id === unit.id) {
        if (currentUnit._isDiscovery && typeof refreshDiscoveryPhotoGrid === 'function') refreshDiscoveryPhotoGrid();
        else renderUnitPhotos(unit.id);
      }
    }
  }
  async function restorePhotoBlob(targetUnit, targetPack, blob, filename, metadata) {
    if (!targetUnit || !blob || !blob.size) return null;
    if (restorePromise) await restorePromise;
    var db = await openPhotoDb(); if (!db) throw Error('เปิดที่เก็บภาพไม่ได้');
    var mime = await tools.imageType(blob);
    var cleanBlob = blob.slice(0, blob.size, mime);
    var originalHash = await tools.sha(cleanBlob);
    if (metadata && metadata.originalSha256 && metadata.originalSha256 !== originalHash) throw Error('ภาพจากไฟล์สำรองไม่ตรง hash ต้นฉบับ');
    await capacity(cleanBlob.size + 1048576);
    var preview = await thumbnail(cleanBlob);
    var fname = String(filename || '').trim() || ((targetUnit.code || targetUnit.id) + '_restored.jpg');
    var id = targetUnit.id + '_' + Date.now() + '_' + Math.random().toString(36).slice(2) + '_rst';
    var rec = {
      id: id, unitId: targetUnit.id, geometryVersion: targetUnit.gv, geometryHash: targetUnit.gh || '',
      packId: (targetPack && targetPack.packId) || '',
      code: targetUnit.code || '', name: targetUnit.name || '', photoBase: targetUnit.photoBase || '',
      branch: targetUnit.br || (targetPack && targetPack.branch) || '',
      seq: 0, captureKind: /ภาพถ่ายทางอากาศ|_แคป/i.test(fname) ? 'aerial' : 'camera',
      filename: fname, bytes: cleanBlob.size, mime: mime, originalSha256: originalHash, thumbnailBlob: preview,
      takenAt: '', restoredAt: new Date().toISOString(), gpsLat: null, gpsLng: null, gpsAccuracyM: null,
      locationSource: 'restored', pinLat: null, pinLng: null
    };
    if(metadata) {
      if(metadata.geometryVersion != null && Number(metadata.geometryVersion)!==Number(targetUnit.gv)) throw Error('ภาพสำรองเป็นแนวเขตคนละรุ่น');
      if(metadata.geometryHash && metadata.geometryHash!==targetUnit.gh) throw Error('ภาพสำรองมี hash แนวเขตไม่ตรง');
      if(metadata.takenAt && Number.isFinite(Date.parse(metadata.takenAt))) rec.takenAt=metadata.takenAt;
      for(var field of ['gpsLat','gpsLng','gpsAccuracyM','pinLat','pinLng']) {
        if(metadata[field]!=null && metadata[field]!=='' && Number.isFinite(Number(metadata[field]))) rec[field]=Number(metadata[field]);
      }
      rec.locationSource=['device_gps','manual_pin','none'].indexOf(metadata.locationSource)>=0?metadata.locationSource:'restored';
      if(metadata.captureKind) rec.captureKind=metadata.captureKind;
      if(Number.isInteger(metadata.seq) && metadata.seq>=0) rec.seq=metadata.seq;
      if(metadata.replaceId) {
        var old=await dbRequest('photos','readonly',function(store){return store.get(metadata.replaceId);});
        if(!old || old.unitId!==targetUnit.id) throw Error('รายการภาพที่จะกู้คืนทับไม่ตรงหน่วย');
        rec.id=metadata.replaceId;
      }
    }
    await new Promise(function (resolve, reject) {
      var tx = db.transaction(['photos', 'originals'], 'readwrite');
      tx.objectStore('photos').put(rec); tx.objectStore('originals').put({ id: rec.id, blob: cleanBlob });
      tx.oncomplete = resolve; tx.onerror = tx.onabort = function () { reject(tx.error || Error('พื้นที่เก็บภาพไม่พอ')); };
    });
    if(typeof scheduleGdriveJsonSync==='function')scheduleGdriveJsonSync();
    return rec;
  }
  var renderToken = 0;
  function render(unitId) {
    updateStorage();
    var token = ++renderToken;
    urls.forEach(function (u) { URL.revokeObjectURL(u); }); urls = [];
    var grid = $('photo-grid'); grid.innerHTML = '';
    getUnitPhotos(unitId, async function (photos) {
      if (token !== renderToken) return;
      if(currentUnit && currentUnit.id===unitId){photoCountsByUnit[unitId]=photos.filter(function(ph){return photoMatchesUnit(ph,currentUnit);}).length;updateFormProgress(currentUnit);}
      $('photo-status').textContent = photos.length+' ภาพ · แสดงภาพย่อ แตะเพื่อดูต้นฉบับ · ภาพจากรุ่นเก่ายังคงคุณภาพเดิม';
      // DOM pagination avoids decoding thousands of thumbnails at once.
      var shown = 0;
      async function page() {
        var end = Math.min(photos.length,shown+24);
        for (; shown<end; shown++) {
          var ph = photos[shown];
          if (token !== renderToken) return;
          var thumb = ph.thumbnailBlob;
          if (!thumb) {
            try {
              var oldBlob=await original(ph.id);
              thumb = await thumbnail(oldBlob);
              ph.thumbnailBlob = thumb;
              // Legacy dataURL records must keep their original during migration.
              var db=await openPhotoDb();
              await new Promise(function(resolve,reject){var tx=db.transaction(['photos','originals'],'readwrite');tx.objectStore('originals').put({id:ph.id,blob:oldBlob});tx.objectStore('photos').put(ph);tx.oncomplete=resolve;tx.onerror=tx.onabort=function(){reject(Error('เก็บภาพย่อไม่สำเร็จ'));};});
            } catch (e) { /* keep an explicit missing-image card */ }
          }
          if (token !== renderToken) return;
          var card = document.createElement('div'); card.className='photo-card';
          var button=document.createElement('button'); button.type='button'; button.className='photo-thumb-btn';
          if (thumb) { var img=document.createElement('img'); img.src=URL.createObjectURL(thumb); urls.push(img.src); img.loading='lazy'; img.alt=ph.filename; button.appendChild(img); }
          else { button.textContent='เปิดภาพต้นฉบับ'; button.className='photo-thumb-btn photo-thumb-missing'; }
          button.onclick=(function (p, idx) { return async function () {
            if (typeof openPhotoLightbox === 'function') { openPhotoLightbox(photos, idx); return; }
            try { var b=await original(p.id); var u=URL.createObjectURL(b); var a=document.createElement('a'); a.href=u; a.target='_blank'; a.rel='noopener'; a.click(); setTimeout(function(){URL.revokeObjectURL(u);},60000); }
            catch(e) { alert(e.message); }
          }; })(ph, shown);
          var foot=document.createElement('div'); foot.className='photo-card-foot';
          var label=document.createElement('div'); label.textContent=ph.filename; label.className='photo-card-name';
          var acts=document.createElement('div'); acts.className='photo-card-acts';
          var download=document.createElement('button'); download.textContent='ดาวน์โหลด'; download.type='button';
          download.onclick=(function(p) { return async function () { try { var b=await original(p.id); var u=URL.createObjectURL(b); var a=document.createElement('a'); a.href=u; a.download=p.filename; a.click(); setTimeout(function(){URL.revokeObjectURL(u);},60000); } catch(e) { alert(e.message); } }; })(ph);
          var del=document.createElement('button'); del.textContent='ลบ'; del.type='button'; del.className='del-btn';
          del.onclick=(function(p,delBtn) { return async function () {
            if (busy || localBackupBusy || !confirm('ลบภาพ '+p.filename+' ใช่หรือไม่?')) return;
            delBtn.disabled=true;
            try {
              var db=await openPhotoDb(); var tx=db.transaction(['photos','originals'],'readwrite'); tx.objectStore('photos').delete(p.id); tx.objectStore('originals').delete(p.id);
              tx.oncomplete=function(){render(unitId);}; tx.onerror=tx.onabort=function(){delBtn.disabled=false;alert('ลบภาพไม่สำเร็จ');};
            } catch(e) { delBtn.disabled=false; alert('ลบภาพไม่สำเร็จ'); }
          }; })(ph,del);
          acts.appendChild(download); acts.appendChild(del); foot.appendChild(label); foot.appendChild(acts);
          card.appendChild(button); card.appendChild(foot); grid.appendChild(card);
        }
        if (shown<photos.length) { var more=document.createElement('button'); more.type='button'; more.className='btn btn-sec btn-sm btn-block photo-more-btn'; more.textContent='แสดงภาพถัดไป ('+(photos.length-shown)+' ภาพ)'; more.onclick=function(){more.remove();page();}; grid.appendChild(more); }
      }
      await page();
    });
  }
  async function catalog(unitId) {
    var db=await openPhotoDb(); if(!db) throw Error('อ่านที่เก็บภาพไม่ได้');
    return new Promise(function(resolve,reject){
      var list=[]; var tx=db.transaction('photos','readonly'); var store=tx.objectStore('photos');var req=unitId ? store.index('by_unit').openCursor(unitId) : store.openCursor();
      req.onsuccess=function(){var c=req.result;if(!c)return;var p=c.value;var meta=Object.assign({},p);delete meta.dataUrl;if(!unitId)delete meta.thumbnailBlob;
        meta.bytes=p.bytes || (p.dataUrl ? Math.floor(p.dataUrl.split(',')[1].length*3/4)-(p.dataUrl.endsWith('==')?2:p.dataUrl.endsWith('=')?1:0) : 0);list.push(meta);c.continue();};
      tx.oncomplete=function(){resolve(list);};tx.onerror=tx.onabort=function(){reject(Error('อ่านรายการภาพไม่ครบ'));};
    });
  }
  async function makePlan(payload) {
    if(restorePromise)await restorePromise;
    if(busy || localBackupBusy) throw Error('กรุณารอให้บันทึกภาพเสร็จก่อน');
    busy=true;
    try{
    var parts=[], rows=[], size=0, jsonSize=16384;
    function flush(){if(!rows.length)return;parts.push(Object.assign({},payload,{results:rows,count:rows.length}));rows=[];size=0;jsonSize=16384;}
    for(var row of payload.results){
      var photos=row.photos || [];
      if(photos.length){
        var base=row.photoBase ? tools.component(row.photoBase) : tools.component([row.code || row.unitId,row.name || ''].filter(Boolean).join('_'));
        tools.safePath('photos/'+base+'__000000000000/'+tools.component(base+'_001_000000000000.webp'));
      }
      var rowSize=new Blob([JSON.stringify(Object.assign({},row,{photos:[]}))]).size+4096;
      if(rowSize+16384>tools.MAX_JSON)throw Error('ข้อความของรายการ '+row.unitId+' ใหญ่เกิน 4 MiB กรุณาลดข้อความก่อนส่งออก');
      if(!photos.length){if(jsonSize+rowSize>tools.MAX_JSON || size+rowSize>tools.MAX_PART)flush();rows.push(Object.assign({},row));jsonSize+=rowSize;size+=rowSize;continue;}
      var copy=null;
      for(var ph of photos){
        if(!ph._photoId || !ph.bytes) throw Error('ข้อมูลภาพไม่ครบ กรุณาตรวจรูปของ '+row.unitId);
        var photoSize=new Blob([JSON.stringify(ph)]).size+4096;
        if(size+ph.bytes+1048576+rowSize>tools.MAX_PART || jsonSize+photoSize+(copy?0:rowSize)>tools.MAX_JSON || rows.reduce(function(n,r){return n+(r.photos || []).length;},0)>=1000){flush();copy=null;}
        if(!copy){copy=Object.assign({},row,{photos:[]});rows.push(copy);jsonSize+=rowSize;size+=rowSize;}
        copy.photos.push(ph);size+=ph.bytes+1048576;jsonSize+=photoSize;
      }
    }
    flush();
    var session=(crypto.randomUUID ? crypto.randomUUID() : Date.now()+'-'+Math.random().toString(36).slice(2));
    var nextPlan={id:'current',sessionId:session,createdAt:payload.exportedAt,province:payload.province||'',branch:payload.branch||'',exportedAt:payload.exportedAt||new Date().toISOString(),exportId:payload.exportId||'',sourceRevision:payload.sourceRevision||0,deviceId:payload.deviceId||'',parts:parts,requested:{},uploaded:{}};
    if(plan)await savePlan(plan);
    await savePlan(nextPlan);plan=nextPlan;showPlan(true);
    }finally{busy=false;}
  }
  function showPlan(scrollToPlan){
    var box=$('photo-export-parts');if(!box || !plan)return;box.hidden=false;box.innerHTML='';
    var title=document.createElement('p');title.textContent='ชุดส่งออก '+plan.parts.length+' ชุด · ดาวน์โหลดหรืออัปขึ้น Google Drive ให้ครบทุกชุด · การกดดาวน์โหลดไม่ได้ยืนยันว่าไฟล์บันทึกสำเร็จ ตรวจไฟล์ใน Downloads/Files ก่อนลบข้อมูลมือถือ';box.appendChild(title);
    if(typeof window!=='undefined' && typeof window.uploadExportZipToGdrive==='function'){
      var all=document.createElement('button');all.type='button';all.className='btn btn-sm export-part-btn';all.textContent='☁️ อัปทุกชุดขึ้น Google Drive';
      all.onclick=function(){uploadAllParts(all);};box.appendChild(all);
    }
    plan.parts.forEach(function(p,i){var b=document.createElement('button');b.type='button';b.className='btn btn-sec btn-sm export-part-btn';b.textContent='เตรียมชุด '+(i+1)+'/'+plan.parts.length+(plan.requested[i]?' (เคยกด/อัปแล้ว)':'');b.onclick=function(){downloadPart(i,b);};box.appendChild(b);});
    showHistory().catch(function(e){alert('อ่านประวัติส่งออกไม่ได้: '+e.message);});
    if (scrollToPlan && typeof box.scrollIntoView === 'function') box.scrollIntoView({block:'start',behavior:'smooth'});
  }
  async function buildPart(index){
    var payload=JSON.parse(JSON.stringify(plan.parts[index])), entries=[];
    payload.schemaVersion=3;payload.photoStorage='files';payload.bundle={id:plan.sessionId,part:index+1,total:plan.parts.length};var count=0;
    for(var row of payload.results){
      var base=row.photoBase ? tools.component(row.photoBase) : tools.component([row.code || row.unitId,row.name || ''].filter(Boolean).join('_'));
        var unitTag=(await tools.sha(new Blob([String(row.unitId)]))).slice(0,12);
      for(var ph of row.photos || []){
        var photoId=ph._photoId;
        var blob=await original(photoId);var mime=await tools.imageType(blob);var hash=await tools.sha(blob);
        if(ph.originalSha256 && hash!==ph.originalSha256)throw Error('ภาพในมือถือเสียหรือเปลี่ยนหลังบันทึก: '+ph.filename);
        var ext=mime==='image/png'?'.png':mime==='image/webp'?'.webp':'.jpg';
        var isAerial=ph.captureKind==='aerial' || /_ภาพถ่ายทางอากาศ|_แคป/i.test(String(ph.filename || ''));
        var name=isAerial
          ? tools.component(base+'_ภาพถ่ายทางอากาศ_'+hash.slice(0,12)+ext)
          : tools.component(base+'_'+String(ph.seq || count+1).padStart(3,'0')+'_'+hash.slice(0,12)+ext);
        var path=tools.safePath('photos/'+base+'__'+unitTag+'/'+name);
        ph.filename=name;ph.path=path;ph.sha256=hash;ph.bytes=blob.size;ph.mime=mime;delete ph._photoId;
        entries.push({path:path,blob:blob});count++;
        var meta=await dbRequest('photos','readonly',function(s){return s.get(photoId);});
        var thumb=meta && meta.thumbnailBlob || await thumbnail(blob);
        if(meta && !meta.thumbnailBlob){meta.thumbnailBlob=thumb;await dbRequest('photos','readwrite',function(s){return s.put(meta);});}
        ph.thumbnailPath=tools.safePath('previews/'+hash+'.jpg');ph.thumbnailSha256=await tools.sha(thumb);if(!entries.some(function(e){return e.path===ph.thumbnailPath;}))entries.push({path:ph.thumbnailPath,blob:thumb});
      }
    }
    payload.photoCount=count;
    var manifestBlob=new Blob([JSON.stringify(payload)],{type:'application/json'});
    if(manifestBlob.size>tools.MAX_JSON)throw Error('ข้อมูลชุดส่งออกใหญ่เกิน 4 MiB กรุณาเตรียมชุดส่งออกใหม่');
    entries.unshift({path:'survey.json',blob:manifestBlob});
    return tools.zip(entries);
  }
  function partFileName(i){
    var branch=tools.component(String(plan.branch||'branch'));
    var device=tools.component(String(plan.deviceId||'device')).slice(0,24);
    var exportId=tools.component(String(plan.exportId||plan.sessionId||'export')).slice(0,36);
    return 'field-results_'+branch+'_'+device+'_r'+String(plan.sourceRevision||0)+'_'+exportId+'_part'+String(i+1).padStart(3,'0')+'.zip';
  }
  function markPlanComplete(){
    try{
      if(!plan || !plan.parts || !plan.parts.every(function(_,i){return plan.requested[i];}))return;
      var p0=plan.parts[0]||{};
      var prov=plan.province||p0.province||'p', br=plan.branch||p0.branch||'b';
      localStorage.setItem('road_mobile_last_export_v1_'+prov+'_'+br,plan.exportedAt||plan.createdAt||new Date().toISOString());
    }catch(e){}
  }
  async function uploadAllParts(button){
    if(busy||localBackupBusy)return;
    busy=true;button.disabled=true;
    var total=plan.parts.length;
    try{
      for(var i=0;i<total;i++){
        if(plan.uploaded && plan.uploaded[i]){button.textContent='ข้ามชุดที่อัปแล้ว '+(i+1)+'/'+total;continue;}
        button.textContent='กำลังสร้างและอัปโหลดชุด '+(i+1)+'/'+total+'…';
        var blob=await buildPart(i);
        await window.uploadExportZipToGdrive(blob,partFileName(i),{quiet:true});
        plan.requested[i]=true;plan.uploaded=plan.uploaded||{};plan.uploaded[i]=true;
        await savePlan(plan);
        button.textContent='อัปขึ้น Drive แล้ว '+Object.keys(plan.uploaded||{}).length+'/'+total+' ชุด';
      }
      markPlanComplete();
      button.textContent='✓ อัปขึ้น Google Drive ครบ '+total+' ชุด';
      button.disabled=false;
    }catch(e){
      button.disabled=false;button.textContent='ลองอัปทุกชุดขึ้น Drive ใหม่';
      alert('อัป ZIP ขึ้น Google Drive ไม่สำเร็จ: '+e.message+' · ชุดที่อัปแล้วจะไม่ถูกอัปซ้ำเมื่อกดใหม่');
    }finally{busy=false;}
  }
  async function downloadPart(i,button){
    if(busy || localBackupBusy)return;busy=true;button.disabled=true;button.textContent='กำลังตรวจภาพและเตรียมชุด '+(i+1);
    try{
      if(archiveLink){URL.revokeObjectURL(archiveLink.href);archiveLink.remove();archiveLink=null;}
      if(archiveDriveBtn){archiveDriveBtn.remove();archiveDriveBtn=null;}
      var blob=await buildPart(i);var zipName=partFileName(i);var a=document.createElement('a');a.className='btn btn-amber btn-sm export-part-btn';a.href=URL.createObjectURL(blob);a.download=zipName;a.textContent='💾 บันทึก ZIP ชุด '+(i+1)+' ('+(blob.size/1048576).toFixed(1)+' MB)';
      archiveLink=a;
      // Separate explicit tap preserves the iOS download gesture after async work.
      var downloadPlan=plan;
      var markPartDone=function(){
        downloadPlan.requested[i]=true;
        savePlan(downloadPlan).catch(function(){alert('บันทึกสถานะไม่สำเร็จ ดาวน์โหลดซ้ำได้');});
        try {
          if (downloadPlan.parts && downloadPlan.parts.every(function(_,idx){return downloadPlan.requested[idx];})) {
            var p0 = downloadPlan.parts[0] || {};
            var prov = downloadPlan.province || p0.province || 'p';
            var br = downloadPlan.branch || p0.branch || 'b';
            var expKey = 'road_mobile_last_export_v1_' + prov + '_' + br;
            localStorage.setItem(expKey, downloadPlan.exportedAt || downloadPlan.createdAt || new Date().toISOString());
          }
        } catch (e) {}
      };
      a.onclick=markPartDone;
      button.after(a);
      if (typeof window !== 'undefined' && typeof window.uploadExportZipToGdrive === 'function') {
        var dbBtn = document.createElement('button');
        dbBtn.type = 'button';
        dbBtn.className = 'btn btn-sm export-part-btn';
        dbBtn.textContent = '☁️ ส่ง ZIP ชุด ' + (i + 1) + ' ขึ้น Google Drive';
        dbBtn.onclick = function () {
          dbBtn.disabled = true;
          dbBtn.textContent = '☁️ กำลังส่ง ZIP ขึ้น Google Drive…';
          window.uploadExportZipToGdrive(blob, zipName).then(function () {
            markPartDone();
            dbBtn.textContent = '✓ ส่ง ZIP ชุด ' + (i + 1) + ' ขึ้น Drive แล้ว';
            dbBtn.disabled = false;
          }).catch(function (err) {
            dbBtn.disabled = false;
            dbBtn.textContent = '☁️ ลองส่ง ZIP ชุด ' + (i + 1) + ' ขึ้น Drive ใหม่';
            alert('ส่ง ZIP ขึ้น Google Drive ไม่สำเร็จ: ' + (err && err.message ? err.message : err));
          });
        };
        archiveDriveBtn = dbBtn;
        button.after(dbBtn);
      }
      button.textContent='เตรียมชุด '+(i+1)+' อีกครั้ง';
      // Release this bounded archive when replaced, or after a reasonable download window.
      setTimeout(function(){URL.revokeObjectURL(a.href);a.remove();if(archiveLink===a)archiveLink=null;if(archiveDriveBtn){archiveDriveBtn.remove();archiveDriveBtn=null;}},300000);
    }catch(e){button.textContent='ลองเตรียมชุด '+(i+1)+' ใหม่';alert('ส่งออกไม่สำเร็จ: '+e.message+' · ภาพในมือถือยังอยู่');}
    finally{busy=false;button.disabled=false;}
  }
  function restore(){if(restorePromise)return restorePromise;busy=true;restorePromise=dbRequest('exports','readonly',function(s){return s.get('current');}).then(async function(p){if(p){plan=p;await savePlan(p);showPlan();}else await showHistory();await updateStorage();}).catch(function(e){alert('อ่านแผนส่งออกไม่ได้: '+e.message);}).finally(function(){busy=false;});return restorePromise;}
  return {saveFiles:saveFiles,saveCapturedBlob:saveCapturedBlob,restorePhotoBlob:restorePhotoBlob,render:render,catalog:catalog,makePlan:makePlan,selectPlan:selectPlan,preparePart:buildPart,restore:restore,thumbnail:thumbnail,original:original,isBusy:function(){return busy || localBackupBusy;},reset:function(){plan=null;historyToken++;renderToken++;var h=$('photo-export-history');if(h)h.innerHTML='';var status=$('photo-storage-status');if(status)status.textContent='';urls.forEach(function(u){URL.revokeObjectURL(u);});urls=[];if(archiveLink){URL.revokeObjectURL(archiveLink.href);archiveLink.remove();archiveLink=null;}if(archiveDriveBtn){archiveDriveBtn.remove();archiveDriveBtn=null;}var box=$('photo-export-parts');if(box){box.innerHTML='';box.hidden=true;}}};
}
