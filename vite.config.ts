/// <reference types="vitest/config" />
import { defineConfig, type Plugin } from "vite";
import react from "@vitejs/plugin-react";

// Content-Security-Policy for the built app. `connect-src 'none'` means the
// page cannot send anything over the network (no fetch, XHR, WebSocket,
// beacons), so lab data read into it cannot leave the computer, even through
// a bug or a compromised dependency. Only applied to the production build:
// the dev server needs a WebSocket for live reload.
export const CSP = [
  "default-src 'self'",
  "script-src 'self'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob:",
  "font-src 'self'",
  "connect-src 'none'",
  "object-src 'none'",
  "base-uri 'none'",
  "form-action 'none'",
].join("; ");

function contentSecurityPolicy(): Plugin {
  return {
    name: "content-security-policy",
    apply: "build",
    transformIndexHtml: (html) =>
      html.replace("<head>", `<head>\n    <meta http-equiv="Content-Security-Policy" content="${CSP}" />`),
  };
}

// base "./" keeps the build working from any folder or sub-path (GitHub Pages, a file share, ...)
export default defineConfig({
  base: "./",
  plugins: [react(), contentSecurityPolicy()],
  test: {
    include: ["tests/**/*.test.ts"],
    testTimeout: 60_000,
  },
});
