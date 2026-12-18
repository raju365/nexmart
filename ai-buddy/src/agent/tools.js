const { tool } = require("@langchain/core/tools");
const { z } = require("zod");
const axios = require("axios");

const PRODUCT_URL = process.env.PRODUCT_SERVICE_URL || "http://localhost:3001";
const CART_URL = process.env.CART_SERVICE_URL || "http://localhost:3002";

const searchProduct = tool(
  async ({ query, token }) => {
    const response = await axios.get(`${PRODUCT_URL}/api/products`, {
      params: { q: query, limit: 5 },
      headers: { Authorization: `Bearer ${token}` },
      timeout: 8000,
    });

    // model ko sirf kaam ki cheezein do
    const products = (response.data.products || []).map((p) => ({
      productId: p._id,
      title: p.title,
      description: p.description?.slice(0, 200),
      category: p.category,
      price: p.price,
      variants: (p.variants || []).map((v) => ({
        sku: v.sku,
        title: v.title,
        stock: v.stock,
      })),
    }));

    if (products.length === 0) return "No products found for this search.";
    return JSON.stringify(products);
  },
  {
    name: "searchProduct",
    description:
      "Search products by keyword. Returns up to 5 products with productId, title, price and variants (sku, title, stock). Use it whenever the user asks to find or browse products.",
    schema: z.object({
      query: z.string().describe("Search keywords for the product."),
    }),
  },
);

const addProductToCart = tool(
  async ({ productId, quantity, variantSku, token }) => {
    await axios.post(
      `${CART_URL}/api/cart/items`,
      { productId, quantity, variantSku },
      { headers: { Authorization: `Bearer ${token}` }, timeout: 8000 },
    );
    return `Added ${quantity} x (product ${productId}, variant ${variantSku}) to the cart.`;
  },
  {
    name: "addProductToCart",
    description:
      "Add a product variant to the user's cart. Use ONLY when the user clearly asked to add it. productId and variantSku must come from a searchProduct result.",
    schema: z.object({
      productId: z.string().describe("Product id from searchProduct."),
      variantSku: z.string().describe("Exact variant sku from searchProduct."),
      quantity: z.number().int().min(1).max(10).describe("Quantity, 1 to 10."),
    }),
  },
);

module.exports = { searchProduct, addProductToCart };
