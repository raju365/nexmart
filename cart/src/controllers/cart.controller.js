const Cart = require("../models/cart.model");
const { getProductById } = require("../services/product.service");

const OBJECT_ID = /^[a-f\d]{24}$/i;
const isObjectId = (value) =>
  typeof value === "string" && OBJECT_ID.test(value);
const isValidQuantity = (q) => Number.isInteger(q) && q >= 1;
const round2 = (n) => Math.round(n * 100) / 100;

// Product service ke error ko sahi response me badlo
const productServiceError = (error, res) => {
  if (error.response?.status === 404) {
    return res.status(404).json({ message: "Product not found" });
  }
  return res.status(502).json({ message: "Product service is unavailable" });
};

// ADD TO CART
const addToCart = async (req, res) => {
  try {
    const { productId, variantSku, quantity } = req.body;
    const userId = req.user.id;

    if (!productId || !variantSku || quantity === undefined) {
      return res.status(400).json({
        message: "Product ID, variant SKU and quantity are required",
      });
    }

    if (!isObjectId(productId) || typeof variantSku !== "string") {
      return res.status(400).json({
        message: "Invalid product ID or variant SKU",
      });
    }

    if (!isValidQuantity(quantity)) {
      return res.status(400).json({
        message: "Quantity must be a positive integer",
      });
    }

    let product;

    try {
      product = await getProductById(productId);
    } catch (error) {
      return productServiceError(error, res);
    }

    if (product.status !== "active") {
      return res.status(400).json({
        message: "This product is not available",
      });
    }

    const variant = product.variants.find((item) => item.sku === variantSku);

    if (!variant) {
      return res.status(404).json({
        message: "Product variant not found",
      });
    }

    if (quantity > variant.stock) {
      return res.status(400).json({
        message: `Only ${variant.stock} items are available`,
      });
    }

    let cart = await Cart.findOne({ user: userId });

    if (!cart) {
      cart = new Cart({ user: userId, items: [] });
    }

    const existingItem = cart.items.find(
      (item) =>
        item.productId.toString() === productId &&
        item.variantSku === variantSku,
    );

    if (existingItem) {
      const newQuantity = existingItem.quantity + quantity;

      if (newQuantity > variant.stock) {
        return res.status(400).json({
          message: `Only ${variant.stock} items are available`,
        });
      }

      existingItem.quantity = newQuantity;
      existingItem.variantTitle = variant.title;
    } else {
      cart.items.push({
        productId,
        variantSku,
        variantTitle: variant.title,
        quantity,
      });
    }

    await cart.save();

    return res.status(200).json({
      message: "Product added to cart successfully",
      cart,
    });
  } catch (error) {
    console.error("Add to cart error:", error);

    return res.status(500).json({
      message: "Internal server error",
    });
  }
};

// GET CART
const getCart = async (req, res) => {
  try {
    const userId = req.user.id;
    const cart = await Cart.findOne({ user: userId });

    if (!cart || cart.items.length === 0) {
      return res.status(200).json({
        message: "Cart is empty",
        items: [],
        totals: {},
        itemCount: 0,
      });
    }

    const items = await Promise.all(
      cart.items.map(async (item) => {
        try {
          const product = await getProductById(item.productId.toString());

          const variant = product.variants.find(
            (v) => v.sku === item.variantSku,
          );
          const stock = variant?.stock ?? 0;

          let reason;
          if (product.status !== "active") reason = "unavailable";
          else if (!variant) reason = "variant_unavailable";
          else if (stock < item.quantity) reason = "insufficient_stock";

          return {
            productId: item.productId,
            title: product.title,
            image:
              product.images?.[0]?.thumbnailUrl ||
              product.images?.[0]?.url ||
              null,
            variantSku: item.variantSku,
            variantTitle: variant?.title || item.variantTitle,
            quantity: item.quantity,
            price: product.price,
            lineTotal: round2(product.price.amount * item.quantity),
            stock,
            available: !reason,
            ...(reason ? { reason } : {}),
          };
        } catch (error) {
          return {
            productId: item.productId,
            variantSku: item.variantSku,
            variantTitle: item.variantTitle,
            quantity: item.quantity,
            available: false,
            reason: "unavailable",
            message: "Product is currently unavailable",
          };
        }
      }),
    );

    // totals sirf available items ke, currency ke hisaab se
    const totals = {};
    items
      .filter((item) => item.available)
      .forEach((item) => {
        const currency = item.price.currency;
        totals[currency] = round2((totals[currency] || 0) + item.lineTotal);
      });

    return res.status(200).json({
      message: "Cart fetched successfully",
      items,
      totals,
      itemCount: items.reduce((sum, item) => sum + item.quantity, 0),
    });
  } catch (error) {
    console.error("Get cart error:", error);

    return res.status(500).json({
      message: "Internal server error",
    });
  }
};

// UPDATE QUANTITY
const updateCartItem = async (req, res) => {
  try {
    const userId = req.user.id;
    const { productId } = req.params;
    const { variantSku, quantity } = req.body;

    if (!isObjectId(productId)) {
      return res.status(400).json({
        message: "Invalid product ID",
      });
    }

    if (!variantSku || quantity === undefined) {
      return res.status(400).json({
        message: "Variant SKU and quantity are required",
      });
    }

    if (!isValidQuantity(quantity)) {
      return res.status(400).json({
        message: "Quantity must be a positive integer",
      });
    }

    const cart = await Cart.findOne({ user: userId });

    if (!cart) {
      return res.status(404).json({
        message: "Cart not found",
      });
    }

    const cartItem = cart.items.find(
      (item) =>
        item.productId.toString() === productId &&
        item.variantSku === variantSku,
    );

    if (!cartItem) {
      return res.status(404).json({
        message: "Cart item not found",
      });
    }

    let product;

    try {
      product = await getProductById(productId);
    } catch (error) {
      return productServiceError(error, res);
    }

    if (product.status !== "active") {
      return res.status(400).json({
        message: "Product is not available",
      });
    }

    const variant = product.variants.find((item) => item.sku === variantSku);

    if (!variant) {
      return res.status(404).json({
        message: "Product variant not found",
      });
    }

    if (quantity > variant.stock) {
      return res.status(400).json({
        message: `Only ${variant.stock} items are available`,
      });
    }

    cartItem.quantity = quantity;
    cartItem.variantTitle = variant.title;

    await cart.save();

    return res.status(200).json({
      message: "Cart quantity updated successfully",
      cart,
    });
  } catch (error) {
    console.error("Update cart error:", error);

    return res.status(500).json({
      message: "Internal server error",
    });
  }
};

// REMOVE ONE ITEM: DELETE /items/:productId?variantSku=...
const removeCartItem = async (req, res) => {
  try {
    const userId = req.user.id;
    const { productId } = req.params;
    // Express 5: DELETE me req.body undefined hota hai, isliye ?. zaroori hai
    const variantSku = req.query.variantSku ?? req.body?.variantSku;

    if (!isObjectId(productId)) {
      return res.status(400).json({
        message: "Invalid product ID",
      });
    }

    if (!variantSku) {
      return res.status(400).json({
        message: "Variant SKU is required",
      });
    }

    const cart = await Cart.findOne({ user: userId });

    if (!cart) {
      return res.status(404).json({
        message: "Cart not found",
      });
    }

    const itemIndex = cart.items.findIndex(
      (item) =>
        item.productId.toString() === productId &&
        item.variantSku === variantSku,
    );

    if (itemIndex === -1) {
      return res.status(404).json({
        message: "Cart item not found",
      });
    }

    cart.items.splice(itemIndex, 1);

    await cart.save();

    return res.status(200).json({
      message: "Product removed from cart successfully",
      cart,
    });
  } catch (error) {
    console.error("Remove cart item error:", error);

    return res.status(500).json({
      message: "Internal server error",
    });
  }
};

// CLEAR CART (idempotent)
const clearCart = async (req, res) => {
  try {
    await Cart.deleteOne({ user: req.user.id });

    return res.status(200).json({
      message: "Cart cleared successfully",
      items: [],
    });
  } catch (error) {
    console.error("Clear cart error:", error);

    return res.status(500).json({
      message: "Internal server error",
    });
  }
};

module.exports = {
  addToCart,
  getCart,
  updateCartItem,
  removeCartItem,
  clearCart,
};
