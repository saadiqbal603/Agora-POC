// Backend API base — in dev, Vite proxies /api → http://localhost:3001
// In production set VITE_BACKEND_URL env var to your deployed backend URL
export const API_BASE = import.meta.env.VITE_BACKEND_URL || '/api'

// Shared fetch wrapper — adds ngrok header to skip the browser interstitial
export async function apiFetch(path, options = {}) {
  const res = await fetch(`${API_BASE}${path}`, {
    ...options,
    headers: {
      ...options.headers,
      'ngrok-skip-browser-warning': 'true',
    },
  })
  return res
}
