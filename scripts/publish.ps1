[CmdletBinding()]
param(
  [Parameter(Mandatory)][ValidatePattern('^(frontend|cloud_[A-Za-z0-9_-]{1,64})$')][string]$Scope,
  [Parameter(Mandatory)][ValidatePattern('^[a-zA-Z0-9_.-]{1,64}$')][string]$Version,
  [string]$Description,
  [string]$InitialBase = 'HEAD^',
  [string]$WechatCli = $env:WECHAT_DEVTOOLS_CLI,
  [scriptblock]$Deploy,
  [switch]$RetryNotes,
  [switch]$QueueOnly
)
$ErrorActionPreference = 'Stop'
$root = (Resolve-Path (Join-Path $PSScriptRoot '..')).Path
function Git-Value([string[]]$Arguments) {
  $value = & git -c "safe.directory=$($root.Replace('\','/'))" -C $root @Arguments
  if ($LASTEXITCODE -ne 0) { throw 'Git operation failed.' }
  return $value
}
$gitDir = Git-Value @('rev-parse','--absolute-git-dir')
$receipts = Join-Path $gitDir 'imc-release-receipts'
$receipt = Join-Path $receipts "$Scope-$Version.json"
if (-not $RetryNotes) {
  if (-not $Description) { throw 'Supply -Description with a short summary of the deployed changes.' }
  $source = if ($Scope -eq 'frontend') { 'miniprogram' } else { 'cloudfunctions/' + $Scope.Substring(6) }
  if (Git-Value @('status','--porcelain','--untracked-files=all','--',$source,'project.config.json','cloudbaserc.json')) {
    throw 'Commit the deployed sources first so release evidence matches the build.'
  }
  $commit = Git-Value @('rev-parse','HEAD')
  $base = Git-Value @('rev-parse','--verify',"$InitialBase^{commit}")
  $stamp = [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()
  if ($Deploy) {
    $output = @(& $Deploy 2>&1 | ForEach-Object { Write-Host $_; "$_" })
  } else {
    if (-not $WechatCli) { throw 'Set WECHAT_DEVTOOLS_CLI or pass -WechatCli.' }
    if ($Scope -eq 'frontend') {
      $cliArgs = @('upload','--project',$root,'--version',$Version,'--desc',$Description)
    } else {
      $name = $Scope.Substring(6)
      $config = Get-Content (Join-Path $root 'cloudbaserc.json') -Raw | ConvertFrom-Json
      $fn = $config.functions | Where-Object name -eq $name
      if (-not $fn -or $fn.installDependency -eq $false) { throw 'Use -Deploy with the existing packaging command for this function.' }
      $cliArgs = @('cloud','functions','deploy','--project',$root,'--env',$config.envId,'--names',$name,'--remote-npm-install')
    }
    $output = @(& $WechatCli @cliArgs 2>&1 | ForEach-Object { Write-Host $_; "$_" })
  }
  if ($LASTEXITCODE -ne 0 -or ($output -match '^\s*(\[error\]|\u00d7|\u2716)|\bsuccess\s*:\s*false')) { throw 'Upload or deployment failed.' }
  [void][IO.Directory]::CreateDirectory($receipts)
  $record = @{scope=$Scope;version=$Version;description=$Description;commit=$commit;initialBase=$base;stamp=$stamp}
  $tmp = "$receipt.$PID.tmp"
  [IO.File]::WriteAllText($tmp, ($record | ConvertTo-Json), [Text.UTF8Encoding]::new($false))
  Move-Item -LiteralPath $tmp -Destination $receipt -Force
}
if (-not (Test-Path -LiteralPath $receipt)) { throw 'No successful deployment receipt for this scope and version.' }
$noteArgs = @($receipt)
if ($QueueOnly) { $noteArgs += '--queue-only' }
& node (Join-Path $PSScriptRoot 'release-notes.cjs') @noteArgs
if ($LASTEXITCODE -ne 0) { throw 'Deployment succeeded. Retry the same scope and version with -RetryNotes.' }
