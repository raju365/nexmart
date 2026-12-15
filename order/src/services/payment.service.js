const axios = require("axios");

const client = axios.create({
  baseURL: process.env.PAYMENT_SERVICE_URL,
  timeout: 10000,
});

// paid order cancel hone par full refund
const refund = async (orderId) => {
  const response = await client.post(
    "/api/payments/internal/refund",
    { orderId },
    { headers: { "x-internal-key": process.env.INTERNAL_API_KEY } },
  );
  return response.data;
};

module.exports = { refund };