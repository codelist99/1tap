const endpoint = () => process.env.NMI_ENV === "sandbox" ? "https://sandbox.nmi.com/api/transact.php" : "https://secure.nmi.com/api/transact.php";
const cleanIp = value => /^\d{1,3}(?:\.\d{1,3}){3}$/.test(String(value || "")) ? String(value) : "";

export async function chargeToken({ amount, paymentToken, customer, invoice, ip }) {
  if (!process.env.NMI_PRIVATE_KEY) throw new Error("NMI is not configured");
  const fields = { security_key: process.env.NMI_PRIVATE_KEY, type: "sale", amount: Number(amount).toFixed(2), currency: "USD", orderid: String(invoice).slice(0, 30), order_description: "One Tap", payment_token: paymentToken, customer_vault: "add_customer", initiated_by: "customer", stored_credential_indicator: "stored", ipaddress: cleanIp(ip), firstname: customer.firstName, lastname: customer.lastName, email: customer.email, phone: customer.phone, address1: customer.address, city: customer.city, state: customer.state, zip: customer.zip, country: "US" };
  const response = await fetch(endpoint(), { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, body: new URLSearchParams(fields), signal: AbortSignal.timeout(30000) });
  const data = Object.fromEntries(new URLSearchParams(await response.text()));
  if (!response.ok || data.response !== "1") { const error = new Error(data.responsetext || `Gateway HTTP ${response.status}`); error.code = data.response_code || data.response || "declined"; throw error; }
  return { transactionId: data.transactionid || "", customerVaultId: data.customer_vault_id || "", responseCode: data.response_code || data.response };
}
