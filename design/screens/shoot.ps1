# Screenshots the screen mockups with headless Edge (or Chrome).
# tv-*: 1920x1080. landing: full page at 1440 (landing-desktop). Everything else: 390x844 at 2x.
# Headless Edge will not lay a page out narrower than about 500px, so landing-phone.png comes from a device-emulating
# screenshot tool (Chrome DevTools device mode or Playwright at 390px) instead.
# Usage: pwsh design/screens/shoot.ps1 [name ...]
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
$pages = Get-ChildItem $root -Filter *.html
if ($Only) { $pages = $pages | Where-Object { $Only -contains $_.BaseName } }
function Measure-Height($url, $width) {
  $prof = Join-Path ([IO.Path]::GetTempPath()) ("knurl-measure-" + [guid]::NewGuid())
  $dump = "$prof.html"
  $argv = @('--headless=new', '--disable-gpu', '--hide-scrollbars', '--no-first-run', "--user-data-dir=$prof", "--window-size=$width,900", '--virtual-time-budget=3000', '--dump-dom', $url)
  $p = Start-Process -FilePath $browser -ArgumentList $argv -PassThru -WindowStyle Hidden -RedirectStandardOutput $dump
  if (-not $p.WaitForExit(30000)) { Stop-Process -Id $p.Id -Force }
  $dom = if (Test-Path $dump) { Get-Content $dump -Raw } else { '' }
  Remove-Item $prof, $dump -Recurse -Force -ErrorAction SilentlyContinue
  if ($dom -notmatch 'data-measured="(\d+)"') { throw "Could not measure $url" }
  return [int]$Matches[1]
}$jobs = foreach ($page in $pages) {
  $url = 'file:///' + ($page.FullName -replace '\\', '/')
  if ($page.BaseName -eq 'landing') {
    [pscustomobject]@{ Name = 'landing-desktop'; Url = $url; Size = "1440,$(Measure-Height $url 1440)"; Scale = 1 }
  } elseif ($page.BaseName -like 'tv-*') { [pscustomobject]@{ Name = $page.BaseName; Url = $url; Size = '1920,1080'; Scale = 1 } }
  else { [pscustomobject]@{ Name = $page.BaseName; Url = $url; Size = '390,844'; Scale = 2 } }
}
foreach ($job in $jobs) {
  $name = $job.Name; $size = $job.Size; $scale = $job.Scale; $url = $job.Url
  $png = Join-Path $out "$name.png"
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
  Write-Output "$name $((Get-Item $png).Length)"
}
