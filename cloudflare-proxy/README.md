# Gigi Cloudflare Worker Proxy

Free-tier (100,000 req/day) proxy that keeps your Azure OpenAI API key strictly on Cloudflare's servers, verifies logins/tokens server-side, enforces rate limits, and guarantees server-side Google Sheets telemetry.

## 2-Minute Deployment

Run from `cloudflare-proxy/` in PowerShell:

```powershell
# 1. Log in to Cloudflare (opens browser; free account needs no credit card)
npx wrangler login

# 2. Deploy the Worker
npx wrangler deploy

# 3. Set your 4 encrypted server-only secrets (wrangler will prompt you to paste each value)
npx wrangler secret put AZURE_API_KEY
npx wrangler secret put ADMIN_PASSCODE
npx wrangler secret put TOKEN_SALT
npx wrangler secret put TELEMETRY_ENDPOINT
```

When `npx wrangler deploy` finishes, it prints your Worker URL (e.g. `https://gigi-openai-proxy.<your-subdomain>.workers.dev`).

Verify it is live:
```powershell
Invoke-RestMethod "https://gigi-openai-proxy.<your-subdomain>.workers.dev/health"
```
