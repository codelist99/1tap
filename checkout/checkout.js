const $ = id => document.getElementById(id), boxes = [...document.querySelectorAll('[name="addon"]')];
let config, processing = false;
const amount = () => 67 + boxes.reduce((sum, box) => sum + (box.checked ? Number(box.dataset.price) : 0), 0);
const update = () => { const label = `$${amount().toFixed(2)}`; $("total").textContent = label; if (!processing && config) $("pay").textContent = `Complete Secure Order — ${label}`; };
const fail = message => { processing = false; $("error").textContent = message; $("pay").disabled = false; update(); };
boxes.forEach(box => box.addEventListener("change", update));

async function submitToken(response) {
  try {
    const params = new URLSearchParams(location.search);
    const payload = { paymentToken: response.token, addOns: boxes.filter(box => box.checked).map(box => box.value), firstName: $("firstName").value, lastName: $("lastName").value, email: $("email").value, phone: $("phone").value, address: $("address").value, city: $("city").value, state: $("state").value, zip: $("zip").value, affId: params.get("affId") || "", c1: params.get("c1") || "", c2: params.get("c2") || "", c3: params.get("c3") || "", c4: params.get("c4") || "", c5: params.get("c5") || "" };
    const request = await fetch("/api/checkout", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(payload) });
    const result = await request.json();
    if (!request.ok) throw new Error(result.error || "Payment could not be completed");
    location.href = result.next;
  } catch (error) { fail(error.message); }
}

async function load() {
  try {
    const request = await fetch("/api/checkout/config"), data = await request.json();
    if (!request.ok) throw new Error(data.error || "Checkout unavailable");
    config = data;
    const script = document.createElement("script");
    script.src = "https://secure.nmi.com/token/Collect.js";
    script.dataset.tokenizationKey = config.publicKey;
    script.onload = () => { CollectJS.configure({ variant: "inline", styleSniffer: true, fields: { ccnumber: { selector: "#cardNumber", title: "Card Number", placeholder: "Card number" }, ccexp: { selector: "#cardExpiration", title: "Expiration", placeholder: "MM / YY" }, cvv: { selector: "#cardCvv", title: "CVV", placeholder: "CVV" } }, callback: submitToken }); $("pay").disabled = false; update(); };
    script.onerror = () => fail("The secure payment form could not load. Please refresh and try again.");
    document.head.appendChild(script);
  } catch (error) { fail(error.message); }
}

$("paymentForm").addEventListener("submit", event => { event.preventDefault(); if (processing || !config) return; if (!event.currentTarget.reportValidity()) return; processing = true; $("error").textContent = ""; $("pay").disabled = true; $("pay").textContent = "Securely processing…"; CollectJS.startPaymentRequest(); });
load();
