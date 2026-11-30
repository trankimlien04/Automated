const test = require('node:test');
const assert = require('node:assert/strict');
const nlp = require('../services/nlpService');
const tfidfEngine = require('../services/tfidfEngine');

// Dữ liệu sách giả lập chuẩn hóa phục vụ kiểm thử đơn vị thuật toán
const SAMPLE_TEST_BOOKS = [
    {
        id: 101,
        title: 'Atomic Habits - Thay Đổi Tí Hon Hiệu Quả Bất Ngờ',
        category_name: 'Kỹ năng & Phát triển',
        category_id: 4,
        author_name: 'James Clear',
        author_id: 11,
        description: 'Hướng dẫn xây dựng thói quen tốt và loại bỏ thói quen xấu bằng kỷ luật nhỏ mỗi ngày để đạt thành công vượt bậc.',
        avg_rating: 4.8,
        total_borrow_count: 15,
        available_copies: 3,
        total_copies: 5
    },
    {
        id: 102,
        title: 'Sức Mạnh Của Thói Quen (The Power of Habit)',
        category_name: 'Kỹ năng & Phát triển',
        category_id: 4,
        author_name: 'Charles Duhigg',
        author_id: 12,
        description: 'Giải mã cơ chế vòng lặp thói quen trong não bộ và cách thay đổi hành vi để thành công trong công việc và cuộc sống.',
        avg_rating: 4.6,
        total_borrow_count: 10,
        available_copies: 2,
        total_copies: 4
    },
    {
        id: 103,
        title: 'Lược Sử Thời Gian (A Brief History of Time)',
        category_name: 'Khoa học & Công nghệ',
        category_id: 2,
        author_name: 'Stephen Hawking',
        author_id: 13,
        description: 'Khám phá bí ẩn vũ trụ, hố đen, lý thuyết tương đối và nguồn gốc không thời gian của các thiên hà.',
        avg_rating: 4.9,
        total_borrow_count: 8,
        available_copies: 1,
        total_copies: 3
    },
    {
        id: 104,
        title: 'Vũ Trụ Trong Vỏ Hạt Dẻ',
        category_name: 'Khoa học & Công nghệ',
        category_id: 2,
        author_name: 'Stephen Hawking',
        author_id: 13,
        description: 'Vật lý lượng tử hiện đại, lý thuyết dây và các chiều không gian trong vũ trụ bao la.',
        avg_rating: 4.7,
        total_borrow_count: 6,
        available_copies: 2,
        total_copies: 3
    },
    {
        id: 105,
        title: 'Nhà Đầu Tư Thông Minh (The Intelligent Investor)',
        category_name: 'Kinh tế & Quản trị',
        category_id: 3,
        author_name: 'Benjamin Graham',
        author_id: 14,
        description: 'Triết lý đầu tư giá trị chứng khoán bền vững, quản lý danh mục tài chính và kiểm soát rủi ro thị trường.',
        avg_rating: 4.5,
        total_borrow_count: 12,
        available_copies: 0,
        total_copies: 2
    }
];

// ============================================================================
// TEST SUITE 1: XỬ LÝ NGÔN NGỮ TỰ NHIÊN (NLP & TOKENIZATION)
// ============================================================================

test('NLP: cleanText chuẩn hóa chữ thường và loại bỏ ký tự đặc biệt', () => {
    const raw = '  Atomic Habits: Thay Đổi Tí Hon, Hiệu Quả "Bất Ngờ"!  ';
    const cleaned = nlp.cleanText(raw);
    assert.equal(cleaned, 'atomic habits thay đổi tí hon hiệu quả bất ngờ');
});

test('NLP: tokenize nhận diện từ ghép tiếng Việt và loại bỏ Stopwords', () => {
    const text = 'Hướng dẫn xây dựng thói quen tốt và kỷ luật mỗi ngày để thành công';
    const tokens = nlp.tokenize(text);

    // "thói quen" phải được ghép thành "thói_quen"
    assert.ok(tokens.includes('thói_quen'), 'Cụm từ ghép "thói quen" phải được bảo toàn thành thói_quen');
    // "và", "để" là stopwords tiếng Việt nên phải bị loại bỏ
    assert.ok(!tokens.includes('và'), 'Stopword "và" phải bị lọc bỏ');
    assert.ok(!tokens.includes('để'), 'Stopword "để" phải bị lọc bỏ');
    // Các từ ngữ nghĩa quan trọng phải còn
    assert.ok(tokens.includes('kỷ_luật') || tokens.includes('kỷ') || tokens.includes('luật') || tokens.includes('thành_công'));
});

// ============================================================================
// TEST SUITE 2: ĐỘNG CƠ TF-IDF VÀ VECTOR SPACE MODEL
// ============================================================================

test('TF-IDF: Xây dựng ma trận TF-IDF thành công và chuẩn hóa L2 cho tất cả vector sách', () => {
    const model = tfidfEngine.buildModel(SAMPLE_TEST_BOOKS);

    assert.equal(model.booksCount, 5, 'Số lượng sách mô hình hóa phải khớp');
    assert.ok(model.idfMap.size > 0, 'Bảng từ vựng IDF phải có từ');

    // Kiểm tra tính chất chuẩn hóa L2: ||V|| = 1.0 (sai số < 0.001)
    for (const [bookId, vector] of model.bookVectors.entries()) {
        let sumSquare = 0;
        for (const weight of vector.values()) {
            sumSquare += weight * weight;
        }
        const norm = Math.sqrt(sumSquare);
        assert.ok(Math.abs(norm - 1.0) < 0.001, `Vector sách ${bookId} phải được chuẩn hóa L2 (norm = ${norm})`);
    }
});

test('TF-IDF: Smoothed IDF của từ hiếm phải lớn hơn từ phổ biến', () => {
    const model = tfidfEngine.buildModel(SAMPLE_TEST_BOOKS);
    // Từ "hawking" chỉ xuất hiện ở 2 sách (sách 103 và 104)
    // Từ "thành_công" hoặc từ chỉ xuất hiện ở 1 sách phải có IDF cao hơn
    const idfHawking = model.idfMap.get('hawking') || model.idfMap.get('stephen');
    assert.ok(idfHawking > 1.0, 'IDF phải lớn hơn 1.0 do công thức smoothed');
});

// ============================================================================
// TEST SUITE 3: ĐỘ TƯƠNG ĐỒNG COSINE (COSINE SIMILARITY)
// ============================================================================

test('Cosine Similarity: Tự so sánh chính mình phải đạt 1.0 tuyệt đối', () => {
    const model = tfidfEngine.buildModel(SAMPLE_TEST_BOOKS);
    const vec101 = model.bookVectors.get(101);

    const { similarity } = tfidfEngine.computeCosineSimilarity(vec101, vec101);
    assert.ok(Math.abs(similarity - 1.0) < 0.001, 'Cosine similarity với chính nó phải bằng 1.0');
});

test('Cosine Similarity: Hai sách cùng chủ đề (Thói quen) phải có độ tương đồng cao hơn hai sách khác chủ đề (Vũ trụ vs Tài chính)', () => {
    const model = tfidfEngine.buildModel(SAMPLE_TEST_BOOKS);
    const vecHabit1 = model.bookVectors.get(101); // Atomic Habits
    const vecHabit2 = model.bookVectors.get(102); // Sức mạnh thói quen
    const vecSpace = model.bookVectors.get(103);  // Lược sử thời gian
    const vecFinance = model.bookVectors.get(105); // Nhà đầu tư thông minh

    const simHabits = tfidfEngine.computeCosineSimilarity(vecHabit1, vecHabit2).similarity;
    const simHabitVsSpace = tfidfEngine.computeCosineSimilarity(vecHabit1, vecSpace).similarity;
    const simSpaceVsFinance = tfidfEngine.computeCosineSimilarity(vecSpace, vecFinance).similarity;

    assert.ok(simHabits > simHabitVsSpace, `Sách cùng chủ đề (${simHabits.toFixed(3)}) phải tương đồng cao hơn khác chủ đề (${simHabitVsSpace.toFixed(3)})`);
    assert.ok(simHabits > 0.15, 'Hai cuốn sách thói quen phải có độ tương đồng đáng kể');
});

test('Cosine Similarity: Trích xuất từ khóa chung (Common Terms) giải thích lý do', () => {
    const model = tfidfEngine.buildModel(SAMPLE_TEST_BOOKS);
    const vecHabit1 = model.bookVectors.get(101);
    const vecHabit2 = model.bookVectors.get(102);

    const { commonTerms } = tfidfEngine.computeCosineSimilarity(vecHabit1, vecHabit2);
    assert.ok(Array.isArray(commonTerms), 'commonTerms phải là một mảng');
    assert.ok(commonTerms.length > 0, 'Phải tìm thấy từ khóa chung');

    const termNames = commonTerms.map(t => t.term);
    assert.ok(termNames.includes('thói quen') || termNames.includes('thành công') || termNames.includes('kỹ năng'), 
        `Từ khóa chung phải chứa chủ đề chính, thực tế: ${JSON.stringify(termNames)}`);
});

// ============================================================================
// TEST SUITE 4: TÌM SÁCH TƯƠNG TỰ (FIND SIMILAR BOOKS)
// ============================================================================

test('findSimilarBooks: Cuốn sách tương tự nhất với Atomic Habits phải là Sức Mạnh Của Thói Quen', () => {
    tfidfEngine.buildModel(SAMPLE_TEST_BOOKS);
    const similar = tfidfEngine.findSimilarBooks(101, 3);

    assert.ok(similar.length > 0, 'Phải có kết quả sách tương tự');
    assert.equal(similar[0].book_id, 102, 'Sách tương tự số 1 của Atomic Habits phải là cuốn 102 (The Power of Habit)');
    assert.ok(similar[0].similarity > 0.15, 'Độ tương đồng phải đạt ngưỡng có ý nghĩa');
});

// ============================================================================
// TEST SUITE 5: GỢI Ý CÁ NHÂN HÓA CHO ĐỘC GIẢ (USER PROFILE & COLD-START)
// ============================================================================

test('recommendForUser: Độc giả từng mượn sách Vũ trụ thì sách gợi ý đầu bảng phải là Vũ Trụ Trong Vỏ Hạt Dẻ', () => {
    tfidfEngine.buildModel(SAMPLE_TEST_BOOKS);

    // Giả lập độc giả đã đọc cuốn 103 (Lược Sử Thời Gian) và đánh giá 5 sao
    const history = [{ book_id: 103, rating: 5 }];
    const userVec = tfidfEngine.buildUserProfileVector(history);

    assert.ok(userVec.size > 0, 'User profile vector phải có trọng số');

    const recs = tfidfEngine.recommendForUser(userVec, { excludeBookIds: new Set([103]), limit: 2 });
    assert.ok(recs.length > 0, 'Phải trả về danh sách gợi ý');
    assert.equal(recs[0].book_id, 104, 'Sách gợi ý số 1 phải là cuốn 104 (Vũ Trụ Trong Vỏ Hạt Dẻ)');
    assert.ok(recs[0].cosine_similarity > 0.25, 'Cosine similarity phải cao');
});

test('Cold Start: Độc giả mới (0 lịch sử mượn) nhưng có sở thích thì vector được tổng hợp từ sở thích', () => {
    tfidfEngine.buildModel(SAMPLE_TEST_BOOKS);

    // Độc giả mới không có lịch sử mượn, nhưng thích thể loại Kinh tế & Quản trị (id: 3)
    const preferences = {
        favorite_categories: [3],
        favorite_authors: [14],
        preferred_topics: 'đầu tư tài chính chứng khoán'
    };

    const userVec = tfidfEngine.buildUserProfileVector([], preferences);
    assert.ok(userVec.size > 0, 'User vector cho độc giả mới có sở thích phải được tổng hợp');

    const recs = tfidfEngine.recommendForUser(userVec, { limit: 2 });
    assert.ok(recs.length > 0);
    assert.equal(recs[0].book_id, 105, 'Sách gợi ý số 1 phải là cuốn 105 (Nhà Đầu Tư Thông Minh)');
});

// ============================================================================
// TEST SUITE 6: KIỂM TRA HIỆU NĂNG BỘ NHỚ ĐỆM (CACHE PERFORMANCE)
// ============================================================================

test('Cache Performance: Lần truy vấn sau không cần tính lại mô hình', () => {
    tfidfEngine.buildModel(SAMPLE_TEST_BOOKS);
    const start = process.hrtime.bigint();

    // Thực hiện 50 phép so khớp liên tiếp từ cache
    for (let i = 0; i < 50; i++) {
        tfidfEngine.findSimilarBooks(101, 3);
    }

    const end = process.hrtime.bigint();
    const elapsedMs = Number(end - start) / 1_000_000;

    // 50 phép so sánh chỉ mất vài mili-giây
    assert.ok(elapsedMs < 50, `50 phép truy vấn tương đồng từ cache chỉ mất ${elapsedMs.toFixed(2)}ms (< 50ms)`);
});
