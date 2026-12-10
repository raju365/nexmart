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

const app = require("../src/app");
const productModel = require("../src/models/product.model");
const redis = require("../src/db/redis");
const {
  uploadImage,
  deleteImages,
} = require("../src/services/imagekit.service");

const BASE = "/api/products";

const newId = () => new mongoose.Types.ObjectId().toString();

const cookieFor = (role = "seller", id = newId()) => {
  const token = jwt.sign(
    { id, role, username: "seller-user" },
    process.env.JWT_SECRET,
    { expiresIn: "1d" },
  );
  return [`token=${token}`];
};

// multipart body: price[amount] jaisi keys multer nested object bana deta hai
const postProduct = (cookie = cookieFor()) =>
  request(app)
    .post(BASE)
    .set("Cookie", cookie)
    .field("title", "Wireless Mouse")
    .field("description", "Ergonomic 2.4GHz mouse")
    .field("category", "Electronics")
    .field("price[amount]", "799")
    .field("price[currency]", "INR")
    .field("stock", "25");

const attachImage = (req, filename = "mouse.jpg") =>
  req.attach("images", Buffer.from("fake-image-bytes"), {
    filename,
    contentType: "image/jpeg",
  });

beforeAll(async () => {
  await connect();
  await productModel.init();
});
afterAll(disconnect);

beforeEach(async () => {
  await productModel.deleteMany({});
  redis.__reset();

  uploadImage.mockReset();
  deleteImages.mockReset();
  uploadImage.mockImplementation(async (file) => ({
    url: `https://ik.imagekit.io/test/${file.originalname}`,
    thumbnailUrl: `https://ik.imagekit.io/test/thumb/${file.originalname}`,
    id: `file_${file.originalname}`,
  }));
  deleteImages.mockResolvedValue(undefined);
});

describe("POST /api/products (multipart + ImageKit)", () => {
  it("creates a product and stores the uploaded image details", async () => {
    const req = postProduct();
    attachImage(req, "front.jpg");
    attachImage(req, "back.jpg");
    const res = await req;

    expect(res.status).toBe(201);
    expect(uploadImage).toHaveBeenCalledTimes(2);
    expect(res.body.product.images).toEqual([
      expect.objectContaining({
        url: "https://ik.imagekit.io/test/front.jpg",
        thumbnailUrl: "https://ik.imagekit.io/test/thumb/front.jpg",
        id: "file_front.jpg",
      }),
      expect.objectContaining({
        url: "https://ik.imagekit.io/test/back.jpg",
        id: "file_back.jpg",
      }),
    ]);

    const saved = await productModel.findById(res.body.product._id);
    expect(saved.images).toHaveLength(2);
    expect(saved.images[0].id).toBe("file_front.jpg");
  });

  it("passes the file buffer and metadata to the ImageKit service", async () => {
    const req = postProduct();
    attachImage(req, "mouse.jpg");
    await req;

    const file = uploadImage.mock.calls[0][0];
    expect(file.originalname).toBe("mouse.jpg");
    expect(file.mimetype).toBe("image/jpeg");
    expect(Buffer.isBuffer(file.buffer)).toBe(true);
    expect(file.buffer.toString()).toBe("fake-image-bytes");
  });

  it("creates a product without images and does not call ImageKit", async () => {
    const res = await postProduct();

    expect(res.status).toBe(201);
    expect(res.body.product.images).toEqual([]);
    expect(uploadImage).not.toHaveBeenCalled();
  });

  it("parses nested price and seeds a base variant from multipart fields", async () => {
    const sellerId = newId();
    const res = await postProduct(cookieFor("seller", sellerId));

    expect(res.status).toBe(201);
    expect(res.body.product).toMatchObject({
      title: "Wireless Mouse",
      category: "electronics",
      price: { amount: 799, currency: "INR" },
      seller: sellerId,
      status: "active",
    });
    expect(res.body.product.variants).toHaveLength(1);
    expect(res.body.product.variants[0].stock).toBe(25);
  });

  it("accepts variants sent as multipart fields", async () => {
    const res = await postProduct()
      .field("variants[0][sku]", "TSHIRT-M")
      .field("variants[0][stock]", "5")
      .field("variants[1][sku]", "TSHIRT-L")
      .field("variants[1][stock]", "8");

    expect(res.status).toBe(201);
    expect(res.body.product.variants.map((v) => [v.sku, v.stock])).toEqual([
      ["TSHIRT-M", 5],
      ["TSHIRT-L", 8],
    ]);
  });

  it("rejects a non-image file", async () => {
    const res = await postProduct().attach("images", Buffer.from("hello"), {
      filename: "notes.txt",
      contentType: "text/plain",
    });

    expect(res.status).toBe(400);
    expect(res.body.message).toMatch(/JPEG, PNG and WEBP/);
    expect(uploadImage).not.toHaveBeenCalled();
    expect(await productModel.countDocuments()).toBe(0);
  });

  it("rejects an image larger than 5MB", async () => {
    const res = await postProduct().attach(
      "images",
      Buffer.alloc(5 * 1024 * 1024 + 1),
      { filename: "huge.jpg", contentType: "image/jpeg" },
    );

    expect(res.status).toBe(400);
    expect(res.body.message).toMatch(/5MB/);
    expect(uploadImage).not.toHaveBeenCalled();
  });

  it("rejects more than 5 images", async () => {
    const req = postProduct();
    for (let i = 1; i <= 6; i++) attachImage(req, `img-${i}.jpg`);
    const res = await req;

    expect(res.status).toBe(400);
    expect(uploadImage).not.toHaveBeenCalled();
    expect(await productModel.countDocuments()).toBe(0);
  });

  it("rejects files sent in the wrong field name", async () => {
    const res = await postProduct().attach(
      "photo",
      Buffer.from("fake-image-bytes"),
      { filename: "mouse.jpg", contentType: "image/jpeg" },
    );

    expect(res.status).toBe(400);
    expect(res.body.message).toMatch(/"images" field/);
    expect(uploadImage).not.toHaveBeenCalled();
  });

  it("does not upload anything when validation fails", async () => {
    const req = request(app)
      .post(BASE)
      .set("Cookie", cookieFor())
      .field("price[amount]", "-5");
    attachImage(req);
    const res = await req;

    expect(res.status).toBe(400);
    const paths = res.body.errors.map((e) => e.path);
    expect(paths).toEqual(expect.arrayContaining(["title", "price.amount"]));
    expect(uploadImage).not.toHaveBeenCalled();
    expect(await productModel.countDocuments()).toBe(0);
  });

  it("forbids a normal user before any upload happens", async () => {
    const req = postProduct(cookieFor("user"));
    attachImage(req);
    const res = await req;

    expect(res.status).toBe(403);
    expect(uploadImage).not.toHaveBeenCalled();
  });

  it("rejects an unauthenticated request before any upload happens", async () => {
    const req = request(app).post(BASE).field("title", "x");
    attachImage(req);
    const res = await req;

    expect(res.status).toBe(401);
    expect(uploadImage).not.toHaveBeenCalled();
  });

  it("returns 502 and creates nothing when ImageKit fails", async () => {
    uploadImage.mockRejectedValueOnce(new Error("ImageKit down"));

    const req = postProduct();
    attachImage(req);
    const res = await req;

    expect(res.status).toBe(502);
    expect(res.body.message).toBe("Image upload failed. Please try again.");
    expect(await productModel.countDocuments()).toBe(0);
  });

  it("deletes already-uploaded images when a later upload fails", async () => {
    uploadImage
      .mockResolvedValueOnce({
        url: "https://ik.imagekit.io/test/one.jpg",
        thumbnailUrl: "https://ik.imagekit.io/test/thumb/one.jpg",
        id: "file_one",
      })
      .mockRejectedValueOnce(new Error("boom"));

    const req = postProduct();
    attachImage(req, "one.jpg");
    attachImage(req, "two.jpg");
    const res = await req;

    expect(res.status).toBe(502);
    expect(deleteImages).toHaveBeenCalledWith(["file_one"]);
    expect(await productModel.countDocuments()).toBe(0);
  });

  it("deletes uploaded images when saving the product fails", async () => {
    jest.spyOn(console, "error").mockImplementation(() => {});
    const createSpy = jest
      .spyOn(productModel, "create")
      .mockRejectedValueOnce(new Error("db down"));

    const req = postProduct();
    attachImage(req, "mouse.jpg");
    const res = await req;

    expect(res.status).toBe(500);
    expect(deleteImages).toHaveBeenCalledWith(["file_mouse.jpg"]);

    createSpy.mockRestore();
    console.error.mockRestore();
  });
});