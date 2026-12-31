param(
    [switch]$Silent
)

$ErrorActionPreference = 'Stop'

$Port = 3004
$AppIdentity = 'AI Medical Label Reader'
$LauncherDir = $PSScriptRoot
$ProjectRoot = Split-Path -Parent $LauncherDir
$PidFile = Join-Path $LauncherDir '.server.pid'

function Write-Status {
    param([string]$Text)
    if (-not $Silent) {
        Write-Output $Text
    }
}

function Get-VerifiedServerPidFromHealth {
    foreach ($url in @("http://127.0.0.1:$Port/api/health", "http://localhost:$Port/api/health")) {
        try {
            $resp = Invoke-WebRequest -UseBasicParsing -Uri $url -TimeoutSec 2 -ErrorAction Stop
            if ($resp.StatusCode -eq 200 -and $resp.Content) {
                $json = $resp.Content | ConvertFrom-Json
                if ($json.application -eq $AppIdentity -and $json.pid) {
                    return [int]$json.pid
                }
            }
        } catch {
            # Ignore when unreachable
        }
    }
    return $null
}

function Test-IsProjectServerProcess {
    param([int]$ProcessId)
    try {
        $proc = Get-Process -Id $ProcessId -ErrorAction Stop
        if ($proc.ProcessName -notmatch '^node') {
            return $false
        }
        $cimProc = Get-CimInstance Win32_Process -Filter "ProcessId = $ProcessId" -ErrorAction SilentlyContinue
        if ($cimProc -and $cimProc.CommandLine) {
            if ($cimProc.CommandLine -like '*server.ts*' -and $cimProc.CommandLine -like "*$ProjectRoot*") {
                return $true
            }
            if ($cimProc.CommandLine -like '*tsx*' -and $cimProc.CommandLine -like '*server.ts*' -and $cimProc.CommandLine -like "*$Port*") {
                return $true
            }
        }
    } catch {
        return $false
    }
    return $false
}

$targetPids = New-Object System.Collections.Generic.List[int]

# 1. Check health endpoint first to confirm AI Medical Label Reader identity and PID
$healthPid = Get-VerifiedServerPidFromHealth
if ($healthPid) {
    $targetPids.Add($healthPid)
}

# 2. Check tracked PID file and verify it belongs to this project
if (Test-Path -LiteralPath $PidFile) {
    $rawPid = (Get-Content -LiteralPath $PidFile -ErrorAction SilentlyContinue | Select-Object -First 1)
    $parsedPid = 0
    if ($rawPid -and [int]::TryParse($rawPid.Trim(), [ref]$parsedPid) -and $parsedPid -gt 0) {
        if ((Test-IsProjectServerProcess -ProcessId $parsedPid) -and -not $targetPids.Contains($parsedPid)) {
            $targetPids.Add($parsedPid)
        }
    }
}

if ($targetPids.Count -eq 0) {
    if (Test-Path -LiteralPath $PidFile) {
        Remove-Item -LiteralPath $PidFile -Force -ErrorAction SilentlyContinue
    }
    Write-Status "AI Medical Label Reader is not currently running on port $Port."
    exit 0
}

foreach ($serverPid in $targetPids) {
    try {
        $proc = Get-Process -Id $serverPid -ErrorAction SilentlyContinue
        if ($proc) {
            # Stop the verified Node server process tree cleanly
            & taskkill.exe /PID $serverPid /T /F 2>$null | Out-Null
            if ($LASTEXITCODE -ne 0) {
                Stop-Process -Id $serverPid -Force -ErrorAction SilentlyContinue
            }
            Write-Status "Stopped AI Medical Label Reader background server (PID $serverPid)."
        }
    } catch {
        Write-Status "Could not stop PID ${serverPid}: $($_.Exception.Message)"
    }
}

if (Test-Path -LiteralPath $PidFile) {
    Remove-Item -LiteralPath $PidFile -Force -ErrorAction SilentlyContinue
}

# Confirm port 3004 health endpoint is no longer active
Start-Sleep -Milliseconds 300
$remaining = Get-VerifiedServerPidFromHealth
if ($remaining) {
    Write-Error "Failed to stop AI Medical Label Reader process (PID $remaining) on port $Port."
    exit 1
}

Write-Status "Port $Port is now free. Persistent SQLite data remains saved in: $(Join-Path $ProjectRoot 'data\medical_labels.db')"
exit 0
