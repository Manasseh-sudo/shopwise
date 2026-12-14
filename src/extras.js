import { readQueue } from "./offline.js";

const byId = (id) => document.getElementById(id);
const money = (value) => `K${new Intl.NumberFormat("en-ZM", { maximumFractionDigits: 2 }).format(value)}`;
const share = (text) => window.open(`https://wa.me/?text=${encodeURIComponent(text)}`, "_blank", "noopener");
let receipt = null;

export function buildReceipt(shopName, method, lines) {
  const total = lines.reduce((sum, { product, quantity }) => sum + product.price * quantity, 0);
  return [shopName, new Date().toLocaleString("en-ZM"), "",
    ...lines.map(({ product, quantity }) => `${quantity} x ${product.name}: ${money(product.price * quantity)}`),
    "", `Total: ${money(total)} (${method})`, "Thank you!"].join("\n");
}

export function offerReceipt(text) {
  receipt = text;
  byId("share-receipt").hidden = false;
}

export const shareReceipt = () => receipt && share(receipt);

export function clearReceipt() {
  receipt = null;
  byId("share-receipt").hidden = true;
}

export function showLowStock(products) {
  const low = products.filter((product) => product.stock <= product.reorderAt);
  const button = byId("low-stock");
  button.hidden = !low.length;
  button.textContent = `Low stock: ${low.length} item(s). Tap to view`;
  button.onclick = () => {
    const list = low.map((product) => `${product.name}: ${product.stock} left`).join("\n");
    if (window.confirm(`${list}\n\nShare this list on WhatsApp?`)) share(`Restock list\n${list}`);
  };
}

const askAmount = (label) => {
  const answer = window.prompt(label, "0");
  if (answer === null || !answer.trim()) return null;
  const value = Number(answer);
  return Number.isFinite(value) && value >= 0 ? value : null;
};

export function closeDay(state) {
  const today = new Date().toDateString();
  const sales = [
    ...state.sales.filter((sale) => sale.status !== "voided"),
    ...readQueue().filter((sale) => sale.shopId === state.shop?.id && !sale.error),
  ].filter((sale) => new Date(sale.createdAt).toDateString() === today);
  const expected = (method) => sales.filter((sale) => sale.method === method).reduce((sum, sale) => sum + Number(sale.total), 0);
  const float = askAmount("Cash in the till at the start of the day (K)");
  if (float === null) return;
  const cash = askAmount("Cash counted now (K)");
  if (cash === null) return;
  const mobile = askAmount("Mobile money received today (K)");
  if (mobile === null) return;
  const line = (label, counted, due) => {
    const difference = Math.round((counted - due) * 100) / 100;
    const result = difference === 0 ? "balanced" : `${money(Math.abs(difference))} ${difference > 0 ? "over" : "short"}`;
    return `${label}: expected ${money(due)}, counted ${money(counted)}, ${result}`;
  };
  const report = [`Daily closing, ${today}`, line("Cash", cash, float + expected("Cash")), line("Mobile money", mobile, expected("Mobile money")), `Credit sales: ${money(expected("Credit"))}`].join("\n");
  if (window.confirm(`${report}\n\nShare on WhatsApp?`)) share(report);
}
