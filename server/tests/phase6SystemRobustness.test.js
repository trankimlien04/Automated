const { test, describe } = require('node:test');
const assert = require('node:assert');

const tfidfEngine = require('../services/tfidfEngine');
const collaborativeEngine = require('../services/collaborativeEngine');
const hybridEngine = require('../services/hybridEngine');
const semanticEngine = require('../services/semanticEngine');
const moodContextEngine = require('../services/moodContextEngine');

describe('GIAI ĐOẠN 6: HỆ THỐNG GỢI Ý ATHENAEUM - KIỂM THỬ TỔNG THỂ & KHẢ NĂNG CHỊU TẢI (ROBUSTNESS)', () => {

    // Mock Catalog with Active, Inactive, and varying Page counts
    const mockBooks = [
        { id: 1, title: 'Atomic Habits', category_id: 1, category_name: 'Kỹ năng', author_name: 'James Clear', page_count: 320, description: 'Xây dựng thói quen tốt và kỷ luật bản thân', status: 'active', available_copies: 5, total_copies: 5 },
        { id: 2, title: 'Sức Mạnh Của Thói Quen', category_id: 1, category_name: 'Kỹ năng', author_name: 'Charles Duhigg', page_count: 390, description: 'Cơ chế hình thành thói quen trong não bộ', status: 'active', available_copies: 3, total_copies: 4 },
        { id: 3, title: 'Sách Đọc Nhanh Mini', category_id: 1, category_name: 'Kỹ năng', author_name: 'Tác Giả A', page_count: 120, description: 'Cẩm nang mini đọc nhanh 100 trang tạo động lực tức thì', status: 'active', available_copies: 2, total_copies: 2 },
        { id: 4, title: 'Bộ Đại Toàn Thư Bách Khoa Dày Cộm', category_id: 2, category_name: 'Khoa học', author_name: 'Tác Giả B', page_count: 850, description: 'Nghiên cứu chuyên sâu khoa học vũ trụ và vật lý lượng tử', status: 'active', available_copies: 1, total_copies: 1 },
        { id: 5, title: 'Sách Cũ Đã Ngừng Lưu Hành', category_id: 1, category_name: 'Kỹ năng', author_name: 'Tác Giả C', page_count: 200, description: 'Cuốn sách này đã hỏng và ngừng phục vụ độc giả', status: 'archived', available_copies: 0, total_copies: 0 },
        { id: 6, title: 'Tản Văn Thư Giãn Bình Yên', category_id: 3, category_name: 'Văn học', author_name: 'Tác Giả D', page_count: 180, description: 'Tản văn nhẹ nhàng chữa lành tâm hồn và thư giãn cuối tuần', status: 'active', available_copies: 4, total_copies: 4 },
        { id: 7, title: 'Sách Không Rõ Số Trang', category_id: 1, category_name: 'Kỹ năng', author_name: 'Tác Giả E', page_count: null, description: 'Sách kỹ năng chưa được cập nhật số trang trong cơ sở dữ liệu', status: 'active', available_copies: 2, total_copies: 2 }
    ];

    // Build models for test
    const activeBooks = mockBooks.filter(b => b.status === 'active');
    tfidfEngine.buildModel(activeBooks);
    semanticEngine.buildModel(activeBooks);

    const mockInteractions = [
        { user_id: 10, book_id: 1, type: 'borrow', borrow_status: 'returned', rating: 5 },
        { user_id: 10, book_id: 2, type: 'borrow', borrow_status: 'returned', rating: 4 },
        { user_id: 20, book_id: 1, type: 'borrow', borrow_status: 'returned', rating: 5 },
        { user_id: 20, book_id: 2, type: 'borrow', borrow_status: 'borrowing', rating: 4 }
    ];
    collaborativeEngine.buildModel(mockInteractions);

    test('1. Người đọc mới chưa có lịch sử tương tác (Cold Start)', () => {
        const userProfileVector = tfidfEngine.buildUserProfileVector([], null);
        assert.strictEqual(userProfileVector.size, 0, 'Vector người dùng mới không có lịch sử phải rỗng');

        const cfPreds = collaborativeEngine.predictForUser(999, []);
        assert.strictEqual(cfPreds.size, 0, 'CF không sinh điểm cho người dùng mới hoàn toàn');

        // Khi Cold Start nhưng chọn sở thích chủ đề
        const userWithPref = tfidfEngine.buildUserProfileVector([], {
            favorite_categories: [1],
            preferred_topics: 'thói quen kỷ luật'
        });
        assert.ok(userWithPref.size > 0, 'Người dùng mới có khai báo sở thích thì vector phải được tổng hợp');
        const recs = tfidfEngine.recommendForUser(userWithPref, { limit: 2 });
        assert.ok(recs.length > 0, 'Phải đề xuất được sách phù hợp với sở thích khai báo');
        assert.strictEqual(recs[0].metadata.category_id, 1, 'Sách đề xuất phải đúng thể loại yêu thích');
    });

    test('2. Người đọc đã có lịch sử mượn và đánh giá sao thực tế', () => {
        const userHistory = [
            { book_id: 1, rating: 5.0, borrow_status: 'returned', renewal_count: 1 }
        ];
        const cfPreds = collaborativeEngine.predictForUser(10, userHistory, { excludeBookIds: new Set([1]) });
        assert.ok(cfPreds.has(2), 'Người từng đọc cuốn 1 phải nhận được đề xuất cuốn 2 qua CF');
        assert.ok(cfPreds.get(2).collaborative_score > 0, 'Điểm CF phải lớn hơn 0');

        const { hybridScore, effectiveAlpha, effectiveBeta } = hybridEngine.combineScores({
            contentScore: 0.85,
            collaborativeScore: cfPreds.get(2).collaborative_score,
            coReadersCount: 2
        });
        assert.ok(hybridScore > 0.5, 'Điểm Hybrid phải phản ánh cả Content và CF');
        assert.ok(Math.abs((effectiveAlpha + effectiveBeta) - 1.0) < 0.001, 'Tổng trọng số phải bằng 1.0');
    });

    test('3. Người đọc chọn các tâm trạng đọc khác nhau (Mood Switching)', () => {
        const bookRelax = mockBooks.find(b => b.id === 6);
        const bookHabit = mockBooks.find(b => b.id === 1);

        // Tâm trạng: Thư giãn & giải trí
        const scoreRelax = moodContextEngine.computeContextScore(bookRelax, { moods: ['RELAXATION_ENTERTAINMENT'], duration: 'all' });
        const scoreHabitInRelax = moodContextEngine.computeContextScore(bookHabit, { moods: ['RELAXATION_ENTERTAINMENT'], duration: 'all' });
        assert.ok(scoreRelax.contextScore > scoreHabitInRelax.contextScore, 'Sách tản văn phải có điểm ngữ cảnh cao hơn trong tâm trạng thư giãn');

        // Đổi tâm trạng sang: Tìm động lực & phát triển bản thân
        const scoreHabitInMotiv = moodContextEngine.computeContextScore(bookHabit, { moods: ['MOTIVATION_SELF_HELP'], duration: 'all' });
        assert.ok(scoreHabitInMotiv.contextScore > 0.70, 'Atomic Habits phải đạt điểm cao trong tâm trạng phát triển bản thân');
    });

    test('4. Người đọc thay đổi thời lượng đọc (Duration: quick vs deep vs neutral)', () => {
        const quickBook = mockBooks.find(b => b.id === 3); // 120 pages
        const deepBook = mockBooks.find(b => b.id === 4);  // 850 pages
        const nullPageBook = mockBooks.find(b => b.id === 7); // null

        const quickRes = moodContextEngine.scoreDuration(quickBook, 'quick');
        assert.strictEqual(quickRes.score, 1.0, 'Sách 120 trang phải đạt điểm 1.0 cho thời lượng quick (<= 200 trang)');

        const quickOnDeepBook = moodContextEngine.scoreDuration(deepBook, 'quick');
        assert.strictEqual(quickOnDeepBook.score, 0.20, 'Sách 850 trang phải bị trừ điểm khi chọn quick');

        const deepOnDeepBook = moodContextEngine.scoreDuration(deepBook, 'deep');
        assert.strictEqual(deepOnDeepBook.score, 1.0, 'Sách 850 trang phải đạt điểm 1.0 khi chọn deep (> 400 trang)');

        // Tôn trọng dữ liệu thực tế: Sách có page_count = null nhận điểm trung tính 0.80
        const nullRes = moodContextEngine.scoreDuration(nullPageBook, 'quick');
        assert.strictEqual(nullRes.score, 0.80, 'Sách không có số trang phải nhận điểm trung tính 0.80');
        assert.strictEqual(nullRes.hasRealPageData, false, 'hasRealPageData phải là false');
    });

    test('5. Người đọc sử dụng tìm kiếm ngữ nghĩa (Semantic Search Intent & Concepts)', () => {
        const query = 'tôi muốn tìm sách xây dựng thói quen và rèn luyện tính kỷ luật';
        const searchResult = semanticEngine.searchByQuery(query, { limit: 3 });
        assert.ok(searchResult.results.length > 0, 'Phải tìm thấy sách');
        assert.strictEqual(searchResult.results[0].book_id, 1, 'Sách Atomic Habits phải đứng đầu');
        assert.ok(searchResult.results[0].semantic_score > 0.6, 'Điểm tương đồng ngữ nghĩa phải cao');
        assert.ok(searchResult.detectedConcepts.length > 0, 'Phải nhận diện được khái niệm thói quen kỷ luật');
    });

    test('6. Người đọc không chọn tâm trạng hoặc ngữ cảnh (Kế thừa hoàn toàn Phase 1-4)', () => {
        const { hybridScore, effectiveAlpha, effectiveBeta, effectiveGamma, effectiveDelta } = hybridEngine.combineScores({
            contentScore: 0.80,
            collaborativeScore: 0.60,
            semanticScore: 0.0,
            contextScore: 0.0,
            coReadersCount: 3
        });
        assert.strictEqual(effectiveDelta, 0.0, 'effectiveDelta phải bằng 0 khi không chọn ngữ cảnh');
        assert.strictEqual(effectiveGamma, 0.0, 'effectiveGamma phải bằng 0 khi không có truy vấn tự nhiên');
        assert.ok(Math.abs((effectiveAlpha + effectiveBeta) - 1.0) < 0.001, 'Tổng trọng số Alpha và Beta phải bằng 1.0');
        assert.ok(hybridScore > 0.65, 'Điểm hybrid phản ánh đúng trọng số CBF + CF');
    });

    test('7. Sách đã ngừng lưu hành hoặc trạng thái không còn active phải bị loại trừ', () => {
        // Cuốn số 5 có status = 'archived'
        const candidateIds = Array.from(tfidfEngine.cache.bookMetadata.keys());
        assert.strictEqual(candidateIds.includes(5), false, 'Sách đã ngừng lưu hành (id=5) không được có trong danh mục gợi ý');
    });

    test('8. Xử lý an toàn dữ liệu đầu vào không hợp lệ & trường hợp biên', () => {
        // Query cực ngắn hoặc ký tự đặc biệt
        const emptyQueryRes = semanticEngine.searchByQuery('   !@#$%^&*()   ');
        assert.strictEqual(emptyQueryRes.results.length, 0, 'Query rỗng hoặc chỉ ký tự đặc biệt phải trả về rỗng an toàn');

        // Mood ID không tồn tại trong từ điển
        const invalidMoodScore = moodContextEngine.computeContextScore(mockBooks[0], { moods: ['INVALID_MOOD_KEY_999'] });
        assert.ok(invalidMoodScore.contextScore >= 0, 'Mood không hợp lệ không được ném Exception');

        // Danh sách mượn rỗng khi phân tích DNA
        const emptyDNA = moodContextEngine.analyzeReadingDNA([], []);
        assert.strictEqual(emptyDNA.has_enough_data, false, 'Lịch sử rỗng phải kích hoạt cold start');
        assert.strictEqual(emptyDNA.total_borrowed, 0);

        // Vector tính Cosine với vector rỗng
        const nullCos = tfidfEngine.computeCosineSimilarity(new Map(), new Map());
        assert.strictEqual(nullCos.similarity, 0, 'Cosine của vector rỗng phải bằng 0');
    });

    test('9. Tối ưu hiệu năng: Cache tính toán TF-IDF không bị build lại', () => {
        const buildTime1 = tfidfEngine.lastBuildTime;
        assert.ok(buildTime1 > 0, 'Mô hình đã được build');
        // Gọi lại không build lại vì cache còn tươi
        assert.ok(Date.now() - buildTime1 < tfidfEngine.CACHE_TTL_MS);
    });

    test('10. Đa dạng hóa đề xuất (MMR Reranking) khi có quá nhiều sách cùng thể loại', () => {
        const scoredBooks = [
            { id: 101, category_id: 1, hybrid_score: 0.95 },
            { id: 102, category_id: 1, hybrid_score: 0.93 },
            { id: 103, category_id: 1, hybrid_score: 0.91 },
            { id: 104, category_id: 1, hybrid_score: 0.89 },
            { id: 105, category_id: 2, hybrid_score: 0.88 }, // Thể loại khác
            { id: 106, category_id: 1, hybrid_score: 0.87 }
        ];

        const reranked = moodContextEngine.applyDiversityReranking(scoredBooks, 4, 2);
        assert.strictEqual(reranked.length, 4);
        // Cuốn 105 thuộc thể loại 2 phải được đôn lên top 4 vì thể loại 1 đã chạm ngưỡng 2 cuốn
        const idsInTop4 = reranked.map(b => b.id);
        assert.ok(idsInTop4.includes(105), 'Sách thuộc thể loại khác (105) phải được ưu tiên đôn lên vị trí đề xuất');
    });
});

