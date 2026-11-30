# BÁO CÁO TỔNG KẾT HỆ THỐNG QUẢN LÝ THƯ VIỆN THÔNG MINH ATHENAEUM

> **Đề tài**: Xây dựng hệ thống quản lý thư viện thông minh Athenaeum tích hợp Động cơ Gợi ý Sách AI đa chiều  
> **Người thực hiện**: Nhà phát triển dự án (Đồ án Tốt nghiệp)  
> **Phiên bản hệ thống**: v5.0-production-ready  
> **Thời điểm tổng kết**: 21/11/2026  

---

## 1. MỤC TIÊU HỆ THỐNG

Dự án **Athenaeum** được xây dựng nhằm hiện đại hóa toàn diện công tác quản trị thư viện số và nâng cao trải nghiệm đọc sách, chuyển đổi từ mô hình quản lý thủ công truyền thống sang hệ sinh thái thư viện thông minh 4.0:

1. **Về mặt quản lý nghiệp vụ**: Tự động hóa quy trình lưu thông sách mượn/trả, ứng dụng mã QR định danh, cơ chế kiểm soát chéo **Maker-Checker** 2 bước chống gian lận, hòm trả sách thông minh 24/7 (**Smart Book Drop**) có đối soát biên bản, và chuyển đổi mô hình kỷ luật từ phạt tiền mặt sang **Kỷ luật lưu thông phi tiền tệ** (tạm ngừng quyền mượn có thời hạn) nhân văn và công bằng.
2. **Về mặt công nghệ AI cốt lõi**: Xây dựng một **Động cơ Gợi ý Sách Thông minh (AI Book Recommendation Engine)** có ứng dụng thuật toán Machine Learning & NLP thực sự: hiểu nội dung sách (TF-IDF), học từ hành vi cộng đồng (Item-Based CF), thấu hiểu câu hỏi tự nhiên của độc giả (Semantic Search), định tuyến theo tâm trạng & thời lượng đọc (Mood & Context), và giải mã bản đồ thói quen cá nhân (**Reading DNA**).

---

## 2. KIẾN TRÚC CÔNG NGHỆ THỰC TẾ

Hệ thống được đóng gói container hóa hoàn chỉnh qua Docker Compose với 3 dịch vụ độc lập:

| Thành phần | Công nghệ sử dụng | Phiên bản | Vai trò trong hệ thống |
| :--- | :--- | :---: | :--- |
| **Frontend Web** | React, TypeScript, Vite, Tailwind CSS, Lucide Icons, Shadcn UI | React 18, Vite 7 | Giao diện Single Page Application (SPA), ngôn ngữ thiết kế kính mờ (Glassmorphism) và chuyển động 2D theo từng Actor. |
| **Reverse Proxy** | Nginx Alpine | Alpine 3.19 | Định tuyến SPA (`try_files $uri /index.html`), nén Gzip, cân bằng tải và Proxy chuyển tiếp `/api/` sang backend. |
| **Backend API** | Node.js, Express | Node 20 LTS | Xử lý logic nghiệp vụ, xác thực JWT, lập lịch tác vụ tự động Node-Cron, thực thi các thuật toán Machine Learning trong bộ nhớ RAM. |
| **Database** | MySQL Server | 8.0 | Cơ sở dữ liệu quan hệ, bảng mã `utf8mb4`, lưu trữ danh mục sách, bản sao, lịch sử mượn trả, kỷ luật và đánh giá. |
| **Container Engine**| Docker & Docker Compose | Compose v2 | Đóng gói môi trường đồng nhất, tự động khởi động lại và kiểm tra tình trạng sức khỏe (`healthcheck`). |

---

## 3. CÁC PHÂN HỆ NGHIỆP VỤ CHÍNH

### 3.1. Phân quyền người dùng đa vai trò (Role-Based Access Control - RBAC)
Hệ thống thiết kế chuẩn hóa cho 3 nhóm đối tượng (Actors):
- **Chủ thư viện / Quản trị viên (Admin)**: Toàn quyền cấu hình tham số kỷ luật lưu thông, quản lý tài khoản nhân sự, giám sát nhật ký kiểm toán (Audit Logs), phê duyệt phiếu mượn cấp cao.
- **Thủ thư (Librarian)**: Quản lý danh mục sách, nhập kho theo lô, tạo phiếu mượn tại quầy, kiểm kê sách từ hòm trả sách thông minh 24/7, xử lý biên bản bồi thường hư hại/mất sách.
- **Độc giả (Reader)**: Tra cứu sách, đăng ký mượn online (giữ chỗ 24h), xếp hàng đặt trước sách hết bản sao, nhận thông báo đa kênh, xem hồ sơ thẻ định danh QR và trải nghiệm hệ thống gợi ý AI.

### 3.2. Quy trình kiểm soát chéo 2 bước (Maker-Checker Workflow)
Ngăn ngừa thất thoát và gian lận sách:
- **Bước 1 (Maker)**: Thủ thư tạo phiếu mượn sách hoặc lập biên bản ghi nhận sách trả từ hòm 24/7.
- **Bước 2 (Checker)**: Quản trị viên kiểm tra tính hợp lệ và phê duyệt điện tử trước khi trạng thái chính thức được cập nhật vào kho.

### 3.3. Hòm trả sách thông minh 24/7 (Smart Book Drop 24/7)
- Cho phép độc giả trả sách ngoài giờ hành chính qua hòm trả sách thông minh kèm chụp ảnh minh chứng tình trạng sách để chốt hạn trả. Thủ thư sẽ đối soát và kiểm kê vật lý nhập kho sau đó.
- Lưu ý: Để tối ưu hóa quy trình vận hành tinh gọn, hệ thống đã lược bỏ khâu trạm quét cổng ra / vé thông hành an ninh, tập trung vào đối soát minh chứng điện tử và trách nhiệm cá nhân qua thẻ định danh QR.

### 3.4. Kỷ luật lưu thông phi tiền tệ (Non-monetary Circulation Discipline)
- Thay thế hoàn toàn hình thức phạt tiền mặt bằng cơ chế tạm ngưng quyền lưu thông mượn sách tương ứng với số ngày trả trễ hạn.
- Tự động khôi phục quyền mượn khi hết thời hạn đình chỉ hoặc khi hoàn tất bồi thường hư hại. Có cơ chế mở khóa sớm kèm lý do kiểm toán dành riêng cho cấp quản lý.

---

## 4. ĐỘNG CƠ GỢI Ý SÁCH AI ĐÃ TRIỂN KHAI

Hệ thống gợi ý sách AI được cấu thành từ 4 trụ cột Machine Learning kết hợp mô hình lai thích ứng 4 chiều (**Adaptive 4-Way Hybrid**):

```mermaid
graph LR
    subgraph "Dữ liệu đầu vào"
        D1["Nội dung sách (Text Metadata)"]
        D2["Lịch sử mượn & Đánh giá (Interactions)"]
        D3["Câu truy vấn tự do (Natural Query)"]
        D4["Tâm trạng & Thời lượng (Mood & Context)"]
    end

    subgraph "Động cơ xử lý (Engines)"
        M1["TF-IDF & Cosine (CBF)"]
        M2["Shrinkage Cosine (Item-Based CF)"]
        M3["Concept Embeddings (Semantic Search)"]
        M4["Taxonomy & MMR (Mood & Context)"]
    end

    D1 --> M1
    D2 --> M2
    D3 --> M3
    D4 --> M4

    subgraph "Hợp nhất & Trình diễn"
        Hybrid["Adaptive 4-Way Hybrid Formula (alpha + beta + gamma + delta = 1.0)"]
        MMR["Đa dạng hóa đề xuất (MMR Reranking)"]
        XAI["Giải thích minh bạch (Explainable AI)"]
        DNA["Hồ sơ gen đọc sách (Reading DNA)"]
    end

    M1 -->|ContentScore| Hybrid
    M2 -->|CollaborativeScore| Hybrid
    M3 -->|SemanticScore| Hybrid
    M4 -->|ContextScore| Hybrid

    Hybrid --> MMR
    MMR --> XAI
    XAI --> DNA
```

### Chi tiết 4 thuật toán:
1. **Content-Based Filtering (CBF)**: Sử dụng NLP tách từ ghép tiếng Việt, tính Smoothed IDF trên 529 cuốn sách, vector chuẩn hóa L2, tính Cosine Similarity dạng tích vô hướng $\mathcal{O}(\min(|A|, |B|))$ siêu tốc.
2. **Item-Based Collaborative Filtering (CF)**: Chuyển đổi tương tác thực tế thành trọng số $R(u, i) \in [0.5, 5.0]$ có suy giảm theo thời gian (Recency decay), ma trận tương đồng Item-Item có Damping Factor $\lambda = 1.5$ triệt tiêu tương quan giả tạo.
3. **Semantic Search**: Ánh xạ câu truy vấn ngôn ngữ tự nhiên vào 12 không gian ý niệm ngữ nghĩa tiếng Việt, chạy hoàn toàn ngoại tuyến không phụ thuộc API bên ngoài.
4. **Mood & Context**: Khớp 8 nhóm nhu cầu đọc và 3 phân loại thời lượng đọc thực tế (`page_count`), áp dụng thuật toán tái sắp xếp MMR tránh thiên vị 1 thể loại.

---

## 5. BẢNG PHÂN LOẠI MỨC ĐỘ HOÀN THIỆN CHỨC NĂNG

| Nhóm chức năng | Tên chức năng | Mức độ hoàn thiện | Mô tả hiện trạng |
| :--- | :--- | :---: | :--- |
| **Gợi ý Sách AI** | Content-Based Filtering (TF-IDF & Cosine) | **Hoàn thành 100%** | Hoạt động chính xác trên 529 đầu sách, có giải thích từ khóa chung. |
| **Gợi ý Sách AI** | Item-Based Collaborative Filtering (CF) | **Hoàn thành 100%** | Tính toán trọng số từ bản ghi thực tế, có Damping factor Shrinkage. |
| **Gợi ý Sách AI** | Tìm kiếm ngữ nghĩa (Semantic Search) | **Hoàn thành 100%** | Nhận diện ý định và khái niệm tự do tiếng Việt có dấu và không dấu. |
| **Gợi ý Sách AI** | Tâm trạng & Thời lượng (Mood & Context) | **Hoàn thành 100%** | 8 thẻ tâm trạng, 4 nút thời lượng, tôn trọng `page_count` thực tế. |
| **Gợi ý Sách AI** | Hồ sơ Gen Đọc Sách (Reading DNA) | **Hoàn thành 100%** | Phân tích trực quan 18 lượt mượn của độc giả, chỉ số Shannon 75%. |
| **Gợi ý Sách AI** | Đa dạng hóa danh mục (MMR Reranking) | **Hoàn thành 100%** | Cân bằng thể loại, chống hiện tượng Filter Bubble. |
| **Gợi ý Sách AI** | Xử lý độc giả mới (Cold Start) | **Hoàn thành 100%** | Tự động chuyển giao trọng số từ CF sang CBF/Context qua modal sở thích. |
| **Nghiệp vụ** | Xác thực & Đổi mật khẩu & RBAC | **Hoàn thành 100%** | JWT bảo mật, phân quyền 3 Actor mượt mà. |
| **Nghiệp vụ** | Mượn / Trả tại quầy & QR định danh | **Hoàn thành 100%** | Tạo phiếu mượn, quét mã thẻ độc giả, in giấy thông hành. |
| **Nghiệp vụ** | Hòm trả sách thông minh 24/7 | **Hoàn thành 100%** | Tải ảnh minh chứng, tạo biên bản kiểm kê đối soát. |
| **Nghiệp vụ** | Kỷ luật lưu thông phi tiền tệ | **Hoàn thành 100%** | Tự động khóa/mở quyền mượn theo ngày trễ hạn, có audit log mở khóa. |
| **Nghiệp vụ** | Đặt trước sách hết bản sao | **Hoàn thành 100%** | Hàng đợi tự động kích hoạt khi có sách trả về kho. |
| **Nghiệp vụ** | Thông báo tự động In-app & Email | **Hoàn thành 100%** | Tiến trình Node-Cron gửi nhắc hạn tự động qua Gmail SMTP. |
| **Dữ liệu sách** | Cập nhật số trang (`page_count`) | **Còn hạn chế** | Cột đã có trong CSDL nhưng thủ thư chưa nhập số trang cho toàn bộ sách cũ. Sách chưa có số trang nhận điểm trung tính an toàn 0.80. |
| **Dữ liệu tương tác**| Quy mô tương tác cộng đồng | **Còn hạn chế** | Hiện có 88 lượt tương tác từ 6 độc giả. Đủ kiểm thử thuật toán nhưng ma trận thưa 97.23%. |
| **Nâng cao** | Vector Embedding học sâu (PhoBERT/SVD) | **Chưa triển khai** | Nằm trong định hướng mở rộng tương lai khi thư viện có hàng chục ngàn độc giả. |

---

## 6. KẾT QUẢ KIỂM THỬ VÀ ĐÁNH GIÁ ĐỊNH LƯỢNG

1. **Kiểm thử tự động (Unit & Integration Tests)**:
   - **59/59 test cases PASSED (100% thành công, 0 thất bại)**.
   - Thời gian thực thi toàn bộ 59 bài test chỉ mất **$145\text{ms}$**.
2. **Đánh giá thuật toán theo giao thức Leave-One-Out Cross-Validation**:
   - **HitRate@10 của mô hình Hybrid đạt $1.0000$ (100%)**: Toàn bộ sách độc giả mượn trong bài kiểm tra đều được đưa vào Top 10 đề xuất.
   - **Chỉ số đa dạng nội bộ (Intra-List Diversity) đạt $0.9175$**: Danh sách đề xuất phong phú, không bị nhàm chán lặp lại 1 thể loại.
   - **Thời gian phản hồi API gợi ý**: Trung bình **$\le 5\text{ms}$** nhờ bộ nhớ đệm In-Memory Micro-Cache.

---

## 7. HƯỚNG PHÁT TRIỂN TIẾP THEO

1. **Bổ sung số trang cho kho sách cũ**: Nhập liệu bổ sung trường `page_count` cho các đầu sách hiện có để tính năng lọc thời lượng đọc phát huy 100% tiềm năng.
2. **Theo dõi tương tác vi mô (Implicit Click Tracking)**: Ghi nhận sự kiện độc giả bấm xem chi tiết hoặc bấm lưu sách vào danh sách quan tâm để cập nhật vector người dùng theo thời gian thực (Real-time Feedback Loop).
3. **Mở rộng mô hình khi tăng trưởng dữ liệu**: Khi số lượng độc giả đạt mốc hàng ngàn người, có thể kết hợp thêm thuật toán phân rã ma trận ẩn (Matrix Factorization - SVD) hoặc mô hình ngôn ngữ lớn (PhoBERT) cho bài toán biểu diễn ngữ nghĩa chuyên sâu.

---

## 8. HƯỚNG DẪN KHỞI CHẠY VÀ VẬN HÀNH DỰ ÁN

### 8.1. Khởi chạy bằng Docker Compose (Khuyên dùng)
```powershell
cd d:\BAITAP\ThucTap_TN\Automated
docker compose up -d
```
Hệ thống sẽ tự động khởi động 3 container:
- Cổng Web Frontend: `http://localhost:8088`
- Cổng Backend API: `http://localhost:5000` (hoặc cổng ngoại vi `5001`)
- Cổng CSDL MySQL: `localhost:3308`

### 8.2. Tài khoản thử nghiệm có sẵn
- **Quản trị viên (Admin)**: `admin@gmail.com` / Mật khẩu: `admin123`
- **Thủ thư (Librarian)**: `thuthu@gmail.com` / Mật khẩu: `123456`
- **Độc giả mượn nhiều (Reader)**: `lien@gmail.com` / Mật khẩu: `123456` (Có 18 lượt mượn thực tế để xem Reading DNA).

### 8.3. Lệnh chạy bộ kiểm thử
```powershell
cd d:\BAITAP\ThucTap_TN\Automated\server
node --test tests/circulationDiscipline.test.js tests/contentBasedRecommendation.test.js tests/collaborativeAndHybrid.test.js tests/semanticSearch.test.js tests/moodContextRecommendation.test.js tests/phase6SystemRobustness.test.js
```

