param([switch]$CheckOnly, [switch]$UpdateOnly)
$ErrorActionPreference = 'Stop'
$appFolder = Split-Path -Parent $MyInvocation.MyCommand.Path
$minimumNode = [version]'22.13.0'
$runtimeFolder = Join-Path $appFolder '.runtime'
[Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12

function Find-CompatibleNode {
    $candidates = @()
    if (Test-Path -LiteralPath $runtimeFolder) {
        $candidates += Get-ChildItem -LiteralPath $runtimeFolder -Directory -Filter 'node-v*-win-*' |
            ForEach-Object { Join-Path $_.FullName 'node.exe' }
    }
    $command = Get-Command node.exe -ErrorAction SilentlyContinue
    if ($command) { $candidates += $command.Source }
    if ($env:ProgramFiles) { $candidates += (Join-Path $env:ProgramFiles 'nodejs\node.exe') }
    if ($env:LOCALAPPDATA) {
        $candidates += (Join-Path $env:LOCALAPPDATA 'Programs\nodejs\node.exe')
        $candidates += (Join-Path $env:LOCALAPPDATA 'Microsoft\WinGet\Links\node.exe')
    }
    $best = $null
    $bestVersion = $minimumNode
    foreach ($candidate in ($candidates | Select-Object -Unique)) {
        if (-not (Test-Path -LiteralPath $candidate -PathType Leaf)) { continue }
        try {
            $raw = (& $candidate --version 2>$null).TrimStart('v')
            if ($LASTEXITCODE -eq 0 -and [version]$raw -ge $bestVersion) {
                $best = $candidate
                $bestVersion = [version]$raw
            }
        } catch { }
    }
    return $best
}

$node = Find-CompatibleNode
if (-not $CheckOnly) {
    $stage = $null
    try {
        Write-Host 'Checking for the latest stable Node.js LTS...'
        $releases = Invoke-RestMethod 'https://nodejs.org/dist/index.json' -TimeoutSec 15
        $latest = $releases | Where-Object { $_.lts -and $_.version -match '^v\d+\.\d+\.\d+$' } |
            Sort-Object { [version]$_.version.TrimStart('v') } -Descending | Select-Object -First 1
        if (-not $latest) { throw 'No stable LTS release was returned.' }
        $actual = if ($node) { [version](& $node --version).TrimStart('v') } else { [version]'0.0.0' }
        if ([version]$latest.version.TrimStart('v') -gt $actual) {
            $arch = if ($env:PROCESSOR_ARCHITECTURE -eq 'ARM64' -or $env:PROCESSOR_ARCHITEW6432 -eq 'ARM64') { 'arm64' } else { 'x64' }
            $name = "node-$($latest.version)-win-$arch"
            $archiveName = "$name.zip"
            $baseUrl = "https://nodejs.org/dist/$($latest.version)"
            New-Item -ItemType Directory -Path $runtimeFolder -Force | Out-Null
            $stage = Join-Path $runtimeFolder ('.node-update-' + [guid]::NewGuid().ToString('N'))
            New-Item -ItemType Directory -Path $stage | Out-Null
            $archive = Join-Path $stage $archiveName
            Write-Host "Downloading Node.js $($latest.version) LTS for this project..."
            Invoke-WebRequest "$baseUrl/$archiveName" -OutFile $archive -UseBasicParsing -TimeoutSec 180
            $checksums = (Invoke-WebRequest "$baseUrl/SHASUMS256.txt" -UseBasicParsing -TimeoutSec 30).Content
            $match = [regex]::Match($checksums, '(?m)^([a-fA-F0-9]{64})\s+' + [regex]::Escape($archiveName) + '\s*$')
            if (-not $match.Success -or (Get-FileHash -LiteralPath $archive -Algorithm SHA256).Hash -ne $match.Groups[1].Value) {
                throw 'Node.js SHA-256 verification failed.'
            }
            Expand-Archive -LiteralPath $archive -DestinationPath $stage
            $downloadedNode = Join-Path $stage "$name\node.exe"
            if ((& $downloadedNode --version) -ne $latest.version -or $LASTEXITCODE -ne 0) { throw 'Downloaded Node.js could not run.' }
            $destination = Join-Path $runtimeFolder $name
            if (Test-Path -LiteralPath $destination) { throw "An incomplete installation already exists at $destination." }
            Move-Item -LiteralPath (Join-Path $stage $name) -Destination $destination
            $node = Join-Path $destination 'node.exe'
            Write-Host "Updated project Node.js to $($latest.version)."
        } else { Write-Host "Node.js $actual is already current or newer than LTS." }
    } catch {
        Write-Warning "Node.js update unavailable: $($_.Exception.Message)"
    } finally {
        if ($stage) {
            $resolvedStage = [IO.Path]::GetFullPath($stage)
            $allowedRoot = [IO.Path]::GetFullPath($runtimeFolder).TrimEnd('\') + '\'
            if ($resolvedStage.StartsWith($allowedRoot, [StringComparison]::OrdinalIgnoreCase) -and
                (Split-Path -Leaf $resolvedStage) -match '^\.node-update-[a-f0-9]{32}$') {
                Remove-Item -LiteralPath $resolvedStage -Recurse -Force -ErrorAction SilentlyContinue
            }
        }
    }
}

if (-not $node) {
    Write-Error 'Node.js 22.13+ is required. Connect to the internet and retry, or install Node.js LTS from https://nodejs.org/en/download.'
    exit 1
}
Write-Host "Using Node.js: $node ($((& $node --version)))"
if ($CheckOnly -or $UpdateOnly) { exit 0 }
& $node (Join-Path $appFolder 'start-road-data.mjs')
exit $LASTEXITCODE
