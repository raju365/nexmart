const axios = require("axios");

const client = axios.create({
  baseURL: process.env.PRODUCT_SERVICE_URL,
  timeout: 10000,
});

// Reserve product stock
const reserveStock = async (lines) => {
  const response = await client.post(
    "/api/products/internal/reserve-stock",
    { lines },
    {
      headers: {
        "x-internal-key": process.env.INTERNAL_API_KEY,
      },
    },
  );

  return response.data.items;
};

// Release product stock
const releaseStock = async (lines, referenceId) => {
  if (!referenceId) {
    throw new Error("referenceId is required to release stock");
  }

  const response = await client.post(
    "/api/products/internal/release-stock",
    { lines, referenceId },
    {
      headers: {
        "x-internal-key": process.env.INTERNAL_API_KEY,
      },
    },
  );

  return response.data;
};

module.exports = {
  reserveStock,
  releaseStock,
};