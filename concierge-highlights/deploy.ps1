$ErrorActionPreference = "Stop"

Write-Host "1/4 Installing dependencies & generating Worker types..." -ForegroundColor Cyan
npm install
npx wrangler types

Write-Host "2/4 Checking KV namespace ID in wrangler.jsonc..." -ForegroundColor Cyan
$wrangler = Get-Content -Raw "wrangler.jsonc"
if ($wrangler -match "REPLACE_WITH_YOUR_KV_NAMESPACE_ID") {
  Write-Host "Creating GUEST_UPDATES KV namespace..." -ForegroundColor Yellow
  $kvOut = npx wrangler kv namespace create GUEST_UPDATES | Out-String
  if ($kvOut -match 'id\s*=\s*"([a-f0-9]+)"' -or $kvOut -match '"id"\s*:\s*"([a-f0-9]+)"') {
    $kvId = $Matches[1]
    $wrangler = $wrangler -replace "REPLACE_WITH_YOUR_KV_NAMESPACE_ID", $kvId
    Set-Content -Path "wrangler.jsonc" -Value $wrangler -Encoding UTF8
    Write-Host "Bound GUEST_UPDATES KV namespace: $kvId" -ForegroundColor Green
  } else {
    Write-Error "Could not parse KV namespace ID. Paste it manually into wrangler.jsonc and re-run."
  }
}

Write-Host "3/4 Deploying Concierge Highlights Worker to Cloudflare..." -ForegroundColor Cyan
npx wrangler deploy

Write-Host "4/4 Optional: set SYNC_TOKEN secret for live daily /api/sync pushes:" -ForegroundColor Yellow
Write-Host "    npx wrangler secret put SYNC_TOKEN"
