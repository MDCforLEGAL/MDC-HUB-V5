/**
 * Sliding glass pill for tab/filter groups marked with [data-sliding-pill].
 * Works for dynamically rendered controls: a delegated click handler and a
 * focused MutationObserver keep the pill under the active button. Only the
 * transform and opacity animate; the pill size is set once per tab change.
 */
export function installSlidingPills(): () => void {
  if (typeof document === "undefined") return () => {};

  const pills = new Map<HTMLElement, HTMLSpanElement>();
  let queryRaf = 0;
  let syncRaf = 0;

  const ensurePill = (container: HTMLElement) => {
    let pill = pills.get(container);
    if (pill?.isConnected) return pill;

    pill = document.createElement("span");
    pill.className = "sliding-pill";
    pill.setAttribute("aria-hidden", "true");
    container.prepend(pill);
    pills.set(container, pill);
    return pill;
  };

  const syncContainer = (container: HTMLElement) => {
    const pill = ensurePill(container);
    const active = container.querySelector<HTMLElement>(":scope > .is-active");

    if (!active) {
      pill.classList.remove("is-ready");
      return;
    }

    const left = active.offsetLeft;
    const top = active.offsetTop;
    const width = active.offsetWidth;
    const height = active.offsetHeight;

    pill.style.width = `${width}px`;
    pill.style.height = `${height}px`;
    pill.style.transform = `translate3d(${left}px, ${top}px, 0)`;
    pill.classList.add("is-ready");
  };

  const syncAll = () => {
    syncRaf = 0;
    document.querySelectorAll<HTMLElement>("[data-sliding-pill]").forEach(syncContainer);
  };

  const scheduleSync = () => {
    if (!syncRaf) syncRaf = requestAnimationFrame(syncAll);
  };

  const scheduleQuery = () => {
    if (queryRaf) return;
    queryRaf = requestAnimationFrame(() => {
      queryRaf = 0;
      document.querySelectorAll<HTMLElement>("[data-sliding-pill]").forEach(ensurePill);
      scheduleSync();
    });
  };

  // Delegated clicks and key events cover buttons rendered after install.
  const onInteraction = (event: Event) => {
    const target = event.target as Element | null;
    const container = target?.closest?.("[data-sliding-pill]");
    if (container) scheduleSync();
  };

  const onViewportChange = () => scheduleSync();

  const themeObserver = new MutationObserver(scheduleSync);
  themeObserver.observe(document.documentElement, {
    attributes: true,
    attributeFilter: ["data-theme"],
  });

  const domObserver = new MutationObserver((records) => {
    for (const record of records) {
      const node = record.target as Element | null;
      const container =
        node?.closest?.("[data-sliding-pill]") ??
        (node?.matches?.("[data-sliding-pill]") ? node : null);
      if (!container && record.type === "childList") {
        const added = Array.from(record.addedNodes).some(
          (item) =>
            item instanceof Element &&
            (item.matches("[data-sliding-pill]") || item.querySelector("[data-sliding-pill]")),
        );
        if (added) {
          scheduleQuery();
          return;
        }
      }
      if (container) {
        scheduleQuery();
        return;
      }
    }
  });

  domObserver.observe(document.body, {
    subtree: true,
    childList: true,
    attributes: true,
    attributeFilter: ["class", "aria-pressed", "aria-current"],
  });

  document.addEventListener("click", onInteraction, true);
  document.addEventListener("keydown", onInteraction, true);
  window.addEventListener("hashchange", onViewportChange);
  window.addEventListener("resize", onViewportChange, { passive: true });

  scheduleQuery();

  return () => {
    if (queryRaf) cancelAnimationFrame(queryRaf);
    if (syncRaf) cancelAnimationFrame(syncRaf);
    themeObserver.disconnect();
    domObserver.disconnect();
    document.removeEventListener("click", onInteraction, true);
    document.removeEventListener("keydown", onInteraction, true);
    window.removeEventListener("hashchange", onViewportChange);
    window.removeEventListener("resize", onViewportChange);
    pills.forEach((pill) => pill.remove());
    pills.clear();
  };
}
