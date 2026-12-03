param(
  [string]$AgyPluginDir = (Join-Path $env:USERPROFILE ".gemini\config\plugins\obsidian-kit")
)

$ErrorActionPreference = "Stop"
$RepoRoot = Split-Path -Parent $PSScriptRoot
$DistDir = Join-Path $RepoRoot "dist"

if (-not (Test-Path (Join-Path $DistDir "relay.mjs"))) {
  throw "Не найден dist/relay.mjs. Сначала выполните npm run build в $RepoRoot"
}

$AgyDistDir = Join-Path $AgyPluginDir "dist"
if (Test-Path $AgyDistDir) {
  Remove-Item -Recurse -Force $AgyDistDir
}

$AgySkillsDir = Join-Path $AgyPluginDir "skills"
if (Test-Path $AgySkillsDir) {
  Remove-Item -Recurse -Force $AgySkillsDir
}

New-Item -ItemType Directory -Force -Path $AgyPluginDir | Out-Null
New-Item -ItemType Directory -Force -Path $AgyDistDir | Out-Null
New-Item -ItemType Directory -Force -Path (Join-Path $AgyPluginDir "assets") | Out-Null
New-Item -ItemType Directory -Force -Path $AgySkillsDir | Out-Null

$AntigravityManifest = Join-Path $RepoRoot ".antigravity-plugin\plugin.json"
$PluginManifest = if (Test-Path $AntigravityManifest) { $AntigravityManifest } else { Join-Path $RepoRoot "plugin.json" }
Copy-Item -Force $PluginManifest (Join-Path $AgyPluginDir "plugin.json")
Copy-Item -Force (Join-Path $RepoRoot "assets\logo.svg") (Join-Path $AgyPluginDir "assets\logo.svg")
Copy-Item -Recurse -Force (Join-Path $DistDir "*") $AgyDistDir
Copy-Item -Recurse -Force (Join-Path $RepoRoot "skills\*") $AgySkillsDir

$RelayAbs = (Join-Path $AgyPluginDir "dist\relay.mjs").Replace("\", "/")
$McpConfig = @{
  mcpServers = @{
    "obsidian-kit" = @{
      command = "node"
      args = @("--no-warnings", $RelayAbs)
    }
  }
} | ConvertTo-Json -Depth 5

[System.IO.File]::WriteAllText(
  (Join-Path $AgyPluginDir "mcp_config.json"),
  $McpConfig + "`n",
  [System.Text.UTF8Encoding]::new($false)
)

Write-Host "Синхронизирован плагин obsidian-kit -> $AgyPluginDir"
