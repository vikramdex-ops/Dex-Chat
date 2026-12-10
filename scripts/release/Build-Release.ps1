<#
  Builds a Dexterity Connect release on this Windows PC, and (with -Publish) puts it where the
  installed apps look for updates. It does locally what the GitHub build used to do on every push.

    Build-Release.cmd                         build everything into Q:\DexterityConnect-Releases\<version>
    Build-Release.cmd -Publish                build, then publish to the release page and the update feed
    Build-Release.cmd -Channel beta -Publish  publish to the beta channel (people who opted in)
    Build-Release.cmd -SkipAndroid            Windows app and hub only

  Needs: Node.js 22, Git. For the Android APK: JDK 21 and the Android SDK (ANDROID_HOME).
  The hub setup is built with NSIS: the copy the Windows app's build downloads is used, or an
  installed NSIS (winget install NSIS.NSIS).
  For -Publish: the GitHub CLI (gh), signed in with access to the public release repository.
  See docs/RELEASING.md for the one-time setup.
#>
[CmdletBinding()]
param(
  [ValidateSet('stable', 'beta')] [string] $Channel = '',
  [string] $Out = 'Q:\DexterityConnect-Releases',
  [string] $Version = '',
  [switch] $Publish,
  [switch] $SkipAndroid,
  [switch] $SkipTests,
  [string] $PublicRepo = 'dexterity-admin/dexterity-connect'
)
$ErrorActionPreference = 'Stop'
$root = (Resolve-Path (Join-Path $PSScriptRoot '..\..')).Path
Set-Location $root

function Step($text) { Write-Host ""; Write-Host "== $text" -ForegroundColor Cyan }
function Fail($text) { Write-Host ""; Write-Host "STOPPED: $text" -ForegroundColor Red; exit 1 }
function Run($exe, [string[]] $argv) {
  & $exe @argv
  if ($LASTEXITCODE -ne 0) { Fail "$exe $($argv -join ' ') failed (exit $LASTEXITCODE)" }
}
function Have($cmd) { return [bool](Get-Command $cmd -ErrorAction SilentlyContinue) }

# ------------------------------------------------------------------ checks
Step 'Checking this PC'
if (-not (Have node)) { Fail 'Node.js is not installed. Install Node.js 22 LTS from https://nodejs.org and run this again.' }
$nodeMajor = [int]((node -p "process.versions.node.split('.')[0]").Trim())
if ($nodeMajor -lt 22) { Fail "Node.js 22 or newer is needed (this PC has $(node -v))." }
if (-not (Have git)) { Fail 'Git is not installed. Install it from https://git-scm.com and run this again.' }
if ($root -match '^[Cc]:') { Write-Host "Note: the repository is on drive C: ($root). Builds work, but the office keeps development files off C:." -ForegroundColor Yellow }
$dirty = git status --porcelain
if ($dirty) { Write-Host 'Note: there are uncommitted changes; they go into this build.' -ForegroundColor Yellow }
$branch = (git rev-parse --abbrev-ref HEAD).Trim()
$commit = (git rev-parse --short HEAD).Trim()
if (-not $Channel) { $Channel = if ($branch -eq 'main') { 'stable' } else { 'beta' } }

$android = -not $SkipAndroid
if ($android) {
  # the Android SDK: this shell's ANDROID_HOME, or the user's (a shell opened before it was set has none)
  $sdk = $env:ANDROID_HOME; if (-not $sdk) { $sdk = $env:ANDROID_SDK_ROOT }
  if (-not $sdk) { $sdk = [Environment]::GetEnvironmentVariable('ANDROID_HOME', 'User') }
  if (-not $sdk) { $sdk = Join-Path $env:USERPROFILE 'scoop\apps\android-clt\current' }
  # JDK 21 for Gradle, for this build only (the machine's JAVA_HOME may deliberately be another JDK)
  $jdk = $null
  foreach ($c in @($env:JAVA_HOME, (Join-Path $env:USERPROFILE 'scoop\apps\temurin21-jdk\current')) + @(Get-ChildItem 'C:\Program Files\Eclipse Adoptium', 'C:\Program Files\Microsoft' -Directory -Filter 'jdk-21*' -ErrorAction SilentlyContinue | ForEach-Object FullName)) {
    if ($c -and (Test-Path (Join-Path $c 'bin\java.exe'))) {
      # java prints its version on stderr: Windows PowerShell 5.1 would stop the script on it with ErrorActionPreference Stop
      $was = $ErrorActionPreference; $ErrorActionPreference = 'Continue'
      $v = & (Join-Path $c 'bin\java.exe') -version 2>&1 | Select-Object -First 1
      $ErrorActionPreference = $was
      if ("$v" -match '"21\.') { $jdk = $c; break }
    }
  }
  if (-not $jdk -or -not (Test-Path $sdk)) {
    Write-Host 'Android: JDK 21 or the Android SDK (ANDROID_HOME) was not found, so the APK is skipped this time. See docs/RELEASING.md.' -ForegroundColor Yellow
    $android = $false
  } else {
    $env:ANDROID_HOME = $sdk
    $env:JAVA_HOME = $jdk
    $env:PATH = "$(Join-Path $jdk 'bin');$env:PATH"
    Write-Host "Android: SDK $sdk, JDK $jdk"
  }
}
if ($Publish -and -not (Have gh)) { Fail 'Publishing needs the GitHub CLI: install it from https://cli.github.com, run "gh auth login", then run this again.' }
if ($Publish) {
  gh auth status 2>$null | Out-Null
  if ($LASTEXITCODE -ne 0) { Fail 'The GitHub CLI is not signed in. Run "gh auth login" and run this again.' }
}

# version: major.minor from the app, then the date and hour, so every build is newer than the last
if (-not $Version) {
  $base = (node -p "require('./apps/desktop/package.json').version.split('.').slice(0,2).join('.')").Trim()
  $Version = "$base.$((Get-Date).ToString('yyMMddHH'))"
}
$build = [int]($Version.Split('.')[-1])
$dest = Join-Path $Out $Version
New-Item -ItemType Directory -Force $dest | Out-Null
Write-Host "Version $Version ($Channel) from $branch @ $commit -> $dest"

# ------------------------------------------------------------------ build
Step 'Installing dependencies (npm ci)'
Run npm @('ci')

if (-not $SkipTests) {
  Step 'Typecheck and tests'
  Run npm @('run', 'typecheck')
  Run npm @('test')
}

Step 'Windows app (installer)'
# the office hub the IT Support service is tied to in every install for all users (installer.nsh)
$nsh = Get-Content apps/desktop/build/installer.nsh -Raw
$supportHub = [regex]::Match($nsh, '!define DEX_SUPPORT_HUB "([^"]+)"').Groups[1].Value
$supportFp = [regex]::Match($nsh, '!define DEX_SUPPORT_FP "((?:[0-9A-F]{2}:){31}[0-9A-F]{2})"').Groups[1].Value
if (-not $supportHub -or -not $supportFp) { throw 'apps/desktop/build/installer.nsh needs DEX_SUPPORT_HUB (host:port) and DEX_SUPPORT_FP (the hub certificate''s SHA-256, AA:BB:...)' }
Write-Host "IT Support service built in for hub $supportHub, certificate $supportFp" -ForegroundColor Yellow
Run npm @('version', $Version, '--no-git-tag-version', '-w', '@dex/desktop', '--allow-same-version')
Run npm @('run', 'build', '-w', '@dex/desktop')
# the IT Support service (elevated control), shipped in resources/support
Run npm @('run', 'support:build', '-w', '@dex/desktop')
Push-Location apps/desktop
$env:CSC_IDENTITY_AUTO_DISCOVERY = 'false'
$env:GH_TOKEN = ''
Run npx @('electron-builder', '--win', 'nsis', '--publish', 'never')
Pop-Location
Get-ChildItem apps/desktop/release -Filter "DexterityConnect-Setup-$Version.exe" | Copy-Item -Destination $dest

Step 'Office hub (zip and DexterityConnectHub-Setup)'
# the version goes into the hub, so it knows which build it is and can update itself (hub-update.ts)
Run node @('apps/hub/scripts/build.mjs', '--sea', '--version', $Version)
$hubDir = Join-Path $env:TEMP "DexterityConnectHub-$Version"
Remove-Item -Recurse -Force $hubDir -ErrorAction SilentlyContinue
$pkg = Join-Path $hubDir 'DexterityConnectHub'
New-Item -ItemType Directory -Force $pkg | Out-Null
Copy-Item apps/hub/dist/DexterityConnectHub.exe $pkg
# the relay for large Rooms (mediasoup's worker, ISC licence) runs beside the hub
Copy-Item node_modules/mediasoup/worker/out/Release/mediasoup-worker.exe $pkg
# the office language model's engine (llama.cpp's llama-server, MIT, CPU build), pinned and checked;
# the program folder stays flat (self-update keeps a copy of its files), so it sits beside the hub
$llamaTag = 'b12662'
$llamaZip = Join-Path $env:TEMP "llama-$llamaTag-bin-win-cpu-x64.zip"
Invoke-WebRequest -UseBasicParsing -Uri "https://github.com/ggml-org/llama.cpp/releases/download/$llamaTag/llama-$llamaTag-bin-win-cpu-x64.zip" -OutFile $llamaZip
if ((Get-FileHash -LiteralPath $llamaZip -Algorithm SHA256).Hash -ne 'D5C0E9E1C1930B6AFBEE0CD015641A191C964FFF5D210D9BAD37A34CA1C86F2F') { throw "llama.cpp $llamaTag does not match its recorded SHA-256" }
$llamaDir = Join-Path $env:TEMP "llama-$llamaTag"
Remove-Item -Recurse -Force $llamaDir -ErrorAction SilentlyContinue
Expand-Archive -Force -LiteralPath $llamaZip -DestinationPath $llamaDir
foreach ($n in @('llama-server.exe', 'llama-server-impl.dll', 'llama.dll', 'llama-common.dll', 'mtmd.dll', 'libomp.dll', 'LICENSE-LLVM-OpenMP')) { Copy-Item (Join-Path $llamaDir $n) $pkg }
Get-ChildItem -LiteralPath $llamaDir -Filter 'ggml*.dll' | Copy-Item -Destination $pkg
Copy-Item apps/hub/packaging/* $pkg
Invoke-WebRequest -UseBasicParsing -Uri 'https://github.com/winsw/winsw/releases/download/v2.12.0/WinSW-x64.exe' -OutFile (Join-Path $pkg 'DexterityConnectHubService.exe')
Compress-Archive -Force -Path $pkg -DestinationPath (Join-Path $dest "DexterityConnectHub-$Version-win-x64.zip")
# the installer for the server PC, from the same files (apps/hub/installer/hub-setup.nsi)
Run node @('apps/hub/scripts/build-setup.mjs', '--stage', $pkg, '--version', $Version, '--out', (Join-Path $dest "DexterityConnectHub-Setup-$Version.exe"))

if ($android) {
  Step 'Android app (APK)'
  Run npm @('run', 'build', '-w', '@dex/mobile')
  Push-Location apps/mobile
  Run npx @('cap', 'sync', 'android')
  Pop-Location
  Push-Location apps/mobile/android
  Run .\gradlew.bat @('assembleRelease', '--no-daemon', "-PdexVersionCode=$build", "-PdexVersionName=$Version")
  Pop-Location
  Copy-Item apps/mobile/android/app/build/outputs/apk/release/app-release.apk (Join-Path $dest "DexterityConnect-$Version.apk")
}

# put the app's version back as it was in the repository
git checkout -- apps/desktop/package.json package-lock.json 2>$null

# release notes: the changes since the last published version on this channel
$notes = Join-Path $env:TEMP "dexconnect-notes-$Version.md"
$last = ''
try { $last = (gh release list --repo $PublicRepo --limit 1 --json tagName -q '.[0].tagName' 2>$null) } catch { }
# the tag lives in the public repository; use it only when this clone has it too (git's error on a missing
# tag stops the script in Windows PowerShell 5.1), otherwise the last 30 changes below
if ($last -and (git tag --list $last)) { git log --no-merges --format='- %s' "$last..HEAD" 2>$null | Select-Object -First 40 | Set-Content $notes -Encoding utf8 }
if (-not (Test-Path $notes) -or -not (Get-Content $notes)) { git log --no-merges --format='- %s' -n 30 | Set-Content $notes -Encoding utf8 }

Step 'Checksums and the update feed'
$feedDir = Join-Path $dest 'feed'
Run node @('scripts/release/make-feed.mjs', '--dir', $dest, '--channel', $Channel, '--version', $Version,
  '--base-url', "https://github.com/$PublicRepo/releases/download/v$Version", '--notes-file', $notes, '--out', (Join-Path $feedDir "$Channel.json"))

Write-Host ""
Write-Host "Built:" -ForegroundColor Green
Get-ChildItem $dest -File | ForEach-Object { Write-Host ("  {0}  ({1:N1} MB)" -f $_.Name, ($_.Length / 1MB)) }

if (-not $Publish) {
  Write-Host ""
  Write-Host "Not published. To send it to everyone's apps, run:  Build-Release.cmd -Publish -Version $Version -SkipTests" -ForegroundColor Yellow
  Write-Host "(or upload the files in $dest by hand; installed apps update only from the feed)."
  exit 0
}

# ------------------------------------------------------------------ publish
Step "Publishing $Version to $PublicRepo ($Channel)"
$title = "Dexterity Connect $Version" + $(if ($Channel -eq 'beta') { ' (beta)' } else { '' })
$files = @(Get-ChildItem $dest -File | ForEach-Object { $_.FullName })
# fixed-name copies: releases/latest/download/<name> always gives the newest stable build, so the
# landing page and docs/OFFICE-SETUP.md link to them directly (the same names as the GitHub workflow)
$alias = Join-Path $env:TEMP "dexconnect-alias-$Version"
Remove-Item -Recurse -Force $alias -ErrorAction SilentlyContinue
New-Item -ItemType Directory -Force $alias | Out-Null
foreach ($f in Get-ChildItem $dest -File) {
  $a = switch -Wildcard ($f.Name) {
    'DexterityConnectHub-Setup*.exe' { 'DexterityConnectHub-Setup.exe'; break }
    '*Setup*.exe' { 'DexterityConnect-Setup.exe'; break }
    '*mac-arm64.dmg' { 'DexterityConnect-mac-arm64.dmg'; break }
    '*mac-x64.dmg' { 'DexterityConnect-mac-x64.dmg'; break }
    '*.apk' { 'DexterityConnect.apk'; break }
    '*Hub*.zip' { 'DexterityConnectHub-win-x64.zip'; break }
    default { $null }
  }
  if ($a) { Copy-Item $f.FullName (Join-Path $alias $a); $files += (Join-Path $alias $a) }
}
Run gh (@('release', 'create', "v$Version", '--repo', $PublicRepo, '--draft', '--title', $title, '--notes-file', $notes) + $files)
$flags = if ($Channel -eq 'beta') { @('--prerelease', '--latest=false') } else { @('--latest') }
Run gh (@('release', 'edit', "v$Version", '--repo', $PublicRepo, '--draft=false') + $flags)

# the feed installed apps read (branch update-feed of the public repository)
$feedRepo = Join-Path $env:TEMP "dexconnect-feed-$Version"
Remove-Item -Recurse -Force $feedRepo -ErrorAction SilentlyContinue
Run gh @('auth', 'setup-git')
git clone --quiet --depth 1 --branch update-feed "https://github.com/$PublicRepo.git" $feedRepo
if ($LASTEXITCODE -ne 0) { Fail 'Could not fetch the update feed branch (update-feed).' }
Copy-Item (Join-Path $feedDir "$Channel.json") (Join-Path $feedRepo "$Channel.json") -Force
Push-Location $feedRepo
Run git @('add', "$Channel.json")
Run git @('-c', 'user.name=Dexterity Connect release', '-c', 'user.email=noreply@users.noreply.github.com', 'commit', '-q', '-m', "${Channel}: $Version")
Run git @('push', '-q', 'origin', 'update-feed')
Pop-Location

# macOS installers: this PC cannot build them, so GitHub does (.github/workflows/mac.yml) from this
# same commit and adds them to the release and the feed. Only when the commit is on GitHub and
# nothing uncommitted went into this build; otherwise the Mac build would not match it.
# The release is already out, so nothing here may stop the script: git and gh write progress on
# stderr, which Windows PowerShell 5.1 turns into errors under ErrorActionPreference Stop.
$full = (git rev-parse HEAD).Trim()
$macRun = "gh workflow run mac.yml --ref main -f version=$Version -f channel=$Channel -f commit=$full"
$was = $ErrorActionPreference; $ErrorActionPreference = 'Continue'
try {
  git fetch -q origin 2>&1 | Out-Null
  $onGitHub = git branch -r --contains $full 2>&1 | Where-Object { $_ -is [string] }
  if ($dirty -or -not $onGitHub) {
    Write-Host "macOS installers not started: this build has changes that are not on GitHub. Push them, then run:" -ForegroundColor Yellow
    Write-Host "  $macRun"
  } else {
    gh workflow run mac.yml --ref main -f "version=$Version" -f "channel=$Channel" -f "commit=$full" 2>&1 | Out-Null
    if ($LASTEXITCODE -eq 0) { Write-Host 'macOS installers: building on GitHub, added to the release in about 20 minutes (Actions -> mac).' }
    else { Write-Host "macOS installers could not be started. Run by hand:  $macRun" -ForegroundColor Yellow }
  }
} catch {
  Write-Host "macOS installers could not be started ($($_.Exception.Message)). Run by hand:  $macRun" -ForegroundColor Yellow
} finally { $ErrorActionPreference = $was }

Write-Host ""
Write-Host "Published $Version on the $Channel channel. Installed apps pick it up within the hour." -ForegroundColor Green
Write-Host "Release page: https://github.com/$PublicRepo/releases/tag/v$Version"
