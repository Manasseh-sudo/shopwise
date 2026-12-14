import { buildReceipt, clearReceipt, closeDay, offerReceipt, shareReceipt, showLowStock } from "./extras.js";
import { clearCache, discardFailed, isNetworkError, queueSale, readCache, readQueue, subtractPending, syncQueue, writeCache } from "./offline.js";
import { App } from "@capacitor/app";
import { Capacitor } from "@capacitor/core";
import { createDemoSales, demoProducts } from "./demo-data.js";
import { hasSupabaseConfig, isDemoMode, supabase } from "./supabase.js";

const $ = (selector) => document.querySelector(selector);
const byId = (id) => document.getElementById(id);
const state = {
  session: null,
  shop: null,
  role: "owner",
  demo: false,
  memberships: [],
  products: [],
  sales: [],
  expenses: [],
  financialSummaries: null,
  expensesAvailable: true,
  team: [],
  cart: new Map(),
  category: "All",
  paymentMethod: "Cash",
  paymentProvider: "MTN MoMo",
  signup: false,
  checkoutKey: null,
  checkoutLocked: false,
  checkoutInFlight: false,
  passwordRecoveryPending: false,
  activeScreen: "Overview",
  updateVersion: null,
  updateCheckInProgress: false,
};

const authShell = byId("auth-shell");
const appShell = byId("app-shell");
const mobileNav = byId("mobile-nav");
const productModal = byId("product-modal");
const storageProductsKey = "shopwise-demo-products-v1";
const storageSalesKey = "shopwise-demo-sales-v1";
const storageExpensesKey = "shopwise-demo-expenses-v1";
const currency = new Intl.NumberFormat("en-ZM", { minimumFractionDigits: 0, maximumFractionDigits: 2 });
const money = (value) => `K${currency.format(Number(value) || 0)}`;
const safeText = (value) => String(value).replace(/[&<>"']/g, (character) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[character]);
const dateKey = (date) => `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;

function showNotice(message, isError = false) {
  const notice = byId("auth-notice");
  notice.textContent = message;
  notice.classList.toggle("error", isError);
  notice.hidden = !message;
}

function showToast(message) {
  byId("shop-toast-message").textContent = message;
  const toast = byId("shop-toast");
  toast.classList.add("show");
  window.clearTimeout(showToast.timeout);
  showToast.timeout = window.setTimeout(() => toast.classList.remove("show"), 2400);
}

function showGate(view) {
  authShell.hidden = false;
  appShell.hidden = true;
  mobileNav.hidden = true;
  for (const id of ["auth-view", "password-reset-view", "setup-view", "shop-select-view", "config-view", "demo-view"]) {
    byId(id).hidden = id !== view;
  }
  byId("auth-notice").hidden = true;
  byId("auth-footnote").hidden = view === "config-view" || view === "demo-view";
}

function openApp() {
  authShell.hidden = true;
  appShell.hidden = false;
  mobileNav.hidden = false;
}

function navigateToScreen(name, targetId) {
  const screenNames = ["Overview", "Sales", "Inventory", "Reports"];
  const screenName = screenNames.includes(name) ? name : "Overview";
  state.activeScreen = screenName;
  document.querySelectorAll(".app-screen[data-screen]").forEach((screen) => {
    screen.hidden = screen.dataset.screen !== screenName;
  });
  document.querySelectorAll("[data-nav]").forEach((button) => {
    const active = button.dataset.nav === screenName;
    button.classList.toggle("active", active);
    if (active) button.setAttribute("aria-current", "page");
    else button.removeAttribute("aria-current");
  });
  byId("crumb-page").textContent = screenName;
  byId("add-product").hidden = screenName !== "Inventory" || (!state.demo && state.role !== "owner");
  byId("focus-search").hidden = screenName !== "Sales";
  window.scrollTo({ top: 0, behavior: "smooth" });
  if (targetId) requestAnimationFrame(() => byId(targetId)?.scrollIntoView({ behavior: "smooth", block: "start" }));
}

function readDemoStorage(key, fallback) {
  try {
    const saved = localStorage.getItem(key);
    return saved ? JSON.parse(saved) : structuredClone(fallback);
  } catch {
    return structuredClone(fallback);
  }
}

function persistDemo() {
  if (!state.demo) return;
  try {
    localStorage.setItem(storageProductsKey, JSON.stringify(state.products));
    localStorage.setItem(storageSalesKey, JSON.stringify(state.sales));
    localStorage.setItem(storageExpensesKey, JSON.stringify(state.expenses));
  } catch {
    showToast("Could not save this demo in browser storage");
  }
}

function activeShopName() {
  return state.shop?.name || "your shop";
}

function updateGreeting() {
  const hour = new Date().getHours();
  const greeting = hour < 12 ? "Good morning" : hour < 17 ? "Good afternoon" : "Good evening";
  byId("greeting-period").textContent = greeting;
}

function compareVersions(left, right) {
  const read = (version) => {
    const match = String(version).trim().match(/^v?(\d+)\.(\d+)(?:\.(\d+))?$/);
    return match ? [Number(match[1]), Number(match[2]), Number(match[3] || 0)] : null;
  };
  const first = read(left);
  const second = read(right);
  if (!first || !second) return null;
  for (let index = 0; index < first.length; index += 1) {
    if (first[index] !== second[index]) return first[index] > second[index] ? 1 : -1;
  }
  return 0;
}

async function checkForAppUpdate() {
  const manifestUrl = import.meta.env.VITE_UPDATE_MANIFEST_URL?.trim() || "https://raw.githubusercontent.com/Manasseh-sudo/shopwise-downloads/main/latest.json";
  if (!Capacitor.isNativePlatform() || !manifestUrl || state.updateCheckInProgress) return;
  state.updateCheckInProgress = true;
  try {
    const manifestLocation = new URL(manifestUrl);
    if (manifestLocation.protocol !== "https:") return;
    const [appInfo, response] = await Promise.all([
      App.getInfo(),
      fetch(manifestLocation, { cache: "no-store" }),
    ]);
    if (!response.ok) return;
    const manifest = await response.json();
    const version = String(manifest.version || "").trim();
    const comparison = compareVersions(version, appInfo.version);
    if (comparison !== 1) {
      byId("update-banner").hidden = true;
      return;
    }
    const downloadUrl = new URL(String(manifest.downloadUrl || ""));
    if (downloadUrl.protocol !== "https:") return;
    if (localStorage.getItem("shopwise-dismissed-update") === version) return;
    state.updateVersion = version;
    byId("update-message").textContent = manifest.releaseNotes
      ? `Version ${version} is ready. ${String(manifest.releaseNotes)}`
      : `Version ${version} is ready. You are using version ${appInfo.version}.`;
    byId("update-download").href = downloadUrl.href;
    byId("update-banner").hidden = false;
  } catch {
    // Update checks are optional; a network or manifest error must not block app use.
  } finally {
    state.updateCheckInProgress = false;
  }
}

function setShopIdentity() {
  const email = state.session?.user?.email || "Shop owner";
  const emailName = email.includes("@") ? email.slice(0, email.indexOf("@")) : email;
  const fallbackName = emailName.split(/[._-]/).filter(Boolean).map((part) => part[0].toUpperCase() + part.slice(1)).join(" ") || "Shop owner";
  const savedName = state.session?.user?.user_metadata?.full_name?.trim();
  const demoName = state.demo ? localStorage.getItem("shopwise-demo-profile-name")?.trim() : "";
  const displayName = savedName || demoName || fallbackName;
  byId("profile-name").textContent = displayName;
  byId("profile-avatar").textContent = displayName.split(/\s+/).slice(0, 2).map((part) => part[0]).join("").toUpperCase();
  byId("profile-shop-name").textContent = activeShopName();
  byId("welcome-shop-name").textContent = activeShopName();
  updateGreeting();
  byId("greeting-name").textContent = displayName.split(" ")[0];
  byId("demo-badge").hidden = !state.demo;
  byId("report-demo-badge").hidden = !state.demo;
  byId("signout").hidden = state.demo;
}

function openProfileEditor() {
  byId("profile-name-input").value = byId("profile-name").textContent;
  byId("profile-notice").textContent = "";
  byId("profile-notice").hidden = true;
  byId("switch-shop").hidden = state.demo || state.memberships.length < 2;
  void showAppVersion();
  byId("profile-modal").classList.add("open");
  byId("profile-name-input").focus();
}

async function showAppVersion() {
  const native = Capacitor.isNativePlatform();
  byId("check-update").hidden = !native;
  try {
    byId("app-version").textContent = native ? `Shopwise version ${(await App.getInfo()).version}` : "Shopwise web app";
  } catch {
    byId("app-version").textContent = "Shopwise";
  }
}

async function checkForUpdateNow() {
  if (!navigator.onLine) return showToast("Connect to the internet to check for updates");
  localStorage.removeItem("shopwise-dismissed-update");
  await checkForAppUpdate();
  byId("profile-modal").classList.remove("open");
  if (byId("update-banner").hidden) showToast("No update found");
}

function switchShop() {
  clearReceipt();
  if (state.checkoutInFlight) return showToast("Wait for the sale to finish");
  if (state.cart.size && !window.confirm("Switching shops will clear your basket. Continue?")) return;
  resetCart();
  state.category = "All";
  state.shop = null;
  sessionStorage.removeItem("shopwise-active-shop");
  byId("profile-modal").classList.remove("open");
  showGate("shop-select-view");
  byId("shop-list").innerHTML = state.memberships.map((shop) => `<button class="shop-choice" type="button" data-shop-id="${safeText(shop.id)}">${safeText(shop.name)}</button>`).join("");
}

async function saveProfileName(event) {
  event.preventDefault();
  const form = event.currentTarget;
  const input = byId("profile-name-input");
  const name = input.value.trim().replace(/\s+/g, " ");
  const notice = byId("profile-notice");
  const submit = form.querySelector("[type=submit]");
  if (name.length < 2 || name.length > 60) {
    notice.textContent = "Enter a name between 2 and 60 characters.";
    notice.hidden = false;
    return;
  }
  submit.disabled = true;
  notice.hidden = true;
  try {
    if (state.demo) {
      localStorage.setItem("shopwise-demo-profile-name", name);
    } else {
      if (!navigator.onLine) throw new Error("Connect to the internet before changing your name.");
      const { data, error } = await supabase.auth.updateUser({ data: { full_name: name } });
      if (error) throw error;
      if (data.user && state.session) state.session = { ...state.session, user: data.user };
    }
    setShopIdentity();
    byId("profile-modal").classList.remove("open");
    showToast("Your name has been updated");
  } catch (error) {
    notice.textContent = error.message || "Could not update your name.";
    notice.hidden = false;
  } finally {
    submit.disabled = false;
  }
}

function normalizeProduct(product) {
  const cost = product.unit_cost ?? product.cost;
  return {
    id: product.id,
    name: product.name,
    category: product.category,
    cost: cost === null || cost === undefined || cost === "" ? null : Number(cost),
    price: Number(product.unit_price ?? product.price),
    stock: Number(product.stock_on_hand ?? product.stock),
    reorderAt: Number(product.reorder_level ?? product.reorderAt ?? 5),
  };
}

function normalizeSale(sale) {
  const items = (sale.sale_items || sale.items || []).map((item) => ({
    productId: item.product_id ?? item.productId,
    name: item.product_name ?? item.name,
    quantity: Number(item.quantity),
    unitPrice: Number(item.unit_price ?? item.unitPrice),
    unitCost: item.unit_cost ?? item.unitCost ?? null,
  }));
  return {
    id: sale.id,
    method: sale.payment_method ?? sale.method,
    createdAt: sale.created_at ?? sale.createdAt,
    items,
    total: Number(sale.total),
    status: sale.status ?? "completed",
    voidedAt: sale.voided_at ?? sale.voidedAt ?? null,
    paymentProvider: sale.payment_provider ?? sale.paymentProvider ?? null,
    paymentReference: sale.payment_reference ?? sale.paymentReference ?? null,
    paymentConfirmationStatus: sale.payment_confirmation_status ?? sale.paymentConfirmationStatus ?? (sale.payment_method === "Mobile money" || sale.method === "Mobile money" ? "unverified" : "not_required"),
    paymentConfirmedAt: sale.payment_confirmed_at ?? sale.paymentConfirmedAt ?? null,
    costTotal: sale.cost_total ?? sale.costTotal ?? (items.every((item) => item.unitCost !== null) ? items.reduce((total, item) => total + Number(item.unitCost) * item.quantity, 0) : null),
    costComplete: sale.cost_complete ?? sale.costComplete ?? (items.length > 0 && items.every((item) => item.unitCost !== null)),
  };
}

function currentCart() {
  return [...state.cart.entries()]
    .map(([id, quantity]) => ({ product: state.products.find((product) => product.id === id), quantity }))
    .filter((line) => line.product);
}

function cartTotal() {
  return currentCart().reduce((total, line) => total + line.product.price * line.quantity, 0);
}

function todaySales() {
  const today = dateKey(new Date());
  return state.sales.filter((sale) => sale.status !== "voided" && dateKey(new Date(sale.createdAt)) === today);
}

function renderCategories() {
  const categories = ["All", ...new Set(state.products.map((product) => product.category))];
  if (!categories.includes(state.category)) state.category = "All";
  byId("category-tabs").innerHTML = categories.map((category) => `
    <button class="category-tab ${state.category === category ? "active" : ""}" type="button" role="tab" aria-selected="${state.category === category}" data-category="${safeText(category)}">
      ${category === "All" ? "All items" : safeText(category)}
    </button>`).join("");
}

function renderProducts() {
  const query = byId("product-search").value.trim().toLowerCase();
  const matches = state.products.filter((product) => (state.category === "All" || product.category === state.category) && product.name.toLowerCase().includes(query));
  byId("products-grid").innerHTML = matches.length ? matches.map((product) => {
    const reserved = state.cart.get(product.id) || 0;
    const available = Math.max(0, product.stock - reserved);
    const glyph = product.name.split(/\s+/).map((word) => word[0]).join("").slice(0, 2).toUpperCase();
    return `<button class="product-tile" type="button" data-product-id="${safeText(product.id)}" aria-label="Add ${safeText(product.name)}, ${money(product.price)}, ${available} in stock" ${available === 0 || state.checkoutLocked ? "disabled" : ""}>
      <span class="product-stock ${available <= product.reorderAt ? "low" : ""}">${available} left</span><span class="product-glyph" aria-hidden="true">${safeText(glyph)}</span><span class="product-name">${safeText(product.name)}</span><span class="product-price">${money(product.price)}</span></button>`;
  }).join("") : `<div class="no-products">${state.products.length ? "No products match. Try another search or category." : "No products yet. Add your first product to start selling."}</div>`;
}

function renderCart() {
  const lines = currentCart();
  const quantity = lines.reduce((total, line) => total + line.quantity, 0);
  const total = cartTotal();
  byId("cart-count").textContent = `(${quantity} ${quantity === 1 ? "item" : "items"})`;
  byId("mobile-cart-count").textContent = `${quantity} ${quantity === 1 ? "item" : "items"} in basket`;
  byId("mobile-cart-total").textContent = `${money(total)} total`;
  byId("mobile-cart-bar").classList.toggle("visible", quantity > 0);
  byId("cart-subtotal").textContent = money(total);
  byId("cart-total").textContent = money(total);
  byId("complete-sale").disabled = quantity === 0 || state.checkoutInFlight;
  byId("complete-sale").textContent = state.checkoutInFlight ? "Recording sale…" : state.checkoutLocked ? "Retry same sale" : "Complete sale";
  byId("clear-cart").disabled = state.checkoutLocked;
  byId("cart-items").innerHTML = lines.length ? lines.map(({ product, quantity: count }) => `
    <div class="cart-row"><span class="cart-product-name">${safeText(product.name)}</span><span class="cart-line-price">${money(product.price * count)}</span>
      <div class="qty-control"><button class="qty-button" type="button" data-quantity="${safeText(product.id)}" data-change="-1" aria-label="Remove one ${safeText(product.name)}" ${state.checkoutLocked ? "disabled" : ""}>−</button><span>${count}</span><button class="qty-button" type="button" data-quantity="${safeText(product.id)}" data-change="1" aria-label="Add one ${safeText(product.name)}" ${state.checkoutLocked ? "disabled" : ""}>+</button></div>
    </div>`).join("") : `<div class="cart-empty">Your basket is empty.<br>Tap a product to add it.</div>`;
  document.querySelectorAll(".payment-option").forEach((button) => {
    button.classList.toggle("active", button.dataset.method === state.paymentMethod);
    button.disabled = state.checkoutLocked;
  });
  byId("mobile-payment-details").hidden = state.paymentMethod !== "Mobile money";
  byId("mobile-confirm-note").hidden = state.paymentMethod !== "Mobile money";
  byId("mobile-payment-provider").disabled = state.checkoutLocked;
  byId("mobile-payment-reference").disabled = state.checkoutLocked;
}

function renderSales() {
  const sorted = [...state.sales].sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt));
  const daily = todaySales();
  byId("sales-table").innerHTML = sorted.slice(0, 50).map((sale) => {
    const time = new Intl.DateTimeFormat("en-ZM", { day: "numeric", month: "short", hour: "numeric", minute: "2-digit" }).format(new Date(sale.createdAt));
    const quantity = sale.items.reduce((total, item) => total + item.quantity, 0);
    const isVoided = sale.status === "voided";
    const isMobilePayment = sale.method === "Mobile money";
    const isPaymentConfirmed = sale.paymentConfirmationStatus === "manually_confirmed";
    const canVoid = state.demo || state.role === "owner";
    const paymentDetails = isMobilePayment ? `<span class="${isPaymentConfirmed ? "payment-confirmed-status" : "payment-confirm-status"}">${isPaymentConfirmed ? `Manually confirmed${sale.paymentProvider ? ` · ${safeText(sale.paymentProvider)}` : ""}` : "Unconfirmed · verify receipt"}</span>` : "";
    const confirmAction = isMobilePayment && !isPaymentConfirmed && !isVoided ? `<button class="confirm-mobile-button" type="button" data-confirm-mobile-payment="${safeText(sale.id)}">Confirm received</button>` : "";
    const voidAction = canVoid && !isVoided ? `<button class="void-sale-button" type="button" data-void-sale="${safeText(sale.id)}" aria-label="Void sale ${safeText(String(sale.id))}">Void sale</button>` : "";
    return `<tr class="${isVoided ? "sale-voided" : ""}"><td class="table-product">${safeText(String(sale.id).startsWith("S-") ? sale.id : `#${String(sale.id).slice(0, 8)}`)}</td><td>${time}</td><td>${quantity} ${quantity === 1 ? "item" : "items"}</td><td>${safeText(sale.method)}${paymentDetails}</td><td class="table-product">${money(sale.total)}</td><td>${isVoided ? '<span class="sale-voided-label">Voided</span>' : `${confirmAction}${voidAction}`}</td></tr>`;
  }).join("");
  byId("sales-empty").hidden = sorted.length > 0;
  byId("today-sales").textContent = money(daily.reduce((total, sale) => total + sale.total, 0));
  byId("today-transactions").textContent = daily.length;
  byId("nav-count").textContent = daily.length;
  const totals = { Cash: 0, "Mobile money": 0, unconfirmedMobile: 0, Credit: 0 };
  daily.forEach((sale) => {
    if (sale.method === "Mobile money") {
      const key = sale.paymentConfirmationStatus === "manually_confirmed" ? "Mobile money" : "unconfirmedMobile";
      totals[key] += sale.total;
    } else {
      totals[sale.method] = (totals[sale.method] || 0) + sale.total;
    }
  });
  byId("cash-total").textContent = money(totals.Cash);
  byId("mobile-total").textContent = money(totals["Mobile money"]);
  byId("unconfirmed-mobile-total").textContent = money(totals.unconfirmedMobile);
  byId("credit-total").textContent = money(totals.Credit);
}

function renderInventory() {
  const lowStock = state.products.filter((product) => product.stock <= product.reorderAt);
  const canSeeCosts = state.demo || state.role === "owner";
  byId("inventory-cost-heading").hidden = !canSeeCosts;
  byId("inventory-margin-heading").hidden = !canSeeCosts;
  byId("stock-count").textContent = state.products.reduce((total, product) => total + product.stock, 0).toLocaleString("en-ZM");
  byId("low-stock-count").textContent = lowStock.length;
  byId("low-stock-list").innerHTML = lowStock.length ? lowStock.slice(0, 5).map((product) => `
    <div class="low-stock-row"><span class="low-stock-name">${safeText(product.name)}</span><span class="low-stock-count">${product.stock} left</span></div>`).join("") : `<div class="stock-ok">All products are above their reorder level.</div>`;
  byId("inventory-table").innerHTML = state.products.map((product) => {
    const costCells = canSeeCosts
      ? `<td>${product.cost === null ? "Not set" : money(product.cost)} <button class="restock-button" type="button" data-edit-cost="${safeText(product.id)}">${product.cost === null ? "Set cost" : "Edit cost"}</button></td><td class="${product.cost !== null && product.price < product.cost ? "sale-voided-label" : ""}">${product.cost === null ? "—" : money(product.price - product.cost)}</td>`
      : "";
    return `<tr><td class="table-product">${safeText(product.name)}</td><td>${safeText(product.category)}</td>${costCells}<td>${money(product.price)}</td><td><span class="stock-pill ${product.stock <= product.reorderAt ? "low" : ""}">${product.stock} units</span></td><td>${canSeeCosts ? `<button class="restock-button" type="button" data-restock="${safeText(product.id)}" aria-label="Restock ${safeText(product.name)} by 5 units">Restock</button>` : ""}</td></tr>`;
  }).join("");
  byId("inventory-empty").hidden = state.products.length > 0;
}

function getCostSummary(sales) {
  const completedSales = sales.filter((sale) => sale.status !== "voided");
  const costDetails = completedSales.map((sale) => {
    const derivedCost = sale.items?.length && sale.items.every((item) => item.unitCost !== null && item.unitCost !== undefined)
      ? sale.items.reduce((total, item) => total + Number(item.unitCost) * item.quantity, 0)
      : null;
    return {
      cost: sale.costTotal ?? derivedCost,
      complete: sale.costComplete ?? (derivedCost !== null),
    };
  });
  return {
    sales: completedSales,
    revenue: completedSales.reduce((total, sale) => total + sale.total, 0),
    cost: costDetails.every((detail) => detail.complete) ? costDetails.reduce((total, detail) => total + detail.cost, 0) : null,
    missing: costDetails.filter((detail) => !detail.complete).length,
  };
}

function expenseDateKey(expense) {
  return String(expense.expense_date || expense.expenseDate || "").slice(0, 10);
}

function expensesForRange(start, end) {
  return state.expenses.filter((expense) => {
    const day = expenseDateKey(expense);
    return day >= start && day <= end;
  });
}

function isExpenseMigrationMissing(error) {
  const message = String(error?.message || "").toLowerCase();
  return ["pgrst202", "pgrst205", "42p01", "42883"].includes(error?.code)
    || (message.includes("shop_expenses") || message.includes("get_owner_financial_summary"))
      && (message.includes("does not exist") || message.includes("schema cache") || message.includes("could not find"));
}

function renderExpenses() {
  const migrationMissing = !state.demo && !state.expensesAvailable;
  byId("expense-form").hidden = migrationMissing;
  byId("expenses-migration-note").hidden = !migrationMissing;
  if (migrationMissing) {
    byId("expense-list").innerHTML = "";
    byId("expenses-empty").hidden = true;
    return;
  }
  const entries = [...state.expenses].sort((left, right) => {
    const dateOrder = expenseDateKey(right).localeCompare(expenseDateKey(left));
    return dateOrder || new Date(right.created_at || right.createdAt) - new Date(left.created_at || left.createdAt);
  }).slice(0, 50);
  byId("expense-list").innerHTML = entries.map((expense) => {
    const description = expense.description?.trim();
    const label = description ? `${expense.category} · ${description}` : expense.category;
    return `<tr><td>${safeText(expenseDateKey(expense))}</td><td class="table-product">${safeText(label)}</td><td>${money(expense.amount)}</td><td><button class="void-sale-button" type="button" data-delete-expense="${safeText(expense.id)}" aria-label="Delete ${safeText(expense.category)} expense">Delete</button></td></tr>`;
  }).join("");
  byId("expenses-empty").hidden = entries.length > 0;
}

function renderProfitLoss() {
  if (byId("owner-finance").hidden) return;
  const now = new Date();
  const monday = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  monday.setDate(monday.getDate() - ((monday.getDay() + 6) % 7));
  const todayKey = dateKey(now);
  const weekStartKey = dateKey(monday);
  const today = state.demo
    ? { ...getCostSummary(todaySales()), expenseTotal: expensesForRange(todayKey, todayKey).reduce((sum, expense) => sum + Number(expense.amount), 0) }
    : state.financialSummaries?.today || { ...getCostSummary(todaySales()), expenseTotal: null };
  const week = state.demo
    ? { ...getCostSummary(state.sales.filter((sale) => sale.status !== "voided" && new Date(sale.createdAt) >= monday)), expenseTotal: expensesForRange(weekStartKey, todayKey).reduce((sum, expense) => sum + Number(expense.amount), 0) }
    : state.financialSummaries?.week || { ...getCostSummary(state.sales.filter((sale) => sale.status !== "voided" && new Date(sale.createdAt) >= monday)), expenseTotal: null };
  if (!today || !week) return;
  const setMoneyValue = (id, value) => {
    const element = byId(id);
    element.textContent = value === null ? "—" : money(value);
    element.classList.toggle("loss", value !== null && value < 0);
  };
  const todayMissing = today.missing ?? !today.cost_complete;
  const weekMissing = week.missing ?? !week.cost_complete;
  const todayCost = today.cost ?? Number(today.cost_total);
  const weekCost = week.cost ?? Number(week.cost_total);
  const todayRevenue = today.revenue ?? Number(today.sales_revenue);
  const weekRevenue = week.revenue ?? Number(week.sales_revenue);
  const todayExpenseTotal = today.expenseTotal !== undefined ? today.expenseTotal : Number(today.expense_total);
  const weekExpenseTotal = week.expenseTotal !== undefined ? week.expenseTotal : Number(week.expense_total);
  setMoneyValue("today-cogs", todayMissing ? null : todayCost);
  const todayGross = todayMissing ? null : todayRevenue - todayCost;
  const weekGross = weekMissing ? null : weekRevenue - weekCost;
  setMoneyValue("today-expenses", todayExpenseTotal);
  setMoneyValue("week-expenses", weekExpenseTotal);
  setMoneyValue("today-profit", todayGross);
  setMoneyValue("today-net", todayGross === null ? null : todayGross - todayExpenseTotal);
  setMoneyValue("week-profit", weekGross);
  setMoneyValue("week-net", weekGross === null ? null : weekGross - weekExpenseTotal);
  const missing = Number(todayMissing) + Number(weekMissing);
  const note = byId("finance-note");
  note.textContent = !state.demo && !state.expensesAvailable
    ? "Apply the Shopwise expenses migration in Supabase to record expenses and calculate net profit. Gross profit uses the sales currently loaded in the app."
    : missing
    ? `Gross and net profit/loss is unavailable for ${missing === 1 ? "a period" : "periods"} with sales missing saved product costs. Set costs in Product stock for future sales. Recorded expenses are subtracted from gross profit.`
    : "Gross profit/loss is sales revenue minus recorded product costs. Net profit/loss also subtracts expenses recorded below.";
  note.classList.toggle("warning", missing > 0);
  renderExpenses();
}

function renderReport() {
  const now = new Date();
  const monday = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  monday.setDate(monday.getDate() - ((monday.getDay() + 6) % 7));
  const days = Array.from({ length: 7 }, (_, index) => {
    const date = new Date(monday.getFullYear(), monday.getMonth(), monday.getDate() + index);
    const key = dateKey(date);
    const total = state.sales.filter((sale) => sale.status !== "voided" && dateKey(new Date(sale.createdAt)) === key).reduce((sum, sale) => sum + sale.total, 0);
    return { date, key, total };
  });
  const maximum = Math.max(1, ...days.map((day) => day.total));
  const chart = days.map(({ date, key, total }) => `
    <div class="report-day"><div class="report-bar ${key === dateKey(now) ? "today" : ""}" style="height:${Math.max(4, total / maximum * 88)}%" title="${money(total)}"></div><span class="report-day-label ${key === dateKey(now) ? "today" : ""}">${new Intl.DateTimeFormat("en", { weekday: "short" }).format(date)}</span></div>`).join("");
  byId("report-chart").innerHTML = chart;
  byId("dashboard-report-chart").innerHTML = chart;
  byId("dashboard-weekly-total").textContent = money(days.reduce((total, day) => total + day.total, 0));
  renderDashboardActivity();
  renderProfitLoss();
}

function renderDashboardActivity() {
  const recentSales = state.sales
    .filter((sale) => sale.status !== "voided")
    .sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt))
    .slice(0, 4);
  byId("dashboard-activity").innerHTML = recentSales.length ? recentSales.map((sale) => {
    const quantity = sale.items.reduce((total, item) => total + item.quantity, 0);
    const reference = String(sale.id).startsWith("S-") ? sale.id : `#${String(sale.id).slice(0, 8)}`;
    const time = new Intl.DateTimeFormat("en-ZM", { day: "numeric", month: "short", hour: "numeric", minute: "2-digit" }).format(new Date(sale.createdAt));
    const payment = sale.method === "Mobile money" && sale.paymentConfirmationStatus !== "manually_confirmed"
      ? "Mobile money · unconfirmed"
      : sale.method;
    const iconClass = sale.method === "Mobile money" ? "mobile" : sale.method === "Credit" ? "credit" : "";
    const icon = sale.method === "Mobile money" ? "M" : sale.method === "Credit" ? "C" : "K";
    return `<div class="dashboard-activity-row"><span class="dashboard-activity-icon ${iconClass}" aria-hidden="true">${icon}</span><div class="dashboard-activity-copy"><strong>Sale ${safeText(reference)}</strong><span>${quantity} ${quantity === 1 ? "item" : "items"} · ${safeText(payment)} · ${time}</span></div><strong class="dashboard-activity-amount">${money(sale.total)}</strong></div>`;
  }).join("") : `<div class="dashboard-empty">No sales recorded yet. Complete a sale to see activity here.</div>`;
}

function renderTeam() {
  if (byId("team-section").hidden) return;
  byId("team-list").innerHTML = state.team.map((member) => `
    <div class="team-member"><span class="team-member-email">${safeText(member.email || "No email address")}</span><span class="team-member-role">${safeText(member.role)}</span>${member.role === "cashier" ? `<button class="remove-cashier-button" type="button" data-remove-cashier="${safeText(member.user_id)}">Remove</button>` : ""}</div>`).join("");
}

function updateConnectionStatus() {
  const offline = !state.demo && !navigator.onLine;
  byId("connection-status").hidden = !offline;
  if (offline) byId("connection-status").textContent = "Offline · sales paused";
}

function render() {
  renderCategories();
  renderProducts();
  renderCart();
  renderSales();
  renderInventory();
  renderReport();
  renderTeam();
  showLowStock(state.products);
  byId("today-date").textContent = new Intl.DateTimeFormat("en-ZM", { weekday: "short", day: "numeric", month: "short", year: "numeric" }).format(new Date());
  updateConnectionStatus();
}

function resetCart() {
  state.cart.clear();
  state.checkoutKey = null;
  state.checkoutLocked = false;
  state.checkoutInFlight = false;
  byId("mobile-payment-reference").value = "";
}

function addToCart(productId) {
  const product = state.products.find((item) => item.id === productId);
  const quantity = state.cart.get(productId) || 0;
  if (state.checkoutLocked) return;
  if (!product || quantity >= product.stock) return showToast("No more stock available for this item");
  state.cart.set(productId, quantity + 1);
  renderProducts();
  renderCart();
}

function showApp() {
  setShopIdentity();
  const canManageInventory = state.demo || state.role === "owner";
  byId("inventory-add").hidden = !canManageInventory;
  byId("owner-finance").hidden = !canManageInventory;
  byId("expenses-section").hidden = !canManageInventory;
  byId("team-section").hidden = state.demo || state.role !== "owner";
  openApp();
  navigateToScreen("Overview");
  render();
  void checkForAppUpdate();
}

function startDemo() {
  state.demo = true;
  state.session = null;
  state.shop = { id: "demo-shop", name: "Chisomo Mini Mart" };
  state.role = "owner";
  state.products = readDemoStorage(storageProductsKey, demoProducts).map(normalizeProduct);
  state.sales = readDemoStorage(storageSalesKey, createDemoSales()).map(normalizeSale);
  state.expenses = readDemoStorage(storageExpensesKey, []);
  showApp();
}

function showAuth() {
  state.session = null;
  state.shop = null;
  showGate("auth-view");
  byId("auth-title").textContent = state.signup ? "Create your account" : "Sign in to your shop";
  byId("auth-description").textContent = state.signup ? "Use your email and a password of at least 8 characters." : "Record sales, follow stock, and see your daily totals.";
  byId("auth-password").autocomplete = state.signup ? "new-password" : "current-password";
  byId("auth-submit").textContent = state.signup ? "Create account" : "Sign in";
  byId("auth-switch-label").textContent = state.signup ? "Already have an account?" : "New to Shopwise?";
  byId("auth-switch").textContent = state.signup ? "Sign in" : "Create an account";
  byId("forgot-password-wrap").hidden = state.signup;
}

function authRedirectUrl(flow) {
  if (!Capacitor.isNativePlatform()) {
    const configuredUrl = import.meta.env.VITE_AUTH_REDIRECT_URL?.trim();
    const redirect = new URL(configuredUrl || window.location.origin);
    if (flow) redirect.searchParams.set("flow", flow);
    return redirect.toString();
  }
  const callback = "com.shopwise.app://auth/callback";
  return flow ? `${callback}?flow=${encodeURIComponent(flow)}` : callback;
}

async function handleAuthDeepLink(url) {
  let link;
  try {
    link = new URL(url);
  } catch {
    return;
  }
  if (link.protocol !== "com.shopwise.app:" || link.hostname !== "auth" || link.pathname !== "/callback") return;

  const hashParams = new URLSearchParams(link.hash.slice(1));
  const recovery = hashParams.get("type") === "recovery"
    || link.searchParams.get("type") === "recovery"
    || link.searchParams.get("flow") === "recovery";
  try {
    let session;
    if (recovery) state.passwordRecoveryPending = true;
    if (link.searchParams.has("code")) {
      const { data, error } = await supabase.auth.exchangeCodeForSession(url);
      if (error) throw error;
      session = data.session;
    } else {
      const accessToken = hashParams.get("access_token");
      const refreshToken = hashParams.get("refresh_token");
      if (!accessToken || !refreshToken) throw new Error("The sign-in link is missing its session details");
      const { data, error } = await supabase.auth.setSession({ access_token: accessToken, refresh_token: refreshToken });
      if (error) throw error;
      session = data.session;
    }

    if (recovery) {
      state.session = session;
      state.passwordRecoveryPending = true;
      showGate("password-reset-view");
    } else if (session) {
      await handleSession(session);
    }
  } catch (error) {
    state.passwordRecoveryPending = false;
    showAuth();
    showNotice(error.message || "Could not open this sign-in link", true);
  }
}

async function getMemberships() {
  const { data, error } = await supabase
    .from("shop_members")
    .select("shop_id, role, shops!inner(id, name)")
    .eq("user_id", state.session.user.id);
  if (error) throw error;
  return data.map((membership) => ({
    id: membership.shops.id,
    name: membership.shops.name,
    role: membership.role,
  }));
}

async function loadShopData() {
  let ownerRequest = null;
  if (state.role === "owner") {
    const now = new Date();
    const monday = new Date(now.getFullYear(), now.getMonth(), now.getDate());
    monday.setDate(monday.getDate() - ((monday.getDay() + 6) % 7));
    const todayKey = dateKey(now);
    const mondayKey = dateKey(monday);
    ownerRequest = Promise.all([
      supabase.rpc("get_owner_product_costs", { target_shop_id: state.shop.id }),
      supabase.rpc("get_owner_sale_costs", { target_shop_id: state.shop.id }),
      supabase.rpc("list_shop_members", { target_shop_id: state.shop.id }),
      supabase.from("shop_expenses").select("id,category,amount,description,expense_date,created_at").eq("shop_id", state.shop.id).order("expense_date", { ascending: false }).order("created_at", { ascending: false }).limit(500),
      supabase.rpc("get_owner_financial_summary", { target_shop_id: state.shop.id, period_start: todayKey, period_end: todayKey }),
      supabase.rpc("get_owner_financial_summary", { target_shop_id: state.shop.id, period_start: mondayKey, period_end: todayKey }),
    ]);
  }
  const [[productsResult, salesResult], ownerResults] = await Promise.all([
    Promise.all([
    supabase.from("products").select("id,name,category,unit_price,stock_on_hand,reorder_level").eq("shop_id", state.shop.id).eq("active", true).order("name"),
    supabase.from("sales").select("id,total,payment_method,created_at,status,voided_at,payment_provider,payment_reference,payment_confirmation_status,payment_confirmed_at,sale_items(product_id,product_name,quantity,unit_price)").eq("shop_id", state.shop.id).order("created_at", { ascending: false }).limit(200),
  ]),
    ownerRequest,
  ]);
  if (productsResult.error) throw productsResult.error;
  if (salesResult.error) throw salesResult.error;
  state.products = productsResult.data.map(normalizeProduct);
  state.sales = salesResult.data.map(normalizeSale);
  state.expenses = [];
  state.financialSummaries = null;
  state.expensesAvailable = true;
  state.team = [];
  if (ownerResults) {
    const [costsResult, saleCostsResult, teamResult, expensesResult, todayFinanceResult, weekFinanceResult] = ownerResults;
    if (costsResult.error) throw costsResult.error;
    if (saleCostsResult.error) throw saleCostsResult.error;
    if (teamResult.error) throw teamResult.error;
    const expensesFeatureError = [expensesResult.error, todayFinanceResult.error, weekFinanceResult.error].find(Boolean);
    if (expensesFeatureError) {
      if (!isExpenseMigrationMissing(expensesFeatureError)) throw expensesFeatureError;
      state.expensesAvailable = false;
      state.expenses = [];
    } else {
      state.expenses = expensesResult.data;
      state.financialSummaries = {
        today: todayFinanceResult.data[0],
        week: weekFinanceResult.data[0],
      };
    }
    const costs = new Map(costsResult.data.map((item) => [item.product_id, Number(item.unit_cost)]));
    const saleCosts = new Map(saleCostsResult.data.map((item) => [item.sale_id, {
      total: Number(item.cost_total),
      complete: item.cost_complete,
    }]));
    state.products = state.products.map((product) => ({ ...product, cost: costs.get(product.id) ?? null }));
    state.sales = state.sales.map((sale) => {
      const costsForSale = saleCosts.get(sale.id);
      return costsForSale ? { ...sale, costTotal: costsForSale.total, costComplete: costsForSale.complete } : sale;
    });
    state.team = teamResult.data;
  }
  if (!state.demo) {
    const { shop, role, memberships, products, sales, expenses, financialSummaries, expensesAvailable, team } = state;
    writeCache({ user: state.session.user, shop, role, memberships, products, sales, expenses, financialSummaries, expensesAvailable, team });
    subtractPending(state.products, state.shop.id);
  }
}

async function chooseShop(shop) {
  state.shop = shop;
  state.role = shop.role;
  sessionStorage.setItem("shopwise-active-shop", shop.id);
  try {
    await loadShopData();
    state.shopUserId = state.session?.user.id;
    showApp();
  } catch (error) {
    if (openCached(shop.id)) return;
    state.shop = null;
    showGate("shop-select-view");
    showNotice(error.message || "Could not load this shop. Check your connection and database setup.", true);
  }
}

let sessionLoad = null;

function handleSession(session) {
  if (!session) {
    if (!navigator.onLine && openCached()) return Promise.resolve();
    state.shop = null;
    sessionLoad = null;
    showAuth();
    return Promise.resolve();
  }
  state.session = session;
  const userId = session.user.id;
  if (state.shop && !appShell.hidden && state.shopUserId === userId) return Promise.resolve();
  if (sessionLoad?.userId === userId) return sessionLoad.promise;
  const load = { userId };
  sessionLoad = load;
  load.promise = loadSession(session).finally(() => {
    if (sessionLoad === load) sessionLoad = null;
  });
  return load.promise;
}

function openCached(shopId) {
  const cache = readCache();
  if (!cache || (shopId && cache.shop.id !== shopId) || (state.session && state.session.user.id !== cache.user.id)) return false;
  const { user, ...data } = cache;
  Object.assign(state, data);
  state.session ||= { user };
  state.shopUserId = user.id;
  subtractPending(state.products, state.shop.id);
  showApp();
  showPending();
  return true;
}

function showPending() {
  const mine = readQueue().filter((sale) => sale.userId === state.session?.user.id);
  const failed = mine.filter((sale) => sale.error);
  const button = byId("pending-sales");
  button.hidden = !mine.length;
  button.textContent = failed.length
    ? `${failed.length} offline sale(s) rejected. Tap to review`
    : `${mine.length} sale(s) waiting to sync`;
}

async function syncPending() {
  if (state.demo || !supabase || !navigator.onLine || !state.shop) return;
  const { data } = await supabase.auth.getSession();
  if (!data.session) return;
  const sent = await syncQueue(supabase, data.session.user.id);
  showPending();
  if (sent && state.shop) {
    await loadShopData();
    render();
    showToast(`${sent} offline sale(s) synced`);
  }
}

function reviewPending() {
  const failed = readQueue().filter((sale) => sale.error);
  if (!failed.length) return void syncPending();
  const list = failed.map((sale) => `${new Date(sale.createdAt).toLocaleString()} ${money(sale.total)}: ${sale.error}`).join("\n");
  if (window.confirm(`These sales were not recorded:\n${list}\n\nNote them down. Remove them from this phone?`)) discardFailed();
  showPending();
}

async function loadSession(session) {
  if (!session) {
    showAuth();
    return;
  }
  state.session = session;
  try {
    state.memberships = await getMemberships();
    if (!state.memberships.length) {
      showGate("setup-view");
      return;
    }
    const savedShopId = sessionStorage.getItem("shopwise-active-shop");
    const selected = state.memberships.find((shop) => shop.id === savedShopId);
    if (selected) return chooseShop(selected);
    if (state.memberships.length === 1) return chooseShop(state.memberships[0]);
    showGate("shop-select-view");
    byId("shop-list").innerHTML = state.memberships.map((shop) => `<button class="shop-choice" type="button" data-shop-id="${safeText(shop.id)}">${safeText(shop.name)}</button>`).join("");
  } catch (error) {
    if (openCached()) return;
    showAuth();
    showNotice(error.message || "Could not load your shop membership.", true);
  }
}

async function signOut() {
  clearReceipt();
  if (state.demo) {
    state.demo = false;
    showGate("demo-view");
    return;
  }
  const { error } = await supabase.auth.signOut();
  if (error) showToast(error.message);
  else {
    sessionStorage.removeItem("shopwise-active-shop");
    clearCache();
    state.shop = null;
    state.session = null;
    showAuth();
  }
}

async function submitProduct(event) {
  event.preventDefault();
  if (!state.demo && state.role !== "owner") return showToast("Only a shop owner can add products");
  if (!state.demo && !navigator.onLine) return showToast("Connect to the internet before saving a product");
  const form = event.currentTarget;
  const formData = new FormData(form);
  const name = String(formData.get("name")).trim();
  const cost = Number(formData.get("cost"));
  const price = Number(formData.get("price"));
  const stock = Number(formData.get("stock"));
  const reorderAt = Number(formData.get("reorderAt"));
  const category = String(formData.get("category"));
  if (!name || !Number.isFinite(cost) || cost < 0 || !Number.isFinite(price) || price <= 0 || !Number.isSafeInteger(stock) || stock < 0 || !Number.isSafeInteger(reorderAt) || reorderAt < 0) {
    return showToast("Check the product name, unit cost, selling price, and stock values");
  }
  const submitButton = form.querySelector("[type=submit]");
  submitButton.disabled = true;
  try {
    if (state.demo) {
      if (state.products.some((product) => product.name.toLowerCase() === name.toLowerCase())) throw new Error("That product is already in your list");
      state.products.unshift({ id: `P-${crypto.randomUUID()}`, name, category, cost, price, stock, reorderAt });
      persistDemo();
    } else {
      const { error } = await supabase.from("products").insert({ shop_id: state.shop.id, name, category, unit_cost: cost, unit_price: price, stock_on_hand: stock, reorder_level: reorderAt });
      if (error) throw error;
      await loadShopData();
    }
    form.reset();
    byId("product-reorder-input").value = "5";
    updateCostPreview();
    productModal.classList.remove("open");
    state.category = "All";
    render();
    showToast("Product added to your shop");
  } catch (error) {
    showToast(error.message || "Could not save this product");
  } finally {
    submitButton.disabled = false;
  }
}

function updateCostPreview() {
  const cost = Number(byId("product-cost-input").value);
  const price = Number(byId("product-price-input").value);
  const preview = byId("cost-preview");
  const hasValues = byId("product-cost-input").value !== "" && byId("product-price-input").value !== "";
  if (!hasValues || !Number.isFinite(cost) || !Number.isFinite(price)) {
    preview.textContent = "Enter the unit cost and selling price to see gross profit or loss per item.";
    preview.classList.remove("loss");
    return;
  }
  const difference = price - cost;
  preview.textContent = difference < 0
    ? `Gross loss per item: ${money(Math.abs(difference))}`
    : `Gross profit per item: ${money(difference)}`;
  preview.classList.toggle("loss", difference < 0);
}

function createCheckoutKey() {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return crypto.randomUUID();
  }

  if (typeof crypto === "undefined" || typeof crypto.getRandomValues !== "function") {
    throw new Error("Secure random number generation is unavailable in this browser");
  }
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  bytes[6] = (bytes[6] & 0x0f) | 0x40;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

async function completeSale() {
  const lines = currentCart();
  if (!lines.length || state.checkoutInFlight) return;
  if (!state.demo && !navigator.onLine && state.paymentMethod === "Mobile money") return showToast("Mobile money needs an internet connection");
  if (lines.some((line) => line.quantity > line.product.stock)) return showToast("Update the basket: stock changed");
  const manualMobilePayment = state.paymentMethod === "Mobile money";
  const paymentProvider = manualMobilePayment ? byId("mobile-payment-provider").value : null;
  const paymentReference = manualMobilePayment ? byId("mobile-payment-reference").value.trim() : null;
  if (manualMobilePayment && (paymentReference.length < 3 || paymentReference.length > 120)) {
    byId("mobile-payment-reference").focus();
    return showToast("Enter the transaction reference from the successful payment receipt");
  }
  if (manualMobilePayment && state.demo && state.sales.some((sale) => sale.method === "Mobile money" && sale.paymentProvider === paymentProvider && sale.paymentReference?.trim().toLowerCase() === paymentReference.toLowerCase())) {
    return showToast("That payment reference is already recorded for this provider");
  }
  if (manualMobilePayment && !window.confirm(`Before recording ${money(cartTotal())} as paid: have you confirmed the successful payment, exact amount, and this shop's merchant account in ${paymentProvider}?`)) return;
  const receipt = buildReceipt(state.shop?.name || "Shopwise", state.paymentMethod, lines);
  const saveOffline = () => {
    queueSale({
      key: state.checkoutKey || createCheckoutKey(),
      userId: state.session.user.id,
      shopId: state.shop.id,
      method: state.paymentMethod,
      items: lines.map(({ product, quantity }) => ({ product_id: product.id, quantity })),
      total: cartTotal(),
      createdAt: new Date().toISOString(),
    });
    lines.forEach(({ product, quantity }) => { product.stock -= quantity; });
    resetCart();
    render();
    offerReceipt(receipt);
    showPending();
    showToast("Sale saved on this phone. It will sync when online");
  };
  if (!state.demo && !navigator.onLine) return saveOffline();
  state.checkoutLocked = true;
  state.checkoutInFlight = true;
  renderCart();
  renderProducts();
  try {
    if (!state.checkoutKey) state.checkoutKey = createCheckoutKey();
    if (state.demo) {
      const now = new Date().toISOString();
      const sale = {
        id: `S-${Math.max(208, ...state.sales.map((item) => Number(String(item.id).split("-").at(-1)) || 0)) + 1}`,
        method: state.paymentMethod,
        createdAt: now,
        paymentProvider,
        paymentReference,
        paymentConfirmationStatus: manualMobilePayment ? "manually_confirmed" : "not_required",
        paymentConfirmedAt: manualMobilePayment ? now : null,
        items: lines.map(({ product, quantity }) => ({ productId: product.id, name: product.name, quantity, unitPrice: product.price, unitCost: product.cost })),
        total: cartTotal(),
        costComplete: lines.every(({ product }) => product.cost !== null),
        costTotal: lines.every(({ product }) => product.cost !== null)
          ? lines.reduce((total, { product, quantity }) => total + product.cost * quantity, 0)
          : null,
      };
      lines.forEach(({ product, quantity }) => { product.stock -= quantity; });
      state.sales.unshift(sale);
      persistDemo();
    } else {
      if (manualMobilePayment) {
        const { error: confirmationError } = await supabase.rpc("authorize_manual_mobile_payment", {
          target_shop_id: state.shop.id,
          target_request_key: state.checkoutKey,
          selected_provider: paymentProvider,
          entered_reference: paymentReference,
        });
        if (confirmationError) throw confirmationError;
      }
      const { error } = await supabase.rpc("record_sale", {
        target_shop_id: state.shop.id,
        sale_payment_method: state.paymentMethod,
        requested_items: lines.map(({ product, quantity }) => ({ product_id: product.id, quantity })),
        request_key: state.checkoutKey,
      });
      if (error) throw error;
      await loadShopData();
    }
    resetCart();
    render();
    offerReceipt(receipt);
    showToast("Sale recorded");
  } catch (error) {
    if (!state.demo && !manualMobilePayment && isNetworkError(error)) return saveOffline();
    state.checkoutLocked = true;
    state.checkoutInFlight = false;
    renderCart();
    renderProducts();
    showToast(`${error.message || "Checkout result is uncertain"}. Retry to safely confirm.`);
  }
}

async function confirmExistingMobilePayment(saleId) {
  const sale = state.sales.find((item) => item.id === saleId);
  if (!sale || sale.method !== "Mobile money" || sale.paymentConfirmationStatus !== "unverified") return;
  const providerInput = window.prompt("Which provider does the successful receipt show? Enter MTN or Airtel.", "MTN");
  if (providerInput === null) return;
  const provider = /^mtn(?: momo)?$/i.test(providerInput.trim())
    ? "MTN MoMo"
    : /^airtel(?: money)?$/i.test(providerInput.trim()) ? "Airtel Money" : null;
  if (!provider) return showToast("Enter MTN or Airtel");
  const paymentReference = window.prompt("Enter the transaction reference from the successful payment receipt.");
  if (paymentReference === null) return;
  if (paymentReference.trim().length < 3 || paymentReference.trim().length > 120) return showToast("Enter a reference between 3 and 120 characters");
  if (state.demo && state.sales.some((item) => item.id !== saleId && item.method === "Mobile money" && item.paymentProvider === provider && item.paymentReference?.trim().toLowerCase() === paymentReference.trim().toLowerCase())) {
    return showToast("That payment reference is already recorded for this provider");
  }
  const reference = String(sale.id).startsWith("S-") ? sale.id : `#${String(sale.id).slice(0, 8)}`;
  if (!window.confirm(`Have you checked that ${provider} shows a successful payment of ${money(sale.total)} to this shop? Confirm payment for sale ${reference}.`)) return;
  try {
    if (state.demo) {
      sale.paymentProvider = provider;
      sale.paymentReference = paymentReference.trim();
      sale.paymentConfirmationStatus = "manually_confirmed";
      sale.paymentConfirmedAt = new Date().toISOString();
      persistDemo();
    } else {
      const { error } = await supabase.rpc("confirm_existing_mobile_payment", {
        target_shop_id: state.shop.id,
        target_sale_id: saleId,
        selected_provider: provider,
        entered_reference: paymentReference.trim(),
      });
      if (error) throw error;
      await loadShopData();
    }
    render();
    showToast("Payment confirmation recorded");
  } catch (error) {
    showToast(error.message || "Could not record the payment confirmation");
  }
}

async function restockProduct(productId) {
  const product = state.products.find((item) => item.id === productId);
  if (!product) return;
  if (!state.demo && !navigator.onLine) return showToast("Connect to the internet before adjusting stock");
  const answer = window.prompt(`How many units of ${product.name} are you adding?`, "5");
  if (answer === null) return;
  const amount = Number(answer.trim());
  if (!Number.isInteger(amount) || amount < 1 || amount > 100000) return showToast("Enter a whole number from 1 to 100,000");
  try {
    if (state.demo) {
      product.stock += amount;
      persistDemo();
    } else {
      const { error } = await supabase.rpc("restock_product", { target_shop_id: state.shop.id, target_product_id: productId, quantity_to_add: amount });
      if (error) throw error;
      await loadShopData();
    }
    render();
    showToast(`${product.name} restocked by ${amount}`);
  } catch (error) {
    showToast(error.message || "Could not update stock");
  }
}

async function updateProductCost(productId) {
  const product = state.products.find((item) => item.id === productId);
  if (!product || (!state.demo && state.role !== "owner")) return;
  const enteredCost = window.prompt(`Enter unit cost for ${product.name} (K):`, product.cost === null ? "" : product.cost.toFixed(2));
  if (enteredCost === null) return;
  const cost = Number(enteredCost.trim());
  if (enteredCost.trim() === "" || !Number.isFinite(cost) || cost < 0) return showToast("Enter a valid unit cost of zero or more");
  if (!state.demo && !navigator.onLine) return showToast("Connect to the internet before updating product cost");
  try {
    if (state.demo) {
      product.cost = cost;
      persistDemo();
    } else {
      const { error } = await supabase.from("products").update({ unit_cost: cost }).eq("shop_id", state.shop.id).eq("id", productId);
      if (error) throw error;
      await loadShopData();
    }
    render();
    showToast(`Unit cost updated for ${product.name}`);
  } catch (error) {
    showToast(error.message || "Could not update product cost");
  }
}

async function addCashier(event) {
  event.preventDefault();
  if (state.demo || state.role !== "owner") return showToast("Only a shop owner can add a cashier");
  if (!navigator.onLine) return showToast("Connect to the internet before managing accounts");
  const form = event.currentTarget;
  const email = String(new FormData(form).get("email")).trim();
  const submitButton = form.querySelector("[type=submit]");
  submitButton.disabled = true;
  try {
    const { error } = await supabase.rpc("add_shop_cashier", {
      target_shop_id: state.shop.id,
      cashier_email: email,
    });
    if (error) throw error;
    form.reset();
    await loadShopData();
    render();
    showToast("Cashier account added");
  } catch (error) {
    showToast(error.message || "Could not add cashier account");
  } finally {
    submitButton.disabled = false;
  }
}

async function removeCashier(userId) {
  if (state.demo || state.role !== "owner") return showToast("Only a shop owner can remove a cashier");
  if (!navigator.onLine) return showToast("Connect to the internet before managing accounts");
  const member = state.team.find((item) => item.user_id === userId);
  if (!member || !window.confirm(`Remove ${member.email} from ${activeShopName()}?`)) return;
  try {
    const { error } = await supabase.rpc("remove_shop_cashier", {
      target_shop_id: state.shop.id,
      target_user_id: userId,
    });
    if (error) throw error;
    await loadShopData();
    render();
    showToast("Cashier access removed");
  } catch (error) {
    showToast(error.message || "Could not remove cashier access");
  }
}

async function addExpense(event) {
  event.preventDefault();
  const form = event.currentTarget;
  const formData = new FormData(form);
  const category = String(formData.get("category"));
  const amount = Number(formData.get("amount"));
  const expenseDate = String(formData.get("date"));
  const description = String(formData.get("description") || "").trim();
  const submit = form.querySelector("[type=submit]");
  if (!state.demo && state.role !== "owner") return showToast("Only a shop owner can record expenses");
  if (!Number.isFinite(amount) || amount <= 0 || !/^\d{4}-\d{2}-\d{2}$/.test(expenseDate)) return showToast("Enter a valid expense amount and date");
  if (!state.demo && !navigator.onLine) return showToast("Connect to the internet before saving an expense");
  submit.disabled = true;
  try {
    if (state.demo) {
      state.expenses.push({ id: `E-${crypto.randomUUID()}`, category, amount, description, expense_date: expenseDate, created_at: new Date().toISOString() });
      persistDemo();
    } else {
      const { error } = await supabase.from("shop_expenses").insert({
        shop_id: state.shop.id,
        created_by: state.session.user.id,
        category,
        amount,
        description,
        expense_date: expenseDate,
      });
      if (error) throw error;
      await loadShopData();
    }
    form.reset();
    byId("expense-date").value = dateKey(new Date());
    render();
    showToast("Expense recorded");
  } catch (error) {
    showToast(error.message || "Could not save this expense");
  } finally {
    submit.disabled = false;
  }
}

async function deleteExpense(expenseId) {
  const expense = state.expenses.find((item) => item.id === expenseId);
  if (!expense || (!state.demo && state.role !== "owner")) return;
  const label = expense.description?.trim() || expense.category;
  if (!window.confirm(`Delete ${label} expense for ${money(expense.amount)}?`)) return;
  if (!state.demo && !navigator.onLine) return showToast("Connect to the internet before deleting an expense");
  try {
    if (state.demo) {
      state.expenses = state.expenses.filter((item) => item.id !== expenseId);
      persistDemo();
    } else {
      const { error } = await supabase.from("shop_expenses").delete().eq("shop_id", state.shop.id).eq("id", expenseId);
      if (error) throw error;
      await loadShopData();
    }
    render();
    showToast("Expense deleted");
  } catch (error) {
    showToast(error.message || "Could not delete this expense");
  }
}

async function voidSale(saleId) {
  const sale = state.sales.find((item) => item.id === saleId);
  if (!sale || sale.status === "voided") return;
  if (!state.demo && state.role !== "owner") return showToast("Only a shop owner can void a sale");
  if (!state.demo && !navigator.onLine) return showToast("Connect to the internet before voiding this sale");
  const reference = String(sale.id).startsWith("S-") ? sale.id : `#${String(sale.id).slice(0, 8)}`;
  if (!window.confirm(`Void sale ${reference} for ${money(sale.total)}? The items will be returned to stock.`)) return;
  try {
    if (state.demo) {
      sale.items.forEach((item) => {
        const product = state.products.find((entry) => entry.id === item.productId);
        if (product) product.stock += item.quantity;
      });
      sale.status = "voided";
      sale.voidedAt = new Date().toISOString();
      persistDemo();
    } else {
      const { error } = await supabase.rpc("void_sale", { target_shop_id: state.shop.id, target_sale_id: saleId });
      if (error) throw error;
      await loadShopData();
    }
    render();
    showToast("Sale voided and stock restored");
  } catch (error) {
    showToast(error.message || "Could not void this sale");
  }
}

function bindAppEvents() {
  byId("share-receipt").addEventListener("click", shareReceipt);
  byId("close-day").addEventListener("click", () => closeDay(state));
  byId("pending-sales").addEventListener("click", reviewPending);
  window.addEventListener("online", () => void syncPending());
  setInterval(() => { showPending(); void syncPending(); }, 30 * 1000);
  setInterval(() => {
    if (!document.hidden && !appShell.hidden) void checkForAppUpdate();
  }, 15 * 60 * 1000);
  document.addEventListener("visibilitychange", () => {
    if (!document.hidden) {
      updateGreeting();
      if (!appShell.hidden) void checkForAppUpdate();
    }
  });
  byId("dismiss-update").addEventListener("click", () => {
    if (state.updateVersion) localStorage.setItem("shopwise-dismissed-update", state.updateVersion);
    byId("update-banner").hidden = true;
  });
  byId("auth-switch").addEventListener("click", () => {
    state.signup = !state.signup;
    showAuth();
  });
  byId("forgot-password").addEventListener("click", async () => {
    const emailInput = byId("auth-email");
    const email = emailInput.value.trim();
    if (!email || !emailInput.checkValidity()) {
      showNotice("Enter a valid email address first.", true);
      emailInput.focus();
      return;
    }
    showNotice("");
    const button = byId("forgot-password");
    button.disabled = true;
    try {
      const { error } = await supabase.auth.resetPasswordForEmail(email, { redirectTo: authRedirectUrl("recovery") });
      if (error) throw error;
      showNotice("If an account exists for that address, a password reset link has been sent. Check your inbox and spam folder.");
    } catch (error) {
      showNotice(error.message || "Could not send a password reset link. Try again.", true);
    } finally {
      button.disabled = false;
    }
  });
  byId("cancel-password-reset").addEventListener("click", async () => {
    state.passwordRecoveryPending = false;
    try {
      await supabase.auth.signOut();
    } catch {
      // Returning to sign-in remains safe if the recovery session already expired.
    } finally {
      showAuth();
      showNotice("Password reset cancelled. You can sign in or request another link.");
    }
  });
  byId("password-reset-form").addEventListener("submit", async (event) => {
    event.preventDefault();
    const form = event.currentTarget;
    const submit = form.querySelector("[type=submit]");
    submit.disabled = true;
    const formData = new FormData(form);
    const password = String(formData.get("password"));
    const confirmation = String(formData.get("confirmPassword"));
    if (password.length < 8) {
      submit.disabled = false;
      return showNotice("Use at least 8 characters for your new password.", true);
    }
    if (password !== confirmation) {
      submit.disabled = false;
      byId("confirm-password-error").hidden = false;
      byId("new-password-confirm").focus();
      return;
    }
    byId("confirm-password-error").hidden = true;
    showNotice("");
    try {
      const { error } = await supabase.auth.updateUser({ password });
      if (error) throw error;
      state.passwordRecoveryPending = false;
      await supabase.auth.signOut();
      showAuth();
      showNotice("Your password has been reset. Sign in with your new password.");
    } catch (error) {
      showNotice(error.message || "Could not update your password. Request a fresh reset link and try again.", true);
    } finally {
      submit.disabled = false;
    }
  });
  byId("new-password-confirm").addEventListener("input", () => {
    byId("confirm-password-error").hidden = true;
  });
  byId("auth-form").addEventListener("submit", async (event) => {
    event.preventDefault();
    const submit = byId("auth-submit");
    submit.disabled = true;
    showNotice("");
    const formData = new FormData(event.currentTarget);
    const email = String(formData.get("email")).trim();
    const password = String(formData.get("password"));
    try {
      const result = state.signup
        ? await supabase.auth.signUp({ email, password, options: { emailRedirectTo: authRedirectUrl() } })
        : await supabase.auth.signInWithPassword({ email, password });
      if (result.error) throw result.error;
      if (state.signup && !result.data.session) {
        showNotice("Check your email to confirm your account, then sign in.");
      } else if (result.data.session) {
        await handleSession(result.data.session);
      }
    } catch (error) {
      showNotice(error.message || "Authentication failed", true);
    } finally {
      submit.disabled = false;
    }
  });
  byId("shop-form").addEventListener("submit", async (event) => {
    event.preventDefault();
    const button = event.currentTarget.querySelector("[type=submit]");
    button.disabled = true;
    showNotice("");
    try {
      const formData = new FormData(event.currentTarget);
      const { data, error } = await supabase.rpc("create_shop", { shop_name: String(formData.get("name")).trim() });
      if (error) throw error;
      const shop = { id: data, name: String(formData.get("name")).trim(), role: "owner" };
      state.memberships = [shop];
      await chooseShop(shop);
    } catch (error) {
      showNotice(error.message || "Could not create shop", true);
    } finally {
      button.disabled = false;
    }
  });
  byId("shop-list").addEventListener("click", (event) => {
    const button = event.target.closest("[data-shop-id]");
    const shop = state.memberships.find((item) => item.id === button?.dataset.shopId);
    if (shop) void chooseShop(shop);
  });
  byId("create-another-shop").addEventListener("click", () => showGate("setup-view"));
  byId("signout-from-shop-list").addEventListener("click", () => void signOut());
  byId("signout").addEventListener("click", () => void signOut());
  byId("edit-profile").addEventListener("click", openProfileEditor);
  byId("switch-shop").addEventListener("click", switchShop);
  byId("check-update").addEventListener("click", () => void checkForUpdateNow());
  byId("edit-profile-mobile").addEventListener("click", openProfileEditor);
  byId("profile-form").addEventListener("submit", (event) => void saveProfileName(event));
  byId("close-profile-modal").addEventListener("click", () => byId("profile-modal").classList.remove("open"));
  byId("cancel-profile-modal").addEventListener("click", () => byId("profile-modal").classList.remove("open"));
  byId("profile-modal").addEventListener("click", (event) => { if (event.target === byId("profile-modal")) byId("profile-modal").classList.remove("open"); });
  byId("start-demo").addEventListener("click", startDemo);

  byId("add-product").addEventListener("click", () => productModal.classList.add("open"));
  byId("inventory-add").addEventListener("click", () => productModal.classList.add("open"));
  byId("close-product-modal").addEventListener("click", () => productModal.classList.remove("open"));
  byId("cancel-product-modal").addEventListener("click", () => productModal.classList.remove("open"));
  productModal.addEventListener("click", (event) => { if (event.target === productModal) productModal.classList.remove("open"); });
  byId("product-form").addEventListener("submit", (event) => void submitProduct(event));
  byId("product-cost-input").addEventListener("input", updateCostPreview);
  byId("product-price-input").addEventListener("input", updateCostPreview);
  byId("team-form").addEventListener("submit", (event) => void addCashier(event));
  byId("expense-form").addEventListener("submit", (event) => void addExpense(event));
  byId("expense-date").value = dateKey(new Date());
  byId("products-grid").addEventListener("click", (event) => {
    const button = event.target.closest("[data-product-id]");
    if (button) addToCart(button.dataset.productId);
  });
  byId("category-tabs").addEventListener("click", (event) => {
    const button = event.target.closest("[data-category]");
    if (!button) return;
    state.category = button.dataset.category;
    renderCategories();
    renderProducts();
  });
  byId("product-search").addEventListener("input", renderProducts);
  byId("cart-items").addEventListener("click", (event) => {
    const button = event.target.closest("[data-quantity]");
    if (!button || state.checkoutLocked) return;
    const id = button.dataset.quantity;
    const next = (state.cart.get(id) || 0) + Number(button.dataset.change);
    if (next <= 0) state.cart.delete(id);
    else state.cart.set(id, next);
    state.checkoutKey = null;
    renderProducts();
    renderCart();
  });
  byId("clear-cart").addEventListener("click", () => {
    if (state.checkoutLocked) return;
    resetCart();
    renderProducts();
    renderCart();
  });
  document.querySelectorAll(".payment-option").forEach((button) => button.addEventListener("click", () => {
    if (state.checkoutLocked) return;
    state.paymentMethod = button.dataset.method;
    state.checkoutKey = null;
    renderCart();
  }));
  byId("complete-sale").addEventListener("click", () => void completeSale());
  byId("sales-table").addEventListener("click", (event) => {
    const confirmButton = event.target.closest("[data-confirm-mobile-payment]");
    if (confirmButton) void confirmExistingMobilePayment(confirmButton.dataset.confirmMobilePayment);
    const button = event.target.closest("[data-void-sale]");
    if (button) void voidSale(button.dataset.voidSale);
  });
  byId("inventory-table").addEventListener("click", (event) => {
    const button = event.target.closest("[data-restock]");
    if (button) void restockProduct(button.dataset.restock);
    const costButton = event.target.closest("[data-edit-cost]");
    if (costButton) void updateProductCost(costButton.dataset.editCost);
  });
  byId("team-list").addEventListener("click", (event) => {
    const button = event.target.closest("[data-remove-cashier]");
    if (button) void removeCashier(button.dataset.removeCashier);
  });
  byId("expense-list").addEventListener("click", (event) => {
    const button = event.target.closest("[data-delete-expense]");
    if (button) void deleteExpense(button.dataset.deleteExpense);
  });
  byId("focus-search").addEventListener("click", () => {
    navigateToScreen("Sales", "sell-section");
    byId("product-search").focus();
  });
  byId("mobile-cart-button").addEventListener("click", () => navigateToScreen("Sales", "cart-title"));
  byId("help-link").addEventListener("click", () => byId("guide-modal").classList.add("open"));
  byId("help-link-mobile").addEventListener("click", () => byId("guide-modal").classList.add("open"));
  byId("close-guide-modal").addEventListener("click", () => byId("guide-modal").classList.remove("open"));
  byId("guide-modal").addEventListener("click", (event) => { if (event.target === byId("guide-modal")) byId("guide-modal").classList.remove("open"); });
  const targetScreens = {
    "sell-section": "Sales",
    "cart-title": "Sales",
    "sales-section": "Sales",
    "inventory-section": "Inventory",
    "reports-section": "Reports",
  };
  document.querySelectorAll("[data-scroll]").forEach((button) => button.addEventListener("click", () => {
    const targetId = button.dataset.scroll;
    navigateToScreen(targetScreens[targetId] || "Overview", targetId);
  }));
  document.querySelectorAll("[data-nav]").forEach((button) => button.addEventListener("click", () => {
    navigateToScreen(button.dataset.nav);
  }));
  document.addEventListener("keydown", (event) => {
    if (event.key === "Escape") {
      productModal.classList.remove("open");
      byId("profile-modal").classList.remove("open");
      byId("guide-modal").classList.remove("open");
    }
  });
  window.addEventListener("offline", () => {
    updateConnectionStatus();
    renderCart();
  });
  window.addEventListener("online", async () => {
    updateConnectionStatus();
    if (state.demo || !state.shop) return;
    try {
      await loadShopData();
      render();
      showToast("Connection restored; shop data refreshed");
    } catch (error) {
      showToast(error.message || "Connection restored, but data could not refresh");
    }
  });
}

async function startLiveApp() {
  bindAppEvents();
  if (!Capacitor.isNativePlatform() && new URLSearchParams(window.location.search).get("flow") === "recovery") {
    state.passwordRecoveryPending = true;
  }
  if (Capacitor.isNativePlatform()) {
    App.addListener("appUrlOpen", async ({ url }) => {
      await handleAuthDeepLink(url);
    });
  }
  supabase.auth.onAuthStateChange((event, session) => {
    queueMicrotask(() => {
      if (event === "PASSWORD_RECOVERY" && session) {
        state.session = session;
        state.passwordRecoveryPending = true;
        showGate("password-reset-view");
        return;
      }
      if (state.passwordRecoveryPending) {
        if (session) state.session = session;
        return;
      }
      void handleSession(session);
    });
  });
  if (Capacitor.isNativePlatform()) {
    const launch = await App.getLaunchUrl();
    if (launch?.url) await handleAuthDeepLink(launch.url);
  }
  const { data, error } = await supabase.auth.getSession();
  if (error) {
    showAuth();
    showNotice(error.message, true);
  } else if (state.passwordRecoveryPending && data.session) {
    state.session = data.session;
    showGate("password-reset-view");
  } else if (state.passwordRecoveryPending) {
    state.passwordRecoveryPending = false;
    showAuth();
    showNotice("This password reset link is invalid or expired. Request a new one and open the latest email.", true);
  } else if (data.session) {
    await handleSession(data.session);
  } else {
    showAuth();
  }
}

if (isDemoMode && !hasSupabaseConfig) {
  bindAppEvents();
  showGate("demo-view");
} else if (!hasSupabaseConfig) {
  showGate("config-view");
} else {
  void startLiveApp();
}
