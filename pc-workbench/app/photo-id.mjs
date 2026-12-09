// Keep old photo URLs from pointing to a replacement photo after DELETE/INSERT.
// The sequence is metadata only; it never stores or copies survey/image content.
export function allocatePhotoId(db) {
  return db.prepare(`INSERT INTO runtime_sequences(name,value) VALUES('photo',?)
    ON CONFLICT(name) DO UPDATE SET value=max(runtime_sequences.value+1,excluded.value)
    RETURNING value`).get(Date.now()*1000).value;
}
