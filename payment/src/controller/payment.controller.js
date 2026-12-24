const axios = require("axios");
const Razorpay = require("razorpay");
const paymentModel = require("../models/payment.model");
const { publishToQueue } = require("../broker/broker.js");

const razorpay = new Razorpay({
  key_id: process.env.RAZORPAY_KEY_ID,
  key_secret: process.env.RAZORPAY_KEY_SECRET,
});

async function createPayment(req, res) {
  try {
    // Get authentication token
    const token =
      req.cookies?.token || req.headers?.authorization?.split(" ")[1];

    const { orderId } = req.params;

    // Validate orderId
    if (!orderId) {
      return res.status(400).json({
        message: "Order ID is required",
      });
    }

    // Validate token
    if (!token) {
      return res.status(401).json({
        message: "Authentication required",
      });
    }

    // Fetch order from Order Service
    const orderResponse = await axios.get(
      `${process.env.ORDER_SERVICE_URL}/api/orders/${orderId}`,
      {
        headers: {
          Authorization: `Bearer ${token}`,
        },
      },
    );

    const order = orderResponse.data.order;

    // Validate order ownership
    if (String(order.user) !== String(req.user.id)) {
      return res.status(403).json({
        message: "You cannot pay for this order",
      });
    }

    // Validate order status
    if (order.status !== "pending" || order.payment.status !== "unpaid") {
      return res.status(400).json({
        message: "Order is not eligible for payment",
      });
    }

    // Check existing payment
    const existingPayment = await paymentModel.findOne({
      order: orderId,
      status: { $in: ["PENDING", "COMPLETED"] },
    });

    if (existingPayment) {
      return res.status(409).json({
        message: "Payment already exists for this order",
        payment: existingPayment,
      });
    }

    // Get amount from Order Service
    const amount = order.pricing.total;

    if (!Number.isFinite(amount) || amount <= 0) {
      return res.status(400).json({
        message: "Invalid order amount",
      });
    }

    // Convert INR to paise
    const amountInPaise = Math.round(amount * 100);

    // Create Razorpay order
    const razorpayOrder = await razorpay.orders.create({
      amount: amountInPaise,
      currency: order.currency,
      receipt: `order_${orderId}`,
      notes: {
        orderId: orderId,
        userId: String(req.user.id),
      },
    });

    // Save payment in database
    const payment = await paymentModel.create({
      order: orderId,
      user: req.user.id,
      razorpayOrderId: razorpayOrder.id,
      price: {
        amount: amount,
        currency: order.currency,
      },
      status: "PENDING",
      gateway: "razorpay",
    });

    await publishToQueue("PAYMENT_SELLER_DASHBOARD.PAYMENT_CREATED", payment);
    await publishToQueue("PAYMENT_NOTIFICATION.PAYMENT_INITIATED", {
      email: req.user.email,
      orderId: razorpayOrderId,
      amount: price.amount / 100,
      currency: price.currency,
      username:req.user.username,
    });

    return res.status(201).json({
      message: "Payment created successfully",
      payment: {
        id: payment._id,
        order: payment.order,
        razorpayOrderId: payment.razorpayOrderId,
        amount: payment.price.amount,
        currency: payment.price.currency,
        status: payment.status,
      },

      razorpayOrder: {
        id: razorpayOrder.id,
        amount: razorpayOrder.amount,
        currency: razorpayOrder.currency,
      },
    });
  } catch (err) {
    console.error("Payment creation error:", err.response?.data || err.message);

    if (err.response) {
      return res.status(err.response.status).json({
        message: err.response.data?.message || "Order service error",
      });
    }

    return res.status(500).json({
      message: "Internal server error",
    });
  }
}
async function verifyPayment(req, res) {
  const { razorpay_order_id, razorpay_payment_id, signature } = req.body;
  const secret = process.env.RAZORPAY_KEY_SECRET;

  try {
    const {
      validatePaymentVerification,
    } = require("../../node_modules/razorpay/dist/utils/razorpay-utils.js");

    const isValid = validatePaymentVerification(
      {
        order_id: razorpay_order_id,
        payment_id: razorpay_payment_id,
      },
      signature,
      secret,
    );
    if (!isValid) {
      return res.status(400).json({
        message: "Invalid payment signature",
      });
    }
    const payment = await paymentModel.findOne({
      razorpayOrderId: razorpay_order_id,
      status: "PENDING",
    });

    if (!payment) {
      return res.status(404).json({
        message: "Payment not found",
      });
    }
    payment.paymentId = razorpay_payment_id;
    payment.signature = signature;
    payment.status = "COMPLETED";
    await payment.save();

    await publishToQueue("PAYMENT_NOTIFICATION.PAYMENT_COMPLETED", {
      email: req.user.email,
      orderId: payment.order,
      paymentId: payment.razorpay_payment_id,
      amount: payment.price.amount / 100,
      currency: payment.price.currency,
      fullName: req.user.fullName,
    });
    await publishToQueue("PAYMENT_SELLER_DASHBOARD.PAYMENT_UPDATE", payment);

    res.status(200).json({
      message: "Payment verified successfully",
      payment,
    });
  } catch (err) {
    console.error("Payment verification error:", err);
    await publishToQueue("PAYMENT_NOTIFICATION.PAYMENT_FAILED", {
      email: req.user.email,
      paymentId: razorpay_payment_id,
      orderId: razorpay_order_id,
      fullName: req.user.fullName,
    });
    return res.status(500).json({
      message: "Internal server error",
    });
  }
}

module.exports = { createPayment, verifyPayment };
