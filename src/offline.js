const QUEUE = "shopwise-sale-queue";
const CACHE = "shopwise-offline-cache";

const read = (key, fallback) => {
  try { return JSON.parse(localStorage.getItem(key)) ?? fallback; } catch { return fallback; }
};
export const readQueue = () => read(QUEUE, []);
const writeQueue = (queue) => localStorage.setItem(QUEUE, JSON.stringify(queue));
export const queueSale = (sale) => writeQueue([...readQueue().filter((item) => item.key !== sale.key), sale]);
export const discardFailed = () => writeQueue(readQueue().filter((item) => !item.error));
export const readCache = () => read(CACHE, null);
export const writeCache = (data) => {
  try { localStorage.setItem(CACHE, JSON.stringify(data)); } catch { /* storage full: stay online-only */ }
};
export const clearCache = () => localStorage.removeItem(CACHE);
export const isNetworkError = (error) => /fetch|network|load failed|timeout/i.test(error?.message || "");

export const subtractPending = (products, shopId) => {
  for (const sale of readQueue()) {
    if (sale.shopId !== shopId || sale.error) continue;
    for (const item of sale.items) {
      const product = products.find((entry) => entry.id === item.product_id);
      if (product) product.stock = Math.max(0, product.stock - item.quantity);
    }
  }
};

let syncing = false;
// Sends queued sales oldest first. The request key stops a retry from recording a sale twice.
export async function syncQueue(supabase, userId) {
  if (syncing) return 0;
  syncing = true;
  let sent = 0;
  try {
    for (const sale of readQueue()) {
      if (sale.userId !== userId || sale.error) continue;
      const { error } = await supabase.rpc("record_sale", {
        target_shop_id: sale.shopId,
        sale_payment_method: sale.method,
        requested_items: sale.items,
        request_key: sale.key,
      });
      if (error && (isNetworkError(error) || /limit reached|jwt|access/i.test(error.message))) break;
      if (error) writeQueue(readQueue().map((item) => (item.key === sale.key ? { ...item, error: error.message } : item)));
      else {
        writeQueue(readQueue().filter((item) => item.key !== sale.key));
        sent += 1;
      }
    }
  } finally {
    syncing = false;
  }
  return sent;
}
