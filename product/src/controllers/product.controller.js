const crypto = require("crypto");
const mongoose = require("mongoose");
const productModel = require("../models/product.model");
const { publish } = require("../events/events");
const cache = require("../utils/cache");
const { uploadImage, deleteImages } = require("../services/imagekit.service");

const LOW_STOCK_LIMIT = 5;

const productKey = (id) => `product:${id}`;
const sellerKey = (id) => `seller:products:${id}`;
const newSku = () =>
  `SKU-${crypto.randomBytes(4).toString("hex").toUpperCase()}`;

const SORTS = {
  newest: { createdAt: -1, _id: -1 },
  price_asc: { "price.amount": 1, _id: 1 },
  price_desc: { "price.amount": -1, _id: 1 },
};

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
  const reservedItems = [];

  try {
    const { lines } = req.body;

    if (!Array.isArray(lines) || lines.length === 0) {
      return res.status(400).json({
        message: "Order lines are required",
      });
    }

    for (const line of lines) {
      const { productId, variantSku, quantity } = line;

      if (
        !mongoose.isValidObjectId(productId) ||
        typeof variantSku !== "string" ||
        !variantSku.trim() ||
        !Number.isInteger(quantity) ||
        quantity < 1
      ) {
        throw Object.assign(new Error("Invalid order line"), {
          statusCode: 400,
        });
      }

      // Atomically reserve stock to prevent overselling
      const product = await productModel.findOneAndUpdate(
        {
          _id: productId,
          status: "active",
          variants: {
            $elemMatch: {
              sku: variantSku,
              stock: { $gte: quantity },
            },
          },
        },
        {
          $inc: { "variants.$.stock": -quantity },
        },
        { returnDocument: "after" },
      );

      if (!product) {
        const existingProduct = await productModel.findById(productId);

        if (!existingProduct || existingProduct.status !== "active") {
          throw Object.assign(new Error("Product not available"), {
            statusCode: 404,
          });
        }

        const variant = existingProduct.variants.find(
          (v) => v.sku === variantSku,
        );

        if (!variant) {
          throw Object.assign(new Error("Product variant not found"), {
            statusCode: 404,
          });
        }

        throw Object.assign(new Error("Insufficient stock"), {
          statusCode: 409,
        });
      }

      const variant = product.variants.find(
        (v) => v.sku === variantSku,
      );

      reservedItems.push({
        productId: product._id.toString(),
        variantSku: variant.sku,
        variantTitle: variant.title,
        title: product.title,
        image: product.images?.[0] || null,
        quantity,
        price: product.price,
        seller: product.seller.toString(),
      });

      // Invalidate product and seller cache
      await cache.del(
        productKey(product._id),
        sellerKey(product.seller),
      );
    }

    return res.status(200).json({
      message: "Stock reserved successfully",
      items: reservedItems,
    });
  } catch (err) {
    console.error("Error in reserveStock:", err);

    // If any line fails, release previously reserved stock
    for (const item of reservedItems) {
      try {
        await productModel.findOneAndUpdate(
          {
            _id: item.productId,
            "variants.sku": item.variantSku,
          },
          {
            $inc: {
              "variants.$.stock": item.quantity,
            },
          },
          { returnDocument: "after" },
        );
      } catch (rollbackError) {
        console.error("Stock rollback failed:", rollbackError);
      }
    }

    const statusCode = err.statusCode || 500;

    return res.status(statusCode).json({
      message:
        statusCode === 500
          ? "Internal server error"
          : err.message,
    });
  }
};


// Release stock for cancelled/failed orders
const releaseStock = async (req, res) => {
  try {
    const { lines } = req.body;

    if (!Array.isArray(lines) || lines.length === 0) {
      return res.status(400).json({
        message: "Order lines are required",
      });
    }

    for (const line of lines) {
      const { productId, variantSku, quantity } = line;

      if (
        !mongoose.isValidObjectId(productId) ||
        typeof variantSku !== "string" ||
        !variantSku.trim() ||
        !Number.isInteger(quantity) ||
        quantity < 1
      ) {
        return res.status(400).json({
          message: "Invalid order line",
        });
      }

      const product = await productModel.findOneAndUpdate(
        {
          _id: productId,
          "variants.sku": variantSku,
        },
        {
          $inc: {
            "variants.$.stock": quantity,
          },
        },
        { returnDocument: "after" },
      );

      if (!product) {
        return res.status(404).json({
          message: "Product or variant not found",
          productId,
          variantSku,
        });
      }

      await cache.del(
        productKey(product._id),
        sellerKey(product.seller),
      );
    }

    return res.status(200).json({
      message: "Stock released successfully",
    });
  } catch (err) {
    console.error("Error in releaseStock:", err);

    return res.status(500).json({
      message: "Internal server error",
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
