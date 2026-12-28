# Builds Launchpad.exe (the Windows host: starts the app, draws its window with WebView2) from launcher\Launcher.cs
# with the C# compiler that is part of Windows. Only needed again after changing Launcher.cs or launchpad.ico.
# WebView2's files (Microsoft.Web.WebView2 from NuGet, the net462 and win-x64 parts) stay in launcher\webview2-sdk.
$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
$sdk = Join-Path $PSScriptRoot 'webview2-sdk'
$csc = Join-Path $env:WINDIR 'Microsoft.NET\Framework64\v4.0.30319\csc.exe'
if (-not (Test-Path $csc)) { throw "The C# compiler was not found at $csc" }
& $csc /nologo /target:exe /platform:x64 /optimize+ "/out:$PSScriptRoot\respawn.exe" "$PSScriptRoot\Respawn.cs"   # restarts keep the app under Launchpad.exe
if ($LASTEXITCODE -ne 0) { throw "The build of respawn.exe failed." }
& $csc /nologo /target:winexe /platform:x64 /optimize+ "/out:$root\Launchpad.exe" "/win32icon:$root\launchpad.ico" /r:System.Windows.Forms.dll /r:System.Drawing.dll "/r:$sdk\Microsoft.Web.WebView2.Core.dll" "/r:$sdk\Microsoft.Web.WebView2.WinForms.dll" "$PSScriptRoot\Launcher.cs"
if ($LASTEXITCODE -ne 0) { throw "The build failed." }
Get-Item "$root\Launchpad.exe" | Select-Object Name, Length, LastWriteTime
