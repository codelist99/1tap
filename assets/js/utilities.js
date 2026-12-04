(function () {
  "use strict";

  var disclosurePreviousFocus = null;

  function padTime(value) {
    return String(value).padStart(2, "0");
  }

  function getCountdownParts(totalSeconds) {
    var normalizedSeconds = Math.max(0, totalSeconds);
    var hours = Math.floor(normalizedSeconds / 3600);
    var minutes = Math.floor((normalizedSeconds % 3600) / 60);
    var seconds = normalizedSeconds % 60;

    return {
      hours: hours,
      minutes: minutes,
      seconds: seconds,
    };
  }

  function setText(root, selector, value) {
    var element = root.querySelector(selector);

    if (element) {
      element.textContent = padTime(value);
    }
  }

  function initializeCountdown(root) {
    var duration = Number.parseInt(root.dataset.countdownSeconds || "300", 10);
    var remainingSeconds = Number.isFinite(duration) ? duration : 300;
    var timerId;

    function render() {
      var parts = getCountdownParts(remainingSeconds);

      setText(root, "[data-countdown-hours]", parts.hours);
      setText(root, "[data-countdown-minutes]", parts.minutes);
      setText(root, "[data-countdown-seconds-display]", parts.seconds);

      if (remainingSeconds <= 0) {
        window.clearInterval(timerId);
        return;
      }

      remainingSeconds -= 1;
    }

    render();
    timerId = window.setInterval(render, 1000);
  }

  function disclosureEscHandler(event) {
    if (event.key === "Escape") {
      closeDisclosure();
    }
  }

  function closeDisclosure() {
    var overlay = document.getElementById("disclosure_modal_overlay");

    if (overlay) {
      overlay.remove();
    }

    document.removeEventListener("keydown", disclosureEscHandler);

    if (window.PBM_MODAL_A11Y) {
      window.PBM_MODAL_A11Y.setBackgroundHidden(false);
    }

    if (disclosurePreviousFocus && typeof disclosurePreviousFocus.focus === "function") {
      disclosurePreviousFocus.focus();
    }

    disclosurePreviousFocus = null;
  }

  function openDisclosure(url) {
    closeDisclosure();

    disclosurePreviousFocus = document.activeElement;

    var overlay = document.createElement("div");
    overlay.id = "disclosure_modal_overlay";
    overlay.className = "disclosure-modal-overlay";
    overlay.setAttribute("role", "dialog");
    overlay.setAttribute("aria-modal", "true");
    overlay.setAttribute("aria-label", "Legal disclosure");
    overlay.innerHTML =
      '<div class="disclosure-modal-body">' +
      '<button type="button" class="disclosure-modal-close" aria-label="Close" onclick="closeDisclosure()">&times;</button>' +
      '<iframe src="' + url + '" title="Disclosure"></iframe>' +
      "</div>";
    overlay.addEventListener("click", function (event) {
      if (event.target === overlay) {
        closeDisclosure();
      }
    });

    document.body.appendChild(overlay);
    if (window.PBM_MODAL_A11Y) {
      window.PBM_MODAL_A11Y.setBackgroundHidden(true);
    }
    document.addEventListener("keydown", disclosureEscHandler);
    overlay.querySelector(".disclosure-modal-close").focus();
  }

  // Exposed globally because the disclosure links use inline onclick handlers.
  window.openDisclosure = openDisclosure;
  window.closeDisclosure = closeDisclosure;

  function revealCta() {
    var cta = document.getElementById("cta-button");
    var initializedPlayers = new WeakSet();

    if (!cta) {
      return;
    }

    if ((new URLSearchParams(window.location.search).get("display_cta") || "").trim().toLowerCase() === "yes") {
      cta.style.removeProperty("display");
      return;
    }

    var playerId = cta.dataset.videoPlayerId;
    var revealAtSeconds = Number.parseInt(
      cta.dataset.revealAtSeconds || "",
      10,
    );

    if (!playerId || !Number.isFinite(revealAtSeconds)) {
      return;
    }

    function initializePlayer(player) {
      if (
        !player ||
        initializedPlayers.has(player) ||
        typeof player.displayHiddenElements !== "function"
      ) {
        return;
      }

      initializedPlayers.add(player);

      if (player.currentTime >= revealAtSeconds) {
        cta.style.removeProperty("display");
        return;
      }

      player.displayHiddenElements(revealAtSeconds, ["#cta-button"], {
        display: "block",
        persist: false,
      });
    }

    document.addEventListener("iframe:connected", function (event) {
      if (event.detail && event.detail.id === playerId) {
        initializePlayer(event.detail.player);
      }
    });

    if (window.vturbSdk && typeof window.vturbSdk.get === "function") {
      initializePlayer(window.vturbSdk.get(playerId));
    }
  }

  function initializeUtilities() {
    var countdowns = document.querySelectorAll("[data-countdown]");

    countdowns.forEach(initializeCountdown);

    revealCta();
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", initializeUtilities);
  } else {
    initializeUtilities();
  }
})();
