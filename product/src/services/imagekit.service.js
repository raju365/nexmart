const crypto = require("crypto");
const path = require("path");
const ImageKit = require("@imagekit/nodejs");

const { toFile } = ImageKit;
const ImageKitClient = ImageKit.default || ImageKit;

let client;
const getClient = () => {
  if (!client) {
    client = new ImageKitClient({
      privateKey: process.env.IMAGEKIT_PRIVATE_KEY,
    });
  }
  return client;
};

// multer file -> ImageKit upload -> { url, thumbnailUrl, id }
const uploadImage = async (file, folder = "/nexmart/products") => {
  const ext = path.extname(file.originalname).toLowerCase();

  const result = await getClient().files.upload({
    file: await toFile(file.buffer, file.originalname),
    fileName: `${crypto.randomUUID()}${ext}`,
    folder,
  });

  return {
    url: result.url,
    thumbnailUrl: result.thumbnailUrl,
    id: result.fileId,
  };
};

// best-effort cleanup (upload ke baad DB fail ho jaye to)
const deleteImages = async (ids = []) => {
  await Promise.allSettled(ids.map((id) => getClient().files.delete(id)));
};

module.exports = { uploadImage, deleteImages };