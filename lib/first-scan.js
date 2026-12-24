// The practice card lives entirely in this view. It never receives a catalog
// identifier, enters the pricing cache, or reaches a save / watch handler.
const scan =
  '<path d="M3 9V5a2 2 0 0 1 2-2h4m6 0h4a2 2 0 0 1 2 2v4M3 15v4a2 2 0 0 0 2 2h4m6 0h4a2 2 0 0 0 2-2v-4M3 12h18"/>';
const photo =
  '<rect x="3" y="3" width="18" height="18" rx="3"/><circle cx="8" cy="8" r="1.6"/><path d="m3 17 6-6 4 4 3-3 5 5"/>';
const back = '<path d="m15 5-7 7 7 7"/>';
const icon = (path) => `<svg aria-hidden="true" viewBox="0 0 24 24">${path}</svg>`;
const brand =
  '<div class="fs-brand"><span class="wordmark-gem" aria-hidden="true"><i></i></span>Mica</div>';
const sampleArt = '<span class="fs-summit" role="img" aria-label="The Summit practice card"></span>';
const picker =
  '<input type="file" id="firstPhoto" accept="image/jpeg,image/png,image/webp,image/heic,image/heif" hidden>';
const button = (act, label, style = "", symbol = "") =>
  `<button type="button" data-first="${act}" class="${style}">${symbol ? icon(symbol) : ""}${label}</button>`;
const bar = (title, action = "welcome", right = "") =>
  `<header>${button(action, "Back", "fs-link", back)}<b>${title}</b>${right}</header>`;

function practiceHistory() {
  const levels = [
    52, 55, 51, 54, 60, 62, 57, 53, 49, 53, 64, 62, 68, 63, 65, 71, 74, 70, 69, 68, 73, 76, 72, 78, 83, 82,
    78, 80, 83, 80, 81, 79, 76, 79, 87, 85, 81, 83, 88, 86, 85, 91, 88, 93, 99, 96, 90, 91, 89, 98, 103,
    104, 99, 91, 87, 88, 90, 93, 92, 96, 94, 96, 95, 97, 99, 95, 95, 98, 97, 101, 102, 98, 95, 97, 99, 96,
    95, 97, 102, 101, 98, 99, 96, 97, 99, 100,
  ];
  const now = Date.now();
  return levels.map((value, i) => {
    const n = levels.length - 1 - i;
    const days =
      n <= 9
        ? (n * 30) / 9
        : n <= 30
          ? 30 + ((n - 9) * 153) / 21
          : n <= 51
            ? 183 + ((n - 30) * 182) / 21
            : 365 + ((n - 51) * 730) / 34;
    return {
      recordedAt: new Date(now - Math.round(days) * 86400000).toISOString().slice(0, 10),
      amount: value * 1.25,
    };
  });
}

// The owner of the current screen also owns its pending photo and callbacks.
// Switching accounts, cancelling or going back invalidates every late result.
export function createFirstScan(root, actions) {
  let guest = false,
    timer,
    preview,
    reading,
    generation = 0;
  const find = (selector) => root.querySelector(selector);
  function reset() {
    generation++;
    clearTimeout(timer);
    if (preview) URL.revokeObjectURL(preview);
    preview = null;
    reading = null;
  }
  function hide() {
    reset();
    root.replaceChildren();
    root.hidden = true;
    delete root.dataset.stage;
  }
  function show(stage, content) {
    reset();
    root.dataset.stage = stage;
    root.innerHTML = `<div class="fs-page">${content}${picker}</div>`;
    root.hidden = false;
    root.scrollTop = 0;
    const title = find("h1");
    if (title) {
      title.tabIndex = -1;
      if (title.textContent) title.focus({ preventScroll: true });
    }
    const current = generation;
    find("#firstPhoto").onchange = (e) => {
      const file = e.target.files?.[0];
      e.target.value = "";
      if (file && current === generation) actions.photo(file, guest);
    };
    return () => generation === current;
  }
  function pending() {
    guest = false;
    show("loading", `${brand}<h1 role="status">Opening Mica…</h1>`);
  }
  function unavailable() {
    guest = false;
    show(
      "loading",
      `${brand}<h1 role="alert">We couldn’t open your collection.</h1>
      <div class="fs-stack">${button("reload", "Try again", "fs-primary")}${button("exit", "Sign out")}</div>`,
    );
  }
  function saved(card, input, photo) {
    guest = false;
    show(
      "saved",
      `<header>${brand}</header>
      <div class="fs-receipt">
        <span class="fs-check">${icon('<path d="m5 12 4.5 4.5L19 7"/>')}</span>
        <h1></h1><p>You can track its value in Collection.</p>
        <div class="fs-identity"><img alt=""><div><span class="fs-tag"></span><strong></strong><p></p></div></div>
      </div>
      <div class="fs-stack">${button("collection", "View collection", "fs-primary")}${button("another", "Scan another", "", scan)}</div>`,
    );
    const heading = find("h1");
    heading.textContent = card.name + " added";
    find("img").src = photo || card.thumb || card.image || "./icons/icon.svg";
    find(".fs-tag").textContent =
      input.cardState === "graded"
        ? [input.grader, input.gradeQualifier, input.grade].filter(Boolean).join(" ")
        : "Raw";
    find("strong").textContent = card.name;
    find(".fs-identity p").textContent = [card.set, card.number].filter(Boolean).join(" · ");
    heading.focus({ preventScroll: true });
  }
  function welcome(asGuest = guest) {
    guest = asGuest;
    const preload = new Image();
    preload.src = "./assets/coach-frame-pass.jpg";
    const current = show(
      "welcome",
      `<header>${brand}${guest ? '<span class="fs-tag">Guest</span>' : ""}${button("exit", guest ? "Back to sign in" : "Sign out", "fs-exit")}</header>
      <div class="fs-theater" aria-hidden="true"><div class="fs-fan"><i></i><i></i><i></i></div></div>
      <div class="fs-intro"><h1>What’s your card worth?</h1>
        <p>Scan a card or slab to see its price history and track its value.</p>
      </div>
      <div class="fs-stack">
        ${button("scan", "Scan my card", "fs-primary", scan)}
        ${button("photo", "Choose photo", "fs-secondary", photo)}
        ${button("sample", "Try a sample card")}
      </div>${guest ? "<small>Your photo stays on this device. We search by card details.</small>" : ""}`,
    );
    // Cameras can be missing on desktop. Never request access on entry.
    if (matchMedia("(pointer: fine)").matches && navigator.mediaDevices?.enumerateDevices) {
      navigator.mediaDevices
        .enumerateDevices()
        .then((devices) => {
          if (!current() || devices.some((d) => d.kind === "videoinput")) return;
          const choose = find("[data-first=photo]"),
            camera = find("[data-first=scan]");
          choose.className = "fs-primary";
          camera.className = "fs-secondary";
          camera.before(choose);
        })
        .catch(() => {});
    }
  }
  function practice() {
    show(
      "practice",
      `${bar("Practice scan")}
      <div class="fs-stage"><h1>Tap the shutter</h1>
        <div class="fs-frame">${sampleArt}<i></i><i></i><i></i><i></i></div>
        <span class="fs-badge">Sample card</span>
      </div>
      <div class="fs-controls">
        <button type="button" data-first="photo" aria-label="Choose photo">${icon(photo)}</button>
        <button type="button" data-first="shutter" aria-label="Take photo" class="fs-shutter"></button>
        <button type="button" data-first="scan" aria-label="Scan my card">${icon(scan)}</button>
      </div>
      <small>Practice with a sample card.</small>`,
    );
  }
  function finding(file) {
    const current = show(
      "finding",
      `<header>${button("welcome", "Cancel")}</header>
      <div class="fs-reading"><div>${file ? '<img alt="Selected card">' : sampleArt}<i></i></div></div>
      <h1>Finding your card…</h1>
      <p role="status">${file ? "Checking the set and number" : "Practice scan"}</p>
      <div class="fs-meter"></div>
      ${file ? button("search", "Search by name instead") : ""}`,
    );
    if (file) {
      preview = URL.createObjectURL(file);
      find("img").src = preview;
    }
    return current;
  }
  function fallback(file, details) {
    show(
      "fallback",
      `${bar("Find a card")}
      <div class="fs-reading"><div><img alt="Selected card"></div></div>
      <h1>We couldn’t read that card.</h1><p>Try a clear photo of the front or enter the name and number.</p>
      <div class="fs-stack">${button("search", "Search by name", "fs-primary")}${button("scan", "Scan again", "fs-secondary", scan)}${button("photo", "Choose photo", "", photo)}${button("sample", "Try a sample card")}</div>`,
    );
    reading = details;
    preview = URL.createObjectURL(file);
    const image = find("img");
    image.onerror = () => image.remove();
    image.src = preview;
  }
  function chart({ points, currency, label, trend }) {
    const value = new Intl.NumberFormat("en-US", { style: "currency", currency }).format;
    const date = new Intl.DateTimeFormat("en-US", {
      month: "short",
      day: "numeric",
      year: "numeric",
      timeZone: "UTC",
    });
    const target = find(".fs-market");
    target.innerHTML = `<div class="fs-caption"></div><strong class="fs-price"></strong><span class="fs-movement"></span>
      <div class="fs-history"><h2>Price history</h2><div role="group" aria-label="Price history period">
        ${["1M", "6M", "1Y", "All"].map((r) => button("range", r)).join("")}
      </div></div>
      <div class="fs-plot"></div><small class="fs-hint">Drag to see past prices.</small>`;
    target.querySelector(".fs-caption").textContent = label + " · " + currency;
    const price = find(".fs-price");
    const movement = find(".fs-movement");
    const controls = [...target.querySelectorAll("[data-first=range]")];
    const plot = find(".fs-plot");
    const hint = find(".fs-hint");
    function switchPeriod(period) {
      const limit = { "1M": 30, "6M": 183, "1Y": 365, All: Infinity }[period];
      const start = Date.parse(points.at(-1).recordedAt) - limit * 86400000;
      const slice = points.filter((p) => Date.parse(p.recordedAt) >= start);
      controls.forEach((b) => b.setAttribute("aria-pressed", String(b.textContent === period)));
      plot.replaceChildren();
      const first = slice[0],
        last = slice.at(-1);
      function inspect(day) {
        const point = day && slice.find((p) => p.recordedAt === day);
        price.textContent = value((point || last).amount);
        if (point || first === last) hint.style.visibility = "hidden";
        if (point || first === last || !first.amount) {
          movement.textContent = date.format(Date.parse((point || last).recordedAt));
          return;
        }
        const diff = last.amount - first.amount;
        const sign = diff > 0 ? "+" : "";
        const change = document.createElement("strong");
        change.className = diff < 0 ? "loss" : "gain";
        change.textContent = `${sign}${value(diff)} (${sign}${((diff / first.amount) * 100).toFixed(1)}%)`;
        movement.replaceChildren(change, " since " + date.format(Date.parse(first.recordedAt)));
      }
      inspect(null);
      actions.drawChart(plot, slice, trend ? "Estimate" : "Card", value, date, trend, {
        compact: true,
        currency,
        onDate: inspect,
      });
    }
    controls.forEach((b) => {
      b.onclick = () => switchPeriod(b.textContent);
    });
    switchPeriod("1Y");
  }
  function result(card = null, prefill = {}) {
    // Member scans open the full detail page. The public catalog can be
    // reopened after a refresh without first passing through welcome().
    if (card) guest = true;
    const example = !card;
    const explore = button(
      "explore",
      guest ? "Explore catalog" : "Explore Mica",
      example ? "fs-primary" : "",
    );
    const current = show(
      "result",
      `${bar(example ? "Sample result" : "Card result", example ? "sample" : "change", example ? "" : button("change", "Change match"))}
      <div class="fs-identity">
        ${example ? sampleArt : '<img alt="">'}
        <div><span class="fs-tag"></span><h1></h1><p></p></div>
      </div>
      <div class="fs-market" role="region" aria-label="Price history"><p role="status">Checking prices…</p></div>
      <div class="fs-stack">${example ? explore + button("scan", "Scan my card", "", scan) : button("save", "Sign in to save", "fs-primary") + explore}</div>`,
    );
    const grade = prefill.grader
      ? [prefill.grader, prefill.gradeQualifier, prefill.grade].filter(Boolean).join(" ")
      : "Raw";
    find(".fs-tag").textContent = example ? "Practice card" : grade;
    find("h1").textContent = example ? "The Summit" : card.name;
    find(".fs-identity p").textContent = example
      ? "Mica Edition · #01"
      : [card.set, card.number, card.variant].filter(Boolean).join(" · ");
    if (!example) {
      find("img").src = card.thumb || card.image || "./icons/icon.svg";
      find("[data-first=save]").onclick = () => actions.save(card, prefill);
      const load = async () => {
        const market = find(".fs-market");
        market.innerHTML = '<p role="status">Checking prices…</p>';
        try {
          const data = await actions.market(card, prefill);
          if (!current()) return;
          if (data?.points?.length) chart(data);
          else {
            const sold = actions.sold(card, prefill);
            market.innerHTML = `<div class="fs-empty"><h2 role="status">No matching price history yet.</h2>
              <p>${card.catalogMatchPending ? "Check the card and grade before saving." : "Check the version or try another photo."}</p>
              ${sold}${button("scan", "Scan again", "fs-secondary", scan)}</div>`;
          }
        } catch {
          if (!current()) return;
          market.innerHTML =
            '<p role="status">Prices couldn’t load.</p>' + button("retry", "Try again", "fs-secondary");
          find("[data-first=retry]").onclick = load;
        }
      };
      void load();
    } else chart({ points: practiceHistory(), currency: "USD", label: "Example price", trend: false });
    find("h1").focus({ preventScroll: true });
    actions.complete(guest);
  }
  root.addEventListener("click", (event) => {
    const action = event.target.closest("[data-first]")?.dataset.first;
    if (action === "reload") {
      pending();
      return actions.reload();
    }
    if (action === "collection" || action === "another") {
      hide();
      return actions.collection(action === "another");
    }
    if (action === "exit") return actions.exit(guest);
    if (action === "welcome") return welcome();
    if (action === "sample") return practice();
    if (action === "scan") return actions.scan(guest);
    if (action === "photo") return find("#firstPhoto").click();
    if (action === "explore" || action === "change") return actions.explore(guest, action === "change");
    if (action === "search") return actions.search(reading);
    if (action === "shutter") {
      finding();
      const reduced =
        document.body.dataset.motion === "reduce" || matchMedia("(prefers-reduced-motion: reduce)").matches;
      timer = setTimeout(() => result(), reduced ? 0 : 1100);
    }
  });
  return {
    get visible() {
      return !root.hidden;
    },
    get member() {
      return !root.hidden && !guest && !["loading", "saved"].includes(root.dataset.stage);
    },
    hide,
    pending,
    unavailable,
    welcome,
    practice,
    finding,
    fallback,
    result,
    saved,
  };
}
