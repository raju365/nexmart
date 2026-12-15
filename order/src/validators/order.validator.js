const { body, param, query, validationResult } = require("express-validator");

const STATUSES = ["pending", "paid", "shipped", "delivered", "cancelled"];

const handleValidation = (req, res, next) => {
  const errors = validationResult(req);
  if (!errors.isEmpty()) {
    return res.status(400).json({ errors: errors.array() });
  }
  next();
};

const validateCreateOrder = [
  body("addressId")
    .optional()
    .isMongoId()
    .withMessage("addressId must be a valid id"),
  handleValidation,
];

const validateSetAddress = [
  param("id").isMongoId().withMessage("Invalid order id"),
  body("addressId").isMongoId().withMessage("A valid addressId is required"),
  handleValidation,
];

const validateOrderId = [
  param("id").isMongoId().withMessage("Invalid order id"),
  handleValidation,
];

const pagination = [
  query("page").optional().isInt({ min: 1 }).withMessage("Invalid page"),
  query("limit")
    .optional()
    .isInt({ min: 1, max: 50 })
    .withMessage("Limit must be between 1 and 50"),
  query("status").optional().isIn(STATUSES).withMessage("Invalid status"),
];

const validateListQuery = [...pagination, handleValidation];

const validateSellerQuery = [
  ...pagination,
  query("from").optional().isISO8601().withMessage("from must be a date"),
  query("to").optional().isISO8601().withMessage("to must be a date"),
  handleValidation,
];

const validateMarkPaid = [
  param("id").isMongoId().withMessage("Invalid order id"),
  body("paymentId").isString().trim().notEmpty().withMessage("paymentId is required"),
  body("razorpayOrderId")
    .isString()
    .trim()
    .notEmpty()
    .withMessage("razorpayOrderId is required"),
  body("amount").optional().isFloat({ min: 0 }),
  handleValidation,
];

module.exports = {
  validateCreateOrder,
  validateSetAddress,
  validateOrderId,
  validateListQuery,
  validateSellerQuery,
  validateMarkPaid,
};