param(
  [string]$CommitMessage = "chore: deploy production update",
  [switch]$SkipCommit
)

$ErrorActionPreference = "Stop"

$currentBranch = (git rev-parse --abbrev-ref HEAD).Trim()
if ($currentBranch -ne "main") {
  throw "Refusing to deploy from branch '$currentBranch'. Switch to verified 'main' first."
}

Write-Host "=== 1. Pre-flight verification (typecheck, test, build) ===" -ForegroundColor Cyan
npm run verify:docs
if ($LASTEXITCODE -ne 0) { throw "Documentation verification failed" }
npm run verify:architecture
if ($LASTEXITCODE -ne 0) { throw "Architecture verification failed" }
npm run typecheck
if ($LASTEXITCODE -ne 0) { throw "Typecheck failed" }
npm test
if ($LASTEXITCODE -ne 0) { throw "Tests failed" }
npm run build
if ($LASTEXITCODE -ne 0) { throw "Build failed" }

Write-Host "`n=== 2. Secret hygiene check ===" -ForegroundColor Cyan
$trackedSecrets = git ls-files | Select-String -Pattern "\.env($|\.)|\.vercel" | Where-Object { $_ -notmatch "\.env\.example$" }
if ($trackedSecrets) {
  throw "Refusing to push tracked secret/local files: $trackedSecrets"
}

if (-not $SkipCommit) {
  $dirty = git status --porcelain
  if ($dirty) {
    Write-Host "`n=== 3. Commit & push to GitHub (triggers Render auto-deploy) ===" -ForegroundColor Cyan
    git add -A
    git commit -m $CommitMessage
    if ($LASTEXITCODE -ne 0) { throw "Git commit failed" }
  } else {
    Write-Host "`n=== 3. Working tree clean — pushing any unpushed commits ===" -ForegroundColor Cyan
  }
  git push origin main
  if ($LASTEXITCODE -ne 0) { throw "Git push failed" }
}

if (Test-Path ".env") {
  $envLines = Get-Content ".env"
  $cfId = ($envLines | Where-Object { $_ -match '^CLOUDFLARE_ACCOUNT_ID=' } | Select-Object -First 1) -replace '^CLOUDFLARE_ACCOUNT_ID=', ''
  $cfEmail = ($envLines | Where-Object { $_ -match '^CLOUDFLARE_EMAIL=' } | Select-Object -First 1) -replace '^CLOUDFLARE_EMAIL=', ''
  $cfKey = ($envLines | Where-Object { $_ -match '^CLOUDFLARE_API_KEY=' } | Select-Object -First 1) -replace '^CLOUDFLARE_API_KEY=', ''

  if ($cfId -and $cfEmail -and $cfKey) {
    Write-Host "`n=== 4. Deploy Cloudflare Workers Media CDN ===" -ForegroundColor Cyan
    $env:CLOUDFLARE_ACCOUNT_ID = $cfId.Trim()
    $env:CLOUDFLARE_EMAIL = $cfEmail.Trim()
    $env:CLOUDFLARE_API_KEY = $cfKey.Trim()
    npx --yes wrangler@4.171.1 deploy
    if ($LASTEXITCODE -ne 0) { throw "Cloudflare Wrangler deploy failed" }
  } else {
    Write-Host "`n=== 4. Skipping Cloudflare deploy (missing credentials in .env) ===" -ForegroundColor Yellow
  }
}

Write-Host "`n=== 5. Deploy Vercel Frontend (Production) ===" -ForegroundColor Cyan
vercel deploy --prod --yes
if ($LASTEXITCODE -ne 0) { throw "Vercel deploy failed" }

Write-Host "`n=== 6. Live Production Health Probes ===" -ForegroundColor Cyan
$renderHealth = curl.exe -sS https://boundary-auction-api.onrender.com/health
Write-Host "Render /health -> $renderHealth"
$vercelStatus = curl.exe -sS -o NUL -w "%{http_code}" https://boundary-auction-studio.vercel.app
Write-Host "Vercel / -> HTTP $vercelStatus"
node scripts/probe-edge.mjs https://boundary-media-cdn.boundary-auction-studio.workers.dev https://boundary-auction-api.onrender.com /player-images/virat-kohli/01-3b25af3925.webp
if ($LASTEXITCODE -ne 0) { throw "Edge smoke checks failed; investigate or roll back the Worker version." }

Write-Host "`nAll deployments and production checks completed!" -ForegroundColor Green
