# Screenshots every mockup with headless Edge (or Chrome): tv*/landing* at 1920x1080, the rest at 390x844 @2x.
# Usage: pwsh design/mockups/shoot.ps1 [direction ...]
param([Parameter(ValueFromRemainingArguments = $true)][string[]]$Only)
$ErrorActionPreference = 'Stop'
$root = $PSScriptRoot
$browser = @(
  "${env:ProgramFiles(x86)}\Microsoft\Edge\Application\msedge.exe",
  "$env:ProgramFiles\Google\Chrome\Application\chrome.exe"
) | Where-Object { Test-Path $_ } | Select-Object -First 1
if (-not $browser) { throw 'No Edge or Chrome found' }
$out = Join-Path $root 'shots'
New-Item -ItemType Directory -Force $out | Out-Null
$dirs = Get-ChildItem $root -Directory | Where-Object { Test-Path (Join-Path $_.FullName 'tv.html') }
if ($Only) { $dirs = $dirs | Where-Object { $Only -contains $_.Name } }
foreach ($d in $dirs) {
  foreach ($page in Get-ChildItem $d.FullName -Filter *.html) {
    $isTv = $page.BaseName -like 'tv*' -or $page.BaseName -like 'landing*'
    $size = if ($isTv) { '1920,1080' } else { '390,844' }
    $scale = if ($isTv) { 1 } else { 2 }
    $png = Join-Path $out "$($d.Name)-$($page.BaseName).png"
    $url = 'file:///' + ($page.FullName -replace '\\', '/')
    # A fresh profile per shot: a shared one makes the next headless run wait on the previous instance.
    $prof = Join-Path ([IO.Path]::GetTempPath()) ("knurl-shoot-" + [guid]::NewGuid())
    if (Test-Path $png) { Remove-Item $png }
    $argv = @('--headless=new', '--disable-gpu', '--hide-scrollbars', '--no-first-run', '--no-default-browser-check',
      "--user-data-dir=$prof", "--force-device-scale-factor=$scale", "--window-size=$size",
      '--virtual-time-budget=3000', "--screenshot=$png", $url)
    $p = Start-Process -FilePath $browser -ArgumentList $argv -PassThru -WindowStyle Hidden
    if (-not $p.WaitForExit(45000)) { Stop-Process -Id $p.Id -Force }
    for ($i = 0; $i -lt 20 -and -not (Test-Path $png); $i++) { Start-Sleep -Milliseconds 250 }
    Remove-Item $prof -Recurse -Force -ErrorAction SilentlyContinue
    if (-not (Test-Path $png)) { throw "No screenshot for $url" }
    Write-Output "$png $((Get-Item $png).Length)"
  }
}
