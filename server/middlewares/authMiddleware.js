const jwt = require("jsonwebtoken");
const db = require("../config/db");

function getJwtSecret() {
  if (process.env.JWT_SECRET) {
    return process.env.JWT_SECRET;
  }
  if (process.env.NODE_ENV === "production") {
    throw new Error("JWT_SECRET environment variable must be set in production");
  }
  return "smart_library_secret_key_2026";
}

function authenticateToken(req, res, next) {
  const authHeader = req.headers["authorization"];
  const token = authHeader && authHeader.split(" ")[1];

  if (!token) {
    return res.status(401).json({ message: "Không tìm thấy Token xác thực. Vui lòng đăng nhập!" });
  }

  let secret;
  try {
    secret = getJwtSecret();
  } catch (err) {
    return res.status(500).json({ message: "Lỗi cấu hình bảo mật máy chủ (JWT_SECRET)" });
  }

  jwt.verify(token, secret, async (err, user) => {
    if (err) {
      return res.status(403).json({ message: "Token không hợp lệ hoặc đã hết hạn!" });
    }
    try {
      const [rows] = await db.execute("SELECT status, role FROM users WHERE id = ? LIMIT 1", [user.id]);
      if (rows.length === 0) {
        return res.status(401).json({ message: "Tài khoản không tồn tại hoặc đã bị xóa!" });
      }
      if (rows[0].status !== "active") {
        return res.status(403).json({ message: "Tài khoản của bạn hiện đang bị khóa hoặc chưa được kích hoạt!" });
      }
      req.user = { ...user, role: rows[0].role || user.role };
      return next();
    } catch (dbErr) {
      console.error("authenticateToken status check error:", dbErr?.message || dbErr);
      return res.status(500).json({ message: "Lỗi xác thực trạng thái tài khoản" });
    }
  });
}

function requireRole(roles) {
  return (req, res, next) => {
    if (!req.user || !roles.includes(req.user.role)) {
      return res.status(403).json({ message: "Bạn không có quyền thực hiện hành động này!" });
    }
    next();
  };
}

module.exports = {
  authenticateToken,
  requireRole,
  getJwtSecret,
};
