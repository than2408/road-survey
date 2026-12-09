const ALLOWED_HOSTS = new Set(['drive.google.com', 'docs.google.com']);

export function driveFileIdFromUrl(input) {
  let url;
  try { url = new URL(String(input || '').trim()); } catch { throw Error('ลิงก์ Google Drive ไม่ถูกต้อง'); }
  const host = url.hostname.toLowerCase();
  if (!ALLOWED_HOSTS.has(host)) throw Error('รองรับเฉพาะลิงก์จาก drive.google.com');
  if (/\/folders\//.test(url.pathname)) throw Error('ลิงก์นี้เป็นโฟลเดอร์ กรุณาใช้ลิงก์ไฟล์ ZIP แต่ละไฟล์');
  const id = url.searchParams.get('id') || (url.pathname.match(/\/file\/d\/([a-zA-Z0-9_-]{10,})/) || [])[1]
    || (url.pathname.match(/^\/d\/([a-zA-Z0-9_-]{10,})/) || [])[1];
  if (!id || !/^[a-zA-Z0-9_-]{10,}$/.test(id)) throw Error('ไม่พบรหัสไฟล์ ZIP ในลิงก์ Google Drive');
  return id;
}

export function driveDownloadUrl(fileId) {
  if (!/^[a-zA-Z0-9_-]{10,}$/.test(String(fileId || ''))) throw Error('รหัสไฟล์ Google Drive ไม่ถูกต้อง');
  return `https://drive.usercontent.google.com/download?id=${encodeURIComponent(fileId)}&export=download&confirm=t`;
}
