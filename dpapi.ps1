param(
  [Parameter(Mandatory = $true)]
  [ValidateSet("protect", "unprotect")]
  [string]$Mode
)

$ErrorActionPreference = "Stop"
Add-Type -AssemblyName System.Security

$b64 = [Console]::In.ReadToEnd()
if (-not $b64) {
  throw "No DPAPI input was provided."
}

$bytes = [Convert]::FromBase64String($b64.Trim())
$scope = [System.Security.Cryptography.DataProtectionScope]::CurrentUser

if ($Mode -eq "protect") {
  $out = [System.Security.Cryptography.ProtectedData]::Protect($bytes, $null, $scope)
} else {
  $out = [System.Security.Cryptography.ProtectedData]::Unprotect($bytes, $null, $scope)
}

[Console]::Out.Write([Convert]::ToBase64String($out))
