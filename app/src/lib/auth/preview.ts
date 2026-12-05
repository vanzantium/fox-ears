/**
 * Shared LIVE-PREVIEW OAuth client id (server-only — NEVER import from the client).
 *
 * The sandbox serves each live preview on a dynamic `https://*.grok-sandbox.com`
 * URL, which can't be pre-registered per app, so the broker exposes ONE shared
 * "preview" client that accepts any
 * `https://*.grok-sandbox.com/api/auth/oauth2/callback/*`.
 *
 * The client SECRET is no longer bundled in source (this repository is public).
 * Supply it at runtime: deployments inject a per-app `GROK_AUTH_CLIENT_ID` /
 * `GROK_AUTH_CLIENT_SECRET`; a live preview must provide
 * `GROK_PREVIEW_CLIENT_SECRET` from its environment. With neither set, federated
 * sign-in stays off (see `server.ts`). Never commit a secret here.
 */
export const PREVIEW_CLIENT_ID = "grok_preview";

/** The shared auth broker issuer (OIDC discovery lives under it). */
export const GROK_ISSUER_DEFAULT = "https://auth.grok.me";

/**
 * Host patterns whose callbacks the preview client accepts. Better Auth derives
 * the live preview's real origin from the request host and validates it against
 * this list (wildcard-matched), so the OAuth `redirect_uri` becomes the concrete
 * `https://<preview-host>/api/auth/oauth2/callback/...` the broker allows.
 */
export const PREVIEW_ALLOWED_HOSTS = ["*.grok-sandbox.com"] as const;
