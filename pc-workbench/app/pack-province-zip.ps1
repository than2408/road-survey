param(
  [string]$OutName = "ชุดส่งจังหวัด_ปัจจัย"
)

$ErrorActionPreference = "Stop"
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8

$rootDir = Split-Path -Parent $PSScriptRoot
$appDir = $PSScriptRoot
$parentDir = Split-Path -Parent $rootDir
$outZip = Join-Path $rootDir "$OutName.zip"
$pendingZip = Join-Path $rootDir (".road-package-" + [Guid]::NewGuid().ToString("N") + ".zip")
$stageBase = Join-Path ([System.IO.Path]::GetTempPath()) ("road-pack-" + [Guid]::NewGuid().ToString("N"))
$stageRoot = Join-Path $stageBase $OutName
$stageApp = Join-Path $stageRoot "app"
$stageData = Join-Path $stageApp "data"

try {
  Write-Host "กำลังเตรียมไฟล์สำหรับสร้าง $OutName.zip ..." -ForegroundColor Cyan

  New-Item -ItemType Directory -Path $stageApp -Force | Out-Null
  New-Item -ItemType Directory -Path $stageData -Force | Out-Null

  # 1. Root launcher
  Copy-Item (Join-Path $rootDir "Start-Road-Data.cmd") -Destination $stageRoot -Force

  # 2. Runtime files inside app/ (exclude tests, Ubon-specific caches/GDB/DB, audit notes)
  $excludePatterns = @(
    "*.test.mjs",
    "*.browser-test.mjs",
    "*.test.py",
    "pack-province-zip.ps1",
    "backup-database.mjs",
    "reconcile-source.mjs",
    "reconcile-shape-drift.mjs",
    "prepare_ldd_index.py",
    "convert_ldd_landuse.py",
    "populate-osm-roads.mjs",
    "audit-*.mjs",
    "audit-source-geometry.py",
    "maintenance-2569.mjs",
    "extract-doh-route.mjs",
    "export-osm-review-queue.mjs",
    "build-mobile-pwa.mjs",
    "doh-route-*.json",
    "AGENTS.md",
    "HANDOFF.md",
    "AUDIT-*.md",
    "ACCURACY-REVIEW-*.md",
    "DRR-SERVICE-DISCOVERY-*.md",
    "ROAD-SOURCES-*.md",
    "SOURCE-RECONCILIATION-*.md"
  )
  $includeExtensions = @(".mjs", ".py", ".ps1", ".html", ".css", ".png", ".svg", ".md")

  $files = Get-ChildItem -Path $appDir -File
  foreach ($file in $files) {
    if ($includeExtensions -notcontains $file.Extension.ToLowerInvariant()) { continue }
    $skip = $false
    foreach ($pat in $excludePatterns) {
      if ($file.Name -like $pat) { $skip = $true; break }
    }
    if ($skip) { continue }
    Copy-Item $file.FullName -Destination $stageApp -Force
  }

  # 3. Free Chrome/Edge Street View Sync Extension
  $extSrc = Join-Path $appDir "streetview-sync-extension"
  if (Test-Path $extSrc) {
    Copy-Item $extSrc -Destination (Join-Path $stageApp "streetview-sync-extension") -Recurse -Force
  }

  # 4. Keep clean empty app/data folder (never ship Ubon SQLite / GDB / caches)
  Set-Content -Path (Join-Path $stageData ".keep") -Value "" -Encoding UTF8
  Set-Content -Path (Join-Path $stageData ".gdb-only") -Value "" -Encoding UTF8

  # 5. Include official PDF manuals if present in parent folder + simple user manual in root
  $pdfNames = @(
    "การกำหนดปัจจัยการประเมินราคาหน่วยที่ดิน.pdf",
    "ตารางปัจจัยการคำนวณหน่วยที่ดิน.pdf"
  )
  $pdfOut = Join-Path $stageRoot "คู่มือ_PDF"
  foreach ($pdf in $pdfNames) {
    $pdfPath = Join-Path $parentDir $pdf
    if (Test-Path $pdfPath) {
      New-Item -ItemType Directory -Path $pdfOut -Force | Out-Null
      Copy-Item $pdfPath -Destination $pdfOut -Force
    }
  }
  $userManualPdf = Join-Path $rootDir "คู่มือการใช้งานระบบ_ฉบับเข้าใจง่าย.pdf"
  if (Test-Path $userManualPdf) {
    Copy-Item $userManualPdf -Destination $stageRoot -Force
  }

  # 6. Quick-start guide for provincial officers
  $guideText = @"
ชุดโปรแกรมระบบช่วยตรวจปัจจัยการประเมินราคาหน่วยที่ดิน (1-7 ปัจจัย ตามคู่มือ PDF)
========================================================================

วิธีเริ่มใช้งานสำหรับจังหวัด (ฟรี 100% ไม่ใช้ API Key แบบเสียเงิน)

1. แตก ZIP ลงในโฟลเดอร์ใหม่สำหรับแต่ละสำนักงานที่ดิน (1 โฟลเดอร์ต่อ 1 สาขา)
   ปุ่มแปลงและเก็บ GPKG เก็บไฟล์ที่แปลงไว้ ปุ่มเริ่มงานใหม่และปุ่มล้างข้อมูลจะลบงานเดิมหลังผู้ใช้ยืนยัน
2. ดับเบิลคลิกไฟล์  Start-Road-Data.cmd
   - ทุกครั้งที่เปิด ระบบจะตรวจและอัปเดต Node.js LTS และแพ็กเกจ GIS รุ่นเสถียรล่าสุดเมื่อออนไลน์
   - Runtime อยู่ใน app/.runtime ของเครื่องปลายทาง หากออฟไลน์จะใช้ชุดที่ติดตั้งไว้; ครั้งแรกต้องออนไลน์เพื่อติดตั้งส่วนที่ขาด
   - ถ้าไม่มี Python จะติดตั้ง Python 3.14 รุ่นล่าสุดผ่าน WinGet โดยไม่แก้ Python ของ QGIS
   - ระบบจะเปิดหน้าเว็บอัตโนมัติที่ http://127.0.0.1:8090
   - ครั้งแรกฐานข้อมูลจะว่างเปล่า (ไม่มีข้อมูลสาขาหรือจังหวัดอื่นปน)
3. นำเข้าข้อมูลของจังหวัด:
   - เปิดเมนู "นำเข้า GDB · เลือก ROAD / PARCEL และสำนักงานที่ดิน" เพื่อนำเข้าไฟล์ GDB ของจังหวัด
   - กด "เริ่มงานใหม่: แปลง GPKG และนำเข้าหน่วยจากศูนย์" ระบบจะลบข้อมูลเดิมทั้งหมดโดยไม่สำรองก่อนเริ่มฐานใหม่
   - หากเครื่องเคยแปลง GPKG แล้วแต่ฐานยังว่าง ให้ปิดและเปิดโปรแกรมใหม่ ระบบจะกู้จาก GPKG ล่าสุดของแต่ละสำนักงานโดยไม่แปลง GDB ซ้ำ
   - ตรวจรายการหน่วยและตั้งหน่วยยกเว้นก่อน แล้วจึงโหลดข้อมูลอ้างอิงและวิเคราะห์ทั้ง 7 ปัจจัย
   - หากมี GPKG หลายสาขา ให้เลือกสำนักงานที่ดินก่อนนำเข้า Excel ซื้อขายหรือระวาง 1:4000
   - เลือกจังหวัดใน "คลังชั้นข้อมูลอ้างอิงในเครื่อง" แล้วกด "โหลดข้อมูลทั้งจังหวัด" ระบบจะลองดึง LDD จังหวัดจากกรมพัฒนาที่ดินและแปลงพิกัดอัตโนมัติ
     ตรวจแถบสถานะว่าแต่ละชั้นพร้อมใช้ก่อนกด "วิเคราะห์ทั้ง 7 ปัจจัยทั้งสาขา" ใต้ปุ่มโหลด
     ถ้าแหล่ง LDD ไม่ตอบหรือไฟล์ไม่มีระบบพิกัด ระบบจะแจ้งว่าโหลดไม่สำเร็จ กรุณาแก้ข้อมูลที่ขาดก่อนใช้ผลข้อ 2
4. (ตัวเลือกเสริม) เปิดให้จุดบนแผนที่เดินตาม Google Street View อัตโนมัติ:
   - เปิด Chrome หรือ Edge แล้วพิมพ์  chrome://extensions  (หรือ edge://extensions)
   - เปิดสวิตช์ Developer mode -> กด Load unpacked -> เลือกโฟลเดอร์  app\streetview-sync-extension
   - บนแผนที่ คลิกขวาจุดไหนก็ได้บนถนนเพื่อเปิด Google Street View และเดินดูสภาพจริงได้ทันที

หมายเหตุประกอบคู่มือ PDF ฉบับเข้าใจง่าย:
   - เปิดครั้งแรกอาจต้องใช้อินเทอร์เน็ตเพื่อติดตั้งชุดที่จำเป็น การดาวน์โหลดข้อมูลอ้างอิงและภาพฐานต้องใช้อินเทอร์เน็ต
   - ตรวจระบบพิกัดและตำแหน่งจากหลักฐานของจังหวัดหลังแปลง GDB ระบบไม่มีการรับประกันว่าทุกไฟล์จะตรงกับภาพฐาน
   - หน้า 5: โปรแกรมจัดค่าความกว้างเขตทาง 2 เมตรไว้ในช่วงแรก ช่วงถัดไปคือมากกว่า 2 และน้อยกว่า 6 เมตร
   - ผลวิเคราะห์และช่วงคะแนนเป็นข้อมูลช่วยตรวจ ให้ใช้หลักฐานของหน่วยและคู่มือทางการก่อนยืนยันผล
"@
  Set-Content -Path (Join-Path $stageRoot "คู่มือเริ่มใช้งาน_สำหรับจังหวัด.txt") -Value $guideText -Encoding UTF8

  # 7. Create ZIP cleanly
  Compress-Archive -LiteralPath $stageRoot -DestinationPath $pendingZip -CompressionLevel Optimal
  Add-Type -AssemblyName System.IO.Compression.FileSystem
  $archive = [System.IO.Compression.ZipFile]::OpenRead($pendingZip)
  try {
    $archivePaths = @($archive.Entries | ForEach-Object { $_.FullName.Replace('\', '/') })
    foreach ($required in @('Start-Road-Data.cmd', 'app/server.mjs', 'app/data/.gdb-only')) {
      if ($archivePaths -notcontains "$OutName/$required") { throw "ไฟล์ ZIP ขาด $required" }
    }
  } finally {
    $archive.Dispose()
  }
  if (Test-Path -LiteralPath $outZip) {
    [System.IO.File]::Replace($pendingZip, $outZip, [System.Management.Automation.Language.NullString]::Value)
  } else {
    [System.IO.File]::Move($pendingZip, $outZip)
  }

  $zipInfo = Get-Item $outZip
  $sizeMB = [Math]::Round($zipInfo.Length / 1MB, 2)
  $fileCount = (Get-ChildItem -Path $stageRoot -Recurse -File).Count
  Write-Host ""
  Write-Host "สร้างไฟล์สำเร็จแล้ว!" -ForegroundColor Green
  Write-Host "  ไฟล์ : $($zipInfo.FullName)"
  Write-Host "  จำนวน: $fileCount ไฟล์ (ไม่รวมฐานข้อมูล/GDB ส่วนตัวของจังหวัดต้นทาง)"
  Write-Host "  ขนาด : $sizeMB MB"
} finally {
  if (Test-Path -LiteralPath $pendingZip) { Remove-Item -LiteralPath $pendingZip -Force }
  if (Test-Path $stageBase) {
    $resolvedStage = (Resolve-Path -LiteralPath $stageBase).Path
    $resolvedTemp = [System.IO.Path]::GetFullPath([System.IO.Path]::GetTempPath()).TrimEnd('\')
    if ($resolvedStage.StartsWith($resolvedTemp + '\', [System.StringComparison]::OrdinalIgnoreCase) -and
        (Split-Path -Leaf $resolvedStage) -match '^road-pack-[0-9a-f]{32}$') {
      Remove-Item -LiteralPath $resolvedStage -Recurse -Force -ErrorAction SilentlyContinue
    }
  }
}
