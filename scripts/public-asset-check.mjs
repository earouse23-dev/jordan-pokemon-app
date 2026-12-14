// Shared by both web and native release packaging. Reject build mistakes
// without echoing any matched value, query string or arbitrary filename.
const forbiddenPath =
  /(?:^|\/)(?:\.env(?:\.|$)|\.git\/|private\/|benchmarks\/|fixtures?\/|internal\/|Store\.local\.xcconfig$)|\.(?:map|pem|p8|p12|mobileprovision|key|cer|log|sql|har|zip)$/i;
const secret =
  /(?:sb_secret_|sk_(?:live|test)_|sk-proj-|gh[pousr]_|github_pat_|vcp_|vercel_oidc_)[a-zA-Z0-9_-]{12,}|-----BEGIN (?:[A-Z0-9]+ )*PRIVATE KEY-----|\beyJ[A-Za-z0-9_-]{17,}\.[A-Za-z0-9_-]{16,}\.[A-Za-z0-9_-]{16,}\b/;
const fixture =
  /__nativeBridge|__nativeListeners|Synthetic beta Pikachu|synthetic-refresh|mica:rehearsal/;
export function checkPublicAsset(name, bytes) {
  if (forbiddenPath.test(name))
    throw new Error("Private or development file in public assets");
  if (!/\.(?:m?js|html|css|webmanifest|json|svg|txt|xml)$/i.test(name)) return;
  const text = bytes.toString("utf8");
  if (secret.test(text))
    throw new Error("Possible credential in public assets");
  if (fixture.test(text)) throw new Error("Test transport in public assets");
}
