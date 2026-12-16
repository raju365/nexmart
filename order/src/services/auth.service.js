const axios = require("axios");

const client = axios.create({
  baseURL: process.env.AUTH_SERVICE_URL,
  timeout: 10000,
});

const getAddresses = async (token) => {
  try {
    const response = await client.get("/api/auth/users/me/addresses", {
      headers: {
        Authorization: `Bearer ${token}`,
      },
    });

    return response.data.addresses;
  } catch (error) {
    console.error("AUTH SERVICE DEBUG:", {
      message: error.message,
      code: error.code,
      status: error.response?.status,
      data: error.response?.data,
      url: error.config?.url,
      baseURL: error.config?.baseURL,
    });

    throw error;
  }
};

module.exports = { getAddresses };
