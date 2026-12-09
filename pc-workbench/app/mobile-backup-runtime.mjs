// Shared pure ZIP format code is embedded in the offline mobile page as well as tested in Node.
export function createLocalBackupTools(tools) {
  const format = 'mobile-survey-backup-v2';
  const hashJson = value => tools.sha(new Blob([JSON.stringify(value)]));
  function validateData(data) {
    if (!data || !data.primaryPack || !Array.isArray(data.primaryPack.units) ||
        !data.surveys || typeof data.surveys !== 'object' || Array.isArray(data.surveys)) throw Error('ข้อมูลชุดสำรองไม่ครบ');
    const branch = data.primaryPack.branch;
    const units = new Map();
    for (const p of [data.primaryPack, data.companionPack].filter(Boolean)) {
      if (p.branch !== branch || !Array.isArray(p.units)) throw Error('สาขาในชุดสำรองไม่ตรงกัน');
      for (const u of p.units) {
        if (!u.id || units.has(u.id)) throw Error('รหัสหน่วยในชุดสำรองซ้ำหรือว่าง');
        units.set(u.id, u);
      }
    }
    for (const [id, row] of Object.entries(data.surveys)) {
      if (!row || typeof row !== 'object' || Array.isArray(row) || !units.has(id)) throw Error('ผลสำรวจไม่ตรงชุดงาน: ' + id);
    }
    const discoveryIds = new Set();
    if (data.discoveries != null) {
      if (typeof data.discoveries !== 'object' || Array.isArray(data.discoveries)) throw Error('ข้อมูลรายการพบใหม่ในชุดสำรองไม่ถูกต้อง');
      for (const [id, row] of Object.entries(data.discoveries)) {
        if (!id || !row || typeof row !== 'object' || Array.isArray(row)) throw Error('รายการพบใหม่ในชุดสำรองไม่ถูกต้อง: ' + id);
        discoveryIds.add(id);
      }
    }
    return { branch, units, discoveryIds };
  }
  async function plan(data, photos, options = {}) {
    validateData(data);
    const snapshot = JSON.parse(JSON.stringify(data));
    const dataHash = await hashJson(snapshot);
    const overhead = new Blob([JSON.stringify(snapshot)]).size + 256 * 1024;
    if (overhead > tools.MAX_PHOTO) throw Error('ข้อมูลชุดงานใหญ่เกินขนาดสำรองที่รองรับ');
    const limit = Math.min(options.partBytes || tools.MAX_PART, tools.MAX_PART);
    const parts = [[]]; let bytes = overhead; const ids = new Set();
    for (const photo of photos) {
      if (!photo.id || ids.has(photo.id) || !Number.isInteger(photo.bytes) || photo.bytes < 1 || photo.bytes > tools.MAX_PHOTO) throw Error('ข้อมูลภาพไม่ครบหรือซ้ำ: ' + photo.filename);
      ids.add(photo.id);
      if (bytes + photo.bytes + 4096 > limit || parts.at(-1).length >= 1000) {
        if (!parts.at(-1).length) throw Error('ชุดงานกับภาพหนึ่งภาพใหญ่เกินขนาด ZIP ที่รองรับ');
        parts.push([]); bytes = overhead;
      }
      if (bytes + photo.bytes + 4096 > limit) throw Error('ภาพใหญ่เกินขนาด ZIP ที่รองรับ');
      const metadata = Object.assign({}, photo); delete metadata.thumbnailBlob; delete metadata.dataUrl;
      parts.at(-1).push(metadata); bytes += photo.bytes + 4096;
    }
    const bytesId = crypto.getRandomValues(new Uint8Array(16));
    bytesId[6] = (bytesId[6] & 15) | 64;
    bytesId[8] = (bytesId[8] & 63) | 128;
    const hex = [...bytesId].map(byte => byte.toString(16).padStart(2, '0')).join('');
    const id = [hex.slice(0, 8), hex.slice(8, 12), hex.slice(12, 16), hex.slice(16, 20), hex.slice(20)].join('-');
    return { id, data:snapshot, dataHash, parts, photoCount:photos.length };
  }
  async function build(plan, index, original) {
    if (!plan.parts[index]) throw Error('ไม่พบ ZIP ชุดที่เลือก');
    const entries = [], photos = [];
    for (const photo of plan.parts[index]) {
      const blob = await original(photo.id), mime = await tools.imageType(blob), sha256 = await tools.sha(blob);
      if (blob.size !== photo.bytes || (photo.originalSha256 && photo.originalSha256 !== sha256)) throw Error('ภาพต้นฉบับขาดหรือเปลี่ยนไป: ' + photo.filename);
      const ext = mime === 'image/png' ? '.png' : mime === 'image/webp' ? '.webp' : '.jpg';
      const path = 'photos/' + String(photos.length + 1).padStart(4,'0') + '_' + sha256.slice(0,16) + ext;
      photos.push(Object.assign({}, photo, {path, sha256, originalSha256:sha256, mime}));
      entries.push({path, blob});
    }
    const manifest = {format, schemaVersion:2, backupId:plan.id, part:index+1, total:plan.parts.length,
      totalPhotoCount:plan.photoCount, photoCount:photos.length, dataHash:plan.dataHash, data:plan.data, photos};
    entries.unshift({path:'survey.json', blob:new Blob([JSON.stringify(manifest)],{type:'application/json'})});
    return tools.zip(entries);
  }
  async function inspect(files, progress=()=>{}, options={}) {
    if (!files.length) throw Error('กรุณาเลือก ZIP สำรองให้ครบทุกชุด');
    const parts = new Set(), photoIds = new Set(), photos = []; let first, photoCount=0;
    for (const file of files) {
      const entries = await tools.unzip(file);
      const manifest = JSON.parse(await (await entries.get('survey.json').verify()).text());
      if (manifest.format !== format || manifest.schemaVersion !== 2 || !Array.isArray(manifest.photos) ||
          !/^[a-f0-9-]{36}$/i.test(manifest.backupId || '') || !Number.isInteger(manifest.total) || manifest.total < 1 || manifest.total > 10000 ||
          !Number.isInteger(manifest.part) || manifest.part < 1 || manifest.part > manifest.total ||
          !Number.isInteger(manifest.totalPhotoCount) || manifest.totalPhotoCount < 0 || manifest.photoCount !== manifest.photos.length) throw Error('รูปแบบ ZIP สำรองไม่ถูกต้อง');
      const {branch,units,discoveryIds} = validateData(manifest.data);
      if (await hashJson(manifest.data) !== manifest.dataHash) throw Error('ข้อมูล JSON ใน ZIP เสีย');
      if (!first) first = manifest;
      if (manifest.backupId !== first.backupId || manifest.total !== first.total || manifest.dataHash !== first.dataHash || manifest.totalPhotoCount !== first.totalPhotoCount) throw Error('เลือก ZIP คนละรอบสำรองปนกัน');
      if (parts.has(manifest.part)) throw Error('เลือก ZIP ชุดเดียวกันซ้ำ');
      parts.add(manifest.part); const used = new Set(['survey.json']);
      for (const photo of manifest.photos) {
        if (!photo || typeof photo.id !== 'string' || photoIds.has(photo.id) || (!units.has(photo.unitId) && !discoveryIds.has(photo.unitId)) ||
            (photo.branch && photo.branch !== branch) || typeof photo.filename !== 'string' || !photo.filename ||
            !Number.isInteger(photo.bytes) || photo.bytes < 1 || !/^photos\//.test(photo.path || '') ||
            !/^[a-f0-9]{64}$/.test(photo.sha256 || '') || photo.originalSha256 !== photo.sha256 ||
            !['image/jpeg','image/png','image/webp'].includes(photo.mime)) throw Error('บัญชีภาพใน ZIP ไม่ถูกต้อง');
        tools.safePath(photo.path);
        if (used.has(photo.path)) throw Error('พาธภาพซ้ำใน ZIP');
        const entry = entries.get(photo.path);
        if (!entry || entry.blob.size !== photo.bytes) throw Error('ภาพขาดหรือขนาดผิด: ' + photo.filename);
        const blob = await entry.verify();
        if (await tools.imageType(blob) !== photo.mime || await tools.sha(blob) !== photo.sha256) throw Error('ภาพเสียหรือ hash ไม่ตรง: ' + photo.filename);
        used.add(photo.path); photoIds.add(photo.id); photoCount++;
        if (!options.verifyOnly) photos.push({metadata:photo,blob:blob.slice(0,blob.size,photo.mime)});
        progress(photoCount, first.totalPhotoCount);
      }
      if (entries.size !== used.size) throw Error('ZIP มีไฟล์นอกบัญชีสำรอง');
    }
    if (parts.size !== first.total) throw Error('ZIP ยังไม่ครบ: เลือกมา ' + parts.size + '/' + first.total + ' ชุด กรุณาเลือกให้ครบพร้อมกัน');
    if (photoCount !== first.totalPhotoCount) throw Error('จำนวนภาพไม่ครบตามบัญชีสำรอง');
    return {data:first.data, photos, photoCount, backupId:first.backupId, dataHash:first.dataHash, total:first.total};
  }
  return {plan, build, inspect};
}

// Runs in the mobile application's closure. The final download/share always has its own user tap.
export function mobileBackupRuntime(tools) {
  var plan=null, activeUrl=null, requested={}, links=[];
  var restoreMarker='road_mobile_restore_pending_v2', restoreRecord='restore:pending-v2';
  function status(text) { var el=$('local-backup-status');if(el)el.textContent=text; }
  function release() { links.forEach(function(u){URL.revokeObjectURL(u);});links=[];activeUrl=null; }
  function onRestoreStore(db, mode, action) {
    return new Promise(function(resolve,reject) {
      var tx=db.transaction('exports',mode), req=action(tx.objectStore('exports'));
      tx.oncomplete=function(){resolve(req.result);};
      tx.onabort=tx.onerror=function(){reject(tx.error || Error('เปิดบันทึกกู้คืนค้างไม่สำเร็จ'));};
    });
  }
  async function finishPendingRestore(db) {
    var pending=await onRestoreStore(db,'readonly',function(store){return store.get(restoreRecord);});
    if(pending) {
      // Free keys being removed before writing the new values on low-quota devices.
      Object.keys(pending.values).forEach(function(key){if(pending.values[key]===null)localStorage.removeItem(key);});
      Object.keys(pending.values).forEach(function(key){if(pending.values[key]!==null)localStorage.setItem(key,pending.values[key]);});
      await onRestoreStore(db,'readwrite',function(store){return store.delete(restoreRecord);});
    }
    localStorage.removeItem(restoreMarker);
  }
  async function recoverPendingRestore() {
    var db=await openPhotoDb();
    if(!db)throw Error('เปิดที่เก็บข้อมูลเพื่อทำการกู้คืนต่อไม่สำเร็จ');
    await finishPendingRestore(db);
  }
  async function commitStorageChange(db, values, write) {
    if(hasPendingRestore()) throw Error('มีงานกู้คืนค้าง กรุณาเปิดแอปใหม่ก่อนเปลี่ยนข้อมูล');
    localStorage.setItem(restoreMarker,'pending');
    try {
      await new Promise(function(resolve,reject) {
        var tx=db.transaction(['photos','originals','exports'],'readwrite');
        tx.oncomplete=resolve;
        tx.onabort=tx.onerror=function(){reject(tx.error || Error('ที่เก็บข้อมูลปฏิเสธการเปลี่ยนชุดงาน'));};
        try {
          write(tx);
          tx.objectStore('exports').put({id:restoreRecord,values:values});
        } catch(e) {try{tx.abort();}catch(ignore){} reject(e);}
      });
    } catch(e) {localStorage.removeItem(restoreMarker);throw e;}
    try { await finishPendingRestore(db); }
    catch(e) { throw Error('การเปลี่ยนชุดงานยังไม่ครบ กรุณาเปิดแอปใหม่เพื่อดำเนินการต่อ: '+e.message); }
  }
  async function prepare() {
    await mobilePhotos.restore();
    if (localBackupBusy || mobilePhotos.isBusy() || gdriveBusy || packImportBusy) throw Error('กรุณารอให้งานภาพ นำเข้าชุดงาน หรือ Drive เสร็จก่อนสำรอง');
    if (!flushAutoSave()) throw Error('บันทึกฟอร์มปัจจุบันไม่สำเร็จ');
    if (!pack) throw Error('กรุณาโหลดชุดงานก่อนสำรอง');
    localBackupBusy=true;
    try {
      status('กำลังตรวจข้อมูลและบัญชีภาพ…');
      var records=Object.assign({},companionSurveyCache || {},surveys || {});
      var discRecords=(typeof getDiscoveriesSnapshot==='function') ? getDiscoveriesSnapshot() : {};
      // A restored older ZIP, a pack swap, or another open tab can leave records and
      // photos for units that are no longer in this pack. They cannot be exported, but
      // they must never block the whole backup: exclude and report them instead.
      var packUnits={};
      [pack,companionPack].filter(Boolean).forEach(function(p){p.units.forEach(function(u){packUnits[u.id]=u;});});
      var outOfPackRecords=0;
      Object.keys(records).forEach(function(id){if(!packUnits[id]){delete records[id];outOfPackRecords++;}});
      var data={primaryPack:pack,companionPack:companionPack || null,
        surveys:records,reviewer:localStorage.getItem(REVIEWER_KEY) || '',exportedAt:new Date().toISOString(),
        overlays:{grid4000:overlayGrid4000 || [],excludedUnits:overlayExcludedUnits || []}};
      if(Object.keys(discRecords).length) data.discoveries=discRecords;
      var all=await mobilePhotos.catalog(), photos=[];
      var outOfPackPhotos=0, otherBranchPhotos=0;
      for(var ph of all) {
        var match=findPackUnitById(ph.unitId) || (typeof findDiscoveryById==='function' ? findDiscoveryById(ph.unitId) : null);
        if(ph.branch && ph.branch!==pack.branch) { otherBranchPhotos++; continue; }
        if(!match) { outOfPackPhotos++; continue; }
        photos.push(Object.assign({},ph,{branch:pack.branch}));
      }
      var excludedNote=(outOfPackRecords||outOfPackPhotos||otherBranchPhotos)
        ? ' · ข้าม '+outOfPackRecords+' รายการ และ '+(outOfPackPhotos+otherBranchPhotos)+' ภาพที่ไม่อยู่ในชุดงานนี้ (ไม่ถูกเก็บใน ZIP แต่ยังอยู่ในเครื่อง)'
        : '';
      var totalRecs=Object.keys(records).length+Object.keys(discRecords).length;
      if(!totalRecs && !photos.length)throw Error('ยังไม่มีผลสำรวจหรือภาพของชุดงานนี้ให้สำรอง'+excludedNote);
      plan=await tools.plan(data,photos);plan.excludedNote=excludedNote;requested={};release();
      var box=$('local-backup-files');box.hidden=false;box.innerHTML='';
      status('ข้อมูล '+Object.keys(records).length+' รายการ'+(Object.keys(discRecords).length?(' · พบใหม่ '+Object.keys(discRecords).length+' รายการ'):'')+' · ภาพจริง '+photos.length+' ภาพ · ZIP '+plan.parts.length+' ชุด ต้องบันทึกให้ครบ'+excludedNote);
      plan.parts.forEach(function(_,i){var b=document.createElement('button');b.type='button';b.className='btn btn-sec btn-sm';b.textContent='เตรียม ZIP '+(i+1)+'/'+plan.parts.length;b.onclick=function(){preparePart(i).catch(function(e){alert(e.message);});};box.appendChild(b);});
      var savedFiles=document.createElement('input');savedFiles.type='file';savedFiles.accept='.zip,application/zip';savedFiles.multiple=true;savedFiles.hidden=true;
      var done=document.createElement('button');done.type='button';done.className='btn btn-sec btn-sm';done.textContent='เลือก ZIP ที่บันทึกแล้วเพื่อตรวจครบทุกชุด';
      done.onclick=function(){savedFiles.click();};
      savedFiles.onchange=async function(){
        if(!savedFiles.files || !savedFiles.files.length)return;
        if(localBackupBusy || mobilePhotos.isBusy() || gdriveBusy){alert('กรุณารอให้งานปัจจุบันเสร็จก่อนตรวจ ZIP');return;}
        localBackupBusy=true;done.disabled=true;
        try{
          var checked=await tools.inspect(Array.from(savedFiles.files),function(n,total){status('กำลังตรวจ ZIP ที่บันทึกไว้: ภาพ '+n+'/'+total+'…');},{verifyOnly:true});
          if(checked.backupId!==plan.id || checked.dataHash!==plan.dataHash || checked.total!==plan.parts.length || checked.photoCount!==plan.photoCount)throw Error('ZIP ที่เลือกไม่ใช่รอบสำรองปัจจุบัน');
          if(!flushAutoSave())throw Error('บันทึกฟอร์มปัจจุบันไม่สำเร็จ');
          var nowRecords=Object.assign({},companionSurveyCache || {},surveys || {}),nowDiscs=(typeof getDiscoveriesSnapshot==='function')?getDiscoveriesSnapshot():{};
          Object.keys(nowRecords).forEach(function(id){if(!findPackUnitById(id))delete nowRecords[id];});
          if(JSON.stringify(nowRecords)!==JSON.stringify(plan.data.surveys) || JSON.stringify(nowDiscs)!==JSON.stringify(plan.data.discoveries || {}) ||
             JSON.stringify(pack)!==JSON.stringify(plan.data.primaryPack) || JSON.stringify(companionPack || null)!==JSON.stringify(plan.data.companionPack) ||
             (localStorage.getItem(REVIEWER_KEY) || '')!==plan.data.reviewer)throw Error('ข้อมูลในเครื่องเปลี่ยนหลังเตรียม ZIP กรุณาเตรียมสำรองใหม่');
          var currentPhotos=(await mobilePhotos.catalog()).filter(function(ph){return (!ph.branch || ph.branch===pack.branch) &&
            (findPackUnitById(ph.unitId) || (typeof findDiscoveryById==='function' && findDiscoveryById(ph.unitId)));});
          var fingerprint=function(list){return list.map(function(ph){return [ph.id,ph.unitId,ph.bytes,ph.originalSha256 || '',ph.geometryHash || ''].join('|');}).sort().join('\n');};
          if(fingerprint(currentPhotos)!==fingerprint(plan.parts.flat()))throw Error('บัญชีภาพในเครื่องเปลี่ยนหลังเตรียม ZIP กรุณาเตรียมสำรองใหม่');
          var note=plan.excludedNote||'';
          if(!note)markBackupDoneNow();
          else {localStorage.removeItem(backupKey());refreshBackupReminder();}
          status('ตรวจ ZIP ที่บันทึกไว้ครบ '+checked.total+' ชุด · ภาพ '+checked.photoCount+' ภาพ'+note+
            (note?' · ยังไม่ติดธงสำรองครบเพราะมีข้อมูลที่ถูกข้าม':''));
        }catch(e){alert('ยังยืนยันชุดสำรองไม่ได้: '+e.message);status('ยังไม่ยืนยันชุดสำรอง: '+e.message);}
        finally{savedFiles.value='';done.disabled=false;localBackupBusy=false;}
      };
      box.appendChild(done);box.appendChild(savedFiles);
    } finally {localBackupBusy=false;}
    await preparePart(0);
  }
  async function preparePart(index) {
    if(localBackupBusy || mobilePhotos.isBusy() || gdriveBusy)throw Error('กรุณารอให้งานปัจจุบันเสร็จก่อน');
    localBackupBusy=true;
    try {
      status('กำลังอ่านภาพต้นฉบับและสร้าง ZIP '+(index+1)+'/'+plan.parts.length+'…');
      var blob=await tools.build(plan,index,mobilePhotos.original);
      var name='survey-backup-'+plan.data.primaryPack.branch+'-'+plan.id+'-'+String(index+1).padStart(3,'0')+'-of-'+plan.parts.length+'.zip';
      var box=$('local-backup-ready');box.hidden=false;box.innerHTML='';release();
      var a=document.createElement('a');a.className='btn btn-amber';a.href=URL.createObjectURL(blob);links.push(a.href);activeUrl=a.href;
      a.download=name;a.textContent='💾 บันทึก ZIP '+(index+1)+'/'+plan.parts.length+' ('+(blob.size/1048576).toFixed(1)+' MB)';
      a.onclick=function(){requested[index]=true;status('กดบันทึก ZIP '+(index+1)+' แล้ว · ตรวจไฟล์ใน Files/Downloads ให้ครบทุกชุดก่อนล้างข้อมูล');};box.appendChild(a);
      if(typeof File==='function' && navigator.canShare && navigator.share) {
        var file=new File([blob],name,{type:'application/zip'});
        if(navigator.canShare({files:[file]})){var share=document.createElement('button');share.type='button';share.className='btn btn-sec';share.textContent='แชร์ ZIP / บันทึกไปยัง Files';
          share.onclick=async function(){try{await navigator.share({files:[file]});requested[index]=true;}catch(e){if(e.name!=='AbortError')alert('แชร์ไม่ได้ กรุณากดบันทึก ZIP แทน: '+e.message);}};box.appendChild(share);}
      }
      status('ZIP '+(index+1)+' พร้อมแล้ว กด “บันทึก ZIP” เพื่อเก็บข้อมูลและภาพจริงลงเครื่อง'+(plan.excludedNote||''));
      $('mobile-tools-menu').setAttribute('open','');
      if(box.scrollIntoView)box.scrollIntoView({block:'center',behavior:'smooth'});
    } finally {localBackupBusy=false;}
  }
  async function restore(files) {
    await mobilePhotos.restore();
    if(localBackupBusy || mobilePhotos.isBusy() || gdriveBusy || packImportBusy)throw Error('กรุณารอให้งานภาพ นำเข้าชุดงาน หรือ Drive เสร็จก่อนกู้คืน');
    if(!flushAutoSave())throw Error('บันทึกฟอร์มปัจจุบันไม่สำเร็จ');
    localBackupBusy=true;
    try {
      status('กำลังตรวจ ZIP และภาพทั้งหมด ยังไม่เปลี่ยนข้อมูลในเครื่อง…');
      var checked=await tools.inspect(Array.from(files),function(n,total){status('ตรวจภาพ '+n+'/'+total+'…');});
      var data=checked.data;validatePack(data.primaryPack);if(data.companionPack)validatePack(data.companionPack);
      if(pack && !sameScope(pack,data.primaryPack))throw Error('รหัสสาขาไม่ตรงชุดที่เปิดอยู่ กรุณากู้คืนในชุดงานสาขาเดียวกัน');
      for(var p of [data.primaryPack,data.companionPack].filter(Boolean))for(var u of p.units){var old=findPackUnitById(u.id);if(old && (Number(old.unit.gv)!==Number(u.gv) || old.unit.gh!==u.gh))throw Error('แนวเขตชุดสำรองไม่ตรงชุดปัจจุบัน: '+u.id);}
      // If the ZIP's pack is a compatible subset of the pack already open, keep the
      // current pack: replacing it would hide every newer unit from the list even
      // though its surveys/photos are still on the device.
      var currentUnits={};
      [pack,companionPack].filter(Boolean).forEach(function(p){p.units.forEach(function(u){currentUnits[u.id]=u;});});
      var backupUnits=[].concat(data.primaryPack.units,data.companionPack?data.companionPack.units:[]);
      var keepPack=Boolean(pack) && backupUnits.every(function(u){
        var current=currentUnits[u.id];
        return current && Number(current.gv)===Number(u.gv) && (!u.gh || current.gh===u.gh);
      });
      var scopeNote=keepPack
        ? 'ชุดงานปัจจุบันยังอยู่ และจะแทนที่เฉพาะผลสำรวจ/ภาพของหน่วยที่อยู่ใน ZIP'
        : 'ชุดงานในเครื่องจะถูกเปลี่ยนเป็นชุดจาก ZIP และหน่วยที่ไม่มีใน ZIP จะหายจากรายการ (ข้อมูลเดิมไม่ถูกลบ)';
      // Photos of these units that are not in the ZIP stay on the device. Say so,
      // otherwise "กู้คืนครบ N/N ภาพ" is read as the unit's complete photo set.
      var restoreUnitIds={};
      (keepPack ? [pack,companionPack] : [data.primaryPack,data.companionPack]).filter(Boolean)
        .forEach(function(p){p.units.forEach(function(u){restoreUnitIds[u.id]=u;});});
      var incomingPhotoIds={};checked.photos.forEach(function(p){incomingPhotoIds[p.metadata.id]=1;});
      var leftoverPhotos=0;
      try {
        var existingPhotos=await mobilePhotos.catalog();
        leftoverPhotos=existingPhotos.filter(function(ph){
          return !incomingPhotoIds[ph.id] && restoreUnitIds[ph.unitId] && (!ph.branch || ph.branch===data.primaryPack.branch);
        }).length;
      } catch(e) { leftoverPhotos=0; }
      var leftoverNote=leftoverPhotos ? (' · ภาพเดิมในเครื่องที่ไม่อยู่ใน ZIP '+leftoverPhotos+' ภาพจะยังอยู่') : '';
      var restoredSurveys={};
      Object.keys(data.surveys).forEach(function(k){
        var r=Object.assign({},data.surveys[k]);
        if(r.deviceId && !r.originDeviceId) r.originDeviceId=r.deviceId;
        restoredSurveys[k]=r;
      });
      var records=Object.assign({},pack?readPackSurveys(pack):{},companionPack?readPackSurveys(companionPack):{},restoredSurveys);
      var incomingDiscs=(data.discoveries && typeof data.discoveries==='object' && !Array.isArray(data.discoveries)) ? data.discoveries : {};
      var discCount=Object.keys(incomingDiscs).length;
      if(!confirm('กู้คืนผลสำรวจ '+Object.keys(data.surveys).length+' รายการ'+(discCount?(' + พบใหม่ '+discCount+' รายการ'):'')+' และภาพจริง '+checked.photos.length+' ภาพ จาก ZIP ครบ '+checked.total+' ชุด? '+scopeNote+leftoverNote+' รายการรหัสเดียวกันจะถูกแทนที่ ไม่มีการสำรองข้อมูลเดิมก่อนกู้คืน รายการอื่นจะยังอยู่'))return null;
      var db=await openPhotoDb();if(!db)throw Error('เปิดที่เก็บข้อมูลไม่ได้');
      if(navigator.storage && navigator.storage.estimate){var space=await navigator.storage.estimate();var need=checked.photos.reduce(function(n,p){return n+p.blob.size+1048576;},0);if(Number.isFinite(space.quota)&&Number.isFinite(space.usage)&&space.quota-space.usage<need)throw Error('พื้นที่เบราว์เซอร์ไม่พอกู้คืนภาพทั้งหมด');}
      var prepared=[];
      for(var item of checked.photos){var meta=Object.assign({},item.metadata);delete meta.path;delete meta.sha256;
        meta.thumbnailBlob=await mobilePhotos.thumbnail(item.blob);prepared.push({metadata:meta,blob:item.blob});}
      var key=SURVEY_PREFIX+data.primaryPack.province+'_'+data.primaryPack.branch;
      var values={};values[key]=JSON.stringify(records);
      values[REVIEWER_KEY]=data.reviewer || '';
      if(!keepPack){values[PACK_STATE_KEY]=JSON.stringify({mode:'manual',storage:'idb',packId:data.primaryPack.packId});values[PACK_KEY]=null;values[COMPANION_KEY]=null;}
      if(discCount && typeof DISCOVERY_PREFIX==='string'){
        var discKey=DISCOVERY_PREFIX+(data.primaryPack.province || 'p')+'_'+(data.primaryPack.branch || 'b');
        var prevDiscs={};try{var rawD=localStorage.getItem(discKey);if(rawD)prevDiscs=JSON.parse(rawD)||{};}catch(e){}
        values[discKey]=JSON.stringify(Object.assign({},prevDiscs,incomingDiscs));
      }
      await commitStorageChange(db,values,function(tx){
        if(!keepPack){
          var st=tx.objectStore('exports');st.put({id:'pack:primary',data:data.primaryPack});if(data.companionPack)st.put({id:'pack:companion',data:data.companionPack});else st.delete('pack:companion');
          st.put({id:'overlay:grid4000',data:(data.overlays || {}).grid4000 || []});st.put({id:'overlay:excludedUnits',data:(data.overlays || {}).excludedUnits || []});
        }
        for(var ph of prepared){tx.objectStore('photos').put(ph.metadata);tx.objectStore('originals').put({id:ph.metadata.id,blob:ph.blob});}
      });
      // The transaction has committed. UI setup is synchronous and must not treat this restore as another pending job.
      localBackupBusy=false;currentUnit=null;
      if(keepPack){
        loadSurveys();
      } else {
        companionPack=null;
        overlayGrid4000=(data.overlays || {}).grid4000 || [];overlayExcludedUnits=(data.overlays || {}).excludedUnits || [];
        setPack(data.primaryPack,false,data.companionPack || null);
      }
      if(typeof reloadDiscoveries==='function') reloadDiscoveries();
      refreshPhotoCounts(function(){renderList();drawOverviewMap();});
      var result={records:Object.keys(data.surveys).length,discoveries:discCount,photos:checked.photos.length};
      var restoredLine='กู้คืนครบ: ข้อมูล '+result.records+' รายการ'+(discCount?(' · พบใหม่ '+discCount+' รายการ'):'')+' · ภาพ '+result.photos+'/'+result.photos+' ภาพ'+(leftoverPhotos?(' · ภาพเดิมที่ไม่อยู่ใน ZIP ยังอยู่ '+leftoverPhotos+' ภาพ'):'');
      status(restoredLine);
      alert(restoredLine);return result;
    } finally {localBackupBusy=hasPendingRestore();}
  }
  function hasPendingRestore(){try{return localStorage.getItem(restoreMarker)!==null;}catch(e){return false;}}
  return {prepare,preparePart,restore,commitStorageChange,recoverPendingRestore,hasPendingRestore,reset:function(){release();plan=null;requested={};}};
}
