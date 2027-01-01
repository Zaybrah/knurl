# One night: render made-up pictures, train further on them, choose a round and export it. Windows, PowerShell 7.
# Safe to start again: every step skips what is done, and training goes on where it stopped. The times are fixed at the
# first start. A scheduled task needs priority 4 (Settings.Priority); with the default of 7 everything runs far slower.
#
# The set `choose` has to be there already (see README.md); it is for picking the round only. With the set `judge` there as
# well, it also measures the result.
param(
  [Parameter(Mandatory)][string]$Work,           # the folder with data, synth and runs
  [Parameter(Mandatory)][string]$Python,         # with the PyTorch build for the video card
  [string]$Tools = $Python,                      # with onnx and onnxruntime, for everything but the training
  [Parameter(Mandatory)][string]$Init,           # the checkpoint to start from
  [Parameter(Mandatory)][string]$Run,            # the folder for the result
  [string]$Baseline,                             # an .onnx to measure on `judge` before the training
  [ValidateSet('xpu', 'cuda', 'cpu')][string]$Device = 'xpu',
  [string]$Name = 'train2', [int]$Boards = 450, [int]$Pictures = 6000, [int]$Seed = 5252, [int]$MinPictures = 2500,  # -Seed is for the boards
  [int]$TrainSeed = 0,                           # for a second training on the same pictures, with another -Run
  [string]$Also = 'train',                       # sets from before that are trained on as well, comma-separated
  [int]$EpochSize = 6000, [int]$Batch = 16, [int]$Workers = 4, [int]$MaxRounds = 19, [double]$MinutesPerRound = 15, [int]$SaveEvery = 50,
  [string]$RenderUntil = '01:15', [string]$TrainUntil = '06:15', [string]$KillAt = '06:40',
  [double]$StartGB = 6, [double]$FloorGB = 0.7,  # memory that has to be free to start the training, and to go on
  [switch]$GradCheckpoint,
  [double]$WeighDarts = 0,                       # how many times a false tip on a made-up flight or barrel counts; 0: as anywhere
  [switch]$Turned,                               # turn 4 in 10 pictures further than 10 degrees
  [int]$TurnedMost = 180, [string]$StraightSets = '',  # with -Turned: how far at most, and sets that stay within 10 degrees
  [string]$BoardSets = '', [double]$BoardShare = 0.15,  # sets of real_boards/make.py, and their share of a round
  [switch]$UprightBoards,                        # put the boards of -BoardSets upright first
  [double]$MadeShare = 0.45,
  [switch]$Steady,                               # choose the round with choose_steady.py: also by darts that drop out and by turned boards
  [string]$ChooseAlso = '', [string]$ChooseTurns = '-30,-15,15,30',  # with -Steady: other sets to choose with, and how far they are turned
  [switch]$NoChoose,                             # stop after the training, to choose the round on another PC
  [string]$Blender = 'C:\Program Files\Blender Foundation\Blender 5.3\blender.exe'
)
$ErrorActionPreference = 'Stop'
$slash = { param($p) [IO.Path]::GetFullPath($p).Replace('\', '/') }
$Work = & $slash $Work; $Run = & $slash $Run; $Init = & $slash $Init; $s = "$Work/synth"; $env:KNURL_MADE_UP = $s
New-Item -ItemType Directory -Force $Run, "$s/$Name" | Out-Null
$log = "$Run/night.log"; $lock = "$Run/night.lock"
function Log($m) { "$(Get-Date -Format 'HH:mm:ss') $m" | Tee-Object -Append $log | Out-Host }
if (Test-Path "$Run/night.done") { exit }
if ((Test-Path $lock) -and (Get-Process -Id (Get-Content $lock) -ErrorAction SilentlyContinue | ? ProcessName -eq 'pwsh')) { exit }
Set-Content $lock $PID
Add-Type -TypeDefinition @'
using System; using System.Runtime.InteropServices;
public static class Mem {
  [StructLayout(LayoutKind.Sequential)] struct PI { public uint cb; public UIntPtr CommitTotal, CommitLimit, CommitPeak, PhysTotal, PhysAvail, Cache, KTotal, KPaged, KNonpaged, PageSize; public uint H, P, T; }
  [DllImport("psapi.dll")] static extern bool GetPerformanceInfo(out PI p, uint cb);
  public static double FreeCommitGB() { PI p; GetPerformanceInfo(out p, (uint)Marshal.SizeOf(typeof(PI))); return ((double)p.CommitLimit.ToUInt64() - p.CommitTotal.ToUInt64()) * p.PageSize.ToUInt64() / 1073741824.0; }
}
'@
# Start-Process doesn't quote its arguments, and a folder can have a space in its name.
function Quoted([string[]]$a) { $a | % { if ($_ -match '\s') { "`"$_`"" } else { $_ } } }
function Py($what, [string[]]$a) {
  $o = & $Tools @a 2>&1 | % { "$_" }
  if ($LASTEXITCODE) { throw "$what failed: $($o | Select-Object -Last 3 | Join-String -Separator ' | ')" }
  Log "${what}: $($o | Select-Object -Last 1)"; $o
}
function Train([string[]]$extra, $kill) {
  $env:OMP_NUM_THREADS = '1'; $env:MKL_NUM_THREADS = '1'; $env:OPENBLAS_NUM_THREADS = '1'
  $env:PYTORCH_ALLOC_CONF = 'expandable_segments:True'; $env:MIMALLOC_PURGE_DELAY = '0'; $env:MIMALLOC_ARENA_EAGER_COMMIT = '0'
  $n = 0; while (($free = [Mem]::FreeCommitGB()) -lt $StartGB) { if ($n++ % 20 -eq 0) { Log ('waiting for memory: {0:n1} GB free' -f $free) }; if ((Get-Date) -gt $kill) { return 'time' }; Start-Sleep 30 }
  $so = "$Run/train_$(Get-Date -Format HHmmss).txt"
  $a = @('train.py', '--device', $Device, '--amp', '--size', '640', '--labels', "$Work/data/labels.pkl", '--images', "$Work/data/cropped_images/800",
    '--made', $s, '--made_sets', ((@($Also -split ',') + $Name | ? { $_ }) -join ','), '--made_check', 'choose', '--fixed_share', '--lr', '1e-3', '--d2_repeat', '6',
    '--epoch_size', $EpochSize, '--batch', $Batch, '--workers', $Workers, '--threads', '1', '--thread_loader', '--save_every', $SaveEvery, '--seed', $TrainSeed, '--out', $Run) + $extra
  if ($GradCheckpoint) { $a += '--grad_checkpoint' }
  if ($WeighDarts) { $a += '--weigh_darts', $WeighDarts.ToString([cultureinfo]::InvariantCulture) }
  $a += '--made_share', $MadeShare.ToString([cultureinfo]::InvariantCulture)
  if ($Turned) { $a += '--turned', '--turned_most', $TurnedMost; if ($StraightSets) { $a += '--straight_sets', $StraightSets } }
  if ($BoardSets) { $a += '--board_sets', $BoardSets, '--board_share', $BoardShare.ToString([cultureinfo]::InvariantCulture) }
  if ($UprightBoards) { $a += '--upright_boards' }
  Log ('train ({0:n1} GB free) {1}' -f $free, ($extra -join ' '))
  $p = Start-Process $Python -ArgumentList (Quoted $a) -WorkingDirectory (Split-Path $PSScriptRoot) -WindowStyle Hidden -PassThru -RedirectStandardOutput $so -RedirectStandardError ($so -replace 'txt$', 'err')
  $null = $p.Handle; $min = 999.0; $why = ''
  while (-not $p.HasExited) {
    $f = [Mem]::FreeCommitGB(); if ($f -lt $min) { $min = $f }
    if ($f -lt $FloorGB) { $p.Kill($true); $why = 'memory'; break }
    if ((Get-Date) -gt $kill) { $p.Kill($true); $why = 'time'; break }
    Start-Sleep -Milliseconds 300
  }
  $p.WaitForExit(); Log ('train exit {0} {1}, lowest free memory {2:n1} GB' -f $p.ExitCode, $why, $min)
  if ($why) { $why } else { "$($p.ExitCode)" }
}
try {
  (Get-Process -Id $PID).PriorityClass = 'Normal'
  Log "start, priority $((Get-Process -Id $PID).PriorityClass)"
  foreach ($b in "$BoardSets,$ChooseAlso" -split ',' | ? { $_ }) { if (-not (Test-Path "$s/$b.pkl")) { throw "missing: $s/$b.pkl" } }
  foreach ($f in $Init, "$s/choose.pkl", "$Work/data/labels.pkl") { if (-not (Test-Path $f)) { throw "missing: $f" } }
  if (-not (Test-Path "$Run/times.json")) {
    $next = { param($t) $d = [datetime]::ParseExact($t, 'HH:mm', $null); if ($d -lt (Get-Date)) { $d = $d.AddDays(1) }; $d.ToString('s') }
    @{ render = & $next $RenderUntil; train = & $next $TrainUntil; kill = & $next $KillAt } | ConvertTo-Json | Set-Content "$Run/times.json"
  }
  $t = Get-Content "$Run/times.json" -Raw | ConvertFrom-Json; $renderEnd, $trainEnd, $kill = [datetime]$t.render, [datetime]$t.train, [datetime]$t.kill
  Log "render until $renderEnd, train until $trainEnd, stop at $kill"

  $judge = Test-Path "$s/judge.pkl"; if (-not $judge) { Log 'no set to judge with here' }
  if ($judge -and $Baseline -and -not (Test-Path "$Run/baseline.json")) { Py 'baseline' @("$PSScriptRoot/steady.py", 'judge', $Baseline, '--out', "$Run/baseline.json") | Out-Null }
  if (-not (Test-Path "$s/$Name/scenes.json")) { Py 'boards' @("$PSScriptRoot/gen.py", 'train', "$Boards", "$Pictures", "$Seed", '--name', $Name, '--worn') | Out-Null }
  if (-not (Test-Path "$Run/pictures.ok")) {
    $finish = @("$PSScriptRoot/finish.py", $Name, 'drop'); $ready = $false
    for ($i = 1; $i -le 6 -and -not $ready; $i++) {
      if ((Get-Date) -gt $renderEnd) { break }
      $so = "$Run/render_$i.txt"
      $p = Start-Process $Blender -ArgumentList (Quoted @('-b', '--factory-startup', '-P', "$PSScriptRoot/render.py", '--', $Name, 'BLENDER_EEVEE', '0', $Pictures, $renderEnd.ToString('HH:mm'))) -WindowStyle Hidden -PassThru -RedirectStandardOutput $so -RedirectStandardError "$so.err"
      $null = $p.Handle
      # Blender's own pictures are large, so they are made into what a phone gives while it goes on.
      while (-not $p.WaitForExit(120000)) { & $Tools @finish 2>&1 | Out-Null }
      $o = Select-String -Path $so -Pattern '^(MADE|DONE|STOP)|Error|Traceback' | % Line
      Log "render try ${i}: $($o | Select-Object -Last 2 | Join-String -Separator ' | ')"
      $ready = [bool]($o -match '^DONE'); if (-not $ready) { Start-Sleep 20 }
    }
    $n = [int]((Py 'finish' $finish | Select-String '^\S+ (\d+) pictures').Matches[0].Groups[1].Value)
    if ($n -lt $MinPictures) { throw "only $n pictures" }
    Set-Content "$Run/pictures.ok" $n
  }

  if ($WeighDarts) { Py 'places' (@("$PSScriptRoot/on_darts.py") + @(@($Also -split ',') + $Name | ? { $_ })) | Out-Null }

  if (-not (Test-Path "$Run/rounds")) { Set-Content "$Run/rounds" ([math]::Max(1, [math]::Min($MaxRounds, [math]::Floor(($trainEnd - (Get-Date)).TotalMinutes / $MinutesPerRound)))) }
  $rounds = [int](Get-Content "$Run/rounds"); $stuck = 0
  while (-not ((Test-Path "$Run/log.txt") -and (Select-String -Path "$Run/log.txt" -Pattern "^EPOCH $($rounds - 1) " -Quiet))) {
    if ((Get-Date) -gt $kill -or $stuck -ge 6) { Log "stopping with what there is (stuck $stuck)"; break }
    $last = "$Run/last.pt"; $before = if (Test-Path $last) { (Get-Item $last).LastWriteTime } else { [datetime]::MinValue }
    $from = if (Test-Path $last) { @('--resume', $last) } else { @('--init', $Init) }
    $r = Train ($from + @('--epochs', "$rounds")) $kill | Select-Object -Last 1
    if ($r -eq 'time') { break }
    if ($r -ne '0') { if ((Test-Path $last) -and (Get-Item $last).LastWriteTime -gt $before) { $stuck = 0 } else { $stuck++ }; Start-Sleep 30 }
  }

  $env:OMP_NUM_THREADS = '6'
  $darts = (& $Tools -c "import pandas as pd; print(sum(len(v) - 4 for v in pd.read_pickle('$s/choose.pkl').xy))").Trim()
  if ($NoChoose) { Py 'rounds' @("$PSScriptRoot/choose_steady.py", $Run, $darts, '--list') | Out-Null; Log 'trained; the round is chosen elsewhere'; return }
  if ($Steady) { Py 'choose' @("$PSScriptRoot/choose_steady.py", $Run, $darts, '--set', ((@('choose') + ($ChooseAlso -split ',') | ? { $_ }) -join ','), "--turns=$ChooseTurns") | Set-Content "$Run/chosen.txt" }
  else { Py 'choose' @("$PSScriptRoot/choose.py", $Run, $darts) | Set-Content "$Run/chosen.txt" }
  Py 'export' @("$(Split-Path $PSScriptRoot)/export_onnx.py", '--ckpt', "$Run/chosen.pt", '--out', "$Run/chosen.onnx") | Out-Null
  if ($judge) { Py 'judge' @("$PSScriptRoot/steady.py", 'judge', "$Run/chosen.onnx", '--out', "$Run/judge.json") | Out-Null }
  Set-Content "$Run/night.done" (Get-Date -Format s); Log 'done'
} catch { Log "FAILED: $_"; exit 1 } finally { Remove-Item $lock -ErrorAction SilentlyContinue }
