// The village keeps the hour of whoever is looking at it: the sky, the sun or
// the moon on its arc, the windows, and the hands of the campanile's clock.
// The page's colours follow the visitor's system, unless they chose.
// Loaded in the head, before the first paint.
(function () {
  var root = document.documentElement;
  var KEY = "borgo-theme";

  function saved() {
    try {
      var v = localStorage.getItem(KEY);
      return v === "light" || v === "dark" ? v : null;
    } catch (e) {
      return null;
    }
  }

  function theme() {
    var chosen = saved();
    if (chosen) return chosen;
    return window.matchMedia && window.matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light";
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
    root.dataset.theme = t;
    // a dark page under a noon sky reads as a mistake: the chosen theme
    // decides between the day's hours and the night's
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
  if (window.matchMedia) {
    var q = window.matchMedia("(prefers-color-scheme: dark)");
    if (q.addEventListener) q.addEventListener("change", apply);
  }

  window.borgoTheme = {
    toggle: function () {
      var next = theme() === "dark" ? "light" : "dark";
      try {
        localStorage.setItem(KEY, next);
      } catch (e) {}
      apply();
      return next;
    },
  };
})();
