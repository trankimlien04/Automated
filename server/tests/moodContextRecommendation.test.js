const test = require('node:test');
const assert = require('node:assert/strict');

const moodContextEngine = require('../services/moodContextEngine');
const hybridEngine = require('../services/hybridEngine');

// Mock dữ liệu sách phong phú phục vụ kiểm thử
const mockCatalog = [
    {
        id: 101,
        title: 'Hạt Giống Tâm Hồn - Tìm Lại Lẽ Sống',
        description: 'Cuốn sách mang lại động lực to lớn, giúp bạn vượt qua khó khăn, rèn luyện ý chí và nghị lực vươn lên thành công.',
        category_id: 1,
        category_name: 'Kỹ năng & Phát triển',
        author_name: 'First News',
        page_count: 180, // Sách đọc nhanh
        avg_rating: 4.8,
        total_copies: 5,
        available_copies: 3
    },
    {
        id: 102,
        title: 'Truyện Cười Dân Gian & Tản Văn Bình Yên',
        description: 'Tác phẩm văn học nhẹ nhàng, hài hước, mang lại những phút giây thư giãn, giải trí và bình yên cho tâm hồn sau ngày làm việc căng thẳng.',
        category_id: 2,
        category_name: 'Văn học',
        author_name: 'Nhiều tác giả',
        page_count: 150, // Sách đọc nhanh
        avg_rating: 4.5,
        total_copies: 3,
        available_copies: 2
    },
    {
        id: 103,
        title: 'Giáo Trình Cấu Trúc Dữ Liệu & Giải Thuật Nâng Cao',
        description: 'Tài liệu nghiên cứu học thuật chuyên sâu về khoa học máy tính, lý thuyết đồ thị và giải quyết vấn đề bằng thuật toán.',
        category_id: 3,
        category_name: 'Khoa học & Công nghệ',
        author_name: 'PGS.TS Trần Văn H',
        page_count: 520, // Sách chuyên sâu
        avg_rating: 4.7,
        total_copies: 4,
        available_copies: 1
    },
    {
        id: 104,
        title: 'Khởi Nghiệp Tinh Gọn & Chiến Lược Đầu Tư Thông Minh',
        description: 'Cẩm nang kinh doanh dành cho doanh nhân và startup, phân tích tài chính, thị trường, chiến lược marketing và quản trị lợi nhuận.',
        category_id: 4,
        category_name: 'Kinh tế & Quản trị',
        author_name: 'Eric Ries',
        page_count: 320, // Sách vừa phải
        avg_rating: 4.9,
        total_copies: 6,
        available_copies: 4
    },
    {
        id: 105,
        title: 'Bản Đồ Tư Duy & Đột Phá Ý Tưởng Sáng Tạo',
        description: 'Khơi nguồn cảm hứng và kích hoạt trí tưởng tượng, rèn luyện tư duy khác biệt và đổi mới sáng tạo trong công việc và kinh doanh.',
        category_id: 1,
        category_name: 'Kỹ năng & Phát triển',
        author_name: 'Tony Buzan',
        page_count: 240, // Sách vừa phải
        avg_rating: 4.6,
        total_copies: 5,
        available_copies: 5
    },
    {
        id: 106,
        title: 'Sách Cổ Không Có Mô Tả',
        description: null,
        category_id: null,
        category_name: null,
        author_name: null,
        page_count: null, // Không có số trang
        avg_rating: 0,
        total_copies: 1,
        available_copies: 1
    }
];

test('TC 1: Độc giả chọn 1 nhu cầu đọc (MOTIVATION_SELF_HELP)', () => {
    const book101 = mockCatalog[0];
    const book102 = mockCatalog[1];

    const score101 = moodContextEngine.computeContextScore(book101, { moods: ['MOTIVATION_SELF_HELP'] });
    const score102 = moodContextEngine.computeContextScore(book102, { moods: ['MOTIVATION_SELF_HELP'] });

    assert.ok(score101.contextScore > 0.60, `Sách động lực phải có điểm Context cao, nhận được: ${score101.contextScore}`);
    assert.ok(score101.contextScore > score102.contextScore, 'Sách động lực phải có điểm cao hơn sách thư giãn giải trí');
    assert.ok(score101.matchedMoods.includes('Tìm động lực & Phát triển bản thân'), 'Phải nhận diện đúng nhãn tâm trạng');
});

test('TC 2: Độc giả chọn nhiều nhu cầu đọc (CREATIVITY_INSPIRATION + BUSINESS_STARTUP)', () => {
    const book105 = mockCatalog[4]; // Sáng tạo + kinh doanh
    const scoreMulti = moodContextEngine.computeContextScore(book105, { 
        moods: ['CREATIVITY_INSPIRATION', 'BUSINESS_STARTUP'] 
    });

    assert.ok(scoreMulti.contextScore >= 0.70, `Sách thỏa mãn cả 2 nhu cầu phải được cộng điểm thưởng, đạt: ${scoreMulti.contextScore}`);
    assert.ok(scoreMulti.matchedMoods.length >= 2, 'Phải ghi nhận khớp cả 2 nhóm nhu cầu đọc');
});

test('TC 3: Độc giả thay đổi tâm trạng sau khi tìm kiếm', () => {
    const bookMotivation = mockCatalog[0];
    const bookRelaxation = mockCatalog[1];

    // Lúc đầu chọn Thư giãn giải trí
    const resRelax = {
        m101: moodContextEngine.computeContextScore(bookMotivation, { moods: ['RELAXATION_ENTERTAINMENT'] }).contextScore,
        m102: moodContextEngine.computeContextScore(bookRelaxation, { moods: ['RELAXATION_ENTERTAINMENT'] }).contextScore
    };
    assert.ok(resRelax.m102 > resRelax.m101, 'Khi chọn Thư giãn, sách 102 phải cao điểm hơn sách 101');

    // Sau đó đổi sang Tìm động lực
    const resMotiv = {
        m101: moodContextEngine.computeContextScore(bookMotivation, { moods: ['MOTIVATION_SELF_HELP'] }).contextScore,
        m102: moodContextEngine.computeContextScore(bookRelaxation, { moods: ['MOTIVATION_SELF_HELP'] }).contextScore
    };
    assert.ok(resMotiv.m101 > resMotiv.m102, 'Khi đổi sang Động lực, sách 101 phải vượt lên dẫn đầu');
});

test('TC 4: Độc giả kết hợp cả Semantic Search và Mood & Context (4-Way Hybrid)', () => {
    const { hybridScore, effectiveAlpha, effectiveBeta, effectiveGamma, effectiveDelta } = hybridEngine.combineScores({
        contentScore: 0.65,
        collaborativeScore: 0.50,
        semanticScore: 0.85,
        contextScore: 0.90,
        coReadersCount: 3
    });

    assert.ok(hybridScore >= 0.75, `Điểm hybrid 4-Way phải cao khi cả 4 nguồn đều tích cực, đạt: ${hybridScore}`);
    assert.ok(effectiveGamma > 0.25, `Trọng số Semantic phải được bảo toàn, đạt: ${effectiveGamma}`);
    assert.ok(effectiveDelta > 0.25, `Trọng số Context phải được kích hoạt, đạt: ${effectiveDelta}`);
    
    const sumWeights = effectiveAlpha + effectiveBeta + effectiveGamma + effectiveDelta;
    assert.ok(Math.abs(sumWeights - 1.0) < 0.005, `Tổng 4 trọng số phải luôn bằng 1.0, tổng là: ${sumWeights}`);
});

test('TC 5: Độc giả mới (Cold Start) chưa có lịch sử nhưng có chọn Mood/Context', () => {
    const { hybridScore, effectiveBeta, effectiveDelta, primarySource } = hybridEngine.combineScores({
        contentScore: 0.0,
        collaborativeScore: 0.0,
        semanticScore: 0.0,
        contextScore: 0.85,
        coReadersCount: 0
    });

    assert.equal(effectiveBeta, 0.0, 'Độc giả mới không bị phạt bởi Collaborative Filtering');
    assert.ok(effectiveDelta >= 0.85, `Trọng số phải dồn về Context để phục vụ nhu cầu độc giả, delta=${effectiveDelta}`);
    assert.ok(hybridScore > 0.70, 'Điểm hybrid phản ánh trực tiếp lựa chọn của độc giả');
    assert.equal(primarySource, 'context_direct');
});

test('TC 6: Độc giả có lịch sử mượn phong phú kết hợp 4 nguồn', () => {
    const { effectiveAlpha, effectiveBeta, effectiveGamma, effectiveDelta } = hybridEngine.combineScores({
        contentScore: 0.70,
        collaborativeScore: 0.60,
        semanticScore: 0.75,
        contextScore: 0.80,
        coReadersCount: 5
    });

    assert.ok(effectiveAlpha > 0, 'Phải có trọng số Content');
    assert.ok(effectiveBeta > 0, 'Phải có trọng số CF');
    assert.ok(effectiveGamma > 0, 'Phải có trọng số Semantic');
    assert.ok(effectiveDelta > 0, 'Phải có trọng số Context');
});

test('TC 7: Sách thiếu dữ liệu mô tả hoặc thể loại (Robustness)', () => {
    const emptyBook = mockCatalog[5];
    const res = moodContextEngine.computeContextScore(emptyBook, { 
        moods: ['MOTIVATION_SELF_HELP'], 
        duration: 'quick' 
    });

    assert.equal(res.moodScore, 0.0, 'Không tự tiện gán điểm cho sách không có dữ liệu');
    assert.equal(res.durationScore, 0.80, 'Sách thiếu số trang nhận điểm trung tính, không bị loại bỏ');
    assert.doesNotThrow(() => {
        hybridEngine.combineScores({ contentScore: 0, collaborativeScore: 0, contextScore: res.contextScore });
    });
});

test('TC 8: Thời lượng đọc (Duration: quick, medium, deep) tôn trọng số trang thực tế', () => {
    const bookQuick = mockCatalog[0]; // 180 trang
    const bookMedium = mockCatalog[3]; // 320 trang
    const bookDeep = mockCatalog[2]; // 520 trang

    const qRes = moodContextEngine.scoreDuration(bookQuick, 'quick');
    const mRes = moodContextEngine.scoreDuration(bookMedium, 'medium');
    const dRes = moodContextEngine.scoreDuration(bookDeep, 'deep');

    assert.equal(qRes.score, 1.0, 'Sách 180 trang phải khớp 100% thời lượng quick');
    assert.equal(mRes.score, 1.0, 'Sách 320 trang phải khớp 100% thời lượng medium');
    assert.equal(dRes.score, 1.0, 'Sách 520 trang phải khớp 100% thời lượng deep');

    const mismatch = moodContextEngine.scoreDuration(bookDeep, 'quick');
    assert.ok(mismatch.score <= 0.30, 'Sách 520 trang không thể đạt điểm cao cho bộ lọc đọc nhanh');
});

test('TC 9: Cơ chế Đa dạng hóa đề xuất (Diversity Reranking / MMR)', () => {
    const duplicateGenreList = [
        { id: 1, category_id: 1, hybrid_score: 0.95 },
        { id: 2, category_id: 1, hybrid_score: 0.94 },
        { id: 3, category_id: 1, hybrid_score: 0.93 },
        { id: 4, category_id: 1, hybrid_score: 0.92 },
        { id: 5, category_id: 2, hybrid_score: 0.88 }, // Thể loại 2
        { id: 6, category_id: 3, hybrid_score: 0.85 }  // Thể loại 3
    ];

    const diversified = moodContextEngine.applyDiversityReranking(duplicateGenreList, 4, 2);
    const catIds = diversified.map(b => b.category_id);

    // Không được để toàn bộ 4 cuốn đầu đều thuộc category_id = 1
    assert.ok(catIds.includes(2), 'Danh sách đa dạng hóa phải bổ sung sách thuộc thể loại khác (category 2)');
});

test('TC 10: Phân tích Reading DNA từ lịch sử thực tế của độc giả', () => {
    const realBorrowHistory = [
        { category_id: 1, category_name: 'Kỹ năng & Phát triển' },
        { category_id: 1, category_name: 'Kỹ năng & Phát triển' },
        { category_id: 2, category_name: 'Văn học' },
        { category_id: 3, category_name: 'Khoa học & Công nghệ' }
    ];

    const dna = moodContextEngine.analyzeReadingDNA(realBorrowHistory, [
        { id: 1, name: 'Kỹ năng & Phát triển' },
        { id: 2, name: 'Văn học' },
        { id: 3, name: 'Khoa học & Công nghệ' }
    ]);

    assert.equal(dna.has_enough_data, true, 'Có 4 lượt mượn phải đủ điều kiện phân tích DNA');
    assert.equal(dna.total_borrowed, 4);
    assert.equal(dna.dominant_theme, 'Kỹ năng & Phát triển');
    assert.equal(dna.dna_radar_points[0].percentage, 50.0);

    // Kiểm tra độc giả mới (Cold Start)
    const coldStartDNA = moodContextEngine.analyzeReadingDNA([], []);
    assert.equal(coldStartDNA.has_enough_data, false);
});

