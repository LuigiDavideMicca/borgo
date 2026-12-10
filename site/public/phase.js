// The village keeps the hour of whoever is looking at it: the sky, the sun or
// the moon on its arc, the windows, and the hands of the campanile's clock.
// Loaded in the head, before the first paint, so a visitor at midnight never
// sees noon. The colours are not decided here: <html> arrives saying
// data-theme (theme.ts), light, dark or system, and the sky follows it.
(function () {
  var root = document.documentElement;
  var dark = window.matchMedia ? window.matchMedia("(prefers-color-scheme: dark)") : null;

  function theme() {
    var chosen = root.dataset.theme;
    if (chosen === "light" || chosen === "dark") return chosen;
    return dark && dark.matches ? "dark" : "light";
  }

  function phaseAt(hour) {
    if (hour < 5) return "notte";
    if (hour < 8) return "alba";
    if (hour < 17) return "giorno";
    if (hour < 20) return "tramonto";
    return "notte";
  }

  function apply() {
    var now = new Date();
    var hour = now.getHours() + now.getMinutes() / 60;
    var t = theme();
    // a dark page under a noon sky reads as a mistake: the theme decides
    // between the day's hours and the night's
    var phase = phaseAt(hour);
    if (t === "dark" && phase !== "notte") phase = "notte";
    if (t === "light" && phase === "notte") phase = "giorno";
    root.dataset.phase = phase;
    // where the sun or the moon stands on its arc, 0 at one horizon and 1 at the other
    var arc = phase === "notte" ? ((hour + 4) % 24) / 9 : (hour - 5) / 15;
    if (t === "dark" && phaseAt(hour) !== "notte") arc = 0.3;
    if (t === "light" && phaseAt(hour) === "notte") arc = 0.42;
    root.style.setProperty("--arc", String(Math.max(0.04, Math.min(0.96, arc))));
    // the campanile's clock tells the real time
    root.style.setProperty("--hand-h", ((hour % 12) * 30).toFixed(1) + "deg");
    root.style.setProperty("--hand-m", (now.getMinutes() * 6).toFixed(1) + "deg");
  }

  apply();
  setInterval(apply, 30000);
  if (dark && dark.addEventListener) dark.addEventListener("change", apply);
  // the toggle in the header changes data-theme in place: the sky changes with it
  if (window.MutationObserver) new MutationObserver(apply).observe(root, { attributes: true, attributeFilter: ["data-theme"] });
})();
