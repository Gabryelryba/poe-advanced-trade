# Downloads a private copy of the latest Node.js LTS into .runtime\ (Windows).
# Used by start.bat when Node.js 18+ is not installed. Nothing is installed on
# the system: no admin rights, no PATH changes; deleting the app folder removes it.
# The download is checked against the official SHA-256 list from nodejs.org.
# Writes the folder of the Node.js copy to .runtime\node-path.txt.

$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'   # the progress bar makes downloads very slow
[Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12

$root = Split-Path -Parent $PSScriptRoot
$runtime = Join-Path $root '.runtime'
$pathFile = Join-Path $runtime 'node-path.txt'
$arch = if ($env:PROCESSOR_ARCHITECTURE -eq 'ARM64') { 'arm64' } else { 'x64' }

try {
  # Reuse a copy downloaded before
  $existing = Get-ChildItem $runtime -Directory -Filter "node-v*-win-$arch" -ErrorAction SilentlyContinue |
    Sort-Object Name -Descending | Select-Object -First 1
  if ($existing -and (Test-Path (Join-Path $existing.FullName 'node.exe'))) {
    Set-Content -Path $pathFile -Value $existing.FullName -Encoding Ascii
    exit 0
  }

  Write-Host ' Node.js was not found: downloading a private copy for this app (first run only, about 30 MB)...'
  # Save to a variable first: Windows PowerShell 5.1 sends a JSON array down the
  # pipeline as one object, so piping Invoke-RestMethod directly would not filter.
  $index = Invoke-RestMethod 'https://nodejs.org/dist/index.json'
  $release = $index | Where-Object { $_.lts } | Select-Object -First 1
  $version = [string]$release.version
  if ($version -notmatch '^v\d+\.\d+\.\d+$') { throw "Unexpected Node.js version '$version' from nodejs.org." }
  $name = "node-$version-win-$arch"
  $base = "https://nodejs.org/dist/$version"
  New-Item -ItemType Directory -Force -Path $runtime | Out-Null
  $zip = Join-Path $runtime "$name.zip"

  Invoke-WebRequest "$base/$name.zip" -OutFile $zip -UseBasicParsing
  $sums = (Invoke-WebRequest "$base/SHASUMS256.txt" -UseBasicParsing).Content
  $line = ($sums -split "\r?\n") | Where-Object { $_ -match ("\s" + [regex]::Escape("$name.zip") + '$') } | Select-Object -First 1
  $expected = if ($line) { ($line -split '\s+')[0].ToLower() } else { '' }
  $actual = (Get-FileHash $zip -Algorithm SHA256).Hash.ToLower()
  if (-not $expected -or $actual -ne $expected) {
    Remove-Item $zip -ErrorAction SilentlyContinue
    throw 'The downloaded Node.js did not match the official checksum.'
  }

  Expand-Archive -Path $zip -DestinationPath $runtime -Force
  Remove-Item $zip
  Set-Content -Path $pathFile -Value (Join-Path $runtime $name) -Encoding Ascii
  Write-Host " Node.js $version ready."
  exit 0
} catch {
  Write-Host ''
  Write-Host " Could not download Node.js: $($_.Exception.Message)"
  Write-Host ' Check your internet connection and try again, or install Node.js LTS from https://nodejs.org'
  exit 1
}
