export const demoProducts = [
  { id: "P-001", name: "Cooking oil 2L", category: "Groceries", cost: 61, price: 78, stock: 8, reorderAt: 5 },
  { id: "P-002", name: "Breakfast meal 5kg", category: "Groceries", cost: 88, price: 112, stock: 3, reorderAt: 5 },
  { id: "P-003", name: "Sugar 2kg", category: "Groceries", cost: 44, price: 56, stock: 18, reorderAt: 6 },
  { id: "P-004", name: "Bottled water 1.5L", category: "Drinks", cost: 8, price: 12, stock: 24, reorderAt: 8 },
  { id: "P-005", name: "Orange drink 500ml", category: "Drinks", cost: 10, price: 15, stock: 5, reorderAt: 6 },
  { id: "P-006", name: "Laundry soap", category: "Household", cost: 16, price: 22, stock: 14, reorderAt: 5 },
  { id: "P-007", name: "Eggs tray", category: "Groceries", cost: 62, price: 78, stock: 2, reorderAt: 4 },
  { id: "P-008", name: "Bath soap 4-pack", category: "Household", cost: 27, price: 38, stock: 11, reorderAt: 4 },
  { id: "P-009", name: "Maize meal 25kg", category: "Groceries", cost: 250, price: 295, stock: 7, reorderAt: 3 },
];

export function createDemoSales() {
  return [
    { id: "S-208", method: "Mobile money", createdAt: new Date(Date.now() - 24 * 60000).toISOString(), items: [{ productId: "P-001", name: "Cooking oil 2L", quantity: 1, unitPrice: 78, unitCost: 61 }, { productId: "P-004", name: "Bottled water 1.5L", quantity: 2, unitPrice: 12, unitCost: 8 }], total: 102 },
    { id: "S-207", method: "Cash", createdAt: new Date(Date.now() - 71 * 60000).toISOString(), items: [{ productId: "P-009", name: "Maize meal 25kg", quantity: 1, unitPrice: 295, unitCost: 250 }, { productId: "P-003", name: "Sugar 2kg", quantity: 1, unitPrice: 56, unitCost: 44 }], total: 351 },
    { id: "S-206", method: "Credit", createdAt: new Date(Date.now() - 128 * 60000).toISOString(), items: [{ productId: "P-006", name: "Laundry soap", quantity: 2, unitPrice: 22, unitCost: 16 }, { productId: "P-005", name: "Orange drink 500ml", quantity: 1, unitPrice: 15, unitCost: 10 }], total: 59 },
  ];
}
