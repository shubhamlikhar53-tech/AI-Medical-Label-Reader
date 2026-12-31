param(
    [switch]$Quiet
)

$ErrorActionPreference = 'Stop'

function Show-InfoDialog {
    param([string]$Message, [string]$Title = 'AI Medical Label Reader')
    if ($Quiet) { return }
    try {
        Add-Type -AssemblyName System.Windows.Forms -ErrorAction Stop
        [System.Windows.Forms.MessageBox]::Show(
            $Message,
            $Title,
            [System.Windows.Forms.MessageBoxButtons]::OK,
            [System.Windows.Forms.MessageBoxIcon]::Information
        ) | Out-Null
    } catch {
        Write-Host $Message
    }
}

function Show-ErrorDialog {
    param([string]$Message, [string]$Title = 'AI Medical Label Reader - Shortcut Error')
    if ($Quiet) {
        Write-Error $Message
        return
    }
    try {
        Add-Type -AssemblyName System.Windows.Forms -ErrorAction Stop
        [System.Windows.Forms.MessageBox]::Show(
            $Message,
            $Title,
            [System.Windows.Forms.MessageBoxButtons]::OK,
            [System.Windows.Forms.MessageBoxIcon]::Error
        ) | Out-Null
    } catch {
        Write-Error $Message
    }
}

try {
    $LauncherDir = $PSScriptRoot
    $ProjectRoot = Split-Path -Parent $LauncherDir
    $StartScript = Join-Path $LauncherDir 'start.ps1'
    $IconFile = Join-Path $LauncherDir 'app.ico'

    if (-not (Test-Path -LiteralPath $StartScript)) {
        throw "Launcher script not found at: $StartScript"
    }
    if (-not (Test-Path -LiteralPath $IconFile)) {
        throw "Application icon not found at: $IconFile"
    }

    $DesktopDir = [Environment]::GetFolderPath('Desktop')
    if ([string]::IsNullOrWhiteSpace($DesktopDir)) {
        $DesktopDir = Join-Path $env:USERPROFILE 'Desktop'
    }
    if (-not (Test-Path -LiteralPath $DesktopDir)) {
        throw "Windows Desktop folder could not be located at: $DesktopDir"
    }

    $PowerShellExe = Join-Path $env:WINDIR 'System32\WindowsPowerShell\v1.0\powershell.exe'
    if (-not (Test-Path -LiteralPath $PowerShellExe)) {
        $PowerShellExe = (Get-Command powershell.exe -ErrorAction Stop).Source
    }

    $ShortcutPath = Join-Path $DesktopDir 'AI Medical Label Reader.lnk'
    $WshShell = New-Object -ComObject WScript.Shell
    $Shortcut = $WshShell.CreateShortcut($ShortcutPath)
    $Shortcut.TargetPath = $PowerShellExe
    $Shortcut.Arguments = "-NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File `"$StartScript`""
    $Shortcut.WorkingDirectory = $ProjectRoot
    $Shortcut.IconLocation = "$IconFile,0"
    $Shortcut.WindowStyle = 7
    $Shortcut.Description = 'Launch AI Medical Label Reader at http://localhost:3004'
    $Shortcut.Save()

    Write-Output "Desktop shortcut created: $ShortcutPath"
    Show-InfoDialog -Message "Desktop shortcut created successfully:`n`n$ShortcutPath`n`nDouble-click 'AI Medical Label Reader' on your Desktop to launch http://localhost:3004."
} catch {
    Show-ErrorDialog -Message "Failed to create Windows Desktop shortcut:`n$($_.Exception.Message)"
    exit 1
}
