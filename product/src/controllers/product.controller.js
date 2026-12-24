const crypto = require("crypto");
const mongoose = require("mongoose");
const productModel = require("../models/product.model");
const { publish } = require("../events/events");
const cache = require("../utils/cache");
const { uploadImage, deleteImages } = require("../services/imagekit.service");
const { publishToQueue } = require("../broker/broker");

const LOW_STOCK_LIMIT = 5;
const OBJECT_ID = /^[a-f\d]{24}$/i;

const productKey = (id) => `product:${id}`;
const sellerKey = (id) => `seller:products:${id}`;
const newSku = () =>
  `SKU-${crypto.randomBytes(4).toString("hex").toUpperCase()}`;

const SORTS = {
  newest: { createdAt: -1, _id: -1 },
  price_asc: { "price.amount": 1, _id: 1 },
  price_desc: { "price.amount": -1, _id: 1 },
};

const httpError = (statusCode, message, extra = {}) =>
  Object.assign(new Error(message), { statusCode, extra });

// Order service { items } bhejti hai; purane tests { lines } bhejte hain, dono chalenge
const parseLines = (body) => {
  const raw = body?.items ?? body?.lines;

  if (!Array.isArray(raw) || raw.length === 0) {
    throw httpError(400, "Order lines are required");
  }

  return raw.map((line) => {
    const { productId, variantSku, quantity } = line ?? {};

    if (
      !OBJECT_ID.test(String(productId)) ||
      typeof variantSku !== "string" ||
      !variantSku.trim() ||
      !Number.isInteger(quantity) ||
      quantity < 1
    ) {
      throw httpError(400, "Invalid order line");
    }

    return { productId: String(productId), variantSku, quantity };
  });
};

const invalidateCaches = async (products) => {
  if (products.length === 0) return;
  await cache.del(
    ...products.flatMap((p) => [productKey(p._id), sellerKey(p.seller)]),
  );
};

const restoreStock = (lines) =>
  Promise.all(
    lines.map(({ productId, variantSku, quantity }) =>
      productModel.updateOne(
        { _id: productId, "variants.sku": variantSku },
        { $inc: { "variants.$.stock": quantity } },
      ),
    ),
  );

const createProduct = async (req, res) => {
  let uploadedImages = [];

  try {
    const { title, description, category, stock, variants } = req.body;

    // Handle nested price fields from Postman form-data
    const price = {
      amount: req.body.price?.amount ?? req.body["price.amount"],
      currency: req.body.price?.currency ?? req.body["price.currency"] ?? "INR",
    };

    if (price.amount === undefined || price.amount === "") {
      return res.status(400).json({
        message: "Price amount is required",
      });
    }

    // 1. images ImageKit pe upload (validation pass ho chuki hai)
    const files = req.files || [];
    const results = await Promise.allSettled(
      files.map((file) => uploadImage(file)),
    );
    uploadedImages = results
      .filter((r) => r.status === "fulfilled")
      .map((r) => r.value);

    if (uploadedImages.length !== files.length) {
      await deleteImages(uploadedImages.map((img) => img.id));
      return res
        .status(502)
        .json({ message: "Image upload failed. Please try again." });
    }

    // 2. variants na aaye to base variant seed karo
    const variantList = variants?.length
      ? variants.map((v) => ({
          sku: v.sku,
          title: v.title,
          stock: v.stock !== undefined ? Number(v.stock) : undefined,
        }))
      : [{ sku: newSku(), title: "Default", stock: Number(stock) || 0 }];

    // 3. product save
    const product = await productModel.create({
      title,
      description,
      category,
      price: {
        amount: Number(price.amount),
        currency: price.currency,
      },
      images: uploadedImages,
      variants: variantList,
      seller: req.user.id,
      sellerName: req.user.username,
    });

    await cache.del(sellerKey(req.user.id));
    publish("product.created", {
      productId: product._id.toString(),
      seller: req.user.id,
      title: product.title,
    });

    await publishToQueue("PRODUCT_SELLER_DASHBOARD.PRODUCT_CREATED", product);
    await publishToQueue("PRODUCT_NOTIFICATION.PRODUCT_CREATED", {
      email: req.user.email,
      productId: product._id,
      sellerId: seller,
    });
    return res
      .status(201)
      .json({ message: "Product created successfully", product });
  } catch (err) {
    console.error("Error in createProduct:", err);
    // DB fail hua to ImageKit me orphan images na bachen
    if (uploadedImages.length) {
      await deleteImages(uploadedImages.map((img) => img.id));
    }
    return res.status(500).json({ message: "Internal server error" });
  }
};

const listProducts = async (req, res) => {
  try {
    const page = Number(req.query.page) || 1;
    const limit = Number(req.query.limit) || 10;
    const { q, category, minPrice, maxPrice } = req.query;

    const filter = { status: "active" };

    if (q) filter.$text = { $search: String(q) };
    if (category) filter.category = String(category).trim().toLowerCase();
    if (minPrice !== undefined || maxPrice !== undefined) {
      filter["price.amount"] = {};
      if (minPrice !== undefined)
        filter["price.amount"].$gte = Number(minPrice);
      if (maxPrice !== undefined)
        filter["price.amount"].$lte = Number(maxPrice);
    }

    const sort = SORTS[req.query.sort] || SORTS.newest;

    const [products, total] = await Promise.all([
      productModel
        .find(filter)
        .sort(sort)
        .skip((page - 1) * limit)
        .limit(limit),
      productModel.countDocuments(filter),
    ]);

    return res.status(200).json({
      products,
      page,
      limit,
      total,
      totalPages: Math.ceil(total / limit),
    });
  } catch (err) {
    console.error("Error in listProducts:", err);
    return res.status(500).json({ message: "Internal server error" });
  }
};

const getProduct = async (req, res) => {
  try {
    const key = productKey(req.params.id);

    const cached = await cache.get(key);
    if (cached) return res.status(200).json({ product: cached });

    const product = await productModel.findOne({
      _id: req.params.id,
      status: "active",
    });
    if (!product) {
      return res.status(404).json({ message: "Product not found" });
    }

    await cache.set(key, product.toJSON(), 60);

    return res.status(200).json({ product });
  } catch (err) {
    console.error("Error in getProduct:", err);
    return res.status(500).json({ message: "Internal server error" });
  }
};

const listSellerProducts = async (req, res) => {
  try {
    const key = sellerKey(req.user.id);

    const cached = await cache.get(key);
    if (cached) return res.status(200).json({ products: cached });

    const products = await productModel.aggregate([
      { $match: { seller: new mongoose.Types.ObjectId(req.user.id) } },
      { $addFields: { totalStock: { $sum: "$variants.stock" } } },
      {
        $addFields: {
          stockStatus: {
            $switch: {
              branches: [
                { case: { $lte: ["$totalStock", 0] }, then: "out_of_stock" },
                {
                  case: { $lte: ["$totalStock", LOW_STOCK_LIMIT] },
                  then: "low_stock",
                },
              ],
              default: "in_stock",
            },
          },
        },
      },
      { $sort: { createdAt: -1, _id: -1 } },
    ]);

    await cache.set(key, products, 60);

    return res.status(200).json({ products });
  } catch (err) {
    console.error("Error in listSellerProducts:", err);
    return res.status(500).json({ message: "Internal server error" });
  }
};

const updateProduct = async (req, res) => {
  try {
    const product = await productModel.findOne({
      _id: req.params.id,
      status: "active",
    });
    if (!product) {
      return res.status(404).json({ message: "Product not found" });
    }
    if (product.seller.toString() !== req.user.id) {
      return res.status(403).json({ message: "Forbidden" });
    }

    // sirf allowed fields; seller aur status yahan se change nahi honge
    const changed = [];
    ["title", "description", "category", "images", "variants"].forEach(
      (field) => {
        if (req.body[field] !== undefined) {
          product[field] = req.body[field];
          changed.push(field);
        }
      },
    );

    if (req.body.price?.amount !== undefined) {
      product.price.amount = req.body.price.amount;
      changed.push("price");
    }
    if (req.body.price?.currency !== undefined) {
      product.price.currency = req.body.price.currency;
      if (!changed.includes("price")) changed.push("price");
    }

    await product.save();

    await cache.del(productKey(product._id), sellerKey(req.user.id));
    publish("product.updated", {
      productId: product._id.toString(),
      seller: req.user.id,
      fields: changed,
    });

    return res
      .status(200)
      .json({ message: "Product updated successfully", product });
  } catch (err) {
    console.error("Error in updateProduct:", err);
    return res.status(500).json({ message: "Internal server error" });
  }
};

const deleteProduct = async (req, res) => {
  try {
    const product = await productModel.findOne({
      _id: req.params.id,
      status: "active",
    });
    if (!product) {
      return res.status(404).json({ message: "Product not found" });
    }
    if (product.seller.toString() !== req.user.id) {
      return res.status(403).json({ message: "Forbidden" });
    }

    // soft delete: order history safe rahegi
    product.status = "archived";
    await product.save();

    await cache.del(productKey(product._id), sellerKey(req.user.id));
    publish("product.deleted", {
      productId: product._id.toString(),
      seller: req.user.id,
    });

    return res.status(200).json({ message: "Product deleted successfully" });
  } catch (err) {
    console.error("Error in deleteProduct:", err);
    return res.status(500).json({ message: "Internal server error" });
  }
};

// Reserve stock for Order Service
const reserveStock = async (req, res) => {
  const reservedLines = [];
  const touched = [];

  try {
    const lines = parseLines(req.body);
    const items = [];

    for (const line of lines) {
      const { productId, variantSku, quantity } = line;

      // Atomically reserve stock to prevent overselling
      const product = await productModel.findOneAndUpdate(
        {
          _id: productId,
          status: "active",
          variants: {
            $elemMatch: { sku: variantSku, stock: { $gte: quantity } },
          },
        },
        { $inc: { "variants.$.stock": -quantity } },
        { returnDocument: "after" },
      );

      if (!product) {
        const existing = await productModel.findById(productId);

        if (!existing || existing.status !== "active") {
          throw httpError(404, "Product not available", { productId });
        }

        const existingVariant = existing.variants.find(
          (v) => v.sku === variantSku,
        );

        if (!existingVariant) {
          throw httpError(404, "Product variant not found", {
            productId,
            variantSku,
          });
        }

        throw httpError(409, "Insufficient stock", {
          productId,
          variantSku,
          available: existingVariant.stock,
        });
      }

      reservedLines.push(line);
      touched.push(product);

      const variant = product.variants.find((v) => v.sku === variantSku);

      items.push({
        productId: product._id.toString(),
        variantSku: variant.sku,
        variantTitle: variant.title,
        title: product.title,
        // Order model me image ek URL string hai, object nahi
        image:
          product.images?.[0]?.thumbnailUrl || product.images?.[0]?.url || null,
        quantity,
        price: {
          amount: product.price.amount,
          currency: product.price.currency,
        },
        seller: product.seller.toString(),
      });
    }

    await invalidateCaches(touched);

    return res.status(200).json({
      message: "Stock reserved successfully",
      items,
    });
  } catch (err) {
    // 400/404/409 client ki galti hai, sirf asli errors log karo
    if (!err.statusCode || err.statusCode >= 500) {
      console.error("Error in reserveStock:", err);
    }

    // koi line fail hui to pehle reserve ki hui lines wapas
    try {
      await restoreStock(reservedLines);
      await invalidateCaches(touched);
    } catch (rollbackError) {
      console.error("Stock rollback failed:", rollbackError);
    }

    const statusCode = err.statusCode || 500;

    return res.status(statusCode).json({
      message: statusCode === 500 ? "Internal server error" : err.message,
      ...(err.extra || {}),
    });
  }
};

// Release stock for cancelled/failed orders
// Release stock for cancelled/failed orders
const releaseStock = async (req, res) => {
  try {
    const lines = parseLines(req.body);
    const { referenceId } = req.body;

    if (typeof referenceId !== "string" || !referenceId.trim()) {
      return res.status(400).json({
        message: "Valid referenceId is required",
      });
    }

    // Step 1: Aggregate duplicate product/variant lines
    const aggregatedLines = new Map();

    for (const line of lines) {
      const { productId, variantSku, quantity } = line;
      const key = `${productId}:${variantSku}`;

      const existing = aggregatedLines.get(key);

      if (existing) {
        existing.quantity += quantity;
      } else {
        aggregatedLines.set(key, {
          productId,
          variantSku,
          quantity,
        });
      }
    }

    const preparedLines = [];
    let duplicateCount = 0;

    // Step 2: Validate ALL products and variants first.
    // No stock will be updated in this phase.
    for (const line of aggregatedLines.values()) {
      const { productId, variantSku } = line;

      const product = await productModel.findOne({
        _id: productId,
        "variants.sku": variantSku,
      });

      if (!product) {
        return res.status(404).json({
          message: "Product or variant not found",
          productId,
          variantSku,
        });
      }

      const variant = product.variants.find((item) => item.sku === variantSku);

      if (variant.releasedReferences.includes(referenceId)) {
        duplicateCount++;
        continue;
      }

      preparedLines.push(line);
    }

    // Step 3: All lines validated.
    // Now release stock with atomic updates.
    const touched = [];
    let releasedCount = 0;

    for (const line of preparedLines) {
      const { productId, variantSku, quantity } = line;

      const product = await productModel.findOneAndUpdate(
        {
          _id: productId,
          variants: {
            $elemMatch: {
              sku: variantSku,
              releasedReferences: {
                $ne: referenceId,
              },
            },
          },
        },
        {
          $inc: {
            "variants.$.stock": quantity,
          },
          $addToSet: {
            "variants.$.releasedReferences": referenceId,
          },
        },
        {
          returnDocument: "after",
        },
      );

      if (!product) {
        // Another request may have released this reference meanwhile.
        const latest = await productModel.findOne({
          _id: productId,
          "variants.sku": variantSku,
        });

        if (!latest) {
          return res.status(404).json({
            message: "Product or variant not found",
            productId,
            variantSku,
          });
        }

        const latestVariant = latest.variants.find(
          (item) => item.sku === variantSku,
        );

        if (latestVariant.releasedReferences.includes(referenceId)) {
          duplicateCount++;
          continue;
        }

        throw new Error("Stock release could not be completed");
      }

      releasedCount++;
      touched.push(product);
    }

    // Step 4: Invalidate cache after successful updates.
    await invalidateCaches(touched);

    return res.status(200).json({
      message: "Stock released successfully",
      releasedCount,
      duplicateCount,
    });
  } catch (err) {
    if (!err.statusCode || err.statusCode >= 500) {
      console.error("Error in releaseStock:", err);
    }

    return res.status(err.statusCode || 500).json({
      message:
        err.statusCode && err.statusCode < 500
          ? err.message
          : "Internal server error",
      ...(err.extra || {}),
    });
  }
};

module.exports = {
  createProduct,
  listProducts,
  getProduct,
  listSellerProducts,
  updateProduct,
  deleteProduct,
  reserveStock,
  releaseStock,
};
