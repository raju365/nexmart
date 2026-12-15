const round2 = (n) => Math.round(n * 100) / 100;

// shipping: subtotal FREE_SHIPPING_ABOVE se kam ho to flat fee
// tax: subtotal par TAX_RATE (exclusive)
const calculatePricing = (subtotal) => {
  const taxRate = Number(process.env.TAX_RATE ?? 0.18);
  const shippingFee = Number(process.env.SHIPPING_FEE ?? 49);
  const freeAbove = Number(process.env.FREE_SHIPPING_ABOVE ?? 999);

  const shipping = subtotal >= freeAbove ? 0 : shippingFee;
  const tax = round2(subtotal * taxRate);

  return {
    subtotal: round2(subtotal),
    shipping,
    tax,
    total: round2(subtotal + shipping + tax),
  };
};

module.exports = { calculatePricing, round2 };