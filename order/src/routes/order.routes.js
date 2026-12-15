const express = require("express");
const router = express.Router();

const controller = require("../controllers/order.controller");
const createAuthMiddleware = require("../middlewares/auth.middleware");
const internalOnly = require("../middlewares/internal.middleware");
const {
  validateCreateOrder,
  validateSetAddress,
  validateOrderId,
  validateListQuery,
  validateSellerQuery,
  validateMarkPaid,
} = require("../validators/order.validator");

const userOnly = createAuthMiddleware(["user"]);
const sellerOnly = createAuthMiddleware(["seller"]);

// sirf services ke liye (x-internal-key header)
router.get("/internal/:id", internalOnly, validateOrderId, controller.getOrderInternal);
router.post(
  "/internal/:id/paid",
  internalOnly,
  validateMarkPaid,
  controller.markPaidInternal,
);

router.post("/", userOnly, validateCreateOrder, controller.createOrder);
router.get("/me", userOnly, validateListQuery, controller.getMyOrders);
router.get("/seller", sellerOnly, validateSellerQuery, controller.getSellerOrders);
router.get("/:id", userOnly, validateOrderId, controller.getOrder);
router.post("/:id/cancel", userOnly, validateOrderId, controller.cancelOrder);
router.post("/:id/address", userOnly, validateSetAddress, controller.setAddress);

module.exports = router;