const axios = require("axios");

const client = axios.create({
  baseURL: process.env.CART_SERVICE_URL,
  timeout: 10000,
});

const getCart = async (token) => {
  const response = await client.get("/api/cart", {
    headers: {
      Authorization: `Bearer ${token}`,
    },
  });

  return response.data;
};

const clearCart = async (token) => {
  const response = await client.delete("/api/cart", {
    headers: {
      Authorization: `Bearer ${token}`,
    },
  });

  return response.data;
};

module.exports = {
  getCart,
  clearCart,
};