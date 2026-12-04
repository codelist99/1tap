(function () {
  "use strict";

  // Supplied by the static page so asset paths remain explicit and portable.
  var COMMENTS_URL = (window.PBM_LANDING_CONFIG && window.PBM_LANDING_CONFIG.commentsUrl) ||
    "assets/comments.json";
  var AVATARS_URL = (window.PBM_LANDING_CONFIG && window.PBM_LANDING_CONFIG.avatarsUrl) ||
    "avatars/";
  var FEED_ID = "commentsFeed";
  var TYPING_ID = "liveTypingIndicator";
  var POST_COMMENTS = window.PBM_LANDING_CONFIG && window.PBM_LANDING_CONFIG.commentsLayout === "post";
  var configuredCommentLimit = Number(window.PBM_LANDING_CONFIG && window.PBM_LANDING_CONFIG.maxVisibleComments);
  var MAX_VISIBLE_COMMENTS = Number.isInteger(configuredCommentLimit) && configuredCommentLimit > 0
    ? Math.min(configuredCommentLimit, 50) : 15;
  var MIN_DELAY_MS = 7000;
  var MAX_DELAY_MS = 10000;
  var TYPING_LEAD_MS = 900;
  var REACTION_STYLE_ID = "fbLiveReactionStyles";
  var REACTION_STREAM_ID = "fbLiveReactionStream";
  var REACTION_MIN_DELAY_MS = 320;
  var REACTION_MAX_DELAY_MS = 780;
  var REACTION_NUDGE_MIN_DELAY_MS = 1100;
  var REACTION_NUDGE_MAX_DELAY_MS = 2800;
  var EXIT_MODAL_ID = "exitIntentModal";
  var EXIT_MODAL_TOP_THRESHOLD = 12;
  var EXIT_MODAL_TRANSITION_MS = 240;
  // Hard ceiling on the lead POST: a slow or failing write must never trap the
  // visitor on the landing page.
  var EXIT_MODAL_STORE_TIMEOUT_MS = 4500;
  var EXIT_MODAL_FOCUSABLE_SELECTOR = [
    "a[href]",
    "button:not([disabled])",
    "input:not([disabled])",
    "select:not([disabled])",
    "textarea:not([disabled])",
    "[tabindex]:not([tabindex='-1'])"
  ].join(",");
  // Filled from comments.json at load time; empty pools simply disable the
  // feature they back (see normalizeComments).
  var COMMENT_FIRST_NAMES = [];
  var COMMENT_LAST_NAMES = [];
  var COMMENT_CITIES = [];
  var CITY_TOKEN = "{city}";
  var nextFirstName = null;
  var nextLastName = null;
  var nextCity = null;
  var commentCountElement = null;
  var commentCountValue = null;
  var reactionBubbleNudgeStarted = false;
  var REACTION_TYPES = [
    {
      label: "\uD83D\uDC4D",
      background: "#1877f2"
    },
    {
      label: "\u2764",
      background: "#e41e3f"
    }
  ];
  var AVATAR_COLORS = [
    "#4267B2",
    "#45bd62",
    "#e41e3f",
    "#f7b928",
    "#7c3aed",
    "#1877f2",
    "#e46a2e",
    "#059669",
    "#d97706",
    "#2563eb"
  ];

  function onReady(callback) {
    if (document.readyState === "loading") {
      document.addEventListener("DOMContentLoaded", callback);
      return;
    }

    callback();
  }

  function randomInt(min, max) {
    return Math.floor(Math.random() * (max - min + 1)) + min;
  }

  function pick(items) {
    return items[randomInt(0, items.length - 1)];
  }

  function getInitials(fullName) {
    return fullName
      .trim()
      .split(/\s+/)
      .filter(Boolean)
      .slice(0, 2)
      .map(function (part) {
        return part.charAt(0).toUpperCase();
      })
      .join("") || "PB";
  }

  function toStringArray(value) {
    var seen = Object.create(null);

    if (!Array.isArray(value)) {
      return [];
    }

    return value.map(function (item) {
      return typeof item === "string" ? item.trim() : "";
    }).filter(function (item) {
      var key = item.toLowerCase();

      if (!item || seen[key]) {
        return false;
      }

      seen[key] = true;
      return true;
    });
  }

  function normalizeCommentKey(text) {
    return text.trim().replace(/\s+/g, " ").toLowerCase();
  }

  function normalizeAvatarKey(avatar) {
    return avatar.trim().toLowerCase();
  }

  function getAvatarUrl(avatar) {
    return AVATARS_URL.replace(/\/?$/, "/") + avatar.replace(/^\/+/, "");
  }

  function loadPools(data) {
    if (!data || Array.isArray(data)) {
      return;
    }

    if (data.names) {
      COMMENT_FIRST_NAMES = toStringArray(data.names.first);
      COMMENT_LAST_NAMES = toStringArray(data.names.last);
    }

    COMMENT_CITIES = toStringArray(data.cities);

    nextFirstName = createRecentAvoidingPicker(COMMENT_FIRST_NAMES, MAX_VISIBLE_COMMENTS);
    nextLastName = createRecentAvoidingPicker(COMMENT_LAST_NAMES, MAX_VISIBLE_COMMENTS);
    nextCity = createRecentAvoidingPicker(COMMENT_CITIES, MAX_VISIBLE_COMMENTS);
  }

  // Accepts the generated shape ({ text }), the shorthand ({ t }) and the older
  // baked-in shape ({ fullName, comment }), so an older comments.json still works.
  function normalizeComments(data) {
    var comments = Array.isArray(data) ? data : data && data.comments;
    var hasNamePool;
    var hasCityPool;
    var seenComments = Object.create(null);

    loadPools(data);

    if (!Array.isArray(comments)) {
      return [];
    }

    hasNamePool = COMMENT_FIRST_NAMES.length > 0 && COMMENT_LAST_NAMES.length > 0;
    hasCityPool = COMMENT_CITIES.length > 0;

    return comments.map(function (item) {
      var text;

      if (typeof item === "string") {
        text = item;
      } else if (item) {
        text = item.text || item.t || item.comment;
      }

      if (typeof text !== "string" || text.trim() === "") {
        return null;
      }

      return {
        text: text.trim(),
        fullName: (item && item.fullName) || "",
        color: (item && item.color) || "",
        avatar: (item && item.avatar) || ""
      };
    }).filter(function (entry) {
      if (!entry) {
        return false;
      }

      // A comment with no baked-in name needs the pool to render one.
      if (!entry.fullName && !hasNamePool) {
        return false;
      }

      // Drop city lines rather than printing a raw {city} placeholder.
      if (entry.text.indexOf(CITY_TOKEN) !== -1 && !hasCityPool) {
        return false;
      }

      // Treat whitespace- and case-only variants as the same comment. This also
      // prevents separate JSON objects with identical text bypassing the picker.
      var key = normalizeCommentKey(entry.text);

      if (seenComments[key]) {
        return false;
      }

      seenComments[key] = true;
      return true;
    });
  }

  // Keep generated names and cities varied across the same number of draws as
  // visible comments. A shuffled bag alone can repeat across its pass boundary.
  //
  // The window is clamped to items.length - 1 so a choice always remains available
  // (a 3-item pool cannot honour a 15-draw window).
  function createRecentAvoidingPicker(items, windowSize) {
    var recent = [];
    var limit = Math.min(windowSize, Math.max(0, items.length - 1));

    return function next() {
      var available;
      var value;

      if (!items.length) {
        return null;
      }

      available = items.filter(function (item) {
        return recent.indexOf(item) === -1;
      });
      value = pick(available);

      recent.push(value);

      while (recent.length > limit) {
        recent.shift();
      }

      return value;
    };
  }

  // First and last names run on independent windows, so neither a shared first
  // name nor a shared surname can appear twice within the visible feed.
  function nextFullName() {
    if (!nextFirstName || !nextLastName) {
      return "";
    }

    return nextFirstName() + " " + nextLastName();
  }

  // Turns a stored entry into the { fullName, comment } pair the renderer wants:
  // a name is drawn per render (not per entry) and {city} is swapped for a city,
  // so the same line reads differently each time it comes round.
  function resolveComment(entry) {
    var text = entry.text;

    if (text.indexOf(CITY_TOKEN) !== -1) {
      text = text.split(CITY_TOKEN).join(nextCity ? nextCity() : pick(COMMENT_CITIES));
    }

    return {
      fullName: entry.fullName || nextFullName(),
      comment: text,
      color: entry.color,
      avatar: entry.avatar
    };
  }

  function createTextElement(tagName, className, text) {
    var element = document.createElement(tagName);

    if (className) {
      element.className = className;
    }

    element.textContent = text;
    return element;
  }

  function isReducedMotionEnabled() {
    return window.matchMedia &&
      window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  }

  function isCoarsePointer() {
    return window.matchMedia &&
      window.matchMedia("(pointer: coarse)").matches;
  }

  function trackExitIntentEvent(eventName) {
    if (window.posthog && typeof window.posthog.capture === "function") {
      window.posthog.capture(eventName);
    }
  }

  function getFocusableElements(container) {
    return Array.prototype.slice.call(container.querySelectorAll(EXIT_MODAL_FOCUSABLE_SELECTOR)).filter(function (element) {
      return element.offsetWidth > 0 ||
        element.offsetHeight > 0 ||
        element.getClientRects().length > 0;
    });
  }

  function isTopExitIntent(event) {
    var relatedTarget = event.relatedTarget || event.toElement;

    return !relatedTarget &&
      event.clientY <= EXIT_MODAL_TOP_THRESHOLD &&
      event.clientX >= 0 &&
      event.clientX <= window.innerWidth;
  }

  function getCurrentCheckoutUrl(modal, form) {
    if (window.PBM_CHECKOUT && typeof window.PBM_CHECKOUT.getUrl === "function") {
      try {
        return window.PBM_CHECKOUT.getUrl(form);
      } catch (error) {
        // Fall back to the initialized DOM values if URL construction fails.
      }
    }

    return modal.getAttribute("data-checkout-url") || form.action;
  }

  function initializeExitIntentModal() {
    var modal = document.getElementById(EXIT_MODAL_ID);
    var panel;
    var form;
    var closeButtons;
    var previousFocus = null;
    var closeTimer = null;
    var hasTriggered = false;

    if (!modal || isCoarsePointer()) {
      return;
    }

    panel = modal.querySelector(".pf-exit-modal__panel");
    form = modal.querySelector("[data-exit-intent-form]");
    closeButtons = modal.querySelectorAll("[data-exit-intent-close]");

    if (!panel) {
      return;
    }

    function openModal() {
      if (hasTriggered || !modal.hidden ||
          (POST_COMMENTS && document.body.classList.contains("pcm-modal-open"))) {
        return;
      }

      hasTriggered = true;
      document.removeEventListener("mouseout", handleMouseOut);
      previousFocus = document.activeElement;

      if (closeTimer) {
        window.clearTimeout(closeTimer);
        closeTimer = null;
      }

      modal.hidden = false;
      document.body.classList.add("pf-exit-modal-open");

      if (window.PBM_MODAL_A11Y) {
        window.PBM_MODAL_A11Y.setBackgroundHidden(true);
      }

      window.requestAnimationFrame(function () {
        modal.classList.add("is-visible");
      });

      try {
        panel.focus({ preventScroll: true });
      } catch (error) {
        panel.focus();
      }

      trackExitIntentEvent("exit_intent_modal_shown");
    }

    function closeModal() {
      if (modal.hidden) {
        return;
      }

      modal.classList.remove("is-visible");
      document.body.classList.remove("pf-exit-modal-open");
      trackExitIntentEvent("exit_intent_modal_closed");

      closeTimer = window.setTimeout(function () {
        modal.hidden = true;

        if (window.PBM_MODAL_A11Y) {
          window.PBM_MODAL_A11Y.setBackgroundHidden(false);
        }

        if (previousFocus && typeof previousFocus.focus === "function") {
          previousFocus.focus();
        }
      }, EXIT_MODAL_TRANSITION_MS);
    }

    function handleMouseOut(event) {
      if (isTopExitIntent(event)) {
        openModal();
      }
    }

    function handleKeydown(event) {
      var focusableElements;
      var firstElement;
      var lastElement;

      if (modal.hidden) {
        return;
      }

      if (event.key === "Escape") {
        event.preventDefault();
        closeModal();
        return;
      }

      if (event.key !== "Tab") {
        return;
      }

      focusableElements = getFocusableElements(modal);

      if (!focusableElements.length) {
        event.preventDefault();
        panel.focus();
        return;
      }

      firstElement = focusableElements[0];
      lastElement = focusableElements[focusableElements.length - 1];

      if (event.shiftKey && document.activeElement === firstElement) {
        event.preventDefault();
        lastElement.focus();
        return;
      }

      if (!event.shiftKey && document.activeElement === lastElement) {
        event.preventDefault();
        firstElement.focus();
      }
    }

    Array.prototype.forEach.call(closeButtons, function (closeButton) {
      closeButton.addEventListener("click", closeModal);
    });

    if (form) {
      form.addEventListener("submit", function (event) {
        var checkoutUrl = getCurrentCheckoutUrl(modal, form);
        var storeEndpoint = modal.getAttribute("data-store-endpoint");
        var target;
        var submitButton;
        var posthogDistinctId;
        var requestBody;
        var checkoutTracking;
        var navigated = false;

        event.preventDefault();
        checkoutTracking = window.PBM_EVERFLOW
          ? window.PBM_EVERFLOW.trackInitiateCheckout()
          : Promise.resolve();
        trackExitIntentEvent("exit_intent_modal_submitted");

        posthogDistinctId = window.PBM_POSTHOG &&
          typeof window.PBM_POSTHOG.identifyLead === "function"
          ? window.PBM_POSTHOG.identifyLead(form)
          : "";

        target = checkoutUrl || form.action;

        function goToCheckout() {
          if (navigated) {
            return;
          }

          navigated = true;
          // Share the main CTA's attempt and its 800 ms tracking limit.
          checkoutTracking.then(function () {
            window.location.assign(target);
          }, function () {
            window.location.assign(target);
          });
        }

        if (!storeEndpoint) {
          goToCheckout();
          return;
        }

        submitButton = form.querySelector("[type='submit']");

        if (submitButton) {
          submitButton.disabled = true;
        }

        requestBody = new URLSearchParams(new FormData(form));

        if (
          window.PBM_TRACKING &&
          typeof window.PBM_TRACKING.addToLeadRequest === "function"
        ) {
          window.PBM_TRACKING.addToLeadRequest(requestBody);
        }

        if (posthogDistinctId) {
          requestBody.set("posthogDistinctId", posthogDistinctId);
        }

        window.setTimeout(goToCheckout, EXIT_MODAL_STORE_TIMEOUT_MS);

        // Navigate on success AND on failure - a dropped lead write must not block
        // the visitor from reaching checkout.
        window.fetch(storeEndpoint, {
          method: "POST",
          credentials: "same-origin",
          keepalive: true,
          headers: { "Content-Type": "application/x-www-form-urlencoded;charset=UTF-8" },
          body: requestBody.toString()
        }).then(function (response) {
          trackExitIntentEvent(response.ok ? "exit_intent_lead_saved" : "exit_intent_lead_failed");
          goToCheckout();
        }, function () {
          trackExitIntentEvent("exit_intent_lead_failed");
          goToCheckout();
        });
      });
    }

    document.addEventListener("mouseout", handleMouseOut);
    document.addEventListener("keydown", handleKeydown);
  }

  function injectReactionStyles() {
    var style;

    if (document.getElementById(REACTION_STYLE_ID)) {
      return;
    }

    style = document.createElement("style");
    style.id = REACTION_STYLE_ID;
    style.textContent = [
      ".video-stage{z-index:1;}",
      ".fb-reaction-summary--animated{position:relative;z-index:10000;overflow:visible;background:#fff;}",
      ".fb-reaction-summary-copy{position:relative;padding-top:32px;text-align:left;}",
      ".live-reaction-stream{position:absolute;top:-126px;left:0;z-index:10001;width:168px;height:158px;overflow:hidden;pointer-events:none;}",
      ".live-reaction-particle{position:absolute;bottom:0;display:flex;align-items:center;justify-content:center;border:2px solid rgba(255,255,255,.9);border-radius:9999px;color:#fff;line-height:1;box-shadow:0 5px 14px rgba(0,0,0,.26);animation:live-reaction-rise var(--reaction-duration,2200ms) cubic-bezier(.18,.74,.28,1) forwards;will-change:transform,opacity;}",
      ".reaction-bubble{backface-visibility:hidden;transform:translateZ(0);}",
      ".reaction-bubble.is-nudging{animation:reaction-bubble-nudge .9s cubic-bezier(.16,1,.3,1);transform-origin:center;will-change:transform;}",
      "@keyframes live-reaction-rise{0%{opacity:0;transform:translate3d(0,8px,0) scale(.62) rotate(var(--reaction-tilt-start,-8deg));}16%{opacity:1;transform:translate3d(var(--reaction-sway-start,4px),-8px,0) scale(1) rotate(0deg);}68%{opacity:.96;transform:translate3d(var(--reaction-sway-mid,-10px),-82px,0) scale(1.05) rotate(var(--reaction-tilt-mid,8deg));}100%{opacity:0;transform:translate3d(var(--reaction-sway-end,12px),-126px,0) scale(.74) rotate(var(--reaction-tilt-end,-14deg));}}",
      "@keyframes reaction-bubble-nudge{0%,100%{transform:translate3d(0,0,0) scale(1);}28%{transform:translate3d(0,-2px,0) scale(1.14);}58%{transform:translate3d(0,-1px,0) scale(1.06);}78%{transform:translate3d(0,0,0) scale(1.02);}}",
      "@media (min-width:768px){.fb-reaction-summary-copy{padding-top:36px;}.live-reaction-stream{top:-158px;width:188px;height:194px;}.live-reaction-particle{animation-name:live-reaction-rise-large;}@keyframes live-reaction-rise-large{0%{opacity:0;transform:translate3d(0,8px,0) scale(.62) rotate(var(--reaction-tilt-start,-8deg));}16%{opacity:1;transform:translate3d(var(--reaction-sway-start,4px),-8px,0) scale(1) rotate(0deg);}68%{opacity:.96;transform:translate3d(var(--reaction-sway-mid,-10px),-104px,0) scale(1.05) rotate(var(--reaction-tilt-mid,8deg));}100%{opacity:0;transform:translate3d(var(--reaction-sway-end,12px),-158px,0) scale(.74) rotate(var(--reaction-tilt-end,-14deg));}}}",
      "@media (prefers-reduced-motion:reduce){.live-reaction-stream{display:none;}.reaction-bubble.is-nudging{animation:none;}}"
    ].join("");

    document.head.appendChild(style);
  }

  function getAncestorByTagName(element, tagName) {
    var current = element;
    var normalizedTagName = tagName.toUpperCase();

    while (current && current.tagName !== normalizedTagName) {
      current = current.parentElement;
    }

    return current;
  }

  function getReactionSummaryTarget() {
    var reactionBubble = document.querySelector(".reaction-bubble");
    var section;
    var target;

    if (!reactionBubble) {
      return null;
    }

    section = getAncestorByTagName(reactionBubble, "section");
    target = reactionBubble.parentElement;

    if (!section || !target || !section.contains(target)) {
      return null;
    }

    return {
      section: section,
      target: target
    };
  }

  function parseDisplayCount(text) {
    var match = String(text || "").replace(/,/g, "").match(/(\d+(?:\.\d+)?)\s*([KkMm])?/);
    var value;

    if (!match) {
      return null;
    }

    value = parseFloat(match[1]);

    if (!Number.isFinite(value)) {
      return null;
    }

    if (match[2] && match[2].toLowerCase() === "k") {
      value *= 1000;
    }

    if (match[2] && match[2].toLowerCase() === "m") {
      value *= 1000000;
    }

    return Math.round(value);
  }

  function formatCommentCount(count) {
    return count.toLocaleString("en-US") + " " + (count === 1 ? "Comment" : "Comments");
  }

  function getCommentCountElement() {
    var explicitCount = document.querySelector("[data-comment-count]");

    if (explicitCount) {
      return explicitCount;
    }

    var summary = getReactionSummaryTarget();
    var children;
    var i;

    if (!summary) {
      return null;
    }

    children = summary.section.querySelectorAll("span");

    for (i = 0; i < children.length; i += 1) {
      if (children[i].tagName === "SPAN" && /\bComments?\b/.test(children[i].textContent)) {
        return children[i];
      }
    }

    return null;
  }

  function initializeCommentCount() {
    commentCountElement = getCommentCountElement();
    commentCountValue = commentCountElement ? parseDisplayCount(commentCountElement.textContent) : null;
  }

  function incrementCommentCount() {
    if (!commentCountElement || commentCountValue === null) {
      initializeCommentCount();
    }

    if (!commentCountElement || commentCountValue === null) {
      return;
    }

    // The composer may have added a local comment since the last feed update.
    commentCountValue = parseDisplayCount(commentCountElement.textContent) ?? commentCountValue;
    commentCountValue += 1;
    commentCountElement.textContent = formatCommentCount(commentCountValue);
    document.querySelectorAll("[data-comment-total]").forEach(function (element) {
      element.textContent = commentCountValue.toLocaleString("en-US");
    });
  }

  function createReactionParticle(container) {
    var reaction = pick(REACTION_TYPES);
    var particle = document.createElement("span");
    var size = randomInt(20, 28);
    var duration = randomInt(1900, 2700);
    var containerWidth = container.offsetWidth || 118;
    var maxRight = Math.max(0, containerWidth - size - 2);

    particle.className = "live-reaction-particle";
    particle.setAttribute("aria-hidden", "true");
    particle.textContent = reaction.label;
    particle.style.width = size + "px";
    particle.style.height = size + "px";
    particle.style.right = randomInt(0, maxRight) + "px";
    particle.style.fontSize = Math.round(size * 0.55) + "px";
    particle.style.background = reaction.background;
    particle.style.setProperty("--reaction-duration", duration + "ms");
    particle.style.setProperty("--reaction-sway-start", randomInt(-7, 7) + "px");
    particle.style.setProperty("--reaction-sway-mid", randomInt(-22, 22) + "px");
    particle.style.setProperty("--reaction-sway-end", randomInt(-32, 32) + "px");
    particle.style.setProperty("--reaction-tilt-start", randomInt(-16, 16) + "deg");
    particle.style.setProperty("--reaction-tilt-mid", randomInt(-14, 14) + "deg");
    particle.style.setProperty("--reaction-tilt-end", randomInt(-22, 22) + "deg");

    particle.addEventListener("animationend", function () {
      particle.remove();
    });

    window.setTimeout(function () {
      if (particle.parentNode) {
        particle.remove();
      }
    }, duration + 150);

    return particle;
  }

  function emitReaction(container) {
    if (document.hidden || !container.parentNode) {
      return;
    }

    container.appendChild(createReactionParticle(container));
  }

  function scheduleNextReaction(container) {
    window.setTimeout(function () {
      emitReaction(container);

      if (container.parentNode) {
        scheduleNextReaction(container);
      }
    }, randomInt(REACTION_MIN_DELAY_MS, REACTION_MAX_DELAY_MS));
  }

  function getReactionBubbles() {
    return Array.prototype.slice.call(document.querySelectorAll("span.reaction-bubble"));
  }

  function nudgeReactionBubble(bubble) {
    if (!bubble || bubble.classList.contains("is-nudging")) {
      return;
    }

    bubble.classList.add("is-nudging");
    bubble.addEventListener("animationend", function handleAnimationEnd() {
      bubble.classList.remove("is-nudging");
      bubble.removeEventListener("animationend", handleAnimationEnd);
    });
  }

  function scheduleNextReactionBubbleNudge() {
    window.setTimeout(function () {
      var bubbles;

      if (!document.hidden) {
        bubbles = getReactionBubbles();

        if (bubbles.length) {
          nudgeReactionBubble(pick(bubbles));
        }
      }

      scheduleNextReactionBubbleNudge();
    }, randomInt(REACTION_NUDGE_MIN_DELAY_MS, REACTION_NUDGE_MAX_DELAY_MS));
  }

  function initializeReactionBubbleNudges() {
    if (reactionBubbleNudgeStarted || isReducedMotionEnabled()) {
      return;
    }

    reactionBubbleNudgeStarted = true;
    injectReactionStyles();
    scheduleNextReactionBubbleNudge();
  }

  function initializeReactionStream() {
    var summary;
    var stream;
    var i;

    if (isReducedMotionEnabled() || document.getElementById(REACTION_STREAM_ID)) {
      return;
    }

    summary = getReactionSummaryTarget();

    if (!summary) {
      return;
    }

    injectReactionStyles();

    summary.section.classList.add("fb-reaction-summary--animated");
    summary.target.classList.add("fb-reaction-summary-copy");

    stream = document.createElement("div");
    stream.id = REACTION_STREAM_ID;
    stream.className = "live-reaction-stream";
    stream.setAttribute("aria-hidden", "true");
    summary.target.insertBefore(stream, summary.target.firstChild);

    for (i = 0; i < 4; i += 1) {
      window.setTimeout(function () {
        emitReaction(stream);
      }, i * 260);
    }

    scheduleNextReaction(stream);
  }

  function createPostCommentReactions() {
    var count = randomInt(1, 3);
    var reactions = pick([["like"], ["like", "care"], ["love", "like"], ["love", "wow"]]);
    var summary = document.createElement("span");
    var icons = document.createElement("span");
    var reactionsUrl = (window.PBM_LANDING_CONFIG && window.PBM_LANDING_CONFIG.reactionsUrl) ||
      "/assets/fb-v2/reactions/";

    summary.className = "fb-post__rx";
    summary.setAttribute("aria-label", count + (count === 1 ? " reaction" : " reactions"));
    summary.appendChild(createTextElement("span", "", String(count)));
    icons.className = "fb-post__rx-gs";
    icons.setAttribute("aria-hidden", "true");

    reactions.forEach(function (reaction) {
      var icon = document.createElement("img");
      icon.className = "fb-post__rg";
      icon.src = reactionsUrl.replace(/\/?$/, "/") + reaction + ".svg";
      icon.alt = "";
      icon.width = 18;
      icon.height = 18;
      icons.appendChild(icon);
    });

    summary.appendChild(icons);
    return summary;
  }

  function createCommentElement(comment, commentKey) {
    var row = document.createElement("div");
    var avatar = document.createElement("div");
    var body = document.createElement("div");
    var bubble = document.createElement("div");
    var name = createTextElement("div", "comment-name", comment.fullName);
    var text = createTextElement("p", "mt-0.5 text-sm leading-snug", comment.comment);
    var meta = document.createElement("div");
    var time = createTextElement("span", "", "Just Now");
    var like = createTextElement(POST_COMMENTS ? "button" : "span", "", "Like");
    var reply = createTextElement(POST_COMMENTS ? "button" : "span", "", "Reply");

    row.className = POST_COMMENTS ? "fb-live-comment fb-post__cmt is-new"
      : "fb-live-comment fb-live-comment--new flex gap-2 mb-2.5";
    row.setAttribute("data-comment-key", commentKey);
    avatar.className = POST_COMMENTS ? "comment-avatar fb-post__av" : "comment-avatar";

    if (comment.avatar) {
      row.setAttribute("data-avatar-key", normalizeAvatarKey(comment.avatar));
      avatar.style.backgroundImage = "url(" + getAvatarUrl(comment.avatar) + ")";
      avatar.setAttribute("aria-hidden", "true");
    } else {
      avatar.style.background = comment.color || pick(AVATAR_COLORS);
      avatar.textContent = getInitials(comment.fullName);
    }
    body.className = POST_COMMENTS ? "fb-post__cmt-body" : "flex-1 min-w-0";
    bubble.className = POST_COMMENTS ? "comment-bubble fb-post__bubble" : "comment-bubble";
    meta.className = POST_COMMENTS ? "fb-post__cmeta" : "flex gap-3 pl-3 pt-0.5 text-xs";
    meta.style.color = "#65676b";

    if (POST_COMMENTS) {
      name.className = "comment-name fb-post__cmt-name";
      text.className = "";
      time.className = "fb-post__cmeta-age";
      like.type = "button";
      like.setAttribute("aria-pressed", "false");
      reply.type = "button";
    }

    bubble.appendChild(name);
    bubble.appendChild(text);
    if (!POST_COMMENTS) meta.appendChild(time);
    meta.appendChild(like);
    meta.appendChild(reply);
    if (POST_COMMENTS) {
      meta.appendChild(time);
      meta.appendChild(createPostCommentReactions());
    }
    body.appendChild(bubble);
    body.appendChild(meta);
    row.appendChild(avatar);
    row.appendChild(body);

    return row;
  }

  function setTypingVisible(typingIndicator, isVisible) {
    if (!typingIndicator) {
      return;
    }

    typingIndicator.classList.toggle("is-visible", isVisible);
  }

  function trimComments(feed) {
    while (feed.children.length > MAX_VISIBLE_COMMENTS) {
      feed.removeChild(feed.lastElementChild);
    }
  }

  function getVisibleCommentKeys(feed) {
    var keys = [];

    Array.prototype.forEach.call(feed.querySelectorAll(".fb-live-comment"), function (row) {
      var sourceKey = row.getAttribute("data-comment-key");
      var text = row.querySelector(".comment-bubble p");

      if (sourceKey) {
        keys.push(sourceKey);
      }

      if (text) {
        keys.push(normalizeCommentKey(text.textContent));
      }
    });

    return keys;
  }

  function getVisibleAvatarKeys(feed) {
    var keys = [];

    Array.prototype.forEach.call(feed.querySelectorAll(".fb-live-comment"), function (row) {
      var avatarKey = row.getAttribute("data-avatar-key");

      if (avatarKey) {
        keys.push(normalizeAvatarKey(avatarKey));
      }
    });

    return keys;
  }

  function addRandomComment(feed, comments) {
    var available;
    var comment;
    var entry;
    var entryIndex;
    var visibleAvatarKeys;
    var visibleKeys;

    if (!comments.length) {
      return;
    }

    visibleKeys = getVisibleCommentKeys(feed);
    visibleAvatarKeys = getVisibleAvatarKeys(feed);
    available = comments.filter(function (comment) {
      return visibleKeys.indexOf(normalizeCommentKey(comment.text)) === -1 &&
        (!comment.avatar || visibleAvatarKeys.indexOf(normalizeAvatarKey(comment.avatar)) === -1);
    });

    // A placeholder can resolve to the same visible text as another template.
    // Try each eligible source at most once and only insert a unique result.
    while (available.length) {
      entryIndex = randomInt(0, available.length - 1);
      entry = available.splice(entryIndex, 1)[0];
      comment = resolveComment(entry);

      if (visibleKeys.indexOf(normalizeCommentKey(comment.comment)) === -1 &&
          (!comment.avatar || visibleAvatarKeys.indexOf(normalizeAvatarKey(comment.avatar)) === -1)) {
        feed.insertBefore(
          createCommentElement(comment, normalizeCommentKey(entry.text)),
          feed.firstElementChild
        );
        trimComments(feed);
        incrementCommentCount();
        return;
      }
    }
  }

  function scheduleNextComment(feed, comments, typingIndicator) {
    var delay = randomInt(MIN_DELAY_MS, MAX_DELAY_MS);
    var typingLead = Math.min(TYPING_LEAD_MS, Math.max(0, delay - 300));

    window.setTimeout(function () {
      setTypingVisible(typingIndicator, true);
    }, delay - typingLead);

    window.setTimeout(function () {
      setTypingVisible(typingIndicator, false);
      addRandomComment(feed, comments);
      scheduleNextComment(feed, comments, typingIndicator);
    }, delay);
  }

  function loadComments() {
    return window.fetch(COMMENTS_URL, { cache: "no-store" })
      .then(function (response) {
        if (!response.ok) {
          throw new Error("Unable to load comments JSON");
        }

        return response.json();
      })
      .then(normalizeComments)
      .catch(function (error) {
        window.console.warn("Live comments disabled:", error.message);
        return [];
      });
  }

  onReady(function () {
    var feed = document.getElementById(FEED_ID);
    var typingIndicator = document.getElementById(TYPING_ID);

    initializeExitIntentModal();
    initializeReactionStream();
    initializeReactionBubbleNudges();
    initializeCommentCount();

    if (!feed) {
      return;
    }

    setTypingVisible(typingIndicator, false);
    trimComments(feed);

    loadComments().then(function (comments) {
      if (!comments.length) {
        return;
      }

      scheduleNextComment(feed, comments, typingIndicator);
    });
  });
})();
