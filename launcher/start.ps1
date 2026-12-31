$ErrorActionPreference = 'Stop'

$Port = 3004
$TargetUrl = "http://localhost:$Port"
$HealthUrl = "http://127.0.0.1:$Port/api/health"
$FrontendProbeUrl = "http://127.0.0.1:$Port/"
$AppIdentity = 'AI Medical Label Reader'

$LauncherDir = $PSScriptRoot
$ProjectRoot = Split-Path -Parent $LauncherDir
$PidFile = Join-Path $LauncherDir '.server.pid'
$ServerOutLog = Join-Path $LauncherDir 'server.log'
$ServerErrLog = Join-Path $LauncherDir 'server.err.log'
$SetupLog = Join-Path $LauncherDir 'setup.log'
$SetupErrLog = Join-Path $LauncherDir 'setup.err.log'
$DataDir = Join-Path $ProjectRoot 'data'
$ShortcutScript = Join-Path $LauncherDir 'create-shortcut.ps1'

function Show-ErrorPopup {
    param(
        [string]$Message,
        [string]$Title = 'AI Medical Label Reader - Startup Error'
    )
    try {
        Add-Type -AssemblyName System.Windows.Forms -ErrorAction Stop
        [System.Windows.Forms.MessageBox]::Show(
            $Message,
            $Title,
            [System.Windows.Forms.MessageBoxButtons]::OK,
            [System.Windows.Forms.MessageBoxIcon]::Error
        ) | Out-Null
    } catch {
        try {
            $shell = New-Object -ComObject WScript.Shell
            $shell.Popup($Message, 0, $Title, 16) | Out-Null
        } catch {
            Write-Error $Message
        }
    }
}

function Resolve-NodeExecutable {
    $cmd = Get-Command node -ErrorAction SilentlyContinue
    if ($cmd -and $cmd.Source) {
        return $cmd.Source
    }
    $candidates = @(
        (Join-Path $env:ProgramFiles 'nodejs\node.exe'),
        (Join-Path ${env:ProgramFiles(x86)} 'nodejs\node.exe'),
        (Join-Path $env:LOCALAPPDATA 'Programs\nodejs\node.exe')
    )
    foreach ($candidate in $candidates) {
        if ($candidate -and (Test-Path -LiteralPath $candidate)) {
            return $candidate
        }
    }
    return $null
}

function Resolve-NpmExecutable {
    param([string]$NodeExe)
    $cmd = Get-Command npm.cmd -ErrorAction SilentlyContinue
    if ($cmd -and $cmd.Source) {
        return $cmd.Source
    }
    $cmdPlain = Get-Command npm -ErrorAction SilentlyContinue
    if ($cmdPlain -and $cmdPlain.Source) {
        return $cmdPlain.Source
    }
    if ($NodeExe) {
        $nodeDir = Split-Path -Parent $NodeExe
        $siblingNpm = Join-Path $nodeDir 'npm.cmd'
        if (Test-Path -LiteralPath $siblingNpm) {
            return $siblingNpm
        }
    }
    return $null
}

function Test-DependenciesReady {
    param([string]$RootDir)
    $nodeModulesDir = Join-Path $RootDir 'node_modules'
    if (-not (Test-Path -LiteralPath $nodeModulesDir)) {
        return $false
    }

    $requiredMarkers = @(
        'tsx\dist\cli.mjs',
        'better-sqlite3\package.json',
        'vite\package.json',
        '@vitejs\plugin-react\package.json',
        '@tailwindcss\vite\package.json',
        'esbuild\package.json',
        'express\package.json',
        'tesseract.js\package.json',
        '@techstark\opencv-js\package.json',
        'jspdf\package.json'
    )

    foreach ($marker in $requiredMarkers) {
        if (-not (Test-Path -LiteralPath (Join-Path $nodeModulesDir $marker))) {
            return $false
        }
    }

    # Reject stale or partially upgraded installs. These exact versions are
    # pinned in package.json and package-lock.json to prevent peer drift.
    $expectedVersions = @{
        'vite' = '8.4.4'
        '@vitejs/plugin-react' = '6.3.1'
        'typescript' = '7.0.2'
        'esbuild' = '0.28.2'
    }
    foreach ($packageName in $expectedVersions.Keys) {
        $packageJsonPath = Join-Path $nodeModulesDir ($packageName + '\package.json')
        try {
            $installed = Get-Content -LiteralPath $packageJsonPath -Raw -Encoding UTF8 | ConvertFrom-Json
            if ($installed.version -ne $expectedVersions[$packageName]) {
                return $false
            }
        } catch {
            return $false
        }
    }
    return $true
}

function Test-ValidPackageLock {
    param([string]$LockFilePath)
    if (-not (Test-Path -LiteralPath $LockFilePath)) {
        return $false
    }
    try {
        $raw = Get-Content -LiteralPath $LockFilePath -Raw -Encoding UTF8 -ErrorAction Stop
        if ([string]::IsNullOrWhiteSpace($raw)) {
            return $false
        }
        $parsed = $raw | ConvertFrom-Json -ErrorAction Stop
        if (-not $parsed.lockfileVersion -or [int]$parsed.lockfileVersion -lt 2) {
            return $false
        }
        if (-not $parsed.packages -or ($parsed.packages.PSObject.Properties.Name.Count -eq 0)) {
            return $false
        }
        return $true
    } catch {
        return $false
    }
}

function Test-TcpPortOccupied {
    param([int]$CheckPort)
    foreach ($addr in @('127.0.0.1', '::1')) {
        $client = $null
        try {
            $ip = [System.Net.IPAddress]::Parse($addr)
            $client = New-Object System.Net.Sockets.TcpClient($ip.AddressFamily)
            $iar = $client.BeginConnect($ip, $CheckPort, $null, $null)
            $connected = $iar.AsyncWaitHandle.WaitOne(350, $false)
            if ($connected -and $client.Connected) {
                $client.EndConnect($iar)
                return $true
            }
        } catch {
            # Not listening on this address family
        } finally {
            if ($client) { $client.Dispose() }
        }
    }

    if (Get-Command Get-NetTCPConnection -ErrorAction SilentlyContinue) {
        try {
            $listeners = Get-NetTCPConnection -LocalPort $CheckPort -State Listen -ErrorAction SilentlyContinue
            if ($listeners) {
                return $true
            }
        } catch {
            # Ignore permission errors
        }
    }
    return $false
}

function Get-AppHealth {
    foreach ($url in @($HealthUrl, "http://localhost:$Port/api/health")) {
        try {
            $resp = Invoke-WebRequest -UseBasicParsing -Uri $url -TimeoutSec 2 -ErrorAction Stop
            if ($resp.StatusCode -eq 200 -and $resp.Content) {
                $json = $resp.Content | ConvertFrom-Json
                return $json
            }
        } catch {
            # Server not answering as AI Medical Label Reader yet
        }
    }
    return $null
}

function Test-FrontendReady {
    foreach ($url in @($FrontendProbeUrl, "$TargetUrl/")) {
        try {
            $resp = Invoke-WebRequest -UseBasicParsing -Uri $url -TimeoutSec 2 -ErrorAction Stop
            if ($resp.StatusCode -eq 200) {
                return $true
            }
        } catch {
            # Try next host
        }
    }
    return $false
}

function Open-AppBrowser {
    Start-Process $TargetUrl
}

function Ensure-DesktopShortcut {
    try {
        $desktopDir = [Environment]::GetFolderPath('Desktop')
        if ([string]::IsNullOrWhiteSpace($desktopDir)) {
            $desktopDir = Join-Path $env:USERPROFILE 'Desktop'
        }
        $shortcutPath = Join-Path $desktopDir 'AI Medical Label Reader.lnk'
        if (-not (Test-Path -LiteralPath $shortcutPath) -and (Test-Path -LiteralPath $ShortcutScript)) {
            & $ShortcutScript -Quiet
        }
    } catch {
        # Non-fatal if desktop shortcut cannot be written in restricted environments
    }
}

$MutexCreated = $false
$Mutex = $null
$HasMutex = $false

try {
    Set-Location -LiteralPath $ProjectRoot

    # 1. Verify project structure
    $PackageJsonPath = Join-Path $ProjectRoot 'package.json'
    $PackageLockPath = Join-Path $ProjectRoot 'package-lock.json'
    $ServerEntryPath = Join-Path $ProjectRoot 'server.ts'
    if (-not (Test-Path -LiteralPath $PackageJsonPath) -or -not (Test-Path -LiteralPath $ServerEntryPath)) {
        Show-ErrorPopup -Message "Project files were not found in:`n$ProjectRoot`n`nExpected package.json and server.ts."
        exit 1
    }

    # 2. Ensure Desktop shortcut exists on first run
    Ensure-DesktopShortcut

    # 3. Single-startup mutex prevents race conditions on rapid double-clicks
    $Mutex = New-Object System.Threading.Mutex($false, 'Local\AIMedicalLabelReader_Launcher_3004', [ref]$MutexCreated)
    try {
        $HasMutex = $Mutex.WaitOne(12000)
    } catch [System.Threading.AbandonedMutexException] {
        $HasMutex = $true
    }

    # 4. Check if AI Medical Label Reader is already healthy on port 3004
    $existingHealth = Get-AppHealth
    if ($existingHealth -and $existingHealth.status -eq 'ok' -and $existingHealth.application -eq $AppIdentity) {
        Open-AppBrowser
        exit 0
    }

    # 5. If port 3004 is occupied by an unrelated app, refuse to switch ports or kill it
    if (Test-TcpPortOccupied -CheckPort $Port) {
        Show-ErrorPopup -Message "Port $Port is already occupied by another application.`n`nAI Medical Label Reader is strictly configured to run on $TargetUrl and will not switch ports or stop unrelated programs.`n`nPlease close the application using port $Port and try again."
        exit 1
    }

    # 6. Verify Node.js (>= 20) and npm
    $NodeExe = Resolve-NodeExecutable
    if (-not $NodeExe) {
        Show-ErrorPopup -Message "Node.js was not found on this computer.`n`nPlease install Node.js 22 LTS (or 20.19+) from https://nodejs.org and try again."
        exit 1
    }

    $nodeVersionRaw = (& $NodeExe -v 2>$null).Trim()
    if ($nodeVersionRaw -match '^v?(\d+)\.(\d+)\.') {
        $majorVersion = [int]$Matches[1]
        $minorVersion = [int]$Matches[2]
        if ($majorVersion -lt 20 -or ($majorVersion -eq 20 -and $minorVersion -lt 19)) {
            Show-ErrorPopup -Message "Node.js $nodeVersionRaw is installed, but Node.js 20.19+ (recommended: 22 LTS) is required.`n`nPlease update Node.js from https://nodejs.org and try again."
            exit 1
        }
    }

    $NpmExe = Resolve-NpmExecutable -NodeExe $NodeExe
    if (-not $NpmExe) {
        Show-ErrorPopup -Message "npm was not found alongside Node.js ($NodeExe).`n`nPlease reinstall Node.js (with npm included) and try again."
        exit 1
    }

    # 7. Ensure local persistent SQLite directory exists
    if (-not (Test-Path -LiteralPath $DataDir)) {
        New-Item -ItemType Directory -Path $DataDir -Force | Out-Null
    }

    # 8. Install dependencies ONLY when node_modules is missing or incomplete
    if (-not (Test-DependenciesReady -RootDir $ProjectRoot)) {
        $nodeBinDir = Split-Path -Parent $NodeExe
        if ($env:PATH -notlike "*$nodeBinDir*") {
            $env:PATH = "$nodeBinDir;$env:PATH"
        }

        $useCi = Test-ValidPackageLock -LockFilePath $PackageLockPath
        $npmSubCommand = if ($useCi) { 'ci' } else { 'install' }
        $installArgs = @($npmSubCommand, '--no-audit', '--no-fund', '--prefer-offline', '--fetch-retries=5', '--fetch-timeout=120000')

        if (Test-Path -LiteralPath $SetupLog) {
            Remove-Item -LiteralPath $SetupLog -Force -ErrorAction SilentlyContinue
        }
        if (Test-Path -LiteralPath $SetupErrLog) {
            Remove-Item -LiteralPath $SetupErrLog -Force -ErrorAction SilentlyContinue
        }

        $installProc = Start-Process -FilePath $NpmExe `
            -ArgumentList $installArgs `
            -WorkingDirectory $ProjectRoot `
            -WindowStyle Hidden `
            -RedirectStandardOutput $SetupLog `
            -RedirectStandardError $SetupErrLog `
            -Wait `
            -PassThru

        $installSucceeded = ($installProc -and $installProc.ExitCode -eq 0 -and (Test-DependenciesReady -RootDir $ProjectRoot))
        if (-not $installSucceeded) {
            $exitCodeText = if ($installProc) { "$($installProc.ExitCode)" } else { 'unknown' }
            $errSnippet = ''
            if (Test-Path -LiteralPath $SetupErrLog) {
                $errSnippet = (Get-Content -LiteralPath $SetupErrLog -Tail 12 -ErrorAction SilentlyContinue) -join "`n"
            }
            if ([string]::IsNullOrWhiteSpace($errSnippet) -and (Test-Path -LiteralPath $SetupLog)) {
                $errSnippet = (Get-Content -LiteralPath $SetupLog -Tail 10 -ErrorAction SilentlyContinue) -join "`n"
            }

            $hint = 'Ensure internet access is available for first-time setup and close any editors locking node_modules. The launcher uses the committed lockfile and pinned Vite/React plugin versions.'
            if ($errSnippet -match 'ERESOLVE') {
                $hint = 'npm reported a dependency-tree conflict (ERESOLVE). This project pins Vite 8.4.4 and @vitejs/plugin-react 6.3.1 as a compatible pair. Check that package.json and package-lock.json were both extracted from this same ZIP; do not use --force or --legacy-peer-deps.'
            } elseif ($errSnippet -match 'ENOTFOUND|ECONNRESET|ETIMEDOUT|EAI_AGAIN') {
                $hint = 'Network connection error while downloading npm packages. Check internet access and try again.'
            } elseif ($errSnippet -match 'EACCES|EPERM|EBUSY') {
                $hint = 'File permission or lock error (EBUSY/EPERM). Close terminals or tools using this folder and retry.'
            }

            Show-ErrorPopup -Message "Automatic dependency installation (npm $npmSubCommand) failed with exit code $exitCodeText.`n`n$hint`n`nLog: $SetupErrLog`n`n$errSnippet"
            exit 1
        }
    }

    $TsxCliPath = Join-Path $ProjectRoot 'node_modules\tsx\dist\cli.mjs'

    # 9. Clean stale PID file if present
    if (Test-Path -LiteralPath $PidFile) {
        Remove-Item -LiteralPath $PidFile -Force -ErrorAction SilentlyContinue
    }

    # 10. Launch Express + Vite backend/frontend server in background on strict port 3004
    $env:PORT = "$Port"
    $env:NODE_ENV = 'development'

    $serverArgs = "`"$TsxCliPath`" `"$ServerEntryPath`" --port $Port"
    $serverProc = Start-Process -FilePath $NodeExe `
        -ArgumentList $serverArgs `
        -WorkingDirectory $ProjectRoot `
        -WindowStyle Hidden `
        -RedirectStandardOutput $ServerOutLog `
        -RedirectStandardError $ServerErrLog `
        -PassThru

    if (-not $serverProc -or -not $serverProc.Id) {
        Show-ErrorPopup -Message 'Failed to start the background server process.'
        exit 1
    }

    Set-Content -LiteralPath $PidFile -Value "$($serverProc.Id)" -Encoding ASCII

    # 11. Poll /api/health and frontend / until ready (up to 45 seconds)
    $ready = $false
    for ($attempt = 0; $attempt -lt 90; $attempt++) {
        Start-Sleep -Milliseconds 500
        $serverProc.Refresh()
        if ($serverProc.HasExited) {
            break
        }

        $health = Get-AppHealth
        if ($health -and $health.status -eq 'ok' -and $health.application -eq $AppIdentity -and $health.database -eq 'connected') {
            if (Test-FrontendReady) {
                $ready = $true
                break
            }
        }
    }

    if (-not $ready) {
        $exitMsg = 'The server did not become ready within 45 seconds.'
        $serverProc.Refresh()
        if ($serverProc.HasExited) {
            $exitMsg = "The server exited unexpectedly (exit code $($serverProc.ExitCode))."
        } else {
            try { Stop-Process -Id $serverProc.Id -Force -ErrorAction SilentlyContinue } catch {}
        }
        Remove-Item -LiteralPath $PidFile -Force -ErrorAction SilentlyContinue

        $logTail = ''
        if (Test-Path -LiteralPath $ServerErrLog) {
            $logTail = (Get-Content -LiteralPath $ServerErrLog -Tail 10 -ErrorAction SilentlyContinue) -join "`n"
        }
        if ($logTail -match 'EADDRINUSE|already occupied') {
            Show-ErrorPopup -Message "Port $Port is already occupied. AI Medical Label Reader cannot start on another port.`n`n$logTail"
        } else {
            Show-ErrorPopup -Message "$exitMsg`n`nLog details ($ServerErrLog):`n$logTail"
        }
        exit 1
    }

    # 12. Open http://localhost:3004 once in default browser and leave background server running
    Open-AppBrowser
    exit 0
} catch {
    Show-ErrorPopup -Message "Unexpected launcher error:`n$($_.Exception.Message)"
    exit 1
} finally {
    if ($HasMutex -and $Mutex) {
        try { $Mutex.ReleaseMutex() } catch {}
    }
    if ($Mutex) {
        $Mutex.Dispose()
    }
}
