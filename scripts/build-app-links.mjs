import { mkdir, writeFile } from "node:fs/promises";
import { association, selectedProfile } from "./ios-release.mjs";

export async function buildAppLinks(dist) {
  const page = async (slug, title, body, script = "") => {
    await writeFile(
      new URL(slug + ".html", dist),
      `<!doctype html>
<html lang="en"><head>
<meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="referrer" content="no-referrer"><title>${title} · Mica</title>${script}
<style>html{color-scheme:light dark;font:112.5%/1.58 system-ui,sans-serif}body{max-width:40rem;margin:2.5rem auto;padding:0 1.25rem 4rem;overflow-wrap:anywhere}h1{line-height:1.2}p{margin:.5rem 0}a{color:#165c47;text-underline-offset:.2em}@media(prefers-color-scheme:dark){a{color:#9ddfc3}body{background:#101713;color:#eef6f3}}</style>
</head><body><a href="/">Mica</a><main><h1>${title}</h1>${body}</main>
</body></html>`,
    );
  };
  await mkdir(new URL("auth/", dist), { recursive: true });
  await writeFile(
    new URL("auth/clear-return.js", dist),
    'history.replaceState(null, "", "/auth/native-return");\n',
  );
  await page(
    "auth/native-return",
    "Open Mica on your iPhone",
    "<p>Return to Mica on the device where you requested the email. If you still need to confirm your account or reset your password, request a new link there.</p><p>Keep this link private.</p>",
    '<meta name="robots" content="noindex,nofollow"><script src="/auth/clear-return.js"></script>',
  );
  // The unverified development identity must never be associated with the live domain.
  if (process.env.MICA_INCLUDE_APP_LINKS === "1") {
    const profile = await selectedProfile();
    await mkdir(new URL(".well-known/", dist), { recursive: true });
    await writeFile(
      new URL(".well-known/apple-app-site-association", dist),
      JSON.stringify(association(profile)) + "\n",
    );
  }
}
