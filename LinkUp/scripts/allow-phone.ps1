# Run from an Administrator PowerShell only if phone access is blocked.
# Restricts inbound access to this Node executable, TCP 3000 and LocalSubnet.
$ErrorActionPreference = 'Stop'
$nodeProgram = (Get-Command node.exe).Source
$existing = Get-NetFirewallRule -DisplayName 'LinkUp local Wi-Fi TCP 3000' -ErrorAction SilentlyContinue
if (-not $existing) {
    New-NetFirewallRule -DisplayName 'LinkUp local Wi-Fi TCP 3000' -Direction Inbound -Action Allow -Protocol TCP -LocalPort 3000 -Program $nodeProgram -RemoteAddress LocalSubnet -Profile Any | Out-Null
}
Write-Output 'LinkUp local Wi-Fi firewall rule is ready. The firewall remains enabled.'
