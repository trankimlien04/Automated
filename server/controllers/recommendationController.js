const db = require('../config/db');
const tfidfEngine = require('../services/tfidfEngine');
const collaborativeEngine = require('../services/collaborativeEngine');
const hybridEngine = require('../services/hybridEngine');
const semanticEngine = require('../services/semanticEngine');
const moodContextEngine = require('../services/moodContextEngine');

/**
 * MODULE GỢI Ý SÁCH THÔNG MINH (RECOMMENDATION ENGINE - GIAI ĐOẠN 5: MOOD, CONTEXT & 4-WAY HYBRID)
 * 
 * Tích hợp 4 trụ cột Machine Learning cốt lõi:
 * 1. Semantic Search: Phân tích ngữ nghĩa tự nhiên thành Concept Embeddings & Cosine Similarity.
 * 2. Mood & Context: Gợi ý theo 8 nhóm tâm trạng đọc sách & phân loại thời lượng (Quick, Medium, Deep).
 * 3. Content-Based Filtering (CBF): Phân tích đặc trưng văn bản bằng TF-IDF & Cosine Similarity.
 * 4. Item-Based Collaborative Filtering (CF): Ma trận tương quan hành vi mượn đọc & đánh giá từ cộng đồng.
 * 
 * Công thức tổng hợp thích ứng 4 chiều (Adaptive 4-Way Scoring):
 * FinalScore = alpha_eff * ContentScore + beta_eff * CollaborativeScore + gamma_eff * SemanticScore + delta_eff * ContextScore
 */

exports.getRecommendations = async (req, res) => {
    const userId = req.user.id;
    const mode = req.query.mode || 'hybrid'; // 'hybrid' | 'cbf' | 'cf' | 'preferences' | 'trending' | 'top_rated'
    const limit = Math.min(24, Math.max(4, parseInt(req.query.limit) || 12));
    const filterCatId = req.query.category_id && req.query.category_id !== 'all'
        ? parseInt(req.query.category_id)
        : null;

    // Truy vấn ngôn ngữ tự nhiên (nếu độc giả sử dụng ô tìm kiếm AI)
    const naturalQuery = (req.query.q || req.query.query || (req.body && req.body.query) || '').trim();
    const hasNaturalQuery = Boolean(naturalQuery && naturalQuery.length > 0);

    // Nhu cầu đọc & tâm trạng (Phase 5: Mood & Context)
    let selectedMoods = [];
    if (req.query.moods) {
        selectedMoods = Array.isArray(req.query.moods) 
            ? req.query.moods 
            : req.query.moods.split(',').map(s => s.trim()).filter(Boolean);
    } else if (req.query.mood) {
        selectedMoods = [req.query.mood.trim()];
    } else if (req.body && req.body.moods) {
        selectedMoods = Array.isArray(req.body.moods) 
            ? req.body.moods 
            : (typeof req.body.moods === 'string' ? req.body.moods.split(',').map(s => s.trim()).filter(Boolean) : []);
    }

    const selectedDuration = (req.query.duration || (req.body && req.body.duration) || 'all').toLowerCase();
    const hasContext = selectedMoods.length > 0 || (selectedDuration && selectedDuration !== 'all' && selectedDuration !== 'any');
    const enableDiversity = req.query.diversity !== 'false';

    // Trọng số tùy biến từ query params (nếu có yêu cầu thử nghiệm)
    const customAlpha = req.query.alpha !== undefined ? parseFloat(req.query.alpha) : undefined;
    const customBeta = req.query.beta !== undefined ? parseFloat(req.query.beta) : undefined;
    const customGamma = req.query.gamma !== undefined ? parseFloat(req.query.gamma) : undefined;
    const customDelta = req.query.delta !== undefined ? parseFloat(req.query.delta) : undefined;

    try {
        // Đảm bảo cả 3 mô hình TF-IDF, Collaborative Filtering và Semantic Search đã sẵn sàng
        const { tfidfModel, cfModel, semanticModel } = await hybridEngine.ensureInitialized(db);

        // 1. LẤY HỒ SƠ SỞ THÍCH KHAI BÁO CỦA ĐỘC GIẢ (EXPLICIT PREFERENCES)
        const [prefRows] = await db.query(
            'SELECT * FROM user_preferences WHERE user_id = ?',
            [userId]
        );
        let userPrefs = {
            favorite_categories: [],
            favorite_authors: [],
            preferred_topics: ''
        };
        if (prefRows.length > 0) {
            const row = prefRows[0];
            try {
                userPrefs.favorite_categories = typeof row.favorite_categories === 'string'
                    ? JSON.parse(row.favorite_categories)
                    : (row.favorite_categories || []);
            } catch (e) {
                userPrefs.favorite_categories = [];
            }
            try {
                userPrefs.favorite_authors = typeof row.favorite_authors === 'string'
                    ? JSON.parse(row.favorite_authors)
                    : (row.favorite_authors || []);
            } catch (e) {
                userPrefs.favorite_authors = [];
            }
            userPrefs.preferred_topics = row.preferred_topics || '';
        }

        const favCategorySet = new Set(userPrefs.favorite_categories.map(Number));
        const favAuthorSet = new Set(userPrefs.favorite_authors.map(Number));

        // 2. LẤY LỊCH SỬ MƯỢN ĐỌC & TƯƠNG TÁC CỦA ĐỘC GIẢ (IMPLICIT SIGNALS)
        const [borrowHistory] = await db.query(`
            SELECT 
                br.id as record_id,
                br.borrow_date,
                br.status as borrow_status,
                br.renewal_count,
                br.return_condition,
                bc.book_id,
                b.title,
                b.category_id,
                b.author_id,
                c.name as category_name,
                a.name as author_name
            FROM borrow_records br
            JOIN book_copies bc ON br.book_copy_id = bc.id
            JOIN books b ON bc.book_id = b.id
            LEFT JOIN categories c ON b.category_id = c.id
            LEFT JOIN authors a ON b.author_id = a.id
            WHERE br.user_id = ?
            ORDER BY br.borrow_date DESC
        `, [userId]);

        // Sách độc giả đã đánh giá sao
        const [userReviews] = await db.query(
            'SELECT book_id, rating, is_verified_reader FROM reviews WHERE user_id = ?',
            [userId]
        );
        const reviewRatingMap = new Map();
        userReviews.forEach(r => reviewRatingMap.set(r.book_id, r.rating));

        // Sách độc giả đang giữ chỗ / đặt trước
        const [userHolds] = await db.query(`
            SELECT book_id FROM borrow_requests WHERE user_id = ? AND status = 'pending'
            UNION
            SELECT book_id FROM reservations WHERE user_id = ? AND status IN ('waiting', 'pending', 'ready', 'accepted')
        `, [userId, userId]);
        const holdBookIdSet = new Set(userHolds.map(h => h.book_id));

        // Tổng hợp thống kê hành vi đọc
        const categoryFreqMap = new Map();
        const authorFreqMap = new Map();
        const readBookIdSet = new Set();
        const currentlyBorrowingIdSet = new Set();

        borrowHistory.forEach(record => {
            readBookIdSet.add(record.book_id);
            if (record.borrow_status === 'borrowing') {
                currentlyBorrowingIdSet.add(record.book_id);
            }

            if (record.category_id) {
                const current = categoryFreqMap.get(record.category_id) || { count: 0, name: record.category_name };
                current.count += 1;
                categoryFreqMap.set(record.category_id, current);
            }

            if (record.author_id) {
                const current = authorFreqMap.get(record.author_id) || { count: 0, name: record.author_name };
                current.count += 1;
                authorFreqMap.set(record.author_id, current);
            }
        });

        // 3. XÁC ĐỊNH TRẠNG THÁI COLD-START (ĐỘC GIẢ MỚI)
        const hasHistory = borrowHistory.length > 0;
        const hasPreferences = favCategorySet.size > 0 || favAuthorSet.size > 0 || (userPrefs.preferred_topics && userPrefs.preferred_topics.trim().length > 0);
        const isColdStart = !hasHistory && !hasPreferences;

        // 4. CHUẨN BỊ ĐẦU VÀO CHO MÔ HÌNH
        const profileInputs = borrowHistory.map((rec, idx) => ({
            book_id: rec.book_id,
            rating: reviewRatingMap.get(rec.book_id) || (rec.borrow_status === 'borrowing' ? 4.0 : 3.5),
            recencyWeight: Math.max(0.5, 1.0 - (idx * 0.05)),
            renewal_count: rec.renewal_count || 0,
            borrow_status: rec.borrow_status
        }));

        // Vector hóa hồ sơ người dùng cho Content-Based
        const userProfileVector = tfidfEngine.buildUserProfileVector(
            profileInputs,
            hasPreferences ? userPrefs : null
        );

        // Dự đoán điểm Collaborative Filtering cho toàn bộ các sách ứng viên
        const cfPredictions = collaborativeEngine.predictForUser(
            userId,
            profileInputs,
            { excludeBookIds: readBookIdSet }
        );

        // Xử lý tìm kiếm ngữ nghĩa nếu độc giả nhập câu truy vấn tự nhiên
        let semanticSearchResults = null;
        const semanticMap = new Map();
        let queryIntent = '';
        let detectedConcepts = [];

        if (hasNaturalQuery) {
            semanticSearchResults = semanticEngine.searchByQuery(naturalQuery, { limit: 120, minSimilarity: 0.04 });
            queryIntent = semanticSearchResults.queryIntent;
            detectedConcepts = semanticSearchResults.detectedConcepts;
            semanticSearchResults.results.forEach(resItem => {
                semanticMap.set(resItem.book_id, resItem);
            });
        }

        // 5. TÍNH TOÁN ĐIỂM SỐ VÀ CĂN CỨ GỢI Ý CHO TỪNG CUỐN SÁCH
        const allBooks = Array.from(tfidfModel.bookMetadata.values());
        const maxBorrowCount = Math.max(1, ...allBooks.map(b => b.total_borrow_count || 0));

        const scoredBooks = allBooks.map(b => {
            const isCurrentlyReading = currentlyBorrowingIdSet.has(b.id);
            const hasReadBefore = readBookIdSet.has(b.id);
            const isHolding = holdBookIdSet.has(b.id);

            const isFavCategory = favCategorySet.has(b.category_id);
            const isFavAuthor = favAuthorSet.has(b.author_id);
            const ratingNum = parseFloat(b.avg_rating) || 0;
            const borrowPopularityRatio = (b.total_borrow_count || 0) / maxBorrowCount;

            // Xử lý Cold Start thông thường (0 lịch sử, 0 sở thích, KHÔNG có truy vấn và KHÔNG chọn tâm trạng)
            if (isColdStart && !hasNaturalQuery && !hasContext) {
                const qualityScore = (ratingNum >= 4.5 ? 20 : ratingNum >= 4.0 ? 12 : 5)
                    + Math.round(borrowPopularityRatio * 15)
                    + (b.available_copies > 0 ? 8 : 0);

                const matchScore = Math.min(96, Math.max(68, 68 + qualityScore));
                const badge = b.total_borrow_count >= 2
                    ? 'Thịnh hành nhất'
                    : ratingNum >= 4.5
                        ? 'Đánh giá xuất sắc'
                        : 'Gợi ý cho bạn mới';

                const primaryReason = b.total_borrow_count >= 2
                    ? `Top sách thịnh hành được bạn đọc mượn nhiều nhất (${b.total_borrow_count} lượt)`
                    : `Sách tiêu biểu được cộng đồng đánh giá cao (${ratingNum.toFixed(1)}★)`;

                const reasons = [
                    'Sách tiêu biểu dành cho độc giả mới khám phá thư viện',
                    b.available_copies > 0 ? `Có sẵn ${b.available_copies}/${b.total_copies} bản sao tại kệ` : 'Sách đang được bạn đọc mượn hết'
                ];

                return {
                    ...b,
                    cosine_similarity: 0,
                    collaborative_score: 0,
                    semantic_score: 0,
                    context_score: 0,
                    hybrid_score: 0,
                    match_score: matchScore,
                    badge_label: badge,
                    primary_reason: primaryReason,
                    match_reasons: reasons,
                    common_terms: [],
                    recommendation_source: 'cold_start_popularity',
                    anchor_book: null,
                    is_currently_reading: false,
                    has_read_before: false,
                    is_holding: false
                };
            }

            // A. Điểm Content-Based (TF-IDF & Cosine Similarity)
            const bookVector = tfidfModel.bookVectors.get(b.id);
            const { similarity: cosineSim, commonTerms } = tfidfEngine.computeCosineSimilarity(userProfileVector, bookVector);

            // B. Điểm Collaborative Filtering (Item-Based Co-occurrence & Shrinkage)
            const cfEntry = cfPredictions.get(b.id) || {
                collaborative_score: 0,
                anchor_book_id: null,
                anchor_similarity: 0,
                co_readers_count: 0
            };

            let anchorBookTitle = null;
            if (cfEntry.anchor_book_id) {
                const anchorMeta = tfidfModel.bookMetadata.get(cfEntry.anchor_book_id);
                anchorBookTitle = anchorMeta ? anchorMeta.title : null;
            }

            // C. Điểm Semantic Search (nếu có truy vấn ngôn ngữ tự nhiên)
            const semanticEntry = semanticMap.get(b.id) || null;
            const semanticScore = semanticEntry ? semanticEntry.semantic_score : 0;

            // D. Điểm Mood & Context (Phase 5: Tâm trạng & Thời lượng đọc)
            const contextRes = moodContextEngine.computeContextScore(b, {
                moods: selectedMoods,
                duration: selectedDuration
            });
            const contextScore = contextRes.contextScore;

            // E. Kết hợp điểm thích ứng 4 chiều (Adaptive 4-Way Hybrid Scoring)
            const { hybridScore, effectiveAlpha, effectiveBeta, effectiveGamma, effectiveDelta, primarySource } = hybridEngine.combineScores({
                contentScore: cosineSim,
                collaborativeScore: cfEntry.collaborative_score,
                semanticScore: semanticScore,
                contextScore: contextScore,
                coReadersCount: cfEntry.co_readers_count,
                config: { alpha: customAlpha, beta: customBeta, gamma: customGamma, delta: customDelta }
            });

            // F. Sinh lý do giải thích minh bạch (Explainable AI - XAI)
            const { primaryReason, badge, matchReasons } = hybridEngine.generateExplanations({
                book: b,
                contentScore: cosineSim,
                semanticScore: semanticScore,
                semanticData: semanticEntry,
                contextScore: contextScore,
                contextData: contextRes,
                commonTerms: commonTerms.map(t => t.term),
                cfData: cfEntry,
                anchorBookTitle,
                isFavCategory,
                isFavAuthor,
                ratingNum
            });

            // G. Chuẩn hóa điểm Match Score hiển thị [60, 98]%
            let normalizedScore = Math.round(60 + (hybridScore * 38));

            if (isFavCategory) normalizedScore += 3;
            if (isFavAuthor) normalizedScore += 3;

            // Xử lý trạng thái lưu thông của độc giả với cuốn sách
            let finalBadge = badge;
            if (isCurrentlyReading) {
                normalizedScore -= 20;
                finalBadge = 'Đang đọc';
            } else if (isHolding) {
                normalizedScore -= 10;
                finalBadge = 'Đã giữ chỗ';
            } else if (hasReadBefore) {
                normalizedScore -= 8;
                finalBadge = 'Đọc lại';
            }

            const finalMatchScore = Math.min(98, Math.max(60, normalizedScore));

            return {
                ...b,
                cosine_similarity: parseFloat(cosineSim.toFixed(4)),
                collaborative_score: cfEntry.collaborative_score,
                semantic_score: semanticScore,
                context_score: contextScore,
                hybrid_score: hybridScore,
                match_score: finalMatchScore,
                effective_alpha: effectiveAlpha,
                effective_beta: effectiveBeta,
                effective_gamma: effectiveGamma,
                effective_delta: effectiveDelta,
                matched_moods: contextRes.matchedMoods,
                duration_info: contextRes.contextDetails,
                badge_label: finalBadge,
                primary_reason: primaryReason,
                match_reasons: matchReasons,
                common_terms: commonTerms.map(t => t.term),
                semantic_concept: semanticEntry ? semanticEntry.matched_concept : null,
                recommendation_source: primarySource,
                anchor_book: anchorBookTitle ? {
                    id: cfEntry.anchor_book_id,
                    title: anchorBookTitle,
                    co_readers: cfEntry.co_readers_count
                } : null,
                is_currently_reading: isCurrentlyReading,
                has_read_before: hasReadBefore,
                is_holding: isHolding
            };
        });

        // 6. LỌC VÀ SẮP XẾP THEO CHẾ ĐỘ ĐƯỢC CHỌN (MODE & CONTEXT FILTERING)
        let finalRecommendations = [...scoredBooks];

        if (filterCatId) {
            finalRecommendations = finalRecommendations.filter(b => b.category_id === filterCatId);
        }

        if (hasNaturalQuery && hasContext) {
            // Cả truy vấn ngôn ngữ tự nhiên và tâm trạng/ngữ cảnh
            const matched = finalRecommendations.filter(b => b.semantic_score > 0.04 || b.context_score > 0.10);
            if (matched.length > 0) {
                finalRecommendations = matched.sort((a, b) => (b.hybrid_score - a.hybrid_score) || (b.match_score - a.match_score));
            } else {
                finalRecommendations = [];
            }
        } else if (hasNaturalQuery) {
            // Chỉ có truy vấn ngôn ngữ tự nhiên
            const semanticMatched = finalRecommendations.filter(b => b.semantic_score > 0.04);
            if (semanticMatched.length > 0) {
                finalRecommendations = semanticMatched.sort((a, b) => (b.hybrid_score - a.hybrid_score) || (b.match_score - a.match_score));
            } else {
                finalRecommendations = [];
            }
        } else if (hasContext) {
            // Chỉ có lựa chọn Tâm trạng / Thời lượng đọc
            const contextMatched = finalRecommendations.filter(b => b.context_score > 0.10);
            if (contextMatched.length > 0) {
                finalRecommendations = contextMatched.sort((a, b) => (b.hybrid_score - a.hybrid_score) || (b.match_score - a.match_score));
            } else {
                finalRecommendations = [];
            }
        } else if (mode === 'cbf') {
            finalRecommendations.sort((a, b) => (b.cosine_similarity - a.cosine_similarity) || (b.match_score - a.match_score));
        } else if (mode === 'cf') {
            finalRecommendations.sort((a, b) => (b.collaborative_score - a.collaborative_score) || (b.match_score - a.match_score));
        } else if (mode === 'preferences') {
            const prefFiltered = finalRecommendations.filter(
                b => favCategorySet.has(b.category_id) || favAuthorSet.has(b.author_id)
            );
            finalRecommendations = prefFiltered.length > 0
                ? prefFiltered.sort((a, b) => (b.hybrid_score - a.hybrid_score) || (b.match_score - a.match_score))
                : finalRecommendations.sort((a, b) => b.match_score - a.match_score);
        } else if (mode === 'trending') {
            finalRecommendations.sort((a, b) => (b.total_borrow_count || 0) - (a.total_borrow_count || 0) || (b.match_score - a.match_score));
        } else if (mode === 'top_rated') {
            finalRecommendations.sort((a, b) => (parseFloat(b.avg_rating) || 0) - (parseFloat(a.avg_rating) || 0) || (b.match_score - a.match_score));
        } else {
            // Chế độ 'hybrid' (mặc định)
            finalRecommendations.sort((a, b) => (b.hybrid_score - a.hybrid_score) || (b.match_score - a.match_score));
        }

        // Áp dụng Đa dạng hóa đề xuất (Maximal Marginal Relevance / Topic Diversification)
        if (enableDiversity && finalRecommendations.length > limit) {
            finalRecommendations = moodContextEngine.applyDiversityReranking(finalRecommendations, limit, 3);
        }

        const resultBooks = finalRecommendations.slice(0, limit);

        // 7. PHÂN TÍCH READING DNA & THỐNG KÊ HỒ SƠ ĐỘC GIẢ
        const [allLibraryCats] = await db.query('SELECT id, name FROM categories');
        const readingDNA = moodContextEngine.analyzeReadingDNA(borrowHistory, allLibraryCats);
        const sortedTopCats = Array.from(categoryFreqMap.entries())
            .map(([id, val]) => ({ id, name: val.name, count: val.count }))
            .sort((a, b) => b.count - a.count);

        const sortedTopAuthors = Array.from(authorFreqMap.entries())
            .map(([id, val]) => ({ id, name: val.name, count: val.count }))
            .sort((a, b) => b.count - a.count);

        let readingPersona = 'Độc giả khám phá tri thức';
        if (sortedTopCats.length > 0) {
            const topNames = sortedTopCats.slice(0, 2).map(c => c.name).filter(Boolean);
            if (topNames.length > 0) {
                readingPersona = `Độc giả đam mê ${topNames.join(' & ')}`;
            }
        }

        const userInsights = {
            total_borrowed: borrowHistory.length,
            unique_books_read: readBookIdSet.size,
            currently_reading_count: currentlyBorrowingIdSet.size,
            top_categories: sortedTopCats.slice(0, 4),
            top_authors: sortedTopAuthors.slice(0, 4),
            has_history: hasHistory,
            has_preferences: hasPreferences,
            is_cold_start: isColdStart,
            reading_persona: readingPersona,
            configured_preferences: userPrefs,
            reading_dna: readingDNA,
            context_insights: hasContext ? {
                selected_moods: selectedMoods,
                selected_duration: selectedDuration,
                active_mood_count: selectedMoods.length,
                total_context_matches: finalRecommendations.filter(b => (b.context_score || 0) > 0.10).length,
                has_real_page_support: true
            } : null,
            search_insights: hasNaturalQuery ? {
                query: naturalQuery,
                detected_intent: queryIntent,
                detected_concepts: detectedConcepts,
                total_semantic_matches: semanticMap.size,
                is_irrelevant_query: finalRecommendations.length === 0
            } : null,
            algorithm_info: {
                model_type: '4-Way Adaptive Hybrid (Semantic Search + Mood Context + TF-IDF CBF + Item CF)',
                vocabulary_size: tfidfModel.idfMap.size,
                total_indexed_books: tfidfModel.booksCount,
                cf_interactions_count: cfModel.totalInteractions,
                cf_unique_users: cfModel.totalUniqueUsers,
                semantic_query_active: hasNaturalQuery,
                context_filter_active: hasContext,
                diversity_enabled: enableDiversity,
                cached_at: new Date(tfidfModel.builtAt).toISOString()
            }
        };

        const responsePayload = {
            active_mode: hasNaturalQuery ? 'semantic_search' : (hasContext ? 'mood_context_hybrid' : mode),
            query: hasNaturalQuery ? naturalQuery : null,
            detected_intent: hasNaturalQuery ? queryIntent : null,
            selected_moods: selectedMoods,
            selected_duration: selectedDuration,
            total_found: resultBooks.length,
            recommendations: resultBooks,
            user_insights: userInsights,
            reading_dna: readingDNA
        };

        if (hasNaturalQuery && resultBooks.length === 0) {
            responsePayload.message = `Không tìm thấy cuốn sách nào phù hợp với yêu cầu: "${naturalQuery}". Hãy thử dùng từ ngữ khác hoặc chọn câu hỏi mẫu bên dưới!`;
        } else if (hasContext && resultBooks.length === 0) {
            responsePayload.message = 'Không tìm thấy cuốn sách nào khớp với tổ hợp tâm trạng và thời lượng đã chọn. Bạn có thể mở rộng lựa chọn hoặc đặt lại bộ lọc.';
        }

        res.status(200).json(responsePayload);

    } catch (error) {
        console.error('Lỗi tính toán Gợi ý sách AI:', error);
        res.status(500).json({ message: 'Lỗi server khi tính toán gợi ý sách thông minh' });
    }
};

/**
 * Tìm các cuốn sách có nội dung tương tự cuốn sách đang chọn (Content-Based)
 */
exports.getSimilarBooks = async (req, res) => {
    const bookId = parseInt(req.params.bookId);
    const limit = Math.min(12, Math.max(2, parseInt(req.query.limit) || 6));

    if (isNaN(bookId)) {
        return res.status(400).json({ message: 'Mã sách không hợp lệ' });
    }

    try {
        await tfidfEngine.ensureInitialized(db);
        const similarResults = tfidfEngine.findSimilarBooks(bookId, limit);

        const formatted = similarResults.map(item => ({
            ...item.metadata,
            similarity: parseFloat(item.similarity.toFixed(4)),
            match_percentage: Math.min(99, Math.max(60, Math.round(60 + item.similarity * 39))),
            common_terms: item.common_terms.map(t => t.term),
            primary_reason: item.common_terms.length > 0
                ? `Cùng chủ đề "${item.common_terms[0].term}" với cuốn sách bạn chọn`
                : 'Độ tương đồng nội dung cao'
        }));

        res.status(200).json({
            book_id: bookId,
            total: formatted.length,
            similar_books: formatted
        });
    } catch (error) {
        console.error('Lỗi tìm sách tương tự:', error);
        res.status(500).json({ message: 'Lỗi server khi tìm kiếm sách tương tự' });
    }
};

/**
 * Tìm các cuốn sách thường được mượn cùng (Item-Based Collaborative Filtering)
 */
exports.getCoBorrowedBooks = async (req, res) => {
    const bookId = parseInt(req.params.bookId);
    const limit = Math.min(12, Math.max(2, parseInt(req.query.limit) || 6));

    if (isNaN(bookId)) {
        return res.status(400).json({ message: 'Mã sách không hợp lệ' });
    }

    try {
        const { tfidfModel } = await hybridEngine.ensureInitialized(db);
        const coBorrowedList = collaborativeEngine.getCoBorrowedBooks(bookId, limit);

        const formatted = coBorrowedList.map(item => {
            const meta = tfidfModel.bookMetadata.get(item.target_book_id);
            return {
                ...meta,
                similarity: item.similarity,
                co_readers_count: item.co_readers_count,
                primary_reason: `Có ${item.co_readers_count} bạn đọc từng mượn cùng cuốn sách này`
            };
        }).filter(b => b && b.id);

        res.status(200).json({
            book_id: bookId,
            total: formatted.length,
            co_borrowed_books: formatted
        });
    } catch (error) {
        console.error('Lỗi lấy sách cùng mượn:', error);
        res.status(500).json({ message: 'Lỗi server khi lấy sách cùng mượn' });
    }
};

/**
 * Đánh giá hiệu năng và chất lượng thuật toán (Offline Evaluation Metrics)
 */
exports.getEvaluationMetrics = async (req, res) => {
    try {
        const { tfidfModel, cfModel } = await hybridEngine.ensureInitialized(db);

        const userHistories = Array.from(cfModel.userItemMap.entries()).filter(([uId, books]) => books.size >= 2);

        if (userHistories.length === 0) {
            return res.status(200).json({
                message: 'Chưa đủ dữ liệu độc giả có từ 2 lượt mượn trở lên để đánh giá Cross-Validation',
                data_status: {
                    total_interactions: cfModel.totalInteractions,
                    total_users: cfModel.totalUniqueUsers,
                    total_books: cfModel.totalUniqueBooks
                }
            });
        }

        const K = 5;
        const metricsSummary = {
            evaluated_users_count: userHistories.length,
            k: K,
            cbf_metrics: { precision: 0, recall: 0, coverage: 0, diversity: 0 },
            cf_metrics: { precision: 0, recall: 0, coverage: 0, diversity: 0 },
            hybrid_metrics: { precision: 0, recall: 0, coverage: 0, diversity: 0 }
        };

        const allCbfRecs = new Set();
        const allCfRecs = new Set();
        const allHybridRecs = new Set();

        let totalCbfPrecision = 0, totalCbfRecall = 0;
        let totalCfPrecision = 0, totalCfRecall = 0;
        let totalHybridPrecision = 0, totalHybridRecall = 0;

        for (const [uId, bookMap] of userHistories) {
            const bookIds = Array.from(bookMap.keys());
            const testBookId = bookIds[bookIds.length - 1];
            const trainBookIds = bookIds.slice(0, -1);
            const groundTruth = new Set([testBookId]);

            const trainInputs = trainBookIds.map(bId => ({ book_id: bId, rating: bookMap.get(bId) || 3.8 }));
            const userProfileVector = tfidfEngine.buildUserProfileVector(trainInputs);

            // 1. Content-Based Recs
            const cbfCandidates = tfidfEngine.recommendForUser(userProfileVector, { excludeBookIds: new Set(trainBookIds), limit: K });
            const cbfIds = cbfCandidates.map(c => c.book_id);
            cbfIds.forEach(id => allCbfRecs.add(id));
            const cbfEval = hybridEngine.evaluateRecommendations(cbfIds, groundTruth, tfidfModel.booksCount, tfidfModel.bookVectors);
            totalCbfPrecision += cbfEval.precision;
            totalCbfRecall += cbfEval.recall;

            // 2. Collaborative Recs
            const cfPreds = collaborativeEngine.predictForUser(uId, trainInputs, { excludeBookIds: new Set(trainBookIds) });
            const cfIds = Array.from(cfPreds.entries()).sort((a, b) => b[1].collaborative_score - a[1].collaborative_score).slice(0, K).map(e => e[0]);
            cfIds.forEach(id => allCfRecs.add(id));
            const cfEval = hybridEngine.evaluateRecommendations(cfIds, groundTruth, tfidfModel.booksCount, tfidfModel.bookVectors);
            totalCfPrecision += cfEval.precision;
            totalCfRecall += cfEval.recall;

            // 3. Hybrid Recs
            const hybridList = Array.from(tfidfModel.bookMetadata.values())
                .filter(b => !trainBookIds.includes(b.id))
                .map(b => {
                    const vec = tfidfModel.bookVectors.get(b.id);
                    const cScore = tfidfEngine.computeCosineSimilarity(userProfileVector, vec).similarity;
                    const cfEntry = cfPreds.get(b.id) || { collaborative_score: 0, co_readers_count: 0 };
                    const { hybridScore } = hybridEngine.combineScores({
                        contentScore: cScore,
                        collaborativeScore: cfEntry.collaborative_score,
                        coReadersCount: cfEntry.co_readers_count
                    });
                    return { book_id: b.id, score: hybridScore };
                })
                .sort((a, b) => b.score - a.score)
                .slice(0, K)
                .map(item => item.book_id);

            hybridList.forEach(id => allHybridRecs.add(id));
            const hybridEval = hybridEngine.evaluateRecommendations(hybridList, groundTruth, tfidfModel.booksCount, tfidfModel.bookVectors);
            totalHybridPrecision += hybridEval.precision;
            totalHybridRecall += hybridEval.recall;
        }

        const N = userHistories.length;
        metricsSummary.cbf_metrics.precision = parseFloat((totalCbfPrecision / N).toFixed(4));
        metricsSummary.cbf_metrics.recall = parseFloat((totalCbfRecall / N).toFixed(4));
        metricsSummary.cbf_metrics.coverage = parseFloat((allCbfRecs.size / tfidfModel.booksCount).toFixed(4));

        metricsSummary.cf_metrics.precision = parseFloat((totalCfPrecision / N).toFixed(4));
        metricsSummary.cf_metrics.recall = parseFloat((totalCfRecall / N).toFixed(4));
        metricsSummary.cf_metrics.coverage = parseFloat((allCfRecs.size / tfidfModel.booksCount).toFixed(4));

        metricsSummary.hybrid_metrics.precision = parseFloat((totalHybridPrecision / N).toFixed(4));
        metricsSummary.hybrid_metrics.recall = parseFloat((totalHybridRecall / N).toFixed(4));
        metricsSummary.hybrid_metrics.coverage = parseFloat((allHybridRecs.size / tfidfModel.booksCount).toFixed(4));

        res.status(200).json({
            evaluation_type: 'Leave-One-Out Cross Validation (Hit-Ratio & Recall@5)',
            total_catalog_size: tfidfModel.booksCount,
            results: metricsSummary
        });
    } catch (error) {
        console.error('Lỗi tính toán chỉ số đánh giá:', error);
        res.status(500).json({ message: 'Lỗi server khi đánh giá thuật toán' });
    }
};

/**
 * Lấy danh sách sở thích đọc của độc giả hiện tại
 */
exports.getUserPreferences = async (req, res) => {
    const userId = req.user.id;

    try {
        const [prefRows] = await db.query(
            'SELECT * FROM user_preferences WHERE user_id = ?',
            [userId]
        );

        let preferences = {
            favorite_categories: [],
            favorite_authors: [],
            preferred_topics: ''
        };

        if (prefRows.length > 0) {
            const row = prefRows[0];
            try {
                preferences.favorite_categories = typeof row.favorite_categories === 'string'
                    ? JSON.parse(row.favorite_categories)
                    : (row.favorite_categories || []);
            } catch (e) {
                preferences.favorite_categories = [];
            }
            try {
                preferences.favorite_authors = typeof row.favorite_authors === 'string'
                    ? JSON.parse(row.favorite_authors)
                    : (row.favorite_authors || []);
            } catch (e) {
                preferences.favorite_authors = [];
            }
            preferences.preferred_topics = row.preferred_topics || '';
        }

        const [allCategories] = await db.query(`
            SELECT c.id, c.name, COUNT(b.id) as book_count
            FROM categories c
            LEFT JOIN books b ON b.category_id = c.id
            GROUP BY c.id, c.name
            ORDER BY book_count DESC, c.name ASC
        `);

        const [allAuthors] = await db.query(`
            SELECT a.id, a.name, COUNT(b.id) as book_count
            FROM authors a
            LEFT JOIN books b ON b.author_id = a.id
            GROUP BY a.id, a.name
            ORDER BY book_count DESC, a.name ASC
            LIMIT 30
        `);

        res.status(200).json({
            preferences,
            all_categories: allCategories,
            all_authors: allAuthors
        });
    } catch (error) {
        console.error('Lỗi khi lấy sở thích đọc:', error);
        res.status(500).json({ message: 'Lỗi server khi tải sở thích độc giả' });
    }
};

/**
 * Lưu / cập nhật sở thích đọc của độc giả
 */
exports.saveUserPreferences = async (req, res) => {
    const userId = req.user.id;
    const { favorite_categories, favorite_authors, preferred_topics } = req.body;

    try {
        const cleanCategories = Array.isArray(favorite_categories)
            ? favorite_categories.map(Number).filter(id => !isNaN(id))
            : [];
        const cleanAuthors = Array.isArray(favorite_authors)
            ? favorite_authors.map(Number).filter(id => !isNaN(id))
            : [];
        const cleanTopics = typeof preferred_topics === 'string' ? preferred_topics.trim() : '';

        const categoriesJson = JSON.stringify(cleanCategories);
        const authorsJson = JSON.stringify(cleanAuthors);

        await db.query(`
            INSERT INTO user_preferences (user_id, favorite_categories, favorite_authors, preferred_topics)
            VALUES (?, ?, ?, ?)
            ON DUPLICATE KEY UPDATE
                favorite_categories = VALUES(favorite_categories),
                favorite_authors = VALUES(favorite_authors),
                preferred_topics = VALUES(preferred_topics),
                updated_at = NOW()
        `, [userId, categoriesJson, authorsJson, cleanTopics]);

        res.status(200).json({
            message: 'Đã cập nhật hồ sơ sở thích đọc thành công! Hệ thống AI đã làm mới gợi ý cho bạn.',
            preferences: {
                favorite_categories: cleanCategories,
                favorite_authors: cleanAuthors,
                preferred_topics: cleanTopics
            }
        });
    } catch (error) {
        console.error('Lỗi lưu sở thích đọc:', error);
        res.status(500).json({ message: 'Lỗi server khi lưu sở thích đọc' });
    }
};

/**
 * Thống kê xu hướng thịnh hành thực tế của thư viện
 */
exports.getTrendingInsights = async (req, res) => {
    try {
        const [trendingCategories] = await db.query(`
            SELECT 
                c.id,
                c.name,
                COUNT(br.id) as borrow_count
            FROM categories c
            JOIN books b ON b.category_id = c.id
            JOIN book_copies bc ON bc.book_id = b.id
            JOIN borrow_records br ON br.book_copy_id = bc.id
            GROUP BY c.id, c.name
            ORDER BY borrow_count DESC
            LIMIT 4
        `);

        const totalCirculation = trendingCategories.reduce((sum, item) => sum + (item.borrow_count || 0), 0) || 1;
        const formattedTrends = trendingCategories.map(cat => ({
            id: cat.id,
            label: cat.name,
            borrow_count: cat.borrow_count,
            percentage: Math.round((cat.borrow_count / totalCirculation) * 100),
            trend_badge: `+${Math.round((cat.borrow_count / totalCirculation) * 100)}% mượn đọc`
        }));

        const [topBorrowedBooks] = await db.query(`
            SELECT 
                b.id,
                b.title,
                b.cover_image,
                b.available_copies,
                b.total_copies,
                b.avg_rating,
                c.name as category_name,
                a.name as author_name,
                COUNT(br.id) as borrow_count
            FROM books b
            LEFT JOIN categories c ON b.category_id = c.id
            LEFT JOIN authors a ON b.author_id = a.id
            JOIN book_copies bc ON bc.book_id = b.id
            JOIN borrow_records br ON br.book_copy_id = bc.id
            WHERE COALESCE(b.status, 'active') = 'active'
            GROUP BY b.id, b.title, b.cover_image, b.available_copies, b.total_copies, b.avg_rating, c.name, a.name
            ORDER BY borrow_count DESC
            LIMIT 4
        `);

        res.status(200).json({
            trending_categories: formattedTrends,
            top_borrowed_books: topBorrowedBooks
        });
    } catch (error) {
        console.error('Lỗi thống kê xu hướng thư viện:', error);
        res.status(500).json({ message: 'Lỗi server khi thống kê xu hướng thư viện' });
    }
};

/**
 * Lấy danh sách các nhóm Tâm trạng & Thời lượng đọc khả dụng (Phase 5: Mood & Context)
 */
exports.getMoodOptions = (req, res) => {
    res.status(200).json({
        success: true,
        moods: moodContextEngine.getAvailableMoods(),
        durations: [
            { id: 'all', label: 'Bất kỳ độ dài', desc: 'Tất cả các đầu sách' },
            { id: 'quick', label: 'Đọc nhanh', desc: '<= 200 trang' },
            { id: 'medium', label: 'Độ dài vừa phải', desc: '201 - 400 trang' },
            { id: 'deep', label: 'Chuyên sâu', desc: '> 400 trang' }
        ]
    });
};

/**
 * Phân tích và trả về DNA đọc sách thực tế của độc giả (Phase 5: Reading DNA)
 */
exports.getUserReadingDNA = async (req, res) => {
    const userId = req.user.id;

    try {
        const [borrowHistory] = await db.query(`
            SELECT 
                br.id as record_id,
                b.category_id,
                c.name as category_name
            FROM borrow_records br
            JOIN book_copies bc ON br.book_copy_id = bc.id
            JOIN books b ON bc.book_id = b.id
            LEFT JOIN categories c ON b.category_id = c.id
            WHERE br.user_id = ?
            ORDER BY br.borrow_date DESC
        `, [userId]);

        const [allLibraryCats] = await db.query('SELECT id, name FROM categories');
        const readingDNA = moodContextEngine.analyzeReadingDNA(borrowHistory, allLibraryCats);

        res.status(200).json({
            success: true,
            user_id: userId,
            reading_dna: readingDNA
        });
    } catch (error) {
        console.error('Lỗi phân tích DNA đọc sách:', error);
        res.status(500).json({ message: 'Lỗi server khi phân tích DNA đọc sách' });
    }
};
