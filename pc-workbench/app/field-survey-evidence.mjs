// Presence of an officer's reference is distinct from verification of that reference.
export function f6EvidenceInfo(record) {
  const text = value => typeof value === 'string' ? value.trim() : '';
  const evidence = text(record?.f6Evidence) || text(record?.f6Note);
  const status = !text(record?.f6) ? 'not_selected' : evidence ? 'provided' : 'pending';
  return { evidence, status, label: status === 'pending' ? 'รอตรวจสอบหลักฐาน' : status === 'provided' ? 'ระบุหลักฐานแล้ว (ยังต้องตรวจยืนยัน)' : '' };
}

export function f7EvidenceInfo(record) {
  const text = value => typeof value === 'string' ? value.trim() : '';
  const evidence = text(record?.f7Evidence) || text(record?.f7Note);
  const status = !text(record?.f7) ? 'not_selected' : text(record.f7) !== 'ยืนยันยอด POI ทางการแล้ว' ? 'not_required' : evidence ? 'provided' : 'pending';
  return { evidence, status, label: status === 'pending' ? 'รอตรวจสอบหลักฐาน' : status === 'provided' ? 'ระบุหลักฐานแล้ว (ยังต้องตรวจยืนยัน)' : '' };
}
