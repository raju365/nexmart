const mongoose = require("mongoose");

const variantSchema = new mongoose.Schema({
  sku: { type: String, required: true, trim: true },
  title: { type: String, trim: true, default: "Default" },
  stock: { type: Number, min: 0, default: 0 },

  // Stock release idempotency references
  releasedReferences: {
    type: [String],
    default: [],
  },
});

const productSchema = new mongoose.Schema(
  {
    title: {
      type: String,
      required: true,
      trim: true,
    },
    description: {
      type: String,
      trim: true,
    },
    category: {
      type: String,
      trim: true,
      lowercase: true,
      default: "uncategorized",
      index: true,
    },
    price: {
      amount: {
        type: Number,
        required: true,
        min: 0,
      },
      currency: {
        type: String,
        enum: ["USD", "INR"],
        default: "INR",
      },
    },
    variants: { type: [variantSchema], default: [] },
    status: {
      type: String,
      enum: ["active", "archived"],
      default: "active",
      index: true,
    },
    seller: {
      type: mongoose.Schema.Types.ObjectId,
      required: true,
      index: true,
    },
    sellerName: {
      type: String,
      trim: true,
    },
    images: [
      {
        url: String,
        thumbnailUrl: String,
        id: String,
      },
    ],
  },
  { timestamps: true },
);

productSchema.index({ title: "text", description: "text" });
productSchema.index({ "variants.sku": 1 });

module.exports = mongoose.model("Product", productSchema);