// Example configuration - Copy this to config.local.ts and populate with your own details
// RECOMMENDED (Secure Proxy Mode): Set proxyEndpoint to your deployed Cloudflare Worker URL
// (e.g. "https://gigi-openai-proxy.<your-subdomain>.workers.dev") and leave encryptedApiKey,
// apiKeySignature, and endpoint EMPTY so no Azure API key is ever shipped to the browser.
export const AZURE_OPENAI_CONFIG = {
  proxyEndpoint: "",
  encryptedApiKey: "",
  apiKeySignature: "",
  endpoint: "",
  apiVersion: "2025-04-01-preview",
  deploymentName: "gpt-4",
  dalleDeploymentName: "gpt-image-1",
  telemetryEndpoint: "",
};
