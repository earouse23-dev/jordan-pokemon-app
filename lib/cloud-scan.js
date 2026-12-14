// Changing the recipients or the use of a scan requires a new consent version.
export const SCAN_PERMISSION = "mica-identify-v1";

// Stays on this device. A new account, withdrawal or unreadable storage requires a new choice.
export function cloudPermission({ dialog, currentOwner, onChange }) {
  const key = (owner) => "mica:scan-permission:" + owner;
  let pending = null;
  let blockedOwner = "";
  const allowed = (owner) => {
    if (!owner || owner !== currentOwner() || owner === blockedOwner)
      return false;
    try {
      return localStorage.getItem(key(owner)) === SCAN_PERMISSION;
    } catch {
      return false;
    }
  };
  function revoke(owner) {
    if (!owner) return;
    blockedOwner = owner;
    try {
      localStorage.removeItem(key(owner));
    } catch {}
    cancel();
    onChange();
  }
  function cancel() {
    if (!pending) return;
    pending.finish(false);
    if (dialog.open) dialog.close();
  }
  function ask(owner, current, settings = false) {
    if (!owner || owner !== currentOwner() || !current())
      return Promise.resolve(false);
    if (allowed(owner)) return Promise.resolve(true);
    cancel();
    if (typeof dialog.showModal !== "function") return Promise.resolve(false);
    dialog.querySelector('[value="decline"]').textContent = settings
      ? "Cancel"
      : "Search instead";
    dialog.returnValue = "";
    return new Promise((resolve) => {
      const closed = () => {
        if (!dialog.open) finish(dialog.returnValue === "allow");
      };
      function finish(granted) {
        dialog.removeEventListener("close", closed);
        pending = null;
        const ok = granted && owner === currentOwner() && current();
        if (ok) {
          blockedOwner = "";
          // If storage is unavailable, allow only the request the person just approved.
          try {
            localStorage.setItem(key(owner), SCAN_PERMISSION);
          } catch {}
          onChange();
        }
        resolve(ok);
      }
      pending = { finish };
      dialog.addEventListener("close", closed);
      try {
        dialog.showModal();
      } catch {
        finish(false);
      }
    });
  }
  return { allowed, ask, cancel, revoke };
}

// Some WebKit canvas encoders add a fresh APP1 marker. Drop optional personal
// metadata, keeping the color profile, quantization tables and scan bytes intact.
export async function withoutPhotoMetadata(blob) {
  if (blob.type !== "image/jpeg") return blob;
  const data = new Uint8Array(await blob.arrayBuffer());
  const reject = () => {
    throw new Error("image_encode_failed");
  };
  if (data[0] !== 0xff || data[1] !== 0xd8) reject();
  const parts = [];
  let start = 0;
  for (let pos = 2; pos < data.length;) {
    const marker = pos;
    if (data[pos] !== 0xff) reject();
    while (data[pos] === 0xff) pos++;
    const type = data[pos++];
    if (type === 0xda || type === 0xd9) {
      if (!parts.length) return blob;
      parts.push(blob.slice(start));
      return new Blob(parts, { type: blob.type });
    }
    const length = (data[pos] << 8) | data[pos + 1];
    if (length < 2 || pos + length > data.length) reject();
    pos += length;
    if (type === 0xe1 || type === 0xed || type === 0xfe) {
      parts.push(blob.slice(start, marker));
      start = pos;
    }
  }
  reject();
}
