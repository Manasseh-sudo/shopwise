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
  cart: new Map(),
  category: "All",
  paymentMethod: "Cash",
  signup: false,
  checkoutKey: null,
  checkoutLocked: false,
  checkoutInFlight: false,
};

const authShell = byId("auth-shell");
const appShell = byId("app-shell");
const mobileNav = byId("mobile-nav");
const productModal = byId("product-modal");
const storageProductsKey = "shopwise-demo-products-v1";
const storageSalesKey = "shopwise-demo-sales-v1";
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
  } catch {
    showToast("Could not save this demo in browser storage");
  }
}

function activeShopName() {
  return state.shop?.name || "your shop";
}

function setShopIdentity() {
  const email = state.session?.user?.email || "Shop owner";
  const name = email.includes("@") ? email.slice(0, email.indexOf("@")) : email;
  const displayName = name.split(/[._-]/).filter(Boolean).map((part) => part[0].toUpperCase() + part.slice(1)).join(" ") || "Shop owner";
  byId("profile-name").textContent = displayName;
  byId("profile-avatar").textContent = displayName.split(/\s+/).slice(0, 2).map((part) => part[0]).join("").toUpperCase();
  byId("profile-shop-name").textContent = activeShopName();
  byId("welcome-shop-name").textContent = activeShopName();
  byId("greeting-name").textContent = displayName.split(" ")[0];
  byId("demo-badge").hidden = !state.demo;
  byId("report-demo-badge").hidden = !state.demo;
  byId("signout").hidden = state.demo;
}

function normalizeProduct(product) {
  return {
    id: product.id,
    name: product.name,
    category: product.category,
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
  }));
  return {
    id: sale.id,
    method: sale.payment_method ?? sale.method,
    createdAt: sale.created_at ?? sale.createdAt,
    items,
    total: Number(sale.total),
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
  return state.sales.filter((sale) => dateKey(new Date(sale.createdAt)) === today);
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
  byId("complete-sale").disabled = quantity === 0 || state.checkoutInFlight || (!state.demo && !navigator.onLine);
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
}

function renderSales() {
  const sorted = [...state.sales].sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt));
  const daily = todaySales();
  byId("sales-table").innerHTML = sorted.slice(0, 50).map((sale) => {
    const time = new Intl.DateTimeFormat("en-ZM", { day: "numeric", month: "short", hour: "numeric", minute: "2-digit" }).format(new Date(sale.createdAt));
    const quantity = sale.items.reduce((total, item) => total + item.quantity, 0);
    return `<tr><td class="table-product">${safeText(String(sale.id).startsWith("S-") ? sale.id : `#${String(sale.id).slice(0, 8)}`)}</td><td>${time}</td><td>${quantity} ${quantity === 1 ? "item" : "items"}</td><td>${safeText(sale.method)}</td><td class="table-product">${money(sale.total)}</td></tr>`;
  }).join("");
  byId("sales-empty").hidden = sorted.length > 0;
  byId("today-sales").textContent = money(daily.reduce((total, sale) => total + sale.total, 0));
  byId("today-transactions").textContent = daily.length;
  byId("nav-count").textContent = daily.length;
  const totals = { Cash: 0, "Mobile money": 0, Credit: 0 };
  daily.forEach((sale) => { totals[sale.method] = (totals[sale.method] || 0) + sale.total; });
  byId("cash-total").textContent = money(totals.Cash);
  byId("mobile-total").textContent = money(totals["Mobile money"]);
  byId("credit-total").textContent = money(totals.Credit);
}

function renderInventory() {
  const lowStock = state.products.filter((product) => product.stock <= product.reorderAt);
  byId("stock-count").textContent = state.products.reduce((total, product) => total + product.stock, 0).toLocaleString("en-ZM");
  byId("low-stock-count").textContent = lowStock.length;
  byId("low-stock-list").innerHTML = lowStock.length ? lowStock.slice(0, 5).map((product) => `
    <div class="low-stock-row"><span class="low-stock-name">${safeText(product.name)}</span><span class="low-stock-count">${product.stock} left</span></div>`).join("") : `<div class="stock-ok">All products are above their reorder level.</div>`;
  byId("inventory-table").innerHTML = state.products.map((product) => `
    <tr><td class="table-product">${safeText(product.name)}</td><td>${safeText(product.category)}</td><td>${money(product.price)}</td><td><span class="stock-pill ${product.stock <= product.reorderAt ? "low" : ""}">${product.stock} units</span></td><td>${state.demo || state.role === "owner" ? `<button class="restock-button" type="button" data-restock="${safeText(product.id)}">Restock +5</button>` : ""}</td></tr>`).join("");
  byId("inventory-empty").hidden = state.products.length > 0;
}

function renderReport() {
  const now = new Date();
  const monday = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  monday.setDate(monday.getDate() - ((monday.getDay() + 6) % 7));
  const days = Array.from({ length: 7 }, (_, index) => {
    const date = new Date(monday.getFullYear(), monday.getMonth(), monday.getDate() + index);
    const key = dateKey(date);
    const total = state.sales.filter((sale) => dateKey(new Date(sale.createdAt)) === key).reduce((sum, sale) => sum + sale.total, 0);
    return { date, key, total };
  });
  const maximum = Math.max(1, ...days.map((day) => day.total));
  byId("report-chart").innerHTML = days.map(({ date, key, total }) => `
    <div class="report-day"><div class="report-bar ${key === dateKey(now) ? "today" : ""}" style="height:${Math.max(4, total / maximum * 88)}%" title="${money(total)}"></div><span class="report-day-label ${key === dateKey(now) ? "today" : ""}">${new Intl.DateTimeFormat("en", { weekday: "short" }).format(date)}</span></div>`).join("");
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
  byId("today-date").textContent = new Intl.DateTimeFormat("en-ZM", { weekday: "short", day: "numeric", month: "short", year: "numeric" }).format(new Date());
  updateConnectionStatus();
}

function resetCart() {
  state.cart.clear();
  state.checkoutKey = null;
  state.checkoutLocked = false;
  state.checkoutInFlight = false;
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
  openApp();
  render();
}

function startDemo() {
  state.demo = true;
  state.session = null;
  state.shop = { id: "demo-shop", name: "Chisomo Mini Mart" };
  state.role = "owner";
  state.products = readDemoStorage(storageProductsKey, demoProducts).map(normalizeProduct);
  state.sales = readDemoStorage(storageSalesKey, createDemoSales()).map(normalizeSale);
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
  const [productsResult, salesResult] = await Promise.all([
    supabase.from("products").select("id,name,category,unit_price,stock_on_hand,reorder_level").eq("shop_id", state.shop.id).eq("active", true).order("name"),
    supabase.from("sales").select("id,total,payment_method,created_at,sale_items(product_id,product_name,quantity,unit_price)").eq("shop_id", state.shop.id).order("created_at", { ascending: false }).limit(200),
  ]);
  if (productsResult.error) throw productsResult.error;
  if (salesResult.error) throw salesResult.error;
  state.products = productsResult.data.map(normalizeProduct);
  state.sales = salesResult.data.map(normalizeSale);
}

async function chooseShop(shop) {
  state.shop = shop;
  state.role = shop.role;
  sessionStorage.setItem("shopwise-active-shop", shop.id);
  try {
    await loadShopData();
    showApp();
  } catch (error) {
    state.shop = null;
    showGate("shop-select-view");
    showNotice(error.message || "Could not load this shop. Check your connection and database setup.", true);
  }
}

async function handleSession(session) {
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
    showAuth();
    showNotice(error.message || "Could not load your shop membership.", true);
  }
}

async function signOut() {
  if (state.demo) {
    state.demo = false;
    showGate("demo-view");
    return;
  }
  const { error } = await supabase.auth.signOut();
  if (error) showToast(error.message);
  else {
    sessionStorage.removeItem("shopwise-active-shop");
    state.shop = null;
    state.session = null;
    showAuth();
  }
}

async function submitProduct(event) {
  event.preventDefault();
  if (!state.demo && !navigator.onLine) return showToast("Connect to the internet before saving a product");
  const form = event.currentTarget;
  const formData = new FormData(form);
  const name = String(formData.get("name")).trim();
  const price = Number(formData.get("price"));
  const stock = Number(formData.get("stock"));
  const reorderAt = Number(formData.get("reorderAt"));
  const category = String(formData.get("category"));
  if (!name || !Number.isFinite(price) || price <= 0 || !Number.isSafeInteger(stock) || stock < 0 || !Number.isSafeInteger(reorderAt) || reorderAt < 0) {
    return showToast("Check the product name, price, and stock values");
  }
  const submitButton = form.querySelector("[type=submit]");
  submitButton.disabled = true;
  try {
    if (state.demo) {
      if (state.products.some((product) => product.name.toLowerCase() === name.toLowerCase())) throw new Error("That product is already in your list");
      state.products.unshift({ id: `P-${crypto.randomUUID()}`, name, category, price, stock, reorderAt });
      persistDemo();
    } else {
      const { error } = await supabase.from("products").insert({ shop_id: state.shop.id, name, category, unit_price: price, stock_on_hand: stock, reorder_level: reorderAt });
      if (error) throw error;
      await loadShopData();
    }
    form.reset();
    byId("product-reorder-input").value = "5";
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

async function completeSale() {
  const lines = currentCart();
  if (!lines.length || state.checkoutInFlight) return;
  if (!state.demo && !navigator.onLine) return showToast("Connect to the internet before recording this sale");
  if (lines.some((line) => line.quantity > line.product.stock)) return showToast("Update the basket: stock changed");
  if (!state.checkoutKey) state.checkoutKey = crypto.randomUUID();
  state.checkoutLocked = true;
  state.checkoutInFlight = true;
  renderCart();
  renderProducts();
  try {
    if (state.demo) {
      const now = new Date().toISOString();
      const sale = {
        id: `S-${Math.max(208, ...state.sales.map((item) => Number(String(item.id).split("-").at(-1)) || 0)) + 1}`,
        method: state.paymentMethod,
        createdAt: now,
        items: lines.map(({ product, quantity }) => ({ productId: product.id, name: product.name, quantity, unitPrice: product.price })),
        total: cartTotal(),
      };
      lines.forEach(({ product, quantity }) => { product.stock -= quantity; });
      state.sales.unshift(sale);
      persistDemo();
    } else {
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
    showToast("Sale recorded");
  } catch (error) {
    state.checkoutLocked = true;
    state.checkoutInFlight = false;
    renderCart();
    renderProducts();
    showToast(`${error.message || "Checkout result is uncertain"}. Retry to safely confirm.`);
  }
}

async function restockProduct(productId) {
  const product = state.products.find((item) => item.id === productId);
  if (!product) return;
  if (!state.demo && !navigator.onLine) return showToast("Connect to the internet before adjusting stock");
  try {
    if (state.demo) {
      product.stock += 5;
      persistDemo();
    } else {
      const { error } = await supabase.rpc("restock_product", { target_shop_id: state.shop.id, target_product_id: productId, quantity_to_add: 5 });
      if (error) throw error;
      await loadShopData();
    }
    render();
    showToast(`${product.name} restocked by 5`);
  } catch (error) {
    showToast(error.message || "Could not update stock");
  }
}

function bindAppEvents() {
  byId("auth-switch").addEventListener("click", () => {
    state.signup = !state.signup;
    showAuth();
  });
  byId("forgot-password").addEventListener("click", async () => {
    const email = byId("auth-email").value.trim();
    if (!email) {
      showNotice("Enter your email address first.", true);
      byId("auth-email").focus();
      return;
    }
    showNotice("");
    const { error } = await supabase.auth.resetPasswordForEmail(email, { redirectTo: window.location.origin });
    if (error) showNotice(error.message, true);
    else showNotice("If an account exists for that address, a password reset link has been sent.");
  });
  byId("password-reset-form").addEventListener("submit", async (event) => {
    event.preventDefault();
    const submit = event.currentTarget.querySelector("[type=submit]");
    submit.disabled = true;
    const password = String(new FormData(event.currentTarget).get("password"));
    const { data, error } = await supabase.auth.updateUser({ password });
    submit.disabled = false;
    if (error) return showNotice(error.message, true);
    showNotice("Password updated.");
    if (data.user) await handleSession(state.session);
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
        ? await supabase.auth.signUp({ email, password })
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
  byId("start-demo").addEventListener("click", startDemo);

  byId("add-product").addEventListener("click", () => productModal.classList.add("open"));
  byId("inventory-add").addEventListener("click", () => productModal.classList.add("open"));
  byId("close-product-modal").addEventListener("click", () => productModal.classList.remove("open"));
  byId("cancel-product-modal").addEventListener("click", () => productModal.classList.remove("open"));
  productModal.addEventListener("click", (event) => { if (event.target === productModal) productModal.classList.remove("open"); });
  byId("product-form").addEventListener("submit", (event) => void submitProduct(event));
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
  byId("inventory-table").addEventListener("click", (event) => {
    const button = event.target.closest("[data-restock]");
    if (button) void restockProduct(button.dataset.restock);
  });
  byId("focus-search").addEventListener("click", () => {
    byId("sell-section").scrollIntoView({ behavior: "smooth", block: "start" });
    byId("product-search").focus();
  });
  byId("mobile-cart-button").addEventListener("click", () => byId("cart-title").scrollIntoView({ behavior: "smooth", block: "center" }));
  byId("help-link").addEventListener("click", () => showToast("Shop setup guide coming soon"));
  document.querySelectorAll("[data-scroll]").forEach((button) => button.addEventListener("click", () => byId(button.dataset.scroll).scrollIntoView({ behavior: "smooth", block: "start" })));
  document.querySelectorAll("[data-nav]").forEach((button) => button.addEventListener("click", () => {
    const name = button.dataset.nav;
    const sections = { Overview: "shop-content", Sales: "sales-section", Sell: "sell-section", Inventory: "inventory-section", Reports: "reports-section" };
    document.querySelectorAll("[data-nav]").forEach((item) => item.classList.toggle("active", item.dataset.nav === name));
    byId("crumb-page").textContent = name === "Sell" ? "Sales" : name;
    byId(sections[name] || "shop-content").scrollIntoView({ behavior: "smooth", block: "start" });
  }));
  document.addEventListener("keydown", (event) => {
    if (event.key === "Escape") productModal.classList.remove("open");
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
  supabase.auth.onAuthStateChange((event, session) => {
    queueMicrotask(() => {
      if (event === "PASSWORD_RECOVERY" && session) {
        state.session = session;
        showGate("password-reset-view");
        return;
      }
      void handleSession(session);
    });
  });
  const { data, error } = await supabase.auth.getSession();
  if (error) {
    showAuth();
    showNotice(error.message, true);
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
