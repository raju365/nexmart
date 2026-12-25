const productModel = require("../models/product.model");
const orderModel = require("../models/order.model");

// GET SELLER DASHBOARD METRICS
async function getMetrics(req, res) {
  try {
    const sellerId = req.user.id;

    // 1. Get seller's products
    const products = await productModel
      .find({
        seller: sellerId,
      })
      .select("_id title images variants");

    // 2. Get seller's eligible orders
    const orders = await orderModel
      .find({
        "items.seller": sellerId,
        status: {
          $in: ["paid", "shipped", "delivered"],
        },
      })
      .lean();

    let sales = 0;
    let revenue = 0;

    const productSales = {};

    // 3. Calculate seller-specific sales and revenue
    orders.forEach((order) => {
      order.items.forEach((item) => {
        if (item.seller.toString() !== sellerId.toString()) return;

        const productId = item.productId.toString();

        sales += item.quantity;
        revenue += item.price.amount * item.quantity;

        productSales[productId] =
          (productSales[productId] || 0) + item.quantity;
      });
    });

    // 4. Top 5 selling products
    const topProducts = Object.entries(productSales)
      .sort((a, b) => b[1] - a[1])
      .slice(0, 5)
      .map(([productId, quantity]) => {
        const product = products.find((p) => p._id.toString() === productId);

        return {
          productId,
          title: product?.title || "Product unavailable",
          quantitySold: quantity,
          image:
            product?.images?.[0]?.thumbnailUrl ||
            product?.images?.[0]?.url ||
            null,
        };
      });

    return res.status(200).json({
      message: "Dashboard metrics fetched successfully",
      metrics: {
        totalProducts: products.length,
        totalOrders: orders.length,
        sales,
        revenue: Number(revenue.toFixed(2)),
        topProducts,
      },
    });
  } catch (err) {
    console.error("Error fetching metrics:", err);

    return res.status(500).json({
      message: "Internal server error",
    });
  }
}

// GET SELLER ORDERS
async function getOrders(req, res) {
  try {
    const sellerId = req.user.id;

    // 1. Pagination
    const page = Math.max(1, Number(req.query.page) || 1);
    const limit = Math.min(50, Math.max(1, Number(req.query.limit) || 10));

    const skip = (page - 1) * limit;

    // 2. Seller-specific filter
    const filter = {
      "items.seller": sellerId,
    };

    // 3. Optional status filter
    if (req.query.status) {
      filter.status = req.query.status.toLowerCase();
    }

    // 4. Fetch orders
    const [orders, totalOrders] = await Promise.all([
      orderModel
        .find(filter)
        .sort({ createdAt: -1 })
        .skip(skip)
        .limit(limit)
        .lean(),

      orderModel.countDocuments(filter),
    ]);

    // 5. Return only seller's items
    const sellerOrders = orders.map((order) => {
      const sellerItems = order.items.filter(
        (item) => item.seller.toString() === sellerId.toString(),
      );

      return {
        ...order,
        items: sellerItems,
        sellerItemCount: sellerItems.reduce(
          (total, item) => total + item.quantity,
          0,
        ),
      };
    });

    return res.status(200).json({
      message: "Seller orders fetched successfully",
      orders: sellerOrders,
      pagination: {
        totalOrders,
        currentPage: page,
        limit,
        totalPages: Math.ceil(totalOrders / limit),
      },
    });
  } catch (err) {
    console.error("Error fetching seller orders:", err);

    return res.status(500).json({
      message: "Internal server error",
    });
  }
}

// GET SELLER PRODUCTS
async function getProducts(req, res) {
  try {
    const sellerId = req.user.id;

    const page = Math.max(1, Number(req.query.page) || 1);
    const limit = Math.min(50, Math.max(1, Number(req.query.limit) || 10));

    const skip = (page - 1) * limit;

    const filter = {
      seller: sellerId,
    };

    if (req.query.status) {
      filter.status = req.query.status.toLowerCase();
    }

    const [products, totalProducts] = await Promise.all([
      productModel
        .find(filter)
        .sort({ createdAt: -1 })
        .skip(skip)
        .limit(limit)
        .lean(),

      productModel.countDocuments(filter),
    ]);

    const formattedProducts = products.map((product) => {
      const totalStock = (product.variants || []).reduce(
        (total, variant) => total + (variant.stock || 0),
        0,
      );

      let stockStatus = "in_stock";

      if (totalStock <= 0) {
        stockStatus = "out_of_stock";
      } else if (totalStock <= 5) {
        stockStatus = "low_stock";
      }

      return {
        ...product,
        totalStock,
        stockStatus,
      };
    });

    return res.status(200).json({
      message: "Seller products fetched successfully",
      products: formattedProducts,
      pagination: {
        totalProducts,
        currentPage: page,
        limit,
        totalPages: Math.ceil(totalProducts / limit),
      },
    });
  } catch (err) {
    console.error("Error fetching seller products:", err);

    return res.status(500).json({
      message: "Internal server error",
    });
  }
}

module.exports = {
  getMetrics,
  getOrders,
  getProducts,
};
