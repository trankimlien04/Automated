# 📚 Athenaeum — Hệ thống Quản lý Thư viện Thông minh

**Athenaeum Smart Library** là hệ thống quản lý thư viện thông minh Fullstack theo kiến trúc 3 tầng hiện đại, số hóa khép kín toàn bộ quy trình từ biên mục kho sách, định danh từng bản sao vật lý qua mã QR, lưu thông tại quầy & ngoài giờ 24/7, kiểm soát nội bộ 2 cấp **Maker – Checker**, đến **Gợi ý sách AI lai thích ứng 4 chiều** và **Dự báo tồn kho**.

---

## 🌟 Điểm nổi bật & Chức năng chính

### 1. Phân quyền 4 vai trò (RBAC) & Kiểm soát nội bộ Maker – Checker
* **4 Actor tách bạch nhiệm vụ:** **Độc giả (`reader`)**, **Thủ thư (`librarian`)**, **Quản trị viên IT (`admin`)** và **Chủ thư viện / Giám đốc (`owner`)**.
* **Xác thực bảo mật:** JWT có kiểm tra trạng thái khóa tài khoản thời gian thực (`status = 'locked'`), mã hóa mật khẩu `bcrypt`, quên mật khẩu qua OTP 6 số (chặn brute-force sau 5 lần sai), và cấp nhanh tài khoản Độc giả tại quầy kèm email mật khẩu khởi tạo.
* **Maker – Checker 2 luồng trọng yếu:**
  * **Biến động Kho sách & Mặt bằng (`book_requests`):** Thủ thư (`Maker`) lập phiếu đề xuất thêm đầu sách mới, nhập bổ sung bản sao, import Excel hàng loạt, đổi mã ISBN, thanh lý/xóa mềm (có kiểm tra ràng buộc `checkBookDisposalBlockers`) và **mở rộng/thu gọn Sơ đồ Phòng – Kệ – Ngăn (`layout_change`)** → **Chủ thư viện (`Checker`)** đối chiếu Trước/Sau và phê duyệt nguyên tử.
  * **Quy chế vận hành (`config_change_requests`):** Admin IT (`Maker`) đề xuất điều chỉnh tham số quy chế (hạn mức mượn, số ngày mượn, gia hạn, kỷ luật...) → Chủ thư viện (`Checker`) phê duyệt.

### 2. Kho sách 3 cấp, Bản đồ 2D Mini Map & Kiểm kê QR
* Tách biệt thực thể **Đầu sách (`books`)** và **Bản sao vật lý (`book_copies`)** định danh bằng mã QR độc nhất (`QR-BK-<BookID>-<CopyIndex>`).
* Chuẩn hóa vị trí kho 3 cấp **Phòng – Kệ – Ngăn** kèm **Bản đồ 2D Mini Map** dẫn đường tối ưu (Multi-Book Pick Path).
* **Kiểm kê kho bằng quét QR (`Inventory Audit`):** Quét liên tiếp từng ngăn kệ để tự động phân loại 3 trạng thái: *Đúng vị trí*, *Để nhầm kệ* và *Thiếu/Bất thường trạng thái*.

### 3. Lưu thông thông minh (Smart Counter) & Sổ mượn trả
* **Phiếu mượn online (giữ chỗ 24h)** & **Đặt trước hàng đợi FIFO (giữ chỗ 48h):**
  * Khi sách hết bản sao trên kệ, độc giả xếp hàng FIFO kèm dự báo ngày có sách (**Smart Wait-Time Predictor**).
  * Khi có sách trả về kho, hệ thống tự động nâng người đầu hàng đợi lên trạng thái sẵn sàng (`accepted`), khóa giữ **1 hạn duy nhất 48 giờ** và **cấp sẵn mã QR nhận sách**.
* **Quầy lưu thông Smart Counter:** Hỗ trợ quét Camera **liên tiếp nhiều cuốn sách** và tải ảnh QR; bắt buộc đối soát tem QR bản sao vật lý (`QR-BK-x-y`) trước khi xuất mượn; cấp **Phiếu mượn đối soát (`PM-BRW-...`)** và **Phiếu trả điện tử (`RT-...`)** cho cả phiên trả nhiều cuốn.
* **Sổ Lưu Thông & Đối Soát:** Gồm 5 thẻ KPI bấm lọc nhanh (*Đang mượn, Quá hạn, Tại quầy, Hòm 24/7, Sự cố thiếu sách*) kết hợp bộ lọc chế độ xem (*Sổ giao dịch / Phiếu mượn đối soát / Phiếu trả điện tử*) và xuất báo cáo Excel.

### 4. Hòm Trả Sách 24/7, Trạm Kiosk & Quản lý Sự cố theo SLA
* Độc giả có thể tự ghi nhận trả sách ngoài giờ trên tài khoản cá nhân hoặc tại **Trạm Kiosk công cộng (`/borrow?mode=kiosk`)** do Admin IT vận hành (chỉ cần quét mã QR sách + chụp ảnh minh chứng thả sách, hệ thống tự tra cứu chủ phiếu mượn).
* Buổi sáng, Thủ thư kiểm kê hòm trả: xác nhận nguyên vẹn (chốt trả & giải phóng hạn ngạch), ghi nhận hư hại/mất hoặc khởi tạo quy trình xử lý sự cố thiếu sách theo SLA.

### 5. Kỷ luật mượn phi tài chính (Non-Financial Governance)
* Hệ thống áp dụng cơ chế kỷ luật giáo dục **không thu tiền phạt**: tự động khóa quyền mượn khi có sách quá hạn, tạm ngưng quyền mượn theo bậc quy chế khi trả trễ vượt ân hạn, và lập biên bản yêu cầu bồi hoàn hiện vật đúng ISBN khi làm hư hại/mất sách.

### 6. Hệ thống Gợi ý sách AI lai thích ứng 4 chiều (4-Way Adaptive Hybrid)
* Tự cài đặt hoàn toàn bằng JavaScript ở Backend (không phụ thuộc API LLM bên ngoài, tốc độ `< 5ms` nhờ In-Memory Vector Cache):
  1. **Content-Based Filtering (`tfidfEngine.js` + `nlpService.js`):** Tiền xử lý tiếng Việt (ghép 31 cụm từ ghép, lọc >100 stop-words), TF-IDF có trọng số trường, chuẩn hóa L2 và Cosine Similarity.
  2. **Item-Based Collaborative Filtering (`collaborativeEngine.js`):** Quy đổi cả đánh giá sao (Explicit) và hành vi mượn/gia hạn/đặt trước/hư hại (Implicit) kèm Recency Decay và hệ số chống nhiễu Shrinkage ($\lambda = 1.5$).
  3. **Tìm kiếm ngữ nghĩa tiếng Việt (`semanticEngine.js`):** 10 nhóm khái niệm (`SEMANTIC_CONCEPTS`), so khớp 3 tầng (có dấu / không dấu / token đơn) và nhận diện ý định (`queryIntent`).
  4. **Ngữ cảnh Tâm trạng & Thời lượng (`moodContextEngine.js`):** 8 nhóm tâm trạng, 3 mức thời lượng đọc theo số trang thực tế (`page_count`) và đa dạng hóa MMR.
* **Xử lý Cold-Start & Explainable AI (XAI):** Hộp thoại gợi ý tùy chỉnh sở thích xuất hiện 1 lần đầu cho độc giả mới; ẩn `% Phù hợp` và hiển thị nhãn **`Top nổi bật`** khi chưa có dữ liệu cá nhân; tích hợp hồ sơ **Reading DNA** và bộ **Đo kiểm Offline** (`Precision@5`, `Recall@5`, `Coverage`).

### 7. Báo cáo điều hành, Dự báo tồn kho & Tác vụ tự động
* Phân tích **Đầu sách quá tải (`Hot Stock`)** đề xuất nhập bổ sung và **Sách tồn kho lạnh (`Dead Stock`)** tối ưu không gian kệ.
* **Cron Jobs** tự động dọn dẹp phiếu hết hạn 24h/48h, chuyển lượt hàng đợi FIFO, đồng bộ trạng thái quá hạn và gửi email nhắc hạn trả sách (SMTP).
* **Nhật ký kiểm toán (`Activity Logs`):** Ghi vết Trước/Sau mọi thao tác trọng yếu và hỗ trợ in biên bản khổ A4.

---

## 🛠 Công nghệ sử dụng

| Tầng | Công nghệ & Thư viện chính |
| :--- | :--- |
| **Frontend (`client/`)** | React 19, TypeScript, Vite 7, Tailwind CSS 4.2, Radix UI, React Router DOM 7, TanStack React Query, Axios, Recharts, `html5-qrcode`, `qrcode.react`, `xlsx`, Sonner |
| **Backend (`server/`)** | Node.js 20 LTS, Express 5.2, MySQL 8.0 (`mysql2` Connection Pool), JWT, `bcrypt`, `node-cron`, `nodemailer` |
| **Hạ tầng & DevOps** | Docker Multi-stage Build, Docker Compose, Nginx Reverse Proxy, GitHub Actions CI/CD |

---

## 📂 Cấu trúc thư mục dự án

```text
Automated/
├── client/                         # Frontend SPA (React 19 + TypeScript + Vite)
│   ├── src/
│   │   ├── components/             # UI components, Smart Counter, Drop Box 24/7, Mini Map 2D, Onboarding AI...
│   │   ├── contexts/               # AuthContext, ThemeContext
│   │   ├── hooks/                  # Custom hooks (use-confirm, ...)
│   │   ├── lib/                    # Validators, smart-search, pick-path
│   │   ├── pages/                  # 18 trang giao diện theo 4 Actor
│   │   └── services/               # Axios API client
│   ├── nginx.conf                  # Nginx SPA + Reverse Proxy /api/*
│   └── Dockerfile
├── server/                         # Backend REST API (Node.js 20 + Express 5)
│   ├── config/                     # db.js (Pool), initDb.js (tự động đồng bộ schema & seed)
│   ├── controllers/                # 21 controllers xử lý nghiệp vụ
│   ├── middlewares/                # authMiddleware.js (JWT + RBAC real-time)
│   ├── routes/                     # 20 tệp định tuyến API
│   ├── services/                   # 19 dịch vụ lõi (AI 4 chiều, Maker-Checker, SLA, Cron, Email...)
│   ├── tests/                      # 25 tệp kiểm thử tự động (302 test cases)
│   ├── utils/                      # dateUtils, validators, fileStorage, waitTimePredictor...
│   └── Dockerfile
├── database/
│   └── schema.sql                  # Schema 28 bảng chuẩn 3NF + dữ liệu thực nghiệm
├── docker-compose.yml              # Cấu hình chạy 3 container (MySQL + Server + Client)
├── docker-compose.prod.yml         # Cấu hình triển khai Production qua GHCR
├── deploy.bat / deploy.sh          # Script khởi chạy nhanh với Docker
├── run.bat                         # Script khởi chạy dev trên Windows (không dùng Docker)
└── README.md
```

---

## 🚀 Hướng dẫn cài đặt & khởi chạy

### Cách 1: Chạy nhanh bằng Docker Compose *(Khuyên dùng)*

**Yêu cầu:** Đã cài đặt **Docker Desktop** (Windows/macOS) hoặc Docker Engine + Docker Compose (Linux).

```bash
# 1. Sao chép file cấu hình môi trường (nếu chưa có)
cp .env.example .env

# 2. Build và khởi chạy toàn bộ 3 container (MySQL 8.0 + Backend + Frontend Nginx)
docker compose up -d --build

# 3. Kiểm tra trạng thái container (chờ healthy)
docker compose ps
```

*(Hoặc trên Windows có thể chạy trực tiếp file **`deploy.bat`**).*

| Container | Dịch vụ | Cổng nội bộ | Cổng mặc định trên máy | Truy cập |
| :--- | :--- | :---: | :---: | :--- |
| `smart_library_client` | Nginx + React Vite | `80` | `8088` (`APP_PORT`) | `http://localhost:8088` |
| `smart_library_server` | Node.js Express API | `5000` | `5000` (`BACKEND_PORT`) | `http://localhost:8088/api/health` |
| `smart_library_db` | MySQL 8.0 (`smart_library`) | `3306` | `3308` (`DB_EXTERNAL_PORT`) | `localhost:3308` |

**Các lệnh Docker thường dùng:**
```bash
docker compose logs -f          # Xem log realtime
docker compose down             # Dừng toàn bộ container (giữ dữ liệu DB)
docker compose down -v          # Dừng và reset sạch dữ liệu DB
```

---

### Cách 2: Chạy trực tiếp trên máy (Dev Mode)

**Yêu cầu:** Node.js `>= 20 LTS` và MySQL `8.0`.
1. Tạo database `smart_library` trên MySQL và import `database/schema.sql`.
2. Cấu hình thông tin kết nối DB trong `server/.env`.
3. Chạy **`run.bat`** (Windows) hoặc mở 2 terminal riêng:
   ```bash
   # Terminal 1 — Backend
   cd server && npm install && npm run dev

   # Terminal 2 — Frontend
   cd client && npm install && npm run dev
   ```

---

## 🔐 Tài khoản mặc định (Demo & Kiểm thử 4 Actor)

| Vai trò | Họ và tên | Email | Mật khẩu | Mã thẻ |
| :--- | :--- | :--- | :--- | :--- |
| **Chủ thư viện (`owner`)** | Trần Văn Chủ | `owner@library.com` | `123456` | `LIB-OW-000001` |
| **Quản trị viên IT (`admin`)** | Administrator | `admin@library.com` | `admin123` | `LIB-AD-000001` |
| **Thủ thư (`librarian`)** | Trần Thủ Thư | `librarian@library.com` | `123456` | `LIB-LB-000001` |
| **Độc giả (`reader`)** | Nguyễn Minh A | `reader@library.com` | `123456` | `LIB-RD-100001` |

---

## 🧪 Kiểm thử tự động & CI/CD

### Chạy kiểm thử cục bộ
```bash
# Backend: kiểm tra cú pháp + 302 test cases (25 tệp Node Test Runner)
cd server
npm run lint:syntax
node --test --test-concurrency=1 --test-force-exit tests/*.test.js

# Frontend: kiểm tra kiểu TypeScript + ESLint + Vite Production Build
cd client
npm run typecheck
npm run lint
npm run build
```

### Quy trình CI/CD GitHub Actions (`.github/workflows/ci-cd.yml`)
1. **`server-ci`:** Kiểm tra cú pháp JS và chạy toàn bộ bộ kiểm thử tự động Backend.
2. **`client-ci`:** Chạy `typecheck`, `eslint` và `vite build`.
3. **`docker-ci`:** Build Docker image `server` & `client`, khởi chạy full stack để smoke-test E2E (`/api/health`, `/api/auth/login`, `/api/books`) và đẩy image lên **GHCR** khi merge nhánh chính.
4. **`deploy`:** Tự động triển khai lên VPS qua SSH khi cấu hình đủ GitHub Secrets (`SERVER_HOST`, `SERVER_USER`, `SERVER_SSH_KEY`, `SERVER_PORT`, `DEPLOY_PATH`).

---

*Athenaeum Smart Library — Đồ án Tốt nghiệp Hệ thống Quản lý Thư viện Thông minh.*
