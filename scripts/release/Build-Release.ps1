<#
  Builds a Dexterity Connect release on this Windows PC, and (with -Publish) puts it where the
  installed apps look for updates. It does locally what the GitHub build used to do on every push.

    Build-Release.cmd                         build everything into Q:\DexterityConnect-Releases\<version>
    Build-Release.cmd -Publish                build, then publish to the release page and the update feed
    Build-Release.cmd -Channel beta -Publish  publish to the beta channel (people who opted in)
    Build-Release.cmd -SkipAndroid            Windows app and hub only
    Build-Release.cmd -AddMac -Version <v> -Channel stable
                                              add the macOS installers GitHub built to the update feed, once
                                              they match what the mac workflow's own run recorded

  Needs: Node.js 22, Git. For the Android APK: JDK 21 and the Android SDK (ANDROID_HOME).
  The hub setup is built with NSIS: the copy the Windows app's build downloads is used, or an
  installed NSIS (winget install NSIS.NSIS).
  For -Publish: the GitHub CLI (gh), signed in with access to the public release repository, and the
  update signing key: installed apps refuse a feed that is not signed with it, so without the key
  nothing is published. When the key has a passphrase, it is typed at the start. The key stays on this
  PC; neither is ever printed, copied or sent anywhere.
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
  [switch] $AddMac,
  # with -AddMac: the commit the release was built from, when this PC did not build it
  [string] $Commit = '',
  # with -AddMac: put these in the place of other macOS installers already in the signed feed
  [switch] $ReplaceMac,
  [string] $UpdateKey = (Join-Path $env:USERPROFILE '.dexterity-connect-build\update-signing.key'),
  [string] $PublicRepo = 'dexterity-admin/dexterity-connect'
)
$ErrorActionPreference = 'Stop'
# what is piped to node (the passphrase): UTF-8. Windows PowerShell reads only the global one here.
$global:OutputEncoding = New-Object System.Text.UTF8Encoding $false
$root = (Resolve-Path (Join-Path $PSScriptRoot '..\..')).Path
Set-Location $root

function Step($text) { Write-Host ""; Write-Host "== $text" -ForegroundColor Cyan }
function Fail($text) { Write-Host ""; Write-Host "STOPPED: $text" -ForegroundColor Red; exit 1 }
function Run($exe, [string[]] $argv) {
  & $exe @argv
  if ($LASTEXITCODE -ne 0) { Fail "$exe $($argv -join ' ') failed (exit $LASTEXITCODE)" }
}
# Sign a feed: make-feed.mjs gets the passphrase, if the key has one, on its standard input, so no other program of the build sees it.
function Sign([string[]] $argv) {
  if ($script:passphrase) { [Net.NetworkCredential]::new('', $script:passphrase).Password | & node scripts/release/make-feed.mjs @argv --passphrase-stdin }
  else { & node scripts/release/make-feed.mjs @argv }
  if ($LASTEXITCODE -ne 0) { Fail "The update feed was not signed (exit $LASTEXITCODE)" }
}
function Have($cmd) { return [bool](Get-Command $cmd -ErrorAction SilentlyContinue) }

# The update feed installed apps read: the branch update-feed of the public repository.
function Get-Feed($dir) {
  Remove-Item -Recurse -Force $dir -ErrorAction SilentlyContinue
  Run gh @('auth', 'setup-git')
  git clone --quiet --depth 1 --branch update-feed "https://github.com/$PublicRepo.git" $dir
  if ($LASTEXITCODE -ne 0) { Fail 'Could not fetch the update feed branch (update-feed).' }
}
function Push-Feed($dir, $message) {
  # the last thing before it goes out: the same check, with the same built-in keys, as the installed apps make
  Run node @('scripts/release/verify-feed.mjs', '--feed', (Join-Path $dir "$Channel.json"), '--channel', $Channel, '--version', $Version)
  Push-Location $dir
  Run git @('add', "$Channel.json")
  Run git @('-c', 'user.name=Dexterity Connect release', '-c', 'user.email=noreply@users.noreply.github.com', 'commit', '-q', '-m', $message)
  Run git @('push', '-q', 'origin', 'update-feed')
  Pop-Location
}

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
$shortCommit = (git rev-parse --short HEAD).Trim()
if (-not $Channel) { $Channel = if ($branch -eq 'main') { 'stable' } else { 'beta' } }

$haveKey = Test-Path -LiteralPath $UpdateKey -PathType Leaf
if (($Publish -or $AddMac) -and -not $haveKey) { Fail "The update signing key is not on this PC ($UpdateKey). Installed apps refuse a feed that is not signed with it, so nothing is published. See 'The update signing key' in docs/RELEASING.md." }
# a passphrase on the key is asked for now, so that a long build does not stop for it at the end
$passphrase = $null
if ($haveKey) {
  if ((Get-Content -LiteralPath $UpdateKey -TotalCount 1) -ne '-----BEGIN ENCRYPTED PRIVATE KEY-----') {
    # a passphrase is optional (docs/RELEASING.md): without one, only that the key opens is checked
    & node scripts/release/make-update-key.mjs --check --out $UpdateKey
    if ($LASTEXITCODE -ne 0) { Fail 'The update signing key could not be read.' }
  } elseif ([Console]::IsInputRedirected) {
    if ($Publish -or $AddMac) { Fail 'The passphrase of the update signing key has to be typed. Run this in a terminal window.' }
    Write-Host 'Nobody is here to type the passphrase of the update signing key, so this build gets no update feed.' -ForegroundColor Yellow
    $haveKey = $false
  } else {
    $passphrase = Read-Host -AsSecureString 'Passphrase of the update signing key'
    [Net.NetworkCredential]::new('', $passphrase).Password | & node scripts/release/make-update-key.mjs --check --out $UpdateKey --passphrase-stdin
    if ($LASTEXITCODE -ne 0) { Fail 'The update signing key was not opened. Run this again with the right passphrase.' }
  }
}

$android = -not $SkipAndroid -and -not $AddMac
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
if (($Publish -or $AddMac) -and -not (Have gh)) { Fail 'Publishing needs the GitHub CLI: install it from https://cli.github.com, run "gh auth login", then run this again.' }
if ($Publish -or $AddMac) {
  gh auth status 2>$null | Out-Null
  if ($LASTEXITCODE -ne 0) { Fail 'The GitHub CLI is not signed in. Run "gh auth login" and run this again.' }
}

# ------------------------------------------------------------------ -AddMac: the macOS installers
# GitHub builds them after a release is out (.github/workflows/mac.yml), but cannot put them in the
# feed: the feed is signed, and the key is only here. This adds them and signs the feed again.
if ($AddMac) {
  if (-not $Version) { Fail 'Which release? Add -Version <version> (and -Channel beta for a beta).' }
  if (-not (Test-Path 'node_modules\@noble\curves')) { Run npm @('ci') }
  Step "Adding the macOS installers of $Version to the $Channel feed"
  $macDir = Join-Path $env:TEMP "dexconnect-mac-$Version"
  Remove-Item -Recurse -Force $macDir -ErrorAction SilentlyContinue
  New-Item -ItemType Directory -Force $macDir | Out-Null
  Run gh @('release', 'download', "v$Version", '--repo', $PublicRepo, '--dir', $macDir, '-p', "DexterityConnect-$Version-mac-arm64.dmg", '-p', "DexterityConnect-$Version-mac-x64.dmg")
  foreach ($cpu in 'arm64', 'x64') { if (-not (Test-Path (Join-Path $macDir "DexterityConnect-$Version-mac-$cpu.dmg"))) { Fail "The release has no macOS installer for $cpu yet. Wait for the mac workflow to finish (Actions -> mac)." } }

  # The release page is not proof of what they are: anyone who can write to it can swap a file. The mac
  # workflow's own run in the source repository recorded their SHA-256 (artifact mac-sha256), so they must
  # match that, from a run of the workflow on main, for the commit this release was built from. The workflow
  # itself must be the one in this checkout: otherwise whoever can push to main could have it record anything.
  Step 'Checking them against the run that built them'
  $recorded = Join-Path $Out "$Version\feed\commit.txt"
  if (-not $Commit -and (Test-Path -LiteralPath $recorded)) { $Commit = (Get-Content -LiteralPath $recorded -Raw).Trim() }
  if ($Commit -notmatch '^[0-9a-f]{40}$') { Fail "Which commit was $Version built from? This PC has no record of it ($recorded). Add -Commit <the full 40-character commit>, from the PC that built it." }
  if ((git config --get remote.origin.url) -notmatch 'github\.com[:/]([^/]+/[^/]+?)(\.git)?/?$') { Fail 'The source repository (git remote origin) is not on GitHub, so the mac workflow cannot be checked.' }
  $source = $Matches[1]
  Run git @('fetch', '-q', 'origin', '+refs/heads/main:refs/remotes/origin/main')
  $json = gh run list --repo $source --workflow mac.yml --branch main --event workflow_dispatch --status success --limit 100 --json 'databaseId,displayTitle,headSha'
  if ($LASTEXITCODE -ne 0) { Fail "Could not read the workflow runs of $source. The GitHub CLI must be signed in as an account that can read it." }
  $macRunId = $null; $changed = $false
  foreach ($r in ($json | Out-String | ConvertFrom-Json)) {
    if ($r.displayTitle -cne "mac $Version" -or $r.headSha -notmatch '^[0-9a-f]{40}$') { continue }
    git merge-base --is-ancestor $r.headSha refs/remotes/origin/main
    if ($LASTEXITCODE -ne 0) { continue }
    git diff --quiet $r.headSha HEAD -- .github/workflows/mac.yml
    if ($LASTEXITCODE -eq 0) { $macRunId = $r.databaseId; break }
    $changed = $true
  }
  if (-not $macRunId -and $changed) { Fail "The mac workflow that built $Version is not the one in this checkout (.github/workflows/mac.yml). See what changed on main, update this checkout when it is right, and run this again." }
  if (-not $macRunId) { Fail "No finished run of the mac workflow for $Version was found in $source (Actions -> mac). Run it again for this release:  gh workflow run mac.yml --ref main -f version=$Version -f channel=$Channel -f commit=$Commit" }
  $recordDir = Join-Path $env:TEMP "dexconnect-mac-record-$Version"
  Remove-Item -Recurse -Force $recordDir -ErrorAction SilentlyContinue
  gh run download $macRunId --repo $source -n mac-sha256 --dir $recordDir
  if ($LASTEXITCODE -ne 0) { Fail "Run $macRunId has no record of what it built (GitHub keeps it for 90 days). Run the mac workflow again for $Version, then this." }
  Run node @('scripts/release/check-mac.mjs', '--record', (Join-Path $recordDir 'mac-sha256.json'), '--dir', $macDir, '--version', $Version, '--commit', $Commit)

  $macFeed = Join-Path $env:TEMP "dexconnect-feed-$Version"
  Get-Feed $macFeed
  $feedFile = Join-Path $macFeed "$Channel.json"
  $replace = if ($ReplaceMac) { @('--replace') } else { @() }
  Sign (@('--add-to', $feedFile, '--dir', $macDir, '--channel', $Channel, '--version', $Version,
    '--base-url', "https://github.com/$PublicRepo/releases/download/v$Version", '--key-file', $UpdateKey, '--out', $feedFile) + $replace)
  git -C $macFeed add "$Channel.json"
  git -C $macFeed diff --cached --quiet
  if ($LASTEXITCODE -eq 0) { Write-Host 'The feed already has them.' -ForegroundColor Green; exit 0 }
  Push-Feed $macFeed "${Channel}: $Version macOS installers"
  # jsDelivr keeps the feed for up to 12 hours: ask it to fetch it again (best effort)
  try { Invoke-WebRequest -UseBasicParsing -TimeoutSec 20 "https://purge.jsdelivr.net/gh/$PublicRepo@update-feed/$Channel.json" | Out-Null } catch { }
  Write-Host "Macs now update themselves to $Version." -ForegroundColor Green
  exit 0
}

# version: major.minor from the app, then the date and hour, so every build is newer than the last
if (-not $Version) {
  $base = (node -p "require('./apps/desktop/package.json').version.split('.').slice(0,2).join('.')").Trim()
  $Version = "$base.$((Get-Date).ToString('yyMMddHH'))"
}
$build = [int]($Version.Split('.')[-1])
$dest = Join-Path $Out $Version
New-Item -ItemType Directory -Force $dest | Out-Null
Write-Host "Version $Version ($Channel) from $branch @ $shortCommit -> $dest"

# ------------------------------------------------------------------ build
Step 'Installing dependencies (npm ci)'
Run npm @('ci')

if (-not $SkipTests) {
  Step 'Typecheck and tests'
  Run npm @('run', 'typecheck')
  Run npm @('test')
}

Step 'Office language model engine (llama.cpp)'
# llama.cpp's llama-server (MIT, CPU build), pinned and checked: beside the hub, and with the Windows
# app, which runs it for the hub on the PC an administrator chose (Control room > Policies > Rooms)
$llamaTag = 'b12662'
$llamaZip = Join-Path $env:TEMP "llama-$llamaTag-bin-win-cpu-x64.zip"
Invoke-WebRequest -UseBasicParsing -Uri "https://github.com/ggml-org/llama.cpp/releases/download/$llamaTag/llama-$llamaTag-bin-win-cpu-x64.zip" -OutFile $llamaZip
if ((Get-FileHash -LiteralPath $llamaZip -Algorithm SHA256).Hash -ne 'D5C0E9E1C1930B6AFBEE0CD015641A191C964FFF5D210D9BAD37A34CA1C86F2F') { throw "llama.cpp $llamaTag does not match its recorded SHA-256" }
$llamaDir = Join-Path $env:TEMP "llama-$llamaTag"
Remove-Item -Recurse -Force $llamaDir -ErrorAction SilentlyContinue
Expand-Archive -Force -LiteralPath $llamaZip -DestinationPath $llamaDir
$llamaApp = 'apps/desktop/build/llama'
New-Item -ItemType Directory -Force $llamaApp | Out-Null
foreach ($n in @('llama-server.exe', 'llama-server-impl.dll', 'llama.dll', 'llama-common.dll', 'mtmd.dll', 'libomp.dll', 'LICENSE-LLVM-OpenMP')) { Copy-Item (Join-Path $llamaDir $n) $llamaApp }
Get-ChildItem -LiteralPath $llamaDir -Filter 'ggml*.dll' | Copy-Item -Destination $llamaApp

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
# the office language model's engine, unpacked above; the program folder stays flat (self-update keeps
# a copy of its files), so it sits beside the hub
Copy-Item (Join-Path $llamaApp '*') $pkg
Copy-Item apps/hub/packaging/* $pkg
# the service wrapper (WinSW, MIT), pinned and checked: it runs as the SYSTEM service
$winsw = Join-Path $pkg 'DexterityConnectHubService.exe'
Invoke-WebRequest -UseBasicParsing -Uri 'https://github.com/winsw/winsw/releases/download/v2.12.0/WinSW-x64.exe' -OutFile $winsw
if ((Get-FileHash -LiteralPath $winsw -Algorithm SHA256).Hash -ne '05B82D46AD331CC16BDC00DE5C6332C1EF818DF8CEEFCD49C726553209B3A0DA') { throw 'WinSW v2.12.0 does not match its recorded SHA-256' }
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
# what -AddMac later holds the macOS installers to
New-Item -ItemType Directory -Force $feedDir | Out-Null
Set-Content -LiteralPath (Join-Path $feedDir 'commit.txt') -Value (git rev-parse HEAD).Trim() -Encoding ascii
if ($haveKey) {
  Sign @('--dir', $dest, '--channel', $Channel, '--version', $Version,
    '--base-url', "https://github.com/$PublicRepo/releases/download/v$Version", '--notes-file', $notes, '--key-file', $UpdateKey, '--out', (Join-Path $feedDir "$Channel.json"))
} else {
  Run node @('scripts/release/make-feed.mjs', '--dir', $dest, '--sums-only')
  Write-Host "No update feed was written: it was not signed with the update signing key ($UpdateKey). The files can be tried, but not published from here." -ForegroundColor Yellow
}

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
Get-Feed $feedRepo
Copy-Item (Join-Path $feedDir "$Channel.json") (Join-Path $feedRepo "$Channel.json") -Force
Push-Feed $feedRepo "${Channel}: $Version"

# macOS installers: this PC cannot build them, so GitHub does (.github/workflows/mac.yml) from this
# same commit and adds them to the release; -AddMac then adds them to the feed. Only when the commit is on GitHub and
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
Write-Host "For Macs: when the mac workflow has finished, run:  Build-Release.cmd -AddMac -Version $Version -Channel $Channel" -ForegroundColor Yellow
