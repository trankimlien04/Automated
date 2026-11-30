# BẢNG CHECKLIST NGHIỆM THU HỆ THỐNG THƯ VIỆN THÔNG MINH ATHENAEUM

> **Dự án**: Automated – Xây dựng hệ thống quản lý thư viện thông minh Athenaeum  
> **Người thực hiện**: Nhà phát triển dự án (Đồ án Tốt nghiệp)  
> **Môi trường nghiệm thu**: Docker Compose (MySQL 8.0, Node.js Express 20, React 18 Nginx)  
> **Cơ sở dữ liệu thực nghiệm**: `smart_library` (529 đầu sách, 88 lượt tương tác mượn đọc, 6 tài khoản người dùng)  
> **Thời điểm nghiệm thu**: 21/11/2026  

---

## I. HƯỚNG DẪN CHẠY LẠI BỘ KIỂM THỬ NGHIỆM THU

### 1. Kiểm thử tự động toàn diện (59 kịch bản kiểm thử)
Mở terminal tại thư mục backend và chạy lệnh kiểm thử chính thức:
```powershell
cd d:\BAITAP\ThucTap_TN\Automated\server
node --test tests/circulationDiscipline.test.js tests/contentBasedRecommendation.test.js tests/collaborativeAndHybrid.test.js tests/semanticSearch.test.js tests/moodContextRecommendation.test.js tests/phase6SystemRobustness.test.js
```
*Kết quả kỳ vọng*: `tests 59, pass 59, fail 0` trong khoảng `~120 - 150ms`.

### 2. Chạy kịch bản đánh giá chất lượng thuật toán (Benchmark Leave-One-Out)
```powershell
docker exec smart_library_server node /app/scripts/evaluate_recommendations.js
```

---

## II. CHECKLIST 5 THÀNH PHẦN GỢI Ý SÁCH THÔNG MINH (AI RECOMMENDATION)

### 1. Content-Based Filtering (CBF - TF-IDF & Cosine Similarity)

| Mã test | Hạng mục kiểm tra | Các bước thực hiện | Dữ liệu đầu vào thực tế | Kết quả mong đợi | Kết quả thực tế | Trạng thái |
| :--- | :--- | :--- | :--- | :--- | :--- | :---: |
| **CBF-01** | Tiền xử lý NLP tiếng Việt | Chạy hàm `tokenize` và `cleanText` trên văn bản sách | `"Xây dựng thói quen tốt và kỷ luật bản thân"` | Tách đúng cụm từ có nghĩa: `thói_quen`, `kỷ_luật`, `bản_thân`; loại bỏ stopwords `và` | Trả về mảng tokens chuẩn hóa chính xác | **ĐẠT** |
| **CBF-02** | Xây dựng ma trận TF-IDF | Khởi tạo mô hình trên toàn bộ danh mục sách | 529 đầu sách active trong bảng `books` | Tính toán Smoothed IDF, chuẩn hóa L2 cho tất cả vector, độ dài $\|\vec{V}\|_2 = 1.0$ | Ma trận vector 529 chiều sinh thành công, IDF từ hiếm $>$ IDF từ phổ biến | **ĐẠT** |
| **CBF-03** | Tính độ tương đồng Cosine | So sánh vector người dùng với sách ứng viên | Độc giả mượn sách thể loại "Kỹ năng" (Book ID: 3 - Đắc Nhân Tâm) | Các sách cùng chủ đề (Thói quen, Giao tiếp) có điểm tương đồng cao hơn sách khác chủ đề | Điểm Cosine $\in [0, 1]$, trích xuất đúng 5 từ khóa chung giải thích (XAI) | **ĐẠT** |
| **CBF-04** | Tìm sách tương tự (`/similar/:bookId`) | Gọi API `GET /api/recommendations/similar/3` | `bookId = 3` (Đắc Nhân Tâm) | Trả về danh sách sách kỹ năng sống và đàm phán tương tự nhất | Trả về các sách kỹ năng đàm phán, giao tiếp kèm lý do từ khóa chung | **ĐẠT** |
| **CBF-05** | Bộ nhớ đệm In-Memory | Gọi lại API lần 2 sau khi khởi tạo | Truy vấn liên tiếp | Không tính lại TF-IDF từ đầu, phản hồi tức thì $< 5\text{ms}$ | Thời gian xử lý $< 5\text{ms}$, cache hit 100% | **ĐẠT** |

---

### 2. Item-Based Collaborative Filtering (CF)

| Mã test | Hạng mục kiểm tra | Các bước thực hiện | Dữ liệu đầu vào thực tế | Kết quả mong đợi | Kết quả thực tế | Trạng thái |
| :--- | :--- | :--- | :--- | :--- | :--- | :---: |
| **CF-01** | Trọng số tương tác $R(u, i)$ | Tính điểm tương tác từ các sự kiện mượn/đánh giá | - Mượn trả đúng hạn, có gia hạn<br>- Sách hư hại<br>- Đánh giá 5 sao | - Điểm gia hạn $\ge 4.0$<br>- Hư hại $= 1.5$<br>- 5 sao $= 5.0$ | Phản ánh đúng mức độ hài lòng thực tế của người đọc | **ĐẠT** |
| **CF-02** | Hệ số co hẹp Shrinkage | Tính tương đồng Item-Item với $\lambda = 1.5$ | Cặp sách chỉ có 1 độc giả đọc chung vs cặp có 5 độc giả | Cặp có 1 độc giả bị triệt tiêu điểm, cặp có nhiều bạn đọc giữ điểm cao | Damping factor triệt tiêu tương quan giả tạo thành công | **ĐẠT** |
| **CF-03** | Dự đoán mượn chung (`/co-borrowed/:bookId`) | Gọi `GET /api/recommendations/co-borrowed/1` | Sách ID = 1 | Trả về danh sách sách thường mượn cùng kèm số độc giả đọc chung | Trả về đúng các sách trong cụm mượn chung của độc giả | **ĐẠT** |
| **CF-04** | Xử lý Cold Start cho CF | Truy vấn độc giả mới toanh (0 lượt mượn) | Độc giả mới (User ID mới) | Điểm CF tự động bằng 0, không gây lỗi hệ thống | Điểm CF $= 0$, hệ thống chuyển giao trọng số sang CBF | **ĐẠT** |
| **CF-05** | Loại trừ sách đã mượn | Độc giả đã mượn sách A | Lịch sử mượn có sách A | Sách A không xuất hiện lại trong danh sách đề xuất mới | Bộ lọc loại trừ thành công các cuốn đã mượn | **ĐẠT** |

---

### 3. Semantic Search Engine (Tìm kiếm ngữ nghĩa)

| Mã test | Hạng mục kiểm tra | Các bước thực hiện | Dữ liệu đầu vào thực tế | Kết quả mong đợi | Kết quả thực tế | Trạng thái |
| :--- | :--- | :--- | :--- | :--- | :--- | :---: |
| **SEM-01** | Truy vấn có dấu đầy đủ | Gõ câu văn tự nhiên vào thanh tìm kiếm AI | `"tôi muốn tìm sách cải thiện kỹ năng giao tiếp và ứng xử"` | Sách "Đắc Nhân Tâm", "Nghệ Thuật Giao Tiếp" đứng đầu bảng | Trả về chính xác các sách kỹ năng giao tiếp với `semantic_score > 0.85` | **ĐẠT** |
| **SEM-02** | Truy vấn ngắn | Gõ từ khóa ngắn gọn | `"lập trình web"` | Sách lập trình Node.js, React, Web Development đứng đầu | Trả về các sách công nghệ phần mềm và lập trình | **ĐẠT** |
| **SEM-03** | Truy vấn cảm xúc/tâm lý | Gõ câu văn đa ý | `"áp lực công việc, muốn đọc sách nhẹ nhàng để thư giãn"` | Nhận diện đúng ý định chữa lành/thư giãn, đề xuất tản văn, bình yên | Khớp Concept `RELAXATION_HEALING`, đề xuất sách thư giãn tâm hồn | **ĐẠT** |
| **SEM-04** | Truy vấn không dấu & từ đồng nghĩa | Gõ câu không dấu | `"tu tin hon khi noi chuyen"` | Nhận diện ý niệm giao tiếp, tự tin thuyết trình | Trả về sách nghệ thuật nói chuyện trước đám đông | **ĐẠT** |
| **SEM-05** | Truy vấn không liên quan | Gõ nội dung nằm ngoài danh mục | `"cần mua vé máy bay đi du lịch giá rẻ"` | Trả về danh sách rỗng an toàn kèm thông điệp gợi ý tìm kiếm | `recs.length = 0`, hiển thị Empty State lịch sự trên giao diện | **ĐẠT** |

---

### 4. Mood & Context Recommendation (Tâm trạng & Ngữ cảnh)

| Mã test | Hạng mục kiểm tra | Các bước thực hiện | Dữ liệu đầu vào thực tế | Kết quả mong đợi | Kết quả thực tế | Trạng thái |
| :--- | :--- | :--- | :--- | :--- | :--- | :---: |
| **MC-01** | Chọn 1 nhóm tâm trạng | Bấm chọn thẻ tâm trạng trên giao diện | `MOTIVATION_SELF_HELP` | Các sách động lực, thói quen, kỷ luật được ưu tiên lên hàng đầu | Trả về sách phát triển bản thân với `badge: "Đúng tâm trạng đọc"` | **ĐẠT** |
| **MC-02** | Chọn nhiều tâm trạng | Chọn kết hợp 2 thẻ | `CREATIVITY_INSPIRATION` + `BUSINESS_STARTUP` | Ưu tiên các sách khởi nghiệp đổi mới sáng tạo, tư duy kinh doanh | Điểm số hợp nhất, sách chạm cả 2 nhu cầu đạt điểm vượt trội | **ĐẠT** |
| **MC-03** | Lọc theo thời lượng đọc | Bấm nút lọc thời lượng | `quick` ($\le 200$ trang) | Sách có số trang $\le 200$ đạt điểm tối đa $1.0$; sách dày bị trừ điểm | Xếp hạng ưu tiên sách đọc nhanh, tôn trọng số trang thực tế | **ĐẠT** |
| **MC-04** | Sách chưa có số trang (`NULL`) | Kiểm tra tính toán trên sách có `page_count = NULL` | Sách trong DB chưa cập nhật số trang | Nhận điểm trung tính $0.80$, không loại bỏ sách vô căn cứ | `score = 0.80, hasRealPageData = false`, hiển thị nhãn trung tính | **ĐẠT** |
| **MC-05** | Đa dạng hóa danh mục (MMR) | Đề xuất danh sách 12 cuốn khi có nhiều sách cùng thể loại | 12 cuốn sách từ nhiều thể loại | Không cho phép 1 thể loại chiếm quá 3 cuốn liên tiếp trên đầu | Tái phân bổ cân đối, giới thiệu thêm các thể loại bổ trợ | **ĐẠT** |
| **MC-06** | Xem DNA Đọc Sách (`/dna`) | Đăng nhập tài khoản `lien@gmail.com` $\to$ Bấm nút "DNA Đọc Sách" | Độc giả có 18 lượt mượn thực tế | Hiển thị Persona "Độc giả Đa lĩnh vực", biểu đồ 6 thể loại và đa dạng $75\%$ | Hiển thị modal trực quan đúng 100% dữ liệu lịch sử trong MySQL | **ĐẠT** |

---

### 5. Adaptive 4-Way Hybrid Recommendation

| Mã test | Hạng mục kiểm tra | Các bước thực hiện | Dữ liệu đầu vào thực tế | Kết quả mong đợi | Kết quả thực tế | Trạng thái |
| :--- | :--- | :--- | :--- | :--- | :--- | :---: |
| **HYB-01** | Tổng trọng số chuẩn mực | Kiểm tra tổng $\alpha + \beta + \gamma + \delta$ | Mọi kịch bản kết hợp | Tổng trọng số luôn bằng $1.00$ tuyệt đối, điểm $\in [0, 1]$ | $\alpha + \beta + \gamma + \delta = 1.0000$ trong 100% trường hợp | **ĐẠT** |
| **HYB-02** | Chế độ mặc định | Không gõ tìm kiếm, không chọn tâm trạng | Độc giả mượn bình thường | $\alpha = 0.60, \beta = 0.40, \gamma = 0, \delta = 0$ | Kế thừa 100% kết quả Hybrid CBF + CF | **ĐẠT** |
| **HYB-03** | Kết hợp 4 chiều đầy đủ | Có lịch sử + Chọn tâm trạng + Gõ câu hỏi tự nhiên | `lien@gmail.com` + `CAREER_SKILLS` + `"giao tiếp"` | $\gamma = 0.55, \delta = 0.40, \alpha+\beta = 0.05$ | Trả về sách kỹ năng giao tiếp đúng tâm trạng với độ khớp $> 85\%$ | **ĐẠT** |
| **HYB-04** | Xử lý Cold Start người mới | Độc giả mới chọn sở thích hoặc ngữ cảnh | Tài khoản mới tạo | Trọng số CF tự động dồn sang Content/Context, không tụt điểm | Điểm đề xuất đạt $75 - 90\%$, không bị lỗi chia cho 0 | **ĐẠT** |
| **HYB-05** | Minh bạch thuật toán (XAI) | Bấm vào chi tiết cuốn sách trên giao diện | Bất kỳ sách đề xuất nào | Hiển thị badge lý do, thanh phần trăm khớp và chi tiết 4 trọng số | Dialog chi tiết hiển thị đầy đủ $\alpha, \beta, \gamma, \delta$ và lý do AI | **ĐẠT** |

---

## III. CHECKLIST CÁC CHỨC NĂNG NGHIỆP VỤ THƯ VIỆN KHÁC

| Mã test | Phân hệ nghiệp vụ | Các bước thực hiện | Dữ liệu mẫu | Kết quả mong đợi | Kết quả thực tế | Trạng thái |
| :--- | :--- | :--- | :--- | :--- | :--- | :---: |
| **NV-01** | Xác thực & Phân quyền RBAC | Đăng nhập tài khoản Reader, Librarian, Admin | `lien@gmail.com` / `123456` | Cấp JWT Token, phân chia chính xác quyền hạn trên giao diện | Giao diện hiển thị đúng menu theo Actor, chặn truy cập trái phép | **ĐẠT** |
| **NV-02** | Tra cứu danh mục sách | Tìm kiếm theo tên sách, tác giả, thể loại tại `/books` | Từ khóa: `"Mắt Biếc"` | Hiển thị kết quả tìm kiếm kèm số lượng bản sao khả dụng | Tìm kiếm tức thì, lọc thể loại mượt mà | **ĐẠT** |
| **NV-03** | Đăng ký mượn trực tuyến | Độc giả bấm mượn sách có sẵn bản sao | Sách có `available_copies > 0` | Tạo yêu cầu giữ chỗ trực tuyến có thời hạn 24 giờ | Bản ghi lưu vào `borrow_requests` trạng thái `pending` | **ĐẠT** |
| **NV-04** | Quy trình Maker-Checker | Thủ thư tạo phiếu mượn $\to$ Quản trị viên phê duyệt | Mã bản sao `BC-000001` | Phiếu mượn phải qua 2 bước duyệt mới chuyển sang trạng thái đang mượn | Đảm bảo tính minh bạch, chống gian lận thủ thư | **ĐẠT** |
| **NV-05** | Hòm trả sách thông minh 24/7 | Độc giả thả sách vào hòm ngoài giờ hành chính | Chụp ảnh bằng chứng + Mã sách | Hệ thống ghi nhận trạng thái `returned_drop_box`, tạo biên bản kiểm kê | Thủ thư kiểm kê và đối soát thành công | **ĐẠT** |
| **NV-06** | Kỷ luật lưu thông phi tiền tệ | Độc giả trả sách trễ hạn | Trả trễ 4 ngày | Tạm ngừng quyền mượn 4 ngày thay vì phạt tiền mặt | Trạng thái tài khoản chuyển sang `Lưu thông bị tạm ngưng` | **ĐẠT** |
| **NV-07** | Đặt trước sách hết bản sao | Độc giả đặt trước sách có `available_copies = 0` | Sách đang được mượn hết | Xếp hàng vào danh sách chờ (Queue Waiting) | Tự động thông báo khi có người trả sách | **ĐẠT** |
| **NV-08** | Thông báo nhắc hạn tự động | Tiến trình Cron Job kiểm tra lúc 08:00 sáng | Phiếu mượn sắp đến hạn trong 2 ngày | Gửi thông báo In-app và Email SMTP tự động | Tiến trình Node-Cron kích hoạt đúng giờ, không lỗi IO | **ĐẠT** |

---

## IV. HƯỚNG DẪN NGHIỆM THU TRỰC TIẾP TRÊN TRÌNH DUYỆT

1. **Khởi động hệ thống**: Đảm bảo 3 Docker container đang chạy (`docker compose ps`):
   - `smart_library_client`: Cổng `8088` (Nginx + React Frontend).
   - `smart_library_server`: Cổng `5000` (Node.js API Backend).
   - `smart_library_db`: Cổng `3308` (MySQL 8.0).
2. **Đăng nhập**: Mở trình duyệt truy cập `http://localhost:8088/login`
   - Độc giả: `lien@gmail.com` / `123456`
   - Thủ thư: `thuthu@gmail.com` / `123456`
   - Quản trị viên: `admin@gmail.com` / `admin123`
3. **Thao tác kiểm thử tính năng Gợi ý AI**:
   - Truy cập trang **Gợi ý AI** (`/recommendations`).
   - Kiểm tra hiển thị 8 thẻ tâm trạng, 4 nút thời lượng đọc và ô tìm kiếm ngôn ngữ tự nhiên.
   - Bấm nút **DNA Đọc Sách** $\to$ Kiểm tra tính chính xác của dữ liệu 18 lượt mượn thực tế.
   - Thử nghiệm các thao tác: bấm chọn thẻ, đổi thẻ, bỏ chọn, gõ câu truy vấn $\to$ Xác nhận danh sách gợi ý phản hồi tức thời.
   - Bấm vào một cuốn sách bất kỳ $\to$ Xem giải thích AI minh bạch (XAI) với 4 trọng số toán học thực tế.

