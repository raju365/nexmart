const axios = require("axios");

const client = axios.create({
  baseURL: process.env.AUTH_SERVICE_URL,
  timeout: 10000,
});

const getAddresses = async (token) => {
  const response = await client.get(
    "/api/auth/users/me/addresses",
    {
      headers: {
        Authorization: `Bearer ${token}`,
      },
    }
  );

  return response.data.addresses;
};

module.exports = { getAddresses };