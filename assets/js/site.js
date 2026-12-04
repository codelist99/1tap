(function () {
  "use strict";

  var siteScript = document.currentScript;
  var checkoutLink = document.querySelector("[data-checkout-link]");
  var CHECKOUT_BASE_URL = checkoutLink
    ? checkoutLink.getAttribute("href")
    : (siteScript && siteScript.getAttribute("data-checkout-base-url")) || "";
  var checkoutContactQueryEnabled = siteScript && siteScript.getAttribute("data-checkout-contact-query-enabled") === "true";
  var POSTHOG_STORAGE_KEY = "posthog_lead_distinct_id";
  var SENDGRID_TRACKING_PARAMS = ["affId", "c1"];
  var MAX_SENDGRID_CUSTOM_FIELD_LENGTH = 1000;
  var orderGuardEnabled = siteScript && siteScript.getAttribute("data-order-guard-enabled") === "true";
  var orderStatusRequest;

  function recheckOrder() {
    if (orderStatusRequest) {
      return;
    }
    orderStatusRequest = Promise.resolve().then(function () {
      return window.fetch("/api/order-status", { credentials: "same-origin", cache: "no-store" });
    }).then(function (response) {
      return response.ok ? response.json() : null;
    }).then(function (status) {
      if (status && status.ordered === true) {
        window.location.replace("/already-ordered");
      }
    }).catch(function () {
      // Every checkout still passes through the Worker's cookie check.
    }).then(function () {
      orderStatusRequest = null;
    });
  }

  if (orderGuardEnabled) {
    // Some browsers restore a saved page without reporting persisted=true.
    window.addEventListener("pageshow", recheckOrder);
    window.addEventListener("focus", recheckOrder);
    document.addEventListener("visibilitychange", function () {
      if (document.visibilityState === "visible") {
        recheckOrder();
      }
    });
  }

  var EVERFLOW_ENDPOINT = "/api/everflow/initiate-checkout";
  var EVERFLOW_TIMEOUT_MS = 800;
  var checkoutEvent;

  function trackInitiateCheckout() {
    var landingParams = new URLSearchParams(window.location.search);
    var transactionId = landingParams.get("c3") || "";

    // Redirect linking already recorded the click. Without its ID we cannot
    // attribute this event; never generate a replacement click or conversion.
    if (!/^[a-f0-9]{32}$/i.test(transactionId)) {
      return Promise.resolve({ status: "missing_or_invalid_click_id" });
    }

    // Share one attempt per page, including failures: a lost response does not
    // prove Everflow missed the conversion, so retrying could double count it.
    if (!checkoutEvent) {
      checkoutEvent = new Promise(function (resolve) {
        var finished = false;
        var timeout = window.setTimeout(function () { finish("timeout"); }, EVERFLOW_TIMEOUT_MS);

        function finish(status) {
          if (finished) {
            return;
          }

          finished = true;
          window.clearTimeout(timeout);
          resolve({ status: status });
        }

        Promise.resolve().then(function () {
          var landingPath = window.location.pathname;
          var body = new URLSearchParams({
            transaction_id: transactionId,
            landing_path: landingPath
          });
          var c1 = landingParams.get("c1");
          if (/^\/fb\/premium(?:\/2b)?\/?$/.test(landingPath) && c1 && /^\d{1,16}$/.test(c1)) {
            body.set("c1", c1);
          }
          return window.fetch(EVERFLOW_ENDPOINT, {
            method: "POST",
            credentials: "same-origin",
            keepalive: true,
            headers: { "Content-Type": "application/x-www-form-urlencoded;charset=UTF-8" },
            body: body.toString()
          });
        }).then(function (response) {
          // Accepted by our Worker; final conversion credit is verified in Everflow.
          finish(response.status === 202 ? "accepted" : "failed");
        }).catch(function () { finish("failed"); });
      });
    }

    return checkoutEvent;
  }

  window.PBM_EVERFLOW = { trackInitiateCheckout: trackInitiateCheckout };

  function addTrackingParamsToLeadRequest(requestBody) {
    var landingParams;

    if (!requestBody || typeof requestBody.set !== "function") {
      return requestBody;
    }

    landingParams = new URLSearchParams(window.location.search);

    SENDGRID_TRACKING_PARAMS.forEach(function (paramName) {
      var value = (landingParams.get(paramName) || "")
        .trim()
        .slice(0, MAX_SENDGRID_CUSTOM_FIELD_LENGTH);

      if (value) {
        requestBody.set(paramName, value);
      }
    });

    return requestBody;
  }

  window.PBM_TRACKING = window.PBM_TRACKING || {};
  window.PBM_TRACKING.addToLeadRequest = addTrackingParamsToLeadRequest;

  function createLeadDistinctId() {
    if (window.crypto && typeof window.crypto.randomUUID === "function") {
      return "lead:" + window.crypto.randomUUID();
    }

    if (window.crypto && typeof window.crypto.getRandomValues === "function") {
      var randomBytes = new Uint8Array(16);

      window.crypto.getRandomValues(randomBytes);

      return "lead:" + Array.prototype.map.call(randomBytes, function (byte) {
        return byte.toString(16).padStart(2, "0");
      }).join("");
    }

    return "";
  }

  function getFormContact(form) {
    var fields = form && form.elements;
    if (fields && fields.fullName && fields.emailAddress && fields.phoneNumber) {
      return {
        fullName: fields.fullName.value,
        emailAddress: fields.emailAddress.value,
        phoneNumber: fields.phoneNumber.value
      };
    }
  }

  function identifyContact(contact) {
    if (!contact || !window.posthog || typeof window.posthog.identify !== "function") {
      return "";
    }

    var distinctId = createLeadDistinctId();

    if (!distinctId) {
      return "";
    }

    try {
      window.localStorage.setItem(POSTHOG_STORAGE_KEY, distinctId);
    } catch (error) {
      // Session storage below still preserves identity for a same-tab checkout.
    }

    try {
      window.sessionStorage.setItem(POSTHOG_STORAGE_KEY, distinctId);
    } catch (error) {
      // PostHog can still identify the lead when browser storage is unavailable.
    }

    window.posthog.identify(distinctId, {
      email: contact.emailAddress.trim().toLowerCase(),
      phone: contact.phoneNumber.trim(),
      name: contact.fullName.trim(),
      lifecycle_stage: "checkout_prospect"
    });

    if (typeof window.posthog.capture === "function") {
      window.posthog.capture("checkout_prospect_created");
    }

    return distinctId;
  }

  window.PBM_POSTHOG = window.PBM_POSTHOG || {};
  window.PBM_POSTHOG.identifyLead = function (form) { return identifyContact(getFormContact(form)); };
  window.PBM_POSTHOG.identifyContact = identifyContact;

  window.PBM_MODAL_A11Y = {
    setBackgroundHidden: function (isHidden) {
      document.querySelectorAll("main, footer").forEach(function (element) {
        if (isHidden) {
          element.setAttribute("aria-hidden", "true");
          element.setAttribute("inert", "");
          return;
        }

        element.removeAttribute("aria-hidden");
        element.removeAttribute("inert");
      });
    }
  };

  function addCheckoutContactParams(query, contact) {
    var nameParts = contact.fullName.trim().split(/\s+/);
    var contactParams = {
      first_name: nameParts.shift(),
      last_name: nameParts.join(" "),
      email: contact.emailAddress.trim(),
      phone: "+1" + contact.phoneNumber
    };
    // Remove stale contact fields without re-encoding the affiliate parameters.
    var parts = query ? query.split("&").filter(function (part) {
      var key = part.split("=", 1)[0];
      try {
        key = decodeURIComponent(key.replace(/\+/g, " "));
      } catch (error) {
        return true;
      }
      return !Object.prototype.hasOwnProperty.call(contactParams, key)
        && ["firstName", "firstname", "lastName", "lastname"].indexOf(key) === -1;
    }) : [];
    Object.keys(contactParams).forEach(function (key) {
      parts.push(key + "=" + encodeURIComponent(contactParams[key]));
    });
    return parts.join("&");
  }

  function buildCheckoutUrl(contact) {
    var checkoutUrl = new URL(CHECKOUT_BASE_URL, window.location.href);
    var landingQuery = window.location.search.slice(1);
    var checkoutHash = checkoutUrl.hash;
    var query = checkoutUrl.search.slice(1);

    // Append the incoming query string without parsing or re-encoding it so names,
    // values, duplicate parameters, order, and encoding reach checkout unchanged.
    if (landingQuery) {
      query += (query ? "&" : "") + landingQuery;
    }
    if (contact && (checkoutContactQueryEnabled
      || (window.PBM_LANDING_CONFIG && window.PBM_LANDING_CONFIG.checkoutContactQueryEnabled === true))) {
      query = addCheckoutContactParams(query, contact);
    }

    checkoutUrl.search = "";
    checkoutUrl.hash = "";
    return checkoutUrl.href + (query ? "?" + query : "") + checkoutHash;
  }

  // Popups pass the submitted form here. Links use the same builder without contact details.
  window.PBM_CHECKOUT = window.PBM_CHECKOUT || {};
  window.PBM_CHECKOUT.getUrl = function (form) { return buildCheckoutUrl(getFormContact(form)); };
  window.PBM_CHECKOUT.getUrlForContact = buildCheckoutUrl;

  function initializeCheckoutLinks() {
    var checkoutUrl = buildCheckoutUrl();

    document.querySelectorAll("[data-checkout-url]").forEach(function (element) {
      element.setAttribute("data-checkout-url", checkoutUrl);
    });

    document.querySelectorAll("[data-checkout-link]").forEach(function (element) {
      element.setAttribute("href", checkoutUrl);
    });

    document.querySelectorAll("[data-checkout-form]").forEach(function (form) {
      form.setAttribute("action", checkoutUrl);
    });

    document.querySelectorAll("input[name='phoneNumber']").forEach(function (input) {
      input.addEventListener("input", function () {
        input.value = input.value.replace(/\D/g, "").slice(0, 10);
      });
    });
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", initializeCheckoutLinks);
  } else {
    initializeCheckoutLinks();
  }
})();
