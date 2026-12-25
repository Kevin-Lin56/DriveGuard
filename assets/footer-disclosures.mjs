const group = document.querySelector(".footer-disclosures");

if (group) {
  const disclosure = group.querySelector("details");
  const viewport = window.visualViewport;
  function fitPanel() {
    if (!disclosure.open) return;
    const room = group.getBoundingClientRect().top - (viewport?.offsetTop ?? 0) - 18;
    group.style.setProperty("--legal-available", Math.max(1, Math.floor(room)) + "px");
  }
  disclosure.addEventListener("toggle", fitPanel);
  document.addEventListener("click", (event) => {
    if (disclosure.open && !disclosure.contains(event.target)) disclosure.open = false;
  }, true);
  group.addEventListener("keydown", (event) => {
    if (event.key === "Escape" && disclosure.open) {
      disclosure.open = false;
      disclosure.querySelector("summary").focus();
      event.stopPropagation();
    }
  });
  window.addEventListener("resize", fitPanel);
  window.addEventListener("scroll", fitPanel, {passive: true});
  viewport?.addEventListener("resize", fitPanel);
  viewport?.addEventListener("scroll", fitPanel);
  if (typeof ResizeObserver !== "undefined") new ResizeObserver(fitPanel).observe(group);
}
