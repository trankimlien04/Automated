const test = require('node:test');
const assert = require('node:assert/strict');
const collaborativeEngine = require('../services/collaborativeEngine');
const hybridEngine = require('../services/hybridEngine');
const tfidfEngine = require('../services/tfidfEngine');

// Dữ liệu sách giả lập chuẩn hóa cho kiểm thử
const MOCK_BOOKS = [
    {
        id: 101,
        title: 'Lập trình Node.js & React Thực Chiến',
        category_name: 'Khoa học & Công nghệ',
        category_id: 2,
        author_name: 'Tech Author',
        author_id: 21,
        description: 'Hướng dẫn xây dựng hệ thống web hiện đại bằng Express, React và MySQL cơ sở dữ liệu.'
    },
    {
        id: 102,
        title: 'Clean Code - Nghệ thuật viết mã sạch',
        category_name: 'Khoa học & Công nghệ',
        category_id: 2,
        author_name: 'Robert C. Martin',
        author_id: 22,
        description: 'Kỹ năng lập trình phần mềm, thiết kế cấu trúc hàm, refactoring và viết mã nguồn chất lượng.'
    },
    {
        id: 103,
        title: 'Học Sâu và Trí Tuệ Nhân Tạo',
        category_name: 'Khoa học & Công nghệ',
        category_id: 2,
        author_name: 'AI Scientist',
        author_id: 23,
        description: 'Mô hình học máy, mạng nơ-ron tích chập và xử lý ngôn ngữ tự nhiên hiện đại.'
    },
    {
        id: 104,
        title: 'Đắc Nhân Tâm',
        category_name: 'Kỹ năng & Phát triển',
        category_id: 4,
        author_name: 'Dale Carnegie',
        author_id: 24,
        description: 'Nghệ thuật giao tiếp, thấu hiểu tâm lý và đối nhân xử thế thành công trong cuộc sống.'
    },
    {
        id: 105,
        title: 'Atomic Habits - Thay Đổi Tí Hon',
        category_name: 'Kỹ năng & Phát triển',
        category_id: 4,
        author_name: 'James Clear',
        author_id: 25,
        description: 'Xây dựng thói quen tốt và kỷ luật mỗi ngày để thay đổi cuộc đời và công việc.'
    },
    {
        id: 106,
        title: 'Sách Mới Chưa Ai Mượn (Brand New)',
        category_name: 'Văn học',
        category_id: 1,
        author_name: 'Tác Giả Mới',
        author_id: 26,
        description: 'Tác phẩm văn học mới nhập về kho thư viện sáng nay.'
    }
];

// Khởi tạo trước mô hình TF-IDF
tfidfEngine.buildModel(MOCK_BOOKS);

// ============================================================================
// TEST 1: TÍNH ĐIỂM TƯƠNG TÁC R(u, i) THỰC TẾ
// ============================================================================

test('CF Interaction Weighting: Đánh giá sao 5★ và gia hạn mượn có điểm cao hơn sách bị hư hại/trả muộn', () => {
    const interaction5Star = collaborativeEngine.calculateInteractionScore({
        rating: 5,
        is_verified_reader: true,
        type: 'borrow'
    });

    const interactionDamaged = collaborativeEngine.calculateInteractionScore({
        type: 'borrow',
        return_condition: 'damaged',
        borrow_status: 'returned'
    });

    const interactionRenewal = collaborativeEngine.calculateInteractionScore({
        type: 'borrow',
        borrow_status: 'returned',
        renewal_count: 2
    });

    assert.ok(interaction5Star >= 5.0, 'Độc giả đánh giá 5★ xác thực phải đạt điểm tối đa (5.0)');
    assert.ok(interactionDamaged <= 2.0, 'Sách bị trả hư hại phải có điểm thấp (<= 2.0)');
    assert.ok(interactionRenewal > 4.0, 'Mượn có gia hạn nhiều lần phải đạt điểm cao (> 4.0)');
    assert.ok(interaction5Star > interactionDamaged, '5 sao phải cao hơn sách bị làm hỏng');
});

// ============================================================================
// TEST 2: CÓ ĐỦ DỮ LIỆU TỪ NHIỀU ĐỘC GIẢ (ITEM-BASED CO-OCCURRENCE)
// ============================================================================

test('CF Model: Nhiều độc giả cùng mượn cặp sách (101 & 102) thì độ tương đồng CF phải cao', () => {
    // Giả lập 3 độc giả: U1, U2, U3 đều mượn cả 101 và 102
    // Chỉ có U1 mượn 104 (Đắc Nhân Tâm)
    const mockInteractions = [
        { user_id: 1, book_id: 101, type: 'borrow', rating: 5 },
        { user_id: 1, book_id: 102, type: 'borrow', rating: 5 },
        { user_id: 1, book_id: 104, type: 'borrow', rating: 4 },

        { user_id: 2, book_id: 101, type: 'borrow', rating: 4.5 },
        { user_id: 2, book_id: 102, type: 'borrow', rating: 4.5 },

        { user_id: 3, book_id: 101, type: 'borrow', rating: 5 },
        { user_id: 3, book_id: 102, type: 'borrow', rating: 5 },
        { user_id: 3, book_id: 103, type: 'borrow', rating: 4 }
    ];

    const model = collaborativeEngine.buildModel(mockInteractions);
    assert.equal(model.totalUniqueUsers, 3, 'Tổng số độc giả mô hình hóa là 3');

    // Kiểm tra tương quan giữa 101 và 102
    const sims101 = collaborativeEngine.getCoBorrowedBooks(101);
    assert.ok(sims101.length > 0, 'Phải có sách cùng mượn với cuốn 101');
    assert.equal(sims101[0].target_book_id, 102, 'Sách tương đồng CF số 1 của 101 phải là 102 (Clean Code)');
    assert.equal(sims101[0].co_readers_count, 3, 'Số độc giả cùng mượn phải là 3');
    assert.ok(sims101[0].similarity > 0.4, 'Độ tương đồng sau shrinkage phải cao');
});

// ============================================================================
// TEST 3: ĐỘC GIẢ CÓ LỊCH SỬ PHONG PHÚ ĐƯỢC GỢI Ý CHÍNH XÁC
// ============================================================================

test('CF Prediction: Độc giả mới U4 chỉ mới mượn cuốn 101 thì CF phải đề xuất cuốn 102', () => {
    const user4History = [{ book_id: 101, score: 5.0 }];
    const predictions = collaborativeEngine.predictForUser(4, user4History, { excludeBookIds: new Set([101]) });

    assert.ok(predictions.has(102), 'Dự đoán phải chứa cuốn 102');
    const pred102 = predictions.get(102);
    assert.ok(pred102.collaborative_score > 0.6, 'Điểm cộng tác cho 102 phải cao');
    assert.equal(pred102.anchor_book_id, 101, 'Cuốn sách mỏ neo gợi ý phải là cuốn 101');
});

// ============================================================================
// TEST 4: ĐỘC GIẢ MỚI CHƯA CÓ LỊCH SỬ (COLD-START CF)
// ============================================================================

test('Cold Start: Độc giả mới (0 lịch sử mượn) thì CollaborativeScore = 0', () => {
    const predictions = collaborativeEngine.predictForUser(999, [], { excludeBookIds: new Set() });
    assert.equal(predictions.size, 0, 'Độc giả 0 lịch sử mượn không thể tạo dự đoán CF giả tạo');
});

// ============================================================================
// TEST 5: SÁCH MỚI CHƯA CÓ LƯỢT MƯỢN (NEW ITEM COLD-START)
// ============================================================================

test('New Item: Sách 106 chưa có lượt mượn nào thì không có điểm CF nhưng vẫn có điểm Content-Based', () => {
    const userVec = tfidfEngine.buildUserProfileVector([{ book_id: 101, rating: 5 }]);
    const vec106 = tfidfEngine.cache.bookVectors.get(106);

    const contentSim = tfidfEngine.computeCosineSimilarity(userVec, vec106).similarity;
    const cfPreds = collaborativeEngine.predictForUser(1, [{ book_id: 101, score: 5 }]);

    assert.ok(!cfPreds.has(106), 'Sách mới chưa ai mượn không có điểm CF');

    // Thử kết hợp điểm qua Hybrid Engine
    const { hybridScore, effectiveAlpha, effectiveBeta, primarySource } = hybridEngine.combineScores({
        contentScore: 0.25,
        collaborativeScore: 0,
        coReadersCount: 0
    });

    assert.equal(effectiveAlpha, 1.0, 'Khi không có CF, toàn bộ trọng số chuyển về Content-Based (alpha = 1.0)');
    assert.equal(effectiveBeta, 0.0, 'beta = 0.0');
    assert.equal(hybridScore, 0.25, 'Điểm hybrid bảo toàn trọn vẹn điểm contentScore');
    assert.equal(primarySource, 'content_based');
});

// ============================================================================
// TEST 6: HYBRID SCORING KHI CÓ CẢ HAI TÍN HIỆU
// ============================================================================

test('Hybrid Scoring: Khi có cả Content và Collaborative, điểm Hybrid phản ánh cả hai nguồn', () => {
    const { hybridScore, effectiveAlpha, effectiveBeta, primarySource } = hybridEngine.combineScores({
        contentScore: 0.80,
        collaborativeScore: 0.70,
        coReadersCount: 4,
        config: { alpha: 0.60, beta: 0.40 }
    });

    assert.equal(primarySource, 'hybrid');
    assert.ok(effectiveBeta > 0.35, 'effectiveBeta phải đáng kể');
    assert.ok(effectiveAlpha > 0.40, 'effectiveAlpha phải đáng kể');
    assert.ok(hybridScore > 0.70 && hybridScore < 0.80, `HybridScore (${hybridScore}) phải nằm giữa 0.70 và 0.80`);
});

// ============================================================================
// TEST 7: LOẠI BỎ SÁCH ĐÃ MƯỢN HOẶC KHÔNG HỢP LỆ
// ============================================================================

test('Exclusion: Độc giả đã mượn cuốn 101 và 102 thì không đề xuất lại chính cuốn đó', () => {
    const userHistory = [{ book_id: 101, score: 5 }, { book_id: 102, score: 5 }];
    const excludeSet = new Set([101, 102]);

    const preds = collaborativeEngine.predictForUser(1, userHistory, { excludeBookIds: excludeSet });
    assert.ok(!preds.has(101), 'Không đề xuất lại cuốn 101');
    assert.ok(!preds.has(102), 'Không đề xuất lại cuốn 102');
});

// ============================================================================
// TEST 8: DỮ LIỆU TƯƠNG TÁC BỊ TRÙNG HOẶC LỖI
// ============================================================================

test('Robustness: Dữ liệu tương tác bị trùng bản ghi hoặc rác vẫn được xử lý an toàn', () => {
    const dirtyInteractions = [
        { user_id: 1, book_id: 101, type: 'borrow', rating: 3 },
        { user_id: 1, book_id: 101, type: 'borrow', rating: 5 }, // Trùng với điểm cao hơn
        { user_id: null, book_id: 102 }, // Dữ liệu rác thiếu user_id
        { user_id: 2, book_id: null },   // Dữ liệu rác thiếu book_id
        { user_id: 2, book_id: 101, type: 'borrow', rating: 'invalid_rating' } // Điểm chuỗi
    ];

    const model = collaborativeEngine.buildModel(dirtyInteractions);
    assert.equal(model.userItemMap.get(1).get(101), 5, 'Bản ghi trùng phải lấy điểm hợp lệ cao nhất');
    assert.ok(!model.userItemMap.has(null), 'Không chứa user null');
});

// ============================================================================
// TEST 9: CHỈ SỐ ĐÁNH GIÁ THỰC NGHIỆM (PRECISION, RECALL, COVERAGE, DIVERSITY)
// ============================================================================

test('Offline Evaluation: Tính toán Precision@K, Recall@K, Coverage và Diversity chính xác', () => {
    const recIds = [101, 102, 103, 104, 105];
    const groundTruth = new Set([102, 103]); // Người dùng thực sự mượn 102 và 103
    const totalCatalog = 10;

    const evalResult = hybridEngine.evaluateRecommendations(recIds, groundTruth, totalCatalog, tfidfEngine.cache.bookVectors);

    // K = 5, hits = 2 -> Precision@5 = 2/5 = 0.4
    // groundTruthSize = 2, hits = 2 -> Recall@5 = 2/2 = 1.0
    // coverage = 5 / 10 = 0.5
    assert.equal(evalResult.precision, 0.4, 'Precision@5 phải bằng 0.4');
    assert.equal(evalResult.recall, 1.0, 'Recall@5 phải bằng 1.0');
    assert.equal(evalResult.coverage, 0.5, 'Coverage phải bằng 0.5');
    assert.ok(evalResult.diversity >= 0.0 && evalResult.diversity <= 1.0, 'Diversity phải trong khoảng [0, 1]');
});

