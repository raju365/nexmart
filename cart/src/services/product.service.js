
const axios = require("axios");

const productClient = axios.create({
  baseURL: process.env.PRODUCT_SERVICE_URL,
  timeout: 5000,
});

const getProductById = async (productId) => {
  const response = await productClient.get(
    `/api/products/${productId}`
  );

  return response.data.product;
};

module.exports = {
  getProductById,
};
