const test = require('node:test');
const assert = require('node:assert/strict');
const semanticEngine = require('../services/semanticEngine');
const hybridEngine = require('../services/hybridEngine');
const tfidfEngine = require('../services/tfidfEngine');
const collaborativeEngine = require('../services/collaborativeEngine');

// Dữ liệu sách giả lập chuẩn hóa phục vụ kiểm thử Semantic Search
const MOCK_SEMANTIC_BOOKS = [
    {
        id: 201,
        title: 'Đắc Nhân Tâm',
        category_name: 'Kỹ năng & Phát triển',
        category_id: 4,
        author_name: 'Dale Carnegie',
        author_id: 31,
        description: 'Nghệ thuật giao tiếp, thấu hiểu tâm lý và đối nhân xử thế thành công trong cuộc sống và công việc.'
    },
    {
        id: 202,
        title: 'Khéo Ăn Nói Sẽ Có Được Thiên Hạ',
        category_name: 'Kỹ năng & Phát triển',
        category_id: 4,
        author_name: 'Trác Nhã',
        author_id: 32,
        description: 'Bí quyết nói chuyện cuốn hút, tự tin giao tiếp trước đám đông và nghệ thuật thuyết phục người khác.'
    },
    {
        id: 203,
        title: 'Bước Chậm Lại Giữa Thế Gian Vội Vã',
        category_name: 'Kỹ năng & Phát triển',
        category_id: 4,
        author_name: 'Hae Min',
        author_id: 33,
        description: 'Những bài học nhẹ nhàng giúp chữa lành tâm hồn, xoa dịu áp lực công việc và tìm lại sự bình yên trong tâm trí.'
    },
    {
        id: 204,
        title: 'Lập trình Node.js & React Thực Chiến',
        category_name: 'Khoa học & Công nghệ',
        category_id: 2,
        author_name: 'Dev Pro',
        author_id: 34,
        description: 'Hướng dẫn học lập trình web hiện đại từ cơ bản đến nâng cao, xây dựng ứng dụng full-stack Express và React.'
    },
    {
        id: 205,
        title: 'Nhà Đầu Tư Thông Minh',
        category_name: 'Kinh tế & Quản trị',
        category_id: 3,
        author_name: 'Benjamin Graham',
        author_id: 35,
        description: 'Quản lý tài chính cá nhân, triết lý đầu tư giá trị chứng khoán và kinh doanh dành cho người mới bắt đầu.'
    },
    {
        id: 206,
        title: 'Sách Rỗng Thiếu Mô Tả',
        category_name: 'Chưa phân loại',
        category_id: null,
        author_name: '',
        author_id: null,
        description: '' // Sách thiếu thông tin mô tả
    }
];

// Khởi tạo các mô hình
semanticEngine.buildModel(MOCK_SEMANTIC_BOOKS);
tfidfEngine.buildModel(MOCK_SEMANTIC_BOOKS);

// ============================================================================
// TEST 1: TRUY VẤN TIẾNG VIỆT CÓ DẤU
// ============================================================================

test('Semantic Search 1: Truy vấn tiếng Việt có dấu về giao tiếp và ứng xử', () => {
    const query = 'Tôi muốn tìm sách giúp cải thiện kỹ năng giao tiếp và ứng xử';
    const result = semanticEngine.searchByQuery(query, { limit: 3 });

    assert.ok(result.results.length > 0, 'Phải tìm thấy sách');
    assert.equal(result.queryIntent, 'Giao tiếp & Ứng xử', 'Ý định nhận diện phải là Giao tiếp & Ứng xử');
    
    const topBookIds = result.results.map(r => r.book_id);
    assert.ok(topBookIds.includes(201) || topBookIds.includes(202), 'Top kết quả phải chứa Đắc Nhân Tâm hoặc Khéo Ăn Nói');
    assert.ok(result.results[0].semantic_score > 0.4, 'Semantic score phải cao');
});

// ============================================================================
// TEST 2: TRUY VẤN NGẮN (SHORT QUERY)
// ============================================================================

test('Semantic Search 2: Truy vấn ngắn (lập trình web)', () => {
    const query = 'lập trình web';
    const result = semanticEngine.searchByQuery(query, { limit: 3 });

    assert.ok(result.results.length > 0, 'Phải có kết quả cho truy vấn ngắn');
    assert.equal(result.results[0].book_id, 204, 'Sách đầu bảng phải là cuốn Lập trình Node.js & React');
    assert.ok(result.results[0].semantic_score > 0.45, 'Điểm tương đồng ngữ nghĩa phải cao');
});

// ============================================================================
// TEST 3: TRUY VẤN DÀI CÓ NHIỀU Ý (LONG MULTI-INTENT QUERY)
// ============================================================================

test('Semantic Search 3: Truy vấn dài có nhiều ý (áp lực công việc, sách nhẹ nhàng thư giãn)', () => {
    const query = 'Tôi đang áp lực công việc, muốn đọc sách nhẹ nhàng để thư giãn và chữa lành tâm hồn';
    const result = semanticEngine.searchByQuery(query, { limit: 3 });

    assert.ok(result.results.length > 0);
    assert.equal(result.queryIntent, 'Thư giãn, Giảm stress & Chữa lành');
    assert.equal(result.results[0].book_id, 203, 'Sách đầu bảng phải là cuốn Bước Chậm Lại Giữa Thế Gian Vội Vã');
    assert.ok(result.results[0].semantic_score > 0.5, 'Semantic score phải vượt 0.5');
});

// ============================================================================
// TEST 4: TỪ ĐỒNG NGHĨA HOẶC KHÔNG DẤU (SYNONYMS & DIACRITICS ROBUSTNESS)
// ============================================================================

test('Semantic Search 4: Truy vấn không dấu và dùng từ đồng nghĩa ("tu tin hon khi noi chuyen")', () => {
    // "tu tin hon khi noi chuyen" -> không dấu, đồng nghĩa với "giao tiếp tự tin"
    const query = 'toi muon tim sach giup tu tin hon khi noi chuyen truoc dam dong';
    const result = semanticEngine.searchByQuery(query, { limit: 3 });

    assert.ok(result.results.length > 0, 'Phải xử lý được câu tiếng Việt không dấu');
    assert.ok([201, 202].includes(result.results[0].book_id), 'Phải tìm thấy sách nói chuyện / giao tiếp');
});

// ============================================================================
// TEST 5: TRUY VẤN KHÔNG CÓ SÁCH PHÙ HỢP (IRRELEVANT / OUT-OF-DOMAIN QUERY)
// ============================================================================

test('Semantic Search 5: Truy vấn không liên quan đến sách trong thư viện', () => {
    const query = 'mua trà sữa trân châu đường đen quán nào ngon giá rẻ';
    const result = semanticEngine.searchByQuery(query, { minSimilarity: 0.20 });

    assert.equal(result.results.length, 0, 'Truy vấn không liên quan phải trả về rỗng, không được gán nhãn tùy tiện');
});

// ============================================================================
// TEST 6: SÁCH THIẾU MÔ TẢ HOẶC THIẾU THÔNG TIN
// ============================================================================

test('Semantic Search 6: Xử lý an toàn sách thiếu mô tả (cuốn 206)', () => {
    const bookVec = semanticEngine.cache.bookVectors.get(206);
    assert.ok(bookVec instanceof Map, 'Vector của sách thiếu mô tả vẫn phải được tạo an toàn');

    // Tìm kiếm bình thường không bị crash
    const result = semanticEngine.searchByQuery('quản lý tài chính cho người mới bắt đầu');
    assert.ok(result.results.length > 0);
    assert.equal(result.results[0].book_id, 205, 'Sách số 1 phải là Nhà Đầu Tư Thông Minh');
});

// ============================================================================
// TEST 7: DỰ PHÒNG AN TOÀN KHI THIẾU DỊCH VỤ EMBEDDING (FALLBACK)
// ============================================================================

test('Semantic Search 7: Động cơ Native Semantic hoạt động độc lập không phụ thuộc mạng ngoại vi', () => {
    const query = 'học quản lý tiền và đầu tư tài chính';
    const embedResult = semanticEngine.embedText(query);

    assert.ok(embedResult.vector.size > 0, 'Vector được trích xuất thành công');
    assert.equal(embedResult.dominantConcepts[0].id, 'FINANCE_INVESTMENT', 'Ý niệm chủ đạo là FINANCE_INVESTMENT');
});

// ============================================================================
// TEST 8: ĐỘC GIẢ CHƯA CÓ LỊCH SỬ MƯỢN (COLD START + SEMANTIC SEARCH)
// ============================================================================

test('Hybrid 3-Way 8: Độc giả mới (Cold Start) khi có câu truy vấn thì 100% trọng số dồn về Semantic Search', () => {
    const contentScore = 0;      // 0 lịch sử mượn
    const collaborativeScore = 0; // 0 tương tác cộng đồng
    const semanticScore = 0.82;   // Khớp câu hỏi của độc giả

    const { hybridScore, effectiveGamma, effectiveAlpha, effectiveBeta, primarySource } = hybridEngine.combineScores({
        contentScore,
        collaborativeScore,
        semanticScore
    });

    assert.equal(effectiveGamma, 1.0, 'gamma_eff phải đạt 1.0 để đáp ứng tức thì mong muốn của độc giả mới');
    assert.equal(effectiveAlpha, 0.0, 'alpha_eff = 0');
    assert.equal(effectiveBeta, 0.0, 'beta_eff = 0');
    assert.equal(hybridScore, 0.82, 'Điểm số giữ nguyên theo điểm ngữ nghĩa');
    assert.equal(primarySource, 'semantic_direct');
});

// ============================================================================
// TEST 9: ĐỘC GIẢ CÓ LỊCH SỬ PHONG PHÚ (SEMANTIC + CONTENT + COLLABORATIVE)
// ============================================================================

test('Hybrid 3-Way 9: Độc giả có lịch sử phong phú kết hợp cả 3 nguồn (Semantic + Content + CF)', () => {
    const contentScore = 0.65;
    const collaborativeScore = 0.70;
    const semanticScore = 0.85;
    const coReadersCount = 3;

    const { hybridScore, effectiveGamma, effectiveAlpha, effectiveBeta, primarySource } = hybridEngine.combineScores({
        contentScore,
        collaborativeScore,
        semanticScore,
        coReadersCount
    });

    assert.equal(primarySource, 'semantic_hybrid', 'Nguồn gợi ý là semantic_hybrid');
    assert.ok(effectiveGamma > 0.50, `gamma_eff (${effectiveGamma}) phải ưu tiên nhu cầu tìm kiếm`);
    assert.ok(effectiveAlpha > 0.20, `alpha_eff (${effectiveAlpha}) giữ vai trò bổ trợ`);
    assert.ok(effectiveBeta > 0.15, `beta_eff (${effectiveBeta}) giữ vai trò bổ trợ`);
    assert.ok(hybridScore > 0.75, 'Điểm tổng hợp 3 chiều phải cao và cân bằng');
});

// ============================================================================
// TEST 10: XUẤT LÝ DO MINH BẠCH (XAI) CHO SEMANTIC SEARCH
// ============================================================================

test('Hybrid 3-Way 10: Sinh lý do đề xuất minh bạch (XAI) khi có Semantic Search', () => {
    const explanations = hybridEngine.generateExplanations({
        book: MOCK_SEMANTIC_BOOKS[0], // Đắc Nhân Tâm
        semanticScore: 0.78,
        semanticData: { matched_concept: 'Giao tiếp & Ứng xử', common_features: [{ name: 'Giao tiếp & Ứng xử' }] },
        contentScore: 0.50,
        ratingNum: 4.8
    });

    assert.ok(explanations.badge.includes('Khớp nhu cầu') || explanations.badge.includes('ngữ nghĩa'));
    assert.ok(explanations.primaryReason.includes('Giao tiếp & Ứng xử') || explanations.primaryReason.includes('nhu cầu'));
    assert.ok(explanations.matchReasons.length > 0);
});

