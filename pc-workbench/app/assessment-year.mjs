// Calendar years in the workbench are Buddhist Era years, independent of host TZ.
export function assessmentYear(value, now = new Date()) {
  const year = value == null || String(value).trim() === ''
    ? String(Number(new Intl.DateTimeFormat('en-US', { timeZone: 'Asia/Bangkok', year: 'numeric' }).format(now)) + 543)
    : String(value).trim();
  if (!/^25\d{2}$/.test(year)) throw Error('ปีผลประเมินต้องเป็นปี พ.ศ. 4 หลัก ในช่วง 2500–2599');
  return year;
}
