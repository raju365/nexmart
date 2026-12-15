const request = require("supertest");
const mongoose = require("mongoose");
const { connect, disconnect } = require("./setup/db");

jest.mock("../src/db/redis", () => require("./setup/redisMock"));
jest.mock("../src/services/imagekit.service", () => ({
  uploadImage: jest.fn(),
  deleteImages: jest.fn(),
}));

process.env.JWT_SECRET = "test-secret-key";
process.env.INTERNAL_API_KEY = "test-internal-key";

const app = require("../src/app");
const productModel = require("../src/models/product.model");
const redis = require("../src/db/redis");

const RESERVE = "/api/products/internal/reserve-stock";
const RELEASE = "/api/products/internal/release-stock";
const newId = () => new mongoose.Types.ObjectId().toString();

const seed = (overrides = {}) =>
  productModel.create({
    title: "Wireless Mouse",
    category: "electronics",
    price: { amount: 799, currency: "INR" },
    images: [
      {
        url: "https://ik.imagekit.io/test/mouse.jpg",
        thumbnailUrl: "https://ik.imagekit.io/test/thumb/mouse.jpg",
        id: "img_1",
      },
    ],
    seller: newId(),
    sellerName: "seller-user",
    variants: [{ sku: "MOUSE-BLK", title: "Black", stock: 10 }],
    ...overrides,
  });

const stockOf = async (product, sku = "MOUSE-BLK") =>
  (await productModel.findById(product._id)).variants.find((v) => v.sku === sku)
    .stock;

const line = (product, quantity, variantSku = "MOUSE-BLK") => ({
  productId: product._id.toString(),
  variantSku,
  quantity,
});

const call = (path, body) =>
  request(app).post(path).set("x-internal-key", "test-internal-key").send(body);

beforeAll(async () => {
  await connect();
  await productModel.init();
});
afterAll(disconnect);

beforeEach(async () => {
  await productModel.deleteMany({});
  redis.__reset();
});

describe("reserve/release: contract with the order service", () => {
  it("accepts the { items } body and returns what the order model needs", async () => {
    const product = await seed();

    const res = await call(RESERVE, { items: [line(product, 3)] });

    expect(res.status).toBe(200);
    expect(res.body.items[0]).toEqual({
      productId: product._id.toString(),
      variantSku: "MOUSE-BLK",
      variantTitle: "Black",
      title: "Wireless Mouse",
      image: "https://ik.imagekit.io/test/thumb/mouse.jpg",
      quantity: 3,
      price: { amount: 799, currency: "INR" },
      seller: product.seller.toString(),
    });
    expect(typeof res.body.items[0].image).toBe("string");
    expect(await stockOf(product)).toBe(7);
  });

  it("still accepts the older { lines } body", async () => {
    const product = await seed();

    const res = await call(RESERVE, { lines: [line(product, 2)] });

    expect(res.status).toBe(200);
    expect(await stockOf(product)).toBe(8);
  });

  it("returns null for the image when the product has none", async () => {
    const product = await seed({ images: [] });

    const res = await call(RESERVE, { items: [line(product, 1)] });

    expect(res.body.items[0].image).toBeNull();
  });

  it("tells the order service which line is short and how much is available", async () => {
    const product = await seed();

    const res = await call(RESERVE, { items: [line(product, 11)] });

    expect(res.status).toBe(409);
    expect(res.body).toMatchObject({
      message: "Insufficient stock",
      productId: product._id.toString(),
      variantSku: "MOUSE-BLK",
      available: 10,
    });
  });

  it("names the product that is not available", async () => {
    const product = await seed({ status: "archived" });

    const res = await call(RESERVE, { items: [line(product, 1)] });

    expect(res.status).toBe(404);
    expect(res.body.productId).toBe(product._id.toString());
  });

  it("puts earlier lines back and refreshes the cache when a later line fails", async () => {
    const first = await seed();
    const second = await seed({
      title: "Keyboard",
      variants: [{ sku: "KB-1", title: "Default", stock: 1 }],
    });

    await request(app).get(`/api/products/${first._id}`);

    const res = await call(RESERVE, {
      items: [line(first, 4), line(second, 2, "KB-1")],
    });

    expect(res.status).toBe(409);
    expect(await stockOf(first)).toBe(10);

    const cached = await request(app).get(`/api/products/${first._id}`);
    expect(cached.body.product.variants[0].stock).toBe(10);
  });

  it("release puts the stock back and refreshes the cache", async () => {
    const product = await seed({
      variants: [{ sku: "MOUSE-BLK", title: "Black", stock: 7 }],
    });
    await request(app).get(`/api/products/${product._id}`);

    const res = await call(RELEASE, {
      referenceId: "ORDER-CONTRACT-001",
      items: [line(product, 3)],
    });

    expect(res.status).toBe(200);
    expect(await stockOf(product)).toBe(10);

    const after = await request(app).get(`/api/products/${product._id}`);
    expect(after.body.product.variants[0].stock).toBe(10);
  });

  it("release changes nothing when one of the lines does not exist", async () => {
    const product = await seed();

    const res = await call(RELEASE, {
      referenceId: "ORDER-CONTRACT-002",
      items: [
        line(product, 3),
        { productId: newId(), variantSku: "X", quantity: 1 },
      ],
    });

    expect(res.status).toBe(404);
    expect(await stockOf(product)).toBe(10);
  });

  it("release rejects an invalid line before changing anything", async () => {
    const product = await seed();

    const res = await call(RELEASE, {
      items: [line(product, 3), { ...line(product, 1), quantity: 0 }],
    });

    expect(res.status).toBe(400);
    expect(await stockOf(product)).toBe(10);
  });
});
