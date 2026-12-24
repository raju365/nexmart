const mongoose = require("mongoose");

const orderItemSchema = new mongoose.Schema(
  {
    productId: {
      type: mongoose.Schema.Types.ObjectId,
      required: true,
    },
    variantSku: { type: String, required: true },
    variantTitle: { type: String },
    title: { type: String, required: true },
    image: { type: String, default: null },
    quantity: { type: Number, required: true, min: 1 },
    price: {
      amount: { type: Number, required: true, min: 0 },
      currency: { type: String, required: true },
    },
    lineTotal: { type: Number, required: true, min: 0 },
    seller: {
      type: mongoose.Schema.Types.ObjectId,
      required: true,
    },
  },
  { _id: false },
);

// address ka snapshot: baad me address badle ya delete ho to order na badle
const addressSnapshotSchema = new mongoose.Schema(
  {
    name: { type: String, required: true },
    phone: { type: String, required: true },
    line1: { type: String, required: true },
    line2: { type: String, default: "" },
    city: { type: String, required: true },
    state: { type: String, required: true },
    pincode: { type: String, required: true },
  },
  { _id: false },
);

const timelineSchema = new mongoose.Schema(
  {
    status: { type: String, required: true },
    note: { type: String, default: "" },
    at: { type: Date, default: Date.now },
  },
  { _id: false },
);

const orderSchema = new mongoose.Schema(
  {
    user: {
      type: mongoose.Schema.Types.ObjectId,
      required: true,
      index: true,
    },
    items: {
      type: [orderItemSchema],
      validate: {
        validator: (items) => items.length > 0,
        message: "An order needs at least one item",
      },
    },
    // address order ke baad bhi attach ho sakta hai (payment se pehle)
    shippingAddress: { type: addressSnapshotSchema },
    currency: { type: String, required: true },
    pricing: {
      subtotal: { type: Number, required: true, min: 0 },
      shipping: { type: Number, required: true, min: 0 },
      tax: { type: Number, required: true, min: 0 },
      total: { type: Number, required: true, min: 0 },
    },
    status: {
      type: String,
      enum: ["pending", "paid", "shipped", "delivered", "cancelled"],
      default: "pending",
    },
    payment: {
      status: {
        type: String,
        enum: ["unpaid", "paid", "refund_pending", "refunded"],
        default: "unpaid",
      },
      razorpayOrderId: { type: String },
      paymentId: { type: String },
      amount: { type: Number },
      paidAt: { type: Date },
      refundedAt: { type: Date },
    },
    timeline: { type: [timelineSchema], default: [] },
    cancelledAt: { type: Date },
    // cancel ke baad stock wapas gaya ya nahi (fail ho to baad me reconcile)
    stockReleased: { type: Boolean, default: false },
  },
  { timestamps: true },
);

orderSchema.index({ user: 1, createdAt: -1 });
orderSchema.index({ "items.seller": 1, createdAt: -1 });

module.exports = mongoose.model("Order", orderSchema);