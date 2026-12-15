const request = require("supertest");
const jwt = require("jsonwebtoken");
const mongoose = require("mongoose");
const { connect, disconnect } = require("./setup/db");

jest.mock("../src/db/redis", () => require("./setup/redisMock"));
jest.mock("../src/services/imagekit.service", () => ({
  uploadImage: jest.fn(),
  deleteImages: jest.fn(),
}));

process.env.JWT_SECRET = "test-secret-key";
process.env.INTERNAL_API_KEY = "test-internal-api-key";
const app = require("../src/app");
const productModel = require("../src/models/product.model");
const redis = require("../src/db/redis");
const { bus } = require("../src/events/events");

const BASE = "/api/products";
const emitSpy = jest.spyOn(bus, "emit");

const newId = () => new mongoose.Types.ObjectId().toString();

const cookieFor = (role, id = newId(), username = "seller-user") => {
  const token = jwt.sign({ id, role, username }, process.env.JWT_SECRET, {
    expiresIn: "1d",
  });
  return [`token=${token}`];
};

const baseDoc = {
  title: "Wireless Mouse",
  description: "Ergonomic 2.4GHz mouse",
  category: "electronics",
  price: { amount: 799, currency: "INR" },
  images: [
    {
      url: "https://example.com/mouse.jpg",
      thumbnailUrl: "https://example.com/mouse-thumb.jpg",
      id: "img_1",
    },
  ],
};

// API ko bhejne wala body (stock = base variant ka stock)
const validProduct = {
  title: "Wireless Mouse",
  description: "Ergonomic 2.4GHz mouse",
  category: "Electronics",
  price: { amount: 799, currency: "INR" },
  stock: 25,
};

let skuCounter = 0;
const seed = (seller, overrides = {}) =>
  productModel.create({
    ...baseDoc,
    seller,
    sellerName: "seller-user",
    variants: [{ sku: `SKU-T${++skuCounter}`, stock: 25 }],
    ...overrides,
  });

beforeAll(async () => {
  await connect();
  await productModel.init();
});
afterAll(disconnect);

beforeEach(async () => {
  await productModel.deleteMany({});
  redis.__reset();
  emitSpy.mockClear();
});

describe("POST /api/products", () => {
  it("lets a seller create a product and seeds a base variant", async () => {
    const sellerId = newId();
    const res = await request(app)
      .post(BASE)
      .set("Cookie", cookieFor("seller", sellerId))
      .send(validProduct);

    expect(res.status).toBe(201);
    expect(res.body.message).toBe("Product created successfully");
    expect(res.body.product).toMatchObject({
      title: "Wireless Mouse",
      price: { amount: 799, currency: "INR" },
      category: "electronics",
      status: "active",
      seller: sellerId,
      sellerName: "seller-user",
    });
    expect(res.body.product.variants).toHaveLength(1);
    expect(res.body.product.variants[0].stock).toBe(25);
    expect(res.body.product.variants[0].sku).toMatch(/^SKU-/);
  });

  it("emits product.created", async () => {
    const sellerId = newId();
    await request(app)
      .post(BASE)
      .set("Cookie", cookieFor("seller", sellerId))
      .send(validProduct);

    expect(emitSpy).toHaveBeenCalledWith(
      "product.created",
      expect.objectContaining({ seller: sellerId, title: "Wireless Mouse" }),
    );
  });

  it("uses defaults when only title and price are sent", async () => {
    const res = await request(app)
      .post(BASE)
      .set("Cookie", cookieFor("seller"))
      .send({ title: "Pen", price: { amount: 10 } });

    expect(res.status).toBe(201);
    expect(res.body.product.price.currency).toBe("INR");
    expect(res.body.product.category).toBe("uncategorized");
    expect(res.body.product.variants).toHaveLength(1);
    expect(res.body.product.variants[0].stock).toBe(0);
  });

  it("keeps the variants the seller sends", async () => {
    const res = await request(app)
      .post(BASE)
      .set("Cookie", cookieFor("seller"))
      .send({
        ...validProduct,
        variants: [
          { sku: "TSHIRT-M", title: "M", stock: 5 },
          { sku: "TSHIRT-L", title: "L", stock: 8 },
        ],
      });

    expect(res.status).toBe(201);
    expect(res.body.product.variants.map((v) => v.sku)).toEqual([
      "TSHIRT-M",
      "TSHIRT-L",
    ]);
  });

  it("forbids a normal user", async () => {
    const res = await request(app)
      .post(BASE)
      .set("Cookie", cookieFor("user"))
      .send(validProduct);

    expect(res.status).toBe(403);
    expect(await productModel.countDocuments()).toBe(0);
  });

  it("rejects an unauthenticated request", async () => {
    const res = await request(app).post(BASE).send(validProduct);
    expect(res.status).toBe(401);
  });

  it("rejects an invalid token", async () => {
    const res = await request(app)
      .post(BASE)
      .set("Cookie", ["token=invalid"])
      .send(validProduct);

    expect(res.status).toBe(401);
    expect(res.body.message).toBe("Unauthorized: Invalid or expired token");
  });

  it("rejects missing required fields", async () => {
    const res = await request(app)
      .post(BASE)
      .set("Cookie", cookieFor("seller"))
      .send({});

    expect(res.status).toBe(400);
    const paths = res.body.errors.map((e) => e.path);
    expect(paths).toEqual(expect.arrayContaining(["title", "price.amount"]));
  });

  it("rejects a negative price, unknown currency or variant without sku", async () => {
    const negative = await request(app)
      .post(BASE)
      .set("Cookie", cookieFor("seller"))
      .send({ ...validProduct, price: { amount: -5 } });
    const badCurrency = await request(app)
      .post(BASE)
      .set("Cookie", cookieFor("seller"))
      .send({ ...validProduct, price: { amount: 5, currency: "EUR" } });
    const noSku = await request(app)
      .post(BASE)
      .set("Cookie", cookieFor("seller"))
      .send({ ...validProduct, variants: [{ title: "M", stock: 1 }] });

    expect(negative.status).toBe(400);
    expect(badCurrency.status).toBe(400);
    expect(noSku.status).toBe(400);
  });
});

describe("GET /api/products", () => {
  it("is public and hides archived products", async () => {
    const seller = newId();
    await seed(seller, { title: "Visible" });
    await seed(seller, { title: "Hidden", status: "archived" });

    const res = await request(app).get(BASE);

    expect(res.status).toBe(200);
    expect(res.body.total).toBe(1);
    expect(res.body.products[0].title).toBe("Visible");
  });

  it("paginates results", async () => {
    const seller = newId();
    for (let i = 1; i <= 5; i++) await seed(seller, { title: `Item ${i}` });

    const res = await request(app).get(`${BASE}?page=2&limit=2`);

    expect(res.status).toBe(200);
    expect(res.body.products).toHaveLength(2);
    expect(res.body).toMatchObject({
      page: 2,
      limit: 2,
      total: 5,
      totalPages: 3,
    });
  });

  it("searches with the text index", async () => {
    const seller = newId();
    await seed(seller, { title: "Gaming Keyboard", description: "RGB" });
    await seed(seller, { title: "Desk Lamp", description: "LED light" });

    const res = await request(app).get(`${BASE}?q=keyboard`);

    expect(res.body.products).toHaveLength(1);
    expect(res.body.products[0].title).toBe("Gaming Keyboard");
  });

  it("filters by category", async () => {
    const seller = newId();
    await seed(seller, { category: "books" });
    await seed(seller, { category: "electronics" });

    const res = await request(app).get(`${BASE}?category=Books`);

    expect(res.body.products).toHaveLength(1);
    expect(res.body.products[0].category).toBe("books");
  });

  it("filters by price range", async () => {
    const seller = newId();
    await seed(seller, { title: "Cheap", price: { amount: 100 } });
    await seed(seller, { title: "Mid", price: { amount: 500 } });
    await seed(seller, { title: "Pricey", price: { amount: 5000 } });

    const res = await request(app).get(`${BASE}?minPrice=200&maxPrice=1000`);

    expect(res.body.products).toHaveLength(1);
    expect(res.body.products[0].title).toBe("Mid");
  });

  it("sorts by price", async () => {
    const seller = newId();
    await seed(seller, { title: "Mid", price: { amount: 500 } });
    await seed(seller, { title: "Cheap", price: { amount: 100 } });
    await seed(seller, { title: "Pricey", price: { amount: 5000 } });

    const asc = await request(app).get(`${BASE}?sort=price_asc`);
    const desc = await request(app).get(`${BASE}?sort=price_desc`);

    expect(asc.body.products.map((p) => p.title)).toEqual([
      "Cheap",
      "Mid",
      "Pricey",
    ]);
    expect(desc.body.products.map((p) => p.title)).toEqual([
      "Pricey",
      "Mid",
      "Cheap",
    ]);
  });

  it("returns newest products first by default", async () => {
    const seller = newId();
    await seed(seller, { title: "Older" });
    await seed(seller, { title: "Newer" });

    const res = await request(app).get(BASE);

    expect(res.body.products[0].title).toBe("Newer");
  });

  it("rejects an invalid limit", async () => {
    const res = await request(app).get(`${BASE}?limit=1000`);
    expect(res.status).toBe(400);
  });

  it("rejects an invalid sort", async () => {
    const res = await request(app).get(`${BASE}?sort=random`);
    expect(res.status).toBe(400);
  });
});

describe("GET /api/products/:id", () => {
  it("returns a single product with seller name", async () => {
    const product = await seed(newId());

    const res = await request(app).get(`${BASE}/${product._id}`);

    expect(res.status).toBe(200);
    expect(res.body.product.title).toBe("Wireless Mouse");
    expect(res.body.product.sellerName).toBe("seller-user");
  });

  it("caches the product by id", async () => {
    const product = await seed(newId());

    await request(app).get(`${BASE}/${product._id}`);
    const second = await request(app).get(`${BASE}/${product._id}`);

    expect(second.status).toBe(200);
    expect(redis.set).toHaveBeenCalledWith(
      `product:${product._id}`,
      expect.any(String),
      expect.objectContaining({ EX: 60 }),
    );
    expect(redis.set).toHaveBeenCalledTimes(1);
  });

  it("returns 404 for a missing product", async () => {
    const res = await request(app).get(`${BASE}/${newId()}`);

    expect(res.status).toBe(404);
    expect(res.body.message).toBe("Product not found");
  });

  it("returns 404 for an archived product", async () => {
    const product = await seed(newId(), { status: "archived" });

    const res = await request(app).get(`${BASE}/${product._id}`);

    expect(res.status).toBe(404);
  });

  it("returns 400 for an invalid id", async () => {
    const res = await request(app).get(`${BASE}/not-an-id`);
    expect(res.status).toBe(400);
  });
});

describe("GET /api/products/seller", () => {
  it("lists only the seller's own products, including archived", async () => {
    const sellerId = newId();
    await seed(sellerId, { title: "Mine" });
    await seed(sellerId, { title: "Mine archived", status: "archived" });
    await seed(newId(), { title: "Someone else's" });

    const res = await request(app)
      .get(`${BASE}/seller`)
      .set("Cookie", cookieFor("seller", sellerId));

    expect(res.status).toBe(200);
    expect(res.body.products).toHaveLength(2);
    expect(res.body.products.map((p) => p.title).sort()).toEqual([
      "Mine",
      "Mine archived",
    ]);
  });

  it("adds totalStock and stockStatus", async () => {
    const sellerId = newId();
    await seed(sellerId, {
      title: "Empty",
      variants: [{ sku: "E-1", stock: 0 }],
    });
    await seed(sellerId, {
      title: "Low",
      variants: [
        { sku: "L-1", stock: 1 },
        { sku: "L-2", stock: 2 },
      ],
    });
    await seed(sellerId, {
      title: "Plenty",
      variants: [{ sku: "P-1", stock: 25 }],
    });

    const res = await request(app)
      .get(`${BASE}/seller`)
      .set("Cookie", cookieFor("seller", sellerId));

    const byTitle = Object.fromEntries(
      res.body.products.map((p) => [p.title, p]),
    );
    expect(byTitle.Empty).toMatchObject({
      totalStock: 0,
      stockStatus: "out_of_stock",
    });
    expect(byTitle.Low).toMatchObject({
      totalStock: 3,
      stockStatus: "low_stock",
    });
    expect(byTitle.Plenty).toMatchObject({
      totalStock: 25,
      stockStatus: "in_stock",
    });
  });

  it("refreshes after a new product is created (cache invalidated)", async () => {
    const sellerId = newId();
    const cookie = cookieFor("seller", sellerId);

    const before = await request(app)
      .get(`${BASE}/seller`)
      .set("Cookie", cookie);
    expect(before.body.products).toHaveLength(0);

    await request(app).post(BASE).set("Cookie", cookie).send(validProduct);

    const after = await request(app)
      .get(`${BASE}/seller`)
      .set("Cookie", cookie);
    expect(after.body.products).toHaveLength(1);
  });

  it("forbids a normal user", async () => {
    const res = await request(app)
      .get(`${BASE}/seller`)
      .set("Cookie", cookieFor("user"));

    expect(res.status).toBe(403);
  });

  it("rejects an unauthenticated request", async () => {
    const res = await request(app).get(`${BASE}/seller`);
    expect(res.status).toBe(401);
  });
});

describe("PATCH /api/products/:id", () => {
  it("lets the owner update, keeping the currency when only amount changes", async () => {
    const sellerId = newId();
    const product = await seed(sellerId);

    const res = await request(app)
      .patch(`${BASE}/${product._id}`)
      .set("Cookie", cookieFor("seller", sellerId))
      .send({ price: { amount: 599 }, category: "Gadgets" });

    expect(res.status).toBe(200);
    expect(res.body.product.price).toMatchObject({
      amount: 599,
      currency: "INR",
    });
    expect(res.body.product.category).toBe("gadgets");
    expect(res.body.product.title).toBe("Wireless Mouse");
  });

  it("updates variants", async () => {
    const sellerId = newId();
    const product = await seed(sellerId);

    const res = await request(app)
      .patch(`${BASE}/${product._id}`)
      .set("Cookie", cookieFor("seller", sellerId))
      .send({ variants: [{ sku: "NEW-1", title: "Blue", stock: 7 }] });

    expect(res.status).toBe(200);
    expect(res.body.product.variants).toHaveLength(1);
    expect(res.body.product.variants[0]).toMatchObject({
      sku: "NEW-1",
      stock: 7,
    });
  });

  it("does not allow changing seller or status", async () => {
    const sellerId = newId();
    const product = await seed(sellerId);

    await request(app)
      .patch(`${BASE}/${product._id}`)
      .set("Cookie", cookieFor("seller", sellerId))
      .send({ seller: newId(), status: "archived", title: "Renamed" });

    const saved = await productModel.findById(product._id);
    expect(saved.seller.toString()).toBe(sellerId);
    expect(saved.status).toBe("active");
    expect(saved.title).toBe("Renamed");
  });

  it("invalidates the cached product", async () => {
    const sellerId = newId();
    const product = await seed(sellerId);

    const first = await request(app).get(`${BASE}/${product._id}`);
    expect(first.body.product.title).toBe("Wireless Mouse");

    await request(app)
      .patch(`${BASE}/${product._id}`)
      .set("Cookie", cookieFor("seller", sellerId))
      .send({ title: "Updated Mouse" });

    const second = await request(app).get(`${BASE}/${product._id}`);
    expect(second.body.product.title).toBe("Updated Mouse");
  });

  it("emits product.updated with the changed fields", async () => {
    const sellerId = newId();
    const product = await seed(sellerId);

    await request(app)
      .patch(`${BASE}/${product._id}`)
      .set("Cookie", cookieFor("seller", sellerId))
      .send({ title: "New", price: { amount: 1 } });

    expect(emitSpy).toHaveBeenCalledWith(
      "product.updated",
      expect.objectContaining({
        productId: product._id.toString(),
        fields: expect.arrayContaining(["title", "price"]),
      }),
    );
  });

  it("forbids a different seller", async () => {
    const product = await seed(newId());

    const res = await request(app)
      .patch(`${BASE}/${product._id}`)
      .set("Cookie", cookieFor("seller"))
      .send({ price: { amount: 1 } });

    expect(res.status).toBe(403);
    expect((await productModel.findById(product._id)).price.amount).toBe(799);
  });

  it("forbids a normal user", async () => {
    const product = await seed(newId());

    const res = await request(app)
      .patch(`${BASE}/${product._id}`)
      .set("Cookie", cookieFor("user"))
      .send({ title: "Hacked" });

    expect(res.status).toBe(403);
  });

  it("returns 404 for a missing product", async () => {
    const res = await request(app)
      .patch(`${BASE}/${newId()}`)
      .set("Cookie", cookieFor("seller"))
      .send({ title: "x" });

    expect(res.status).toBe(404);
  });

  it("returns 404 for an archived product", async () => {
    const sellerId = newId();
    const product = await seed(sellerId, { status: "archived" });

    const res = await request(app)
      .patch(`${BASE}/${product._id}`)
      .set("Cookie", cookieFor("seller", sellerId))
      .send({ title: "x" });

    expect(res.status).toBe(404);
  });

  it("rejects an invalid price", async () => {
    const sellerId = newId();
    const product = await seed(sellerId);

    const res = await request(app)
      .patch(`${BASE}/${product._id}`)
      .set("Cookie", cookieFor("seller", sellerId))
      .send({ price: { amount: -1 } });

    expect(res.status).toBe(400);
  });

  it("rejects an unauthenticated request", async () => {
    const res = await request(app).patch(`${BASE}/${newId()}`).send({});
    expect(res.status).toBe(401);
  });
});

describe("DELETE /api/products/:id", () => {
  it("soft deletes: product is archived and hidden from the public", async () => {
    const sellerId = newId();
    const product = await seed(sellerId);

    const res = await request(app)
      .delete(`${BASE}/${product._id}`)
      .set("Cookie", cookieFor("seller", sellerId));

    expect(res.status).toBe(200);
    expect(res.body.message).toBe("Product deleted successfully");

    const saved = await productModel.findById(product._id);
    expect(saved.status).toBe("archived");

    const publicRes = await request(app).get(`${BASE}/${product._id}`);
    expect(publicRes.status).toBe(404);
  });

  it("emits product.deleted", async () => {
    const sellerId = newId();
    const product = await seed(sellerId);

    await request(app)
      .delete(`${BASE}/${product._id}`)
      .set("Cookie", cookieFor("seller", sellerId));

    expect(emitSpy).toHaveBeenCalledWith(
      "product.deleted",
      expect.objectContaining({
        productId: product._id.toString(),
        seller: sellerId,
      }),
    );
  });

  it("invalidates the cached product", async () => {
    const sellerId = newId();
    const product = await seed(sellerId);

    const first = await request(app).get(`${BASE}/${product._id}`);
    expect(first.status).toBe(200);

    await request(app)
      .delete(`${BASE}/${product._id}`)
      .set("Cookie", cookieFor("seller", sellerId));

    const second = await request(app).get(`${BASE}/${product._id}`);
    expect(second.status).toBe(404);
  });

  it("forbids a different seller", async () => {
    const product = await seed(newId());

    const res = await request(app)
      .delete(`${BASE}/${product._id}`)
      .set("Cookie", cookieFor("seller"));

    expect(res.status).toBe(403);
    expect((await productModel.findById(product._id)).status).toBe("active");
  });

  it("forbids a normal user", async () => {
    const product = await seed(newId());

    const res = await request(app)
      .delete(`${BASE}/${product._id}`)
      .set("Cookie", cookieFor("user"));

    expect(res.status).toBe(403);
  });

  it("returns 404 for a missing product", async () => {
    const res = await request(app)
      .delete(`${BASE}/${newId()}`)
      .set("Cookie", cookieFor("seller"));

    expect(res.status).toBe(404);
  });

  it("returns 404 when the product is already archived", async () => {
    const sellerId = newId();
    const product = await seed(sellerId);
    const cookie = cookieFor("seller", sellerId);

    await request(app).delete(`${BASE}/${product._id}`).set("Cookie", cookie);
    const again = await request(app)
      .delete(`${BASE}/${product._id}`)
      .set("Cookie", cookie);

    expect(again.status).toBe(404);
  });

  it("returns 400 for an invalid id", async () => {
    const res = await request(app)
      .delete(`${BASE}/not-an-id`)
      .set("Cookie", cookieFor("seller"));

    expect(res.status).toBe(400);
  });
});

describe("auth middleware", () => {
  it("accepts a Bearer token in the Authorization header", async () => {
    const token = cookieFor("seller")[0].replace("token=", "");

    const res = await request(app)
      .get(`${BASE}/seller`)
      .set("Authorization", `Bearer ${token}`);

    expect(res.status).toBe(200);
  });

  it("returns 401 with a clear message when no token is sent", async () => {
    const res = await request(app).get(`${BASE}/seller`);

    expect(res.status).toBe(401);
    expect(res.body.message).toBe("Unauthorized: no token provided");
  });

  it("returns 403 with a clear message for the wrong role", async () => {
    const res = await request(app)
      .get(`${BASE}/seller`)
      .set("Cookie", cookieFor("user"));

    expect(res.status).toBe(403);
    expect(res.body.message).toBe("Forbidden: insufficient role");
  });
});
describe("POST /api/products/internal/reserve-stock", () => {
  it("reserves stock successfully", async () => {
    const product = await seed(newId(), {
      variants: [{ sku: "TEST-SKU", title: "Default", stock: 25 }],
    });

    const res = await request(app)
      .post(`${BASE}/internal/reserve-stock`)
      .set("x-internal-key", process.env.INTERNAL_API_KEY)
      .send({
        lines: [
          {
            productId: product._id.toString(),
            variantSku: "TEST-SKU",
            quantity: 2,
          },
        ],
      });

    expect(res.status).toBe(200);
    expect(res.body.message).toBe("Stock reserved successfully");
    expect(res.body.items[0]).toMatchObject({
      productId: product._id.toString(),
      variantSku: "TEST-SKU",
      quantity: 2,
      title: "Wireless Mouse",
    });

    const updated = await productModel.findById(product._id);
    expect(updated.variants[0].stock).toBe(23);
  });

  it("rejects missing internal key", async () => {
    const res = await request(app)
      .post(`${BASE}/internal/reserve-stock`)
      .send({ lines: [] });

    expect(res.status).toBe(401);
  });

  it("rejects incorrect internal key", async () => {
    const res = await request(app)
      .post(`${BASE}/internal/reserve-stock`)
      .set("x-internal-key", "wrong-key")
      .send({ lines: [] });

    expect(res.status).toBe(401);
  });

  it("rejects insufficient stock", async () => {
    const product = await seed(newId(), {
      variants: [{ sku: "LOW-STOCK", stock: 2 }],
    });

    const res = await request(app)
      .post(`${BASE}/internal/reserve-stock`)
      .set("x-internal-key", process.env.INTERNAL_API_KEY)
      .send({
        lines: [
          {
            productId: product._id.toString(),
            variantSku: "LOW-STOCK",
            quantity: 5,
          },
        ],
      });

    expect(res.status).toBe(409);

    const updated = await productModel.findById(product._id);
    expect(updated.variants[0].stock).toBe(2);
  });

  it("rejects invalid quantity", async () => {
    const product = await seed(newId());

    const res = await request(app)
      .post(`${BASE}/internal/reserve-stock`)
      .set("x-internal-key", process.env.INTERNAL_API_KEY)
      .send({
        lines: [
          {
            productId: product._id.toString(),
            variantSku: "SKU-T1",
            quantity: -2,
          },
        ],
      });

    expect(res.status).toBe(400);
  });
});

describe("POST /api/products/internal/release-stock", () => {
  it("releases reserved stock successfully", async () => {
    const product = await seed(newId(), {
      variants: [{ sku: "RELEASE-SKU", stock: 10 }],
    });

    const res = await request(app)
      .post(`${BASE}/internal/release-stock`)
      .set("x-internal-key", process.env.INTERNAL_API_KEY)
      .send({
        referenceId: "TEST-RELEASE-001",
        lines: [
          {
            productId: product._id.toString(),
            variantSku: "RELEASE-SKU",
            quantity: 3,
          },
        ],
      });

    expect(res.status).toBe(200);
    expect(res.body.message).toBe("Stock released successfully");

    const updated = await productModel.findById(product._id);
    expect(updated.variants[0].stock).toBe(13);
  });

  it("does not release stock twice for the same referenceId", async () => {
    const product = await seed(newId(), {
      variants: [
        {
          sku: "IDEMPOTENT-SKU",
          stock: 10,
        },
      ],
    });

    const payload = {
      referenceId: "ORDER-IDEMPOTENCY-001",
      lines: [
        {
          productId: product._id.toString(),
          variantSku: "IDEMPOTENT-SKU",
          quantity: 3,
        },
      ],
    };

    const firstResponse = await request(app)
      .post(`${BASE}/internal/release-stock`)
      .set("x-internal-key", process.env.INTERNAL_API_KEY)
      .send(payload);

    const secondResponse = await request(app)
      .post(`${BASE}/internal/release-stock`)
      .set("x-internal-key", process.env.INTERNAL_API_KEY)
      .send(payload);

    expect(firstResponse.status).toBe(200);
    expect(firstResponse.body.releasedCount).toBe(1);

    expect(secondResponse.status).toBe(200);
    expect(secondResponse.body.releasedCount).toBe(0);
    expect(secondResponse.body.duplicateCount).toBe(1);

    const updated = await productModel.findById(product._id);

    expect(updated.variants[0].stock).toBe(13);
  });
  it("rejects missing internal key", async () => {
    const res = await request(app)
      .post(`${BASE}/internal/release-stock`)
      .send({ lines: [] });

    expect(res.status).toBe(401);
  });

  it("rejects invalid quantity", async () => {
    const product = await seed(newId());

    const res = await request(app)
      .post(`${BASE}/internal/release-stock`)
      .set("x-internal-key", process.env.INTERNAL_API_KEY)
      .send({
        referenceId: "TEST-ORDER-001",
        lines: [
          {
            productId: product._id.toString(),
            variantSku: product.variants[0].sku,
            quantity: 0,
          },
        ],
      });

    expect(res.status).toBe(400);
  });
});
