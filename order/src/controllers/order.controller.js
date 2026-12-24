const Order = require("../models/order.model");
const cartService = require("../services/cart.service");
const authService = require("../services/auth.service");
const productService = require("../services/product.service");
const paymentService = require("../services/payment.service");
const { publish } = require("../events/events");
const { calculatePricing, round2 } = require("../utils/pricing");
const crypto = require("crypto");
const CANCELLABLE = ["pending", "paid"];
const { publishToQueue } = require("../broker/broker");

const getToken = (req) =>
  req.cookies?.token || req.headers?.authorization?.split(" ")[1];

const entry = (status, note = "") => ({ status, note, at: new Date() });

const snapshotAddress = (a) => ({
  name: a.name,
  phone: a.phone,
  line1: a.line1,
  line2: a.line2,
  city: a.city,
  state: a.state,
  pincode: a.pincode,
});

const toStockLines = (items) =>
  items.map((item) => ({
    productId: String(item.productId),
    variantSku: item.variantSku,
    quantity: item.quantity,
  }));

const releaseQuietly = async (lines, referenceId) => {
  try {
    await productService.releaseStock(lines, referenceId);
  } catch (err) {
    console.error("Stock release failed:", err.message);
  }
};

// CREATE ORDER (cart se)
const createOrder = async (req, res) => {
  const token = getToken(req);
  let reservedLines = null;
  let orderSaved = false;
  const releaseReferenceId = crypto.randomUUID();
  try {
    // 1. cart
    let cart;
    try {
      cart = await cartService.getCart(token);
    } catch (err) {
      return res.status(502).json({ message: "Cart service is unavailable" });
    }

    const cartItems = cart.items || [];

    if (cartItems.length === 0) {
      return res.status(400).json({ message: "Cart is empty" });
    }

    const unavailable = cartItems.filter((item) => !item.available);
    if (unavailable.length > 0) {
      return res.status(400).json({
        message: "Some items in your cart are not available",
        items: unavailable.map(({ productId, variantSku, reason }) => ({
          productId,
          variantSku,
          reason,
        })),
      });
    }

    if (Object.keys(cart.totals || {}).length > 1) {
      return res.status(400).json({
        message:
          "Cart has items in different currencies. Order them separately.",
      });
    }

    // 2. address (optional: baad me /:id/address se bhi attach ho sakta hai)
    let address = null;
    if (req.body.addressId) {
      let addresses;
      try {
        addresses = await authService.getAddresses(token);
      } catch (err) {
        return res.status(502).json({ message: "Auth service is unavailable" });
      }

      address = addresses.find((a) => String(a._id) === req.body.addressId);
      if (!address) {
        return res.status(404).json({ message: "Address not found" });
      }
    }

    // 3. stock reserve (price snapshot yahin se aata hai)
    const lines = toStockLines(cartItems);
    let reservedItems;

    try {
      reservedItems = await productService.reserveStock(lines);
    } catch (err) {
      const status = err.response?.status;
      const data = err.response?.data || {};

      if (status === 409) {
        return res.status(409).json({
          message: "Insufficient stock",
          productId: data.productId,
          variantSku: data.variantSku,
          available: data.available,
        });
      }
      if (status === 404 || status === 400) {
        return res.status(400).json({
          message: "One or more items are no longer available",
          productId: data.productId,
          variantSku: data.variantSku,
        });
      }
      return res
        .status(502)
        .json({ message: "Product service is unavailable" });
    }

    reservedLines = lines;

    // 4. order banao (price product service ka, cart ka nahi)
    const currencies = new Set(reservedItems.map((i) => i.price.currency));
    if (currencies.size > 1) {
      await releaseQuietly(lines, releaseReferenceId);
      reservedLines = null;
      return res.status(400).json({
        message: "Items have different currencies. Order them separately.",
      });
    }

    const items = reservedItems.map((item) => ({
      productId: item.productId,
      variantSku: item.variantSku,
      variantTitle: item.variantTitle,
      title: item.title,
      image: item.image,
      quantity: item.quantity,
      price: item.price,
      lineTotal: round2(item.price.amount * item.quantity),
      seller: item.seller,
    }));

    const subtotal = items.reduce((sum, i) => sum + i.lineTotal, 0);

    const order = await Order.create({
      user: req.user.id,
      items,
      shippingAddress: address ? snapshotAddress(address) : undefined,
      currency: items[0].price.currency,
      pricing: calculatePricing(subtotal),
      status: "pending",
      timeline: [entry("pending", "Order placed")],
    });
    orderSaved = true;

    // 5. cart saaf (fail ho to bhi order ban chuka hai)
    try {
      await cartService.clearCart(token);
    } catch (err) {
      console.error("Could not clear cart:", err.message);
    }

    publish("order.created", {
      orderId: order._id.toString(),
      user: req.user.id,
      total: order.pricing.total,
      currency: order.currency,
    });
    await publishToQueue("ORDER_SELLER_DASHBOARD.ORDER_CREATED", order);

    return res.status(201).json({
      message: "Order placed successfully",
      order,
    });
  } catch (error) {
    console.error("Create order error:", error);

    // order save nahi hua to reserve kiya hua stock wapas
    if (reservedLines && !orderSaved) {
      await releaseQuietly(reservedLines, releaseReferenceId);
    }

    return res.status(500).json({ message: "Internal server error" });
  }
};

// GET /orders/me
const getMyOrders = async (req, res) => {
  try {
    const page = Number(req.query.page) || 1;
    const limit = Number(req.query.limit) || 10;

    const filter = { user: req.user.id };
    if (req.query.status) filter.status = req.query.status;

    const [orders, total] = await Promise.all([
      Order.find(filter)
        .sort({ createdAt: -1, _id: -1 })
        .skip((page - 1) * limit)
        .limit(limit),
      Order.countDocuments(filter),
    ]);

    return res.status(200).json({
      orders,
      page,
      limit,
      total,
      totalPages: Math.ceil(total / limit),
    });
  } catch (error) {
    console.error("Get my orders error:", error);
    return res.status(500).json({ message: "Internal server error" });
  }
};

// GET /orders/:id (timeline + payment summary order ke andar hi hain)
const getOrder = async (req, res) => {
  try {
    const order = await Order.findOne({
      _id: req.params.id,
      user: req.user.id,
    });

    if (!order) {
      return res.status(404).json({ message: "Order not found" });
    }

    return res.status(200).json({ order });
  } catch (error) {
    console.error("Get order error:", error);
    return res.status(500).json({ message: "Internal server error" });
  }
};

// GET /orders/seller: sirf seller ke apne items
const getSellerOrders = async (req, res) => {
  try {
    const sellerId = req.user.id;
    const page = Number(req.query.page) || 1;
    const limit = Number(req.query.limit) || 10;
    const { status, from, to } = req.query;

    const filter = { "items.seller": sellerId };
    if (status) filter.status = status;

    if (from || to) {
      filter.createdAt = {};
      if (from) filter.createdAt.$gte = new Date(from);
      if (to) {
        const end = new Date(to);
        if (/^\d{4}-\d{2}-\d{2}$/.test(to)) {
          // sirf date di ho to us poore din tak (UTC)
          end.setUTCDate(end.getUTCDate() + 1);
          filter.createdAt.$lt = end;
        } else {
          filter.createdAt.$lte = end;
        }
      }
    }

    const [orders, total] = await Promise.all([
      Order.find(filter)
        .sort({ createdAt: -1, _id: -1 })
        .skip((page - 1) * limit)
        .limit(limit),
      Order.countDocuments(filter),
    ]);

    const data = orders.map((order) => {
      const mine = order.items.filter((i) => String(i.seller) === sellerId);

      return {
        _id: order._id,
        status: order.status,
        paymentStatus: order.payment?.status,
        createdAt: order.createdAt,
        currency: order.currency,
        items: mine,
        sellerSubtotal: round2(mine.reduce((sum, i) => sum + i.lineTotal, 0)),
        shippingAddress: order.shippingAddress,
      };
    });

    return res.status(200).json({
      orders: data,
      page,
      limit,
      total,
      totalPages: Math.ceil(total / limit),
    });
  } catch (error) {
    console.error("Get seller orders error:", error);
    return res.status(500).json({ message: "Internal server error" });
  }
};

// POST /orders/:id/address (payment se pehle)
const setAddress = async (req, res) => {
  try {
    const existing = await Order.findOne({
      _id: req.params.id,
      user: req.user.id,
    });

    if (!existing) {
      return res.status(404).json({ message: "Order not found" });
    }
    if (existing.status !== "pending") {
      return res
        .status(409)
        .json({ message: "Address can only be changed before payment" });
    }

    let addresses;
    try {
      addresses = await authService.getAddresses(getToken(req));
    } catch (err) {
      return res.status(502).json({ message: "Auth service is unavailable" });
    }

    const address = addresses.find((a) => String(a._id) === req.body.addressId);
    if (!address) {
      return res.status(404).json({ message: "Address not found" });
    }

    const order = await Order.findOneAndUpdate(
      { _id: req.params.id, user: req.user.id, status: "pending" },
      {
        $set: { shippingAddress: snapshotAddress(address) },
        $push: {
          timeline: entry("address_updated", "Delivery address updated"),
        },
      },
      { returnDocument: "after" },
    );

    if (!order) {
      return res
        .status(409)
        .json({ message: "Address can only be changed before payment" });
    }

    return res.status(200).json({ message: "Delivery address updated", order });
  } catch (error) {
    console.error("Set address error:", error);
    return res.status(500).json({ message: "Internal server error" });
  }
};

// POST /orders/:id/cancel (pending ya paid)
const cancelOrder = async (req, res) => {
  try {
    const existing = await Order.findOne({
      _id: req.params.id,
      user: req.user.id,
    });

    if (!existing) {
      return res.status(404).json({ message: "Order not found" });
    }
    if (!CANCELLABLE.includes(existing.status)) {
      return res
        .status(409)
        .json({ message: "Only pending or paid orders can be cancelled" });
    }

    const wasPaid = existing.status === "paid";

    // status atomic badlo, taaki do parallel cancel me stock/refund do baar na ho
    let order = await Order.findOneAndUpdate(
      { _id: req.params.id, user: req.user.id, status: existing.status },
      {
        $set: {
          status: "cancelled",
          cancelledAt: new Date(),
          ...(wasPaid ? { "payment.status": "refund_pending" } : {}),
        },
        $push: {
          timeline: entry(
            "cancelled",
            wasPaid
              ? "Cancelled by buyer, refund initiated"
              : "Cancelled by buyer",
          ),
        },
      },
      { returnDocument: "after" },
    );

    if (!order) {
      return res
        .status(409)
        .json({ message: "Only pending or paid orders can be cancelled" });
    }

    // refund path
    let refundPending = false;
    if (wasPaid) {
      try {
        await paymentService.refund(order._id.toString());
        order = await Order.findByIdAndUpdate(
          order._id,
          {
            $set: {
              "payment.status": "refunded",
              "payment.refundedAt": new Date(),
            },
            $push: { timeline: entry("refunded", "Refund processed") },
          },
          { returnDocument: "after" },
        );
      } catch (err) {
        refundPending = true;
        console.error("Refund failed for order", order._id, err.message);
      }
    }

    // stock wapas
    try {
      await productService.releaseStock(
        toStockLines(order.items),
        order._id.toString(),
      );
      order.stockReleased = true;
      await order.save();
    } catch (err) {
      console.error("Stock release failed for order", order._id, err.message);
    }

    publish("order.cancelled", {
      orderId: order._id.toString(),
      user: order.user.toString(),
      refunded: wasPaid && !refundPending,
    });

    return res.status(200).json({
      message: refundPending
        ? "Order cancelled. Refund will be processed shortly"
        : "Order cancelled",
      order,
    });
  } catch (error) {
    console.error("Cancel order error:", error);
    return res.status(500).json({ message: "Internal server error" });
  }
};

// INTERNAL: Payment service ke liye order ka summary
const getOrderInternal = async (req, res) => {
  try {
    const order = await Order.findById(req.params.id);

    if (!order) {
      return res.status(404).json({ message: "Order not found" });
    }

    return res.status(200).json({
      order: {
        _id: order._id,
        user: order.user,
        status: order.status,
        currency: order.currency,
        pricing: order.pricing,
        hasAddress: Boolean(order.shippingAddress),
        payment: order.payment,
      },
    });
  } catch (error) {
    console.error("Get order (internal) error:", error);
    return res.status(500).json({ message: "Internal server error" });
  }
};

// INTERNAL: payment verify hone ke baad Payment service yahi call karti hai
const markPaidInternal = async (req, res) => {
  try {
    const { paymentId, razorpayOrderId, amount } = req.body;

    const order = await Order.findOneAndUpdate(
      { _id: req.params.id, status: "pending" },
      {
        $set: {
          status: "paid",
          "payment.status": "paid",
          "payment.paymentId": paymentId,
          "payment.razorpayOrderId": razorpayOrderId,
          "payment.amount": amount,
          "payment.paidAt": new Date(),
        },
        $push: { timeline: entry("paid", "Payment received") },
      },
      { returnDocument: "after" },
    );

    if (order) {
      publish("order.paid", {
        orderId: order._id.toString(),
        user: order.user.toString(),
        paymentId,
        amount: amount ?? order.pricing.total,
      });
      return res.status(200).json({ message: "Order marked as paid", order });
    }

    const existing = await Order.findById(req.params.id);

    if (!existing) {
      return res.status(404).json({ message: "Order not found" });
    }

    // Payment service retry kare to bhi safe (idempotent)
    if (
      existing.status === "paid" &&
      existing.payment.paymentId === paymentId
    ) {
      return res
        .status(200)
        .json({ message: "Payment already recorded", order: existing });
    }

    return res.status(409).json({
      message: "Order cannot be marked as paid",
      status: existing.status,
    });
  } catch (error) {
    console.error("Mark paid error:", error);
    return res.status(500).json({ message: "Internal server error" });
  }
};

module.exports = {
  createOrder,
  getMyOrders,
  getOrder,
  getSellerOrders,
  setAddress,
  cancelOrder,
  getOrderInternal,
  markPaidInternal,
};
