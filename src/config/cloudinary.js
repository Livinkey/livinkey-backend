const { v2: cloudinary } = require("cloudinary");

const configure = () => cloudinary.config({
    cloud_name: process.env.CLOUDINARY_CLOUD_NAME,
    api_key: process.env.CLOUDINARY_API_KEY,
    api_secret: process.env.CLOUDINARY_API_SECRET
});
configure();

// Settings saved from the Developer console apply instantly.
try {
    require("../services/env.store").onChange(["CLOUDINARY_CLOUD_NAME", "CLOUDINARY_API_KEY", "CLOUDINARY_API_SECRET"], configure);
} catch (_) { /* env store not available (scripts) */ }

module.exports = cloudinary;
