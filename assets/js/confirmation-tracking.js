(function () {
  "use strict";

  var settings = document.body.dataset;
  var params = new URLSearchParams(window.location.search);
  var publicOrderPattern = /^ORD-[A-Z0-9]{4}-[A-Z0-9]{4}-[A-Z0-9]{4}$/;
  var candidates = [];
  ['order_id', 'sale_id', 'public_transaction_id'].forEach(function (name) {
    params.getAll(name).forEach(function (value) { candidates.push(value.trim()); });
  });
  var orderId = candidates.length && candidates.every(function (value) {
    return publicOrderPattern.test(value) && value === candidates[0];
  }) ? candidates[0] : '';

  // Event properties are set for each capture rather than persisted across
  // brands or environments in PostHog's browser storage.
  window.confirmationTracking = {
    capture: function (eventName, properties) {
      if (!window.posthog || typeof window.posthog.capture !== 'function') return;
      var eventProperties = Object.assign({}, properties);
      if (settings.trackingBrand) eventProperties.brand = settings.trackingBrand;
      if (settings.trackingEnvironment) eventProperties.environment = settings.trackingEnvironment;
      if (orderId) eventProperties.order_id = orderId;
      if (candidates.length && !orderId) eventProperties.order_correlation = 'invalid';
      if (params.get('simulate_coach_failure') === '1') eventProperties.reason = 'simulated';
      window.posthog.capture(eventName, eventProperties);
    }
  };
})();
